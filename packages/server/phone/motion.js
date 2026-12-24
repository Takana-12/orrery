// How things move: springs that take over the speed of the finger, how far a flick would still carry, and the give at an
// end. No DOM. Where something is can be asked for any moment, so a movement can be caught, turned round and gone on with.

/**
 * From `from`, moving at `v` (per second), to `to`: answers where it is and how fast after t seconds.
 * response: about how long it takes (s). damping: 1 does not swing past the end, less does.
 */
export function spring({ from, v = 0, to, response = 0.42, damping = 1 }) {
  const w = (2 * Math.PI) / response;
  const a = from - to;
  if (damping >= 1) {
    const b = v + w * a;
    return (t) => {
      const e = Math.exp(-w * t);
      return { x: to + (a + b * t) * e, v: (b - w * (a + b * t)) * e };
    };
  }
  const wd = w * Math.sqrt(1 - damping * damping);
  const d = damping * w;
  const b = (v + d * a) / wd;
  return (t) => {
    const [e, c, s] = [Math.exp(-d * t), Math.cos(wd * t), Math.sin(wd * t)];
    return { x: to + e * (a * c + b * s), v: e * ((b * wd - d * a) * c - (a * wd + d * b) * s) };
  };
}

/** The longest any movement takes, whatever it was thrown with. */
const LONGEST = 2;
const FRAME = 1 / 60;

/**
 * One value: at rest, or on its spring to where it is going (`over`: how long that takes). `fine`: this near counts as there.
 * Time is told in seconds since it was last moved on (`on`), so all that move together have one clock.
 */
export class Spot {
  constructor(x, fine = 0.5) {
    Object.assign(this, { x, v: 0, to: x, fine, how: {}, run: null, over: 0 });
  }

  at(t = 0) {
    return !this.run ? this.x : t >= this.over ? this.to : this.run(t).x;
  }

  /** It is here now, by hand. */
  put(x, v = 0) {
    Object.assign(this, { x, v, to: x, run: null });
  }

  /** From where it is, as fast as it is, to there. */
  aim(to, how = {}) {
    Object.assign(this, { to, how, over: 0 });
    this.run = this.x === to && !this.v ? null : spring({ from: this.x, v: this.v, to, ...how });
    for (let t = 0; this.run && t < LONGEST; t += FRAME) {
      const { x, v } = this.run(t);
      if (Math.abs(x - to) > this.fine || Math.abs(v) * FRAME > this.fine) this.over = t + FRAME;
    }
  }

  /** t seconds have gone by: that is now the beginning. The way it takes stays the same. */
  on(t) {
    if (!this.run) return;
    if (t >= this.over) return this.put(this.to);
    Object.assign(this, this.run(t));
    this.aim(this.to, this.how);
  }

  /** The same place, counted from another beginning. */
  shift(by) {
    this.x += by;
    this.to += by;
    if (this.run) this.aim(this.to, this.how);
  }
}

/**
 * The moments (s) at which a movement of this length is told to the browser, which goes straight from each to the next: close
 * together while its speed changes most, further apart as it comes to rest.
 */
export function moments(length) {
  const all = [0];
  while (all.at(-1) < length) {
    const t = all.at(-1);
    all.push(Math.min(length, t + (t < 0.3 ? FRAME / 2 : t < 0.5 ? FRAME : FRAME * 4)));
  }
  return all;
}

/** How far it would still go by itself, let go at `v` per second (as far as iOS lets a page that stops at pages go). */
export const project = (v) => v * 0.4;

/** The spring for what is let go at `v` with `far` to go: further takes longer, and a short flick swings past a little. */
export const thrown = (far, v) => ({ response: Math.min(0.8, 0.4 + 0.07 * Math.abs(far)), damping: Math.abs(v) > 2 && Math.abs(far) < 2.5 ? 0.88 : 1 });

/** What gives when it is pulled `by` past its end: less and less, and never as far as `room`. */
export const rubber = (by, room) => Math.sign(by) * room * (1 - 1 / ((Math.abs(by) * 0.55) / room + 1));

/** How fast a finger goes: over the last moments only, and not at all when it came to rest before it let go. */
export class Pace {
  constructor() {
    this.seen = [];
  }

  /** at: ms */
  add(x, y, at) {
    this.seen.push({ x, y, at });
    while (this.seen.length > 2 && at - this.seen[0].at > 80) this.seen.shift();
  }

  /** px per second, let go at `at`. */
  of(at) {
    const [a, b] = [this.seen[0], this.seen.at(-1)];
    if (!a || b.at - a.at < 1 || at - b.at > 70) return { x: 0, y: 0 };
    const s = (b.at - a.at) / 1000;
    return { x: (b.x - a.x) / s, y: (b.y - a.y) / s };
  }
}

/** What a movement of the finger is: nothing yet (null), 'side', 'up' or 'down'. */
export function wayOf(dx, dy) {
  if (Math.hypot(dx, dy) < 10) return null;
  if (Math.abs(dx) > Math.abs(dy)) return 'side';
  return dy < 0 ? 'up' : 'down';
}
