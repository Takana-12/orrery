// All the work, laid on each other as pages (deck.js), one kind at a time: the switch at the left of the bar says which, the
// magnifier at its right looks for work and begins new work (lens.js). Between the pages and the bar stands what belongs to the
// page in front: its request, to be answered here, and what can be done with it. All of it is within reach of the thumb.
import { ctx, finish, go, isNew, newId, pageHash, sentFor, stop, stopped, stopping } from '/context.js';
import { $, el, fault, fill, icon, iconButton, say } from '/dom.js';
import { stands, waitList } from '/asks.js';
import { sureAway, sureDrop } from '/confirm.js';
import { deck } from '/deck.js';
import { lens } from '/lens.js';
import { KINDS, dueOf, firstTab, inOrder, kindOf } from '/pages.js';
import { watch } from '/stage.js';
import { switcher } from '/tabs.js';
import { ago, busy, lampOf, lasting } from '/view.js';

let tab = null; // which kind is shown; kept while pages are looked at
const TABS = [
  { id: 'halt', icon: 'pause', word: '停止', none: '止まっている作業はありません' },
  { id: 'done', icon: 'done', word: '完了済み', none: '完了した作業はありません' },
  { id: 'run', icon: 'running', word: '実行中', none: '動いている作業はありません' },
];
const find = (id) => inOrder(ctx.rows).find((s) => s.id === id) ?? null;
let screen = null; // while all pages are shown

/** What follows from what is done to the pages. */
export const hooks = {
  open: (id) => go(pageHash(id)),
  all: () => go('#/'),
  turn: (id, by) => go(pageHash(id), by > 0 ? 'next' : 'back'),
  // Work that is going on is not ended by a stroke of the thumb: it is stopped first.
  can: (id) => !busy(find(id) ?? { state: 'running' }),
  stuck: (id) => !isNew(id) && screen?.stuck(id),
  async away(id) {
    const s = find(id);
    const sent = sentFor(id); // not at the PC: there is nothing to put away, only what was written
    if (!s || !(await (sent ? sureDrop(sent.body.text) : sureAway([s])))) return false;
    deck.up([id]);
    if (sent) ctx.outbox.drop(sent.id);
    else finish(s);
    ctx.draw();
    return true;
  },
  /** The pages of the same kind; one that is on no list lies in front of the kind that was shown. */
  around(id) {
    const list = ctx.rows[kindOf(ctx.rows, id) ?? tab ?? 'run'];
    return list.some((s) => s.id === id) ? list : [...list, { id, ...deck.sheet(id)?.now() }];
  },
  news: () => screen?.update(),
  cover: () => screen?.covers() ?? 0,
  name(s) {
    const lamp = lampOf(s);
    const when = !s.since || s.state === 'sending' ? '' : busy(s) ? lasting(s.since, ctx.now()) : ago(s.since, ctx.now());
    return { icon: lamp.icon, tone: lamp.tone, spin: !!lamp.spin, title: s.title ?? '読み込んでいます…', about: [lamp.short, s.project, s.state !== 'waiting_for_user' && when].filter(Boolean).join('・'), label: [s.title, lamp.word, s.project].filter(Boolean).join('、') };
  },
};

export function overview() {
  // Back from a page: it lies among those of its own kind.
  if (deck.paged) tab = kindOf(ctx.rows, deck.front) ?? tab;
  let laid = tab; // the kind that lies there now
  let how = {}; // what is special about the next change of the row
  let asked = null; // the page in front, when it waits for the human
  let about = null; // the page the board is about
  let turns = 0; // until then the board still says what it said about the one before
  let stuck = null; // it was thrown up, and is still going on
  let offers = 0; // for so long it is offered to stop it
  let wrongAt = null; // the page that was in front when something was told to have gone wrong

  /** Another kind is shown from now on. They lie side by side, as the switch says. */
  const turn = (to, more = {}) => {
    how = { ...more, side: Math.sign(KINDS.indexOf(to) - KINDS.indexOf(tab)) };
    tab = to;
  };

  const asks = el('div', { class: 'roll' });
  const waits = waitList(asks);
  const board = el('div', { class: 'panel glass thick', hidden: true }, asks);
  const wrong = fault('told');
  const says = el('div', { class: 'says small', role: 'status' });
  const undo = el('button', { type: 'button', class: 'glass', hidden: true, onclick: () => {
    const { all } = ctx.finished.notice ?? { all: [] };
    const last = all.at(-1);
    if (!last) return;
    deck.back(all.map((s) => s.id));
    turn(last.state === 'stopped' ? 'halt' : 'done', { to: last.id });
    ctx.finished.reopen(...all);
    ctx.draw();
  } }, icon('restore'), '元に戻す');
  const oldWord = el('span');
  const olds = el('button', { type: 'button', class: 'glass', hidden: true, onclick: async () => {
    const all = old();
    if (!(await sureAway(all))) return;
    deck.up(all.map((s) => s.id));
    finish(...all);
  } }, icon('archive'), oldWord);
  const away = iconButton('archive', 'アーカイブする', () => void deck.ask(deck.front), 'glass away not');
  const haltMark = el('span', { class: 'lamp' });
  const haltWord = el('span');
  const halt = el('button', { type: 'button', class: 'glass no', hidden: true, onclick: () => stop(deck.front) }, haltMark, haltWord);
  const foot = el('div', { class: 'foot', hidden: true }, undo, olds, says, halt);

  const tabs = switcher({ label: '作業の種類', list: TABS, onPick: pick });
  // What waits for an answer stands lowest: what comes and goes by itself does not move it away from under a finger.
  const box = lens({ told: [wrong.node, foot, board], tabs: tabs.node, beside: away, sent(e) {
    turn('run', { to: newId(e) });
    ctx.draw();
  } });

  const came = performance.now();
  function pick(id) {
    if (performance.now() - came < 350) return; // the second tap on what stood there before
    turn(id);
    ctx.fresh.clear(); // it is laid anew
    ctx.draw();
  }
  const old = () => ctx.rows.done.filter((s) => s.old);
  /** What is looked at stays where it is, also when it belongs elsewhere now, or has become work of another kind: it goes there when it is left. */
  function withFront(list) {
    const { front, order } = deck;
    const s = laid === tab && front && find(front);
    if (!s) return list;
    const before = order.slice(0, order.indexOf(front));
    const others = list.filter((x) => x.id !== s.id);
    const at = others.reduce((n, x, k) => (before.includes(x.id) ? k + 1 : n), 0);
    return [...others.slice(0, at), s, ...others.slice(at)];
  }

  const me = {
    name: 'home',
    arrive(way) {
      screen = me;
      deck.close({ away: way === 'away' });
    },
    leave() {
      screen = null;
      for (const t of [turns, offers]) clearTimeout(t);
      if (wrongAt) ctx.finished.notice = null;
      box.leave();
      watch(); // the keyboard has gone with it
      $('none').hidden = true;
      document.documentElement.classList.remove('empty');
    },
    stuck(id) {
      stuck = id;
      clearTimeout(offers);
      offers = setTimeout(() => ((stuck = null), me.update()), 6000);
      me.update();
    },
    update() {
      if (screen !== me) return;
      box.update();
      if (!ctx.home) return;
      const { home, outbox, rows } = ctx;
      tab ??= outbox.entries.some((e) => e.kind === 'start') ? 'run' : firstTab(home);
      ctx.order = inOrder(rows).map((s) => s.id);
      // The request in front is answered: the next one comes by itself.
      const next = asked && asked === deck.front && !how.to && !find(asked)?.items && rows.run.findLast((s) => s.items);
      if (next && tab === 'run') how = { to: next.id };
      const list = withFront(rows[tab]);
      // While something is written, nothing behind it moves.
      if (!box.open || list.map((s) => s.id).join() === deck.order.join()) {
        if (deck.fill(list, how)) laid = tab;
        how = {};
      }

      tabs.update(tab, {
        counts: Object.fromEntries(KINDS.map((k) => [k, rows[k].length])),
        due: dueOf(rows),
        spin: rows.run.some((s) => s.state === 'running') ? 'run' : null,
      });
      const none = $('none');
      none.hidden = !!list.length;
      say(none, TABS.find((t) => t.id === tab).none);
      document.documentElement.classList.toggle('empty', !list.length);

      // What belongs to the page in front.
      const front = find(deck.front);
      // What has not reached the PC; also what waits for the line to come back.
      const mine = front ? outbox.entries.filter((e) => stands(e) && (newId(e) === front.id || (e.kind === 'send' && e.about === front.id))) : [];
      const items = front?.items ?? [];
      asked = items.length ? front.id : null;
      about ??= deck.front;
      if (about !== deck.front && !turns) {
        // What it said goes out of sight with the page it was about; then it can say something else.
        turns = setTimeout(() => {
          turns = 0;
          about = deck.front;
          me.update();
        }, board.hidden ? 0 : 130);
      }
      if (!turns) {
        waits([...mine, ...items]);
        board.hidden = !mine.length && !items.length;
      }
      // That something went wrong is told until the human goes on from there.
      if (!ctx.finished.told?.error) wrongAt = null;
      else if ((wrongAt ??= deck.front) !== deck.front) ctx.finished.notice = wrongAt = null;
      const { told } = ctx.finished;
      undo.hidden = !told || !!told.error;
      const olds_ = front?.old && !told ? old().length : 0;
      olds.hidden = olds_ < 2;
      say(oldWord, `以前の${olds_}件`);
      olds.setAttribute('aria-label', `以前の作業${olds_}件をまとめてアーカイブする`);
      const more = { halt: home.stoppedMore, done: home.doneMore, run: 0 }[tab];
      const lost = told?.error && `${told.all.length > 1 ? `${told.all.length}件` : told.all[0].title}：${told.error}`;
      // It was thrown up while it goes on: that is stopped first. How that goes is said until it has come to rest.
      const going = !front || busy(front);
      if (!going) stopped(front.id);
      const end = front && going && !items.length && !isNew(front.id) ? stopping(front.id) : {};
      halt.hidden = !(end.going || end.error || (end.word && stuck === front.id));
      if (end.word && haltWord.textContent !== end.word) (fill(haltMark, icon(end.going ? 'running' : 'stop', end.going ? 'spin' : '')), (haltWord.textContent = end.word));
      halt.disabled = !!end.going;
      wrong.say(lost || end.error);
      const text = more && list[0]?.id === deck.front && !told ? `ほか${more}件はPCで見られます` : '';
      say(says, text);
      away.classList.toggle('not', going || isNew(front.id));
      foot.hidden = [undo, olds, halt].every((n) => n.hidden) && !text;
      deck.covered();
    },
    /** So much of the screen lies under what waits for the human. */
    covers: () => (board.hidden ? 0 : $('bar').offsetHeight - board.offsetTop),
  };
  return me;
}
