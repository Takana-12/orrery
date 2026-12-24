// All pages, laid on each other like the apps of an iPhone: drawn through sideways, pressed to be opened, thrown up to be put
// away. The page that is opened is the card itself, grown to the whole screen; pushed by its bar it becomes a card again, or
// gives way to the one beside it. Here is only how they stand and move. What is on them is sheet.js; which there are, and what
// comes of a movement, is said by whoever shows them (hooks).
//
// While a finger holds them they are placed with every move of it. Let go, they run on springs that begin as fast as the
// finger was; that way is reckoned at once and handed to the browser as a finished animation, which runs on beside this page's
// own work, and as smoothly as the screen can. Touched on the way, all of it stops exactly where it is.
//
// The browser is made to lay out the pages once for a movement, however many there are: first all is written, then measured.
import { Card } from '/card.js';
import { Pace, Spot, moments, project, rubber, thrown, wayOf } from '/motion.js';
import { reachOf, roomOf, seen, stepAt } from '/seats.js';
import { sheetOf } from '/sheet.js';
import { full, stand, writing } from '/stage.js';

const OPEN = { response: 0.42, damping: 1 };
const LET_GO = { response: 0.38, damping: 0.86 };
const LIFTED = { response: 0.36, damping: 0.8 };
const COME = { response: 0.5, damping: 0.88 };
/** Pages this near to the one in front are made ready; those a flick still comes by are there with what is known of them. */
const READY = 3;
const NEAR = 6;
const root = globalThis.document?.documentElement;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const part = (x) => Math.min(1, Math.max(0, x));
/** After the next picture: it can wait until then. */
const afterwards = (act) => requestAnimationFrame(() => setTimeout(act));

let box = null; // #deck
let probe = null; // tells what the edges of the screen take
let room = null;
/** What follows from what the finger did. */
let hooks = {
  /** Pressed. */
  open: (_id) => {},
  /** Pushed up, or pinched: all of them are wanted. */
  all: () => {},
  /** The page beside it is wanted. by: 1 to the right, -1 to the left. */
  turn: (_id, _by) => {},
  /** Thrown up. Answers whether it goes. */
  away: async (_id) => false,
  /** Whether it can be thrown up at all, and what is said when it was tried nevertheless. */
  can: (_id) => true,
  stuck: (_id) => {},
  /** The work that lies around this one among all of them (left to right). */
  around: (_id) => [],
  /** Another one is in front, or everything has come to rest. */
  news: () => {},
  /** What its name says (card.js: call). */
  name: (_work) => ({}),
  /** So much of the screen is covered from below, over the cards (px). */
  cover: () => 0,
};

const cards = new Map(); // id -> card, those on their way out too
let row = []; // the cards that are there, left to right
let front = null; // the one in the middle, or the page that is open
let paged = false; // one page is what is wanted, not all of them
const S = new Spot(0, 0.0015); // which place of the row stands in the middle
const P = new Spot(0, 0.0012); // 0: cards, 1: a page
const spots = () => [S, P, ...[...cards.values()].flatMap((c) => [c.at, c.lift, c.show])];
let run = null; // what goes on by itself: { length, began, ways }
let going = false; // it is to go on, and has not been told to the browser yet
let finger = null;
let later = null; // what the row is to be, once nothing moves any more
const fromAbove = new Set(); // called back: they come the way they went

// ---- a card ---------------------------------------------------------------------------------------------------

function makeCard(id) {
  const c = new Card(id, (id) => hooks.open(id));
  c.open.addEventListener('focus', () => !paged && c.open.matches(':focus-visible') && deck.to(c.id));
  cards.set(id, c);
  box.append(c.node);
  return c;
}
function drop(c) {
  cards.delete(c.id);
  unlaid.delete(c);
  c.remove();
}
const distance = (c) => Math.abs(c.at.to - S.to);
/** Its name; and its page, once it lies near enough to be looked at. */
function dress(c, near = distance(c) <= READY) {
  if (c.work) c.call(hooks.name(c.work));
  if (near || c.sheet) page(c, near);
}
function page(c, near) {
  if (c.sheet?.id !== c.id) {
    c.hold(sheetOf(c.id));
    c.sheet.anew();
    c.sheet.onChange = () => cards.get(c.id) === c && relay(c);
    relay(c);
  }
  const still = !(paged && c === front);
  if (c.sheet.node.inert !== still) c.sheet.node.inert = still;
  c.sheet.update({ want: near, live: c === front });
}

/**
 * How the pages lie on their cards. When something on them has changed it is reckoned for all of them at once, before the next
 * picture. What waits for the human stands over the lower part of the one in front (`cover`: px of the screen).
 */
let cover = 0;
const unlaid = new Set();
let soon = 0;
const layLater = () => { soon ||= requestAnimationFrame(layOut); };
const relay = (c) => (unlaid.add(c), layLater());
const reckon = (c) => c.sheet.lead(cover ? (room.H - cover - room.y) / room.k - 20 : room.h / room.k - 60);
function layOut() {
  cancelAnimationFrame(soon);
  soon = 0;
  for (const c of cards.values()) if (c.sheet?.changed()) unlaid.add(c);
  // While one is read it does not matter how it lies on its card: that is reckoned when it becomes one of them.
  const read = paged && !P.run && !finger?.how ? front : null;
  const covers = hooks.cover();
  if (cover !== covers) {
    cover = covers;
    for (const c of row) if (c.sheet) unlaid.add(c);
  }
  // While it grows or gets smaller it stays as it lies; only what has not been seen yet can still find its place.
  const held = run ? !!P.run : P.x > 0 && P.x < 1;
  const now = [...unlaid].filter((c) => c.sheet && c !== read && (!held || c.lead === null));
  for (const c of now) (unlaid.delete(c), c.sheet.settle());
  for (const c of now) c.lead = reckon(c);
  for (const c of now) c.put(c.look(room, S.x, P.x), Card.PAGE);
}

// ---- where everything stands -----------------------------------------------------------------------------------

/** Put everything where it is after t seconds. What is out of sight has only to lie on the right side. */
function place(t = 0) {
  const [s, p] = [S.at(t), P.at(t)];
  for (const c of cards.values()) {
    const d = c.at.at(t) - s;
    if (c.hide(seen(room, d, p) ? 0 : Math.sign(d)) || !c.far) c.put(c.look(room, s, p, t));
  }
}

/**
 * What goes up past its place goes out of sight under the clock: softly, as a page does that is read (glass.css: .edge). So does
 * the upper edge of a card that becomes a page. When that has come to rest (`paged`) it is read.
 */
const lifted = () => root.classList.toggle('lifted', (P.to > 0 && !root.classList.contains('paged')) || [...cards.values()].some((c) => c.lift.x < 0 || c.lift.to < 0));

const passed = () => (!run ? 0 : run.ways ? Math.min(run.length, (run.ways[0].currentTime ?? 0) / 1000) : (performance.now() - run.began) / 1000);
/** Everything stops where it is, and knows how fast it was. Whoever stops it lets it go on (`play`), also when it was nearly there: it has to come to rest. */
function halt() {
  going = false;
  if (!run) return;
  const { ways } = run;
  const t = passed();
  run = null;
  clearTimeout(nearly);
  for (const x of spots()) x.on(t);
  place();
  for (const w of ways ?? []) {
    w.onfinish = null;
    w.cancel();
  }
}
let nearly = 0;
/** Everything goes on from here by itself, until it is where it was aimed: as soon as all that belongs to it has been said. */
function play() {
  halt();
  going = true;
  queueMicrotask(begin);
}
function begin() {
  if (!going) return;
  going = false;
  const length = Math.max(0, ...spots().map((x) => (x.run ? x.over : 0)));
  if (!length) return finger?.how ? sweep() : rest();
  lifted();
  if (S.run || P.run || finger?.how) root.classList.add('moving'); // when others only find their places, what belongs to the one in front stays
  if (finger?.how) return byHand(length);
  const times = moments(length);
  const [s, p] = [times.map((t) => S.at(t)), times.map((t) => P.at(t))];
  // What belongs to the page in front comes while that is still settling: it is not waited for.
  const there = times[s.findLastIndex((x, i) => Math.abs(x - S.to) > 0.2 || Math.abs(p[i] - P.to) > 0.2) + 1];
  nearly = setTimeout(() => root.classList.remove('moving'), there * 1000);
  const shown = new Set([...cards.values()].filter((c) => times.some((t, i) => seen(room, c.at.at(t) - s[i], p[i]))));
  for (const c of shown) if (!c.sheet) dress(c, true);
  layOut();
  if (calm()) return fade();
  const offsets = times.map((t) => t / length);
  const ways = [];
  for (const c of cards.values()) {
    const far = shown.has(c) ? 0 : Math.sign(c.at.to - S.to);
    if (c.hide(far) && far) c.put(c.look(room, s.at(-1), p.at(-1), length));
    if (!far) ways.push(...c.run(times.map((t, i) => c.look(room, s[i], p[i], t)), offsets, length * 1000));
  }
  if (!ways.length) return rest();
  run = { length, ways };
  ways[0].onfinish = () => rest();
}
/** A finger holds some of it; what else moves is reckoned from picture to picture. */
function byHand(length) {
  const mine = (run = { length, began: performance.now(), ways: null });
  const next = () => {
    if (run !== mine) return;
    const t = passed();
    if (t < length) {
      place(t);
      return requestAnimationFrame(next);
    }
    halt();
    sweep();
  };
  requestAnimationFrame(next);
}
/** For whoever is made ill by things that fly about: the new picture takes the place of the old one. */
function fade() {
  box.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
  rest();
}
/** Those that have gone are not kept. */
function sweep() {
  for (const c of [...cards.values()]) if (c.gone && !c.at.run && !c.lift.run && !c.show.run && !(c.sinks && S.run)) drop(c);
}
function rest() {
  run = null;
  going = false;
  clearTimeout(nearly);
  for (const x of spots()) x.on(Infinity);
  sweep();
  among();
  place();
  root.classList.remove('moving');
  root.classList.toggle('paged', paged);
  lifted();
  for (const c of row) if (c.sheet || !paged) dress(c);
  if (unlaid.size) layLater();
  if (later) {
    const [list, how] = later;
    later = null;
    lay(list, paged ? { still: true } : how);
  }
  ahead();
  hooks.news();
}
let spare = 0;
/** While nothing goes on, those a flick would come by are made, one at a time. */
function ahead() {
  clearTimeout(spare);
  spare = setTimeout(() => {
    if (run || going || finger || paged) return;
    const c = row.filter((x) => !x.sheet && distance(x) <= NEAR).sort((a, b) => distance(a) - distance(b))[0];
    if (c) (page(c, false), ahead());
  }, 90);
}

// ---- which there are ------------------------------------------------------------------------------------------

/** Further right is further in front. What leaves lies on what comes to its place. By ear one goes from the newest to the oldest. */
function layers() {
  box.setAttribute('aria-owns', row.map((c) => c.node.id).reverse().join(' '));
  // The page that is read lies over all of them, or the one to the right of it would throw its shadow on it.
  const over = (c) => c.comes || (c.gone && c.up) || (paged && c === front && finger?.how !== 'up');
  for (const c of cards.values()) c.node.style.zIndex = String(2 * Math.round(c.at.to) + (c.gone ? 3 : 2) + (over(c) ? 900 : 0));
}
/** What came in over all the others lies among them from now on. */
function among() {
  const came = [...cards.values()].filter((c) => c.comes);
  for (const c of came) c.comes = false;
  if (came.length) layers();
}
/** They were to go up, and are kept after all: they come down again. */
function stay(list) {
  const kept = list.filter((c) => c.up && !c.gone);
  for (const c of kept) {
    c.up = false;
    c.lift.aim(0, LIFTED);
  }
  return kept.length > 0;
}
/** Off the screen, above. */
const above = () => -(room.y + room.h + 90);
function leave(c) {
  c.gone = true;
  if (c.up) c.lift.aim(above(), { response: 0.5, damping: 1 });
  else c.show.aim(0, { response: 0.3, damping: 1 });
}
/**
 * The row from now on: `list` (work, left to right).
 *   to     the one that comes to the front; else the one that is there stays
 *   side   -1 | 1: another kind of work, which lies to the left or right of what is shown: it is drawn through to
 *   still  nothing of the change can be seen
 */
function lay(list, { to = null, side = 0, still = false } = {}) {
  const on = !finger && (!!run || going);
  halt();
  const [old, was] = [row, front];
  const next = list.map((s) => {
    const c = cards.get(s.id) ?? makeCard(s.id);
    c.work = s;
    return c;
  });
  const fresh = next.filter((c) => !old.includes(c));
  const left = old.filter((c) => !next.includes(c));
  const last = next.length - 1;
  const inView = (c) => !still && seen(room, c.at.x - S.x, P.x);
  for (const c of fresh) if (c.gone) (Object.assign(c, { gone: false, up: false, sinks: 0 }), c.show.aim(1), c.lift.aim(0, OPEN)); // it was on its way out
  row = next;
  let goal = to ? next.findIndex((c) => c.id === to) : next.indexOf(was);

  if (side && old.length) {
    // The other kinds lie in the same long row, and only what is near of them is drawn past. To the left of it (side < 0) the old
    // ones go out at the right, and the new ones are found under them; to the right, new ones are drawn over the old ones, which
    // sink into the pile.
    if (goal < 0) goal = last;
    const i = old.indexOf(was);
    const deep = Math.max(1, Math.min(3, goal + 1)); // also when nothing comes in their place
    const by = (side < 0 ? next.length + Math.min(1, i) : goal - deep) - was.at.to;
    S.shift(by);
    for (const c of cards.values()) if (c.gone) c.at.shift(by);
    for (const c of left) {
      if (Math.abs(old.indexOf(c) - i) > 1) drop(c);
      else {
        c.at.shift(by);
        c.gone = true;
        if (side < 0) c.at.aim(c.at.to + 1, OPEN);
        else c.sinks = deep;
      }
    }
    next.forEach((c, n) => {
      c.at.put(n);
      if (side > 0 && n <= goal - deep) (c.show.put(0), c.show.aim(1, { response: 0.6, damping: 1 })); // under the old ones, until those have sunk
    });
    S.aim(Math.max(0, goal), { response: 0.46, damping: 1 });
  } else {
    // What was in front stays where it is; the others find their places around it.
    const near = next.includes(was) ? was : (left.length && was && [...old.slice(0, old.indexOf(was)).reverse(), ...old.slice(old.indexOf(was))].find((c) => next.includes(c))) || null;
    const by = near ? next.indexOf(near) - near.at.to : 0;
    if (by) for (const c of cards.values()) c.at.shift(by);
    if (by) S.shift(by);
    if (goal < 0) goal = near ? next.indexOf(near) : last;
    next.forEach((c, n) => {
      if (c.at.to === n && !fresh.includes(c)) return;
      if (!fresh.includes(c) && inView(c)) return c.at.aim(n, OPEN);
      c.at.put(n);
      if (!fresh.includes(c) || still || c.id === to) return;
      if (fromAbove.delete(c.id)) (c.lift.put(above()), c.lift.aim(0, COME));
      else if (n < goal + 1 || !old.length) (c.show.put(0), c.show.aim(1, OPEN));
    });
    // Where nothing was they come to light in their places: there is nothing the row could be drawn past.
    if (still ? near !== was : !old.length) S.put(Math.max(0, goal));
    else if (!still && (S.to !== goal || S.run)) S.aim(Math.max(0, goal), S.run ? S.how : OPEN);
    for (const c of left) {
      if (!inView(c)) {
        drop(c);
        continue;
      }
      if (c === was && c.up) c.at.aim(S.to, S.how); // straight up, whatever comes to its place
      leave(c);
    }
  }
  front = next[goal] ?? null;
  if (to && !still && fresh.includes(front)) {
    // It comes straight to the middle, over all the others: from the box below in which it was asked for, or back from above.
    front.lift.put(fromAbove.delete(to) ? above() : room.H - room.y);
    front.lift.aim(0, COME);
    front.show.put(1);
    front.at.put(S.x);
    front.at.aim(goal, S.how);
    front.comes = true;
  }
  stay(row);
  layers();
  box.dataset.count = String(row.length);
  for (const c of row) dress(c);
  if (on || spots().some((x) => x.run)) return play();
  place();
  if (!finger) sweep();
}

// ---- the finger ------------------------------------------------------------------------------------------------

/** The click that ends a movement presses nothing, however late a busy phone tells of it: until the next press begins. */
function mute(node) {
  const no = (c) => (c.stopImmediatePropagation(), c.preventDefault());
  const over = () => {
    clearTimeout(end);
    node.removeEventListener('click', no, true);
    removeEventListener('pointerdown', over, true);
  };
  const end = setTimeout(over, 600);
  node.addEventListener('click', no, true);
  addEventListener('pointerdown', over, true);
}
/** The row goes no further by itself. What was to sink into it on the way fades where it is. */
function catchRow() {
  S.put(S.x);
  among();
  for (const c of cards.values()) if (c.sinks && !c.show.run) c.show.aim(0, { response: 0.3, damping: 1 });
}
/** The place of the row that is nearest to the middle. */
const nearest = () => Math.min(row.length - 1, Math.max(0, Math.round(S.x)));
/** Past the ends of the row there is nothing: it gives a little. */
function ends(x, step) {
  const over = x < 0 ? x : Math.max(0, x - Math.max(0, row.length - 1));
  return over ? x - over + rubber(over * step, room.W * 0.45) / step : x;
}
function take(f, how, e) {
  f.how = how;
  [f.x, f.y] = [e.clientX, e.clientY]; // from here on, exactly with the finger
  if (f.id >= 0) f.node.setPointerCapture(f.id);
  halt();
  if (f.on === 'bar' && how === 'up') {
    stand(null);
    f.row = row.map((c) => c.work);
    lay(hooks.around(front.id), { still: true });
    unlaid.add(front); // it has been scrolled
    layOut();
  }
  catchRow();
  if (f.on === 'bar') P.put(P.x);
  else if (how === 'up') f.card.lift.put(f.card.lift.x);
  // Pages are turned from the one that is open, also when that is still on its way.
  Object.assign(f, { s: S.x, p: P.x, lift: f.card?.lift.x ?? 0, first: f.on === 'bar' ? row.indexOf(front) : Math.round(S.x) });
  root.classList.add('moving');
  root.classList.remove('paged');
  lifted();
  if (spots().some((x) => x.run)) play();
}
function follow(f, dx, dy) {
  if (f.on === 'cards' && f.how === 'up') {
    const free = hooks.can(f.card.id);
    f.card.lift.put(f.lift + (dy > 0 ? rubber(dy, 60) : free ? dy : rubber(dy, 90)));
    lifted();
  } else {
    if (f.how === 'up') {
      const far = reachOf(room);
      const q = f.p + dy / far;
      P.put(q < 0 ? rubber(q * far, far) / far : Math.min(1, q));
    }
    const step = stepAt(room, P.at(passed())); // the pages may still be on their way to being cards
    S.put(ends(f.s - dx / step, step));
  }
  place(passed());
}
function letGo(f, v) {
  if (f.on === 'cards') {
    if (f.how === 'up') {
      void thrownUp(f.card, v.y);
      return glide(nearest()); // it may have been taken while the row was on its way
    }
    S.v = -v.x / room.step;
    let to = Math.round(S.x + project(S.v));
    if (to === f.first && Math.abs(v.x) > 280) to += Math.sign(S.v); // a flick is always one card at least
    return glide(Math.min(row.length - 1, Math.max(0, to)));
  }
  if (f.how === 'spread') {
    if (P.x > 0.25) return hooks.open(front.id);
    S.aim(row.indexOf(front), LET_GO);
    P.aim(0, LET_GO);
    return play();
  }
  if (f.how === 'side') {
    const width = stepAt(room, 1);
    const by = (S.x - f.s) * width;
    S.v = -v.x / width;
    const goes = Math.abs(by) > 64 || (Math.abs(by) > 16 && Math.abs(v.x) > 420 && Math.sign(S.v) === Math.sign(by));
    const to = f.first + (goes ? Math.sign(by) : 0);
    if (to !== f.first && row[to]) return hooks.turn(row[to].id, Math.sign(by));
    S.aim(f.first, LET_GO);
    return play();
  }
  const far = reachOf(room);
  [P.v, S.v] = [v.y / far, -v.x / stepAt(room, P.x)];
  if (P.x + P.v * 0.12 < 0.72) return hooks.all();
  // It is read on, with all those beside it that were there.
  root.classList.add('paged');
  layers();
  stand(front.sheet.pane);
  later ??= [f.row, {}];
  S.aim(row.indexOf(front), LET_GO);
  P.aim(1, { response: 0.36, damping: 1 });
  play();
}
/** The card at this place comes to the middle. */
function glide(at) {
  const to = Math.max(0, at); // the last one may just have gone
  among();
  front = row[to] ?? null;
  S.aim(to, thrown(to - S.x, S.v));
  play();
  afterwards(() => hooks.news());
}
async function thrownUp(c, vy) {
  c.lift.v = vy;
  const far = c.lift.x + vy * 0.14;
  if (!hooks.can(c.id)) {
    c.lift.aim(0, LIFTED);
    play();
    if (far < -40) hooks.stuck(c.id);
  } else if (far > -room.h * 0.24) {
    c.lift.aim(0, LIFTED);
    play();
  } else await askAway(c);
}
/** It hangs there while the human is asked. */
async function askAway(c) {
  c.lift.aim(-Math.min(0.17 * room.h, room.y + 40), LIFTED);
  play();
  const goes = await hooks.away(c.id);
  if (goes) hooks.news();
  if (goes && (c.up || c.gone)) return; // it is said to go up (deck.up), and goes when the row is laid without it
  c.lift.aim(0, LIFTED);
  play();
}

/** Fingers on `node` move the pages: on the cards themselves ('cards'), or on the bar of a page ('bar'). */
function listen(node, on) {
  node.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button || !room) return;
    if (finger) release(null, false); // there is no other: that one went without a word
    if (on === 'cards' ? paged : !paged || writing()) return;
    finger = { id: e.pointerId, node, on, x: e.clientX, y: e.clientY, how: null, pace: new Pace(), card: e.target.closest('.card')?.card ?? null, caught: false };
    finger.pace.add(e.clientX, e.clientY, e.timeStamp);
    if (on === 'cards' && run && Math.abs(S.at(passed()) - S.to) > 0.06) {
      // Touched on its way: it stands still, and the finger has it.
      finger.caught = true;
      halt();
      catchRow();
      if (spots().some((x) => x.run)) play();
    }
  });
}
function move(e) {
  const f = finger;
  if (!f || e.pointerId !== f.id) return;
  f.pace.add(e.clientX, e.clientY, e.timeStamp);
  if (!f.how) {
    const how = wayOf(e.clientX - f.x, e.clientY - f.y);
    if (!how) return;
    const cards = f.on === 'cards';
    if (how === 'down' || (cards && (!row.length || (how === 'up' && (!f.card || f.card.gone))))) return release(e, false);
    take(f, how, e);
  }
  follow(f, e.clientX - f.x, e.clientY - f.y);
}
/** The finger has gone. given: it was lifted, and what it did counts; else it was taken away. */
function release(e, given) {
  const f = finger;
  if (!f) return;
  finger = null;
  if (f.id >= 0 && (f.how || f.caught)) mute(f.node);
  if (f.how) return letGo(f, given ? f.pace.of(e.timeStamp) : { x: 0, y: 0 });
  if (f.caught) return glide(nearest());
  // What came meanwhile finds its place, once what was pressed has done its work.
  if (later) afterwards(() => later && !finger && !run && !going && rest());
}

/** Two fingers: a page is pinched into its card, a card is spread to its page (Safari only). Larger than the screen, it is only read. */
function pinches() {
  let from = null;
  addEventListener('gesturestart', () => { from = null; });
  addEventListener('gesturechange', (e) => {
    if (!room || !front || visualViewport.scale > 1.01 || writing() || root.classList.contains('asking')) return;
    if (!from) {
      if (paged ? e.scale > 0.94 : e.scale < 1.06) return;
      if (finger?.on === 'cards' && finger.how === 'up') finger.card.lift.aim(0, LIFTED); // one of the two had already lifted it
      from = finger = { scale: e.scale, node: box, on: 'bar', id: -1, card: front };
      take(from, paged ? 'up' : 'spread', { clientX: 0, clientY: 0 });
    }
    e.preventDefault();
    if (finger !== from) return;
    P.put(part(from.p + (e.scale / from.scale - 1) / (paged ? 1 - room.k : 1 / room.k - 1)));
    place(passed());
  }, { passive: false });
  addEventListener('gestureend', () => {
    if (from && finger === from) release(null, false);
    from = null;
  });
}

// ---- for whoever shows them -----------------------------------------------------------------------------------

export const deck = {
  /** `node`: where they lie. `edges`: its paddings say what the edges of the screen take, its height how far a page goes on above it. */
  start(node, edges, given) {
    [box, probe] = [node, edges];
    hooks = { ...hooks, ...given };
    listen(box, 'cards');
    // Heard wherever it goes: the bar on which it began may have given way to another one.
    addEventListener('pointermove', move);
    addEventListener('pointerup', (e) => e.pointerId === finger?.id && release(e, true));
    addEventListener('pointercancel', (e) => e.pointerId === finger?.id && release(e, false));
    pinches();
    // Whether one goes by keys: the ring around the card that would be pressed says nothing to a finger (deck.css).
    addEventListener('keydown', (e) => root.classList.toggle('keys', !e.target.matches?.('textarea, input')), true);
    addEventListener('pointerdown', () => root.classList.remove('keys'), true);
    box.addEventListener('keydown', (e) => {
      const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      const c = by && !paged && row[row.indexOf(front) + by];
      if (!c) return;
      e.preventDefault();
      deck.to(c.id);
      c.open.focus({ preventScroll: true });
    });
    let quiet = 0;
    box.addEventListener('wheel', (e) => {
      if (paged || !row.length || finger) return;
      e.preventDefault();
      halt();
      S.put(Math.min(row.length - 0.6, Math.max(-0.4, S.x + (e.deltaX + e.deltaY) / room.step)));
      place();
      clearTimeout(quiet);
      quiet = setTimeout(() => !paged && glide(nearest()), 140);
    }, { passive: false });
  },
  /** The bar of a page: pushed, the pages move. */
  handle: (node) => listen(node, 'bar'),
  /** The screen has another size. */
  measure() {
    const [W, H] = [box.clientWidth, full()];
    if (!W || !H) return;
    const s = getComputedStyle(probe);
    const [top, low, over] = [s.paddingTop, s.paddingBottom, s.height].map((x) => parseFloat(x) || 0);
    const names = (H > 480 ? 62 : 54) + (root.classList.contains('lined') ? 44 : 0);
    const on = !finger && (!!run || going);
    halt();
    room = roomOf({ W, H, top: top + names, bottom: H - low - 54 - (H > 480 ? 70 : 12), over });
    box.style.setProperty('--card-w', `${Math.round(room.w)}px`);
    for (const c of cards.values()) {
      c.far = null; // those out of sight have to be placed anew, too
      if (c.sheet) relay(c);
    }
    place();
    if (on || spots().some((x) => x.run)) play();
  },
  get front() { return front?.id ?? null; },
  get paged() { return paged; },
  /** Ids, left to right, as they lie now. */
  get order() { return row.map((c) => c.id); },
  get moving() { return !!run || going || !!finger?.how; },
  sheet: (id) => cards.get(id)?.sheet ?? null,

  /** The work there is now. Not while something moves that it would change under the eyes: then when that has come to rest (false). */
  fill(list, given = {}) {
    const same = list.length === row.length && list.every((s, i) => s.id === row[i].id);
    const how = { ...later?.[1], ...given };
    later = null;
    if (!same && (finger || P.run || (S.run && !how.to && !how.side))) {
      later = [list, how];
      return false;
    }
    if (same && (!how.to || how.to === front?.id) && !how.side) {
      list.forEach((s, i) => { row[i].work = s; });
      for (const c of row) dress(c);
      if (stay(row)) play();
    } else lay(list, paged ? { still: true } : how);
    return true;
  },
  /** What was sent has got its number at the PC: the card is the same. */
  rename(from, to) {
    const c = cards.get(from);
    if (!c || cards.has(to)) return;
    cards.delete(from);
    cards.set(to, Object.assign(c, { id: to }));
    if (c.work) c.work = { ...c.work, id: to };
  },
  /** What stands over the cards from below may have another size now. */
  covered: () => layLater(),
  /** This one comes to the middle. */
  to(id) {
    const to = row.findIndex((c) => c.id === id);
    if (paged || to < 0 || row[to] === front) return;
    halt();
    glide(to);
  },
  /** This one is read. */
  open(id) {
    halt();
    later = finger = null; // whoever still holds the page that was there holds nothing now
    const first = !front;
    let to = row.findIndex((c) => c.id === id);
    if (to < 0) {
      lay(hooks.around(id), { to: id, still: true });
      halt();
      to = row.findIndex((c) => c.id === id);
      S.put(to);
    }
    if (paged && Math.abs(to - S.x) > 1.01) S.put(to); // not one of those beside it
    front = row[to];
    paged = true;
    for (const c of cards.values()) c.node.classList.toggle('now', c === front);
    layers();
    dress(front, true);
    if (first) P.put(1);
    else {
      S.aim(to, P.x > 0.98 ? LET_GO : OPEN);
      P.aim(1, OPEN);
    }
    if (P.x === 1) root.classList.add('paged');
    stand(front.sheet.pane);
    front.sheet.read();
    front.sheet.title.focus({ preventScroll: true });
    play();
  },
  /** All of them are looked at. `away`: the page that was open has been put away. */
  close({ away = false } = {}) {
    if (!paged) return;
    halt();
    stand(null);
    later = finger = null;
    front.sheet?.leave();
    unlaid.add(front); // it has been scrolled
    root.classList.remove('paged');
    for (const c of cards.values()) c.node.classList.remove('now');
    lay(hooks.around(front.id), { still: true });
    paged = false;
    layers();
    P.aim(0, P.v ? { response: 0.4, damping: 0.9 } : OPEN);
    if (away) {
      front.up = true;
      lay(row.filter((c) => c !== front).map((c) => c.work));
    } else {
      S.aim(row.indexOf(front), LET_GO);
      play();
    }
    front?.open.focus({ preventScroll: true });
  },
  /** Lift this one off the row and ask whether it is to go. */
  ask: (id) => (cards.get(id) ? askAway(cards.get(id)) : null),
  /** These go up when they leave the row; or come back from there. */
  up(ids) {
    for (const id of ids) if (cards.get(id)) cards.get(id).up = true;
  },
  back(ids) {
    for (const id of ids) fromAbove.add(id);
  },
  /** Nothing is let in here any more: all of it is taken away. */
  clear() {
    halt();
    stand(null);
    for (const c of [...cards.values()]) drop(c);
    [row, front, paged, later, finger] = [[], null, false, null, null];
    S.put(0);
    P.put(0);
    root.classList.remove('paged', 'moving', 'lifted');
  },
  /** Where it was going, at once: the screen has already been turned by someone else. */
  skip() {
    halt();
    rest();
  },
  /** For the tests: how it stands, and what one picture takes. */
  state: () => ({ s: S.at(passed()), p: P.at(passed()), row: row.map((c) => c.id), front: front?.id ?? null, paged, moving: deck.moving, room }),
  place: () => place(passed()),
};
