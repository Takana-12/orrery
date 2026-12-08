// Which key sends a message: Enter, or Ctrl+Enter (⌘+Enter on a Mac). One choice for every box that sends or decides
// (new work, the work's composer, side chats, こだわりを整える, answers to requests, the voice rewrite, the message popup).
// Kept in the browser like the theme, so it is right from the first keypress, before the server has answered.
import { MOD } from './platform.js';

const KEY = 'crSendKey';
export const SEND_MODES = [
  { value: 'mod', label: `${MOD}+Enter` },
  { value: 'enter', label: 'Enter' },
];

/** 'enter' or 'mod' (the default: Enter alone is a new line, as it always was). */
export function sendMode() {
  try { return globalThis.localStorage?.getItem(KEY) === 'enter' ? 'enter' : 'mod'; } catch { return 'mod'; }
}
export function setSendMode(mode) {
  try { globalThis.localStorage?.setItem(KEY, mode === 'enter' ? 'enter' : 'mod'); } catch {}
}

/** The keys that send, as shown in tooltips and hints. */
export const sendKeys = (mode = sendMode()) => (mode === 'enter' ? 'Enter' : `${MOD}+Enter`);
/** The keys that start a new line in a box that sends. */
export const newlineKeys = (mode = sendMode()) => (mode === 'enter' ? 'Shift+Enter' : 'Enter');

/**
 * True when this keydown should send. Never while an IME is still converting (its Enter only fixes the words).
 * Ctrl/⌘+Enter sends in either mode, so the old habit keeps working; with "Enter", Enter alone sends and
 * Shift+Enter is left to the box as a new line.
 */
export function isSendKey(e, mode = sendMode()) {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey) return false;
  if (e.ctrlKey || e.metaKey) return true;
  return mode === 'enter';
}
