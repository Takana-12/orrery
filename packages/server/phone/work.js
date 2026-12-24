// The bar of one page is one box: the way to all pages (left), the words to go on with the work, and stop or put away (right).
// Pushed up or sideways, it moves the page (deck.js). What is on the page is sheet.js.
import { ctx, finish, go, isNew, sentFor, stop, stopped, stopping } from '/context.js';
import { $, el, fill, iconButton, keepsKeyboard } from '/dom.js';
import { composer } from '/composer.js';
import { sureAway } from '/confirm.js';
import { deck } from '/deck.js';
import { dueOf, inOrder, steady } from '/pages.js';
import { sheetOf } from '/sheet.js';
import { afterPress } from '/stage.js';
import { DUE, STRICT_NOTE } from '/view.js';

export function workScreen(id) {
  const made = isNew(id); // the PC has not got it yet: there is nothing to say to it, and nothing to stop
  const sheet = sheetOf(id);
  const now = () => sheet.now();

  const down = iconButton('down', '新しいところへ', () => sheet.toEnd(), 'todown glass');
  down.append(el('i', { class: 'dot' }));
  down.hidden = true;
  const hint = el('div', { class: 'note glass still', hidden: true });
  const all = iconButton('pages', '一覧', () => go('#/'), 'pages');
  all.dataset.end = 'left';
  all.append(el('i', { class: 'dot' }));
  const done = async () => {
    const s = { ...now(), unread: false };
    if (sheet.work?.archived) {
      ctx.finished.reopen(s);
      return go('#/');
    }
    if (!(await sureAway([s]))) return;
    finish(s);
    go('#/', 'away');
  };
  const cannot = el('div', { class: 'cannot small', hidden: true }, 'Codexの作業への指示はPCから');
  const c = composer({
    box: `say:${id}`,
    left: all,
    beside: cannot,
    placeholder: '続きを頼む',
    onSend: ({ text, files, items, lost }) => {
      ctx.outbox.add({ items, lost, kind: 'send', path: `/p/work/${id}/send`, body: { text, ...(files.length ? { files } : {}) }, about: id });
      // What was just said stands at the end of the page.
      if (me.shown()) requestAnimationFrame(() => me.shown() && sheet.toEnd());
    },
    idle: () => {
      const { work } = sheet;
      if (made || !now() || sheet.gone) return null;
      if (sheet.busy) {
        const { word, going } = stopping(id);
        return going ? { icon: 'running', label: word, busy: true, cls: 'spin' } : { icon: 'stop', label: word, act: () => stop(id), cls: 'no' };
      }
      return work ? { icon: work.archived ? 'restore' : 'archive', label: work.archived ? 'アーカイブから戻す' : 'アーカイブする', act: done } : null;
    },
  });
  c.field.dataset.end = 'right';
  const row = el('div', { class: 'row' }, c.field);
  const bar = $('bar');
  bar.className = 'bar work';
  fill(bar, down, hint, c.above, row);
  bar.hidden = false;
  deck.handle(row);

  /** Said from when the box is taken up, when it matters: not with the first letter, that would move everything once more. */
  function hinted() {
    const { work } = sheet;
    const about = !!work?.canSend && (c.filled() || document.activeElement === c.text);
    hint.textContent = !about ? '' : sheet.busy ? '今の作業が終わってから届きます' : ctx.home?.strict && !work.guarded ? STRICT_NOTE : '';
    hint.hidden = !hint.textContent;
  }
  const me = {
    name: 'work',
    shown: () => true,
    arrive() {
      sheet.onMore = (is, stuck) => {
        down.hidden = !is;
        down.dataset.due = stuck ? 'acc' : '';
        down.setAttribute('aria-label', stuck ? '届いていない指示へ' : '新しいところへ');
      };
      sheet.onLoad = () => me.shown() && me.update();
      deck.open(id);
    },
    leave: () => sheet.leave(),
    reload: () => void sheet.load(),
    update() {
      // Given up, or from an earlier visit: there is no such page.
      if (made && !sentFor(id)) return queueMicrotask(() => me.shown() && go('#/'));
      const whole = inOrder(ctx.rows);
      const known = new Map(whole.map((s) => [s.id, s]));
      if (!known.has(id)) known.set(id, { ...now(), id }); // put away, or too old for the list: read all the same
      ctx.order = steady(ctx.order, [...known.keys()]);
      deck.fill(ctx.order.map((x) => known.get(x)));
      const due = Object.values(dueOf(ctx.rows, id)).find(Boolean) ?? '';
      all.dataset.due = due;
      all.setAttribute('aria-label', `一覧（${[`${whole.length}件`, DUE[due]].filter(Boolean).join('、')}）`);
      if (!sheet.busy) stopped(id);
      const toPc = !sheet.gone && (sheet.work ? !sheet.work.canSend : now()?.provider === 'codex');
      const silent = made || !!sheet.gone;
      c.text.hidden = c.add.hidden = silent || toPc;
      cannot.hidden = !toPc || silent;
      c.field.classList.toggle('bare', silent); // only the way back is left
      c.update();
      hinted();
    },
  };
  // The page is not drawn for a letter: nothing on it changes.
  for (const kind of ['input', 'focus']) c.text.addEventListener(kind, hinted);
  c.text.addEventListener('blur', () => afterPress(hinted));
  keepsKeyboard(down, c.text);
  return me;
}
