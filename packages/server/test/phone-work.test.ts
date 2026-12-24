// What a phone that was let in can do: each instruction once, under the rules chosen at the PC, and only the few things meant for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snippetOf } from '../src/application/phone.ts';
import { readSelf, readServed } from '../src/infrastructure/tailscale.ts';
import { phoneWorld } from './phone-world.ts';
import { Uploads } from '../src/application/uploads.ts';
import type { PhoneWorld } from './phone-world.ts';

const settle = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), 'did not happen in time');
};
async function world(run: (w: PhoneWorld, post: (path: string, body: object) => ReturnType<PhoneWorld['call']>, project: string) => Promise<void>) {
  const w = await phoneWorld();
  try {
    await w.app.remote.setOn(true);
    const cookie = await w.pair();
    const project = w.app.addProject(w.home, 'x');
    await run(w, (path, body) => w.call('POST', path, body, { cookie }), project);
  } finally {
    await w.end();
  }
}
const uuid = () => crypto.randomUUID();
/** Work begun at the PC, its first reply finished. */
function finished(w: PhoneWorld, project: string, provider: 'claude' | 'codex' = 'claude') {
  const s = w.app.core.createSession({ projectId: project, provider, title: 'PCで始めた作業', approvalMode: 'auto' });
  w.live.add(s.id);
  w.app.core.sessionUpdate(s.id, { lifecycle: 'running', process: 'alive', providerSessionId: 'c1' });
  w.app.core.sessionUpdate(s.id, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed', lastText: 'できました' });
  return s.id;
}

test('the same instruction arriving again, together or later, is done once and answered the same', () => world(async (w, post, project) => {
  const body = { id: uuid(), projectId: project, text: 'テストを直して' };
  const [a, b] = await Promise.all([post('/p/start', body), post('/p/start', body)]);
  const c = await post('/p/start', body);
  assert.equal(a.status, 200);
  assert.deepEqual([b.body, c.body], [a.body, a.body]);
  await settle(() => w.started.length > 0);
  assert.equal(w.started.length, 1);
  assert.equal(w.app.core.state.sessions.size, 1);
  assert.equal((await post('/p/start', { ...body, text: '別のこと' })).status, 409, 'an id stands for one instruction');
  assert.equal((await post('/p/start', { projectId: project, text: 'x' })).status, 400, 'no id');
}));

test('an instruction that was begun when Orrery died is reported as unknown, not done again', () => world(async (w, post, project) => {
  const id = finished(w, project);
  const deviceId = w.app.remote.view().devices[0]!.id;
  const request = { id: uuid(), text: '続けて' };
  // As left behind by a process that ended between writing it down and finishing it.
  const { createHash } = await import('node:crypto');
  w.app.store.beginRequest({ id: request.id, deviceId, kind: 'send', about: null, fingerprint: createHash('sha256').update(JSON.stringify([deviceId, 'send', { sessionId: id, text: request.text }])).digest('hex') });
  const r = await post(`/p/work/${id}/send`, request);
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'unknown');
  assert.equal(w.sent.length, 0);
}));

test('work started from the phone runs under the agent\'s review like any other, and nothing else in the request counts', () => world(async (w, post, project) => {
  w.app.setProjectOptions(project, { approvalMode: 'auto' });
  const r = await post('/p/start', { id: uuid(), projectId: project, text: 'x', guarded: false, approvalMode: 'auto', provider: 'codex', claude: { hooks: {} } });
  await settle(() => w.started.length === 1);
  assert.equal(w.started[0]!.guarded!(), null, 'pushing, deleting and sending are left to the review, too');
  assert.equal(w.started[0]!.approvalMode, 'auto');
  assert.equal((w.started[0] as { claude?: unknown }).claude, undefined, 'nothing else in the request is passed on');
  assert.equal(w.app.core.state.sessions.get(r.body.sessionId)!.provider, 'claude');
}));

test('in 厳格モード work begun at the PC becomes guarded with the first instruction from the phone, also one that has to wait', () => world(async (w, post, project) => {
  const id = finished(w, project);
  const guarded = () => w.app.snapshot().sessions.find((s) => s.id === id)!.guarded;
  await post(`/p/work/${id}/send`, { id: uuid(), text: 'まずこれ' });
  assert.equal(guarded(), null, 'usually an instruction changes nothing about it');
  w.app.remote.setStrict(true);
  w.app.core.sessionUpdate(id, { lifecycle: 'running' });
  const r = await post(`/p/work/${id}/send`, { id: uuid(), text: 'あとでこれも' });
  assert.equal(r.body.deferred, true);
  assert.equal(guarded(), 'strict');
  w.app.endGuard(id);
  assert.equal(guarded(), null, 'the human at the PC can end it');
}));

test('厳格モード is chosen at the PC, holds for what comes after, and is never lowered by the phone', () => world(async (w, post, project) => {
  const levelOf = (id: string) => w.app.snapshot().sessions.find((s) => s.id === id)!.guarded;
  const start = async () => (await post('/p/start', { id: uuid(), projectId: project, text: 'x', strict: false })).body.sessionId as string;
  const usual = await start();
  w.app.remote.setStrict(true);
  assert.equal(w.app.phone.home().strict, true);
  const strict = await start();
  assert.deepEqual([levelOf(usual), levelOf(strict)], [null, 'strict']);
  await post(`/p/work/${usual}/send`, { id: uuid(), text: 'y' });
  assert.equal(levelOf(usual), 'strict');
  w.app.remote.setStrict(false);
  await post(`/p/work/${strict}/send`, { id: uuid(), text: 'y' });
  assert.equal(levelOf(strict), 'strict', 'work that is strict stays so until the human at the PC ends it');
  assert.ok([403, 404].includes((await post('/p/remote/strict', { on: false })).status));
}));

for (const [what, sql, kept] of [
  ['from the first version: what it had stays 厳格モード', 'DROP TABLE guarded_sessions; CREATE TABLE guarded_sessions (session_id TEXT PRIMARY KEY)', 'strict'],
  ['with the lighter level of v0.17: such work follows its own setting now', "DROP TABLE guarded_sessions; CREATE TABLE guarded_sessions (session_id TEXT PRIMARY KEY, level TEXT NOT NULL DEFAULT 'risky')", null],
] as const) test(`a database ${what}`, async () => {
  const first = await phoneWorld();
  const id = finished(first, first.app.addProject(first.home, 'x'));
  await first.end(true);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(first.home, 'db.sqlite'));
  db.exec(sql);
  db.prepare('INSERT INTO guarded_sessions (session_id) VALUES (?)').run(id);
  db.close();
  const second = await phoneWorld({ home: first.home });
  try {
    assert.equal(second.app.snapshot().sessions.find((s) => s.id === id)!.guarded, kept);
  } finally {
    await second.end();
  }
});

test('done over in another workspace, work that is in 厳格モード stays guarded from its first call', () => world(async (w, post, project) => {
  const dir = mkdtempSync(join(tmpdir(), 'orrery-phone-b-'));
  try {
    const other = w.app.addProject(dir, 'y');
    const id = await w.app.startSession({ projectId: project, provider: 'claude', prompt: '見出しを直して', approvalMode: 'full', placed: { by: 'named', named: project } } as never);
    await settle(() => w.started.length === 1);
    const plain = await w.app.moveSession(id, other);
    await settle(() => w.started.length === 2);
    assert.equal(w.started[1]!.guarded!(), null, 'never touched from the phone: its usual setting');
    w.app.remote.setStrict(true);
    await post(`/p/work/${plain.sessionId}/send`, { id: uuid(), text: '続けて' });
    assert.equal(w.started[1]!.guarded!(), 'strict');
    const r = await w.app.moveSession(plain.sessionId, project);
    await settle(() => w.started.length === 3);
    assert.equal(w.started[2]!.sessionId, r.sessionId);
    assert.equal(w.started[2]!.guarded!(), 'strict');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}));

test('Codex is looked at, answered and stopped from the phone, never instructed', () => world(async (w, post, project) => {
  const id = finished(w, project, 'codex');
  assert.equal((await post(`/p/work/${id}/send`, { id: uuid(), text: 'x' })).status, 409);
  assert.equal(w.sent.length, 0);
  w.app.core.sessionUpdate(id, { lifecycle: 'running' });
  assert.equal((await post(`/p/work/${id}/stop`, { id: uuid() })).status, 200);
  assert.deepEqual(w.stopped, [id]);
  assert.equal((await post(`/p/work/${id}/stop`, { id: uuid() })).body.already, true, 'stopping what stands still is no error');
}));

test('finished work is called done from the phone and brought back; what is going on is not ended by it', () => world(async (w, post, project) => {
  const id = finished(w, project);
  const s = () => w.app.core.state.sessions.get(id)!;
  w.app.core.sessionUpdate(id, { lifecycle: 'running' });
  const busy = await post(`/p/work/${id}/accept`, { id: uuid() });
  assert.equal(busy.status, 409);
  assert.match(busy.body.error, /止めてから/);
  assert.deepEqual(w.stopped, []);
  w.app.core.sessionUpdate(id, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed' });
  const ask = uuid();
  for (let i = 0; i < 2; i++) assert.equal((await post(`/p/work/${id}/accept`, { id: ask })).status, 200);
  assert.equal(s().archived, true);
  assert.ok(w.app.core.state.tasks.get(s().taskId)!.acceptedAt);
  assert.deepEqual(w.app.phone.home().done, []);
  assert.equal(w.app.phone.work(id).archived, true);
  assert.equal((await post(`/p/work/${id}/reopen`, { id: uuid() })).status, 200);
  assert.equal(s().archived, false);
  assert.equal(w.app.core.state.tasks.get(s().taskId)!.acceptedAt, null);
  assert.equal((await post(`/p/work/${id}/accept`, { id: ask })).status, 200);
  assert.equal(s().archived, false, 'the first request arriving late once more does nothing');
  assert.deepEqual(w.app.remote.recent().slice(0, 2).map((e) => e.kind), ['reopen', 'accept']);
}));

test('a request is allowed once or refused, never for good; the second answer changes nothing', () => world(async (w, post, project) => {
  const id = finished(w, project);
  w.app.core.sessionUpdate(id, { lifecycle: 'running' });
  const got: unknown[] = [];
  const open = (subject: string | null) => w.sink.attentionOpen({ sessionId: id, requestId: uuid(), type: 'permission_approval', summary: 'Bash', approval: { tool: 'Bash', subject, cwd: w.home, reason: null, decisions: ['accept', 'acceptForSession', 'decline'] }, reply: (a: unknown) => got.push(a) } as never) as unknown as string;
  const item = open('git push origin main');
  const shown = w.app.phone.home().items[0]!;
  assert.deepEqual(shown.approval!.risks, ['push']);
  assert.ok(!JSON.stringify(shown).includes('acceptForSession'));
  assert.equal((await post(`/p/items/${item}/answer`, { id: uuid(), answer: { kind: 'decision', decision: 'acceptForSession' } })).status, 400);
  assert.equal(got.length, 0);
  assert.equal((await post(`/p/items/${item}/answer`, { id: uuid(), answer: { kind: 'decision', decision: 'accept' } })).status, 200);
  assert.equal((await post(`/p/items/${item}/answer`, { id: uuid(), answer: { kind: 'decision', decision: 'decline' } })).status, 409);
  assert.deepEqual(got, [{ kind: 'decision', decision: 'accept' }]);
  // What cannot be shown whole cannot be allowed unseen.
  for (const subject of ['x'.repeat(30_000), null]) {
    const big = open(subject);
    assert.equal((await post(`/p/items/${big}/answer`, { id: uuid(), answer: { kind: 'decision', decision: 'accept' } })).status, 409);
    assert.equal((await post(`/p/items/${big}/answer`, { id: uuid(), answer: { kind: 'decision', decision: 'decline', message: 'だめ' } })).status, 200);
  }
}));

test('an instruction still waiting when Orrery ends is reported as never sent, and not sent by itself', async () => {
  const first = await phoneWorld();
  const project = first.app.addProject(first.home, 'x');
  first.app.setEnv(project, 'API_KEY', 'super-secret-value');
  const id = finished(first, project);
  first.app.core.sessionUpdate(id, { lifecycle: 'running' });
  await first.app.sendMessage(id, 'あとでsuper-secret-valueを使って');
  assert.ok(!JSON.stringify(first.app.store.readHeld()).includes('super-secret-value'));
  await first.end(true);
  const second = await phoneWorld({ home: first.home });
  try {
    const log = second.app.store.readTranscript(id).filter((e) => e.role === 'system').map((e) => e.text).join('\n');
    assert.match(log, /届いていません[\s\S]*あとで/);
    assert.equal(second.started.length + second.sent.length, 0);
    assert.deepEqual(second.app.store.readHeld(), []);
  } finally {
    await second.end();
  }
});

test('on, the devices and 厳格モード survive a restart', async () => {
  const first = await phoneWorld();
  await first.app.remote.setOn(true);
  const cookie = await first.pair();
  const id = finished(first, first.app.addProject(first.home, 'x'));
  first.app.remote.setStrict(true);
  await first.call('POST', `/p/work/${id}/send`, { id: uuid(), text: 'x' }, { cookie });
  await first.end(true);
  const second = await phoneWorld({ home: first.home });
  try {
    await settle(() => second.app.remote.open);
    assert.equal((await second.call('GET', `/p/work/${id}`, undefined, { cookie })).body.guarded, 'strict');
    assert.equal(second.app.remote.view().strict, true);
  } finally {
    await second.end();
  }
});

test('what phones asked for is on record at the PC, without the words', () => world(async (w, post, project) => {
  await post('/p/start', { id: uuid(), projectId: project, text: 'ひみつの指示' });
  const log = w.app.remote.recent();
  assert.equal(log[0]!.kind, 'start');
  assert.equal(log[0]!.device, 'iPhone');
  assert.ok(!JSON.stringify(log).includes('ひみつ'));
}));

test('reading Tailscale: names, and Funnel wherever it is turned on', () => {
  const status = { BackendState: 'Running', Self: { DNSName: 'My-PC.tail1.ts.net.', UserID: 7 }, User: { 7: { LoginName: 'me@example.com' } } };
  assert.deepEqual(readSelf(status), { dnsName: 'my-pc.tail1.ts.net', login: 'me@example.com' });
  assert.throws(() => readSelf({ BackendState: 'Stopped' }), /つながっていません/);
  const web = (at: string, to: string) => ({ [at]: { Handlers: { '/': { Proxy: to } } } });
  assert.deepEqual(readServed({}, 4781), { url: null, funnel: false });
  assert.deepEqual(readServed({ Web: web('pc.ts.net:443', 'http://127.0.0.1:4781') }, 4781), { url: 'https://pc.ts.net', funnel: false });
  assert.deepEqual(readServed({ Web: web('pc.ts.net:8443', 'http://localhost:4781') }, 4781), { url: 'https://pc.ts.net:8443', funnel: false });
  assert.equal(readServed({ Web: web('pc.ts.net:443', 'http://127.0.0.1:4781'), AllowFunnel: { 'pc.ts.net:443': true } }, 4781).funnel, true);
  assert.equal(readServed({ Foreground: { x: { Web: web('pc.ts.net:443', 'http://127.0.0.1:4781'), AllowFunnel: { 'pc.ts.net:443': true } } } }, 4781).funnel, true);
  assert.equal(readServed({ Web: web('pc.ts.net:443', 'http://127.0.0.1:3000'), AllowFunnel: { 'pc.ts.net:443': true } }, 4781).funnel, false, 'something else of theirs');
});

test('files from the phone reach the agent as paths; the phone is told names and ids only', () => world(async (w, post, project) => {
  const cookie = await w.pair();
  const id = uuid();
  const piece = (at: number, data: string, total = 6, file = id) => w.call('POST', `/p/attachments/${file}?name=${encodeURIComponent('../見積 書.pdf')}&at=${at}&total=${total}`, data, { cookie, 'content-type': 'application/octet-stream' });
  assert.deepEqual((await piece(0, 'abc')).body, { at: 3, file: null });
  assert.deepEqual((await piece(0, 'abc')).body, { at: 3, file: null }, 'the same piece again changes nothing');
  assert.deepEqual((await piece(5, 'f')).body, { at: 3, file: null }, 'a gap is told, not filled');
  const { file } = (await piece(3, 'def')).body;
  assert.equal((await piece(3, 'def')).body.file, file, 'the last answer was lost: the same file, not a second one');
  const ask = { id: uuid(), projectId: project, text: '', files: [file, file] };
  const r = await w.call('POST', '/p/start', ask, { cookie });
  assert.equal(r.status, 200);
  await settle(() => w.started.length === 1);
  const paths = w.started[0]!.prompt.match(/^- (.*)$/gm)!.map((l) => l.slice(2));
  assert.equal(paths.length, 1);
  assert.equal(readFileSync(paths[0]!, 'utf8'), 'abcdef');
  assert.ok(paths[0]!.startsWith(join(w.home, 'attachments')));
  const work = w.app.phone.work(r.body.sessionId);
  assert.deepEqual([work.request, work.requestFiles], ['添付ファイルを確認してください。', ['見積 書.pdf']]);
  assert.ok(!JSON.stringify(work).includes('attachments'));
  // Only files that were sent can be named: a path or another id is refused, and nothing starts.
  for (const bad of ['..', '../db.sqlite', uuid()]) assert.equal((await w.call('POST', '/p/start', { ...ask, id: uuid(), files: [bad] }, { cookie })).status, 409, bad);
  assert.equal((await piece(0, 'x', 31 * 1024 * 1024, uuid())).status, 413);
  assert.equal(w.started.length, 1);
}));

test('a request that names its workspace is told where it goes; the beginning of a reply is plain words', () => world(async (w, post, project) => {
  mkdirSync(join(w.home, 'レポート'));
  const report = w.app.addProject(join(w.home, 'レポート'), 'レポート');
  assert.equal((await post('/p/route', { text: 'レポートで、表紙を直して' })).body.projectId, report);
  assert.equal((await post('/p/route', { text: '表紙を直して' })).body.projectId, null);
  assert.equal((await post('/p/route', { text: ' ' })).status, 200);
  assert.equal((await post('/p/route', { text: 'レポート' })).body.nameOnly, true, 'a name alone asks for nothing yet');
  const offered = (await post('/p/route/suggest', { text: '表紙を直して', shown: [report] })).body.candidates;
  assert.equal(offered[0], report, 'what is on the screen keeps its place');
  assert.deepEqual((await post('/p/route/suggest', { text: '', shown: [] })).body.candidates, []);
  assert.equal(snippetOf('## 結果\n- **直した** [x](http://a)\n| a | b |\n```\ncode\n```\n終わり'), '結果 直した x 終わり');
  assert.equal(snippetOf('```\nのみ\n```'), null);
  assert.ok(project);
}));

test('a folder the PC found becomes a workspace when work starts there; nothing else can be named from the phone', () => world(async (w, post) => {
  const disk = join(w.home, 'disk', 'diarybox');
  mkdirSync(join(disk, '.git'), { recursive: true });
  const answer = (await post('/p/route/folders', { text: 'diaryboxで、記録の画面を直して' })).body;
  const found = answer.folders;
  assert.equal(answer.sure, true);
  assert.deepEqual(found.map((f: { name: string }) => f.name), ['diarybox']);
  assert.deepEqual(Object.keys(found[0]).sort(), ['key', 'name', 'where']);
  const count = () => w.app.core.state.projects.size;
  const before = count();
  for (const folder of [disk, 'nope', '']) assert.ok((await post('/p/start', { id: uuid(), folder, text: 'x' })).status >= 400, folder);
  assert.equal(count(), before, 'a path is not a key');
  const ask = { id: uuid(), folder: found[0].key, text: 'diaryboxで、記録の画面を直して', placed: { by: 'asked' } };
  assert.equal((await post('/p/start', ask)).status, 200);
  assert.equal((await post('/p/start', ask)).status, 200, 'the same request again');
  await settle(() => w.started.length === 1);
  assert.equal(count(), before + 1);
  assert.equal(w.started[0]!.cwd, disk);
  assert.deepEqual((await post('/p/route/folders', { text: 'diaryboxで、直して' })).body.folders, [], 'a workspace now');
}));

test('files that were given up do not keep new ones out', () => {
  let now = 0;
  const up = new Uploads(() => 'stored', () => now);
  const id = (n: number) => `file-number-${String(n).padStart(6, '0')}`;
  const big = 30 * 1024 * 1024;
  for (const n of [1, 2, 3]) up.piece('phone', id(n), 0, big, 'a', Buffer.alloc(10));
  assert.throws(() => up.piece('phone', id(4), 0, 5, 'b', Buffer.alloc(5)), /量を超えて/);
  up.drop('other', id(1));
  assert.throws(() => up.piece('phone', id(4), 0, 5, 'b', Buffer.alloc(5)), /量を超えて/, 'not for another device to drop');
  up.drop('phone', id(1));
  assert.equal(up.piece('phone', id(4), 0, 5, 'b', Buffer.alloc(5)).file, 'stored');
  up.piece('phone', id(5), 0, big, 'a', Buffer.alloc(10));
  now = 31_000; // the page was closed: nothing moves any more
  up.piece('phone', id(3), 10, big, 'a', Buffer.alloc(10));
  assert.throws(() => up.piece('other', id(6), 0, big, 'c', Buffer.alloc(5)), /量を超えて/, "another device's files stay");
  assert.equal(up.piece('phone', id(7), 0, 5, 'b', Buffer.alloc(5)).file, 'stored');
  assert.equal(up.piece('phone', id(3), 20, big, 'a', Buffer.alloc(10)).at, 30, 'the one that moves goes on');
});

test('new work from the phone may be given one of the newest models and an effort it has, and nothing else', () => world(async (w, post, project) => {
  // world() posts as the paired phone; the list is read the same way.
  const list = await w.app.phone.models();
  assert.deepEqual(list.map((m) => m.id), ['opus', 'fable', 'sonnet', 'haiku'], 'no default entry, no fixed older version');
  const ask = { projectId: project, text: 'x' };
  for (const bad of [{ model: 'claude-opus-4-8' }, { model: 'opus', effort: 'ultra' }, { model: 'haiku', effort: 'low' }, { model: '--dangerously' }]) assert.equal((await post('/p/start', { id: uuid(), ...ask, ...bad })).status, 409, JSON.stringify(bad));
  assert.equal(w.started.length, 0);
  const id = uuid();
  const r = await post('/p/start', { id, ...ask, model: 'sonnet', effort: 'high', placed: { by: 'asked', offered: [project] } });
  await settle(() => w.started.length === 1);
  assert.deepEqual([w.started[0]!.model, w.started[0]!.effort, w.started[0]!.guarded!()], ['sonnet', 'high', null]);
  assert.equal((await post('/p/start', { id, ...ask, model: 'opus', effort: 'high' })).status, 409, 'an id stands for one instruction, its model included');
  assert.equal((w.app as unknown as { placements: { movable(id: string): boolean } }).placements.movable(r.body.sessionId), true, 'placed wrongly, it can be moved at the PC');
  const home = w.app.phone.home();
  assert.deepEqual([home.ai, home.projects[0]!.ai], [{ model: 'sonnet', effort: 'high' }, { model: 'sonnet', effort: 'high' }], 'the next one begins with it');
}));

test('how the work is going: what it says and does since the last request, only what is new, and all of a line when it is opened', () => world(async (w, post, project) => {
  const cookie = await w.pair();
  const get = async (path: string) => (await w.call('GET', path, undefined, { cookie }));
  const id = finished(w, project);
  const write = (role: string, text: string) => w.sink.transcript(id, { role, text } as never);
  const read = async (after = 0) => (await get(`/p/work/${id}?after=${after}`)).body.story;
  write('user', '前の指示');
  write('assistant', '前の途中経過');
  write('user', '速くして');
  w.app.core.sessionUpdate(id, { lifecycle: 'running' });
  assert.deepEqual((await read()).entries, [], 'nothing of the request before');
  write('assistant', '原因を**調べます**');
  write('tool', '▶ Bash {"command":"npm test\\necho 2"}');
  write('tool', '✔ 12 passed\n詳しい出力');
  write('system', 'Orreryの覚え書き');
  const first = await read();
  assert.deepEqual(first.entries.map((e: any) => [e.said ?? e.line, e.kind]), [['原因を**調べます**', undefined], ['Bash  npm test', 'call'], ['12 passed', 'ok']]);
  assert.equal(JSON.stringify(first).includes('詳しい出力'), false, 'the rest is not sent before it is asked for');
  const [, call, result] = first.entries;
  assert.equal((await get(`/p/work/${id}/story/${call.seq}`)).body.text, 'command: npm test\necho 2');
  assert.equal((await get(`/p/work/${id}/story/${result.seq}`)).body.text, '12 passed\n詳しい出力');
  const other = finished(w, project);
  assert.equal((await get(`/p/work/${other}/story/${result.seq}`)).status, 404, 'not under the name of other work');
  assert.equal((await w.call('GET', `/p/work/${id}/story/${result.seq}`, undefined, { cookie: '' })).status, 401);
  assert.deepEqual([(await read(result.seq)).fresh, (await read(result.seq)).entries], [false, []]);

  // A write whose arguments were cut in the record is still told by its file.
  write('tool', `▶ Write ${JSON.stringify({ file_path: 'C:\\x\\長い.md', content: 'あ'.repeat(3000) }).slice(0, 2000)}`);
  write('tool', '▶ mcp__github__list_issues {}');
  write('assistant', 'できました');
  const next = await read(result.seq);
  assert.equal(next.fresh, false);
  assert.deepEqual(next.entries.map((e: any) => e.said ?? e.line), ['Write  C:\\x\\長い.md', 'github list_issues', 'できました']);
  w.app.core.sessionUpdate(id, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed', lastText: 'できました' });
  assert.equal((await read()).reply, next.entries.at(-1).seq, 'the reply is known in it, so it is not shown twice');

  // Longer than one reading of the record.
  for (let i = 0; i < 250; i++) write('tool', `✔ ${i}`);
  const gap = await read(next.entries.at(-1).seq);
  assert.deepEqual([gap.fresh, gap.earlier, gap.entries.length, gap.entries[0].line], [true, true, 200, '50'], 'no gap is left unsaid');
  const before = (await get(`/p/work/${id}/story?before=${gap.entries[0].seq}`)).body;
  assert.equal(before.entries[0].said, '原因を**調べます**', 'back to the request, and no further');
  assert.equal(before.entries.at(-1).line, '49');
  assert.equal(before.earlier, false);
  write('user', '次');
  assert.deepEqual([(await read(gap.entries.at(-1).seq)).fresh, (await read(gap.entries.at(-1).seq)).entries], [true, []], 'another request begins another story');
}));

test('stopped on the way: the reply on the page is known to be to the request before', () => world(async (w, _post, project) => {
  const id = finished(w, project);
  w.sink.transcript(id, { role: 'assistant', text: 'できました' });
  w.sink.transcript(id, { role: 'user', text: '次' });
  w.sink.transcript(id, { role: 'assistant', text: '途中です' });
  w.app.core.sessionUpdate(id, { lifecycle: 'interrupted' });
  assert.equal(w.app.phone.work(id).replyBefore, true);
  const [first] = w.app.store.readTranscript(id);
  assert.equal(w.app.phone.work(id).replyAt, first!.at, 'the time of the answer that is shown');
  assert.equal(w.app.phone.work(id).story.entries.length, 1);
}));

test('stopped work does not push finished work off the list, and what was put away is not on the phone', () => world(async (w, post, project) => {
  const [a, b] = [finished(w, project), finished(w, project)];
  const c = finished(w, project);
  w.app.core.sessionUpdate(c, { lifecycle: 'error' });
  const before = w.app.phone.home();
  assert.deepEqual(before.done.map((s) => s.state).sort(), ['done', 'done', 'stopped']);
  for (const id of [b, a]) {
    assert.equal((await post(`/p/work/${id}/accept`, { id: uuid() })).status, 200);
  }
  assert.deepEqual(w.app.phone.home().done.map((s) => s.id), [c]);
}));
