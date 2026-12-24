// What of the screen can be seen, and where the page that is read stands in it. All that is about the iPhone's keyboard is here.
// The document itself never scrolls. A document that scrolls is moved by iOS with every letter that goes into a box stuck to
// its end, and by its own keyboard, and the box is then somewhere else than was reckoned. So everything lies in #app, which is
// laid over exactly what is not covered, and only the page in it scrolls. One rule for what is read: it stays where it is.
const FIELDS = 'textarea, input:is([type=text], [type=password], [type=tel])';
/** The keyboard, and not only the strip of keys that iPadOS shows for a real one. */
const KEYBOARD = 80;
const NEAR = 3; // px that still count as "at the end"

/**
 * What is taken from a screen `full` px high: `top` was pushed out of sight above, `kb` is covered below.
 * height, offset, scale: as the browser says it (visualViewport).
 */
export function taken({ full, height, offset, scale = 1 }) {
  const large = scale > 1.01; // made larger with two fingers: what is outside is out of sight, not covered
  const top = large ? 0 : Math.min(Math.max(0, Math.round(offset)), full);
  return { top, kb: Math.max(0, Math.round(full - top - height * scale)) };
}

const root = globalThis.document?.documentElement;
const view = globalThis.visualViewport;
const at = (id) => document.getElementById(id);
const isField = (n) => !!n?.matches?.(FIELDS);
let app = null;
let had = null; // the page that is read, as it was laid out last: { top, height, y } (null: it only stands there now)
let laid = { top: 0, kb: 0 };
const asking = () => root.classList.contains('asking');

/** Something that scrolls: how far it is, and moving it. */
export class Pane {
  /** How far it was when it was seen last. */
  was = 0;
  constructor(node) {
    this.node = node;
    this.onScroll(() => { this.was = node.scrollTop; });
  }
  get y() { return this.node.scrollTop; }
  get end() { return Math.max(0, this.node.scrollHeight - this.node.clientHeight); }
  /** How much there is below. */
  get left() { return this.end - this.node.scrollTop; }
  to(y) {
    this.node.scrollTop = y;
    this.was = this.node.scrollTop;
    if (page === this && had) had.y = this.was;
  }
  by(dy) { this.to(this.node.scrollTop + dy); }
  toEnd() { this.to(this.end); }
  /** How far down on it `n` stands, whatever movement it is coming in with. */
  topOf(n) { return n && n !== this.node ? n.offsetTop + this.topOf(n.offsetParent) : 0; }
  onScroll(act) { this.node.addEventListener('scroll', act, { passive: true }); }
  /** Do `change` to what is on it; what is being read stays under the eyes, whatever became longer above it. */
  steady(change) {
    if (this.node.scrollTop < 1) return change();
    const { top: from, bottom, height } = this.node.getBoundingClientRect();
    const top = Math.max(from, app?.getBoundingClientRect().top ?? from); // a page begins above what can be seen (deck.css: --over)
    const size = height / this.node.offsetHeight || 1; // it may be on its way between a card and a page
    const marks = [];
    for (const n of this.node.querySelectorAll('.md > *, .step, .did, .ask, .box, .said, header')) {
      const r = n.getBoundingClientRect();
      if (r.top >= bottom) break;
      if (r.height && r.bottom > top) marks.push([n, r.top]);
    }
    change();
    const mark = marks.find(([n]) => n.isConnected && n.offsetParent);
    const moved = mark ? (mark[0].getBoundingClientRect().top - mark[1]) / size : 0;
    if (Math.abs(moved) >= 1) this.by(moved);
  }
}

/** The page that is read now (null: none, all of them are looked at). It gives way to the keyboard; nothing else does. */
export let page = null;
export function stand(pane) {
  if (page === pane) return;
  [page, had] = [pane, null];
  // Measured when all that comes with it has been written, too.
  if (pane) queueMicrotask(() => page === pane && (fitBar(), had ?? know()));
}
const know = () => { had = { top: laid.top, height: page.node.clientHeight, y: page.y }; };
/** Something is being written at the bar: the page is only read now, and does not move by itself. */
export const writing = () => isField(document.activeElement) && at('bar').contains(document.activeElement);
/** The whole screen, also while a part of it is covered. */
export const full = () => parseFloat(root.style.getPropertyValue('--full')) || app.clientHeight;

/** Which letter of `field` is under the finger (null: the browser cannot say). */
function letterAt(field, { clientX, clientY }) {
  // WebKit counts from the start of the piece it keeps the words in, and typing makes a piece of every line. Given anew they are one.
  const [words, y] = [field.value, field.scrollTop];
  field.value = '';
  field.value = words;
  field.scrollTop = y;
  const place = document.caretPositionFromPoint?.(clientX, clientY);
  return place?.offsetNode === field ? place.offset : null;
}
let spot = null; // where in its field the cursor was put: { field, y }, until something is written
/**
 * Write in `field`, where it was pressed (`press`) or at its end. Told not to scroll, iOS leaves the page alone; else it puts the
 * field in the middle of the screen, wherever it was. Has to happen in the press itself, or no keyboard comes.
 */
export function write(field, press = null) {
  const letter = press && field.value ? letterAt(field, press) : null;
  field.focus({ preventScroll: true });
  spot = null;
  if (letter !== null) {
    field.setSelectionRange(letter, letter);
    spot = { field, y: field.scrollTop + press.clientY - field.getBoundingClientRect().top };
  }
  cursorSeen(field);
}
const LINE = 28;
/** The field has got another size: the cursor is still seen in it. */
export function cursorSeen(field) {
  if (field !== document.activeElement) return;
  const y = field.selectionEnd === field.value.length ? field.scrollHeight : spot?.field === field ? spot.y : null;
  if (y !== null) field.scrollTop = Math.max(Math.min(field.scrollTop, y - LINE), y + LINE - field.clientHeight);
}

let pressing = false;
/** Do it when the press that is going on has done its work: what is pressed must not move away between down and up. */
export const afterPress = (act) => (pressing ? addEventListener('mouseup', () => setTimeout(act), { once: true, capture: true }) : setTimeout(act));

let size = { w: 0, h: 0 }; // of the whole screen, whatever is covered of it
let onSize = () => {};
/** The room has changed: at its end the page stays there; else what is on it stays where it is on the screen. */
function fit() {
  const [w, h] = [document.body.clientWidth, document.body.clientHeight];
  // While something is written only a phone that was turned has another screen: a browser may make the page smaller for its keyboard.
  if (w !== size.w || (h !== size.h && !laid.kb && !laid.top)) {
    size = { w, h };
    root.style.setProperty('--full', `${h}px`);
    onSize();
  }
  if (!page) return;
  if (!had) return know();
  const now = { top: laid.top, height: page.node.clientHeight };
  if (now.top === had.top && now.height === had.height) return;
  const atEnd = page.node.scrollHeight - had.height - had.y < NEAR;
  const y = had.y + now.top - had.top;
  had = { ...now, y: had.y };
  page.to(atEnd ? page.end : y);
}

/** The bar lies over the page, which softens and ends above it (phone.css, glass.css: --foot). */
function fitBar() {
  if (!page || asking()) return;
  const high = `${at('bar').offsetHeight}px`;
  const fits = (n) => n.style.getPropertyValue('--foot') === high;
  if (!fits(at('low'))) at('low').style.setProperty('--foot', high);
  if (fits(page.node)) return;
  const atEnd = page.left < NEAR;
  page.node.style.setProperty('--foot', high);
  if (atEnd) page.toEnd();
}

function lay({ top, kb }) {
  if (top === laid.top && kb === laid.kb) return;
  laid = { top, kb };
  root.style.setProperty('--top', `${top}px`);
  root.style.setProperty('--kb', `${kb}px`);
  root.classList.toggle('typing', top + kb > KEYBOARD);
  fit();
  const field = document.activeElement;
  if (!isField(field)) return;
  const r = field.getBoundingClientRect();
  // An answer that is written over the cards: its part of the bar scrolls by itself.
  const board = field.closest('.panel .roll');
  if (board) {
    const b = board.getBoundingClientRect();
    if (r.bottom > b.bottom - 12) board.scrollTop += r.bottom - b.bottom + 12;
    else if (r.top < b.top + 12) board.scrollTop += r.top - b.top - 12;
  }
  // Written in on the page itself: in sight, between the top and the bar.
  if (!page?.node.contains(field)) return;
  const low = Math.min(page.node.getBoundingClientRect().bottom, at('bar').getBoundingClientRect().top) - 12;
  if (r.bottom > low) page.by(r.bottom - low);
  else if (r.top < laid.top + 12) page.by(r.top - laid.top - 12);
}

// ---- looking what can be seen ----
let frame = 0;
let said = '';
let calm = 0; // frames without a change
function look() {
  frame = 0;
  // Nothing is written: nothing is covered, whatever iOS says; it has been seen to stay wrong after the keyboard has gone.
  if (!isField(document.activeElement)) return lay({ top: 0, kb: 0 });
  const now = taken({ full: document.body.clientHeight, height: view.height, offset: view.offsetTop, scale: view.scale });
  const says = `${now.top}|${now.kb}`;
  calm = says === said ? calm + 1 : 0;
  said = says;
  // Said twice: iOS has done moving it. On the way there it does that better by itself.
  if (calm) lay(now);
  if (calm < 20) frame = requestAnimationFrame(look);
}
/** Look again, until nothing changes any more. */
export function watch() {
  calm = 0;
  if (!isField(document.activeElement)) look();
  else frame ||= requestAnimationFrame(look);
}
/** A screen has just been drawn: measured before it is shown. */
export function settle() {
  watch();
  fitBar();
  fit();
}

/** The document is where it belongs; iOS may leave it moved when the keyboard goes. */
const back = () => !isField(document.activeElement) && view.scale <= 1.01 && (scrollY || scrollX) && scrollTo(0, 0);

/** `sized`: the screen itself has another size now (turned on its side). */
export function start({ sized = () => {} } = {}) {
  app = at('app');
  onSize = sized;
  addEventListener('mousedown', () => { pressing = true; }, true);
  addEventListener('mouseup', () => { pressing = false; }, true);
  document.addEventListener('mousedown', (e) => {
    const field = e.target.closest?.(FIELDS);
    if (!field || field.disabled || field === document.activeElement) return;
    e.preventDefault();
    write(field, e);
  });
  // Scrolling does not go up through the tree: heard on the way down.
  app.addEventListener('scroll', (e) => { if (had && e.target === page.node) had.y = page.node.scrollTop; }, { passive: true, capture: true });
  const seen = new ResizeObserver(() => {
    fitBar();
    fit();
  });
  seen.observe(app);
  seen.observe(at('bar'));
  addEventListener('scroll', back);
  for (const kind of ['resize', 'scroll']) view.addEventListener(kind, watch);
  document.addEventListener('focusin', (e) => isField(e.target) && watch());
  document.addEventListener('input', () => {
    spot = null;
    watch();
  });
  // Gone at once: the keyboard slides away over what already lies there.
  document.addEventListener('focusout', () => {
    afterPress(watch);
    setTimeout(back, 400);
  });
  addEventListener('pageshow', watch);
  // iOS does not always say it: while something is written, it is looked at anyway. A field can also vanish with its screen.
  setInterval(() => (isField(document.activeElement) || laid.kb || laid.top) && watch(), 250);
}
