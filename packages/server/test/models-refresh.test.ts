// 設定の「モデルの一覧 → 一覧を更新」: 起動中に覚えた一覧を捨て、プロバイダーへ問い合わせ直す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Accounts } from '../src/application/accounts.ts';

test('listModels: cached until asked fresh, then the adapter is asked again with fresh: true', async () => {
  const calls: unknown[] = [];
  let list = [{ id: 'opus', label: 'Opus' }];
  const adapter = { listModels: async (opts?: { fresh?: boolean }) => { calls.push(opts); return list; } };
  const accounts = new Accounts({ adapters: { claude: adapter, codex: adapter } } as any);
  assert.deepEqual(await accounts.listModels('claude'), [{ id: 'opus', label: 'Opus' }]);
  list = [...list, { id: 'new', label: 'New' }];
  assert.equal((await accounts.listModels('claude')).length, 1, 'cached');
  assert.equal(calls.length, 1);
  assert.equal((await accounts.listModels('claude', { fresh: true })).length, 2);
  assert.deepEqual(calls[1], { fresh: true });
  assert.equal((await accounts.listModels('claude')).length, 2, 'fresh answer becomes the cache');
});

test('listModels: a list older than maxAgeMs is asked for again by itself, and still stands if that fails', async () => {
  let asked = 0;
  let fail = false;
  const adapter = { listModels: async () => { asked++; if (fail) throw new Error('offline'); return [{ id: `m${asked}`, label: 'M' }]; } };
  const accounts = new Accounts({ adapters: { claude: adapter, codex: adapter } } as any);
  assert.equal((await accounts.listModels('claude', { maxAgeMs: 60_000 }))[0].id, 'm1');
  assert.equal((await accounts.listModels('claude', { maxAgeMs: 60_000 }))[0].id, 'm1', 'young enough');
  assert.equal((await accounts.listModels('claude', { maxAgeMs: 0 }))[0].id, 'm2', 'old: asked again');
  fail = true;
  assert.equal((await accounts.listModels('claude', { maxAgeMs: 0 }))[0].id, 'm2', 'could not ask: the known list');
  await assert.rejects(accounts.listModels('claude', { fresh: true }), /モデル一覧/, 'the button says so when it fails');
});
