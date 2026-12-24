// What can be done from the phone, and what it is shown: far less than the PC's screen, and nothing else is reachable.
// Reading: what waits, what runs, what ended; one piece of work with its last reply.
// Doing: start work, follow up (with files),  answer a request, stop, call it done (or not after all). Every one of them goes through Once, so it is done at most once.
// Work instructed from here while 厳格モード is on is guarded before the instruction goes anywhere (guard.ts).
import { completionOf, enabledProviders, risksOf } from '#core';
import type { AgentSession, AttentionAnswer, AttentionItem, GuardLevel, ModelChoice } from '#core';
import { splitFiles, withFiles } from './attached.ts';
import { HttpError } from './errors.ts';
import type { Guard } from './guard.ts';
import type { Journal } from './journal.ts';
import { newestOfEach } from './newest-models.ts';
import type { Once, OnceAnswer } from './once.ts';
import type { FolderSearch } from './folder-search.ts';
import type { WorkspaceEntry } from './workspace-entry.ts';
import type { PlacedInput } from './placements.ts';
import type { Routing } from './routing.ts';
import { mustProject, mustSession } from './runtime.ts';
import type { Runtime } from './runtime.ts';
import type { Sessions, StartSessionInput } from './sessions.ts';
import { story, storyDetail, storyEntries } from './phone-story.ts';
import { Uploads } from './uploads.ts';

export interface PhoneDeps {
  sessions: Sessions;
  journal: Journal;
  guard: Guard;
  /** What work steered from here is held to; chosen at the PC. */
  level: () => GuardLevel | null;
  once: Once;
  redact: (text: string) => string;
  /** Files sent from the phone: kept like the ones attached at the PC, and named by an id, never by a path. */
  files: { save(name: string, data: Buffer): string; find(id: string): string | null };
  routing: Pick<Routing, 'route' | 'suggest'>;
  /** Folders that are no workspace yet: the phone picks among those found here, by a key, never by a path. */
  folders: Pick<FolderSearch, 'named' | 'search' | 'folderOf'>;
  entry: Pick<WorkspaceEntry, 'add'>;
  /** Start work, remembering how it came to its workspace: placed wrongly, it can be moved at the PC. */
  start: (input: StartSessionInput, placed: PlacedInput) => Promise<string>;
  /** What Claude Code offers now. */
  models: () => Promise<ModelChoice[]>;
}

/** Finished work, and as many again that stopped, listed on the phone's first screen; the rest is looked at on the PC. */
const MAX_DONE = 30;
/** How much of a reply is shown in the overview. */
const SNIPPET = 90;
/** How much of the record is read for one page. */
const LOG = 200;
const MAX_FILES = 20;
const MAX_REPLY = 40_000;
/** The longest request shown whole. */
const MAX_ASKED = 20_000;
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n…（長いため省略。続きはPCで確認できます）` : text);
const BUSY = ['running', 'waiting_for_user', 'queued'];
const STOPPED = ['error', 'interrupted', 'unknown'];

export class Phone {
  private readonly rt: Runtime;
  private readonly d: PhoneDeps;
  private readonly uploads: Uploads;

  constructor(rt: Runtime, d: PhoneDeps) {
    this.rt = rt;
    this.d = d;
    this.uploads = new Uploads((name, data) => d.files.save(name, data));
  }

  // ---- reading --------------------------------------------------------------------------------------

  /** The first screen: what waits for the human, what runs, what ended. */
  home() {
    const st = this.rt.core.state;
    const live = [...st.sessions.values()].filter((s) => !s.archived).sort((a, b) => b.updatedAt - a.updatedAt);
    const items = [...st.items.values()].filter((i) => i.status === 'pending').sort((a, b) => a.createdAt - b.createdAt);
    const asked = new Set(items.map((i) => i.sessionId));
    const busy = live.filter((s) => BUSY.includes(s.lifecycle) && !asked.has(s.id));
    const ended = live.filter((s) => !BUSY.includes(s.lifecycle) && !asked.has(s.id)).sort((a, b) => Number(b.unread) - Number(a.unread) || b.updatedAt - a.updatedAt);
    const stopped = ended.filter((s) => STOPPED.includes(s.lifecycle));
    const done = ended.filter((s) => !STOPPED.includes(s.lifecycle));
    const usedAt = new Map<string, number>();
    // The model chosen last, in each workspace and at all: new work begins with it, as at the PC.
    const lastIn = new Map<string, AgentSession>();
    let last: AgentSession | undefined;
    for (const s of st.sessions.values()) {
      usedAt.set(s.projectId, Math.max(usedAt.get(s.projectId) ?? 0, s.updatedAt));
      if (s.provider !== 'claude' || s.scheduleId || !s.requestedModel) continue;
      if (s.createdAt >= (lastIn.get(s.projectId)?.createdAt ?? 0)) lastIn.set(s.projectId, s);
      if (s.createdAt >= (last?.createdAt ?? 0)) last = s;
    }
    const aiOf = (s: AgentSession | undefined) => (s ? { model: s.requestedModel!, effort: s.effort ?? '' } : null);
    return {
      items: items.map((i) => this.item(i)),
      running: busy.map((s) => this.brief(s)),
      done: [...done.slice(0, MAX_DONE), ...stopped.slice(0, MAX_DONE)].map((s) => this.brief(s)),
      doneMore: Math.max(0, done.length - MAX_DONE),
      stoppedMore: Math.max(0, stopped.length - MAX_DONE),
      /** Most recently used first: usually the one that is meant. */
      projects: [...st.projects.values()].sort((a, b) => (usedAt.get(b.id) ?? 0) - (usedAt.get(a.id) ?? 0)).map((p) => ({ id: p.id, name: p.name, approval: p.approvalMode ?? 'auto', ai: aiOf(lastIn.get(p.id)) })),
      ai: aiOf(last),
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
      /** How its last reply begins: enough to tell it from the others at a glance. */
      snippet: BUSY.includes(s.lifecycle) ? null : snippetOf(s.error ?? s.lastText),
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

  /**
   * One piece of work: what was asked last, how it is going, what came back, what Orrery had to say about it since.
   * `after`: the last entry of the story this phone has already; only what is new since is sent.
   */
  work(sessionId: string, after = 0) {
    const s = mustSession(this.rt, sessionId);
    const t = this.rt.core.state.tasks.get(s.taskId);
    const log = this.rt.store.readTranscript(sessionId, LOG);
    const queued = this.d.sessions.queuedOf(sessionId);
    const asked = splitFiles(queued !== null ? this.d.redact(queued) : this.rt.store.lastRequest(sessionId, 60_000));
    const lastAsk = log.findLastIndex((e) => e.role === 'user');
    return {
      ...this.brief(s),
      request: cut(asked.text, 3900) || null,
      /** Names of the files that went with it. */
      requestFiles: asked.files,
      reply: s.lastText ? cut(s.lastText, MAX_REPLY) : null,
      /** When that was written. */
      replyAt: s.lastText ? this.rt.store.agentWroteAt(sessionId, s.lastText.trim().slice(0, 200)) ?? (BUSY.includes(s.lifecycle) || STOPPED.includes(s.lifecycle) ? null : s.lifecycleSince) : null,
      /** That answer is to an earlier request: the last one is still being worked on. */
      replyBefore: (BUSY.includes(s.lifecycle) || s.lifecycle === 'interrupted') && !!s.lastText && (queued !== null || !log.slice(lastAsk + 1).some((e) => e.role === 'assistant' && e.text.includes(s.lastText!.trim().slice(0, 200)))),
      story: story(log, { turn: queued !== null ? null : this.rt.store.lastRequestSeq(sessionId), after, reply: s.lastText, full: log.length >= LOG }),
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

  /** What came before the entries of the story the phone has: never further back than the request it is about. */
  storyBefore(sessionId: string, before: number) {
    mustSession(this.rt, sessionId);
    const turn = this.rt.store.lastRequestSeq(sessionId);
    const log = this.rt.store.readTranscript(sessionId, LOG, { before });
    return { turn, entries: storyEntries(log.filter((e) => e.seq > turn)), earlier: log.length >= LOG && log[0]!.seq > turn };
  }

  /** All of one thing the agent did: read when its line is opened. */
  storyEntry(sessionId: string, seq: number): { text: string } {
    mustSession(this.rt, sessionId);
    const e = this.rt.store.transcriptEntry(sessionId, seq);
    if (!e || e.role !== 'tool') throw new HttpError(404, 'この記録は残っていません');
    return { text: storyDetail(e.text) };
  }

  markSeen(sessionId: string): void {
    this.d.sessions.markSeen(sessionId);
  }

  /** Which workspace a request names in its own words (null: it names none), without asking an AI. */
  route(text: unknown): { projectId: string | null; heard: string; nameOnly: boolean; candidates: string[] } {
    if (typeof text !== 'string' || !text.trim()) return { projectId: null, heard: '', nameOnly: false, candidates: [] };
    const r = this.d.routing.route({ text });
    return { projectId: 'projectId' in r ? r.projectId : null, heard: r.kind === 'named' && r.alias ? r.heard : '', nameOnly: r.kind === 'name', candidates: r.candidates };
  }

  /** Asked only when the words name none and the human has pressed 送る: the helper AI's opinion on what else to offer. */
  async suggest(text: unknown, shown: unknown): Promise<{ candidates: string[] }> {
    if (typeof text !== 'string' || !text.trim()) return { candidates: [] };
    return { candidates: (await this.d.routing.suggest({ text, shown })).candidates };
  }

  /**
   * The folders a request may be about when it fits no workspace: those its words name, else those the helper AI finds.
   * `sure`: the first is the one; the phone goes there after a moment.
   */
  async findFolders(text: unknown): Promise<{ folders: { key: string; name: string; where: string; make?: true }[]; sure: boolean }> {
    if (typeof text !== 'string' || !text.trim()) return { folders: [], sure: false };
    const { folder, near } = await this.d.folders.named({ text });
    const search = async () => {
      const found = await this.d.folders.search({ text });
      if (!near.length) return found;
      // The words bring up a folder without sending the work there: the helper has to mean the same one.
      const same = near.find((f) => f.path === found.folders[0]?.path);
      return same ? { folders: [same, ...near.filter((f) => f !== same)], sure: found.sure } : { folders: near, sure: false };
    };
    const found = folder ? { folders: [folder], sure: true } : await search();
    return { folders: found.folders.map(({ key, name, where, make }) => ({ key, name, where, ...(make ? { make } : {}) })), sure: found.sure };
  }

  /** The models new work may be given: the newest of each family, no fixed older versions. */
  async models(): Promise<{ id: string; label: string; efforts: string[] }[]> {
    return newestOfEach((await this.d.models()).filter((m) => m.id !== 'default')).map((m) => ({ id: m.id, label: m.label, efforts: m.efforts ?? [] }));
  }

  /** One piece of a file. Sending it is not yet doing anything: it counts once an instruction names it. */
  dropUpload(deviceId: string, id: string): void {
    this.uploads.drop(deviceId, id);
  }

  upload(deviceId: string, id: string, input: { name: string; at: number; total: number; data: Buffer }) {
    return this.uploads.piece(deviceId, id, input.at, input.total, input.name, input.data);
  }

  // ---- doing (each at most once per id) -----------------------------------------------------------------

  start(deviceId: string, id: string, input: { projectId: unknown; folder?: unknown; text: unknown; files?: unknown; model?: unknown; effort?: unknown; placed?: PlacedInput }): Promise<OnceAnswer> {
    const projectId = String(input.projectId ?? '');
    const { text, body } = this.words(input);
    // `folder`: the key of one that was found (findFolders). It becomes a workspace as the work starts.
    const folder = !projectId && typeof input.folder === 'string' ? input.folder : '';
    if (!folder) mustProject(this.rt, projectId);
    const about = folder ? null : this.rt.core.state.projects.get(projectId)!.name;
    const model = typeof input.model === 'string' ? input.model : '';
    const effort = model && typeof input.effort === 'string' ? input.effort : '';
    return this.d.once.run({ id, deviceId, kind: 'start', about, body: { projectId, ...(folder ? { folder } : {}), ...body, ...(model ? { model, effort } : {}) } }, async () => {
      if (!enabledProviders(this.rt.core.state.settings).includes('claude')) throw new HttpError(409, 'Claude Codeを使う設定になっていません');
      if (model) {
        const m = (await this.models()).find((x) => x.id === model);
        if (!m || (effort && !m.efforts.includes(effort))) throw new HttpError(409, '選んだモデルか思考量は、いまは使えません。選び直してください');
      }
      const where = folder ? this.enter(this.d.folders.folderOf(folder)) : projectId;
      return { sessionId: await this.d.start({ projectId: where, provider: 'claude', prompt: text, ...(model ? { model, effort } : {}), guarded: this.d.level() ?? undefined }, input.placed ?? {}) };
    });
  }

  private enter(f: { path: string; make?: true }): string {
    return this.d.entry.add({ path: f.path, create: f.make }).projectId;
  }

  send(deviceId: string, id: string, sessionId: string, input: { text: unknown; files?: unknown }): Promise<OnceAnswer> {
    const { text, body } = this.words(input);
    const s = mustSession(this.rt, sessionId);
    return this.d.once.run({ id, deviceId, kind: 'send', about: this.titleOf(s), body: { sessionId, ...body } }, async () => {
      // Codex may delete inside its folder without asking, whatever we tell it: it is not steered from here.
      if (s.provider !== 'claude') throw new HttpError(409, 'Codexの作業には、スマホから指示を送れません（確認・承認・停止だけできます）');
      const level = this.d.level();
      // Never lifted from here: what the PC once made strict stays so.
      if (level && this.d.guard.set(sessionId, level)) this.d.journal.write(sessionId, 'system', 'スマホから指示したため、この作業を厳格モードにしました。読み取りと作業フォルダ内のファイル編集のほかは、毎回確認します。');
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
      if (done && BUSY.includes(s.lifecycle)) throw new HttpError(409, '実行中です。止めてからアーカイブしてください');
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

  /** The instruction as the agent gets it, and as it is remembered to tell a repeat (once.ts). */
  private words(input: { text: unknown; files?: unknown }): { text: string; body: { text: string; files?: string[] } } {
    const text = typeof input.text === 'string' ? input.text : '';
    const files = [...new Set(Array.isArray(input.files) ? input.files.map(String) : [])];
    if (!text.trim() && !files.length) throw new HttpError(400, '指示が空です');
    if (text.length > 50_000) throw new HttpError(413, '指示が長すぎます');
    if (files.length > MAX_FILES) throw new HttpError(413, `添付は${MAX_FILES}件までです`);
    const paths = files.map((id) => this.d.files.find(id));
    if (paths.includes(null)) throw new HttpError(409, '添付したファイルがPCに見つかりません。付け直してください');
    return { text: withFiles(text, paths as string[]), body: { text, ...(files.length ? { files } : {}) } };
  }
}

/** The beginning of a reply as plain words on one line: no headings, marks, tables or code. */
export function snippetOf(text: string | null): string | null {
  if (!text) return null;
  const plain = text.slice(0, 2000)
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*\|.*$/gm, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]{1,3}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain ? [...plain].slice(0, SNIPPET).join('') : null;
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
