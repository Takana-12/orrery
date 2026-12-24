// The question before work is put away: a pane of glass in the place of the bar, where the thumb is; what it is about hangs
// above it.
import { el } from '/dom.js';

let open = null;
const root = globalThis.document?.documentElement;
/** Answers whether the human said yes. Pressed beside it, "back", or another page: no. cls: how yes looks. */
function sure({ title, about, yes, cls = 'go' }) {
  open?.close();
  return new Promise((ok) => {
    // The bar is seen again first: what was pressed there gets the focus back.
    const shut = (said) => (root.classList.remove('sure'), box.close(said));
    const go = el('button', { type: 'button', class: cls, disabled: true, onclick: () => shut('yes') }, yes);
    const no = el('button', { type: 'button', onclick: () => shut() }, 'やめる');
    // The question has the focus, not one of the answers: it is read out first, and no answer looks chosen.
    const box = el('dialog', { class: 'popup glass thick', 'aria-label': title }, el('div', {}, el('h2', { tabindex: '-1', autofocus: true }, title), el('p', {}, about), el('div', { class: 'pair' }, no, go)));
    const away = () => shut();
    box.addEventListener('click', (e) => e.target === box && shut());
    box.addEventListener('cancel', () => root.classList.remove('sure')); // Esc
    box.addEventListener('close', () => {
      removeEventListener('hashchange', away);
      if (open === box) open = null;
      root.classList.toggle('sure', !!open);
      box.remove();
      ok(box.returnValue === 'yes');
    });
    addEventListener('hashchange', away);
    document.body.append(box);
    open = box;
    root.classList.add('sure');
    box.showModal();
    // The second tap of a quick two is not an answer to a question nobody has read.
    setTimeout(() => { go.disabled = false; }, 350);
  });
}

/** Whether what was written, and has not reached the PC, is to be thrown away. */
export const sureDrop = (text) => sure({ title: 'この指示を捨てますか？', about: text || '添付', yes: '捨てる', cls: 'sure' });
/** Whether this work is to be put away. */
export const sureAway = async (works) => works.length > 0 && sure({ title: 'アーカイブしますか？', about: works.length > 1 ? `${works.length}件の作業` : works[0].title, yes: 'アーカイブ' });
