// What can be done from the phone, and what it is shown: far less than the PC's screen, and nothing else is reachable.
// Reading: what waits, what runs, what ended; one piece of work with its last reply and its changes.
// Doing: start work, follow up, answer a request, stop, call it done (or not after all). Every one of them goes through Once, so it is done at most once.
// Work instructed from here is guarded before the instruction goes anywhere (guard.ts).
import { completionOf, enabledProviders, risksOf } from '#core';
import type { AgentSession, AttentionAnswer, AttentionItem, GuardLevel } from '#core';
import { changesIn } from '../infrastructure/changes.ts';
import type { Changes } from '../infrastructure/changes.ts';
import { HttpError } from './errors.ts';
import type { Guard } from './guard.ts';
import type { Journal } from './journal.ts';
import type { Once, OnceAnswer } from './once.ts';
import { mustProject, mustSession } from './runtime.ts';
import type { Runtime } from './runtime.ts';
import type { Sessions } from './sessions.ts';
import type { Workspaces } from './workspaces.ts';

export interface PhoneDeps {
  sessions: Sessions;
  workspaces: Workspaces;
  journal: Journal;
  guard: Guard;
  /** What work steered from here is held to; chosen at the PC. */
  level: () => GuardLevel;
  once: Once;
  redact: (text: string) => string;
}

/** Finished work listed on the phone's first screen; the rest is looked at on the PC. */
const MAX_DONE = 15;
const MAX_REPLY = 40_000;
/** The longest request shown whole. */
const MAX_ASKED = 20_000;
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n…（長いため省略。続きはPCで確認できます）` : text);
const BUSY = ['running', 'waiting_for_user', 'queued'];
const STOPPED = ['error', 'interrupted', 'unknown'];

export class Phone {
  private readonly rt: Runtime;
  private readonly d: PhoneDeps;

  constructor(rt: Runtime, d: PhoneDeps) {
    this.rt = rt;
    this.d = d;
  }

  // ---- reading --------------------------------------------------------------------------------------

  /** The first screen: what waits for the human, what runs, what ended. */
  home() {
    const st = this.rt.core.state;
    const live = [...st.sessions.values()].filter((s) => !s.archived).sort((a, b) => b.updatedAt - a.updatedAt);
    const items = [...st.items.values()].filter((i) => i.status === 'pending').sort((a, b) => a.createdAt - b.createdAt);
    const asked = new Set(items.map((i) => i.sessionId));
    const busy = live.filter((s) => BUSY.includes(s.lifecycle) && !asked.has(s.id));
    const ended = live.filter((s) => !BUSY.includes(s.lifecycle) && !asked.has(s.id));
    const usedAt = new Map<string, number>();
    for (const s of st.sessions.values()) usedAt.set(s.projectId, Math.max(usedAt.get(s.projectId) ?? 0, s.updatedAt));
    return {
      items: items.map((i) => this.item(i)),
      running: busy.map((s) => this.brief(s)),
      done: ended.sort((a, b) => Number(b.unread) - Number(a.unread) || b.updatedAt - a.updatedAt).slice(0, MAX_DONE).map((s) => this.brief(s)),
      doneMore: Math.max(0, ended.length - MAX_DONE),
      /** Most recently used first: usually the one that is meant. */
      projects: [...st.projects.values()].sort((a, b) => (usedAt.get(b.id) ?? 0) - (usedAt.get(a.id) ?? 0)).map((p) => ({ id: p.id, name: p.name, approval: p.approvalMode ?? 'auto' })),
      strict: this.d.level() === 'strict',
      canStart: enabledProviders(st.settings).includes('claude'),
    };
  }

  private brief(s: AgentSession) {
    const t = this.rt.core.state.tasks.get(s.taskId);
    const activity = this.d.journal.activityOf(s.id);
    return {
      id: s.id,
      title: t?.title ?? '?',
      project: this.rt.core.state.projects.get(s.projectId)?.name ?? '?',
      provider: s.provider,
      state: BUSY.includes(s.lifecycle) ? s.lifecycle : STOPPED.includes(s.lifecycle) ? 'stopped' : 'done',
      since: s.lifecycleSince,
      unread: s.unread,
      guarded: this.d.guard.levelOf(s.id),
      /** What it is doing right now, in one line; only while it is doing something. */
      activity: s.lifecycle === 'running' ? activity : null,
      /** Left for the human once the agent was done. */
      steps: t && completionOf(t, s) === 'human_steps' ? (t.humanSteps ?? []).filter((x) => !x.done).length : 0,
      /** Changes when there is something new to read on its screen. */
      rev: `${this.d.journal.revOf(s.id)}.${s.updatedAt}`,
    };
  }

  private item(i: AttentionItem) {
    const s = this.rt.core.state.sessions.get(i.sessionId);
    const a = i.approval;
    return {
      id: i.id,
      sessionId: i.sessionId,
      title: this.rt.core.state.tasks.get(s?.taskId ?? '')?.title ?? '?',
      project: this.rt.core.state.projects.get(i.projectId)?.name ?? '?',
      provider: s?.provider ?? 'claude',
      at: i.createdAt,
      type: i.type,
      summary: i.summary,
      context: i.context ? cut(i.context, 3000) : null,
      questions: i.questions,
      canDecline: !!i.allowDecline,
      approval: a && {
        tool: a.tool,
        subject: a.subject === null ? null : cut(a.subject, MAX_ASKED),
        /** Not all of it is shown: allowing it unseen is not offered here. */
        partial: (a.subject?.length ?? 0) > MAX_ASKED || !!a.changes?.some((c) => c.diff.length > MAX_ASKED) || (!a.subject && !a.changes?.length),
        cwd: a.cwd,
        reason: a.reason,
        changes: a.changes?.map((c) => ({ path: c.path, kind: c.kind, diff: cut(this.d.redact(c.diff), MAX_ASKED) })) ?? null,
        risks: risksOf(a.tool, a.subject, a.changes),
        // Never "from now on": what is allowed from the phone is allowed once.
        canAccept: a.decisions.includes('accept'),
        refuse: a.decisions.includes('decline') ? 'decline' : a.decisions.includes('cancel') ? 'cancel' : null,
      },
    };
  }

  /** One piece of work: what was asked last, what came back, what Orrery had to say about it since. */
  work(sessionId: string) {
    const s = mustSession(this.rt, sessionId);
    const t = this.rt.core.state.tasks.get(s.taskId);
    const log = this.rt.store.readTranscript(sessionId, 200);
    const lastAsk = log.findLastIndex((e) => e.role === 'user');
    return {
      ...this.brief(s),
      request: cut(this.rt.store.lastRequest(sessionId, 4000), 3900) || null,
      reply: s.lastText ? cut(s.lastText, MAX_REPLY) : null,
      error: s.error,
      steps: (t?.humanSteps ?? []).map((x) => ({ title: x.title, detail: x.detail, done: x.done })),
      notes: log.slice(lastAsk + 1).filter((e) => e.role === 'system').slice(-3).map((e) => ({ at: e.at, text: cut(e.text, 1500) })),
      /** Accepted, and waiting for the current turn to end. */
      held: this.d.sessions.deferredOf(sessionId) ?? null,
      canSend: s.provider === 'claude',
      canStop: BUSY.includes(s.lifecycle),
      /** Called done and put away. */
      archived: s.archived,
    };
  }

  /** What the work changed. In a folder of its own that is everything since it began; else whatever is uncommitted there. */
  async changes(sessionId: string): Promise<{ scope: 'own' | 'shared' | 'none' } & Changes> {
    const s = mustSession(this.rt, sessionId);
    const base = this.d.workspaces.baseOf(sessionId);
    const found = await changesIn(s.cwd, base ?? 'HEAD', this.d.redact);
    return found ? { scope: base ? 'own' : 'shared', ...found } : { scope: 'none', files: [], more: 0 };
  }

  markSeen(sessionId: string): void {
    this.d.sessions.markSeen(sessionId);
  }

  // ---- doing (each at most once per id) -----------------------------------------------------------------

  start(deviceId: string, id: string, input: { projectId: unknown; text: unknown }): Promise<OnceAnswer> {
    const projectId = String(input.projectId ?? '');
    const text = this.words(input.text);
    mustProject(this.rt, projectId);
    const about = this.rt.core.state.projects.get(projectId)!.name;
    return this.d.once.run({ id, deviceId, kind: 'start', about, body: { projectId, text } }, async () => {
      if (!enabledProviders(this.rt.core.state.settings).includes('claude')) throw new HttpError(409, 'Claude Codeを使う設定になっていません');
      return { sessionId: await this.d.sessions.start({ projectId, provider: 'claude', prompt: text, guarded: this.d.level() }) };
    });
  }

  send(deviceId: string, id: string, sessionId: string, input: { text: unknown }): Promise<OnceAnswer> {
    const text = this.words(input.text);
    const s = mustSession(this.rt, sessionId);
    return this.d.once.run({ id, deviceId, kind: 'send', about: this.titleOf(s), body: { sessionId, text } }, async () => {
      // Codex may delete inside its folder without asking, whatever we tell it: it is not steered from here.
      if (s.provider !== 'claude') throw new HttpError(409, 'Codexの作業には、スマホから指示を送れません（確認・承認・停止だけできます）');
      const level = this.d.level();
      if (this.d.guard.raise(sessionId, level)) this.d.journal.write(sessionId, 'system', level === 'strict'
        ? 'スマホから指示したため、この作業を厳格モードにしました。読み取りと作業フォルダ内のファイル編集のほかは、毎回確認します。'
        : 'スマホから指示したため、この作業では、削除・push・デプロイ・送信を毎回確認します。');
      return this.d.sessions.send(sessionId, text);
    });
  }

  stop(deviceId: string, id: string, sessionId: string): Promise<OnceAnswer> {
    const s = mustSession(this.rt, sessionId);
    return this.d.once.run({ id, deviceId, kind: 'stop', about: this.titleOf(s), body: { sessionId } }, async () => {
      if (!BUSY.includes(s.lifecycle)) return { ok: true, already: true };
      await this.d.sessions.interrupt(sessionId);
      return { ok: true };
    });
  }

  /** Take back an instruction that is still waiting for the turn to end. */
  unsend(deviceId: string, id: string, sessionId: string): Promise<OnceAnswer> {
    const s = mustSession(this.rt, sessionId);
    return this.d.once.run({ id, deviceId, kind: 'unsend', about: this.titleOf(s), body: { sessionId } }, () => {
      this.d.sessions.cancelDeferred(sessionId);
      return { ok: true };
    });
  }

  /** The work is done: put away, as with 完了 at the PC. Or not after all: back on the list. */
  setDone(deviceId: string, id: string, sessionId: string, done: boolean): Promise<OnceAnswer> {
    const s = mustSession(this.rt, sessionId);
    return this.d.once.run({ id, deviceId, kind: done ? 'accept' : 'reopen', about: this.titleOf(s), body: { sessionId } }, async () => {
      // At the PC this would stop the agent; a stroke of the thumb is too little to end what is going on.
      if (done && BUSY.includes(s.lifecycle)) throw new HttpError(409, '実行中です。止めてから完了にしてください');
      if (s.archived !== done) await this.d.sessions.setAccepted(sessionId, done);
      return { ok: true };
    });
  }

  answer(deviceId: string, id: string, itemId: string, given: unknown): Promise<OnceAnswer> {
    const item = this.rt.core.state.items.get(itemId);
    if (!item) throw new HttpError(404, '該当する項目がありません');
    const answer = readAnswer(given);
    if (answer.kind === 'decision' && answer.decision === 'accept' && this.item(item).approval?.partial) throw new HttpError(409, 'スマホでは全体を表示できないため、許可はPCで行ってください');
    const s = this.rt.core.state.sessions.get(item.sessionId);
    const kind = answer.kind !== 'decision' ? 'answer' : answer.decision === 'accept' ? 'allow' : 'refuse';
    // The words of an answer (it may be a secret) are not part of what is recorded, not even as a hash.
    return this.d.once.run({ id, deviceId, kind, about: s ? this.titleOf(s) : null, body: { itemId, kind } }, () => {
      const r = this.d.sessions.answer(itemId, answer);
      if (!r.ok) throw new HttpError(r.code === 'invalid' ? 400 : r.code === 'delivery_failed' ? 502 : 409, r.error);
      return { ok: true };
    });
  }

  private titleOf(s: AgentSession): string {
    return this.rt.core.state.tasks.get(s.taskId)?.title ?? '?';
  }

  private words(text: unknown): string {
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, '指示が空です');
    if (text.length > 50_000) throw new HttpError(413, '指示が長すぎます');
    return text;
  }
}

/** Only the answers the phone may give; anything else in the request is dropped. */
function readAnswer(given: any): AttentionAnswer {
  if (given?.kind === 'answers' && given.answers && typeof given.answers === 'object') return { kind: 'answers', answers: given.answers };
  if (given?.kind === 'decline') return { kind: 'decline' };
  if (given?.kind === 'decision' && ['accept', 'decline', 'cancel'].includes(given.decision)) {
    const why = typeof given.message === 'string' ? given.message.trim().slice(0, 2000) : '';
    return { kind: 'decision', decision: given.decision, ...(why && given.decision !== 'accept' ? { message: why } : {}) };
  }
  throw new HttpError(400, 'この回答は、スマホからは送れません');
}
