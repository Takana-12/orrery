// The phone page's own logic: the outbox that never lets an instruction happen twice, which pages there are, and the words on
// the screen. How the pages move is phone-motion.test.mjs, how they look phone-look.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { Finished } from '../phone/finished.js';
import { Outbox } from '../phone/outbox.js';
import { OLD_MS, dueOf, firstTab, inOrder, kindOf, pagesOf, rowsOf, steady } from '../phone/pages.js';
import { taken } from '../phone/stage.js';
import { PIECE, Uploads } from '../phone/uploads.js';
import { askOf, asksNote, calls, clock, collect, joined, lampOf, placesFor, preceded, scenes } from '../phone/view.js';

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

test('a message whose file cannot go is written down for the human, and never goes without it', async () => {
  const w = setup([]);
  const e = w.box.add({ ...SEND, lost: '図面.pdf：受け取れない形式です' });
  w.box.pump();
  await turn();
  assert.deepEqual([e.state, e.error, w.posts.length], ['refused', '図面.pdf：受け取れない形式です', 0]);
  const next = setup([], w.storage);
  next.box.pump();
  await turn();
  assert.deepEqual([next.box.entries.map((x) => [x.state, x.lost]), next.posts], [[['refused', true]], []], 'nor after the app was closed');
});

test('what a request asks, and one shape per state', () => {
  const a = (approval) => askOf({ approval: { risks: [], ...approval } });
  assert.equal(a({ tool: 'Bash', risks: ['delete', 'push'] }), '削除・pushを含む操作');
  assert.equal(a({ tool: 'Edit', changes: [{ path: 'C:\\a\\b.ts', kind: 'update' }] }), 'b.ts を書き換える');
  const icons = ['waiting_for_user', 'running', 'queued', 'stopped', 'done'].map((state) => lampOf({ state }).icon);
  assert.equal(new Set([...icons, lampOf({ state: 'done', steps: 1 }).icon]).size, 6);
});

test('beside where new work goes: the likeliest first, and only an unusual amount of asking is said', () => {
  const projects = ['a', 'b', 'c', 'd'].map((id) => ({ id, approval: id === 'b' ? 'ask' : 'auto' }));
  assert.deepEqual(placesFor(projects, 'c', ['d', 'c']).map((p) => p.id), ['c', 'd', 'a', 'b']);
  assert.equal(asksNote({ strict: false, projects }, 'a'), '');
  assert.equal(asksNote({ strict: false, projects }, 'b'), '毎回確認');
  assert.equal(asksNote({ strict: true, projects }, 'a'), '厳格モード');
});

test('every piece of work is a page exactly once; only what was looked at and is quiet for a day is put aside', () => {
  const now = 10 * OLD_MS;
  const s = (id, x = {}) => ({ id, state: 'done', unread: false, steps: 0, since: 0, ...x });
  const home = {
    items: [{ id: 'q1', sessionId: 'ask', title: 'A', at: 1 }, { id: 'q2', sessionId: 'ask', title: 'A', at: 2 }],
    running: [s('run', { state: 'running' })],
    done: [s('new', { unread: true }), s('mine', { steps: 2 }), s('fresh', { since: now - 1000 }), s('halted', { state: 'stopped' }), s('old')],
  };
  const p = pagesOf(home, now);
  assert.equal(p.asks[0].items.length, 2);
  assert.deepEqual(p.old.map((x) => x.id), ['old']);
  assert.deepEqual(p.stopped.map((x) => x.id), ['halted']);
  const rows = rowsOf(home, now);
  assert.deepEqual(inOrder(rows).map((x) => x.id), ['halted', 'old', 'mine', 'fresh', 'new', 'run', 'ask'], 'what matters most is at the right of its kind, in front');
  assert.deepEqual(rows.done.map((x) => !!x.old), [true, false, false, false]);
  assert.deepEqual([kindOf(rows, 'halted'), kindOf(rows, 'ask'), kindOf(rows, 'gone')], ['halt', 'run', null]);
});

test('a result that has been read goes back to where it was taken from', () => {
  const now = 10 * OLD_MS;
  const s = (id, since, x = {}) => ({ id, state: 'done', unread: false, steps: 0, since, ...x });
  // As the PC sends it: what is not read first, then what changed last (to be read is a change, too).
  const read = [s('c', 30, { unread: true }), s('a', 10, { unread: true }), s('b', 20), s('z', now - 5)];
  const done = (fresh) => rowsOf({ items: [], running: [], done: read }, now, { fresh }).done.map((x) => `${x.id}${x.old ? '-' : ''}`);
  assert.deepEqual(done(new Set(['a', 'b', 'c'])), ['z', 'a', 'b', 'c'], 'between the same two, and not put aside at once');
  assert.deepEqual(done(new Set()), ['b-', 'z', 'a', 'c'], 'laid anew, it lies behind what is new');
});

test('the row of what goes on: by when it was begun, with what was just sent and what was not received', () => {
  const s = (id, since, x = {}) => ({ id, title: id, state: 'running', unread: false, steps: 0, since, ...x });
  const home = { items: [{ id: 'q', sessionId: 'ask', title: 'A', at: 5 }], running: [s('b', 20), s('a', 10), s('c', 30)], done: [s('d', 1, { state: 'done' })] };
  const run = (more) => rowsOf(home, 100, more).run.map((x) => x.id);
  assert.deepEqual(run(), ['a', 'b', 'c', 'ask'], 'whatever they do, they do not change place');
  assert.deepEqual(run({ stuck: ['d', 'b'] }), ['a', 'c', 'd', 'b', 'ask'], 'an instruction that did not arrive waits for the human, too');
  assert.deepEqual(rowsOf(home, 100, { stuck: ['d'] }).done, [], 'and lies in one row only');
  const gone = rowsOf(home, 100, { stuck: ['x', 'x', 'y'], known: (id) => (id === 'x' ? { id, title: '前の作業', state: 'stopped' } : null) }).run.filter((s) => ['x', 'y'].includes(s.id));
  assert.deepEqual(gone, [{ id: 'y', state: 'done', held: true }, { id: 'x', state: 'stopped', title: '前の作業', held: true }], 'also when that work has been put away: told once, with what is known of it');
  const sent = (title, state, since = 9_000) => [{ id: 'new-1', title, state, since }];
  assert.deepEqual(run({ sent: sent('new', 'sending') }), ['a', 'b', 'c', 'new-1', 'ask'], 'in front of what goes on, at once');
  home.running.push(s('fresh', 9_100, { title: 'カートの合計を直して' }));
  assert.deepEqual(run({ sent: sent('カートの合計を直して', 'sending') }), ['a', 'b', 'c', 'new-1', 'ask'], 'the PC lists it before it has answered: one page, not two');
  assert.deepEqual(run({ sent: sent('カートの合計を直して', 'sending', 90_000) }), ['a', 'b', 'c', 'fresh', 'new-1', 'ask'], 'the same words said earlier are other work');
  assert.deepEqual(run({ sent: [{ id: 'fresh', title: 'x', state: 'queued', since: 0 }] }), ['a', 'b', 'c', 'fresh', 'ask'], 'listed: what the PC says counts');
});

test('a dot says where something waits, and never that of the page that is looked at', () => {
  const s = (id, x = {}) => ({ id, title: id, state: 'done', unread: false, steps: 0, since: 0, ...x });
  const home = { items: [{ id: 'q', sessionId: 'ask', title: 'A', at: 5 }], running: [], done: [s('d', { unread: true }), s('h', { state: 'stopped', unread: true }), s('read')] };
  const due = (more, but, of = home) => Object.values(dueOf(rowsOf(of, 100, more), but)).filter(Boolean);
  assert.deepEqual(due(), ['acc', 'red', 'green'], 'the most urgent first');
  assert.deepEqual(due({}, 'ask'), ['red', 'green']);
  const quiet = { ...home, items: [], done: [s('read')] };
  assert.deepEqual(due({}, null, quiet), []);
  assert.deepEqual(due({ stuck: ['read'] }, null, quiet), ['acc'], 'an instruction that did not arrive');
  assert.deepEqual(due({ sent: [{ id: 'new-1', title: 'x', state: 'unsent', since: 5 }] }, null, quiet), ['acc'], 'or work that did not begin');
});

test('the overview opens where something is to be done', () => {
  const s = (id, x = {}) => ({ id, state: 'done', unread: false, ...x });
  const at = (home) => firstTab({ items: [], running: [], done: [], ...home });
  assert.equal(at({ items: [{}], done: [s('a', { unread: true })] }), 'run');
  assert.equal(at({ done: [s('a', { unread: true }), s('b', { unread: true, state: 'stopped' })] }), 'halt');
  assert.equal(at({ done: [s('a', { unread: true }), s('b', { state: 'stopped' })] }), 'done');
  assert.equal(at({ running: [s('r')], done: [s('a')] }), 'run');
  assert.equal(at({}), 'done');
});

test('turning pages: a page keeps its place while others change', () => {
  const order = steady(['a', 'b', 'c'], ['c', 'new', 'a']);
  assert.deepEqual(order, ['a', 'c', 'new']);
});

function sending(answer, storage = new Map()) {
  const got = [];
  let n = 0;
  const up = new Uploads({
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    post: async (path, blob) => { const q = new URL(path, 'http://x'); const at = Number(q.searchParams.get('at')); got.push(at); await turn(); return answer(at, blob.size, Number(q.searchParams.get('total'))); },
    newId: () => `file-${++n}`,
    wait: async () => {},
  });
  return { up, got, storage };
}
const settled = async (up, box) => { for (let i = 0; i < 200 && up.going(box); i++) await turn(); };
const fileOf = (size, name = 'a.pdf') => Object.assign(new Blob([new Uint8Array(size)]), { name });

test('a file goes in pieces, goes on where it was after a lost answer, and starts over when the PC forgot it', async () => {
  let calls = 0;
  const w = sending((at, size, total) => {
    calls++;
    if (calls === 2) return { status: 0, body: {} };
    if (calls === 4) return { status: 200, body: { at: 0, file: null } };
    return { status: 200, body: { at: at + size, file: at + size === total ? 'stored' : null } };
  });
  const e = w.up.add('new', fileOf(PIECE * 2 + 10));
  await settled(w.up, 'new');
  assert.deepEqual(w.got, [0, PIECE, PIECE, PIECE * 2, 0, PIECE, PIECE * 2]);
  assert.equal(e.state, 'ready');
  const later = sending(() => assert.fail('nothing is sent again'), w.storage);
  assert.deepEqual(later.up.of('new').map((x) => [x.name, x.state]), [['a.pdf', 'ready']]);
  assert.deepEqual(later.up.take('new'), ['stored']);
  assert.deepEqual([later.up.of('new'), w.storage.get('orreryFiles')], [[], '{}']);
});

test('a file the PC refuses says why; one taken away while it goes stops going', async () => {
  const w = sending(() => ({ status: 413, body: { error: '大きすぎます' } }));
  const e = w.up.add('a', fileOf(5));
  await settled(w.up, 'a');
  assert.deepEqual([e.state, e.error, w.up.take('a')], ['failed', '大きすぎます', []]);
  const gone = sending((at, size) => ({ status: 200, body: { at: at + size, file: null } }));
  const g = gone.up.add('a', fileOf(PIECE * 5));
  await turn();
  gone.up.drop('a', g.id);
  const n = gone.got.length;
  for (let i = 0; i < 20; i++) await turn();
  assert.ok(gone.got.length <= n + 1);
});

test('too many files are said so at once, and the files of a refused message come back', async () => {
  const w = sending((at, size) => ({ status: 200, body: { at: at + size, file: 'f' } }));
  for (let i = 0; i < 21; i++) w.up.add('a', fileOf(5));
  await settled(w.up, 'a');
  assert.deepEqual(w.up.of('a').map((e) => e.state).filter((s) => s === 'failed').length, 1);
  assert.match(w.up.of('a').at(-1).error, /20件まで/);
  w.up.restore('b', [{ id: 'x', name: '資料.pdf', file: 'f1' }]);
  w.up.restore('b', [{ id: 'x', name: '資料.pdf', file: 'f1' }]);
  assert.deepEqual(w.up.take('b'), ['f1']);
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
  assert.equal(w.f.told.all[0].title, 'A');
  await turn();
  w.f.pushed(w.all);
  assert.equal(w.shown(w.all), 'b', 'a state that was on its way does not bring it back');
  w.f.pushed(w.without);
  w.f.reopen(...w.f.told.all);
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
  assert.match(w.f.told.error, /アーカイブできませんでした：実行中です/);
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

test('several called done at once are one notice, and come back together', async () => {
  const w = finishing([OKAY, OKAY, OKAY, OKAY]);
  w.f.finish(...w.all.done);
  assert.equal(w.shown(w.all), '');
  assert.equal(w.f.told.all.length, 2);
  await turn();
  w.f.reopen(...w.f.told.all);
  assert.equal(w.shown({ ...w.all, done: [] }), 'a,b');
  assert.equal(w.f.told, null);
});

test('new work: what the words find, where it may go, and the AI it begins with', async () => {
  registerHooks({ resolve: (name, at, next) => next(name.startsWith('/shared/') ? new URL(`../public/js/logic/${name.slice(8)}`, import.meta.url).href : name, at) });
  const { aiFor, offered, validAi, worksLike } = await import('../phone/new-work.js');
  const work = (id, title, more = {}) => ({ id, title, project: '店', state: 'done', since: 0, ...more });
  const home = { items: [{ sessionId: 'q', title: 'カートの確認', project: '店', at: 1 }, { sessionId: 'q', title: 'カートの確認', project: '店', at: 2 }], running: [work('r', '在庫', { snippet: null })], done: [work('d', 'README', { snippet: 'カートも直しました' })], ai: { model: 'claude-opus-4-8', effort: 'high' }, projects: [{ id: 'a', ai: { model: 'haiku', effort: 'high' } }, { id: 'b', ai: null }] };
  const ids = (t) => worksLike(home, t).map((s) => s.id);
  assert.deepEqual(ids('カート'), ['q', 'd'], 'once each, names first');
  assert.deepEqual(ids('ｒｅａｄｍｅ 店'), ['d']);
  assert.deepEqual([ids(' '), ids('カートの合計を直して')], [[], []]);

  const projects = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  assert.deepEqual(offered(projects, ['d', 'gone', 'b']), ['d', 'b', 'a']);
  assert.deepEqual(offered(projects, ['d'], Infinity), ['d', 'a', 'b', 'c']);

  const models = [{ id: 'opus', efforts: ['low', 'medium', 'high'] }, { id: 'haiku', efforts: [] }];
  assert.deepEqual(aiFor(home, 'b', models), { model: 'opus', effort: 'high' }, 'an older version becomes the newest of its family');
  assert.deepEqual(aiFor(home, 'b', null), { model: 'opus', effort: 'high' }, 'also before the list is known');
  assert.deepEqual(aiFor(home, 'a', models), { model: 'haiku', effort: '' }, 'no effort where there is none to choose');
  assert.deepEqual(validAi({ model: 'gone', effort: 'high' }, models), { model: '', effort: '' });
  assert.deepEqual(aiFor(null, null, models), { model: '', effort: '' });
});

test('the story grows by what is new, begins anew with another request, and reads as said and done in turn', () => {
  const say = (seq) => ({ seq, said: `s${seq}` });
  const did = (seq, kind = 'call') => ({ seq, kind, line: `d${seq}` });
  const had = { turn: 1, entries: [say(2), did(3)], earlier: true, reply: null };
  const more = joined(had, { turn: 1, fresh: false, earlier: false, entries: [did(3), did(4, 'ok'), say(6)], reply: 6 });
  assert.deepEqual(more.entries.map((e) => e.seq), [2, 3, 4, 6], 'nothing twice');
  assert.equal(more.earlier, true);
  assert.deepEqual(scenes(more.entries).map((x) => x.said ?? x.did.map((e) => e.seq)), ['s2', [3, 4], 's6']);
  assert.deepEqual(scenes(more.entries, more.reply).map((x) => x.seq), [2, 3], 'the reply stands elsewhere');
  assert.equal(calls(more.entries), 1, 'what came of it is not another thing done');
  assert.deepEqual(joined(more, { turn: 9, fresh: true, entries: [], earlier: false }).entries, []);
  const all = preceded(more, { turn: 1, entries: [say(1.5), say(2)], earlier: false });
  assert.deepEqual(all.entries.map((e) => e.seq), [1.5, 2, 3, 4, 6]);
  assert.equal(all.earlier, false);
  assert.equal(preceded(more, { turn: 9, entries: [say(1)], earlier: false }), more, 'of another request: left out');
});

test('what the keyboard leaves of the screen, also with the numbers iOS gives while it moves', () => {
  const full = 844;
  assert.deepEqual(taken({ full, height: 844, offset: 0 }), { top: 0, kb: 0 });
  assert.deepEqual(taken({ full, height: 508, offset: 0 }), { top: 0, kb: 336 }, 'covered below');
  assert.deepEqual(taken({ full, height: 508, offset: 336 }), { top: 336, kb: 0 }, 'pushed up all the way: nothing is covered');
  assert.deepEqual(taken({ full, height: 844, offset: 200 }), { top: 200, kb: 0 }, 'pushed up, and the height not said yet: never below the screen');
  assert.deepEqual(taken({ full, height: 508, offset: -12 }), { top: 0, kb: 336 }, 'pulled past its edge');
  assert.deepEqual(taken({ full, height: 422, offset: 100, scale: 2 }), { top: 0, kb: 0 }, 'made larger with two fingers: nothing is covered');
  assert.deepEqual(taken({ full, height: 254, offset: 100, scale: 2 }), { top: 0, kb: 336 }, 'both');
});

test('when something was written: the time, with its day when that was not today', () => {
  const now = new Date(2026, 0, 2, 0, 5).getTime();
  assert.equal(clock(new Date(2026, 0, 2, 0, 1).getTime(), now), '0:01');
  assert.equal(clock(new Date(2026, 0, 1, 23, 59).getTime(), now), '昨日 23:59', 'by the calendar, not by hours');
  assert.equal(clock(new Date(2025, 11, 30, 9, 7).getTime(), now), '2025/12/30 9:07');
  assert.equal(clock(new Date(2026, 0, 3, 9, 7).getTime(), new Date(2026, 5, 1).getTime()), '1/3 9:07');
});

test('the grid lists the newest models from the strongest down, the one set now even when it is older, and every effort once', async () => {
  const { effortColumns, offeredModels } = await import('../public/js/logic/ai-choice.js');
  const models = [{ id: 'haiku', efforts: [] }, { id: 'opus', efforts: ['low', 'high'] }, { id: 'claude-opus-4-8', newer: 'opus', efforts: ['low'] }, { id: 'fable', efforts: ['low', 'medium', 'odd'] }, { id: 'new-kind' }];
  const ids = (current) => offeredModels(models, current).map((m) => m.id);
  assert.deepEqual(ids(), ['new-kind', 'fable', 'opus', 'haiku']);
  assert.deepEqual(ids('claude-opus-4-8'), ['new-kind', 'fable', 'opus', 'claude-opus-4-8', 'haiku']);
  assert.deepEqual(effortColumns(models), ['low', 'medium', 'high', 'odd']);
});
