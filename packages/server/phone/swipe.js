// A row that is drawn to the right to do one thing to it. Follows the finger, does it only past a clear point, and
// springs back otherwise. The very edge of the screen is left alone: there, iOS goes back a page.
const EDGE = 24;
/** How far counts: a third of the row, within reach of a thumb. */
export const reach = (width) => Math.min(130, Math.max(80, width / 3));
/** Undecided until the finger has moved a little; then it is either this gesture or scrolling, for good. */
export function direction(dx, dy) {
  if (Math.hypot(dx, dy) < 10) return null;
  return dx > 0 && dx > Math.abs(dy) * 1.4 ? 'swipe' : 'other';
}

let held = 0;
/** A row is under a finger: it must not be rebuilt now. */
export const swiping = () => held > 0;

/** onDone: null when it cannot be done now; the row then gives way only a little and shows why (`word`). */
export function swipeable(row, { word, onDone, onRest = () => {} }) {
  const box = document.createElement('div');
  box.className = `swipe${onDone ? '' : ' locked'}`;
  const under = document.createElement('div');
  under.className = 'under';
  under.setAttribute('aria-hidden', 'true');
  under.textContent = word;
  box.append(under, row);
  let from = null;
  let dx = 0;
  const place = (x) => { row.style.transform = x ? `translateX(${x}px)` : ''; };
  const rest = () => {
    if (!from) return;
    const swiped = from.on;
    from = null;
    box.classList.remove('moving', 'ready');
    if (swiped) held--;
    return swiped;
  };
  row.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button || e.clientX < EDGE) return;
    from = { x: e.clientX, y: e.clientY, id: e.pointerId, on: false };
    dx = 0;
  });
  row.addEventListener('pointermove', (e) => {
    if (!from || e.pointerId !== from.id) return;
    dx = e.clientX - from.x;
    if (!from.on) {
      const d = direction(dx, e.clientY - from.y);
      if (d === 'other') from = null;
      if (d !== 'swipe') return;
      from.on = true;
      held++;
      row.setPointerCapture(e.pointerId);
      box.classList.add('moving');
    }
    const ready = !!onDone && dx >= reach(box.clientWidth);
    box.classList.toggle('ready', ready);
    place(Math.max(0, onDone ? dx : Math.min(150, dx * 0.5)));
  });
  row.addEventListener('pointerup', (e) => {
    if (!from || e.pointerId !== from.id) return;
    const go = from.on && onDone && dx >= reach(box.clientWidth);
    if (!rest()) return;
    // The click that ends a swipe does not open the row.
    const mute = (c) => (c.stopImmediatePropagation(), c.preventDefault());
    row.addEventListener('click', mute, true);
    setTimeout(() => row.removeEventListener('click', mute, true), 50);
    if (!go) return void (place(0), onRest());
    place(box.clientWidth);
    setTimeout(() => (onDone(), onRest()), 160);
  });
  row.addEventListener('pointercancel', () => {
    if (rest()) (place(0), onRest());
  });
  return box;
}
