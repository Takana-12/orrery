// The bottom left of every screen: what is left of each service's plan windows (5 hours, a week). Pressed, it opens the
// usage screen. Beside the page where there is room for it, else on a line of its own under the page (app.css).
import { loadUsage } from '../logic/actions.js';
import { usableAgents } from '../logic/ai.js';
import { leftTone, stamp } from '../logic/format.js';
import { BATTERY_CELLS, limitsModel } from '../logic/selectors.js';
import { store } from '../logic/store.js';
import { $, el, put } from './dom.js';
import { go, render } from './shell.js';
import { PROVIDER, ptag } from './vocabulary.js';

const WINDOW = { five_hour: '5時間', weekly: '週' };
const READ_MS = 90_000;

const word = (p, w) => (w.left === null ? `${PROVIDER[p]} ${WINDOW[w.kind]}: 取得できていません` : `${PROVIDER[p]} ${w.label ?? WINDOW[w.kind]}: 残り${w.left}%${w.resetsAt ? `（${stamp(w.resetsAt)}にリセット）` : ''}`);
/** One battery: BATTERY_CELLS cells, lit from the left, coloured by how much is left. */
const battery = (w) => el('span', { class: `batt t-${leftTone(w.left) ?? 'unknown'}` }, Array.from({ length: BATTERY_CELLS }, (_, i) => el('i', { class: i < w.cells ? 'on' : '' })));
const cell = (p, w) => el('span', { class: `lim-cell${w.left === null ? ' dim' : leftTone(w.left) === 'low' ? ' low' : ''}`, title: word(p, w) },
  el('span', { class: 'lim-w' }, WINDOW[w.kind]), battery(w), el('span', { class: 'lim-n' }, w.left === null ? '—' : `${w.left}%`));

let sig = null;

/** Called on every redraw. */
export function drawLimits() {
  const node = $('limits');
  if (sig === null) {
    node.addEventListener('click', () => go('#/usage'));
    const read = () => loadUsage().then(render);
    void read();
    setInterval(read, READ_MS);
  }
  const model = limitsModel(store.limitsCache?.data, usableAgents());
  const next = JSON.stringify(model);
  if (next === sig) return;
  sig = next;
  node.hidden = !model.length;
  node.setAttribute('aria-label', `利用枠の残り。${model.flatMap((p) => p.windows.map((w) => word(p.provider, w))).join('、')}`);
  put(node, model.map((p) => el('span', { class: 'lim' }, ptag(p.provider), p.windows.map((w) => cell(p.provider, w)))));
}
