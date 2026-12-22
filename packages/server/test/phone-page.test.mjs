// The phone page's own logic: the outbox that never lets an instruction happen twice, and the words on the screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Finished } from '../phone/finished.js';
import { Outbox } from '../phone/outbox.js';
import { direction, reach } from '../phone/swipe.js';
import { askOf, collect, headline, startNote } from '../phone/view.js';

function setup(answers, storage = new Map()) {
  const posts = [];
  const done = [];
  let n = 0;
  const clock = { t: 0 };
  const box = new Outbox({
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    post: async (path, body) => { posts.push(body.id); return answers.shift() ?? { status: 0, body: {} }; },
    newId: () => `id-${storage.size}-${++n}`,
    now: () => clock.t,
    onDone: (e) => done.push(e.id),
  });
  return { box, posts, done, clock, storage };
}
const turn = () => new Promise((r) => setImmediate(r));
const SEND = { kind: 'send', path: '/p/work/a/send', body: { text: 'x' }, about: 'a' };

test('without an answer the same id is sent again until one comes', async () => {
  const w = setup([{ status: 0 }, { status: 0 }, { status: 200, body: {} }]);
  const e = w.box.add(SEND);
  for (let i = 0; i < 4; i++) { await turn(); w.box.pump(); }
  await turn();
  assert.deepEqual(w.posts, [e.id, e.id, e.id]);
  assert.deepEqual(w.done, [e.id]);
  assert.equal(w.box.entries.length, 0);
});

test('an instruction survives the app being closed, with its id; an answer (it may be a secret) is not kept', async () => {
  const w = setup([]);
  const e = w.box.add(SEND);
  w.box.add({ kind: 'answer', path: '/p/items/i/answer', body: { answer: 'secret' }, about: 'i' });
  await turn();
  assert.ok(!w.storage.get('orreryOutbox').includes('secret'));
  const next = setup([{ status: 200, body: {} }], w.storage);
  next.box.pump();
  await turn();
  assert.deepEqual(next.posts, [e.id]);
});

test('after a long silence it waits for the human instead of going by itself, and keeps its id', async () => {
  const w = setup([]);
  const e = w.box.add(SEND);
  await turn();
  w.clock.t = 11 * 60_000;
  w.box.pump();
  await turn();
  assert.equal(e.state, 'unsent');
  assert.equal(w.posts.length, 1);
  w.box.again(e.id);
  await turn();
  assert.deepEqual(w.posts, [e.id, e.id]);
});

test('trying again is a new request after a refusal on record, the same one after being turned away at the door', async () => {
  for (const [answer, state, same] of [
    [{ status: 409, body: { error: 'no' } }, 'refused', false],
    [{ status: 403, body: { error: 'off' } }, 'refused', true],
    [{ status: 401, body: {} }, 'refused', true],
    [{ status: 409, body: { code: 'unknown', error: '?' } }, 'unknown', false],
  ]) {
    const w = setup([answer]);
    const e = w.box.add(SEND);
    const id = e.id;
    await turn();
    assert.equal(e.state, state);
    w.box.pump();
    await turn();
    assert.equal(w.posts.length, 1, 'never again by itself');
    w.box.again(id);
    assert.equal(e.id === id, same, JSON.stringify(answer));
  }
});

test('the situation in one line, and what a request asks', () => {
  assert.deepEqual(headline({ items: [1, 2], running: [1], done: [{ unread: true }, { unread: false }] }), ['判断待ち 2件', '実行中 1件', '新しい結果 1件']);
  assert.deepEqual(headline({ items: [], running: [], done: [] }), ['動いている作業はありません']);
  const a = (approval) => askOf({ approval: { risks: [], ...approval } });
  assert.equal(a({ tool: 'Bash', risks: ['delete', 'push'] }), '削除・pushを含む操作');
  assert.equal(a({ tool: 'Edit', changes: [{ path: 'C:\\a\\b.ts', kind: 'update' }] }), 'b.ts を書き換える');
});

test('before starting it says how much will be asked', () => {
  const home = { strict: false, projects: [{ id: 'a', approval: 'auto' }, { id: 'b', approval: 'ask' }] };
  assert.match(startNote(home, 'a'), /審査に任せ.*削除・push・デプロイ・送信だけは/);
  assert.match(startNote(home, 'b'), /毎回あなたに/);
  assert.match(startNote({ ...home, strict: true }, 'a'), /厳格モード/);
});

test('a form is sent only when every question that needs an answer has one', () => {
  const q = { id: 'q', text: 'どちら', multiSelect: false, options: [] };
  assert.deepEqual(collect([q], {}), { missing: 'どちら' });
  assert.deepEqual(collect([{ ...q, optional: true }], {}), { answers: {} });
  assert.deepEqual(collect([q], { q: { picked: new Set(['A']), free: ' B ' } }), { answers: { q: ['B'] } });
  assert.deepEqual(collect([{ ...q, multiSelect: true }], { q: { picked: new Set(['A']), free: 'B' } }), { answers: { q: ['A', 'B'] } });
});

/** A page with two finished works and one running, and the outbox between it and the PC. */
function finishing(answers) {
  const w = setup(answers);
  const f = new Finished({ outbox: w.box, now: () => w.clock.t });
  w.box.onDone = (e) => f.accepted(e);
  const [a, b] = [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }];
  const all = { items: [], running: [{ id: 'r' }], done: [a, b] };
  const without = { ...all, done: [b] };
  return { ...w, f, a, all, without, shown: (home) => f.over(home).done.map((s) => s.id).join() };
}
const OKAY = { status: 200, body: {} };

test('work called done leaves the list at once, and comes back at once', async () => {
  const w = finishing([OKAY, OKAY]);
  w.f.finish(w.a);
  assert.equal(w.shown(w.all), 'b', 'before the PC has answered');
  assert.equal(w.f.told.s.title, 'A');
  await turn();
  w.f.pushed(w.all);
  assert.equal(w.shown(w.all), 'b', 'a state that was on its way does not bring it back');
  w.f.pushed(w.without);
  w.f.reopen(w.f.told.s);
  assert.equal(w.shown(w.without), 'a,b');
  assert.equal(w.f.told, null);
  await turn();
  w.f.pushed(w.all);
  assert.equal(w.shown(w.all), 'a,b');
  assert.equal(w.f.marks.size, 0);
  assert.equal(w.posts.length, 2);
});

test('taken back before the PC answered: the two go one after the other', async () => {
  const w = finishing([OKAY, OKAY]);
  w.f.finish(w.a);
  w.f.reopen(w.a);
  assert.equal(w.shown(w.all), 'a,b');
  assert.equal(w.box.entries.length, 1, 'the second waits for the first');
  await turn();
  await turn();
  assert.equal(w.posts.length, 2);
  assert.equal(w.box.entries.length, 0);
});

test('refused, or no answer: the row is back and the reason is told', async () => {
  const w = finishing([{ status: 409, body: { error: '実行中です' } }]);
  w.f.finish(w.a);
  await turn();
  w.f.check();
  assert.equal(w.shown(w.all), 'a,b');
  assert.match(w.f.told.error, /完了にできませんでした：実行中です/);
  assert.equal(w.box.entries.length, 0);
});

test('work reopened at the PC later is shown', async () => {
  const w = finishing([OKAY]);
  w.f.finish(w.a);
  await turn();
  w.clock.t = 5000;
  w.f.pushed(w.all);
  assert.equal(w.shown(w.all), 'a,b');
});

test('a swipe is told from scrolling, and needs a clear distance', () => {
  assert.equal(direction(5, 2), null);
  assert.equal(direction(20, 4), 'swipe');
  assert.equal(direction(12, 14), 'other');
  assert.equal(direction(-30, 0), 'other');
  assert.equal(reach(343), 343 / 3);
  assert.equal(reach(200), 80);
});
