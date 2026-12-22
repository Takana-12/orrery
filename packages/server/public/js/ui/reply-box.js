// The box one writes the next thing for a piece of work in, wherever it is shown: on the work's own screen and in the
// home screen's panel. Files, the microphone, how hard the agent thinks, and sending are the same in both; so is what
// is being written (store.composerDrafts), when one goes from one to the other.
import { act, sendMessage } from '../logic/actions.js';
import { composerChoice } from '../logic/ai.js';
import { isSendKey, sendKeys } from '../logic/send-key.js';
import { isBusy } from '../logic/selectors.js';
import { store } from '../logic/store.js';
import { attachments } from './attachments.js';
import { dictateChip } from './dictate.js';
import { autoGrow, el, put } from './dom.js';
import { effortPicker } from './effort-picker.js';
import { icon } from './icons.js';
import { quietBox } from './quiet-box.js';
import { waitsForBackground } from './vocabulary.js';

/**
 * `around(send)`: what the screen does as the words go; it calls send() and returns what that returned.
 * Returns the parts for the screen to lay out ({ text, card, tray, err, held }) and set(s), to be called when the work changed.
 */
export function replyBox(s0, { around = (send) => send() } = {}) {
  const id = s0.id;
  const text = el('textarea', { rows: '1', 'aria-label': '追加の指示' });
  text.value = store.composerDrafts.get(id) ?? '';
  const send = el('button', { type: 'button', class: 'primary ib' }, icon('send'));
  const hint = el('span', { class: 'note' });
  const err = el('span', { class: 'err', role: 'alert' });
  /** What was sent while the agent was at work: it goes out when it is done. */
  const held = el('div', { class: 'held' });
  // `data-reply-to`: Space held in the empty box speaks a reply to this work (ui/voice-layer.js).
  const card = el('div', { class: 'composer', 'data-reply-to': id });
  const att = attachments(`s:${id}`, text, card, (m) => { err.textContent = m; });
  const effort = effortPicker({ value: composerChoice(s0), onChange: (value) => store.composerEfforts.set(id, value) });
  // Voice for the hand on the mouse: what is said is written into this box while it is said (ui/dictate.js). (Holding
  // Space speaks a reply through the voice layer, where its English is put back before it is sent.)
  const mic = dictateChip(`s:${id}`, text);
  const paint = quietBox(card, { add: att.button, text, mic, send, bar: [effort.node, hint], wanted: () => att.count() > 0 });
  new MutationObserver(paint).observe(att.tray, { childList: true });
  const fill = (words) => { text.value = words; autoGrow(text); paint(); };

  const submit = async () => {
    if (!text.value.trim() && !att.count()) return;
    if (!att.ready()) return void (err.textContent = '添付の保存が終わるまでお待ちください');
    // Sent from this instant as far as the screen goes: the box empties and the words appear in the conversation.
    const words = (text.value.trim() || '添付ファイルを確認してください。') + att.suffix();
    att.clear();
    fill('');
    store.composerDrafts.delete(id);
    err.textContent = '';
    const r = await around(() => sendMessage(id, words));
    if (r.status === 200) return;
    // It did not go out: give the words back (to this box if it is still on screen and empty, else to the draft).
    const message = r.body.error || `送信できませんでした (${r.status})`;
    if (!(store.composerDrafts.get(id) ?? '').trim()) store.composerDrafts.set(id, words);
    // (A panel that is closing is still in the page for a moment, but nobody reads it any more.)
    if (text.isConnected && !text.closest('[inert]')) {
      if (!text.value.trim()) fill(words);
      err.textContent = message;
    } else store.notice(`「${store.state.sessions.find((x) => x.id === id)?.taskTitle ?? '作業'}」に送れませんでした: ${message}（書いた内容は入力欄に戻してあります）`);
  };
  send.addEventListener('click', submit);
  text.addEventListener('input', () => store.composerDrafts.set(id, text.value));
  text.addEventListener('keydown', (e) => { if (isSendKey(e)) { e.preventDefault(); submit(); } });

  let sig = '';
  return {
    text, card, tray: att.tray, err, held,
    set(s) {
      // Words put into this box from elsewhere (voice input, or a reply that could not be sent).
      if (store.composerFill.delete(id)) fill(store.composerDrafts.get(id) ?? '');
      effort.set(composerChoice(s));
      // An agent that only waits for its background work takes a message at once; a working one gets it afterwards.
      const holds = isBusy(s) && !(waitsForBackground(s) && s.live);
      const next = [holds, s.live, s.lifecycle, s.deferredMessage].join('|');
      if (next === sig) return;
      sig = next;
      const word = holds ? '終わったら送る' : s.live ? '送る' : '再開して送る';
      send.title = `${word} (${sendKeys()})`;
      send.setAttribute('aria-label', word);
      text.placeholder = holds ? '次に頼むことを書いておく' : s.lifecycle === 'interrupted' ? '続きの指示を書く' : '追加の指示を書く';
      put(held, s.deferredMessage && el('div', { class: 'held-box' }, icon('send', 's'), el('div', { class: 'text' }, s.deferredMessage), el('button', { class: 'quiet', onclick: () => act(id, 'unsend') }, icon('x', 's'), '取り消す')));
      put(hint, holds && '作業が終わったら自動で届きます');
    },
  };
}
