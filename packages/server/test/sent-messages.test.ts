import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteStore } from '../src/infrastructure/sqlite-store.ts';
import { sentMessages } from '../src/application/sent-messages.ts';
import { Checker } from '../src/application/checker.ts';
import { USAGE_RESUME_MESSAGE } from '../src/application/usage-resume.ts';
// @ts-expect-error plain JS of the UI
import { sentRows } from '../public/js/logic/sent.js';

test('only what the human said to this work, in order and in full, however long the record is', () => {
  const store = new SqliteStore(':memory:');
  const long = '長い依頼\n'.repeat(2000);
  store.appendTranscript('a', 'user', long);
  for (let i = 0; i < 450; i++) store.appendTranscript('a', 'tool', `▶ Bash {"command":"${i}"}`);
  store.appendTranscript('b', 'user', '別の作業');
  store.appendTranscript('a', 'assistant', '返答');
  store.appendTranscript('a', 'user', USAGE_RESUME_MESSAGE);
  store.appendTranscript('a', 'user', '検証コマンド `npm test` が失敗しました。なぜ？');
  assert.deepEqual(sentMessages(store, 'a').map((m) => m.text), [long, '検証コマンド `npm test` が失敗しました。なぜ？']);
  assert.deepEqual(sentMessages(store, 'none'), []);
  store.close();
});

test('a failed check handed back by the real checker is not the human’s message', async () => {
  const store = new SqliteStore(':memory:');
  const task = { id: 't', checkCommand: 'node -e "process.exit(3)"', autoFix: true, fixRounds: 0, validation: null };
  const session = { id: 'a', taskId: 't', cwd: process.cwd(), lifecycle: 'turn_finished', lifecycleSince: 1 };
  const core = { state: { sessions: new Map([['a', session]]), tasks: new Map([['t', task]]) }, validationStarted() {}, validationCancelled() {}, validated() {}, fixRequested() {} };
  const handed = new Promise<string>((resolve) => {
    const checker = new Checker({ core, closing: false, notify() {} } as never, { send: async (_: string, text: string) => resolve(text) } as never, { redact: (s: string) => s, envFor: () => ({}), envForWork: () => ({}) } as never, { write() {} } as never);
    void (checker as unknown as { run(id: string): Promise<void> }).run('a');
  });
  const text = await handed;
  assert.match(text, /終了コード 3/);
  store.appendTranscript('a', 'user', text);
  assert.deepEqual(sentMessages(store, 'a'), []);
  store.close();
});

test('newest first; what was just sent shows at once and never twice', () => {
  const messages = [{ seq: 1, at: 10, text: 'はい' }, { seq: 9, at: 50, text: '次' }];
  // The earlier 「はい」 is another message: the new one is still on its way.
  assert.deepEqual(sentRows(messages, [{ id: 1, at: 60, text: 'はい' }]).map((r: { key: string }) => r.key), ['o1', 'r9', 'r1']);
  assert.deepEqual(sentRows(messages, [{ id: 1, at: 45, text: '次\n' }]).map((r: { key: string }) => r.key), ['r9', 'r1']);
  assert.deepEqual(sentRows([], []), []);
});
