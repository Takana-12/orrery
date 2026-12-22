// The settings screen's own table of contents: beside the settings where there is room, a row of icons above them where
// there is not (app.css). A click marks the entry at once and scrolls the section to the top; scrolling by hand moves
// the mark along.
import { $, el } from './dom.js';
import { icon } from './icons.js';
import { sectionAnchor, sectionInView, SETTINGS_SECTIONS } from './settings-sections.js';

export function settingsToc() {
  const main = $('main');
  const items = new Map();
  // Set by a click and kept until the human scrolls by hand, so the smooth scroll (or a short section at the
  // bottom that cannot reach the top) does not move the mark away from what was clicked.
  let pinned = null;
  const mark = (id) => { for (const [k, b] of items) b.toggleAttribute('aria-current', k === id); };
  const node = el('nav', { class: 'set-toc', 'aria-label': '設定の目次' }, SETTINGS_SECTIONS.map((s) => {
    const b = el('button', { type: 'button', class: 'toc-row', title: s.title, onclick: () => {
      pinned = s.id;
      mark(s.id);
      document.getElementById(sectionAnchor(s.id))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } }, icon(s.icon, 's'), el('span', {}, s.title));
    items.set(s.id, b);
    return b;
  }));
  mark(SETTINGS_SECTIONS[0].id);
  // The screen's scrolling box outlives this screen: its listeners go when the screen does.
  const gone = new AbortController();
  const on = (ev, fn) => main.addEventListener(ev, () => (node.isConnected ? fn() : gone.abort()), { passive: true, signal: gone.signal });
  on('scroll', () => { if (!pinned) mark(sectionInView(main)); });
  for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) on(ev, () => { pinned = null; });
  return node;
}
