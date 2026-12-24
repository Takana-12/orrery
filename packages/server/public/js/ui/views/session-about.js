// "この作業": everything about one piece of work that is not its conversation, in one panel that comes in from the right.
// The screen itself shows icons only; here each thing has its name, and what can be done with the work is said in words.
import { act, moveWork, openPath } from '../../logic/actions.js';
import { learnt } from '../../logic/departures.js';
import { agoWord, clock, mb } from '../../logic/format.js';
import { missingOf, missingText } from '../../logic/schedules.js';
import { workspacesOf } from '../../logic/selectors.js';
import { store } from '../../logic/store.js';
import { placeMenu } from '../departures.js';
import { el, put } from '../dom.js';
import { icon } from '../icons.js';
import { go } from '../shell.js';
import { sentList } from './session-sent.js';
import { APPROVAL, EFFORT, GUARD, lampFor, PROVIDER, TASK_KIND, waitsForBackground, wordFor } from '../vocabulary.js';

const PR_STATE = { OPEN: 'オープン', MERGED: 'マージ済み', CLOSED: 'クローズ' };

/** The pull request this work is on: its number, opening it on GitHub. */
function prLink(pr) {
  const word = pr.draft && pr.state === 'OPEN' ? '下書き' : PR_STATE[pr.state] ?? pr.state;
  return el('a', { class: `pr pr-${(pr.draft && pr.state === 'OPEN' ? 'draft' : pr.state).toLowerCase()}`, href: pr.url, target: '_blank', rel: 'noopener noreferrer', title: `${pr.title}
${pr.url}` },
    icon('pr', 's'), `#${pr.number}`, word && el('span', { class: 'pr-state' }, word));
}

/**
 * The folder the work runs in, as a link: a click opens it in this computer's file manager at once (the server decides
 * how; a refusal comes back as a notice). A worktree that was cleared away is no longer there, so it stays plain text.
 */
function cwdLink(s) {
  if (!s.cwd || s.worktree?.removed) return el('span', { class: 'path', title: s.cwd }, s.cwd);
  const a = el('button', { type: 'button', class: 'path open-dir', title: `フォルダを開く
${s.cwd}`, 'aria-label': `作業中のフォルダを開く: ${s.cwd}` }, s.cwd);
  a.addEventListener('click', async () => {
    // Answer the press before the server does: a small bounce, and dimmed until the folder has been asked to open.
    a.classList.remove('pressed');
    void a.offsetWidth;
    a.classList.add('pressed', 'opening');
    try { await openPath(s.cwd, s.id); } finally { a.classList.remove('opening'); }
  });
  return a;
}

/** Put it away and go home. */
export function putAway(id) {
  act(id, 'archive');
  go('#/');
}

/** Esc closes the panel that is on screen (one listener for every work's screen ever drawn). */
let escape = null;
document.addEventListener('keydown', (e) => escape?.(e), true);

/**
 * Returns { button, update(model) }: the button that opens it, and what keeps it in step.
 * `showMessage(seq, still)`: bring one of the human's messages into view in the conversation (`still`: is it still
 * wanted?); resolves true when it is there.
 */
export function aboutPanel(id, screen, showMessage) {
  const facts = el('dl', { class: 's-meta' });
  const acts = el('div', { class: 'sa-acts' });
  const x = el('button', { type: 'button', class: 'quiet ib', title: '閉じる (Esc)', 'aria-label': '閉じる' }, icon('x', 's'));
  const back = el('button', { type: 'button', class: 'quiet ib sa-back', title: '「この作業」に戻る', 'aria-label': '「この作業」に戻る', hidden: true }, icon('back', 's'));
  const title = el('h2', {}, 'この作業');
  // The one page behind the panel's first: what the human said to this work. A message found leaves it open behind the
  // conversation, so the next press of the button comes back to the same place in the list.
  let wanted = 0;
  const sent = sentList(id, async (seq) => {
    const mine = ++wanted;
    if (await showMessage(seq, () => mine === wanted && shown())) hide();
  });
  sent.node.hidden = true;
  const node = el('aside', { class: 's-about', role: 'dialog', 'aria-label': 'この作業', tabindex: '-1', hidden: true }, el('div', { class: 'sa-head' }, back, title, x), facts, acts, sent.node);
  const inList = () => !sent.node.hidden;
  const page = (list) => {
    wanted++;
    sent.node.hidden = back.hidden = !list;
    facts.hidden = acts.hidden = list;
    title.textContent = list ? '送ったメッセージ' : 'この作業';
    node.setAttribute('aria-label', title.textContent);
    node.scrollTop = 0;
    sig = '';
    paint();
  };
  const button = el('button', { type: 'button', class: 'quiet ib about-btn', title: 'この作業の情報と操作', 'aria-label': 'この作業の情報と操作', 'aria-expanded': 'false' }, icon('sliders'));
  screen.append(node);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let model = null;
  let sig = '';
  let fresh = true;
  let listTop = 0;
  const shown = () => button.getAttribute('aria-expanded') === 'true';
  const hide = () => {
    if (!shown()) return;
    button.setAttribute('aria-expanded', 'false');
    listTop = node.scrollTop;
    if (node.contains(document.activeElement)) button.focus();
    node.classList.add('leaving');
    node.inert = true;
    const done = () => { if (!shown()) node.hidden = true; };
    if (reduced.matches) done();
    else setTimeout(done, 240);
  };
  /** Closed by the human: it opens at its first page again. */
  const close = () => { hide(); fresh = true; };
  const open = () => {
    button.setAttribute('aria-expanded', 'true');
    node.hidden = false;
    node.inert = false;
    node.classList.remove('leaving');
    sig = '';
    if (fresh) page(false);
    else { paint(); node.scrollTop = listTop; }
    fresh = false;
    node.focus({ preventScroll: true });
  };
  button.addEventListener('click', () => (shown() ? close() : open()));
  x.addEventListener('click', close);
  back.addEventListener('click', () => { page(false); acts.querySelector('.sent-open')?.focus({ preventScroll: true }); });
  escape = (e) => {
    if (!screen.isConnected) return void (escape = null);
    if (e.key !== 'Escape' || !shown() || document.querySelector('.menu, dialog[open]') || document.body.dataset.voice !== undefined) return;
    const a = document.activeElement;
    if (a && a !== document.body && !node.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  screen.addEventListener('pointerdown', (e) => { if (shown() && !node.contains(e.target) && !button.contains(e.target)) close(); }, true);

  const line = (name, ...value) => [el('dt', {}, name), el('dd', {}, value)];
  function paint() {
    if (!model || !shown()) return;
    const { s, busy, leftovers } = model;
    sent.update(s.transcriptRev); // read as the panel opens: its page is there at the press
    if (inList()) return;
    const res = s.resources;
    // Schedules this work handed over (application/schedules.ts intake), each opening its form.
    const made = (store.state.schedules ?? []).filter((y) => y.source?.sessionId === id).map((y) => ({ id: y.id, name: y.name || 'スクリプト', enabled: y.enabled, lack: missingText(missingOf(y)) }));
    const next = [JSON.stringify(made), wordFor(s), agoWord(s.lifecycleSince), s.lifecycle, s.completion, s.task?.kind, s.effort, s.model, s.provider, s.approvalMode, s.guarded, s.busyWith, s.awaitingBackground, (s.background ?? []).join('、'), s.live, s.archived, s.resumability, s.cwd, workspacesOf(s), JSON.stringify(s.worktree ?? null), JSON.stringify(s.pullRequest ?? null), res?.processCount, res && Math.round(res.workingSetBytes / 5e6), s.movable, store.moving.get(id), store.state.projects.length].join('|');
    if (next === sig) return;
    sig = next;
    // Drawn again while in use: the focus goes back to the same control.
    const at = [...node.querySelectorAll('button, a')].indexOf(document.activeElement);
    const off = !!s.busyWith || store.moving.has(id);
    const accepted = s.completion === 'accepted';
    const kind = TASK_KIND[s.task?.kind];
    const wide = (ic, label, title, onclick, cls = '') => el('button', { type: 'button', class: `quiet ${cls}`, title, disabled: off, onclick }, icon(ic, 's'), label);
    put(facts,
      line('状態', lampFor(s, 's'), `${wordFor(s)}（${agoWord(s.lifecycleSince)}から）`),
      s.resumability === 'unrecoverable' && line('再開', el('span', { class: 'red' }, '再開できません')),
      s.background?.length > 0 && line('裏の作業', s.background.join('、')),
      // What the work is (read from its replies, or chosen here): a click switches it, at once.
      kind && line('種類', el('button', { type: 'button', class: 'chip kind-tag', title: kind.tip, 'aria-label': `種類: ${kind.word}（押すと切り替え）`, onclick: () => act(id, 'kind', { kind: kind.next }) }, icon(kind.icon, 's'), kind.word)),
      line('ワークスペース', workspacesOf(s)),
      line('フォルダ', cwdLink(s)),
      s.worktree && line('ブランチ', el('span', { title: s.worktree.removed ? (s.worktree.keptBranch ? '作業用フォルダは片付け済み。変更はこのブランチに残っています' : '作業用フォルダは片付け済み') : `この作業専用のフォルダ（git worktree）。完了にするか片付けると自動で削除されます\n${s.worktree.path}` }, s.worktree.branch, s.worktree.removed ? '（片付け済み）' : '')),
      s.pullRequest && line('プルリクエスト', prLink(s.pullRequest)),
      made.map((y) => line('スケジュール', el('button', { type: 'button', class: 'chip', title: y.lack ? `オンにする前に設定するもの: ${y.lack}` : 'この作業が作ったスケジュール', onclick: () => { store.scheduleOpen = y.id; go('#/schedules'); } }, icon('clock', 's'), y.name, y.lack ? '（要設定）' : y.enabled ? '' : '（オフ）'))),
      line('AI', icon(s.provider in PROVIDER ? s.provider : 'agent', 's'), [PROVIDER[s.provider], s.model].filter(Boolean).join(' ')),
      s.effort && line('思考量', EFFORT[s.effort] ?? s.effort),
      // Steered from the phone: held to more than its own setting until that is taken off here (the phone cannot).
      line('承認', s.guarded ? el('button', { type: 'button', class: 'chip guard-tag', title: `スマホから指示した作業です。${GUARD[s.guarded].note}。押すと、いつもの承認の任せ方に戻します`, 'aria-label': `${GUARD[s.guarded].word}（押すと解除）`, onclick: () => confirm(`「${GUARD[s.guarded].word}」を解除します。以後の承認は、この作業のもとの任せ方に戻ります。`) && act(id, 'guard/end', {}) }, icon('shield', 's'), GUARD[s.guarded].word) : APPROVAL[s.approvalMode] ?? s.approvalMode),
      line('プロセス', el('span', { title: res ? `${res.scope}（${clock(new Date(res.sampledAt))}計測）` : '' }, !s.live ? 'なし' : res ? `${res.shared ? '共有 ' : ''}${res.processCount}個 ${mb(res.workingSetBytes)}` : '計測待ち')));
    put(acts,
      el('button', { type: 'button', class: 'quiet sent-open', onclick: () => { page(true); back.focus({ preventScroll: true }); } }, icon('message', 's'), '送ったメッセージ', icon('next', 's')),
      s.movable && !s.archived && !accepted && wide('folder', '別のワークスペースでやり直す', '場所が違ったとき: 止めて、別のワークスペースで同じ依頼をやり直します', (e) => placeMenu(e.currentTarget, async (to) => {
        const r = to !== s.projectId && await moveWork(id, to);
        if (!r) return;
        if (r.alias) learnt(to, r.alias);
        if (location.hash === `#/s/${id}`) go(`#/s/${r.sessionId}`);
      }, s.projectId), 'move-work'),
      s.archived && !accepted && wide('check', '完了にする', '片付けた作業を完了として扱います', () => act(id, 'accept')),
      waitsForBackground(s) && wide('done', '裏の作業を待たずに完了として扱う', 'いまの返答を完了として扱います', () => act(id, 'finish')),
      !busy && s.live && s.provider === 'claude' && wide('power', 'メモリを空ける', 'プロセスを終了します。会話は残り、次の指示で再開します', () => act(id, 'stop')),
      leftovers && wide('trash', `残ったプロセス${res.processCount}個を終了`, 'この作業が動かしたまま残したプロセスを終了します', () => confirm(`この作業が残した ${res.processCount} 個のプロセスを終了します。`) && act(id, 'cleanup'), 'danger'),
      !busy && !s.archived && !accepted && wide('archive', '完了にせず片付ける', '会話も履歴も消えず、いつでも戻せます', () => putAway(id)));
    if (at >= 0) (node.querySelectorAll('button, a')[at] ?? node).focus({ preventScroll: true });
  }
  return { button, update(m) { model = m; paint(); } };
}
