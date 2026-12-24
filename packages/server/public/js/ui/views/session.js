// One piece of work: its conversation, what it is waiting for, and the box to say more.
import { act, confirmSent, loadTranscript, markSeen } from '../../logic/actions.js';
import { isRow, wantSession } from '../../logic/archive.js';
import { ago, agoWord, clock } from '../../logic/format.js';
import { sessionModel } from '../../logic/selectors.js';
import { store } from '../../logic/store.js';
import { toolSummary } from '../../logic/text.js';
import { copyButton } from '../copy-button.js';
import { $, el, put, sync } from '../dom.js';
import { icon } from '../icons.js';
import { replyBox } from '../reply-box.js';
import { sessionName } from '../session-name.js';
import { aboutPanel, putAway } from './session-about.js';
import { go, render, ui } from '../shell.js';
import { finishWork, richText, stepsBox, verdictNodes } from '../task-parts.js';
import { ticket, ticketSig } from '../ticket.js';
import { BUSY_WORD, STATE, lamp, lampFor, nowLine, waitsForBackground, wordFor } from '../vocabulary.js';

const toolNode = (e) => {
  const { glyph, line, more } = toolSummary(e.text);
  return el('div', { class: 'msg tool' }, icon(glyph, 's'), more ? el('details', {}, el('summary', {}, line), el('pre', {}, more)) : el('div', { class: 'text' }, line));
};
function messageNode(e, sessionId) {
  // What the agent wrote can be taken away as it was written (Markdown), with one press next to its time.
  const reply = e.role === 'assistant';
  return el('div', { class: `msg ${e.role}`, 'data-seq': e.role === 'user' ? e.seq : null }, e.role === 'system' && icon('info', 's'), el('div', {},
    reply ? el('div', { class: 'text rich' }, richText(e.text, sessionId)) : el('div', { class: 'text' }, e.text),
    el('div', { class: 'when' }, clock(e.at), reply && copyButton(() => e.text, '返答をMarkdownでコピー', 'msg-copy'))));
}
/**
 * What the agent did between two things it said: one quiet line with how many, opened to see each. The lines inside are
 * made when it is opened (a long record has thousands).
 */
function didNode() {
  const all = [];
  const count = el('span', {});
  const list = el('div', { class: 'did-list' });
  const node = el('details', { class: 'did' }, el('summary', {}, icon('terminal', 's'), count), list);
  let n = 0;
  node._add = (e) => {
    all.push(e);
    if (!/^[✔✖] /.test(e.text)) n++; // what a call returned is not another one
    count.textContent = Math.max(1, n);
    node.firstChild.title = `エージェントがしたこと ${Math.max(1, n)}件`;
    if (node.open) list.append(toolNode(e));
  };
  node.addEventListener('toggle', () => { list.replaceChildren(...(node.open ? all.map(toolNode) : [])); });
  return node;
}
/** The record's entries as nodes. `last`: the node they come after; what the agent goes on doing joins its line. */
function recordNodes(entries, sessionId, last = null) {
  const out = [];
  for (const e of entries) {
    if (e.role !== 'tool') { out.push((last = messageNode(e, sessionId))); continue; }
    if (!last?._add) out.push((last = didNode()));
    last._add(e);
  }
  return out;
}
/**
 * While the work waits for the human's own steps, the screen shows either those steps or the record, never both:
 * a long list of steps would otherwise leave the record a sliver. The steps come first; the choice is kept per work.
 */
const stepsShown = new Map();

export function sessionView(id) {
  // Put-away work is not at hand: it is read when its screen is opened (logic/archive.js).
  const known = wantSession(id);
  const s0 = store.state.sessions.find((x) => x.id === id);
  if (known !== 'here' || !s0) {
    $('main').replaceChildren(el('div', { class: 'pad' }, known === 'reading' ? el('div', { class: 'note' }, icon('running', 's spin'), ' 読み込んでいます…') : [el('h1', {}, 'この作業は見つかりません'), el('button', { onclick: () => go('#/') }, icon('back', 's'), 'ホームに戻る')]));
    // Right after starting, the first store.state push may not include the session yet: this key never matches,
    // so the screen is rebuilt on the next push instead of staying on "not found".
    return { key: 'missing', update() {} };
  }
  const name = sessionName(id);
  const stateEl = el('span', { class: 's-state' });
  const acts = el('div', { class: 's-acts' });
  const err = el('div', { class: 'err', role: 'alert' });
  const verdict = el('div', { class: 'verdict' });
  const log = el('div', { class: 'inner' }, el('div', { class: 'note' }, '記録を読み込んでいます…'));
  const earlier = el('button', { class: 'quiet', hidden: true }, '以前の記録を読み込む');
  const jump = el('div', { class: 's-jump', hidden: true }, el('button', { class: 'ib', title: '新しい記録へ', 'aria-label': '新しい記録へ', onclick: () => { body.scrollTop = body.scrollHeight; } }, icon('down')));
  // Messages sent from here that the record does not show yet: on screen from the moment they are sent.
  const outbox = el('div', { class: 'inner outbox' });
  // What the agent is doing this moment, at the end of the record.
  const doingNow = el('div', { class: 'inner doing-now', hidden: true });
  // What the work is waiting for sits right under the record and scrolls with it, so a long question never leaves
  // the record a sliver of the screen.
  const pending = el('div', { class: 'inner pending' });
  const body = el('div', { class: 's-body' }, el('div', { class: 'inner' }, earlier), log, outbox, doingNow, pending, jump);
  const box = replyBox(s0, { around: (send) => {
    if (stepsShown.get(id) !== false) showSteps(false); // what was just said is in the record
    const sent = send();
    body.scrollTop = body.scrollHeight;
    return sent;
  } });
  const stepsSlot = el('div', { class: 'steps-slot' }); // the switch between the steps and the record sits on the composer's top right
  const footInner = el('div', { class: 'inner' }, box.held, box.tray, stepsSlot, box.err, box.card);
  const foot = el('div', { class: 's-foot' }, footInner);
  const screen = el('div', { class: 'session' });
  $('main').replaceChildren(screen);
  put(screen,
    el('header', { class: 's-head' },
      el('div', { class: 's-title' }, name.node, stateEl, acts),
      verdict, err),
    body, foot);
  const about = aboutPanel(id, screen, showMessage);
  const showSteps = (yes) => {
    stepsShown.set(id, yes);
    headSig = '';
    render();
    if (!yes) requestAnimationFrame(() => { body.scrollTop = body.scrollHeight; jump.hidden = true; });
  };

  let firstSeq = null;
  let lastSeq = 0;
  let rev = -1;
  let loading = false;
  let ready = null; // the first reading of the record
  const atBottom = () => body.scrollHeight - body.scrollTop - body.clientHeight < 60;
  body.addEventListener('scroll', () => { if (atBottom()) jump.hidden = true; });

  async function load(initial) {
    if (loading) return;
    loading = true;
    const r = await loadTranscript(id, initial ? {} : { after: lastSeq });
    loading = false;
    if (r.status !== 200 || !r.body.entries.length) {
      if (initial) log.replaceChildren(el('div', { class: 'note' }, r.status === 200 ? 'まだ記録がありません。' : '記録を読み込めませんでした。'));
      return;
    }
    const stick = initial || atBottom();
    if (initial) {
      log.replaceChildren();
      firstSeq = r.body.entries[0].seq;
      earlier.hidden = r.body.entries.length < 200;
    }
    if (!initial && !firstSeq) { log.replaceChildren(); firstSeq = r.body.entries[0].seq; } // the first entries of a record that was empty
    const nodes = recordNodes(r.body.entries, id, log.lastElementChild);
    log.append(...nodes);
    const reply = nodes.findLast((n) => n.classList.contains('assistant')); // the last reply the agent wrote, as drawn
    lastSeq = r.body.entries.at(-1).seq;
    // The record now shows what was sent from here: its provisional copy has done its job.
    if (!initial) confirmSent(id, r.body.entries.filter((e) => e.role === 'user').length);
    // A finished report is opened where its reply begins (that is what was asked for), not at its end.
    const s = store.state.sessions.find((x) => x.id === id);
    if (initial && reply && s?.task?.kind === 'report' && s.lifecycle === 'turn_finished') {
      body.scrollTop += reply.getBoundingClientRect().top - body.getBoundingClientRect().top - 12;
      jump.hidden = atBottom();
    } else if (stick) body.scrollTop = body.scrollHeight;
    else jump.hidden = false;
  }
  /** One more page of the record before what is shown. True when there was one. One at a time, whoever asks. */
  let reading = null;
  const older = () => (reading ??= readOlder().finally(() => { reading = null; }));
  async function readOlder() {
    const r = await loadTranscript(id, { before: firstSeq });
    if (r.status !== 200) return false;
    if (!r.body.entries.length) { earlier.hidden = true; return false; }
    const h = body.scrollHeight;
    log.prepend(...recordNodes(r.body.entries, id));
    firstSeq = r.body.entries[0].seq;
    earlier.hidden = r.body.entries.length < 200;
    body.scrollTop += body.scrollHeight - h;
    return true;
  }
  earlier.addEventListener('click', older);

  /** Bring one of the human's messages into view, reading back as far as it stands, and mark it for a moment. */
  async function showMessage(seq, still) {
    const find = () => log.querySelector(`.msg.user[data-seq="${seq}"]`);
    await ready;
    if (seq > lastSeq) await load(false);
    while (!find() && still() && firstSeq !== null && seq < firstSeq && await older());
    if (!still() || !screen.isConnected) return false;
    const node = find();
    if (!node) return void store.notice('会話のその場所を読み込めませんでした。もう一度押してください');
    if (screen.classList.contains('steps-mode')) { stepsShown.set(id, false); headSig = ''; render(); } // the record is behind the steps
    body.scrollTop += node.getBoundingClientRect().top - body.getBoundingClientRect().top - 24;
    jump.hidden = atBottom();
    node.classList.remove('found');
    void node.offsetWidth; // again, if it is still marked
    node.classList.add('found');
    node.addEventListener('animationend', () => node.classList.remove('found'), { once: true });
    return true;
  }

  if (ui.focusComposer) { ui.focusComposer = false; box.text.focus(); }
  let headSig = '';
  return {
    key: `s:${id}`,
    update() {
      wantSession(id);
      const model = sessionModel(store.state, id);
      if (!model || isRow(model.s)) return;
      const { s, busy, mine } = model;
      box.set(s);
      if (s.unread && document.visibilityState === 'visible') markSeen(id);
      const def = STATE[s.lifecycle] ?? STATE.unknown;
      const waitsBg = waitsForBackground(s);
      const mineOut = store.outbox.get(id) ?? [];
      sync(outbox, mineOut, (m) => m.id, (m) => `${m.sent}`, (m) =>
        el('div', { class: 'msg user unsent' }, el('div', {}, el('div', { class: 'text' }, m.text), el('div', { class: 'when' }, icon(m.sent ? 'clock' : 'running', m.sent ? 's' : 's spin'), m.sent ? ' 送信済み（エージェントの開始待ち）' : ' 送信中'))));
      if (s.completion !== 'human_steps') stepsShown.delete(id); // the next list of steps is shown first again
      about.update(model);
      const running = s.lifecycle === 'running' && !waitsBg;
      // Its own last words stand right above already: then only the turning sign.
      const line = running ? nowLine(s) ?? '' : null;
      const now = line && !(s.lastText ?? '').startsWith(line.replace(/…$/, '')) ? line : line === null ? null : '';
      doingNow.hidden = now === null;
      if (now !== null && doingNow.dataset.now !== now) { doingNow.dataset.now = now; const follow = atBottom(); put(doingNow, icon('running', 's spin'), now && el('span', { title: now }, now)); if (follow) body.scrollTop = body.scrollHeight; }
      const sig = [s.lifecycle, s.completion, s.task?.kind, s.taskTitle, s.deferredMessage, s.busyWith, s.awaitingBackground, JSON.stringify(s.usageResume ?? null), (s.background ?? []).join('、'), JSON.stringify(s.task?.humanSteps ?? null), stepsShown.get(id), store.everyStep.has(id), s.queuePosition, s.task?.validating, s.task?.validation?.at, s.task?.fixRounds, s.live, s.archived, s.resumability, s.error, store.moving.get(id), store.errors.get(id), ago(s.lifecycleSince)].join('|');
      if (sig !== headSig) {
        headSig = sig;
        name.set(s.taskTitle);
        document.title = `${s.taskTitle} — Orrery`;
        const doing = store.moving.has(id) ? `${store.moving.get(id)} へ移しています` : s.busyWith && BUSY_WORD[s.busyWith];
        const word = doing || (waitsBg ? wordFor(s) : s.lifecycle === 'queued' && s.queuePosition ? `順番待ち ${s.queuePosition}番目` : def.word);
        put(stateEl, doing ? icon('running', 'spin') : waitsBg ? lampFor(s) : lamp(s.lifecycle),
          // What was just asked for, and a state that is easy to mistake for "finished", are spelled out.
          doing || waitsBg ? el('span', { class: 'note' }, word) : el('span', { class: 'sr-only' }, word));
        stateEl.title = `${word}（${agoWord(s.lifecycleSince)}から）`;
        // Only what can be done with it now, as icons; everything else is in the panel, in words.
        const off = !!s.busyWith || store.moving.has(id);
        const ib = (ic, label, onclick, cls = 'quiet ib') => el('button', { type: 'button', class: cls, title: label, 'aria-label': label, onclick, disabled: off }, icon(ic));
        const accepted = s.completion === 'accepted';
        put(acts,
          busy && ib('stop', s.lifecycle === 'queued' ? '取り消す' : '中断する', () => act(id, 'interrupt')),
          about.button,
          // Calling it done is the human's call at any point; an agent still on it is stopped first (after asking).
          // Finishing the last human step accepts the task but leaves it here: it still needs a way to be put away.
          // Accepted work says so under the title, with the button that takes it back in words.
          s.archived ? !accepted && ib('restore', '作業に戻す', () => act(id, 'unarchive'), 'ib done-btn')
            : accepted ? ib('archive', '片付ける（会話も履歴も消えず、いつでも戻せます）', () => putAway(id), 'primary ib done-btn')
              : ib('check', '完了にして片付ける（いつでも戻せます）', async () => { if (await finishWork(s)) go('#/'); }, `ib done-btn ${busy ? 'quiet' : 'primary'}`));
        err.textContent = store.errors.get(id) ?? s.error ?? '';
        const steps = s.completion === 'human_steps' ? s.task?.humanSteps ?? [] : [];
        const stepsMode = steps.length > 0 && stepsShown.get(id) !== false;
        screen.classList.toggle('steps-mode', stepsMode);
        // The record is hidden while the steps are shown: what the work waits for then stays above the composer.
        if (stepsMode) { if (pending.parentNode !== footInner) footInner.prepend(pending); }
        else if (pending.parentNode !== body) body.insertBefore(pending, jump);
        const toggle = (yes, label) => el('button', { class: 'quiet steps-toggle', onclick: () => showSteps(yes) }, icon(yes ? 'user' : 'terminal', 's'), label);
        put(stepsSlot, steps.length > 0 && (stepsMode ? toggle(false, 'これまでの経過を見る') : toggle(true, '作業を表示する')));
        if (stepsMode) put(verdict, stepsBox(s, { titled: false }));
        else if (steps.length) {
          const left = steps.filter((x) => !x.done).length;
          put(verdict, el('div', { class: 'verdict-line' }, icon('user', 'amber'), el('strong', {}, 'あなたの作業'), el('span', { class: 'note' }, `残り${left}件`)));
        } else put(verdict, verdictNodes(s));
      }
      const known = new Set([...pending.children].map((n) => n.dataset.key));
      const stick = atBottom();
      sync(pending, mine, (i) => i.id, ticketSig, (i) => ticket(i, { linkToSession: false }));
      // A request that just arrived is brought into view if the record was followed to its end; otherwise the arrow shows it is there.
      if (mine.some((i) => !known.has(String(i.id)))) {
        if (stick) body.scrollTop = body.scrollHeight;
        else jump.hidden = false;
      }
      if (rev < 0) { rev = s.transcriptRev; ready = load(true); }
      else if (s.transcriptRev !== rev) { rev = s.transcriptRev; load(false); }
    },
  };
}
