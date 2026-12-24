// DOM helpers. Everything an agent wrote is put on the page as TEXT through el(); nothing is ever read as HTML.
import { parseMarkdown } from '/shared/markdown.js';
import { icon } from '/shared/icons.js';
import { lineClass } from '/view.js';

export { icon };
export const $ = (id) => document.getElementById(id);
const real = (kids) => kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false);
export const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...real(kids));
  return n;
};
export const fill = (node, ...kids) => node.replaceChildren(...real(kids));
/** Only when it says something else: what is written again has to be laid out again. */
export const say = (node, words) => { if (node.textContent !== words) node.textContent = words; };
/** A button that is only a picture: what it does is said to whoever cannot see it. */
export const iconButton = (name, label, onclick, cls = '') => el('button', { type: 'button', class: `ib ${cls}`, 'aria-label': label, title: label, onclick }, icon(name));

/** Over the bar: what went wrong, with its mark. Without words it is not there. */
export function fault(cls = '') {
  const words = el('span');
  const node = el('div', { class: `note fault glass still ${cls}`, role: 'alert', hidden: true }, icon('error', 'red'), words);
  // A sentence to a line: the browser of the phone breaks Japanese words anywhere.
  return { node, say(text) { node.hidden = !text; say(words, (text ?? '').replace(/。(?=[^」）])/g, '。\n')); } };
}

/** Pressing this leaves the keyboard up while `text` is being written in: a tap that first closes it lands somewhere else. */
export function keepsKeyboard(node, text) {
  for (const kind of ['pointerdown', 'mousedown']) node.addEventListener(kind, (e) => document.activeElement === text && e.target !== text && e.preventDefault());
  return node;
}

/** Rebuild only the entries that changed, so what is being typed or read stays where it is. */
export function sync(box, list, key, sig, build) {
  const old = new Map([...box.children].map((n) => [n.dataset.key, n]));
  let at = null;
  for (const x of list) {
    const k = String(key(x));
    const s = String(sig(x));
    let n = old.get(k);
    if (!n || n.dataset.sig !== s) {
      const fresh = build(x);
      Object.assign(fresh.dataset, { key: k, sig: s });
      if (n) n.replaceWith(fresh);
      n = fresh;
    }
    old.delete(k);
    const want = at ? at.nextSibling : box.firstChild;
    if (n !== want) box.insertBefore(n, want);
    at = n;
  }
  for (const n of old.values()) n.remove();
}

export const diffLines = (text) => el('pre', { class: 'diff' }, text.split('\n').map((l) => el('span', { class: lineClass(l) }, l || ' ')));

export const markdown = (text) => el('div', { class: 'md' }, parseMarkdown(text).map(block));
function block(b) {
  switch (b.type) {
    case 'heading': return el(`h${Math.min(b.level + 2, 6)}`, { class: `h${b.level}` }, inline(b.inline));
    case 'para': return el('p', {}, inline(b.inline));
    case 'code': return el('pre', {}, b.text);
    case 'hr': return el('hr');
    case 'quote': return el('blockquote', {}, b.blocks.map(block));
    case 'list': return el(b.ordered ? 'ol' : 'ul', { start: b.ordered && b.start !== 1 ? String(b.start) : null }, b.items.map((it) => el('li', {}, it.checked !== null && (it.checked ? '☑ ' : '☐ '), it.blocks.map(block))));
    case 'table': return el('div', { class: 'wide' }, el('table', {}, el('thead', {}, el('tr', {}, b.head.map((c) => el('th', {}, inline(c))))), el('tbody', {}, b.rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, inline(c))))))));
    default: return null;
  }
}
const inline = (nodes) => nodes.map((n) => {
  switch (n.t) {
    case 'text': case 'path': return n.v;
    case 'br': return el('br');
    case 'code': return el('code', {}, n.v);
    case 'strong': case 'em': case 'del': return el(n.t, {}, inline(n.c));
    case 'link': return el('a', { href: n.href, target: '_blank', rel: 'noopener noreferrer' }, inline(n.c));
    default: return null;
  }
});
