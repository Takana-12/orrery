// こだわり診断: does what the human has every agent told suit the strongest models of today? Looks at which models there
// are now, what their makers say about instructing them, and reads the standing instructions against that. What it finds
// is proposed one by one with the exact words before and after; only what the human approves is written.
//  start()    look, in the background (view() says how far it is); the last result stays until the new one is there.
//  apply()    put approved proposals in, each checked against the text as it is now.  undo() takes one out again.
//  look()     are there newer models than at the last checkup?
// The result is kept in the store, so it can be opened again after a restart.
import { newestOfEach } from './newest-models.ts';
import { KNOWLEDGE_LIMITS, domainsInOrder, enabledProviders } from '#core';
import type { ProviderId, SideChatModel } from '#core';
import { createHash, randomUUID } from 'node:crypto';
import { BUNDLED_FOR, BUNDLED_GUIDE, times } from '../../../provider-shared/src/checkup.ts';
import type { CheckupKind, CheckupModel, CheckupSetting, CheckupText, GuidePoint } from '../../../provider-shared/src/checkup.ts';
import type { Accounts } from './accounts.ts';
import type { Assistant } from './assistant.ts';
import { HttpError } from './errors.ts';
import type { Knowledge } from './knowledge.ts';
import { message } from './runtime.ts';
import type { Runtime } from './runtime.ts';

const KEY = 'knowledge-checkup';
const GUIDE_KEY = 'knowledge-checkup-guide';
const AI_KEY = 'knowledge-checkup-ai';
const NEWEST_KEY = 'knowledge-checkup-newest';
/** The makers' pages are read again after this long even if the models are the same. */
const GUIDE_FRESH_MS = 14 * 86_400_000;
/** Words around a replaced place that are remembered, to find it again when it is taken back. */
const AROUND = 40;
/** What an AI choice is when the human has not made one. */
const DEFAULT_AI: Record<string, SideChatModel> = {
  captureAi: { provider: 'claude', model: 'sonnet', effort: 'low' },
  tuneAi: { provider: 'claude', model: 'sonnet', effort: '' },
};
/** Reads the makers' pages: finding and summing up, which Sonnet does well. */
const RESEARCH_AI = { model: 'sonnet', effort: 'low' };

export type CheckupStep = 'models' | 'guide' | 'read';
type Target =
  | { kind: 'preamble' }
  | { kind: 'project'; id: string }
  | { kind: 'entry'; id: string; domainId: string }
  | { kind: 'ai'; key: 'captureAi' | 'tuneAi' | 'sideChat' | 'plannerAi'; provider: ProviderId };

export interface CheckupFinding {
  id: string;
  target: Target;
  /** The place, in the human's words. */
  where: string;
  kind: CheckupKind;
  title: string;
  why: string;
  source: { title: string; url: string } | null;
  before: string;
  after: string;
  /** For an AI setting: from which to which. */
  ai: { from: SideChatModel; to: SideChatModel; fromLabel: string; toLabel: string } | null;
  state: 'open' | 'applied' | 'skipped';
  /** Once applied: what stands on either side of it, and exactly what it took the place of. */
  around: { head: string; was: string; tail: string } | null;
}

interface Result {
  at: number;
  /** Names of the newest models it was read for. */
  models: string[];
  signature: string;
  /** False: the makers' pages could not be read, and the guidance Orrery comes with was used alone. */
  online: boolean;
  guideFor: { models: string; at: string } | null;
  sources: { title: string; url: string }[];
  summary: string;
  findings: CheckupFinding[];
}

const labelOf = (list: CheckupModel[], ai: SideChatModel) => [list.find((m) => m.id === ai.model)?.label ?? (ai.model || '既定'), ai.effort].filter(Boolean).join(' / ');
/** Ids that name one version for good. An alias (`opus`) always means the newest. */
export const PINNED = /^claude-.*\d/;
const plain = (s: string) => s.replace(/\r\n?/g, '\n');
/** As the record keeps a text (core): nothing trailing, no holes. */
const tidy = (s: string) => plain(s).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
/** The longest default message (core). */
const PREAMBLE_MAX = 20_000;

/**
 * Where `part` stands between those words (-1: cannot be told). The words beside it may have been changed since (by
 * another proposal, say), so less and less of them is asked for, as long as the place stays beyond doubt.
 */
function placeOf(now: string, head: string, part: string, tail: string): number {
  if (!head && !part && !tail) return now.trim() ? -1 : 0;
  for (const n of [AROUND, 20, 10]) {
    for (const [h, t] of [[head.slice(-n), tail.slice(0, n)], [head.slice(-n), ''], ['', tail.slice(0, n)]] as const) {
      const whole = h + part + t;
      if (whole.length >= Math.min(8, head.length + part.length + tail.length) && times(now, whole) === 1) return now.indexOf(whole) + h.length;
    }
  }
  return part && times(now, part) === 1 ? now.indexOf(part) : -1;
}

export class KnowledgeCheckup {
  private readonly rt: Runtime;
  private readonly d: { knowledge: Knowledge; assistant: Assistant; accounts: Pick<Accounts, 'listModels'>; redact: (text: string) => string };
  private result: Result | null;
  private newest: string | null;
  private running: { step: CheckupStep; startedAt: number; ac: AbortController } | null = null;
  private error: string | null = null;
  private ai: SideChatModel;

  constructor(rt: Runtime, d: KnowledgeCheckup['d']) {
    this.rt = rt;
    this.d = d;
    this.result = rt.store.readRemote<Result>(KEY);
    this.newest = rt.store.readRemote<string>(NEWEST_KEY);
    // Sonnet at medium found every fault Opus found in test/checkup-live.ts, and left the human's taste alone as well.
    this.ai = rt.store.readRemote<SideChatModel>(AI_KEY) ?? { provider: enabledProviders(rt.core.state.settings)[0] ?? 'claude', model: 'sonnet', effort: 'medium' };
    if (this.ai.provider === 'codex' && this.ai.model === 'sonnet') this.ai = { provider: 'codex', model: '', effort: '' };
  }

  view() {
    const r = this.result;
    return {
      running: this.running && { step: this.running.step, startedAt: this.running.startedAt },
      error: this.error,
      /** Which AI looked last, offered again. */
      ai: this.ai,
      /** Newer models are out than those the last checkup was made for. */
      due: !!r && !!this.newest && r.signature !== this.newest,
      result: r && { at: r.at, models: r.models, online: r.online, guideFor: r.guideFor, sources: r.sources, summary: r.summary, findings: r.findings.map(({ around: _, target, ...f }) => ({ ...f, after: f.after.trim(), place: target.kind })) },
    };
  }

  private keep(): void {
    this.rt.store.writeRemote(KEY, this.result);
    this.rt.notify();
  }

  // ---- the models of today ------------------------------------------------------------------------

  private async models(fresh = false): Promise<{ newest: CheckupModel[]; byProvider: Map<ProviderId, CheckupModel[]>; signature: string }> {
    const byProvider = new Map<ProviderId, CheckupModel[]>();
    for (const p of enabledProviders(this.rt.core.state.settings)) {
      const list = await this.d.accounts.listModels(p, fresh ? { maxAgeMs: 60_000 } : { maxAgeMs: 6 * 3600_000 }).catch(() => []);
      const now = (p === 'claude' ? list.filter((m) => !PINNED.test(m.id)) : newestOfEach(list)).slice(0, 8);
      if (now.length) byProvider.set(p, now.map((m) => ({ id: m.id, label: m.label || m.id, description: m.description, efforts: m.efforts ?? [] })));
    }
    const newest = [...byProvider.values()].flat();
    // A label may stay while what is behind it changes; the description names the version, too.
    const signature = createHash('sha256').update(JSON.stringify(newest.map((m) => [m.id, m.label, m.description ?? '']).sort())).digest('hex').slice(0, 16);
    return { newest, byProvider, signature };
  }

  /** Called when the human opens the settings or this screen: no model is asked anything. */
  async look(): Promise<void> {
    const { newest, signature } = await this.models();
    if (!newest.length || this.rt.closing || signature === this.newest) return;
    this.newest = signature;
    this.rt.store.writeRemote(NEWEST_KEY, signature);
    this.rt.notify();
  }

  // ---- looking ------------------------------------------------------------------------------------

  /** `ai`: which AI reads the preferences. */
  start(ai: unknown): void {
    if (this.running) return;
    const c = (ai && typeof ai === 'object' ? ai : {}) as Partial<SideChatModel>;
    const choice: SideChatModel = { provider: c.provider === 'codex' ? 'codex' : 'claude', model: String(c.model ?? '').trim().slice(0, 120), effort: String(c.effort ?? '').trim().slice(0, 30) };
    if (!enabledProviders(this.rt.core.state.settings).includes(choice.provider)) throw new HttpError(400, 'このAIは「使うAI」で外れています');
    if (!this.texts().length) throw new HttpError(400, 'こだわりとデフォルトメッセージがまだありません');
    const run = { step: 'models' as CheckupStep, startedAt: Date.now(), ac: new AbortController() };
    this.running = run;
    this.error = null;
    this.ai = choice;
    this.rt.store.writeRemote(AI_KEY, choice);
    this.rt.notify();
    void this.run(run, choice)
      .catch((e) => {
        if (this.running === run) this.error = message(e);
      })
      .finally(() => {
        if (this.running !== run) return;
        this.running = null;
        if (!this.rt.closing) this.rt.notify();
      });
  }

  cancel(): void {
    this.running?.ac.abort();
    this.running = null;
    this.rt.notify();
  }

  private async run(run: NonNullable<KnowledgeCheckup['running']>, choice: SideChatModel): Promise<void> {
    const { signal } = run.ac;
    const step = (s: CheckupStep) => {
      run.step = s;
      this.rt.notify();
    };
    const gone = () => this.running !== run || this.rt.closing;
    const { newest, byProvider, signature } = await this.models(true);
    if (gone()) return;
    if (!newest.length) throw new Error('使えるモデルを確認できませんでした。ログインを確かめてください');
    step('guide');
    const found = await this.guide(newest, signature, byProvider.has('claude'), signal);
    if (gone()) return;
    step('read');
    const guide = found ? [...found, ...BUNDLED_GUIDE] : BUNDLED_GUIDE;
    const texts = this.texts();
    const settings = this.settings(byProvider);
    const reading = await this.d.assistant.diagnosePreferences({ models: newest, guide, texts: texts.map((t) => t.read), settings: settings.map((s) => s.read) }, choice, signal);
    if (gone()) return;
    if (!reading) throw new Error('診断を読み取れませんでした。もう一度試してください');
    const findings = reading.proposals.flatMap((p): CheckupFinding[] => {
      const t = texts.find((x) => x.read.ref === p.ref);
      const s = settings.find((x) => x.read.ref === p.ref);
      const at = t ?? s;
      if (!at) return [];
      // A secret in the words was hidden from the model: that place cannot be replaced to the letter.
      if (t && t.target.kind !== 'ai' && p.before && times(this.read(t.target), p.before) !== 1) return [];
      const g = p.guide === null ? null : guide[p.guide - 1]!;
      const ai = s && p.ai ? { from: s.now, to: { provider: s.now.provider, ...p.ai }, fromLabel: labelOf(s.read.options, s.now), toLabel: labelOf(s.read.options, { provider: s.now.provider, ...p.ai }) } : null;
      return [{ id: randomUUID(), target: at.target, where: at.read.where, kind: p.kind, title: p.title, why: p.why, source: g && { title: g.title, url: g.url }, before: p.before, after: tidy(this.d.redact(p.after)), ai, state: 'open', around: null }];
    });
    const sources = [...new Map(guide.map((g) => [g.url, { title: g.title, url: g.url }])).values()];
    this.newest = signature;
    this.rt.store.writeRemote(NEWEST_KEY, signature);
    this.result = { at: Date.now(), models: [...new Set(newest.map((m) => m.label))], signature, online: !!found, guideFor: found ? null : BUNDLED_FOR, sources, summary: this.d.redact(reading.summary), findings };
    this.keep();
  }

  /** The makers' guidance for these models: from their pages, kept for a while. Null when they could not be read. */
  private async guide(newest: CheckupModel[], signature: string, web: boolean, signal: AbortSignal): Promise<GuidePoint[] | null> {
    const kept = this.rt.store.readRemote<{ signature: string; at: number; points: GuidePoint[] }>(GUIDE_KEY);
    if (kept?.signature === signature && Date.now() - kept.at < GUIDE_FRESH_MS) return kept.points;
    if (!web) return null;
    const points = await this.d.assistant.researchGuidance(newest, RESEARCH_AI, signal).catch(() => null);
    if (points && !signal.aborted) this.rt.store.writeRemote(GUIDE_KEY, { signature, at: Date.now(), points });
    return points;
  }

  /** Every standing instruction, and where it stands. Secrets never reach a model. */
  private texts(): { target: Target; read: CheckupText }[] {
    const { state } = this.rt.core;
    const out: { target: Target; read: CheckupText }[] = [];
    const add = (target: Target, where: string, text: string | undefined, facts: string[] = []) => {
      const said = plain(text ?? '');
      if (said.trim()) out.push({ target, read: { ref: `T${out.length + 1}`, where, text: this.d.redact(said), facts } });
    };
    add({ kind: 'preamble' }, 'デフォルトメッセージ（全作業）', state.settings.preamble);
    for (const d of domainsInOrder(state.knowledge)) {
      const e = [...state.knowledge.entries.values()].find((x) => x.domainId === d.id);
      if (!e) continue;
      const over = e.text.length - KNOWLEDGE_LIMITS.sectionText;
      add({ kind: 'entry', id: e.id, domainId: d.id }, `こだわり「${d.name}」`, e.text, over > 0 ? [`${e.text.length}字。送られるのは先頭${KNOWLEDGE_LIMITS.sectionText}字で、末尾${over}字は届いていない。`] : []);
    }
    for (const p of state.projects.values()) add({ kind: 'project', id: p.id }, `ワークスペース「${p.name}」`, p.preamble);
    return out;
  }

  private settings(byProvider: Map<ProviderId, CheckupModel[]>): { target: Target & { kind: 'ai' }; now: SideChatModel; read: CheckupSetting }[] {
    const { settings } = this.rt.core.state;
    const all: [(Target & { kind: 'ai' })['key'], string, string, SideChatModel][] = [
      ['captureAi', '自動読み取りのAI', '指示から、繰り返し通用するこだわりだけを見分けて記録する。軽すぎると一回限りの指示まで記録する', settings.knowledge.captureAi ?? DEFAULT_AI.captureAi!],
      ['tuneAi', 'AIと整えるのAI', '人間と話しながら、こだわりの文章を書き直す', settings.knowledge.tuneAi ?? DEFAULT_AI.tuneAi!],
      ['sideChat', 'サイドチャットのAI', '作業の横で、人間の質問に答える', settings.sideChat],
      ['plannerAi', '音声入力のAI', '話した言葉を作業に分ける。人間が画面の前で待つので速さが要る', settings.voice.plannerAi],
    ];
    return all.flatMap(([key, where, job, now], i) => {
      const options = byProvider.get(now.provider);
      return options ? [{ target: { kind: 'ai' as const, key, provider: now.provider }, now: { ...now }, read: { ref: `S${i + 1}`, where, job, model: now.model, effort: now.effort, options } }] : [];
    });
  }

  // ---- what the human decides ---------------------------------------------------------------------

  private find(id: unknown): CheckupFinding {
    const f = this.result?.findings.find((x) => x.id === id);
    if (!f) throw new HttpError(404, 'この提案は、もうありません');
    return f;
  }

  /** Put these in (approved by the human). Those that no longer fit stay open; answers why. */
  apply(ids: unknown): { refused: { id: string; error: string }[] } {
    const refused: { id: string; error: string }[] = [];
    for (const id of Array.isArray(ids) ? ids.slice(0, 50) : []) {
      try {
        const f = this.find(id);
        if (f.state === 'applied') continue;
        this.put(f);
        f.state = 'applied';
      } catch (e) {
        refused.push({ id: String(id), error: message(e) });
      }
    }
    this.keep();
    return { refused };
  }

  /** Leave it as it is; or (false) offer it again. */
  skip(id: unknown, skipped: boolean): void {
    const f = this.find(id);
    if (f.state === 'applied') throw new HttpError(409, 'すでに入れています');
    f.state = skipped ? 'skipped' : 'open';
    this.keep();
  }

  undo(id: unknown): void {
    const f = this.find(id);
    if (f.state !== 'applied') return;
    this.takeBack(f);
    f.state = 'open';
    f.around = null;
    this.keep();
  }

  private read(t: Exclude<Target, { kind: 'ai' }>): string {
    const { state } = this.rt.core;
    if (t.kind === 'preamble') return plain(state.settings.preamble ?? '');
    if (t.kind === 'project') {
      const p = state.projects.get(t.id);
      if (!p) throw new HttpError(409, 'このワークスペースは、もうありません');
      return plain(p.preamble ?? '');
    }
    if (!state.knowledge.domains.has(t.domainId)) throw new HttpError(409, 'この領域は、もうありません');
    return plain(this.entry(t)?.text ?? '');
  }

  /** A section has one text; it may have been made anew under another id since. */
  private entry(t: Target & { kind: 'entry' }) {
    const { entries } = this.rt.core.state.knowledge;
    return entries.get(t.id) ?? [...entries.values()].find((e) => e.domainId === t.domainId);
  }

  private write(t: Exclude<Target, { kind: 'ai' }>, text: string): void {
    const { core } = this.rt;
    if (t.kind !== 'entry' && text.length > PREAMBLE_MAX) throw new HttpError(409, `デフォルトメッセージは${PREAMBLE_MAX.toLocaleString('ja-JP')}字までです`);
    if (t.kind === 'preamble') core.setSettings({ preamble: text });
    else if (t.kind === 'project') core.setProjectOptions(t.id, { preamble: text });
    else {
      const e = this.entry(t);
      if (!text.trim()) return void (e && this.d.knowledge.removeEntry(e.id));
      if (e) this.d.knowledge.updateEntry(e.id, { text });
      else this.d.knowledge.addEntry({ domainId: t.domainId, text });
    }
  }

  private aiNow(key: (Target & { kind: 'ai' })['key']): SideChatModel {
    const { settings } = this.rt.core.state;
    if (key === 'sideChat') return settings.sideChat;
    if (key === 'plannerAi') return settings.voice.plannerAi;
    return settings.knowledge[key] ?? DEFAULT_AI[key]!;
  }

  private setAi(t: Target & { kind: 'ai' }, from: SideChatModel, to: SideChatModel): void {
    const now = this.aiNow(t.key);
    if (now.provider !== from.provider || now.model !== from.model || now.effort !== from.effort) throw new HttpError(409, '診断のあとで設定が変わっています。もう一度診断してください');
    const { core } = this.rt;
    if (t.key === 'sideChat') core.setSettings({ sideChat: to });
    else if (t.key === 'plannerAi') core.setSettings({ voice: { ...core.state.settings.voice, plannerAi: to } });
    else core.setSettings({ knowledge: { ...core.state.settings.knowledge, [t.key]: to } });
  }

  private put(f: CheckupFinding): void {
    if (f.target.kind === 'ai') return this.setAi(f.target, f.ai!.from, f.ai!.to);
    const now = this.read(f.target);
    if (!f.before) {
      // At the end, as a paragraph of its own.
      const base = now.trimEnd();
      const text = base ? `\n\n${f.after.trim()}` : f.after.trim();
      this.write(f.target, base + text);
      f.after = text;
      f.around = { head: base.slice(-AROUND), was: '', tail: '' };
      return;
    }
    if (times(now, f.before) !== 1) throw new HttpError(409, '診断のあとで文章が変わっています。もう一度診断してください');
    let from = now.indexOf(f.before);
    let to = from + f.before.length;
    if (!f.after) {
      // Taken out: the line ends that set it apart go along, so that no hole is left.
      const [above, below] = [/\n*$/.exec(now.slice(0, from))![0].length, /^\n*/.exec(now.slice(to))![0].length];
      if (from === 0) to += below;
      else if (to + below === now.length) from -= above;
      else if (above) to += Math.min(above, below);
    }
    const next = now.slice(0, from) + f.after + now.slice(to);
    this.write(f.target, next);
    f.around = { head: next.slice(0, from).slice(-AROUND), was: now.slice(from, to), tail: next.slice(from + f.after.length).slice(0, AROUND) };
  }

  private takeBack(f: CheckupFinding): void {
    if (f.target.kind === 'ai') return this.setAi(f.target, f.ai!.to, f.ai!.from);
    const now = this.read(f.target);
    const { head, was, tail } = f.around ?? { head: '', was: f.before, tail: '' };
    const at = placeOf(now, head, f.after, tail);
    if (at < 0) throw new HttpError(409, 'そのあとで文章が変わったため、戻せません。こだわりの画面で直してください');
    this.write(f.target, now.slice(0, at) + was + now.slice(at + f.after.length));
  }
}
