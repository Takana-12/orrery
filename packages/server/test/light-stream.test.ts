// What the UI is sent on every change leaves put-away work out; that work is asked for (a list of rows, or one in full).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { App } from '../src/app.ts';
import { startHttp } from '../src/interface/http/server.ts';

async function world() {
  const dir = mkdtempSync(join(tmpdir(), 'orrery-light-'));
  const app = new App({ dbPath: join(dir, 'test.sqlite') });
  const projectId = app.core.addProject('orrery', dir);
  const work = (title: string, archived: boolean) => {
    const id = app.core.createSession({ projectId, provider: 'claude', title, model: 'opus' }).id;
    app.core.sessionUpdate(id, { lifecycle: 'turn_finished', process: 'stopped' });
    if (archived) app.core.setArchived(id, true);
    return id;
  };
  return { app, work, stop: async () => { await app.shutdown(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } };
}

test('the light picture has the work at hand only, counts the rest, and says when the rest changed', async () => {
  const w = await world();
  try {
    const live = w.work('いまの作業', false);
    const away = w.work('片付けた作業', true);
    const light = w.app.snapshot({ history: false }) as any;
    assert.deepEqual(light.sessions.map((s: any) => s.id), [live]);
    assert.equal(light.counts.archived, 1);
    assert.equal(typeof light.archiveRev, 'string');
    const full = w.app.snapshot() as any;
    assert.deepEqual(full.sessions.map((s: any) => s.id).sort(), [live, away].sort(), 'asked for whole, it still has everything');
    assert.equal(full.archiveRev, undefined);

    w.app.core.markSeen(live);
    assert.equal((w.app.snapshot({ history: false }) as any).archiveRev, light.archiveRev, 'work at hand changing is not news about the rest');
    w.app.core.setArchived(live, true);
    assert.notEqual((w.app.snapshot({ history: false }) as any).archiveRev, light.archiveRev);
  } finally { await w.stop(); }
});

test('put-away work is served as rows, or one piece in full; an unknown one is a 404', async () => {
  const w = await world();
  // The server checks Host against the port it was asked for, so a free one is chosen first.
  const hold = createServer();
  await new Promise<void>((r) => hold.listen(0, '127.0.0.1', r));
  const { port } = hold.address() as AddressInfo;
  await new Promise((r) => hold.close(r));
  const server = await startHttp({ app: w.app, port, token: 'light', uiDir: resolve(import.meta.dirname, '../public') } as any);
  try {
    w.work('いまの作業', false);
    const away = w.work('片付けた作業', true);
    const get = async (path: string) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { 'x-control-room-token': 'light' } }); return { status: r.status, body: await r.json() as any }; };
    const list = (await get('/api/archive')).body;
    assert.deepEqual(list.sessions.map((s: any) => [s.id, s.taskTitle, s.archived, s.projectName]), [[away, '片付けた作業', true, 'orrery']]);
    assert.equal(list.rev, (w.app.snapshot({ history: false }) as any).archiveRev);
    assert.equal(list.sessions[0].approvalMode, undefined, 'a row is enough to name it, not to show its screen');
    const one = await get(`/api/sessions/${away}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.taskTitle, '片付けた作業');
    assert.ok(one.body.approvalMode && one.body.task, 'in full');
    assert.equal((await get('/api/sessions/none')).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/archive`)).status, 401);
  } finally { (server as any).closeAllConnections(); (server as any).close(); await w.stop(); }
});
