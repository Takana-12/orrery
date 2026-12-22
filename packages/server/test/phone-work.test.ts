// What a phone that was let in can do: each instruction once, always in 厳格モード, and only the few things meant for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changesIn } from '../src/infrastructure/changes.ts';
import { readSelf, readServed } from '../src/infrastructure/tailscale.ts';
import { phoneWorld } from './phone-world.ts';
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

test('work started from the phone is guarded before its agent starts, whatever the workspace says', () => world(async (w, post, project) => {
  w.app.setProjectOptions(project, { approvalMode: 'auto' });
  const r = await post('/p/start', { id: uuid(), projectId: project, text: 'x', guarded: false, approvalMode: 'auto', provider: 'codex', claude: { hooks: {} } });
  await settle(() => w.started.length === 1);
  assert.equal(w.started[0]!.guarded!(), 'risky');
  assert.equal(w.started[0]!.approvalMode, 'auto', "the agent's review stands");
  assert.equal((w.started[0] as { claude?: unknown }).claude, undefined, 'nothing else in the request is passed on');
  assert.equal(w.app.core.state.sessions.get(r.body.sessionId)!.provider, 'claude');
}));

test('work begun at the PC becomes guarded with the first instruction from the phone, also one that has to wait', () => world(async (w, post, project) => {
  const id = finished(w, project);
  const guarded = () => w.app.snapshot().sessions.find((s) => s.id === id)!.guarded;
  assert.equal(guarded(), null);
  w.app.core.sessionUpdate(id, { lifecycle: 'running' });
  const r = await post(`/p/work/${id}/send`, { id: uuid(), text: 'あとでこれも' });
  assert.equal(r.body.deferred, true);
  assert.equal(guarded(), 'risky');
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
  assert.deepEqual([levelOf(usual), levelOf(strict)], ['risky', 'strict']);
  await post(`/p/work/${usual}/send`, { id: uuid(), text: 'y' });
  assert.equal(levelOf(usual), 'strict');
  w.app.remote.setStrict(false);
  await post(`/p/work/${strict}/send`, { id: uuid(), text: 'y' });
  assert.equal(levelOf(strict), 'strict', 'work that is strict stays so until the human at the PC ends it');
  assert.ok([403, 404].includes((await post('/p/remote/strict', { on: false })).status));
}));

test('a database from before the two levels: what it had stays 厳格モード', async () => {
  const first = await phoneWorld();
  const id = finished(first, first.app.addProject(first.home, 'x'));
  await first.end(true);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(first.home, 'db.sqlite'));
  db.exec('DROP TABLE guarded_sessions; CREATE TABLE guarded_sessions (session_id TEXT PRIMARY KEY)');
  db.prepare('INSERT INTO guarded_sessions VALUES (?)').run(id);
  db.close();
  const second = await phoneWorld({ home: first.home });
  try {
    assert.equal(second.app.snapshot().sessions.find((s) => s.id === id)!.guarded, 'strict');
  } finally {
    await second.end();
  }
});

test('done over in another workspace, work steered from the phone stays guarded from its first call', () => world(async (w, post, project) => {
  const dir = mkdtempSync(join(tmpdir(), 'orrery-phone-b-'));
  try {
    const other = w.app.addProject(dir, 'y');
    const id = await w.app.startSession({ projectId: project, provider: 'claude', prompt: '見出しを直して', approvalMode: 'full', placed: { by: 'named', named: project } } as never);
    await settle(() => w.started.length === 1);
    const plain = await w.app.moveSession(id, other);
    await settle(() => w.started.length === 2);
    assert.equal(w.started[1]!.guarded!(), null, 'never touched from the phone: its usual setting');
    await post(`/p/work/${plain.sessionId}/send`, { id: uuid(), text: '続けて' });
    assert.equal(w.started[1]!.guarded!(), 'risky');
    const r = await w.app.moveSession(plain.sessionId, project);
    await settle(() => w.started.length === 3);
    assert.equal(w.started[2]!.sessionId, r.sessionId);
    assert.equal(w.started[2]!.guarded!(), 'risky');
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

test('changes: edited, new, deleted and binary files, secrets taken out, nothing written', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orrery-changes-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8' });
  try {
    assert.equal(await changesIn(dir), null, 'not a git folder');
    git('init', '-q');
    writeFileSync(join(dir, 'a b.txt'), 'one\ntwo\n');
    writeFileSync(join(dir, '消す.txt'), 'bye\n');
    writeFileSync(join(dir, '--- x'), 'x\n');
    git('add', '-A');
    git('commit', '-qm', 'x');
    const base = git('rev-parse', 'HEAD').trim();
    writeFileSync(join(dir, 'a b.txt'), 'one\nSECRET\n');
    unlinkSync(join(dir, '消す.txt'));
    writeFileSync(join(dir, 'new.txt'), '1\n2\n');
    writeFileSync(join(dir, 'pic.bin'), Buffer.from([0, 1, 2]));
    const c = (await changesIn(dir, 'HEAD', (t) => t.replaceAll('SECRET', '[env:X]')))!;
    assert.deepEqual(c.files.map((f) => [f.path, f.kind, f.added, f.removed]).sort(), [['a b.txt', 'update', 1, 1], ['new.txt', 'add', 2, 0], ['pic.bin', 'add', 0, 0], ['消す.txt', 'delete', 0, 1]].sort());
    assert.ok(!JSON.stringify(c).includes('SECRET'));
    assert.equal(c.files.find((f) => f.path === 'pic.bin')!.diff, null);
    git('add', '-A');
    git('commit', '-qm', 'y');
    assert.equal((await changesIn(dir))!.files.length, 0);
    assert.equal((await changesIn(dir, base))!.files.length, 4, 'since the work began, committed or not');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
