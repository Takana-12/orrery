// Shared by the home AI menu and each session's next-reply menu. The caller owns the choice and repaints on change.
import { el } from './dom.js';
import { icon } from './icons.js';
import { EFFORT } from './vocabulary.js';

export const effortWord = (value) => EFFORT[value] ?? (value || '既定');

export function effortGauge({ levels, value, onChange, label = '思考量', title = label, onFocus }) {
  const at = levels.indexOf(value);
  return el('div', { class: 'fx', role: 'radiogroup', 'aria-label': label, title, onfocusin: onFocus },
    icon('bolt', 's dim'),
    el('div', { class: 'fx-bars' }, levels.map((level, i) => el('button', {
      type: 'button', role: 'radio', class: 'fx-bar' + (i <= at ? ' on' : ''),
      'aria-checked': String(i === at), tabindex: i === (at < 0 ? 0 : at) ? '0' : '-1',
      title: effortWord(level), 'aria-label': `${label} ${effortWord(level)}`,
      onclick: () => onChange(level),
    }))),
    el('span', { class: 'fx-word' }, effortWord(value)));
}
