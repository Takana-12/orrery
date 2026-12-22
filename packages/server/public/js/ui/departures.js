// New work on its way to starting, just above the new-work box: where it goes and a moment to stop it, a question
// where the words did not say, or the parts of a request that spoke of several workspaces (logic/departures.js).
import { departWait, cancelDeparture, dropPart, goDeparture, goParts, holdDeparture, keepWhole, place, setPart } from '../logic/departures.js';
import { store } from '../logic/store.js';
import { el, sync } from './dom.js';
import { icon } from './icons.js';
import { menuItem, openMenu } from './menu.js';

const nameOf = (id) => store.state.projects.find((p) => p.id === id)?.name ?? '';
const quiet = (ic, label, onclick) => el('button', { type: 'button', class: 'quiet ib', title: label, 'aria-label': label, onclick }, icon(ic, 's'));

/** Every workspace, in a menu; `onpick(projectId)`. */
export function placeMenu(anchor, onpick, current = '') {
  openMenu(anchor, ({ close }) => store.state.projects.filter((p) => !p.pending).map((p, i) =>
    menuItem({ label: p.name, sub: p.rootPath, checked: p.id === current, n: i < 9 ? i + 1 : null, onpick: () => { close(); onpick(p.id); } })), 'ワークスペース', 'workspace-menu');
}
/** A button that opens it. */
function placeButton(label, onpick, { current = '', title = 'ほかのワークスペースから選ぶ', cls = 'quiet', before } = {}) {
  const b = el('button', { type: 'button', class: cls, title, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, label, icon('down', 'caret'));
  // `before` may redraw the slip: the menu then belongs to the button that took this one's place.
  b.addEventListener('click', () => placeMenu(before?.() ?? b, onpick, current));
  return b;
}
const words = (text) => el('span', { class: 'dep-text', title: text }, text.trim().replace(/\s+/g, ' '));
const back = (d) => quiet('x', 'やめる（入力欄に戻す）', () => cancelDeparture(d.id));

function row(d) {
  if (d.state === 'reading' || d.state === 'going') {
    return el('div', { class: 'dep' }, el('div', { class: 'dep-line' }, icon('running', 's blue spin'), d.state === 'going' && el('b', {}, nameOf(d.projectId)), words(d.text)));
  }
  if (d.state === 'leaving') {
    const run = el('span', { class: 'dep-run', 'aria-hidden': 'true' });
    // Drawn again part-way (another screen was open meanwhile), it goes on from where it was.
    if (d.leaveAt) run.style.setProperty('--gone', `${d.leaveAt - departWait.ms - Date.now()}ms`);
    return el('div', { class: `dep leaving${d.leaveAt ? '' : ' held'}` },
      el('div', { class: 'dep-line' }, icon('folder', 's'), el('b', {}, nameOf(d.projectId)), el('span', { class: 'note' }, d.leaveAt ? 'で始めます' : 'で始めますか？'), words(d.text)),
      el('div', { class: 'dep-acts' },
        placeButton('場所を変える', (id) => place(d.id, id), { current: d.projectId, title: '別のワークスペースで始める', before: () => { holdDeparture(d.id); return document.querySelector(`.dep[data-key="${d.id}"] [aria-haspopup]`); } }),
        el('span', { class: 'grow' }), back(d),
        el('button', { type: 'button', class: 'primary', onclick: () => goDeparture(d.id) }, d.leaveAt ? '今すぐ始める' : '始める')),
      run);
  }
  if (d.state === 'asking') {
    return el('div', { class: 'dep asking' },
      el('div', { class: 'dep-line' }, icon('question', 's amber'), el('b', {}, 'どこの作業？'), words(d.text)),
      el('div', { class: 'dep-acts' },
        d.candidates.map((id) => el('button', { type: 'button', 'data-place': id, onclick: () => place(d.id, id) }, nameOf(id))),
        d.looking && el('span', { class: 'dep-more', title: 'ほかの候補を探しています' }, icon('running', 's spin')),
        placeButton('ほか', (id) => place(d.id, id)), el('span', { class: 'grow' }), back(d)));
  }
  const open = d.parts.some((p) => !nameOf(p.projectId));
  return el('div', { class: 'dep split' },
    el('div', { class: 'dep-line' }, icon('question', 's amber'), el('b', {}, `${d.parts.length}件に分けて始めますか？`)),
    d.parts.map((p, i) => el('div', { class: 'dep-part' },
      placeButton(nameOf(p.projectId) || 'どこの作業？', (id) => setPart(d.id, i, id), { current: p.projectId, title: 'ワークスペース', cls: nameOf(p.projectId) ? 'chip' : 'chip open' }),
      el('span', { class: 'dep-whole' }, p.text), quiet('x', 'この分は始めない', () => dropPart(d.id, i)))),
    el('div', { class: 'dep-acts' }, d.parts.length > 1 && el('button', { type: 'button', class: 'quiet', onclick: () => keepWhole(d.id) }, '分けずに1件で'), el('span', { class: 'grow' }), back(d),
      el('button', { type: 'button', class: 'primary', disabled: open, title: open ? '場所の決まっていない作業があります' : null, onclick: () => goParts(d.id) }, `${d.parts.length}件を始める`)));
}

/** The box that holds them. update() on every redraw. */
export function departuresBox() {
  const node = el('div', { class: 'deps', role: 'status' });
  // Only what is new comes in; a slip whose question moved on stays where it is.
  const shown = new Set();
  const build = (d) => {
    const n = row(d);
    if (!shown.has(d.id)) n.classList.add('new');
    shown.add(d.id);
    return n;
  };
  const names = () => store.state.projects.map((p) => p.name).join('|');
  const update = () => sync(node, store.departures, (d) => d.id, (d) => JSON.stringify([d.state, d.projectId, d.leaveAt, d.candidates, d.looking, d.parts, names()]), build);
  update();
  return { node, update };
}
