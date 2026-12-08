// The send key: one choice (Enter, or Ctrl/⌘+Enter) for every box that sends. An IME's Enter never sends.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const kept = new Map();
globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) };
const { isSendKey, newlineKeys, sendKeys, sendMode, setSendMode } = await import('../public/js/logic/send-key.js');

const key = (o = {}) => ({ key: 'Enter', isComposing: false, keyCode: 13, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });

test('by default Ctrl/⌘+Enter sends and Enter is a new line', () => {
  kept.clear();
  assert.equal(sendMode(), 'mod');
  assert.equal(isSendKey(key()), false);
  assert.equal(isSendKey(key({ ctrlKey: true })), true);
  assert.equal(isSendKey(key({ metaKey: true })), true);
  assert.equal(newlineKeys(), 'Enter');
  assert.match(sendKeys(), /\+Enter$/);
});

test('set to Enter: Enter sends, Shift+Enter is a new line, Ctrl+Enter still sends', () => {
  setSendMode('enter');
  assert.equal(sendMode(), 'enter');
  assert.equal(isSendKey(key()), true);
  assert.equal(isSendKey(key({ shiftKey: true })), false);
  assert.equal(isSendKey(key({ ctrlKey: true })), true);
  assert.equal(sendKeys(), 'Enter');
  assert.equal(newlineKeys(), 'Shift+Enter');
  setSendMode('mod');
  assert.equal(isSendKey(key()), false);
});

test('an IME confirming its words, Alt, or another key never sends', () => {
  for (const mode of ['enter', 'mod']) {
    assert.equal(isSendKey(key({ isComposing: true, ctrlKey: true }), mode), false);
    assert.equal(isSendKey(key({ keyCode: 229 }), mode), false);
    assert.equal(isSendKey(key({ altKey: true, ctrlKey: true }), mode), false);
    assert.equal(isSendKey(key({ key: 'a', ctrlKey: true }), mode), false);
  }
});

test('an unknown stored value falls back to Ctrl/⌘+Enter', () => {
  kept.set('crSendKey', 'weird');
  assert.equal(sendMode(), 'mod');
});
