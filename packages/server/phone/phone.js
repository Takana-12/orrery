// The phone's page: keeps the PC's state coming, and shows the screen the address asks for.
//   #/       all pages (overview.js)       #/w/<id>   one piece of work (work.js)       not let in yet: pair.js
import { sendWaiting } from '/composer.js';
import { ctx, isNew, newId, pageHash } from '/context.js';
import { deck } from '/deck.js';
import { $ } from '/dom.js';
import { Finished, UNDO_MS } from '/finished.js';
import { morph, start as startGlass } from '/glass.js';
import { ask, follow } from '/link.js';
import { Outbox } from '/outbox.js';
import { hooks, overview } from '/overview.js';
import { rowsOf } from '/pages.js';
import { pairScreen } from '/pair.js';
import { rowOf } from '/sheet.js';
import { Pane, page, settle, stand, start } from '/stage.js';
import { Uploads, smallerPhoto } from '/uploads.js';
import { workScreen } from '/work.js';

let fromPc = null; // the state the PC sent last
let skew = 0; // the PC's clock minus this phone's
let lineWhy = null;
let seenAt = null; // when the PC was last heard
let screen = null;
const root = document.documentElement;
ctx.now = () => Date.now() + skew;
ctx.draw = draw;
ctx.go = go;
ctx.renamed = (from, to) => {
  if (from === to) return;
  // Its card, its place among the others, and its page if that is read.
  deck.rename(from, to);
  ctx.order = ctx.order.map((id) => (id === from ? to : id));
  if (location.hash === pageHash(from)) go(pageHash(to), 'next');
};
start({ sized: () => deck.measure() });
startGlass();
deck.start($('deck'), $('edges'), hooks);
deck.measure();

ctx.outbox = new Outbox({
  storage: localStorage,
  post: ask,
  newId: () => crypto.randomUUID(),
  onDone(e, body) {
    // Answered: it goes on now, not only when the next push says so.
    if (e.kind === 'answer' && fromPc) {
      const item = fromPc.items.find((i) => i.id === e.about);
      const items = fromPc.items.filter((i) => i !== item);
      const goesOn = item && ![...items.map((i) => i.sessionId), ...[...fromPc.running, ...fromPc.done].map((s) => s.id)].includes(item.sessionId);
      fromPc = { ...fromPc, items, running: [...fromPc.running, ...(goesOn ? [{ id: item.sessionId, title: item.title, project: item.project, provider: item.provider, state: 'running', since: ctx.now(), unread: false, steps: 0, snippet: null, activity: null }] : [])] };
    }
    if (e.kind === 'start' && body?.sessionId) {
      // The page that was made for what was sent is the page of the new work.
      ctx.born.set(body.sessionId, { ...sent(e), id: body.sessionId, state: 'queued', knownAt: Date.now() });
      ctx.renamed(newId(e), body.sessionId);
    }
    ctx.finished.accepted(e);
    draw();
    screen?.reload?.();
  },
  onChange: () => draw(),
});
ctx.finished = new Finished({ outbox: ctx.outbox, onNews: () => setTimeout(draw, UNDO_MS + 50) }); // the way back is offered for a while
ctx.uploads = new Uploads({ storage: localStorage, post: ask, newId: () => crypto.randomUUID(), prepare: smallerPhoto, onChange: () => { sendWaiting(); draw(); } });
setInterval(() => ctx.outbox.pump(), 4000);

const wake = follow(
  (push) => {
    fromPc = push.home;
    ctx.heard = performance.now();
    ctx.finished.pushed(fromPc);
    skew = push.now - Date.now();
    seenAt = Date.now();
    draw();
  },
  (state, why = null) => {
    const back = state === 'on' && ctx.line !== 'on';
    ctx.line = state;
    lineWhy = why;
    if (state === 'unpaired' && !(screen?.name === 'pair')) show();
    if (back) {
      ctx.outbox.pump();
      if (screen?.name === 'pair') show();
      else screen?.reload?.();
    }
    draw();
  },
);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  wake();
  draw();
});
addEventListener('online', () => wake());
setInterval(() => !document.hidden && draw(), 30_000); // the "N分前"

// ---- which screen -------------------------------------------------------------------------------------------

let shown = null; // the address that is shown
let carried = false; // iOS has already drawn the turn itself (a stroke from the edge of the screen)
/** `how` 'next' | 'back': turned to from the page beside it; pages take each other's place, "back" leads to the overview. 'away': the page was put away. */
function go(hash, how = null) {
  if (location.hash !== hash) {
    if (how === 'next' || how === 'back') location.replace(hash);
    else location.hash = hash;
  }
  show(how);
}
function show(how = null) {
  shown = location.hash;
  const work = shown.match(/^#\/w\/([\w-]+)$/);
  const out = ctx.line === 'unpaired';
  const grow = morph($('bar'));
  screen?.leave?.();
  const next = out ? pairScreen({ again: show, paired: wake, here: (s) => screen === s }) : work ? workScreen(work[1]) : overview();
  next.shown = () => screen === next;
  screen = next;
  $('plain').hidden = !out;
  if (out) {
    deck.clear();
    stand(new Pane($('plain')));
  }
  $('none').hidden = !!ctx.home || out || !!work;
  screen.arrive?.(how);
  if (carried) deck.skip();
  carried = false;
  drawNow();
  settle();
  grow();
}
let drawing = false;
function draw() {
  // Bursts of changes are one drawing.
  if (drawing) return;
  drawing = true;
  queueMicrotask(drawNow);
}
/** What is known of work that this phone has asked for, until the PC tells more. Named as the PC will name it. */
function sent(e) {
  const { projectId, text } = e.body;
  return { id: newId(e), title: text?.trim().replace(/\s+/g, ' ').slice(0, 40) || '添付の作業', project: ctx.home?.projects.find((p) => p.id === projectId)?.name ?? '', provider: 'claude', state: e.state === 'sending' ? 'sending' : 'unsent', since: e.at + skew, unread: false, steps: 0, snippet: null, activity: null };
}
function order() {
  const { born, home, outbox } = ctx;
  for (const [id, s] of born) if (isNew(id) || Date.now() - s.knownAt > 20_000 || (home && [...home.running, ...home.done, ...home.items.map((i) => ({ id: i.sessionId }))].some((x) => x.id === id))) born.delete(id);
  for (const e of outbox.entries) if (e.kind === 'start') born.set(newId(e), sent(e));
  for (const s of home?.done ?? []) if (s.unread) ctx.fresh.add(s.id);
  if (home) ctx.rows = rowsOf(home, ctx.now(), { fresh: ctx.fresh, sent: [...born.values()], stuck: outbox.entries.filter((e) => e.kind === 'send' && e.state !== 'sending').map((e) => e.about), known: (id) => rowOf(ctx.works.get(id)) });
}
function drawNow() {
  drawing = false;
  ctx.finished.check();
  ctx.home = ctx.finished.over(fromPc);
  order();
  const { line } = ctx;
  const bar = $('line');
  const lost = line !== 'on' && line !== 'unpaired';
  if (root.classList.contains('lined') !== lost) {
    const change = () => root.classList.toggle('lined', lost);
    if (page) page.steady(change);
    else change();
    deck.measure();
  }
  bar.hidden = !lost;
  bar.classList.toggle('bad', line === 'refused');
  bar.textContent = line === 'refused' ? lineWhy : `PCとつなぎ直しています${seenAt ? `（${new Date(seenAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}時点の表示）` : '。Tailscaleがオンか確認してください'}`;
  screen?.update();
}
addEventListener('popstate', (e) => { carried = !!e.hasUAVisualTransition; });
addEventListener('hashchange', () => location.hash !== shown && show());
if (location.hash === '#/new') history.replaceState(null, '', '#/'); // kept from an older version
show();
