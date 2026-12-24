// How the work is going: what the agent says on the way, and what it does between, as on the PC's screen. Its words are
// read as they are; what it did is one quiet line with a number, opened to see each, and each opened to see all of it.
import { el, fill, icon, markdown } from '/dom.js';
import { ctx } from '/context.js';
import { ask } from '/link.js';
import { calls, clock, scenes } from '/view.js';

const GLYPH = { call: 'terminal', ok: 'check', failed: 'x' };
const chosen = new Map(); // "work:request" -> whether the human wants its story open; until they say, its state decides

function stepRow(id, e) {
  const line = [icon(GLYPH[e.kind], e.kind === 'failed' ? 'red' : ''), el('span', {}, e.line || '（出力なし）')];
  if (!e.more) return el('div', { class: 'step' }, line);
  const box = el('pre');
  const d = el('details', { class: 'step' }, el('summary', {}, line), box);
  let read = false;
  d.addEventListener('toggle', async () => {
    if (!d.open || read) return;
    read = true;
    box.textContent = '読み込んでいます…';
    const r = await ask(`/p/work/${id}/story/${e.seq}`);
    read = r.status === 200;
    box.textContent = read ? r.body.text : r.status === 404 ? 'この記録は残っていません' : '読めませんでした。もう一度開いてください';
  });
  return d;
}

/** What was done between two things that were said. Its rows are made when it is opened, and join it as they come. */
function didNode(id) {
  let steps = [];
  const count = el('span');
  const list = el('div');
  const node = el('details', { class: 'did' }, el('summary', {}, icon('terminal'), count), list);
  const rows = () => list.append(...steps.slice(list.children.length).map((e) => stepRow(id, e)));
  node.addEventListener('toggle', () => node.open && rows());
  node.grow = (all) => {
    steps = all;
    const n = Math.max(1, calls(steps));
    count.textContent = String(n);
    node.firstChild.setAttribute('aria-label', `エージェントがしたこと ${n}件`);
    if (node.open) rows();
  };
  return node;
}

/** `onEarlier`: read what came before; answers whether it could. */
export function storyView(id, onEarlier) {
  const nodes = new Map(); // first entry -> what is drawn for it
  const count = el('span');
  const list = el('div', { class: 'tale' });
  const earlier = el('button', { type: 'button', class: 'text', hidden: true });
  const fold = el('details', { class: 'story', hidden: true }, el('summary', {}, icon('plan'), count, icon('down')), earlier, list);
  const now = el('div', { class: 'now-doing', hidden: true });
  const node = el('div', {}, fold, now);
  let key = null;
  let doing = null;

  earlier.textContent = '以前の経過を読む';
  earlier.addEventListener('click', async () => {
    earlier.disabled = true;
    earlier.textContent = '読み込んでいます…';
    const ok = await onEarlier();
    earlier.disabled = false;
    earlier.textContent = ok ? '以前の経過を読む' : '読めませんでした。もう一度押してください';
  });
  fold.firstChild.addEventListener('click', () => chosen.set(key, !fold.open)); // before it turns

  return {
    node,
    list,
    /** The last thing the agent said, as drawn. */
    lastSaid: () => (fold.open ? list.querySelector(':scope > .md:last-of-type') : null),
    /**
     * going: the agent is on it, or stopped on the way: there is nothing better to read yet.
     * anew: nobody is reading it, so it may be folded now that there is a reply.
     */
    draw(story, going, anew = false) {
      const all = scenes(story.entries, going ? null : story.reply);
      const mine = `${id}:${story.turn}`;
      if (mine !== key || anew || (going && !fold.open && !chosen.has(mine))) {
        key = mine;
        fold.open = chosen.get(mine) ?? going;
      }
      fold.hidden = !all.length && !story.earlier;
      const n = calls(story.entries);
      count.textContent = `経過${n ? ` ${n}${story.earlier ? '+' : ''}` : ''}`;
      earlier.hidden = !story.earlier;
      const old = new Map(nodes);
      let at = null;
      for (const s of all) {
        const k = `${s.said === undefined ? 'did' : 'said'}${s.seq}`;
        if (!nodes.has(k)) nodes.set(k, s.said === undefined ? didNode(id) : markdown(s.said));
        const x = nodes.get(k);
        old.delete(k);
        x.grow?.(s.did);
        if (s.at) x.dataset.at = clock(s.at, ctx.now()); // shown under the latest only (phone.css)
        const want = at ? at.nextSibling : list.firstChild;
        if (x !== want) list.insertBefore(x, want);
        at = x;
      }
      for (const [k, x] of old) (nodes.delete(k), x.remove());
    },
    /** What it is doing this moment, in one line (null: nothing). */
    doing(text) {
      if (text === doing) return;
      doing = text;
      now.hidden = text === null;
      fill(now, icon('running', 'acc spin'), text ? el('span', {}, text) : el('span', { class: 'sr' }, '実行中'));
    },
  };
}
