// "送ったメッセージ": what the human said to this work, newest first, inside the work's panel (session-about.js).
// A press on one goes to where it stands in the conversation; next to it, a button copies it as it was written.
import { loadSent } from '../../logic/actions.js';
import { stamp } from '../../logic/format.js';
import { sentRows } from '../../logic/sent.js';
import { store } from '../../logic/store.js';
import { copyButton } from '../copy-button.js';
import { el, put, sync } from '../dom.js';
import { icon } from '../icons.js';

/** `goTo(seq)`: show that message in the conversation. Returns { node, update(rev) }; `rev`: the record's revision. */
export function sentList(id, goTo) {
  const list = el('ol', { class: 'sent-list' });
  const note = el('div', { class: 'note', role: 'status' });
  const node = el('div', { class: 'sent' }, note, list);
  let read = null; // what the server gave last
  let failed = false;
  let seen = null;
  let asked = 0;

  const row = (m) => el('li', {},
    // Not in the record yet: there is nowhere to go to.
    el('button', { type: 'button', class: 'quiet sent-go', disabled: m.seq === null, title: m.seq === null ? null : '会話のこの場所へ', onclick: () => goTo(m.seq) },
      el('span', { class: 'sent-text' }, m.text),
      el('span', { class: 'sent-when' }, m.seq === null && icon('clock', 's'), stamp(m.at), m.seq === null && ' 送信中')),
    copyButton(() => m.text, 'メッセージをコピー', 'msg-copy'));
  const paint = () => {
    const rows = sentRows(read ?? [], store.outbox.get(id) ?? []);
    sync(list, rows, (m) => m.key, () => '', row);
    const word = failed ? '読み込めませんでした。' : rows.length ? '' : read ? 'まだありません。' : '読み込んでいます…';
    if (note.textContent !== word) put(note, word);
    note.hidden = !word;
  };
  async function load() {
    const mine = ++asked;
    const r = await loadSent(id);
    if (mine !== asked) return; // a later reading is on its way
    failed = r.status !== 200;
    if (failed) seen = null; // read again at the next chance
    else read = r.body.messages;
    paint();
  }
  return {
    node,
    update(rev) {
      if (rev !== seen) { seen = rev; load(); }
      paint();
    },
  };
}
