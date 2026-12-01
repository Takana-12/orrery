// Voice input use cases: a recording becomes text (on this machine), and the text becomes pieces of work, each with
// its workspace, agent and model. The recording arrives while the human is still speaking: each stretch between pauses
// is read as it ends, and when they stop for a moment the planning starts too, so that little is left to wait for once
// they have finished. Nothing is started here: the page shows what was understood and starts each piece
// through the same path as work that was typed (Sessions.start), so approvals and worktrees follow each workspace's
// own settings. Recognisers write English inside Japanese badly ("オルリー" for Orrery): the planner, and for a spoken
// reply a tidying step, put it back into English with the help of the human's own words.
import { basename } from 'node:path';
import { enabledProviders, type ProviderId, type SessionLifecycle } from '#core';
import { SPEECH_MODELS, SPEECH_SAMPLE_RATE, joinTranscripts } from '../infrastructure/speech.ts';
import type { Speech } from '../infrastructure/speech.ts';
import { PauseCutter } from '../infrastructure/speech-cut.ts';
import { VOICE_LIMITS } from '../../../provider-shared/src/voice-plan.ts';
import type { VoiceAgent, VoiceProject, VoiceSession, VoiceTask } from '../../../provider-shared/src/voice-plan.ts';
import type { Accounts } from './accounts.ts';
import type { Assistant } from './assistant.ts';
import { HttpError } from './errors.ts';
import { message } from './runtime.ts';
import type { Runtime } from './runtime.ts';

/** The longest recording that is read: five minutes of 16-bit mono. */
export const MAX_VOICE_BYTES = SPEECH_SAMPLE_RATE * 2 * 300;
/** Shorter than this is a key held a moment too long, not a request. */
const MIN_VOICE_BYTES = SPEECH_SAMPLE_RATE * 2 * 0.3;
/** Quieter than this at its loudest is a closed or muted microphone. */
const SILENCE_PEAK = 0.01;
/** Quiet for this long, the human has probably finished: what was said so far is planned without waiting to be told. */
const GUESS_AFTER_SECONDS = 0.9;
/** A recording nothing more is heard of for this long was given up (the layer was closed). */
const RECORDING_IDLE_MS = 60_000;
/** A plan made ahead that nobody asks for within this long is forgotten. */
const GUESS_KEEP_MS = 60_000;
const RECORDING_ID = /^[\w-]{1,64}$/;

/** A recording that is still arriving. */
interface Recording {
  cutter: PauseCutter;
  /** What each stretch that has ended says, in order; `read` of them are known. */
  parts: Promise<string>[];
  texts: string[];
  read: number;
  bytes: number;
  touched: number;
  /** What the page will send with the plan request: asked ahead, the answer must be the one it would get. */
  hints: { lastProjectId?: unknown; usual?: unknown; replyTo?: unknown };
  /** The text last planned ahead, and whether that is still being worked out. */
  guessed: string;
  guessing: boolean;
}

/** The samples of a recording: 16-bit little-endian, scaled to -1..1. */
function toSamples(body: Buffer): Float32Array {
  const samples = new Float32Array(body.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = body.readInt16LE(i * 2) / 32768;
  return samples;
}

const PROVIDER_NAME: Record<ProviderId, string> = { claude: 'Claude Code', codex: 'Codex' };
/** How many pieces of work going on the planner is shown as things the words may answer. */
const REPLY_CANDIDATES = 12;
const STATE_WORD: Record<SessionLifecycle, string> = { queued: '順番待ち', running: '作業中', waiting_for_user: 'あなたの判断待ち', turn_finished: '返答済み', interrupted: '中断', error: 'エラー', unknown: '状況不明' };

export interface VoiceDeps {
  speech: Speech;
  assistant: Assistant;
  accounts: Pick<Accounts, 'view' | 'listModels'>;
}

export class Voice {
  private readonly rt: Runtime;
  private readonly d: VoiceDeps;

  private readonly recordings = new Map<string, Recording>();
  /** Answers worked out before they were asked for, by the question they answer. */
  private readonly guesses = new Map<string, { answer: Promise<unknown>; at: number }>();

  constructor(rt: Runtime, deps: VoiceDeps) {
    this.rt = rt;
    this.d = deps;
  }

  /** What the page shows about voice input: the recognisers that can be chosen, and whether the chosen one's model is there yet. */
  view() {
    const model = this.d.speech.status();
    return { model, models: this.d.speech.choices?.() ?? [{ ...model, note: '' }] };
  }

  /**
   * Words whose spelling a recogniser cannot know: the human's own list first, then this app and its agents, and the
   * names of the workspaces (and their folders).
   */
  private words(): string[] {
    const { state } = this.rt.core;
    const own = (state.settings.voice.words ?? '').split('\n');
    const places = [...state.projects.values()].flatMap((p) => [p.name, basename(p.rootPath)]);
    return [...new Set([...own, 'Orrery', 'Claude Code', 'Codex', ...places].map((w) => w.trim()).filter(Boolean))];
  }

  /**
   * A spoken reply to work `sessionId`, written the way the human would have typed it: English put back into English
   * ("プランビ" -> "プランB"). What was heard comes back unchanged when there is nothing to fix or it cannot be fixed.
   */
  async tidy(input: { text?: unknown; sessionId?: unknown }): Promise<{ text: string }> {
    const heard = String(input.text ?? '').trim().slice(0, VOICE_LIMITS.transcript);
    if (!heard) throw new HttpError(400, '内容が空です');
    // No katakana and no Latin letters: no English came out, so there is none to put back (and no AI is waited for).
    if (!/[゠-ヿA-Za-zＡ-ｚ]/.test(heard)) return { text: heard };
    const { state } = this.rt.core;
    const s = typeof input.sessionId === 'string' ? state.sessions.get(input.sessionId) : undefined;
    const context = s ? [state.tasks.get(s.taskId)?.title ?? '', (s.lastText ?? '').slice(-400)].filter(Boolean).join('\n') : '';
    const ahead = this.takeGuess(JSON.stringify(['tidy', heard, s?.id ?? ''])) as Promise<{ text: string }> | null;
    if (ahead) return ahead;
    const fixed = await this.d.assistant.tidyVoice({ transcript: heard, words: this.words(), context }, { ...state.settings.voice.plannerAi }).catch(() => null);
    return { text: fixed ?? heard };
  }

  /** An answer worked out ahead for exactly this question, if there is one. Given out once. */
  private takeGuess(key: string): Promise<unknown> | null {
    const g = this.guesses.get(key);
    this.guesses.delete(key);
    return g && Date.now() - g.at < GUESS_KEEP_MS ? g.answer : null;
  }

  private recording(id: string): Recording {
    const now = Date.now();
    for (const [k, r] of this.recordings) if (now - r.touched > RECORDING_IDLE_MS) this.recordings.delete(k);
    let rec = this.recordings.get(id);
    if (!rec) {
      const chosen = this.d.speech.status().id;
      const maxSeconds = SPEECH_MODELS.find((m) => m.id === chosen)?.maxSeconds ?? 25;
      rec = { cutter: new PauseCutter(maxSeconds), parts: [], texts: [], read: 0, bytes: 0, touched: now, hints: {}, guessed: '', guessing: false };
      this.recordings.set(id, rec);
    }
    rec.touched = now;
    return rec;
  }

  /**
   * More of recording `id` (16-bit little-endian mono at SPEECH_SAMPLE_RATE), sent while the human speaks. Each
   * stretch that a pause has ended is read at once. With `end`, the recording is over: resolves with all that was said.
   */
  async hear(id: unknown, body: unknown, end = false): Promise<{ text?: string }> {
    if (typeof id !== 'string' || !RECORDING_ID.test(id)) throw new HttpError(400, '録音の指定が不正です');
    if (!Buffer.isBuffer(body) || body.length % 2 !== 0) throw new HttpError(400, '録音の形式が不正です');
    const rec = this.recording(id);
    rec.bytes += body.length;
    if (rec.bytes > MAX_VOICE_BYTES) {
      this.recordings.delete(id);
      throw new HttpError(413, '録音が長すぎます（5分まで）');
    }
    const read = (piece: Float32Array) => {
      const at = rec.parts.length;
      const part = this.d.speech.transcribe(piece);
      rec.parts.push(part);
      part.then((text) => {
        rec.texts[at] = text;
        rec.read++;
        this.guess(rec);
      }, () => {});
    };
    for (const piece of rec.cutter.feed(toSamples(body))) read(piece);
    if (!end) {
      this.guess(rec);
      return {};
    }
    this.recordings.delete(id);
    if (rec.bytes < MIN_VOICE_BYTES || rec.cutter.peak < SILENCE_PEAK) return { text: '' };
    const last = rec.cutter.end();
    if (last) read(last);
    // Too little for the cutter to call words (a quick "はい"), yet the microphone was not silent: read all of it, as a
    // recording sent in one piece is.
    else if (!rec.parts.length) read(rec.cutter.all());
    try {
      return { text: joinTranscripts(await Promise.all(rec.parts)) };
    } catch (e) {
      throw new HttpError(503, message(e));
    }
  }

  /**
   * The human has stopped for a moment, and everything said so far is read: they may be done. Plan it now (or, for a
   * reply, put its English back), so the answer is there when the page asks. If they go on, it is simply not asked for.
   */
  private guess(rec: Recording): void {
    if (rec.guessing || rec.cutter.speaking || rec.cutter.quiet < GUESS_AFTER_SECONDS || !rec.parts.length || rec.read < rec.parts.length) return;
    const text = joinTranscripts(rec.texts).trim();
    if (!text || text === rec.guessed) return;
    rec.guessed = text;
    rec.guessing = true;
    const { state } = this.rt.core;
    const reply = typeof rec.hints.replyTo === 'string' && state.sessions.has(rec.hints.replyTo) ? rec.hints.replyTo : '';
    const key = reply ? JSON.stringify(['tidy', text.slice(0, VOICE_LIMITS.transcript), reply]) : this.planKey(text, rec.hints);
    const answer = reply ? this.tidy({ text, sessionId: reply }) : this.plan({ text, ...rec.hints });
    for (const [k, g] of this.guesses) if (Date.now() - g.at > GUESS_KEEP_MS) this.guesses.delete(k);
    this.guesses.set(key, { answer, at: Date.now() });
    const done = () => {
      rec.guessing = false;
      this.guess(rec);
    };
    // One that failed is not kept: the page's own request tries again.
    answer.then(done, () => {
      if (this.guesses.get(key)?.answer === answer) this.guesses.delete(key);
      done();
    });
    // Should they go on speaking, the next reading finds a helper waiting as well.
    this.warmHelper(!!reply);
  }

  /** Have the AI that reads what was said started and waiting (where the provider can), so its answer does not wait for that. */
  private warmHelper(reply: boolean): void {
    this.d.assistant.warmVoice(reply ? 'tidy' : 'plan', { ...this.rt.core.state.settings.voice.plannerAi });
  }

  private planKey(text: string, hints: { lastProjectId?: unknown; usual?: unknown }): string {
    return JSON.stringify(['plan', text.trim().slice(0, VOICE_LIMITS.transcript), hints.lastProjectId ?? null, hints.usual ?? null]);
  }

  /**
   * The human is about to speak: fetch the recogniser's model if it is not there yet, load it, and have the AI that
   * will read their words waiting. Returns at once; progress shows through view(). `id` names the recording that
   * follows (see hear); the rest is what the page will send when it asks for the plan.
   */
  prepare(input: { id?: unknown; replyTo?: unknown; lastProjectId?: unknown; usual?: unknown } = {}): void {
    void this.d.speech.prepare().then(() => this.d.speech.warm(), () => {});
    if (typeof input.id === 'string' && RECORDING_ID.test(input.id)) this.recording(input.id).hints = { replyTo: input.replyTo, lastProjectId: input.lastProjectId, usual: input.usual };
    this.warmHelper(typeof input.replyTo === 'string' && this.rt.core.state.sessions.has(input.replyTo));
  }

  /** `body`: the recording as 16-bit little-endian mono samples at SPEECH_SAMPLE_RATE. */
  async transcribe(body: unknown): Promise<{ text: string }> {
    if (!Buffer.isBuffer(body) || body.length % 2 !== 0) throw new HttpError(400, '録音の形式が不正です');
    if (body.length > MAX_VOICE_BYTES) throw new HttpError(413, '録音が長すぎます（5分まで）');
    if (body.length < MIN_VOICE_BYTES) return { text: '' };
    const samples = toSamples(body);
    let peak = 0;
    for (const v of samples) if (v > peak || -v > peak) peak = Math.abs(v);
    if (peak < SILENCE_PEAK) return { text: '' };
    try {
      return { text: await this.d.speech.transcribe(samples) };
    } catch (e) {
      throw new HttpError(503, message(e));
    }
  }

  /**
   * What was said, as work to start. `lastProjectId` and `usual` are what the page remembers of the human's own
   * choices (the workspace used last, the AI last picked in each workspace): hints, checked against what exists.
   */
  async plan(input: { text?: unknown; lastProjectId?: unknown; usual?: unknown }): Promise<{ tasks: VoiceTask[] }> {
    const { rt } = this;
    const transcript = String(input.text ?? '').trim().slice(0, VOICE_LIMITS.transcript);
    if (!transcript) throw new HttpError(400, '依頼が空です');
    const ahead = this.takeGuess(this.planKey(transcript, input)) as Promise<{ tasks: VoiceTask[] }> | null;
    if (ahead) return ahead;
    const state = rt.core.state;
    if (!state.projects.size) throw new HttpError(409, 'ワークスペースがまだありません。先にフォルダを追加してください');

    const auth = this.d.accounts.view();
    // Only the subscriptions the human uses (設定 → 使うAI), and of those the ones signed in.
    const signedIn = enabledProviders(state.settings).filter((p) => auth[p]?.loggedIn !== false);
    if (!signedIn.length) throw new HttpError(409, 'サインインしているAIがありません');
    const agents: VoiceAgent[] = await Promise.all(signedIn.map(async (provider) => {
      // A list that cannot be read still leaves the agent usable with its own default model.
      const models = await this.d.accounts.listModels(provider).catch(() => []);
      return {
        provider,
        models: models.filter((m) => m.id !== 'default').map((m) => ({ id: m.id, label: m.label, description: m.description ?? '', efforts: m.efforts ?? [], isDefault: !!m.isDefault, defaultEffort: m.defaultEffort ?? null })),
      };
    }));

    const sessions = [...state.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    const hints = input.usual && typeof input.usual === 'object' ? (input.usual as Record<string, { provider?: unknown; model?: unknown }>) : {};
    const projects: VoiceProject[] = [...state.projects.values()].map((p) => {
      const h = hints[p.id];
      const usual = h && (h.provider === 'claude' || h.provider === 'codex') && signedIn.includes(h.provider) ? { provider: h.provider as ProviderId, model: String(h.model ?? '').slice(0, 120) } : null;
      const recent = sessions.filter((s) => s.projectId === p.id).slice(0, 5).map((s) => state.tasks.get(s.taskId)?.title ?? '').filter(Boolean);
      return { id: p.id, name: p.name, path: p.rootPath, description: (p.description ?? '').trim(), recent, usual };
    });
    // Work still open (not put away, not accepted as done) can be answered by voice.
    const open: VoiceSession[] = sessions
      .filter((s) => !s.archived && state.tasks.get(s.taskId)?.acceptedAt == null && state.projects.has(s.projectId))
      .slice(0, REPLY_CANDIDATES)
      .map((s) => ({ id: s.id, title: state.tasks.get(s.taskId)?.title ?? '', projectId: s.projectId, provider: s.provider, state: STATE_WORD[s.lifecycle] ?? STATE_WORD.unknown, last: (s.lastText ?? '').slice(-400) }));
    const last = typeof input.lastProjectId === 'string' && state.projects.has(input.lastProjectId) ? input.lastProjectId : (sessions[0]?.projectId ?? projects[0]!.id);

    const choice = state.settings.voice.plannerAi;
    const reading = await this.d.assistant.planVoice({ transcript, projects, agents, sessions: open, defaultProjectId: last, words: this.words() }, { ...choice });
    if (!reading) throw new HttpError(502, `依頼を読み取れませんでした（判断するAI: ${PROVIDER_NAME[choice.provider]}${choice.model ? ` ${choice.model}` : ''}）`);
    if (!reading.tasks.length) throw new HttpError(422, '依頼が見つかりませんでした');
    return reading;
  }
}
