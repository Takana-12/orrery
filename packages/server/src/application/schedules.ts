// Schedules: things that happen by themselves at set times (every morning at 9, every 2 hours, once on Friday at 18:00)
// in a workspace. A schedule is one of two kinds:
//
//  agent   each run is an ordinary piece of work (Sessions.start) with the schedule's instruction: it waits for a slot
//          like any other, shows on the home screen and in the inbox, and can be talked to afterwards.
//  script  each run executes the schedule's own JavaScript file (infrastructure/script-runner.ts) in the workspace's
//          folder. What it prints is the result; if the schedule has an instruction, a helper model writes the output up
//          as it says ("今日のコミットを3行で") before it is sent. No agent, no slot, no worktree: cheap enough to run
//          every hour. Printing nothing means "nothing to report": that run sends nothing.
//
// What a run leaves can be sent to a webhook (a Discord / Slack channel, or any endpoint taking JSON) when it ends, so
// the human need not open Orrery to read it. A schedule can also carry environment variables of its own (e.g. a token
// the work or the script needs), given to its runs on top of the workspace's. The webhook address and those values are
// secrets: kept encrypted by Secrets under the schedule's scope, never in the schedule's own record, never on screen.
//
// Script schedules are usually made by asking for one in ordinary work: the agent is told how (schedule-brief.ts) and
// ends its reply with an `orrery-schedule` block; intake() takes the script in and adds the schedule turned off, with
// the settings it needs (`needs`) listed for the human to fill in before it can be turned on.
//
// Timing: the composition root calls tick() every few seconds. A run that came due while the app was not running
// happens once at the next start (not once per missed time). A run does not start while the previous run of the same
// schedule is still working (it is recorded as skipped), so a short interval cannot pile work up.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PROVIDER_IDS, enabledProviders, nextRunAt, settleRule } from '#core';
import type { AgentSession, ProviderId, ScheduleRule, SideChatModel } from '#core';
import type { SummaryInput } from '../../../provider-shared/src/schedule-summary.ts';
import type { RunScript } from '../infrastructure/script-runner.ts';
import { checkHookUrl, hookKind, hookLabel } from '../infrastructure/webhook.ts';
import type { HookMessage } from '../infrastructure/webhook.ts';
import { HttpError } from './errors.ts';
import type { Journal } from './journal.ts';
import { message } from './runtime.ts';
import type { Runtime } from './runtime.ts';
import { PROPOSAL_DIR, PROPOSAL_FENCE, readProposals } from './schedule-brief.ts';
import { Secrets, scheduleEnvScope, scheduleHookScope } from './secrets.ts';
import type { Sessions, StartSessionInput } from './sessions.ts';

/** The name the webhook address is kept under in its scope (what redaction shows in its place). */
const HOOK_NAME = 'WEBHOOK_URL';
/** Runs remembered per schedule, newest first. */
const KEEP_RUNS = 20;
const NAME_MAX = 80;
const PROMPT_MAX = 20_000;
/** Longest script kept. */
export const SCRIPT_MAX = 200_000;
/** A script that runs longer than this is stopped. */
const SCRIPT_TIMEOUT_MS = 10 * 60_000;
/** Most of a script's output read; the rest is dropped. */
const SCRIPT_OUTPUT_MAX = 200_000;
/** What a run keeps of what it sent, for the screen. */
const KEEP_OUTPUT = 6000;
const NEEDS_MAX = 20;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ID = /^[\w-]{6,64}$/;
/** States in which a run is still the agent's (a new run of the same schedule waits for it to end). */
const BUSY = new Set(['queued', 'running', 'waiting_for_user']);
/** A reply that ended this long before the app started is not taken in again (it was, or was refused, back then). */
const INTAKE_WINDOW_MS = 10 * 60_000;
/** The helper model a script's output is written up with when the schedule names none. */
const SUMMARY_DEFAULT_MODEL: Record<ProviderId, string> = { claude: 'sonnet', codex: '' };

/** Sending the result: none (no webhook, or nothing to send), waiting for the run to end, being sent, sent, failed. */
export type DeliveryPhase = 'none' | 'waiting' | 'sending' | 'sent' | 'failed';
export type ScheduleKind = 'agent' | 'script';

export interface ScheduleRun {
  at: number;
  /** The work it started (null: it did not start, or the schedule is a script). */
  sessionId: string | null;
  /**
   * started: work was started (a script: it is running). done: a script ran and its result was made.
   * skipped: the previous run was still working. failed: it could not be started, or the script failed.
   */
  outcome: 'started' | 'done' | 'skipped' | 'failed';
  error: string | null;
  delivery: { phase: DeliveryPhase; at: number | null; error: string | null };
  /** Put away by the schedule's "済んだら片付ける" once nothing was left for the human. */
  tidied?: boolean;
  /** A script run still going: the script is running, or its output is being written up. */
  phase?: 'running' | 'summarizing' | null;
  /** A script run: what it sent (or would have sent), redacted and cut. '' = the script printed nothing. */
  output?: string;
}

/** Settings a schedule cannot run well without: variables that must have a value, and whether it needs a webhook. */
export interface ScheduleNeeds {
  env: { name: string; note: string }[];
  webhook: boolean;
}

export interface Schedule {
  id: string;
  kind: ScheduleKind;
  /** Empty: named from the instruction (agent: as new work is). */
  name: string;
  /** agent: the instruction. script: how its output is written up before it is sent ('' = sent as printed). */
  prompt: string;
  /** script: the JavaScript (ESM) it runs. '' for an agent schedule. */
  script: string;
  needs: ScheduleNeeds;
  /** The work whose reply made it (and the turn), or null when it was made on the schedules screen. */
  source: { sessionId: string; turn: number } | null;
  projectId: string;
  /** agent: who does the work. script: who writes the output up. */
  provider: ProviderId;
  /** '' = the agent's own default (script: a mid-sized model). */
  model: string;
  effort: string;
  rule: ScheduleRule;
  enabled: boolean;
  /** Put a run away by itself when it finished and nothing is left for the human (its result was sent, if there is a webhook). */
  tidy: boolean;
  createdAt: number;
  updatedAt: number;
  /** When it runs next; null while it is off (or a one-off that has run). */
  nextAt: number | null;
  runs: ScheduleRun[];
}

/** A save from the screen. For a new schedule everything but id/hook/env is required; for an existing one, what is left out stays. */
export interface ScheduleInput {
  id?: unknown;
  kind?: unknown;
  name?: unknown;
  prompt?: unknown;
  script?: unknown;
  needs?: unknown;
  projectId?: unknown;
  provider?: unknown;
  model?: unknown;
  effort?: unknown;
  rule?: unknown;
  enabled?: unknown;
  tidy?: unknown;
  /** The webhook address: a URL sets it, '' or null removes it, left out keeps it. */
  hook?: unknown;
  /** The schedule's own environment variables to change: { NAME: value } sets, { NAME: null } removes. */
  env?: unknown;
}

export interface ScheduleDeps {
  sessions: Sessions;
  secrets: Secrets;
  journal: Journal;
  /** Send a message to a webhook (infrastructure/webhook.ts postHook; tests give their own). */
  post: (url: string, m: HookMessage) => Promise<void>;
  /** Run a script file (infrastructure/script-runner.ts; tests give their own). */
  runScript: RunScript;
  /** Write a script's output up as asked (Assistant.summarizeOutput). Null: could not; the output is sent as printed. */
  summarize: (input: SummaryInput, choice: SideChatModel) => Promise<string | null>;
  /** Folder the scripts are written to before they run. */
  scriptDir: string;
  now?: () => number;
}

/** What a schedule's `needs` may be, made exact (names checked, once each, notes short). */
export function settleNeeds(input: unknown): ScheduleNeeds {
  const r = input as { env?: unknown; webhook?: unknown } | null;
  if (!r || typeof r !== 'object') return { env: [], webhook: false };
  const env: ScheduleNeeds['env'] = [];
  for (const e of Array.isArray(r.env) ? r.env : []) {
    const name = typeof e === 'string' ? e : (e as { name?: unknown } | null)?.name;
    if (typeof name !== 'string' || !ENV_NAME.test(name) || env.some((x) => x.name === name)) continue;
    const note = typeof e === 'object' && e ? String((e as { note?: unknown }).note ?? '') : '';
    env.push({ name, note: note.replace(/\s+/g, ' ').trim().slice(0, 200) });
    if (env.length >= NEEDS_MAX) break;
  }
  return { env, webhook: r.webhook === true };
}

/** How long a message the destination shows in full: what a summary is asked to stay within. */
function limitFor(hook: string | null): number {
  const kind = hook ? hookKind(hook) : 'generic';
  return kind === 'discord' ? 9000 : kind === 'slack' ? 3800 : 8000;
}

const iso = (t: number) => new Date(t).toISOString();

export class Schedules {
  private readonly list = new Map<string, Schedule>();
  /** Script schedules whose script is running right now. */
  private readonly running = new Set<string>();
  /** Replies already looked at for schedules: `${sessionId}:${turn}`. */
  private readonly seen = new Set<string>();
  private readonly rt: Runtime;
  private readonly d: ScheduleDeps;
  private readonly now: () => number;
  private readonly startedAt: number;

  constructor(rt: Runtime, deps: ScheduleDeps) {
    this.rt = rt;
    this.d = deps;
    this.now = deps.now ?? Date.now;
    // In the core's clock (the one sessions' times are in), not the schedules' own.
    this.startedAt = Date.now();
    for (const sc of rt.store.readSchedules<Schedule>()) {
      for (const r of sc.runs ?? []) {
        // A result that was being sent when the app stopped is sent again.
        if (r.delivery?.phase === 'sending') r.delivery.phase = 'waiting';
        // A script that was running when the app stopped did not finish.
        if (r.phase) {
          r.phase = null;
          r.outcome = 'failed';
          r.error = 'アプリが止まったため、途中で終わりました';
          if (r.delivery?.phase === 'waiting') r.delivery.phase = 'none';
        }
      }
      this.list.set(sc.id, { ...sc, kind: sc.kind ?? 'agent', script: sc.script ?? '', needs: sc.needs ?? { env: [], webhook: false }, source: sc.source ?? null, runs: sc.runs ?? [] });
    }
  }

  private mustSchedule(id: string): Schedule {
    const sc = this.list.get(id);
    if (!sc) throw new HttpError(404, '該当するスケジュールがありません');
    return sc;
  }

  private persist(sc: Schedule): void {
    this.rt.store.saveSchedule(sc);
  }

  /** The address results go to, or null. */
  private hookOf(id: string): string | null {
    return this.d.secrets.scoped(scheduleHookScope(id))[HOOK_NAME] ?? null;
  }

  /**
   * The settings a schedule still lacks: variables named in its needs with no value in the schedule or its workspace,
   * and the webhook. `env` / `hook`: changes about to be saved.
   */
  private missing(id: string, projectId: string, needs: ScheduleNeeds, env: [string, string | null][] = [], hook?: string | null): { env: string[]; hook: boolean } {
    const own = new Set(Object.keys(this.d.secrets.scoped(scheduleEnvScope(id))));
    for (const [k, v] of env) if (v === null) own.delete(k); else own.add(k);
    const names = new Set([...own, ...Object.keys(this.d.secrets.envFor(projectId))]);
    return { env: needs.env.map((e) => e.name).filter((n) => !names.has(n)), hook: needs.webhook && !(hook === undefined ? this.hookOf(id) : hook) };
  }

  /** What the screen is sent: the schedules, oldest first, with what may be known of their secrets (never the values). */
  view() {
    const st = this.rt.core.state;
    return [...this.list.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((sc) => {
        const hook = this.hookOf(sc.id);
        const last = sc.runs[0]?.sessionId ? st.sessions.get(sc.runs[0].sessionId) : undefined;
        const lack = this.missing(sc.id, sc.projectId, sc.needs);
        return {
          ...sc,
          runs: sc.runs.slice(0, 5),
          projectName: st.projects.get(sc.projectId)?.name ?? '?',
          hook: hook ? hookLabel(hook) : null,
          env: this.d.secrets.scopedNames(scheduleEnvScope(sc.id)),
          /** Variables its needs name that have no value yet (in the schedule or its workspace). */
          missingEnv: lack.env,
          /** It needs a webhook and has none. */
          hookMissing: lack.hook,
          /** Its latest run is still working. */
          busy: sc.kind === 'script' ? this.running.has(sc.id) : !!last && BUSY.has(last.lifecycle),
        };
      });
  }

  /** Make a schedule, or change one. Everything is checked before anything is changed. Answers its id. */
  save(input: ScheduleInput): string {
    return this.apply(input);
  }

  /** save(), and for a schedule an agent handed over, the reply it came from. */
  private apply(input: ScheduleInput, source?: Schedule['source']): string {
    const { rt } = this;
    const at = this.now();
    const id = input.id === undefined || input.id === null || input.id === '' ? randomUUID() : String(input.id);
    if (!ID.test(id)) throw new HttpError(400, 'スケジュールの id が不正です');
    const was = this.list.get(id);
    const pick = <T>(v: unknown, keep: T | undefined, read: (v: unknown) => T, what: string): T => {
      if (v === undefined) {
        if (keep === undefined) throw new HttpError(400, `${what}がありません`);
        return keep;
      }
      return read(v);
    };
    const kind = pick(input.kind, was?.kind ?? 'agent', (v) => {
      if (v !== 'agent' && v !== 'script') throw new HttpError(400, 'スケジュールの種類が不正です');
      return v;
    }, '種類');
    const prompt = pick(input.prompt, was?.prompt ?? (kind === 'script' ? '' : undefined), (v) => String(v ?? '').trim(), '指示文');
    if (kind === 'agent' && !prompt) throw new HttpError(400, '指示文が空です');
    if (prompt.length > PROMPT_MAX) throw new HttpError(400, kind === 'script' ? 'まとめ方が長すぎます' : '指示文が長すぎます');
    const script = pick(input.script, was?.script ?? (kind === 'agent' ? '' : undefined), (v) => String(v ?? '').replace(/\r\n/g, '\n'), 'スクリプト');
    if (kind === 'script' && !script.trim()) throw new HttpError(400, 'スクリプトが空です');
    if (script.length > SCRIPT_MAX) throw new HttpError(400, 'スクリプトが長すぎます');
    const needs = pick(input.needs, was?.needs ?? { env: [], webhook: false }, settleNeeds, '必要な設定');
    const name = pick(input.name, was?.name ?? '', (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX), '名前');
    const projectId = pick(input.projectId, was?.projectId, (v) => String(v ?? ''), 'ワークスペース');
    if (!rt.core.state.projects.has(projectId)) throw new HttpError(404, 'ワークスペースが見つかりません');
    const provider = pick(input.provider, was?.provider, (v) => v as ProviderId, 'AI');
    if (!PROVIDER_IDS.includes(provider)) throw new HttpError(400, 'AI が不正です');
    const model = pick(input.model, was?.model ?? '', (v) => String(v ?? '').trim().slice(0, 120), 'モデル');
    const effort = pick(input.effort, was?.effort ?? '', (v) => String(v ?? '').trim().slice(0, 40), '思考量');
    const rule = pick(input.rule, was?.rule, (v) => {
      const r = settleRule(v);
      if (!r) throw new HttpError(400, 'いつ実行するかが不正です');
      return r;
    }, 'いつ実行するか');
    const enabled = pick(input.enabled, was?.enabled ?? true, (v) => v !== false, 'オン・オフ');
    const tidy = pick(input.tidy, was?.tidy ?? true, (v) => v !== false, '片付け');
    if (enabled && rule.kind === 'once' && rule.at <= at && (!was || input.rule !== undefined || !was.enabled)) throw new HttpError(400, '過ぎた日時は選べません');
    // Secrets: checked now, written below with everything else.
    let hook: string | null | undefined;
    if (input.hook !== undefined) {
      if (input.hook === null || input.hook === '') hook = null;
      else {
        const c = checkHookUrl(input.hook);
        if ('error' in c) throw new HttpError(400, c.error);
        hook = c.url;
      }
    }
    const env: [string, string | null][] = [];
    if (input.env !== undefined && input.env !== null) {
      if (typeof input.env !== 'object' || Array.isArray(input.env)) throw new HttpError(400, '環境変数の形が不正です');
      for (const [k, v] of Object.entries(input.env as Record<string, unknown>)) {
        if (v === null) env.push([k, null]);
        else {
          Secrets.check(k, v);
          env.push([k, v as string]);
        }
      }
    }
    // A schedule that lacks what it needs is not turned on: its runs could only fail.
    if (enabled) {
      const lack = this.missing(id, projectId, needs, env, hook);
      const names = [...lack.env, ...(lack.hook ? ['Webhook の送り先'] : [])];
      if (names.length) throw new HttpError(400, `オンにする前に設定してください: ${names.join('、')}`);
    }

    // When it runs next: worked out again when the rule changed or it was turned (back) on; otherwise as it was.
    const ruleChanged = !was || JSON.stringify(was.rule) !== JSON.stringify(rule);
    const nextAt = !enabled ? null : ruleChanged || !was?.enabled || was.nextAt === null ? nextRunAt(rule, at) : was.nextAt;
    const sc: Schedule = {
      id, kind, name, prompt, script, needs, source: source ?? was?.source ?? null, projectId, provider, model, effort, rule,
      enabled: enabled && nextAt !== null, tidy, createdAt: was?.createdAt ?? at, updatedAt: at, nextAt, runs: was?.runs ?? [],
    };
    if (hook !== undefined) this.d.secrets.setScoped(scheduleHookScope(id), HOOK_NAME, hook);
    for (const [k, v] of env) this.d.secrets.setScoped(scheduleEnvScope(id), k, v);
    this.list.set(id, sc);
    this.persist(sc);
    rt.notify();
    return id;
  }

  /** Forget a schedule, its webhook, its variables and its script file. The work it started stays as it is. */
  remove(id: string): void {
    this.mustSchedule(id);
    this.list.delete(id);
    this.rt.store.deleteSchedule(id);
    this.d.secrets.dropScope(scheduleEnvScope(id));
    this.d.secrets.dropScope(scheduleHookScope(id));
    try {
      rmSync(this.scriptFile(id), { force: true });
    } catch {}
    this.rt.notify();
  }

  /**
   * Run it now, whatever its times (also while it is off). When it runs next is not changed. Answers the work's id
   * (null for a script: it runs here, and its result shows on its row).
   */
  async runNow(id: string): Promise<string | null> {
    const sc = this.mustSchedule(id);
    if (sc.kind === 'script') {
      // Read at once: a script that fails later says so on its row (and to its webhook), not as a refused click.
      const run = this.fireScript(sc, true);
      if (run.outcome === 'failed') throw new HttpError(409, run.error ?? '始められませんでした');
      return null;
    }
    const run = await this.fire(sc, true);
    if (run.outcome !== 'started' || !run.sessionId) throw new HttpError(409, run.error ?? '始められませんでした');
    return run.sessionId;
  }

  /**
   * Send a test message, so the human sees at once that the address works. `url`: an address being typed (not saved
   * yet); left out, the schedule's saved one.
   */
  async testHook(input: { id?: unknown; url?: unknown }): Promise<void> {
    const id = input.id ? String(input.id) : '';
    const sc = id ? this.list.get(id) : undefined;
    let url: string | null;
    if (input.url !== undefined && input.url !== null && input.url !== '') {
      const c = checkHookUrl(input.url);
      if ('error' in c) throw new HttpError(400, c.error);
      url = c.url;
    } else url = id ? this.hookOf(id) : null;
    if (!url) throw new HttpError(400, 'Webhook の URL がありません');
    const title = sc ? this.labelOf(sc) : 'スケジュール';
    try {
      await this.d.post(url, { title, workspace: sc ? this.rt.core.state.projects.get(sc.projectId)?.name ?? '' : '', text: 'Orrery からのテスト送信です。このスケジュールの結果はここに届きます。', ok: true });
    } catch (e) {
      throw new HttpError(502, this.d.secrets.redact(message(e)));
    }
  }

  /** Start whatever has come due. Called every few seconds. */
  tick(): void {
    if (this.rt.closing) return;
    const at = this.now();
    for (const sc of this.list.values()) {
      if (!sc.enabled || sc.nextAt === null || sc.nextAt > at) continue;
      // The next time is settled before the run starts, so a slow start can never fire the same time twice.
      sc.nextAt = nextRunAt(sc.rule, at);
      if (sc.nextAt === null) sc.enabled = false;
      this.persist(sc);
      void this.fire(sc, false);
    }
  }

  private labelOf(sc: Schedule): string {
    return sc.name || sc.prompt.replace(/\s+/g, ' ').slice(0, 40) || 'スクリプト';
  }

  private scriptFile(id: string): string {
    return join(this.d.scriptDir, `${id}.mjs`);
  }

  private record(sc: Schedule, run: ScheduleRun): void {
    sc.runs.unshift(run);
    sc.runs.length = Math.min(sc.runs.length, KEEP_RUNS);
    this.persist(sc);
    this.rt.notify();
  }

  /** One run: start the work or the script (or say why not). `manual`: the human pressed run now. */
  private async fire(sc: Schedule, manual: boolean): Promise<ScheduleRun> {
    if (sc.kind === 'script') return this.fireScript(sc, manual);
    const { rt } = this;
    const st = rt.core.state;
    const hook = this.hookOf(sc.id);
    const run: ScheduleRun = { at: this.now(), sessionId: null, outcome: 'started', error: null, delivery: { phase: hook ? 'waiting' : 'none', at: null, error: null } };
    const last = sc.runs.find((r) => r.sessionId);
    const prev = last?.sessionId ? st.sessions.get(last.sessionId) : undefined;
    const fail = (why: string) => {
      run.outcome = 'failed';
      run.error = why;
      return run;
    };
    if (!manual && prev && BUSY.has(prev.lifecycle)) {
      run.outcome = 'skipped';
      run.error = '前回の実行がまだ終わっていなかったため、見送りました';
      run.delivery.phase = 'none';
    } else if (!st.projects.has(sc.projectId)) fail('ワークスペースが見つかりません');
    else if (!enabledProviders(st.settings).includes(sc.provider)) fail('このスケジュールのAIは「使うAI」でオフになっています');
    if (run.outcome !== 'started') {
      this.record(sc, run);
      if (run.outcome === 'failed') this.deliver(sc, run, { ok: false, text: run.error ?? '' });
      return run;
    }
    this.record(sc, run);
    try {
      const project = st.projects.get(sc.projectId)!;
      // As voice input does: the workspace's own approval setting, where the agent has it (Codex has no "edits").
      const approvalMode = project.approvalMode === 'edits' && sc.provider !== 'claude' ? 'ask' : project.approvalMode;
      const input: StartSessionInput = { projectId: sc.projectId, provider: sc.provider, prompt: sc.prompt, title: sc.name || undefined, model: sc.model || null, effort: sc.effort || null, approvalMode, scheduleId: sc.id };
      run.sessionId = await this.d.sessions.start(input);
      this.d.journal.write(run.sessionId, 'system', `スケジュール「${this.labelOf(sc)}」${manual ? 'を「今すぐ実行」で' : 'の予定どおりに'}始めた作業です。${hook ? '返答が終わったら、結果を Webhook に送ります。' : ''}`);
    } catch (e) {
      fail(this.d.secrets.redact(message(e)));
      this.deliver(sc, run, { ok: false, text: run.error ?? '' });
    }
    this.persist(sc);
    rt.notify();
    return run;
  }

  /** One run of a script schedule: answers as soon as it has started (or why it did not); the script runs on. */
  private fireScript(sc: Schedule, manual: boolean): ScheduleRun {
    const hook = this.hookOf(sc.id);
    const run: ScheduleRun = { at: this.now(), sessionId: null, outcome: 'started', phase: 'running', output: '', error: null, delivery: { phase: hook ? 'waiting' : 'none', at: null, error: null } };
    if (this.running.has(sc.id)) {
      if (manual) throw new HttpError(409, 'まだ前回の実行が終わっていません');
      Object.assign(run, { outcome: 'skipped', phase: null, error: '前回の実行がまだ終わっていなかったため、見送りました' });
      run.delivery.phase = 'none';
      this.record(sc, run);
      return run;
    }
    if (!this.rt.core.state.projects.has(sc.projectId)) {
      Object.assign(run, { outcome: 'failed', phase: null, error: 'ワークスペースが見つかりません' });
      this.record(sc, run);
      this.deliver(sc, run, { ok: false, text: run.error! });
      return run;
    }
    this.running.add(sc.id);
    this.record(sc, run);
    void this.execute(sc, run)
      .catch((e) => {
        Object.assign(run, { outcome: 'failed', phase: null, error: this.d.secrets.redact(message(e)) });
        this.deliver(sc, run, { ok: false, text: run.error! });
      })
      .finally(() => {
        this.running.delete(sc.id);
        if (this.list.get(sc.id) === sc) this.persist(sc);
        this.rt.notify();
      });
    return run;
  }

  /** Run the script, write its output up if asked, and send it. */
  private async execute(sc: Schedule, run: ScheduleRun): Promise<void> {
    const { secrets } = this.d;
    const project = this.rt.core.state.projects.get(sc.projectId)!;
    const file = this.scriptFile(sc.id);
    mkdirSync(this.d.scriptDir, { recursive: true });
    writeFileSync(file, sc.script);
    const lastOk = sc.runs.find((r) => r !== run && r.outcome === 'done');
    const env = {
      ...secrets.envForWork({ projectId: sc.projectId, scheduleId: sc.id }),
      ORRERY_SCHEDULE_NAME: this.labelOf(sc),
      ORRERY_WORKSPACE: project.rootPath,
      ORRERY_RUN_AT: iso(run.at),
      ORRERY_LAST_RUN_AT: lastOk ? iso(lastOk.at) : '',
    };
    const r = await this.d.runScript(file, project.rootPath, env, { timeoutMs: SCRIPT_TIMEOUT_MS, maxOutput: SCRIPT_OUTPUT_MAX });
    if (!r.ok) {
      const why = secrets.redact(r.stderr.trim() || (r.exitCode === null ? '止まりました' : `終了コード ${r.exitCode} で終わりました`));
      Object.assign(run, { outcome: 'failed', phase: null, error: why.slice(-1500) });
      this.deliver(sc, run, { ok: false, text: why.slice(-1500) });
      return;
    }
    const out = secrets.redact(r.stdout.trim());
    if (!out) {
      // Printing nothing is how a script says there is nothing to report this time.
      Object.assign(run, { outcome: 'done', phase: null, output: '' });
      run.delivery.phase = 'none';
      return;
    }
    let text = out;
    if (sc.prompt.trim()) {
      run.phase = 'summarizing';
      this.persist(sc);
      this.rt.notify();
      const hook = this.hookOf(sc.id);
      const enabled = enabledProviders(this.rt.core.state.settings).includes(sc.provider);
      const summary = enabled
        ? await this.d.summarize({ instruction: sc.prompt, output: out, name: this.labelOf(sc), limit: limitFor(hook) }, { provider: sc.provider, model: sc.model || SUMMARY_DEFAULT_MODEL[sc.provider], effort: sc.effort }).catch(() => null)
        : null;
      if (summary) text = secrets.redact(summary);
      else {
        run.error = enabled ? 'AI でまとめられなかったため、出力をそのまま送りました' : 'まとめる AI が「使うAI」でオフのため、出力をそのまま送りました';
        text = `（${run.error.replace(/送りました$/, '送ります')}）\n${out}`;
      }
    }
    Object.assign(run, { outcome: 'done', phase: null, output: text.slice(0, KEEP_OUTPUT) });
    this.deliver(sc, run, { ok: true, text });
  }

  /** Send a run's result (or why it failed) to the schedule's webhook, once. */
  private deliver(sc: Schedule, run: ScheduleRun, m: { ok: boolean; text: string }): void {
    const url = this.hookOf(sc.id);
    if (!url || run.delivery.phase === 'sending' || run.delivery.phase === 'sent') {
      if (!url) run.delivery.phase = 'none';
      return;
    }
    run.delivery = { phase: 'sending', at: null, error: null };
    this.persist(sc);
    const workspace = this.rt.core.state.projects.get(sc.projectId)?.name ?? '';
    const title = (run.sessionId && this.rt.core.state.tasks.get(this.rt.core.state.sessions.get(run.sessionId)?.taskId ?? '')?.title) || this.labelOf(sc);
    this.d.post(url, { title, workspace, text: m.text, ok: m.ok, sessionId: run.sessionId }).then(
      () => {
        run.delivery = { phase: 'sent', at: this.now(), error: null };
        if (run.sessionId) this.d.journal.write(run.sessionId, 'system', '結果を Webhook に送りました。');
      },
      (e) => {
        const why = this.d.secrets.redact(message(e));
        run.delivery = { phase: 'failed', at: this.now(), error: why };
        if (run.sessionId) this.d.journal.write(run.sessionId, 'system', `結果を Webhook に送れませんでした: ${why}`);
      },
    ).finally(() => {
      if (this.list.get(sc.id) === sc) this.persist(sc);
      this.rt.notify();
      this.onChange();
    });
  }

  /**
   * Called on every state change: send the result of each run whose reply has ended, put away the runs that are
   * finished with nothing left for the human (when the schedule says so), and take in schedules handed over in replies.
   */
  onChange(): void {
    if (this.rt.closing) return;
    const st = this.rt.core.state;
    for (const sc of this.list.values()) {
      for (const run of sc.runs) {
        if (run.outcome !== 'started' || !run.sessionId) continue;
        const s = st.sessions.get(run.sessionId);
        if (!s) continue;
        if (run.delivery.phase === 'waiting') {
          if (s.lifecycle === 'turn_finished' && !this.d.sessions.hasDeferred(s.id)) {
            this.deliver(sc, run, { ok: true, text: s.lastText?.trim() || this.rt.store.turnReplies(s.id) });
          } else if ((s.lifecycle === 'error' || s.lifecycle === 'interrupted' || s.lifecycle === 'unknown') && !s.usageResume) {
            this.deliver(sc, run, { ok: false, text: s.error ?? (s.lifecycle === 'interrupted' ? '中断されました' : '状況が分からなくなりました') });
          }
        }
        if (sc.tidy && !run.tidied && (run.delivery.phase === 'none' || run.delivery.phase === 'sent') && this.leftNothing(s.id)) {
          run.tidied = true;
          this.persist(sc);
          this.d.journal.write(s.id, 'system', 'スケジュールの「済んだら片付ける」に従って、完了にして片付けました（アーカイブからいつでも戻せます）。');
          void this.d.sessions.setAccepted(s.id, true).catch(() => {});
        }
      }
    }
    for (const s of st.sessions.values()) {
      if (s.lifecycle !== 'turn_finished' || s.scheduleId || !s.lastText?.includes('```' + PROPOSAL_FENCE)) continue;
      if (s.lifecycleSince < this.startedAt - INTAKE_WINDOW_MS) continue;
      const key = `${s.id}:${s.lifecycleSince}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      if ([...this.list.values()].some((sc) => sc.source?.sessionId === s.id && sc.source.turn === s.lifecycleSince)) continue;
      this.intake(s);
    }
  }

  /**
   * Take in the schedules an agent handed over at the end of its reply (schedule-brief.ts): the script file it wrote
   * is read into the schedule (and removed from the folder), and the schedule is added turned off, or updated if the
   * same work handed it over before. What happened is written in the work's record.
   */
  private intake(s: AgentSession): void {
    const notes: string[] = [];
    readProposals(s.lastText ?? '').forEach((raw, i) => {
      try {
        if (typeof raw === 'string') throw new Error(raw);
        const rel = String(raw.script ?? '').trim();
        if (!rel) throw new Error('script（スクリプトのファイル）がありません');
        const file = resolve(s.cwd, rel);
        const inside = relative(s.cwd, file);
        if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new Error(`スクリプトは作業フォルダの中に置いてください: ${rel}`);
        if (!['.mjs', '.js'].includes(extname(file).toLowerCase())) throw new Error(`スクリプトは .mjs のファイルにしてください: ${rel}`);
        if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`スクリプトのファイルが見つかりません: ${rel}`);
        if (statSync(file).size > SCRIPT_MAX) throw new Error('スクリプトが長すぎます');
        const script = readFileSync(file, 'utf8');
        const rule = settleRule(raw.rule);
        if (!rule) throw new Error('rule（いつ実行するか）が読めません');
        const id = `sp-${s.id.replace(/[^\w-]/g, '').slice(0, 50)}-${i}`;
        const was = this.list.get(id);
        const needs = settleNeeds({ env: raw.env, webhook: raw.webhook !== false });
        // An update keeps what the human set (where, who writes it up, on or off); it is turned off only if it now lacks something.
        const projectId = was?.projectId ?? s.projectId;
        const lack = this.missing(id, projectId, needs);
        const enabled = !!was?.enabled && !lack.env.length && !lack.hook;
        this.apply({
          id, kind: 'script', name: String(raw.name ?? ''), prompt: String(raw.summary ?? '').slice(0, PROMPT_MAX), script, needs, rule,
          projectId, provider: was?.provider ?? s.provider, model: was?.model ?? '', effort: was?.effort ?? '', enabled, tidy: true,
        }, { sessionId: s.id, turn: s.lifecycleSince });
        this.removeImported(file, s.cwd);
        const sc = this.list.get(id)!;
        const todo = [...lack.env, ...(lack.hook ? ['Webhook の送り先'] : [])];
        notes.push(`スケジュール「${this.labelOf(sc)}」を${was ? '更新しました' : 'オフの状態で追加しました'}（スケジュール画面）。${todo.length ? `オンにする前に設定するもの: ${todo.join('、')}。` : ''}${was?.enabled && !enabled ? '必要な設定が足りなくなったため、オフにしました。' : ''}`);
      } catch (e) {
        notes.push(`返答の orrery-schedule ブロック${i + 1}つ目を取り込めませんでした: ${this.d.secrets.redact(message(e))}`);
      }
    });
    if (notes.length) this.d.journal.write(s.id, 'system', notes.join('\n'));
  }

  /** A script taken in from the agent's folder is removed from it when it sits where the brief asked (and so do emptied folders). */
  private removeImported(file: string, cwd: string): void {
    const dir = resolve(cwd, PROPOSAL_DIR);
    if (!file.startsWith(dir + sep)) return;
    try {
      rmSync(file, { force: true });
      for (const d of [dir, resolve(cwd, '.orrery')]) if (existsSync(d) && !readdirSync(d).length) rmdirSync(d);
    } catch {}
  }

  /** The run's reply ended, was read for what it asks of the human, and asks nothing: no question, no step, no failed check. */
  private leftNothing(sessionId: string): boolean {
    const st = this.rt.core.state;
    const s = st.sessions.get(sessionId);
    const t = s && st.tasks.get(s.taskId);
    if (!s || !t || s.archived || t.acceptedAt !== null) return false;
    if (s.lifecycle !== 'turn_finished' || s.lastTurnOutcome !== 'completed' || this.d.sessions.hasDeferred(s.id)) return false;
    if (t.readTurn !== s.lifecycleSince) return false; // not read yet
    if (t.humanSteps?.some((x) => !x.done) || t.validating || (t.validation && !t.validation.ok)) return false;
    for (const i of st.items.values()) if (i.sessionId === s.id && (i.status === 'pending' || i.status === 'answering')) return false;
    return true;
  }
}
