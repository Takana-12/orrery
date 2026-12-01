import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeAdapter } from '../src/index.ts';
import { readTitle } from '../src/title.ts';

const request = 'セッションの見出しと名前の編集を直して';
const bad = '依頼内容を見出しにするルールに従い、日本語・18文字以内の体言止めで出力します';

test('a title is a short name, never an acknowledgement or a shortened slice of an explanation', () => {
  for (const text of [bad, '承知しました', '名前を修正します', '見出しを出力します', '見出しの修正\nルールに従いました', 'あ'.repeat(19), '', null]) {
    assert.equal(readTitle(text, request), null, String(text));
  }
  assert.equal(readTitle(' 見出し:「セッション名の編集」。 ', request), 'セッション名の編集');
  assert.equal(readTitle('あ'.repeat(18), request), 'あ'.repeat(18));
  assert.equal(readTitle('ですます調の変更', request), 'ですます調の変更');
  assert.equal(readTitle('見出し生成ルールの修正', request), '見出し生成ルールの修正');
  assert.equal(readTitle('Session title editing', 'Fix session names'), 'Session title editing');
  assert.equal(readTitle('I will fix session names', 'Fix session names'), null);
  assert.equal(readTitle('One two three four five six', 'Fix session names'), null);
});

function helper(answers: (string | null)[]) {
  const adapter = new ClaudeAdapter({} as never);
  const calls: unknown[][] = [];
  (adapter as unknown as { askHelper: (...args: unknown[]) => Promise<string | null> }).askHelper = async (...args) => {
    calls.push(args);
    return answers.shift() ?? null;
  };
  return { adapter, calls };
}

test('a rule acknowledgement is retried once, and only a validated title is returned', async () => {
  const w = helper([bad, 'セッション名の編集']);
  assert.equal(await w.adapter.generateTitle(request), 'セッション名の編集');
  assert.equal(w.calls.length, 2);
  assert.equal(JSON.parse(w.calls[0]![1] as string).request, request);
  assert.notEqual(w.calls[0]![2], w.calls[1]![2], 'the retry explains that a usable heading is required');
  assert.ok(w.calls.every((c) => c[0] === 'haiku' && c[3] === 45_000));
});

test('repeated unusable titles or an unavailable helper leave the provisional title alone', async () => {
  const w = helper([bad, '承知しました']);
  assert.equal(await w.adapter.generateTitle(request), null);
  assert.equal(w.calls.length, 2);
  const offline = helper([null]);
  assert.equal(await offline.adapter.generateTitle(request), null);
  assert.equal(offline.calls.length, 1);
});
