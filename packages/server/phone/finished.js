// Calling work done (and taking that back) from the phone: shown at once, put right if the PC says no. No DOM.
// The PC's state arrives by itself (pushes); until it agrees, what the human just did is laid over it.

const KINDS = ['accept', 'reopen'];
/** How long "元に戻す" is offered on the first screen. */
export const UNDO_MS = 10_000;

export class Finished {
  constructor({ outbox, now = Date.now, onNews = () => {} }) {
    Object.assign(this, { outbox, now, onNews });
    /** work id -> { s: its row, want: 'done' | 'open', settledAt: when the PC said yes } */
    this.marks = new Map();
    /** What there is to say about it: { all: the rows, at, error? } */
    this.notice = null;
  }

  entry(id) {
    return this.outbox.of(id).find((e) => KINDS.includes(e.kind));
  }

  finish(...works) {
    if (!works.length) return;
    this.notice = { all: works, at: this.now() };
    for (const s of works) this.want(s, 'done');
    this.onNews();
  }

  reopen(...works) {
    if (this.notice?.all.some((n) => works.some((s) => s.id === n.id))) this.notice = null;
    for (const s of works) this.want(s, 'open');
  }

  want(s, want) {
    this.marks.set(s.id, { s, want, settledAt: null });
    // The opposite may still be on its way, and may or may not reach the PC: this one goes after its answer (accepted()).
    if (!this.entry(s.id)) this.post(s.id, want === 'done' ? 'accept' : 'reopen');
  }

  post(id, kind) {
    this.outbox.add({ kind, path: `/p/work/${id}/${kind}`, body: {}, about: id });
  }

  /** The PC did what the entry asked. */
  accepted(e) {
    const m = this.marks.get(e.about);
    if (!KINDS.includes(e.kind) || !m) return;
    const now = e.kind === 'accept' ? 'done' : 'open';
    if (m.want !== now) this.post(e.about, m.want === 'done' ? 'accept' : 'reopen');
    else m.settledAt = this.now();
  }

  /** The PC refused, or never answered: what it says stands again, and why is told. */
  check() {
    for (const e of [...this.outbox.entries]) {
      if (!KINDS.includes(e.kind) || e.state === 'sending') continue;
      const m = this.marks.get(e.about);
      this.marks.delete(e.about);
      // Finishing failed, but it was to be taken back anyway: it is where the human wants it.
      if (!(e.kind === 'accept' && m?.want === 'open')) this.notice = { all: [m?.s ?? { id: e.about, title: '作業' }], at: this.now(), error: `${e.kind === 'accept' ? 'アーカイブできませんでした' : '戻せませんでした'}：${e.error ?? '理由は分かりません'}` };
      this.outbox.drop(e.id);
    }
  }

  /** What to say on the first screen, while it is still news. A failure stays until something else is done. */
  get told() {
    return this.notice && (this.notice.error || this.now() - this.notice.at < UNDO_MS) ? this.notice : null;
  }

  /** The PC's state with what was just done laid over it. */
  over(home) {
    if (!home || !this.marks.size) return home;
    const listed = new Set([...home.running, ...home.done, ...home.items.map((i) => ({ id: i.sessionId }))].map((s) => s.id));
    const back = [];
    const away = new Set();
    for (const [id, m] of this.marks) {
      if (m.want === 'done') away.add(id);
      else if (!listed.has(id)) back.push({ ...m.s, unread: false }); // called done is looked at, for the PC too: it must not change place when the PC's state comes
    }
    return { ...home, done: [...back, ...home.done.filter((s) => !away.has(s.id))] };
  }

  /**
   * A new state came. A mark it agrees with has done its part. One it does not agree with stays for a moment (the state
   * may have been on its way when the PC said yes); after that the PC's word counts, e.g. work reopened there.
   */
  pushed(home) {
    const listed = new Set([...home.running, ...home.done].map((s) => s.id));
    for (const [id, m] of this.marks) {
      if (m.settledAt !== null && (listed.has(id) === (m.want === 'open') || this.now() - m.settledAt > 3000)) this.marks.delete(id);
    }
  }
}
