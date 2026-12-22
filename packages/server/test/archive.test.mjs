// The UI's side of put-away work: asked for when a screen wants it, kept beside the work at hand, asked again on news.
import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.document ??= { hidden: false, addEventListener() {} };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.sessionStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.location ??= { hash: '' };
const { store } = await import('../public/js/logic/store.js');
const { isRow, wantArchive, wantSession } = await import('../public/js/logic/archive.js');

const live = { id: 'live', archived: false, approvalMode: 'ask', updatedAt: 1 };
const away = { id: 'away', archived: true, approvalMode: 'ask', updatedAt: 1, taskTitle: '片付けた作業' };
const row = { id: 'away', archived: true, updatedAt: 1, taskTitle: '片付けた作業' };
const calls = [];
globalThis.fetch = async (path) => {
  calls.push(path);
  const body = path === '/api/archive' ? { rev: store.server.archiveRev, sessions: [row] } : path === '/api/sessions/away' ? away : { error: 'ありません' };
  return { status: body.error ? 404 : 200, json: async () => body };
};
const settle = () => new Promise((r) => setTimeout(r, 5));
const push = (archiveRev) => { store.server = store.withArchived({ sessions: [live], items: [], counts: {}, archiveRev }); store.state = store.server; store.changed = () => { store.state = store.server; }; };

test('one put-away piece of work: reading, then here; one that is gone: missing, and not asked for again', async () => {
  push('1');
  assert.equal(wantSession('live'), 'here');
  assert.equal(calls.length, 0, 'work at hand is never asked for');
  assert.equal(wantSession('away'), 'reading');
  assert.equal(wantSession('away'), 'reading');
  await settle();
  assert.deepEqual(calls, ['/api/sessions/away'], 'asked once');
  assert.equal(wantSession('away'), 'here');
  assert.equal(wantSession('none'), 'reading');
  await settle();
  assert.equal(wantSession('none'), 'missing');
  assert.equal(calls.length, 2);
});

test('the list: read once per revision, keeping the fuller form of what is already here; pushes keep it', async () => {
  calls.length = 0;
  await Promise.all([wantArchive(), wantArchive()]);
  await wantArchive();
  assert.deepEqual(calls, ['/api/archive']);
  assert.equal(isRow(store.server.sessions.find((s) => s.id === 'away')), false);
  push('1');
  assert.ok(store.state.sessions.some((s) => s.id === 'away'), 'the next push does not lose it');
  push('2');
  await wantArchive();
  assert.equal(calls.length, 2, 'something was put away: read again');
});
