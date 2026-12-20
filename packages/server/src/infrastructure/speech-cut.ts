// Speech as it arrives, cut into the stretches between pauses, so each stretch can be read while the human is still
// speaking and only the last one is left when they stop. Nothing here reads anything: it only decides where to cut.
import { SPEECH_SAMPLE_RATE, splitAtPauses } from './speech.ts';

/** How loud a moment is judged over: 20 ms. */
const FRAME = SPEECH_SAMPLE_RATE / 50;
/** A silence this long ends a stretch (shorter ones are breaths inside a phrase). */
const PAUSE_SECONDS = 0.6;
/** Once a stretch has run on for a while (see `eagerAfter`), a breath this long ends it. */
const SHORT_PAUSE_SECONDS = 0.3;
/** Silence kept on each side of a stretch, so no word starts or ends cut. */
const EDGE_SECONDS = 0.2;
/** Less speech than this in a stretch is a click or a breath, not words. */
const MIN_SPEECH_SECONDS = 0.16;

export class PauseCutter {
  private readonly max: number;
  private buf = new Float32Array(SPEECH_SAMPLE_RATE * 8);
  /** Samples held, how many of them have been judged, and where the stretch still open begins. */
  private length = 0;
  private judged = 0;
  private start = 0;
  /** Loud frames in the open stretch, and where the last loud frame ended. */
  private loud = 0;
  private loudEnd = 0;
  private loudest = 0;
  /** The loudest single sample heard (a closed or muted microphone stays near 0). */
  peak = 0;
  private readonly eager: number;
  /** The stretches that were cut while words were being said (no pause there: the words run on into the next). */
  private readonly ranOn = new WeakSet<Float32Array>();

  /**
   * `maxSeconds`: the longest stretch the recogniser reads well; one that runs longer is cut at its quietest moment.
   * `eagerAfterSeconds`: a stretch longer than this ends at a mere breath (SHORT_PAUSE_SECONDS). Where the stretch
   * being said is read again and again to show its words, that keeps each reading short and lets the words said so
   * far stand still. Left out: only a real pause ends a stretch.
   */
  constructor(maxSeconds: number, eagerAfterSeconds = Infinity) {
    this.max = Math.floor(maxSeconds * SPEECH_SAMPLE_RATE);
    this.eager = eagerAfterSeconds * SPEECH_SAMPLE_RATE;
  }

  /** Whether stretch `piece` (given out by feed) was cut in the middle of speech, not at a pause. */
  midSpeech(piece: Float32Array): boolean { return this.ranOn.has(piece); }

  /** Samples heard so far. */
  get heard(): number { return this.length; }
  /** Whether words are being said that no stretch holds yet. */
  get speaking(): boolean { return this.loud >= MIN_SPEECH_SECONDS * 50; }
  /** How long it has been quiet, in seconds (0 before anything was said). */
  get quiet(): number { return this.loudEnd ? (this.judged - this.loudEnd) / SPEECH_SAMPLE_RATE : 0; }

  /**
   * Quieter than this is silence. The microphone's own noise is far below speech, so a small share of the loudest
   * moment so far tells them apart at any distance from the microphone.
   */
  private floor(): number {
    return Math.max(0.004, Math.min(0.02, this.loudest * 0.08));
  }

  /** More of the recording. Returns the stretches that ended in it (each a copy: safe to keep). */
  feed(samples: Float32Array): Float32Array[] {
    if (this.length + samples.length > this.buf.length) {
      const grown = new Float32Array(Math.max(this.buf.length * 2, this.length + samples.length));
      grown.set(this.buf.subarray(0, this.length));
      this.buf = grown;
    }
    this.buf.set(samples, this.length);
    this.length += samples.length;
    const out: Float32Array[] = [];
    const edge = Math.floor(EDGE_SECONDS * SPEECH_SAMPLE_RATE);
    while (this.judged + FRAME <= this.length) {
      const from = this.judged;
      this.judged += FRAME;
      let sum = 0;
      for (let i = from; i < this.judged; i++) {
        const v = this.buf[i]!;
        sum += v * v;
        if (v > this.peak || -v > this.peak) this.peak = Math.abs(v);
      }
      const rms = Math.sqrt(sum / FRAME);
      if (rms > this.loudest) this.loudest = rms;
      if (rms >= this.floor()) {
        // The silence before the first word is not part of the stretch.
        if (!this.loud) this.start = Math.max(this.start, from - edge);
        this.loud++;
        this.loudEnd = this.judged;
      } else if (this.speaking && this.judged - this.loudEnd >= (this.loudEnd - this.start >= this.eager ? SHORT_PAUSE_SECONDS : PAUSE_SECONDS) * SPEECH_SAMPLE_RATE) {
        out.push(this.close(this.loudEnd + edge));
      } else if (this.loud && this.judged - this.loudEnd >= PAUSE_SECONDS * SPEECH_SAMPLE_RATE) {
        this.loud = 0; // a click, long past: not the start of the next stretch
      }
      if (this.loud && this.judged - this.start >= this.max) {
        // Said without a pause for longer than the recogniser reads well: cut at the quietest moment near the end.
        const first = splitAtPauses(this.buf.subarray(this.start, this.judged), this.max / SPEECH_SAMPLE_RATE)[0]!;
        out.push(this.close(this.start + first.length, true));
      }
    }
    return out;
  }

  /** The recording is over: the stretch still open, if words were said in it. */
  end(): Float32Array | null {
    return this.speaking ? this.close(Math.min(this.length, this.loudEnd + Math.floor(EDGE_SECONDS * SPEECH_SAMPLE_RATE))) : null;
  }

  /**
   * The stretch still open, as far as it has been said (a copy), or null while no words are in it. Read again and
   * again as it grows, it is what shows the words while they are being said.
   */
  open(): Float32Array | null {
    return this.speaking ? this.buf.slice(this.start, this.length) : null;
  }

  /** Everything heard, as it came. */
  all(): Float32Array {
    return this.buf.slice(0, this.length);
  }

  private close(at: number, midSpeech = false): Float32Array {
    const piece = this.buf.slice(this.start, at);
    if (midSpeech) this.ranOn.add(piece);
    this.start = at;
    // Cut in the middle of speech, what follows is words too.
    this.loud = midSpeech && this.loudEnd > at ? Math.ceil(MIN_SPEECH_SECONDS * 50) : 0;
    return piece;
  }
}
