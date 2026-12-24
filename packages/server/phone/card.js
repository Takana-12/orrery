// One page among the others: what it is made of, and how it looks at one moment. Where it stands is reckoned by seats.js, when
// and how it moves by deck.js, and what is on it is a sheet (sheet.js).
import { el, fill, icon } from '/dom.js';
import { Spot } from '/motion.js';
import { seat } from '/seats.js';

const part = (x) => Math.min(1, Math.max(0, x));

/** What of it moves: which node, and which of its styles. From PAGE on it belongs to the sheet. */
const PARTS = [
  [(c) => c.body, 'transform'], [(c) => c.body, 'opacity'], [(c) => c.shade, 'opacity'],
  [(c) => c.name, 'transform'], [(c) => c.lamp, 'opacity'], [(c) => c.words, 'opacity'],
  [(c) => c.sheet?.node.firstChild, 'transform'], [(c) => c.sheet?.head, 'opacity'],
];
const PAGE = 6;
let made = 0;

export class Card {
  static PAGE = PAGE;
  work = null;
  sheet = null;
  /** How much further up its page lies on it than when it is read, in px of the page (null: not reckoned yet). */
  lead = null;
  /** 0: it is seen. -1 | 1: it lies out of sight, at the left or the right. */
  far = null;
  /** Its place in the row; how far it is thrown up; how much of it is there. */
  at = new Spot(0, 0.0015);
  lift = new Spot(0);
  show = new Spot(1, 0.004);
  /** On its way out; that way is up. */
  gone = false;
  up = false;
  /** It goes down into the pile when it comes this many places behind the one in front (0: it does not). */
  sinks = 0;
  /** It comes in over all the others. */
  comes = false;
  #had = [];
  #said = '';

  constructor(id, press) {
    this.id = id;
    [this.lamp, this.words, this.shade] = [el('span', { class: 'lamp' }), el('span', { class: 'words' }), el('i', { class: 'shade' })];
    this.face = el('div', { class: 'face' }, this.shade);
    this.open = el('button', { type: 'button', class: 'press', onclick: () => press(this.id) });
    this.body = el('div', { class: 'body' }, this.face, this.open);
    this.name = el('div', { class: 'name', 'aria-hidden': 'true' }, this.lamp, this.words);
    this.node = el('section', { class: 'card', id: `card${++made}` }, this.body, this.name);
    this.node.card = this;
  }

  /** What stands over it: { icon, tone, spin, title, about }. label: what is said of it to whoever cannot see it. */
  call(name) {
    const said = JSON.stringify(name);
    if (this.#said === said) return;
    this.#said = said;
    fill(this.lamp, icon(name.icon, `${name.tone}${name.spin ? ' spin' : ''}`));
    fill(this.words, el('b', {}, name.title), el('span', {}, name.about));
    this.open.setAttribute('aria-label', name.label);
  }

  hold(sheet) {
    this.sheet?.node.remove();
    this.sheet = sheet;
    this.lead = null;
    this.#had.length = PAGE;
    this.face.prepend(sheet.node);
  }

  /** How it looks after t seconds, with place `s` in the middle, and p of the way from a card to a page: one value for each part. */
  look(room, s, p, t = 0) {
    const d = this.at.at(t) - s;
    const q = seat(room, d, p);
    const show = this.show.at(t) * (this.sinks ? part((d + this.sinks) / Math.max(0.7, this.sinks - 1)) : 1);
    const k = q.k * (0.9 + 0.1 * show);
    const at = `translate3d(${(q.x + (room.W * (q.k - k)) / 2).toFixed(2)}px, ${(q.y + (room.tall * (q.k - k)) / 2 + this.lift.at(t)).toFixed(2)}px, 0px)`;
    return [
      `${at} scale(${k.toFixed(5)})`, show.toFixed(3), q.shade.toFixed(3),
      at, (q.lamp * show).toFixed(3), (q.name * show).toFixed(3),
      // Its name is written above the card; on the card its page begins below that.
      `translate3d(0px, ${(-(this.lead ?? 0) * (1 - part(p))).toFixed(2)}px, 0px)`, part(p * 2.5 - 1).toFixed(3),
    ];
  }

  put(looks, from = 0) {
    PARTS.forEach(([node, style], i) => {
      if (i < from || this.#had[i] === looks[i]) return;
      const n = node(this);
      if (n) n.style[style] = this.#had[i] = looks[i];
    });
  }

  /** It goes this way by itself: how it looks at each of `offsets` (0 to 1) of `ms`. Answers the animations of what changes. */
  run(looks, offsets, ms) {
    const ways = [];
    PARTS.forEach(([node, style], i) => {
      const keys = looks.map((x) => x[i]);
      if (keys.every((k) => k === keys[0])) return;
      const way = node(this)?.animate({ [style]: keys, offset: offsets }, { duration: ms, easing: 'linear' });
      if (way) ways.push(way);
    });
    this.put(looks.at(-1)); // where it stays when that is over
    return ways;
  }

  /** Answers whether that is new. */
  hide(far) {
    if (this.far === far) return false;
    this.far = far;
    this.node.classList.toggle('far', far !== 0);
    return true;
  }

  remove() {
    this.sheet?.node.remove();
    this.node.remove();
  }
}
