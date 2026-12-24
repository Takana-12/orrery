// How a piece of work is going, for the phone: what the agent said on the way and what it did, since the last request.
// Words are sent whole; what it did is sent as one line each (the record keeps up to 4 KB of every result: too much for
// a mobile line), and the rest of a line is read when it is opened.
import type { TranscriptEntry } from '../infrastructure/sqlite-store.ts';

export interface StoryEntry {
  seq: number;
  at: number;
  /** What the agent wrote (Markdown). */
  said?: string;
  /** What it did, or what came of it, in one line. */
  line?: string;
  /** 'call': it did something. Otherwise how that went. */
  kind?: 'call' | 'ok' | 'failed';
  /** There is more to read than the line. */
  more?: boolean;
}
export interface Story {
  /** The request it is about, by its place in the record. Another one: the story begins anew. Null: not begun yet. */
  turn: number | null;
  entries: StoryEntry[];
  /** The entries stand for everything the phone had; otherwise they come after it. */
  fresh: boolean;
  /** Only when fresh: there is more before the first entry. */
  earlier: boolean;
  /** The entry that is the reply shown under the story. */
  reply: number | null;
}

const MAX_SAID = 40_000;
const MAX_LINE = 160;
/** What says best what a call is about, the most telling first. */
const HINTS = ['command', 'file_path', 'notebook_path', 'pattern', 'path', 'url', 'query', 'skill', 'description', 'plan'];

const short = (text: string): string => {
  const first = text.trim().split('\n', 1)[0]!.trim();
  return first.length > MAX_LINE ? `${first.slice(0, MAX_LINE)}…` : first;
};

/** The recorded call's arguments. The record cuts long ones short: what is left is still read. */
function hintOf(args: string): string {
  try {
    const j = JSON.parse(args);
    return String(HINTS.map((k) => j?.[k]).find((v) => typeof v === 'string' && v.trim()) ?? j?.questions?.[0]?.question ?? '');
  } catch {
    for (const k of HINTS) {
      const m = args.match(new RegExp(`[{,]"${k}":("(?:[^"\\\\]|\\\\.)*)("?)`));
      if (!m) continue;
      try {
        return String(JSON.parse(`${m[1]!.replace(/\\(u[\da-f]{0,3})?$/i, '')}"`));
      } catch {}
    }
    return '';
  }
}

function step(text: string): Pick<StoryEntry, 'line' | 'kind' | 'more'> {
  const call = text.match(/^▶ (\S+) ([\s\S]*)$/);
  if (call) {
    // mcp__github__create_issue reads as "github create_issue".
    const name = call[1]!.replace(/^mcp__/, '').replaceAll('__', ' ');
    return { kind: 'call', line: short(`${name}  ${short(hintOf(call[2]!))}`), more: call[2] !== '{}' };
  }
  const result = text.match(/^([✔✖]) ?([\s\S]*)$/);
  const body = result ? result[2]! : text;
  const line = short(body);
  return { kind: result ? (result[1] === '✔' ? 'ok' : 'failed') : 'call', line, more: line !== body.trim() };
}

/** What the agent said and did, without what Orrery noted (that has its own place on the page). */
export const storyEntries = (log: TranscriptEntry[]): StoryEntry[] =>
  log.filter((e) => e.role === 'assistant' || e.role === 'tool').map((e) => ({
    seq: e.seq,
    at: e.at,
    ...(e.role === 'tool' ? step(e.text) : { said: e.text.length > MAX_SAID ? `${e.text.slice(0, MAX_SAID)}\n…（長いため省略。続きはPCで確認できます）` : e.text }),
  }));

/** `log`: the end of the record. `full`: there may be more before it. `after`: the last entry the phone has. */
export function story(log: TranscriptEntry[], o: { turn: number | null; after: number; reply: string | null; full: boolean }): Story {
  const { turn, after } = o;
  if (turn === null) return { turn, entries: [], fresh: true, earlier: false, reply: null };
  const since = log.filter((e) => e.seq > turn);
  // What the phone has must reach what is sent, or there would be a gap between the two.
  const fresh = after <= turn || (o.full && log[0]!.seq > after);
  const reply = o.reply?.trim();
  return {
    turn,
    entries: storyEntries(fresh ? since : since.filter((e) => e.seq > after)),
    fresh,
    earlier: fresh && o.full && log[0]!.seq > turn,
    reply: (reply && since.findLast((e) => e.role === 'assistant' && e.text.trim() === reply)?.seq) || null,
  };
}

/** Everything the record has of one thing the agent did; arguments laid out to be read. */
export function storyDetail(text: string): string {
  const call = text.match(/^▶ \S+ ([\s\S]*)$/);
  if (!call) return text.replace(/^[✔✖] /, '');
  try {
    const j = JSON.parse(call[1]!);
    return Object.entries(j).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}`).join('\n');
  } catch {
    return `${call[1]}…`;
  }
}
