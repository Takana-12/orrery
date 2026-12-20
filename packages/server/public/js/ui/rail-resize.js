// Drag within the normal range, then pull farther left to snap shut. Pull right or use the top button to reopen.
// Ctrl+B (app.js) shuts and reopens it in one press, keeping the width it had.
// The compact state and the last expanded width survive reloads; theme-boot.js applies them before first paint.
const KEY = 'crRailW';
const EXPANDED_KEY = 'crRailExpandedW';
const COMPACT = 48;
const MIN = 200;
const MAX = 520;
const MIN_MAIN = 320;
const SNAP_PAST_MIN = 32;
const REOPEN_PULL = 24;

const read = (key) => { try { return Number(localStorage.getItem(key)); } catch { return 0; } };
const limit = (w) => Math.round(Math.max(MIN, Math.min(w, MAX, innerWidth - MIN_MAIN)));
let reopen = () => {};
let toggle = () => false;
export const expandRail = () => reopen();
/** Shut the rail to its icon strip, or reopen it at its last width. False where the rail cannot shut (phone width). */
export const toggleRail = () => toggle();

export function mountRailResize() {
  const grip = document.getElementById('rail-grip');
  const app = grip?.parentElement;
  if (!grip || !app) return;
  const root = document.documentElement;
  const base = parseFloat(getComputedStyle(root).getPropertyValue('--rail-default-w')) || 292;
  const stored = read(KEY);
  let collapsed = stored === COMPACT;
  const remembered = collapsed ? read(EXPANDED_KEY) : stored;
  let expanded = Number.isFinite(remembered) && remembered >= MIN ? Math.min(MAX, remembered) : base;
  const apply = () => {
    const w = collapsed ? COMPACT : limit(expanded);
    root.style.setProperty('--rail-expanded-w', `${expanded}px`);
    root.toggleAttribute('data-rail-collapsed', collapsed);
    grip.setAttribute('aria-valuenow', String(w));
    grip.setAttribute('aria-valuetext', collapsed ? '最小化' : `${w}px`);
  };
  const save = () => {
    try {
      localStorage.setItem(EXPANDED_KEY, String(expanded));
      localStorage.setItem(KEY, String(collapsed ? COMPACT : expanded));
    } catch {}
  };
  reopen = () => { collapsed = false; apply(); save(); };
  const reset = () => { expanded = base; reopen(); };
  const narrow = matchMedia('(max-width: 560px)'); // the rail sits under the page there and has no compact form
  toggle = () => {
    if (narrow.matches) return false;
    collapsed = !collapsed;
    apply();
    save();
    // Keep the keyboard where the eye is: focus on something just hidden moves to what now stands in its place.
    const a = document.activeElement;
    if (a && a !== document.body && !a.getClientRects().length) (collapsed ? a.closest('.rail')?.querySelector('.rail-expand') : grip)?.focus();
    return true;
  };
  grip.setAttribute('aria-valuemin', String(COMPACT));
  grip.setAttribute('aria-valuemax', String(MAX));
  apply();
  addEventListener('resize', apply);

  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.focus();
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const before = { collapsed, expanded };
    let anchorX = e.clientX;
    let anchorWidth = collapsed ? COMPACT : limit(expanded);
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const raw = anchorWidth + ev.clientX - anchorX;
      if (collapsed) {
        if (raw < COMPACT + REOPEN_PULL) return;
        collapsed = false;
        expanded = limit(expanded + raw - COMPACT - REOPEN_PULL);
        anchorX = ev.clientX;
        anchorWidth = expanded;
      } else if (raw <= MIN - SNAP_PAST_MIN) {
        collapsed = true;
        expanded = before.expanded;
        anchorX = ev.clientX;
        anchorWidth = COMPACT;
      } else expanded = limit(raw);
      apply();
    };
    const up = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      grip.removeEventListener('lostpointercapture', up);
      if (ev.type === 'pointercancel') {
        ({ collapsed, expanded } = before);
        apply();
      }
      if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
      document.body.classList.remove('resizing');
      save();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
    grip.addEventListener('lostpointercapture', up);
  });
  grip.addEventListener('dblclick', reset);
  grip.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 10;
    const now = limit(expanded);
    if (e.key === 'ArrowLeft') {
      if (!collapsed && now === MIN) collapsed = true;
      else if (!collapsed) expanded = limit(now - step);
    } else if (e.key === 'ArrowRight') {
      if (collapsed) collapsed = false;
      else expanded = limit(now + step);
    } else if (e.key === 'Home') { expanded = base; collapsed = false; }
    else return;
    e.preventDefault();
    e.stopPropagation();
    apply();
    save();
  });
}
