// The AI chip: one control for who answers. Its menu is one grid (ai-grid.js): the models of every agent the human uses
// (設定 → 使うAI) down, how hard they think across, so one press or one drag settles agent, model and effort together.
// Used by new work, the side chats, the schedules and the settings.
import { effortColumns, effortWord, keepEffort, offeredModels } from '../logic/ai-choice.js';
import { ensureModels, findModel, modelsOf, renewModels, usableAgents } from '../logic/ai.js';
import { aiGrid } from './ai-grid.js';
import { el, put } from './dom.js';
import { icon } from './icons.js';
import { openMenu } from './menu.js';
import { PROVIDER } from './vocabulary.js';

const same = (a, b) => a.provider === b.provider && a.model === b.model && a.effort === b.effort;
const LOADING = () => el('div', { class: 'ai-note' }, icon('running', 's spin'), '読み込んでいます…');
const FAILED = () => el('div', { class: 'ai-note', role: 'alert' }, icon('error', 's'), 'モデルの一覧を取得できませんでした');

/**
 * value: { provider, model, effort }. onChange(choice) after every change made here.
 * Returns { node, get(), set(choice) } (set does not call onChange).
 */
export function aiPicker({ value, onChange, label = 'AIとモデル' }) {
  let choice = { ...value };
  const slot = el('span', { class: 'ic' });
  const name = el('span', { class: 'v' });
  const gauge = el('span', { class: 'fx-mini' });
  const node = el('button', { type: 'button', class: 'chip ai-chip', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, slot, name, gauge, icon('down', 'caret'));
  const modelWord = (c) => (c.model ? findModel(c.provider, c.model)?.label ?? c.model : '既定');

  const paint = () => {
    const levels = findModel(choice.provider, choice.model)?.efforts ?? [];
    const at = levels.indexOf(choice.effort);
    put(slot, icon(choice.provider, 's'));
    name.textContent = modelWord(choice);
    put(gauge, levels.map((_, i) => el('i', { class: i <= at ? 'on' : '' })));
    gauge.hidden = !levels.length;
    node.title = `${label}: ${PROVIDER[choice.provider]}・${modelWord(choice)}${at >= 0 ? `・思考量 ${effortWord(choice.effort)}` : ''}`;
    node.setAttribute('aria-label', node.title);
  };

  let grid = null;
  let redraw = null; // draws the open menu again
  const fill = ({ close, repaint, place, menu }) => {
    redraw = () => {
      if (!menu.matches(':popover-open')) return;
      if (grid.busy()) return void setTimeout(() => redraw?.(), 200); // not under a finger that is choosing
      repaint(menu.contains(document.activeElement) ? '.ag [tabindex="0"]' : null);
      place();
    };
    const lists = usableAgents().map((p) => {
      const entry = modelsOf(p);
      return { p, entry, models: offeredModels(entry?.models ?? [], choice.provider === p ? choice.model : '') };
    });
    grid = aiGrid({
      label, icon, keep: keepEffort,
      columns: effortColumns(lists.flatMap((l) => l.models)).map((id) => ({ id, word: effortWord(id) })),
      groups: lists.map(({ p, entry, models }) => ({
        id: p, base: '既定', icon: icon(p, 's'), title: `${PROVIDER[p]} の設定のまま`,
        note: !entry || entry.status === 'loading' ? LOADING() : entry.status === 'failed' ? FAILED() : null,
        rows: models.map((m) => ({ id: m.id, label: m.label, title: m.description, efforts: m.efforts ?? [] })),
      })),
      value: { group: choice.provider, model: choice.model, effort: choice.effort },
      onChange: (v) => {
        choice = { provider: v.group, model: v.model, effort: v.effort };
        paint();
        onChange?.({ ...choice });
      },
      onDone: close,
    });
    return grid.node;
  };

  node.addEventListener('click', () => {
    const asked = usableAgents().map((p) => (modelsOf(p)?.status === 'ready' ? renewModels(p) : ensureModels(p)));
    openMenu(node, fill, label, 'ai-menu');
    for (const a of asked) {
      a.then((news) => {
        if (news === false) return; // the list on screen still stands
        paint();
        redraw?.();
      });
    }
  });
  ensureModels(choice.provider).then(paint);
  paint();
  return {
    node,
    get: () => ({ ...choice }),
    set: (next) => {
      if (same(next, choice)) return;
      choice = { ...next };
      paint();
    },
  };
}
