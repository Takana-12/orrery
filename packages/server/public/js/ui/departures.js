// New work on its way to starting, just above the new-work box: where it goes and a moment to stop it, a question
// where the words did not say, or the parts of a request that spoke of several workspaces (logic/departures.js).
import { cancelDeparture, dropPart, goDeparture, goParts, holdDeparture, keepWhole, place, setPart } from '../logic/departures.js';
import { pickFolder } from '../logic/actions.js';
import { placeOf, spot } from '../logic/folders.js';
import { store } from '../logic/store.js';
import { el, sync } from './dom.js';
import { icon } from './icons.js';
import { menuItem, openMenu } from './menu.js';

const nameOf = (id) => spot(id)?.name ?? '';
const quiet = (ic, label, onclick) => el('button', { type: 'button', class: 'quiet ib', title: label, 'aria-label': label, onclick }, icon(ic, 's'));

/** Every workspace, in a menu; `onpick(projectId)`. `folders`: a folder that is no workspace yet can be opened too ("path:<folder>"). */
export function placeMenu(anchor, onpick, current = '', folders = false) {
  openMenu(anchor, ({ close }) => [store.state.projects.filter((p) => !p.pending).map((p, i) =>
    menuItem({ label: p.name, sub: p.rootPath, checked: p.id === current, n: i < 9 ? i + 1 : null, onpick: () => { close(); onpick(p.id); } })),
    folders && el('hr', {}), folders && menuItem({ ic: 'plus', label: '別のフォルダを開く', onpick: () => { close(); void openFolder(onpick); } })], 'ワークスペース', 'workspace-menu');
}
async function openFolder(onpick) {
  const r = await pickFolder();
  if (r.status !== 200) return void store.notice(`フォルダ選択を開けませんでした: ${r.body.error || r.status}`);
  if (r.body.path) onpick(placeOf(r.body));
}
/** A button that opens it. */
function placeButton(label, onpick, { current = '', title = 'ほかのワークスペースから選ぶ', cls = 'quiet', before, folders = false } = {}) {
  const b = el('button', { type: 'button', class: cls, title, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, label, icon('down', 'caret'));
  // `before` may redraw the slip: the menu then belongs to the button that took this one's place.
  b.addEventListener('click', () => placeMenu(before?.() ?? b, onpick, current, folders));
  return b;
}
/** A folder found on this computer: pressed, it becomes a workspace and the work starts there. Where it lies tells it from its namesakes. */
export const folderButton = (f, onpick) => el('button', { type: 'button', class: 'found-folder', 'data-place': placeOf(f), title: f.make ? `${f.path} を作り、ワークスペースに追加して始める` : `${f.path} をワークスペースに追加して始める`, onclick: () => onpick(placeOf(f)) },
  icon('plus', 's'), f.name, el('span', { class: 'where' }, f.make ? `新しく作る・${f.where}` : f.where ?? f.path));
/** Where the folder lies that is about to become a workspace. */
const whereOf = (d) => (spot(d.projectId)?.fresh ? d.folders?.find((f) => placeOf(f) === d.projectId)?.where ?? '' : '');
const words = (text) => el('span', { class: 'dep-text', title: text }, text.trim().replace(/\s+/g, ' '));
const back = (d) => quiet('x', 'やめる（入力欄に戻す）', () => cancelDeparture(d.id));

function row(d) {
  if (d.state === 'reading' || d.state === 'going') {
    return el('div', { class: 'dep' }, el('div', { class: 'dep-line' }, icon('running', 's blue spin'), d.state === 'going' && el('b', {}, nameOf(d.projectId)), words(d.text)));
  }
  if (d.state === 'leaving') {
    const run = el('span', { class: 'dep-run', 'aria-hidden': 'true' });
    // Drawn again part-way (another screen was open meanwhile), it goes on from where it was.
    if (d.leaveAt) {
      run.style.setProperty('--gone', `${d.leaveAt - d.wait - Date.now()}ms`);
      run.style.setProperty('--wait', `${d.wait}ms`);
    }
    return el('div', { class: `dep leaving${d.leaveAt ? '' : ' held'}` },
      el('div', { class: 'dep-line' }, icon(spot(d.projectId)?.fresh ? 'plus' : 'folder', 's'), el('b', { title: spot(d.projectId)?.rootPath }, nameOf(d.projectId)), el('span', { class: 'note' }, `${spot(d.projectId)?.fresh ? 'を追加して' : 'で'}${d.leaveAt ? '始めます' : '始めますか？'}`), whereOf(d) && el('span', { class: 'where' }, whereOf(d)), words(d.text)),
      el('div', { class: 'dep-acts' },
        placeButton('場所を変える', (id) => place(d.id, id), { current: d.projectId, title: '別のワークスペースで始める', folders: true, before: () => { holdDeparture(d.id); return document.querySelector(`.dep[data-key="${d.id}"] [aria-haspopup]`); } }),
        el('span', { class: 'grow' }), back(d),
        el('button', { type: 'button', class: 'primary', onclick: () => goDeparture(d.id) }, d.leaveAt ? '今すぐ始める' : '始める')),
      run);
  }
  if (d.state === 'asking') {
    return el('div', { class: 'dep asking' },
      el('div', { class: 'dep-line' }, icon('question', 's amber'), el('b', {}, 'どこの作業？'), words(d.text)),
      el('div', { class: 'dep-acts' },
        d.candidates.map((id) => el('button', { type: 'button', 'data-place': id, onclick: () => place(d.id, id) }, nameOf(id))),
        (d.folders ?? []).map((f) => folderButton(f, (v) => place(d.id, v))),
        d.looking && el('span', { class: 'dep-more', title: 'ほかの候補を探しています' }, icon('running', 's spin')),
        placeButton('ほか', (id) => place(d.id, id), { folders: true, before: () => void holdDeparture(d.id) }), el('span', { class: 'grow' }), back(d)));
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
  const update = () => sync(node, store.departures, (d) => d.id, (d) => JSON.stringify([d.state, d.projectId, d.leaveAt, d.candidates, d.folders, d.looking, d.parts, names()]), build);
  update();
  return { node, update };
}
