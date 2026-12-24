// A switch with more than two positions: the marks stand side by side, and a lens lies on the one that counts. Pressed, or drawn
// along with the finger. The word is shown only for where it stands.
import { el, icon } from '/dom.js';
import { DUE } from '/view.js';

/** list: [{ id, icon, word }]. onPick(id): the human chose another one. */
export function switcher({ label, list, onPick }) {
  let at = null;
  const pick = (id) => id !== at && onPick(id);
  const buttons = list.map((t) => el('button', { type: 'button', role: 'tab', 'data-tab': t.id, onclick: () => pick(t.id) }, icon(t.icon), el('span', {}, t.word)));
  const node = el('div', { class: 'tabs glass still', role: 'tablist', 'aria-label': label, 'data-end': 'left' }, buttons);
  const stand = (x) => node.style.setProperty('--at', x.toFixed(3));
  const rest = () => stand(Math.max(0, list.findIndex((t) => t.id === at)));
  let from = null;
  node.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button) return;
    from = { x: e.clientX, id: e.pointerId, on: false };
    node.classList.add('held');
  });
  node.addEventListener('pointermove', (e) => {
    if (e.pointerId !== from?.id) return;
    if (!from.on) {
      if (Math.abs(e.clientX - from.x) < 8) return;
      from.on = true;
      node.setPointerCapture(e.pointerId); // from here the click at the end belongs to no button
      node.classList.add('drawn');
    }
    const r = node.getBoundingClientRect();
    const x = Math.min(list.length - 1, Math.max(0, ((e.clientX - r.left) / r.width) * list.length - 0.5));
    pick(list[Math.round(x)].id);
    stand(x); // the lens is exactly under the finger
  });
  for (const end of ['pointerup', 'pointercancel']) {
    node.addEventListener(end, () => {
      from = null;
      node.classList.remove('held', 'drawn');
      rest();
    });
  }
  node.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    const next = by && buttons[list.findIndex((t) => t.id === at) + by];
    if (!next) return;
    e.preventDefault();
    next.focus();
    pick(next.dataset.tab);
  });
  return {
    node,
    /** due: tab id -> what waits there ('acc' | 'red' | 'green'), shown as a dot. spin: the tab where something is going on. */
    update(now, { counts = {}, due = {}, spin = null } = {}) {
      at = now;
      if (!from?.on) rest();
      list.forEach((t, i) => {
        const b = buttons[i];
        b.setAttribute('aria-selected', String(t.id === now));
        b.tabIndex = t.id === now ? 0 : -1;
        b.setAttribute('aria-label', [t.word, counts[t.id] && `${counts[t.id]}件`, DUE[due[t.id]]].filter(Boolean).join('、'));
        b.dataset.due = due[t.id] ?? '';
        b.firstChild.classList.toggle('spin', spin === t.id);
      });
    },
  };
}
