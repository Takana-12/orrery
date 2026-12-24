// How the phone's pages move: springs that go on from the finger, and where each page stands on the way. No screen needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pace, Spot, moments, project, rubber, spring, thrown, wayOf } from '../phone/motion.js';
import { GAP, reachOf, roomOf, seat, seen, stepAt } from '../phone/seats.js';

const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what ?? ''} ${a} is not ${b} (within ${by})`);

test('a spring begins where it is and as fast as it is, and comes to rest where it is to go', () => {
  for (const damping of [1, 0.88, 0.8]) for (const v of [0, 900, -2400]) {
    const at = spring({ from: 120, v, to: -40, response: 0.4, damping });
    near(at(0).x, 120, 1e-9);
    near(at(0).v, v, 1e-6);
    near((at(1e-5).x - at(0).x) / 1e-5, v, 1, 'its speed is that of what it draws');
    near(at(0.3).v, (at(0.3001).x - at(0.2999).x) / 0.0002, 0.5, 'also on the way');
    near(at(2).x, -40, 0.01);
  }
  const stiff = spring({ from: 1, to: 0, response: 0.42, damping: 1 });
  assert.ok(Array.from({ length: 100 }, (_, i) => stiff(i / 50).x).every((x) => x >= 0), 'at 1 it never swings past');
  const past = Math.min(...Array.from({ length: 100 }, (_, i) => spring({ from: 1, to: 0, response: 0.38, damping: 0.86 })(i / 50).x));
  assert.ok(past < 0 && past > -0.01, `a flick swings past by less than a hundredth: ${past}`);
});

test('what moves can be caught, turned round and gone on with, without a jump', () => {
  const s = new Spot(0, 0.001);
  s.aim(3, { response: 0.45 });
  assert.ok(s.over > 0.4 && s.over < 1.1, `it takes ${s.over}s`);
  const before = [s.at(0.099), s.at(0.1)];
  s.on(0.1);
  near(s.x, before[1], 1e-9);
  near(s.v, (before[1] - before[0]) / 0.001, 0.5);
  const v = s.v;
  s.aim(0, { response: 0.45 });
  near(s.at(0.001), s.x + v * 0.001, 0.002, 'turned round it still goes on a little');
  near(s.at(9), 0, 0);
  // The row was given another beginning on the way: everything is further by the same.
  const [here, later] = [s.at(0), s.at(0.2)];
  s.shift(2);
  near(s.at(0), here + 2, 1e-9);
  near(s.at(0.2), later + 2, 1e-9);
  s.put(5);
  assert.deepEqual([s.at(0), s.at(1), s.run], [5, 5, null], 'by hand: it stays there');
  s.aim(5);
  assert.equal(s.run, null, 'nothing to do');
});

test('the speed of a finger is that of its last moments; one that rests is not thrown', () => {
  const p = new Pace();
  for (let t = 0; t <= 200; t += 16) p.add(t < 100 ? 0 : (t - 100) * 2, 0, t);
  near(p.of(200).x, 2000, 150);
  assert.deepEqual(p.of(300), { x: 0, y: 0 }, 'it lay still before it was taken away');
  assert.deepEqual(new Pace().of(1), { x: 0, y: 0 });
  assert.equal(project(1000), 400);
  assert.equal(thrown(1, 0).damping, 1);
  assert.ok(thrown(1, 4).damping < 1 && thrown(5, 4).damping === 1, 'only a short flick swings');
  assert.ok(thrown(9, 9).response <= 0.8);
});

test('past an end it gives less and less; a movement is told only after a few px', () => {
  assert.ok(rubber(20, 100) > 9 && rubber(20, 100) < 12);
  assert.ok(rubber(1e6, 100) <= 100 && rubber(-50, 100) === -rubber(50, 100));
  assert.ok(rubber(1, 100) - rubber(0, 100) > rubber(101, 100) - rubber(100, 100));
  assert.deepEqual([wayOf(4, 4), wayOf(-30, 5), wayOf(4, -30), wayOf(4, 30)], [null, 'side', 'up', 'down']);
});

/** The screens of phones: with the edges the clock and the lower bar take. */
const SCREENS = { tall: { W: 393, H: 852, top: 59, low: 28 }, large: { W: 440, H: 956, top: 62, low: 28 }, old: { W: 375, H: 667, top: 20, low: 14 }, small: { W: 320, H: 568, top: 20, low: 14 }, side: { W: 852, H: 393, top: 0, low: 15 } };
const roomFor = ({ W, H, top, low, over = 0 }) => roomOf({ W, H, top: top + 54, bottom: H - low - 54 - (H > 480 ? 70 : 12), over });
/** As an app on the Home Screen, a page of ours begins below the clock: its cards are as high as the phone all the same. */
const BELOW = { W: 393, H: 793, top: 0, low: 28, over: 66 };

test('the cards stand as in the pictures they were measured from', () => {
  const room = roomFor(SCREENS.tall);
  const W = SCREENS.tall.W;
  const left = (d) => seat(room, d, 0).x / W;
  near(room.k, 0.7, 0.02, 'the one in front');
  near(left(0), (1 - room.k) / 2, 1e-9, 'in the middle');
  near(left(-1), 0.017, 0.007, 'the one behind it is seen at the left edge');
  near(left(1), 0.935, 0.01, 'and the edge of the next at the right');
  assert.ok(left(-2) > 0 && left(-3) > 0 && left(-2) < left(-1), 'further back they lie closer and closer');
  near((seat(room, 0, 0).k - seat(room, -1, 0).k) / 1, 0.018, 0.006, 'each a little smaller');
  assert.ok(seat(room, -1, 0).shade > 0.15 && seat(room, 0, 0).shade === 0 && seat(room, 1, 0).shade === 0);
  assert.deepEqual([seat(room, 0, 0).name, seat(room, -1, 0).name, seat(room, 1, 0).name], [1, 0, 1], 'the name of one that lies under another is not seen');
});

test('on every screen the card has room for its name above and the bar below, and nothing jumps on the way', () => {
  for (const [name, s] of Object.entries({ ...SCREENS, below: BELOW })) {
    const room = roomFor(s);
    assert.ok(room.y >= s.top + 50 && room.y + room.h <= s.H - s.low - 54, `${name}: between the names and the bar`);
    assert.ok(room.k >= 0.3 && room.k <= 0.7, `${name}: ${room.k}`);
    // Drawn through by a hundredth of a card at a time: no part of it moves by more than a few px.
    for (const p of [0, 0.5, 1]) for (let d = -4; d < 2; d += 0.01) {
      const [a, b] = [seat(room, d, p), seat(room, d + 0.01, p)];
      assert.ok(b.x > a.x && b.x - a.x < s.W * 0.02, `${name}: at ${d.toFixed(2)} it goes ${b.x - a.x}px`);
      for (const k of ['y', 'k', 'shade', 'lamp', 'name']) assert.ok(Math.abs(a[k] - b[k]) < (k === 'y' ? 1 : 0.05), `${name}: ${k} at ${d.toFixed(2)}`);
    }
    for (let p = -0.5; p < 1; p += 0.01) assert.ok(seat(room, 0, p).k < seat(room, 0, p + 0.01).k, `${name}: a page only grows`);
  }
});

test('a card goes with the finger exactly, over the cards, over a page, and on the way between them', () => {
  const room = roomFor(SCREENS.tall);
  const { W, H } = room;
  // In front, to the right: one step is as wide as the card is moved.
  near(seat(room, 1, 0).x - seat(room, 0, 0).x, stepAt(room, 0), 1e-9);
  near(seat(room, 0.4, 0).x - seat(room, 0.1, 0).x, 0.3 * stepAt(room, 0), 1e-9);
  assert.equal(stepAt(room, 1), W + GAP);
  // Pushed up by its bar: the lower edge of the page stays under the finger.
  const low = (p) => seat(room, 0, p).y + H * seat(room, 0, p).k;
  for (const by of [0, 20, 77, 150]) near(low(1) - low(1 - by / reachOf(room)), by, 1e-6, 'the lower edge');
});

test('grown to a page, a card has its upper edge behind the clock and its lower one at the end of the screen', () => {
  const room = roomFor(BELOW);
  const [top, low] = [(p) => seat(room, 0, p).y, (p) => seat(room, 0, p).y + room.tall * seat(room, 0, p).k];
  assert.deepEqual([top(1), low(1), seat(room, 0, 1).k], [-66, BELOW.H, 1]);
  near(room.w / room.h, BELOW.W / (BELOW.H + 66), 1e-9, 'the shape of the whole phone');
  // It goes out of sight on the way, as fast as it comes: not at the very end.
  const at = Array.from({ length: 101 }, (_, i) => i / 100).find((p) => top(p) <= 0);
  assert.ok(at > 0.3 && at < 0.7, `out of sight at ${at}`);
  near(top(1) - top(0.99), top(0.5) - top(0.49), 1e-9, 'and does not come to a stop there');
  for (const by of [0, 20, 77, 150]) near(low(1) - low(1 - by / reachOf(room)), by, 1e-6, 'the lower edge stays with the finger');
});

test('told to the browser at few moments, a movement still goes where the spring goes', () => {
  const room = roomFor(SCREENS.tall);
  const spot = (x, v, to, how, fine) => {
    const s = Object.assign(new Spot(x, fine), { v });
    s.aim(to, how);
    return s;
  };
  const corners = (d, p) => { const q = seat(room, d, p); return [q.x, q.y, q.x + room.W * q.k, q.y + room.H * q.k]; };
  const cards = (s) => (t) => Array.from({ length: 9 }, (_, i) => corners(i - s.at(t), 0)).flat();
  const [open, flick, fling, up] = [spot(0, 0, 1, { response: 0.42 }, 0.0012), spot(0.4, 4, 1, thrown(0.6, 4), 0.0015), spot(0.4, 20, 8, thrown(7.6, 20), 0.0015), spot(-200, -2500, -760, { response: 0.5 }, 0.5)];
  for (const [name, s, at, px] of [['a card is opened', open, (t) => corners(0, open.at(t)), 0.5], ['a flick', flick, cards(flick), 0.5], ['far through all of them', fling, cards(fling), 6], ['thrown up', up, (t) => [up.at(t)], 1]]) {
    const all = moments(s.over);
    assert.deepEqual([all[0], all.at(-1)], [0, s.over], `${name}: from its beginning to its end`);
    assert.ok(all.every((t, i) => !i || t > all[i - 1]) && all.length < 70, `${name}: ${all.length} moments`);
    for (let i = 1; i < all.length; i++) for (const u of [0.25, 0.5, 0.75]) {
      const [a, b] = [at(all[i - 1]), at(all[i])];
      at(all[i - 1] + (all[i] - all[i - 1]) * u).forEach((x, k) => near(a[k] + (b[k] - a[k]) * u, x, px, `${name}, on the straight way between two moments:`));
    }
  }
});

test('only what can be seen is drawn', () => {
  const room = roomFor(SCREENS.tall);
  assert.deepEqual([-4, -3, 0, 1, 1.2].map((d) => seen(room, d, 0)), [false, true, true, true, false]);
  assert.deepEqual([-2, -1, 0, 1, 1.2].map((d) => seen(room, d, 1)), [false, true, true, true, false], 'a page: itself, and those beside it lie ready');
  assert.deepEqual([-3, -2, -1].map((d) => seen(room, d, 0.95)), [false, false, true], 'the others come when there is something of them to be seen');
});
