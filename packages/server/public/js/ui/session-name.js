// An in-place editor: Electron does not support window.prompt(). The live title may change while typing;
// only the detached display span is updated, so server pushes never replace what the human is writing.
import { act } from '../logic/actions.js';
import { store } from '../logic/store.js';
import { el } from './dom.js';
import { icon } from './icons.js';

let editing = null;
// A click on blank space must also finish editing, including when the window does not deliver a blur event.
// One active editor keeps these listeners independent of redraws and navigation between sessions.
const leaveEditor = (e) => {
  if (editing && !editing.box.contains(e.target)) editing.finish(editing.box.isConnected);
};
document.addEventListener('pointerdown', leaveEditor, true);
document.addEventListener('focusin', leaveEditor);

export function sessionName(id) {
  const title = el('span', {});
  const heading = el('h1', {}, title);
  const pen = el('button', { type: 'button', class: 'quiet ib', title: '名前を変える', 'aria-label': '名前を変える' }, icon('pencil', 's'));
  const box = el('div', { class: 's-name' }, heading, pen);
  pen.addEventListener('click', () => {
    const cur = store.state.sessions.find((s) => s.id === id)?.taskTitle ?? '';
    const input = el('input', { type: 'text', class: 's-name-input', value: cur, maxlength: '80', placeholder: 'セッション名', 'aria-label': 'セッション名' });
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      if (editing?.finish === finish) editing = null;
      const next = input.value.replace(/\s+/g, ' ').trim();
      heading.replaceChildren(title);
      save.remove();
      pen.hidden = false;
      box.classList.remove('editing');
      if (keep && next && next !== cur) act(id, 'rename', { title: next });
    };
    const save = el('button', { type: 'button', class: 'quiet s-name-save', title: '名前を保存', 'aria-label': '名前を保存', onpointerdown: (e) => e.preventDefault(), onclick: () => finish(true) }, icon('check', 's'), '保存');
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); pen.focus(); }
    });
    input.addEventListener('blur', (e) => { if (e.relatedTarget !== save) finish(true); });
    heading.replaceChildren(input);
    pen.hidden = true;
    box.append(save);
    box.classList.add('editing');
    editing = { box, finish };
    input.focus();
    input.select();
  });
  return { node: box, set: (value) => { title.textContent = value; } };
}
