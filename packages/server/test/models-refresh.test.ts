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
