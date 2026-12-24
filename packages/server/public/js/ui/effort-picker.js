// Only the next reply's effort: the same grid with the one row of the work's own model, which cannot be changed here.
import { effortColumns, effortWord } from '../logic/ai-choice.js';
import { ensureModels, modelsOf, sessionModel } from '../logic/ai.js';
import { aiGrid } from './ai-grid.js';
import { el } from './dom.js';
import { icon } from './icons.js';
import { openMenu } from './menu.js';

export function effortPicker({ value, onChange }) {
  let choice = value;
  let shown = null;
  const word = el('span', { class: 'v' });
  const node = el('button', { type: 'button', class: 'chip effort-chip', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, icon('bolt', 's'), word, icon('down', 'caret'));
  const paint = () => {
    // Always paint the saved/drafted value, even before the model list arrives. Never substitute a middle/default level.
    word.textContent = effortWord(choice.effort);
    node.title = `次の返答の思考量: ${word.textContent}`;
    node.setAttribute('aria-label', node.title);
  };
  node.addEventListener('click', () => {
    const needsList = modelsOf(choice.provider)?.status !== 'ready';
    const loading = ensureModels(choice.provider);
    openMenu(node, ({ close, repaint, place, menu }) => {
      shown = { menu, repaint, place };
      const entry = modelsOf(choice.provider);
      if (entry?.status === 'loading') return el('div', { class: 'ai-note' }, icon('running', 's spin'), '読み込み中');
      if (entry?.status === 'failed') return el('div', { class: 'ai-note', role: 'alert' }, icon('error', 's'), '思考量を取得できませんでした');
      const model = sessionModel(choice);
      if (!model?.efforts?.length) return el('div', { class: 'ai-note' }, icon('info', 's'), 'このモデルでは思考量を選べません');
      return aiGrid({
        label: '次の返答の思考量', icon, keep: null,
        columns: effortColumns([model]).map((id) => ({ id, word: effortWord(id) })),
        groups: [{ id: choice.provider, base: null, rows: [{ id: model.id, label: model.label, title: model.description, efforts: model.efforts }] }],
        value: { group: choice.provider, model: model.id, effort: choice.effort },
        onChange: ({ effort }) => {
          choice = { ...choice, effort };
          paint();
          onChange?.(effort);
        },
        onDone: close,
      }).node;
    }, '次の返答の思考量', 'effort-menu');
    if (needsList) loading.then(() => {
      if (!shown?.menu.matches(':popover-open')) return;
      shown.repaint('.ag [tabindex="0"]');
      shown.place();
    });
  });
  paint();
  return { node, set: (next) => { choice = next; paint(); } };
}
