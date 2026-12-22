// Inbox: what the home screen's panel shows for one thing that waits for the human, or for work that is still going
// (logic/orbits.js decides which things those are). Each carries the actions that make sense for it, so nothing has to be opened just to answer,
// reply, finish, stop or put away.
import { act } from '../../logic/actions.js';
import { ago, agoWord } from '../../logic/format.js';
import { store } from '../../logic/store.js';
import { el, sync } from '../dom.js';
import { icon } from '../icons.js';
import { replyBox } from '../reply-box.js';
import { go } from '../shell.js';
import { checksBox, checksSig, doneButton, evidenceLine, stepsBox, stepsSig, workspaceTag } from '../task-parts.js';
import { ticket, ticketSig } from '../ticket.js';
import { doneList } from './done-list.js';
import { lampFor, nowLine, wordFor } from '../vocabulary.js';
import { plainText } from '../../logic/markdown.js';
import { excerpt } from '../../logic/text.js';
import { fullStamp } from '../../logic/format.js';

/** One piece of work as a row: what it is, what state it is in, and what can be done about it right here. */
function workRow(s, { text, actions = [], oneLine = false }) {
  return el('div', { class: 'result work', 'data-work': s.id },
    lampFor(s),
    el('button', { class: 'quiet t', title: `${wordFor(s)}。開く`, onclick: () => go(`#/s/${s.id}`) }, s.unread && el('span', { class: 'new-dot', title: '結果をまだ見ていません' }), s.taskTitle, workspaceTag(s)),
    el('span', { class: 'do' },
      el('span', { class: 'age', title: wordFor(s) }, agoWord(s.lifecycleSince ?? s.updatedAt)),
      actions),
    text && el('span', oneLine ? { class: 'x one', title: text } : { class: 'x' }, text),
    store.errors.has(s.id) && el('span', { class: 'x err', role: 'alert' }, store.errors.get(s.id)));
}
const rowSig = (s) => [s.lifecycle, s.completion, s.taskTitle, s.projectName, s.extraProjectNames?.join('・'), s.model, s.effort, s.unread, s.lastText, s.error, JSON.stringify(s.usageResume ?? null), s.busyWith, s.queuePosition, nowLine(s), store.errors.get(s.id), ago(s.lifecycleSince ?? s.updatedAt)].join('|');

const problemRow = (s) => workRow(s, {
  text: s.usageResume ? (s.usageResume.resetsAt === null ? '利用枠の復活待ち。復活時刻を確認でき次第、自動再開を予約します。' : `利用枠の復活待ち。${fullStamp(s.usageResume.resetsAt + 60_000)}ごろに自動再開します。`)
    : s.error ? `エラー: ${s.error}` : s.lifecycle === 'interrupted' ? '途中で止まりました。続きを指示するか、片付けられます。' : '状況が分かりません。開いて確認してください。',
  actions: [doneButton(s), el('button', { title: '片付ける（会話も履歴も消えず、いつでも戻せます）', onclick: () => act(s.id, 'archive') }, icon('archive', 's'), '片付ける')],
});

const finishedRow = (s) => workRow(s, {
  // A two-line preview: the reply's words without its Markdown marks.
  text: plainText(s.lastText ?? ''),
  actions: [doneButton(s)],
});

/**
 * A finished report (research: the reply itself is what was asked for). The opening of the reply, as it was written,
 * then 続きを読む, which opens the work at the reply's start. Nothing is read out of it for the human.
 */
function reportRow(s) {
  const open = () => go(`#/s/${s.id}`);
  const { text, more } = excerpt(plainText(s.lastText ?? ''));
  return el('div', { class: 'result work report', 'data-work': s.id },
    lampFor(s),
    el('button', { class: 'quiet t', title: `${wordFor(s)}。開く`, onclick: open }, s.unread && el('span', { class: 'new-dot', title: '結果をまだ見ていません' }), s.taskTitle, workspaceTag(s)),
    el('span', { class: 'do' }, el('span', { class: 'age', title: wordFor(s) }, agoWord(s.lifecycleSince ?? s.updatedAt)), doneButton(s)),
    el('p', { class: 'x excerpt', title: 'クリックで続きを読む', onclick: () => { if (!getSelection()?.toString()) open(); } }, more ? `${text}…` : text),
    el('div', { class: 'report-acts' },
      el('button', { class: 'primary', 'data-autofocus': '', onclick: open }, '続きを読む', icon('next', 's'))),
    store.errors.has(s.id) && el('span', { class: 'x err', role: 'alert' }, store.errors.get(s.id)));
}

const waitingRow = (s) => workRow(s, {
  text: 'エージェントがあなたの操作を待っています。開いて確認してください。',
  actions: [
    el('button', { disabled: !!s.busyWith, onclick: () => act(s.id, 'interrupt') }, icon('stop', 's'), '中断'),
    doneButton(s),
  ],
});

/** Work still going (a point on an orbit): what it is doing now, and a way to stop it or take it out of the queue. */
const goingRow = (s) => workRow(s, {
  text: nowLine(s),
  oneLine: true,
  actions: [el('button', { disabled: !!s.busyWith, onclick: () => act(s.id, 'interrupt') }, icon('stop', 's'), s.lifecycle === 'queued' ? '取り消す' : '中断')],
});

const verdictRow = (s) => el('div', { class: 'result verdict-row' },
  lampFor(s),
  el('button', { class: 'quiet t', onclick: () => go(`#/s/${s.id}`) }, s.taskTitle, workspaceTag(s)),
  s.completion === 'candidate'
    ? doneButton(s, 'primary')
    : el('span', { class: 'do' }, doneButton(s)),
  el('span', { class: 'x' }, evidenceLine(s)),
  store.errors.has(s.id) && el('span', { class: 'x err' }, store.errors.get(s.id)));
const vSig = (s) => [s.completion, s.taskTitle, s.projectName, s.task?.validation?.at, store.errors.get(s.id)].join('|');

/**
 * One piece of work that is the human's to take up: what `row` says of it, and under that the box to answer it in, the
 * same one as on its own screen. The row is redrawn as the work changes; the box stays, with what is being written or
 * spoken into it.
 */
function withReply(row, sig, { focus = true } = {}) {
  const lost = (s) => s.resumability === 'unrecoverable'; // nothing can be sent to it any more
  return {
    build(e) {
      const about = el('div', { class: 'about-work' });
      const box = lost(e.s) ? null : replyBox(e.s);
      if (focus) box?.text.setAttribute('data-autofocus', '');
      const node = el('div', { class: 'to-answer' }, about, box && [box.held, box.tray, box.err, box.card]);
      node._update = ({ s }) => {
        sync(about, [s], (x) => x.id, sig, row);
        box?.set(s);
      };
      node._update(e);
      return node;
    },
    sig: (e) => String(lost(e.s)),
  };
}

/** What one orbit entry (logic/orbits.js) is drawn as, and the signature that says when to draw it again. */
const VIEWS = {
  ask: { build: (e) => ticket(e.item), sig: (e) => ticketSig(e.item) },
  waiting: withReply(waitingRow, rowSig),
  look: { build: (e) => checksBox(e.g), sig: (e) => checksSig(e.g) },
  steps: withReply((s) => stepsBox(s, { titled: true }), stepsSig, { focus: false }), // the steps come first
  fix: withReply(verdictRow, vSig),
  candidate: withReply(verdictRow, vSig),
  problem: withReply(problemRow, rowSig),
  finished: withReply(finishedRow, rowSig),
  report: withReply(reportRow, rowSig, { focus: false }), // reading on comes first
  done: { build: doneList, sig: () => '' }, // keeps itself in step (_update)
  running: { build: (e) => goingRow(e.s), sig: (e) => rowSig(e.s) },
  queued: { build: (e) => goingRow(e.s), sig: (e) => rowSig(e.s) },
};
export const entryNode = (e) => VIEWS[e.kind].build(e);
export const entrySig = (e) => `${e.kind}|${VIEWS[e.kind].sig(e)}`;
