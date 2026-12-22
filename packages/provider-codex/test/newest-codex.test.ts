// Codex が更新されたら、手の空いたときに新しい版へ移る。動いている作業は止めない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexAdapter } from '../src/index.ts';
import { JsonRpcStdio, NoAnswer } from '../src/jsonrpc.ts';

test('the app-server moves to a newer Codex only when nothing is going on', async (t) => {
  const before = process.env.CODEX_BIN;
  t.after(() => { if (before === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = before; });
  process.env.CODEX_BIN = process.execPath; // stands for the newer copy
  const updates: [string, any][] = [];
  const adapter = new CodexAdapter({ sessionUpdate: (id: string, patch: any) => updates.push([id, patch]), transcript: () => {}, processSpawned: () => {}, usage: () => {} } as never);
  let closed = 0;
  const fake = () => ({
    exited: new Promise<never>(() => {}),
    child: { kill: () => {} },
    close: () => { closed++; },
    request: async (method: string) => (method === 'thread/start' ? { thread: { id: 'th' }, model: 'm' } : method === 'turn/start' ? { turn: { id: 'tu' } } : { data: [] }),
  }) as unknown as JsonRpcStdio;
  const inside = adapter as any;
  const old = fake();
  Object.assign(inside, { rpc: old, starting: Promise.resolve(old), program: 'old-codex' });

  inside.opening = 1;
  inside.useNewest();
  assert.equal(inside.rpc, old, 'a session is being started');
  inside.opening = 0;
  await inside.open({ sessionId: 'work', cwd: process.cwd(), prompt: 'go' });
  inside.useNewest();
  assert.equal(inside.rpc, old, 'a turn is going on');
  inside.onNotification({ method: 'turn/completed', params: { threadId: 'th', turn: { status: 'completed' } } });
  inside.program = process.execPath;
  inside.useNewest();
  assert.equal(inside.rpc, old, 'already the newest');
  inside.program = 'old-codex';
  updates.length = 0;
  inside.useNewest();
  assert.equal(inside.rpc, null);
  assert.equal(closed, 1);
  assert.equal(adapter.isLive('work'), false, 'resumed by its id at the next message');
  assert.deepEqual(updates, [['work', { process: 'stopped' }]], 'not reported as a crash');
  inside.onProcessExit(old);
  assert.equal(updates.length, 1, 'its exit says nothing more');
});

test('ending Orrery while Codex is still being looked for starts nothing afterwards', async (t) => {
  const before = process.env.CODEX_BIN;
  t.after(() => { if (before === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = before; });
  process.env.CODEX_BIN = process.execPath;
  let started = 0;
  const adapter = new CodexAdapter({ processSpawned: () => started++, sessionUpdate: () => {} } as never);
  const asked = adapter.authStatus();
  await adapter.shutdown();
  await assert.rejects(asked, /終了しています/);
  assert.equal(started, 0);
});

test('a Codex that has gone silent is given up on and replaced, but never while work is going on in it', async () => {
  const silent = new JsonRpcStdio(process.execPath, ['-e', 'process.stdin.resume()']);
  await assert.rejects(silent.request('model/list', {}, { ms: 50 }), NoAnswer);
  const adapter = new CodexAdapter({ sessionUpdate: () => {}, processSpawned: () => {} } as never);
  const inside = adapter as any;
  adapter.waitMs = { start: 50, answer: 50 };
  Object.assign(inside, { rpc: silent, starting: Promise.resolve(silent), program: 'codex' });
  inside.sessions.set('work', { working: true });
  await assert.rejects(adapter.limits(), /返事がありません/);
  assert.equal(inside.rpc, silent, 'a turn is going on: left alone');
  inside.sessions.clear();
  await assert.rejects(adapter.limits(), /返事がありません/);
  assert.equal(inside.rpc, null, 'the next one who asks starts another');
  assert.equal(inside.starting, null);
  await silent.exited;
});
