// Voice input use cases: a recording becomes text (on this machine), and the text becomes pieces of work, each with
// its workspace, agent and model. The recording arrives while the human is still speaking, and the words go back to
// the page while they are said, read twice over:
//   - the stretch being said is read again each time more of it arrives, by a recogniser quick enough for that
//     (Speech.draft), so the page shows each word a fraction of a second after it is spoken
//   - each stretch that a pause has ended is read once more by the recogniser chosen in settings (Speech.transcribe),
//     which may take seconds; its words replace the quick ones when they arrive
// So nothing is left to read when the human stops: at most the last stretch still has its quick words, and those are
// what is used if the better ones are not there in a moment. When they stop for a moment the planning starts too.
// Nothing is started here: the page shows what was understood and starts each piece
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
import type { Routing } from './routing.ts';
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
/**
 * A stretch read while it is said is cut sooner than the recogniser would need: each new reading of it takes longer
 * the longer it is (0.4 s for ten seconds), and the words must keep up with the voice.
 */
const LIVE_MAX_SECONDS = 10;
/**
 * And once it has run this long, a breath ends it (see PauseCutter): what was said before the breath is then read
 * for good and stands still, instead of being read again with every word that follows.
 */
const LIVE_EAGER_SECONDS = 3;
/**
 * The first moment of a stretch is not read yet: from a syllable or two a recogniser makes up a word ("Since" for
 * "セッ…"), and it would flash by before the real one.
 */
const LIVE_MIN_SECONDS = 0.7;
/** How long the end of a recording waits for the chosen recogniser's words before it settles for the quick ones. */
export const SETTLE_WAIT_MS = 400;
/** A recording read to its end after the page was given its quick words is kept this long for the page to ask (settled). */
const SETTLED_KEEP_MS = 30_000;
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
  /** The quick reading of each stretch that has ended (the same promise as in `parts` where that one is the quick one). */
  drafts: Promise<string | null>[];
  /** What is shown for each ended stretch until its reading is known: the quick words, as last read. */
  shown: string[];
  /** Which ended stretches were cut in the middle of speech: their words run on into the next, with no stop between. */
  runOn: boolean[];
  /** The quick words of the stretch still being said. */
  open: string;
  /** The recording is over (its last stretch may still be being read: see settled). */
  ended: boolean;
  /** Whether what is said is planned ahead (not for words dictated straight into a box). */
  plans: boolean;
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
  routing: Pick<Routing, 'route'>;
}

/**
 * A planned piece of work, and how sure its workspace is. `sure`: the human named it, in words. Not sure: `projectId` is
 * '' and `candidates` are offered, likeliest first; nothing may start until the human has picked. `heard`: the alias
 * its workspace was known by ('' = its own name): should that turn out wrong, the alias is.
 */
export type PlacedVoiceTask = VoiceTask & { sure: boolean; candidates: string[]; heard: string };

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
    // `waiting`: what a reading waits for right now when that is not the chosen one (the quick one, read with until
    // the chosen one's model has arrived).
    return { model, models: this.d.speech.choices?.() ?? [{ ...model, note: '' }], waiting: this.d.speech.waiting?.() ?? null };
  }

  /**
   * Words whose spelling a recogniser cannot know: the human's own list first, then this app and its agents, and the
   * names of the workspaces (and their folders), with the misheard spellings learnt for them ("orally→Orrery").
   */
  private words(): string[] {
    const { state } = this.rt.core;
    const own = (state.settings.voice.words ?? '').split('\n');
    const places = [...state.projects.values()].flatMap((p) => [p.name, basename(p.rootPath)]);
    const misheard = [...state.projects.values()].flatMap((p) => (p.aliases ?? []).map((a) => `${a}→${p.name}`));
    return [...new Set([...own, 'Orrery', 'Claude Code', 'Codex', ...places, ...misheard].map((w) => w.trim()).filter(Boolean))];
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
      rec = { cutter: this.d.speech.draft ? new PauseCutter(Math.min(maxSeconds, LIVE_MAX_SECONDS), LIVE_EAGER_SECONDS) : new PauseCutter(maxSeconds), runOn: [], parts: [], texts: [], read: 0, drafts: [], shown: [], open: '', ended: false, plans: true, bytes: 0, touched: now, hints: {}, guessed: '', guessing: false };
      this.recordings.set(id, rec);
    }
    rec.touched = now;
    return rec;
  }

  /** Everything said so far, as well as it is known right now: each ended stretch's reading (or its quick words), then the quick words of the one being said. */
  private live(rec: Recording): string {
    return this.joined(rec, [...rec.parts.map((_, i) => rec.texts[i] ?? rec.shown[i] ?? ''), rec.open]);
  }

  /**
   * The stretches' words as one text. A stretch cut in the middle of speech loses the full stop its reading ends
   * with: nothing was there ("送信。される" is "送信される").
   */
  private joined(rec: Recording, texts: (string | undefined)[]): string {
    return joinTranscripts(texts.map((t, i) => (rec.runOn[i] && i < texts.length - 1 ? (t ?? '').replace(/[。．.、，,？?！!\s]+$/, '') : t ?? '')));
  }

  /**
   * More of recording `id` (16-bit little-endian mono at SPEECH_SAMPLE_RATE), sent while the human speaks. Each
   * stretch that a pause has ended is read at once, and the one being said is read as far as it goes: resolves with
   * `live`, everything said so far (where the recogniser can read that quickly; nothing otherwise).
   * With `end`, the recording is over: resolves with all that was said. `wait` (milliseconds) is how long that may
   * wait for the chosen recogniser where a quick one has read the words already; past it the quick words are given,
   * with `pending`, and settled() gives the better ones once they are known.
   */
  async hear(id: unknown, body: unknown, end = false, wait?: number): Promise<{ text?: string; live?: string; pending?: boolean }> {
    if (typeof id !== 'string' || !RECORDING_ID.test(id)) throw new HttpError(400, '録音の指定が不正です');
    if (!Buffer.isBuffer(body) || body.length % 2 !== 0) throw new HttpError(400, '録音の形式が不正です');
    const rec = this.recording(id);
    if (rec.ended) throw new HttpError(409, 'この録音は終わっています');
    rec.bytes += body.length;
    if (rec.bytes > MAX_VOICE_BYTES) {
      this.recordings.delete(id);
      throw new HttpError(413, '録音が長すぎます（5分まで）');
    }
    const { speech } = this.d;
    const read = (piece: Float32Array) => {
      const at = rec.parts.length;
      const part = speech.transcribe(piece);
      rec.parts.push(part);
      rec.runOn[at] = rec.cutter.midSpeech(piece);
      // Until it is read, the stretch keeps the words it had while it was being said.
      rec.shown[at] = rec.open;
      rec.open = '';
      const draft = !speech.draft ? part : speech.quick?.() ? part : speech.draft(piece);
      rec.drafts.push(draft);
      draft.then((text) => { if (text != null && rec.texts[at] === undefined) rec.shown[at] = text; }, () => {});
      part.then((text) => {
        rec.texts[at] = text;
        rec.read++;
        this.guess(rec);
      }, () => {});
    };
    for (const piece of rec.cutter.feed(toSamples(body))) read(piece);
    if (!end) {
      this.guess(rec);
      if (!speech.draft) return {};
      // The words being said right now. Only one piece of a recording is here at a time (the page sends the next when
      // this one is answered), so the reading is of everything said up to this moment.
      const saying = rec.cutter.open();
      if (saying && saying.length >= LIVE_MIN_SECONDS * SPEECH_SAMPLE_RATE) {
        const stretch = rec.parts.length;
        const text = await speech.draft(saying);
        // The full stop (or question mark) a recogniser puts after words that are not finished would come and go with
        // every reading.
        if (text != null && stretch === rec.parts.length && !rec.ended) rec.open = text.replace(/[。．.、，,？?\s]+$/, '');
      } else if (!saying) rec.open = '';
      return { live: this.live(rec) };
    }
    rec.ended = true;
    const done = (answer: { text: string; pending?: boolean }) => {
      if (!answer.pending) this.recordings.delete(id);
      return answer;
    };
    if (rec.bytes < MIN_VOICE_BYTES || rec.cutter.peak < SILENCE_PEAK) return done({ text: '' });
    const last = rec.cutter.end();
    if (last) read(last);
    // Too little for the cutter to call words (a quick "はい"), yet the microphone was not silent: read all of it, as a
    // recording sent in one piece is.
    else if (!rec.parts.length) read(rec.cutter.all());
    const all = Promise.all(rec.parts);
    all.catch(() => {}); // waited for below, or by settled()
    try {
      if (speech.draft && wait !== undefined && rec.read < rec.parts.length) {
        const late = Symbol('late');
        let timer: NodeJS.Timeout | undefined;
        const first = await Promise.race([all, new Promise<typeof late>((r) => { timer = setTimeout(() => r(late), Math.max(0, wait)); })]);
        clearTimeout(timer);
        if (first === late) {
          // The quick words of what is not read yet (they take a fraction of a second; a stretch that cannot even be
          // read quickly is waited for after all).
          const quick = await Promise.all(rec.drafts.map((d, i) => (rec.texts[i] !== undefined ? rec.texts[i]! : d.then((t) => t ?? rec.parts[i]!, () => rec.parts[i]!))));
          if (rec.read < rec.parts.length) {
            // Kept for settled() to ask; one that is never asked for is let go soon after it is read (it holds the
            // whole recording).
            void all.catch(() => {}).then(() => {
              setTimeout(() => { if (this.recordings.get(id) === rec) this.recordings.delete(id); }, SETTLED_KEEP_MS).unref();
            });
            return done({ text: this.joined(rec, quick), pending: true });
          }
        }
      }
      return done({ text: this.joined(rec, await all) });
    } catch (e) {
      this.recordings.delete(id);
      throw new HttpError(503, message(e));
    }
  }

  /**
   * Recording `id` has ended with words still being read by the chosen recogniser (hear answered `pending`): resolves
   * with all that was said, once every stretch is read. Asked once.
   */
  async settled(id: unknown): Promise<{ text: string }> {
    const rec = typeof id === 'string' ? this.recordings.get(id) : undefined;
    if (!rec?.ended) throw new HttpError(404, 'この録音はもうありません');
    this.recordings.delete(id as string);
    try {
      return { text: this.joined(rec, await Promise.all(rec.parts)) };
    } catch (e) {
      throw new HttpError(503, message(e));
    }
  }

  /**
   * The human has stopped for a moment, and everything said so far is read: they may be done. Plan it now (or, for a
   * reply, put its English back), so the answer is there when the page asks. If they go on, it is simply not asked for.
   */
  private guess(rec: Recording): void {
    if (!rec.plans || rec.guessing || rec.cutter.speaking || rec.cutter.quiet < GUESS_AFTER_SECONDS || !rec.parts.length || rec.read < rec.parts.length) return;
    const text = this.joined(rec, rec.texts).trim();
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
   * follows (see hear); the rest is what the page will send when it asks for the plan. `dictate`: the words go
   * straight into a box as they are said; no AI reads them, so none is woken and nothing is planned ahead.
   */
  prepare(input: { id?: unknown; replyTo?: unknown; lastProjectId?: unknown; usual?: unknown; dictate?: unknown } = {}): void {
    void this.d.speech.prepare().then(() => this.d.speech.warm(), () => {});
    const named = typeof input.id === 'string' && RECORDING_ID.test(input.id);
    if (input.dictate === true) {
      if (named) this.recording(input.id as string).plans = false;
      return;
    }
    if (named) this.recording(input.id as string).hints = { replyTo: input.replyTo, lastProjectId: input.lastProjectId, usual: input.usual };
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
  async plan(input: { text?: unknown; lastProjectId?: unknown; usual?: unknown }): Promise<{ tasks: PlacedVoiceTask[] }> {
    const { rt } = this;
    const transcript = String(input.text ?? '').trim().slice(0, VOICE_LIMITS.transcript);
    if (!transcript) throw new HttpError(400, '依頼が空です');
    const ahead = this.takeGuess(this.planKey(transcript, input)) as Promise<{ tasks: PlacedVoiceTask[] }> | null;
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
    return { tasks: this.placed(transcript, reading.tasks) };
  }

  /**
   * The planner's workspaces are opinions. Only a workspace the human named, in words, is taken as said: where the
   * whole request belongs to one, everything in it goes there; where parts name several, a part is sure if its
   * workspace is one of those named.
   */
  private placed(transcript: string, tasks: VoiceTask[]): PlacedVoiceTask[] {
    const r = this.d.routing.route({ text: transcript });
    const fresh = tasks.filter((t) => !t.sessionId);
    const whole = r.kind === 'named' || r.kind === 'name' ? r.projectId : '';
    const said = whole ? [whole] : r.kind === 'split' ? [...new Set(r.parts.map((p) => p.projectId).filter(Boolean))] : [];
    return tasks.map((t) => {
      const heard = r.kind === 'named' && r.alias ? r.heard : '';
      if (t.sessionId) return { ...t, sure: false, candidates: [], heard: '' };
      // A name and nothing else is not yet a request: its place is known, but it does not start by itself.
      if (whole && fresh.length === 1) return { ...t, projectId: whole, sure: r.kind === 'named', candidates: [], heard };
      // Several places were named and one thing came out of it all: which of them it is, is the human's to say.
      if (said.includes(t.projectId) && !(r.kind === 'split' && tasks.length === 1)) return { ...t, sure: true, candidates: [], heard };
      const candidates = [...new Set([...said, ...(r.kind === 'unknown' ? r.near : []), t.projectId, ...r.candidates])].filter(Boolean).slice(0, 3);
      return { ...t, projectId: '', sure: false, candidates, heard: '' };
    });
  }
}
