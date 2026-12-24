// What the human asked for on this phone, kept until the PC has answered. No DOM.
// Each request gets an id of its own when it is made. It is sent again with the SAME id until an answer comes, and the
// PC does the same id only once, so a lost answer or a dropped connection never makes the work happen twice.
//
// state of an entry:
//   sending   on its way, or waiting for the connection
//   unsent    no answer for so long that sending it by itself might surprise: the human decides (same id)
//   refused   the PC said no, with the reason. Trying again is a new request (new id), except when it was never let in
//   unknown   the PC stopped in between and cannot tell whether it took effect: the human looks, then decides

const KEY = 'orreryOutbox';
/** How long an entry goes by itself. */
export const PATIENCE = { start: 10 * 60_000, send: 10 * 60_000, answer: 60_000, stop: 60_000, unsend: 60_000, accept: 60_000, reopen: 60_000 };
/** Only instructions are worth keeping when the app is closed; an answer may hold something secret. */
const KEPT = ['start', 'send'];

export class Outbox {
  /**
   * post(path, body) -> { status, body }; status 0: no answer from Orrery.
   * onDone(entry, body): the PC accepted it. onChange(): something to redraw.
   */
  constructor({ storage, post, newId, now = Date.now, onDone = () => {}, onChange = () => {} }) {
    Object.assign(this, { storage, post, newId, now, onDone, onChange });
    this.busy = new Set();
    try {
      this.entries = JSON.parse(storage.getItem(KEY) ?? '[]');
    } catch {
      this.entries = [];
    }
  }

  /**
   * Written down before anything is sent.
   *   about  what it belongs to (a work or a request), so its screen can show it
   *   items  the files in `body` with their names, to put them back should it be refused
   *   lost   why it cannot go as it was meant: it waits for the human, as if the PC had refused it
   */
  add({ kind, path, body, about = null, items = [], lost = null }) {
    const e = { items, id: this.newId(), kind, path, body, about, at: this.now(), state: 'sending', error: null, fresh: false };
    if (lost) Object.assign(e, { lost: true, state: 'refused', error: lost });
    this.entries.push(e);
    this.save();
    this.onChange();
    if (!lost) void this.pass(e);
    return e;
  }

  /** Send whatever is waiting: called when the connection is back, and every few seconds. */
  pump() {
    for (const e of [...this.entries]) if (e.state === 'sending') void this.pass(e);
  }

  async pass(e) {
    if (this.busy.has(e.id)) return;
    if (this.now() - e.at > (PATIENCE[e.kind] ?? 60_000)) return this.settle(e, 'unsent', 'PCから返事がありません');
    this.busy.add(e.id);
    let r;
    try {
      r = await this.post(e.path, { ...e.body, id: e.id });
    } catch {
      r = { status: 0, body: {} };
    }
    this.busy.delete(e.id);
    if (!this.entries.includes(e)) return; // thrown away meanwhile
    if (r.status === 0) return this.onChange();
    if (r.status === 200) {
      this.drop(e.id);
      return this.onDone(e, r.body);
    }
    if ((r.status === 409 && r.body?.code === 'unknown') || r.status === 500) return this.settle(e, 'unknown', r.body?.error);
    // Turned away at the door: it was never looked at, so it keeps its id. Any other refusal is on record under this id.
    e.fresh = ![401, 403, 503].includes(r.status);
    this.settle(e, 'refused', r.body?.error ?? `送れませんでした (${r.status})`);
  }

  settle(e, state, error) {
    Object.assign(e, { state, error: error ?? null });
    if (state === 'unknown') e.fresh = true;
    this.save();
    this.onChange();
  }

  /** The human wants it sent after all. */
  again(id) {
    const e = this.entries.find((x) => x.id === id);
    if (!e || e.state === 'sending') return;
    if (e.fresh) e.id = this.newId();
    Object.assign(e, { state: 'sending', error: null, fresh: false, at: this.now() });
    this.save();
    this.onChange();
    void this.pass(e);
  }

  drop(id) {
    this.entries = this.entries.filter((x) => x.id !== id);
    this.save();
    this.onChange();
  }

  of(about) {
    return this.entries.filter((e) => e.about === about);
  }

  save() {
    try {
      this.storage.setItem(KEY, JSON.stringify(this.entries.filter((e) => KEPT.includes(e.kind))));
    } catch {}
  }
}
