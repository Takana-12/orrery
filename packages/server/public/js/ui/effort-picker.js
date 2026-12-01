// Only the next reply's effort. The work's provider and model cannot be changed from this control.
import { ensureModels, modelsOf, sessionEfforts } from '../logic/ai.js';
import { el } from './dom.js';
import { effortGauge, effortWord } from './effort-gauge.js';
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
    openMenu(node, ({ repaint, menu }) => {
      shown = { menu, repaint };
      const entry = modelsOf(choice.provider);
      if (entry?.status === 'loading') return el('div', { class: 'ai-note' }, icon('running', 's spin'), '読み込み中');
      if (entry?.status === 'failed') return el('div', { class: 'ai-note', role: 'alert' }, icon('error', 's'), '思考量を取得できませんでした');
      const levels = sessionEfforts(choice);
      if (!levels.length) return el('div', { class: 'ai-note' }, icon('info', 's'), 'このモデルでは思考量を選べません');
      return effortGauge({ levels, value: choice.effort,
        onChange: (effort) => {
          choice = { ...choice, effort };
          paint();
          onChange?.(effort);
          repaint('.fx-bar[aria-checked=true]');
        } });
    }, '次の返答の思考量', 'effort-menu');
    if (needsList) loading.then(() => { if (shown?.menu.matches(':popover-open')) shown.repaint('.fx-bar[tabindex="0"]'); });
  });
  paint();
  return { node, set: (next) => { choice = next; paint(); } };
}
