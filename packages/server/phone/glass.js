// What is pressed is of glass (glass.css), and glass answers the finger: it lights up from where it is touched and comes a
// little nearer. The bar of one screen grows into that of the next.
const root = globalThis.document?.documentElement;
const PRESSED = '.glass:is(button), .glass :is(button), button.glass, .glass.field';

/** Light under the finger, on whatever glass it touches. */
export function start() {
  let lit = null;
  const off = () => {
    lit?.classList.remove('lit');
    lit = null;
  };
  const at = (e) => {
    const r = lit.getBoundingClientRect();
    lit.style.setProperty('--gx', `${e.clientX - r.left}px`);
    lit.style.setProperty('--gy', `${e.clientY - r.top}px`);
  };
  document.addEventListener('pointerdown', (e) => {
    off();
    if (!e.isPrimary || !e.target.closest?.(PRESSED)) return;
    const g = e.target.closest('.glass');
    if (!g || g.matches('.thick, .still')) return; // a whole pane does not move for a press on something in it
    lit = g;
    at(e);
    g.classList.add('lit');
  }, true);
  document.addEventListener('pointermove', (e) => lit && e.isPrimary && at(e), { capture: true, passive: true });
  for (const kind of ['pointerup', 'pointercancel']) document.addEventListener(kind, off, true);
}

/** What the parts of a row between these two take of it, with the gaps. */
function between(left, right) {
  const gap = parseFloat(getComputedStyle(left.parentNode).columnGap) || 0;
  let taken = gap;
  for (let n = left.nextElementSibling; n && n !== right; n = n.nextElementSibling) if (n.offsetWidth) taken += n.offsetWidth + gap;
  return taken;
}
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(.22, .9, .24, 1)';
/**
 * Another screen's bar is about to take the place of this one: answers what is to be called when it stands there. Its left end
 * grows out of the left end that was there (data-end=left), and what stands at its right out of all that stood there.
 */
export function morph(bar) {
  const of = (n) => (n?.offsetParent ? n.getBoundingClientRect() : null);
  const ends = () => ({ left: bar.querySelector('[data-end=left]'), right: bar.querySelector('[data-end=right]') });
  const was = ends();
  const [l, r, row] = [of(was.left), of(was.right), of(bar.querySelector('.row'))];
  return () => {
    if (!l || !r || !row || still() || root.classList.contains('typing')) return;
    const now = ends();
    const [l2, r2] = [of(now.left), of(now.right)];
    if (!l2 || !r2) return;
    // First all of it is measured, then all of it is moved.
    const grown = [[now.left, l.width, l2.width]];
    // As wide as what was there, as far as what stands between the two leaves room for it.
    if (r2.width < 80) grown.push([now.right, Math.min(row.right - r.left, r2.right - l2.left - l.width - between(now.left, now.right)), r2.width]);
    const words = [...now.right.querySelectorAll('textarea')].map((n) => [n, `${n.offsetHeight}px`]);
    const kids = [now.left, now.right].flatMap((n) => [...n.children]).map((n) => [n, getComputedStyle(n).opacity]);
    for (const [n, from, to] of grown) {
      if (Math.abs(from - to) > 2) n.animate([from, to].map((x) => ({ flex: `0 0 ${x}px`, width: `${x}px`, maxWidth: `${x}px` })), { duration: 340, easing: EASE });
    }
    // What is on it comes into sight as it takes its shape. Words keep the height they will have: a narrow box would break them.
    for (const [n, height] of words) n.animate([{ height }, { height }], 340);
    for (const [n, opacity] of kids) n.animate([{ opacity: 0 }, { opacity: 0, offset: 0.25 }, { opacity }], { duration: 300, easing: 'ease-out' });
  };
}
