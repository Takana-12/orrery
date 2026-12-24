// What the agents can do in Orrery itself, over real HTTP: only with the key of a piece of work, only these tools, and
// what they add is a workspace like any other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import type { StartSessionRequest } from '#core';
import { App } from '../src/app.ts';
import { startHttp } from '../src/interface/http/server.ts';

const freePort = () => new Promise<number>((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); }); });

async function world(t: { after(f: () => Promise<void>): void }) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orrery-tools-')));
  const started: StartSessionRequest[] = [];
  const agent = new Proxy({ isLive: () => false, limits: async () => [], listModels: async () => [], authStatus: async () => ({ loggedIn: true }), shutdown: async () => {}, startSession: async (r: StartSessionRequest) => void started.push(r) } as Record<string | symbol, unknown>, { get: (o, k) => (k in o ? o[k] : async () => null) });
  mkdirSync(join(dir, 'data'));
  const app = new App({ dbPath: join(dir, 'data', 'db.sqlite'), speech: { close() {}, status: () => ({ state: 'ready' }) } as never, adapters: () => ({ claude: agent, codex: agent }) as never });
  app.setSettings({ minFreeMemoryMB: 0, organizeReplies: false });
  const port = await freePort();
  const http = await startHttp({ app, port, token: 'page-token', uiDir: dir });
  t.after(async () => { http.close(); http.closeAllConnections(); await app.shutdown(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  mkdirSync(join(dir, 'work', 'shop'), { recursive: true });
  const projectId = app.addProject(join(dir, 'work', 'shop'), 'ショップ');
  const id = await app.startSession({ projectId, provider: 'claude', prompt: 'x', title: 'x' });
  for (let i = 0; i < 100 && !started.length; i++) await new Promise((ok) => setTimeout(ok, 10));
  const tools = started[0]!.tools!;
  const rpc = (body: unknown, headers: Record<string, string> = tools.headers, method = 'POST') => fetch(tools.url, { method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
  const call = async (name: string, args: unknown = {}) => { const r = (await (await rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } })).json()).result; return { text: r.content[0].text as string, bad: r.isError === true }; };
  return { app, dir, port, id, tools, rpc, call, projectId };
}

test('an agent is given its own key to the tools, and nothing else opens them', async (t) => {
  const w = await world(t);
  assert.deepEqual([w.tools.name, w.tools.freely], ['orrery', ['list_workspaces']]);
  const init = await (await w.rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json();
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal((await w.rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  assert.deepEqual((await (await w.rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()).result.tools.map((x: { name: string }) => x.name), ['list_workspaces', 'add_workspace']);
  assert.equal((await (await w.rpc({ jsonrpc: '2.0', id: 3, method: 'resources/list' })).json()).error.code, -32601);
  assert.equal((await w.rpc(null, w.tools.headers, 'GET')).status, 405);
  const key = w.tools.headers.authorization!;
  for (const authorization of ['', 'Bearer page-token', `${key}x`, key.replace(w.id, 'other')]) assert.equal((await w.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization })).status, 401, authorization);
  assert.equal((await w.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { ...w.tools.headers, origin: 'https://example.com' })).status, 403);
  // The key is not the page's.
  assert.equal((await fetch(`http://127.0.0.1:${w.port}/api/state`, { headers: { ...w.tools.headers, 'x-control-room-token': key } })).status, 401);
});

test('it adds a folder that is there, or makes one; what is there already stays as it was', async (t) => {
  const w = await world(t);
  const projects = () => [...w.app.core.state.projects.values()];
  assert.deepEqual(JSON.parse((await w.call('list_workspaces')).text), [{ name: 'ショップ', path: join(w.dir, 'work', 'shop'), current: true }]);

  const fresh = join(w.dir, 'work', '家計簿');
  assert.equal((await w.call('add_workspace', { path: fresh })).bad, true, 'not there, and not asked to make it');
  assert.equal(existsSync(fresh), false);
  const made = await w.call('add_workspace', { path: fresh, create: true, description: '毎月の支出をつけるアプリ' });
  assert.match(made.text, /フォルダを作り、ワークスペース「家計簿」を追加しました/);
  assert.equal(existsSync(fresh), true);
  assert.deepEqual(projects().slice(1).map((p) => [p.name, p.rootPath, p.description]), [['家計簿', fresh, '毎月の支出をつけるアプリ']]);
  assert.ok(w.app.store.readTranscript(w.id, 50, {}).some((e) => e.role === 'system' && /エージェントがフォルダを作り、ワークスペース「家計簿」/.test(e.text)), 'it stands in the work\'s record');

  const again = await w.call('add_workspace', { path: `${fresh}/`, name: '別の名前', description: '別の説明' });
  assert.match(again.text, /すでにワークスペースです/);
  assert.deepEqual([projects().length, projects()[1]!.name, projects()[1]!.description], [2, '家計簿', '毎月の支出をつけるアプリ']);
});

test('places that are no place for one piece of work are refused, in words the agent can use', async (t) => {
  const w = await world(t);
  const bad: [string, RegExp][] = [['work/x', /絶対パス/], [parse(homedir()).root, /範囲が広すぎる/], [homedir(), /範囲が広すぎる/], [join(w.dir, 'data', 'worktrees', 'a'), /Orrery が管理/], ['', /path/]];
  if (process.platform === 'win32') bad.push(['/c/dev/x', /ドライブ名から始まる/], [join(w.dir, 'work', 'con'), /名前に使えません/]);
  for (const [path, why] of bad) {
    const r = await w.call('add_workspace', { path, create: true });
    assert.equal(r.bad, true, path);
    assert.match(r.text, why);
  }
  assert.equal((await w.call('remove_everything')).bad, true);
  assert.equal(w.app.core.state.projects.size, 1);
  assert.equal(existsSync(join(w.dir, 'data', 'worktrees', 'a')), false);
});
