// The panel of the home screen's last point: all finished work, unread first. Open one, call it done, or do either to
// all of them at once.
import { acceptAll, act, archiveAll } from '../../logic/actions.js';
import { ago } from '../../logic/format.js';
import { workspacesOf } from '../../logic/selectors.js';
import { store } from '../../logic/store.js';
import { confirmAction } from '../command-dialog.js';
import { el, put, sync } from '../dom.js';
import { icon } from '../icons.js';
import { go } from '../shell.js';
import { finishWork } from '../task-parts.js';
import { lampFor, wordFor } from '../vocabulary.js';

const row = (s) => el('div', { class: 'done-row' },
  el('button', { type: 'button', class: 'quiet open', title: `${wordFor(s)}。開く`, onclick: () => go(`#/s/${s.id}`) },
    lampFor(s, 's'), el('span', { class: 't' }, s.taskTitle), s.unread && el('span', { class: 'new-dot', title: '結果をまだ見ていません' }),
    el('span', { class: 'where' }, workspacesOf(s)), el('span', { class: 'age' }, ago(s.lifecycleSince ?? s.updatedAt))),
  s.completion === 'accepted'
    ? el('button', { type: 'button', class: 'quiet ib', disabled: !!s.busyWith, title: '片付ける（いつでも戻せます）', 'aria-label': `${s.taskTitle} を片付ける`, onclick: () => act(s.id, 'archive') }, icon('archive', 's'))
    : el('button', { type: 'button', class: 'quiet ib', disabled: !!s.busyWith, title: '完了にして片付ける（いつでも戻せます）', 'aria-label': `${s.taskTitle} を完了にする`, onclick: () => finishWork(s) }, icon('check', 's')),
  store.errors.has(s.id) && el('span', { class: 'err', role: 'alert' }, store.errors.get(s.id)));

/** The list; `_update(entry)` keeps it in step without losing its place. */
export function doneList(entry) {
  const list = el('div', { class: 'done-rows' });
  const acts = el('div', { class: 'acts' });
  const node = el('div', { class: 'done-list' }, list, acts);
  let sig = '';
  node._update = (e) => {
    sync(list, e.list, (s) => s.id, (s) => [s.taskTitle, s.completion, s.unread, s.busyWith, workspacesOf(s), ago(s.lifecycleSince ?? s.updatedAt), store.errors.get(s.id)].join('|'), row);
    // Work an action is still going on is left alone.
    const doable = e.list.filter((s) => !s.busyWith);
    const next = `${doable.length}|${e.seen.length}`;
    if (next === sig) return void (node._e = e);
    sig = next;
    node._e = e;
    put(acts,
      e.seen.length > 1 && e.seen.length < doable.length && el('button', { type: 'button', title: '結果を見終わった作業だけを片付けます。何も消えず、いつでも戻せます', onclick: () => archiveAll(node._e.seen) }, icon('archive', 's'), `見終わった${e.seen.length}件を片付ける`),
      doable.length > 1 && el('button', { type: 'button', class: 'primary', onclick: async () => {
        const all = node._e.list.filter((s) => !s.busyWith);
        if (await confirmAction({
          heading: `${all.length}件をすべて完了にします`,
          text: '返答が完了した作業をすべて完了にして片付けます。会話も履歴も消えず、アーカイブからいつでも作業に戻せます。',
          ok: 'すべて完了にする',
        })) acceptAll(all);
      } }, icon('check', 's'), 'すべて完了にする'));
  };
  node._update(entry);
  return node;
}
