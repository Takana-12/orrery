// What every screen of the phone page shares: the state the PC sent, what is on its way to the PC, and how to get about.
// phone.js fills it in and keeps it going; the screens read it.
export const ctx = {
  /** The PC's state with what was just done here laid over it (null: not heard yet). */
  home: null,
  /** The connection: 'on' | 'off' | 'unpaired' | 'refused'. */
  line: 'off',
  /** When the PC's state came last (performance.now()). */
  heard: 0,
  outbox: null,
  finished: null,
  uploads: null,
  /** The PC's clock. */
  now: () => Date.now(),
  go: (_hash, _how) => {},
  draw: () => {},
  /** Open the box for new work with where it was to go and the AI it was to have (lens.js). */
  reopen: (_body) => {},
  /** What was sent goes by another id from now on: the PC has given it one, or it is sent anew. */
  renamed: (_from, _to) => {},
  /** The pages in the rows they lie in (pages.js: rowsOf). */
  rows: { halt: [], done: [], run: [] },
  /** Results that had not been read when their row was laid: read meanwhile, they still lie where they lay. */
  fresh: new Set(),
  /** Ids of the pages in the order the bar goes through them (pages.js: steady). */
  order: [],
  /** Work this phone has sent, until the PC lists it: id -> what is known of it. */
  born: new Map(),
  /** Boxes whose message goes as soon as its files have arrived, whatever screen is shown by then: box -> send it. */
  later: new Map(),
  /** Work as it was last loaded, so a page is there at once when it is turned to. */
  works: new Map(),
};

/** Words not sent yet, kept on this phone. */
const words = new Map(); // also where the browser keeps nothing
export const kept = {
  get: (k) => { try { return words.get(k) ?? localStorage.getItem(k) ?? ''; } catch { return ''; } },
  set: (k, v) => { words.set(k, v); try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch {} },
};

/** Work that this phone has only just sent has no id of the PC's yet; until then it goes by the one of what was sent. */
export const newId = (e) => `new-${e.id}`;
export const isNew = (id) => id.startsWith('new-');
/** What was sent for it (null: the PC has it, or it was given up). */
export const sentFor = (id) => ctx.outbox.entries.find((e) => e.kind === 'start' && newId(e) === id) ?? null;

export const go = (hash, how) => ctx.go(hash, how);
export const pageHash = (id) => `#/w/${id}`;
/** Done with this work: off the list now, with a way back for a while. */
export const finish = (...works) => ctx.finished.finish(...works);

/** Work that was told to stop here: id -> when. The PC says yes at once; the agent takes a moment to come to rest. */
const stops = new Map();
const COMES_TO_REST_MS = 15_000;
export function stop(id) {
  for (const e of ctx.outbox.of(id)) if (e.kind === 'stop') ctx.outbox.drop(e.id); // an earlier try
  stops.set(id, Date.now());
  ctx.outbox.add({ kind: 'stop', path: `/p/work/${id}/stop`, body: {}, about: id });
}
/** What can be pressed to stop work that is going on, and how that goes: { word, going?, error? }. */
export function stopping(id) {
  const e = ctx.outbox.of(id).find((x) => x.kind === 'stop');
  if (e?.state === 'sending' || (!e && Date.now() - (stops.get(id) ?? 0) < COMES_TO_REST_MS)) return { word: '止めています', going: true };
  return e ? { word: 'もう一度止める', error: e.error ?? '止められませんでした' } : { word: '止める' };
}
/** It has come to rest. */
export const stopped = (id) => stops.delete(id);
