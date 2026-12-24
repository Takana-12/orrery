// One piece of work as a page: what was asked last, how it is going, its requests, what came back. It is made once and stays
// what it is, whether it is looked at small as a card or fills the screen (deck.js moves it); what stands below it to press
// is work.js. A page that is read keeps its place. One that is only a card shows where the work is now.
import { ctx, isNew, newId } from '/context.js';
import { el, fill, icon, markdown, say, sync } from '/dom.js';
import { waitList } from '/asks.js';
import { ask } from '/link.js';
import { Pane, page, writing } from '/stage.js';
import { storyView } from '/story.js';
import { PROVIDER, ago, busy, clock, joined, lampOf, lasting, preceded } from '/view.js';

/** Fetch a page's content ahead of time or again. Answers it, or null (`gone`: there is no such work). */
const loading = new Map();
function fetchWork(id) {
  // Only what is new of its story is asked for: it is read again with everything the agent does.
  const had = ctx.works.get(id)?.story;
  const job = loading.get(id) ?? ask(`/p/work/${id}?after=${had?.entries.at(-1)?.seq ?? 0}`).then((r) => {
    loading.delete(id);
    if (r.status === 200) {
      r.body.story = joined(ctx.works.get(id)?.story ?? had, r.body.story);
      ctx.works.delete(id);
      ctx.works.set(id, { ...r.body, heard: performance.now() });
      r.body = ctx.works.get(id);
      while (ctx.works.size > 24) ctx.works.delete(ctx.works.keys().next().value);
    }
    return r;
  });
  loading.set(id, job);
  return job;
}

/** A page as it would stand on a list (null: it is not known). */
export const rowOf = (work) => (work ? { ...work, steps: work.steps.filter((x) => !x.done).length } : null);

const sheets = new Map(); // the ones used last are at the end
const KEEP = 14;
export function sheetOf(id) {
  const s = sheets.get(id) ?? makeSheet(id);
  sheets.delete(id);
  sheets.set(id, s);
  for (const [k, old] of sheets) {
    if (sheets.size <= KEEP) break;
    if (old !== s && !old.node.isConnected) sheets.delete(k); // this one is only about to be laid on its card
  }
  return s;
}

function makeSheet(id) {
  let work = ctx.works.get(id) ?? null;
  let gone = null;
  let asking = false;
  let open = false; // read now, over the whole screen
  const node = el('article', { class: 'sheet' });
  const pane = new Pane(el('div', { class: 'pane' }, node));
  const lamp = el('span', { class: 'lamp' });
  const title = el('h1', { tabindex: '-1' });
  const state = el('div', { class: 'small' });
  const [notes, asks, request, pend, held, reply, steps] = Array.from({ length: 7 }, () => el('div'));
  const gist = el('p', { class: 'calm' }); // all there is to read until the page itself has come
  const tale = storyView(id, async () => {
    const r = await ask(`/p/work/${id}/story?before=${work.story.entries[0]?.seq ?? 0}`);
    if (r.status !== 200) return false;
    work.story = preceded(work.story, r.body);
    pane.steady(paint);
    return true;
  });
  const wroteAt = el('time', { class: 'small' }); // when the latest answer was written
  const [asked, unsent] = [waitList(asks), waitList(pend)];
  /** Drawn again only when it says something else: what was opened or selected in it stays so. */
  const drawn = new Map();
  const put = (box, says, ...kids) => {
    const sig = JSON.stringify(says);
    if (drawn.get(box) === sig) return;
    drawn.set(box, sig);
    fill(box, ...kids.map((k) => (typeof k === 'function' ? k() : k)));
  };
  const head = el('header', {}, lamp, el('div', {}, title, state));
  // In the order it happened: asked, on the way, what Orrery noted, what waits for the human, what came back.
  fill(node, head, gist, request, tale.node, notes, asks, reply, steps, held, pend);

  // ---- following it: the end stays in sight as it grows, until the human scrolls away or begins to write ----
  let following = false;
  let landed = null; // what it was opened at: another request, or its end, is another place to begin
  let behind = false; // opened before the latest of it was here: nobody has begun to read that yet
  let putAt = -1; // where the page was put by itself
  let lastY = 0;
  let tail = '';
  let lay = 0; // so far down it was when it was taken off the screen, where the browser forgets it
  let stuck = null; // the instruction that did not reach the PC and waits for the human, at the end of the page
  const again = () => {
    if (lay) pane.to(lay);
    lay = 0;
  };
  const more = (is) => me.onMore(is, !!stuck);
  /** What waits at the end is not found by whoever begins above: the way there is shown. */
  const way = () => open && stuck && pane.left >= 60 && more(true);
  /** What is left free above the first line, for the clock of the phone. */
  const above = () => parseFloat(getComputedStyle(node).paddingTop) || 12;
  function toEnd() {
    // A long text, or a request, that has just come is read from its beginning; what was said here is seen, and what came of it.
    const top = !(open && pend.firstChild) && [asks.firstChild, !reply.hidden && !work?.replyBefore && reply.firstChild, tale.lastSaid()].find((n) => n?.offsetParent);
    const y = top ? pane.topOf(top) - above() : Infinity;
    pane.to(Math.max(open ? pane.y : 0, Math.min(pane.end, y))); // never back up while it is read: that is the human's to do
    putAt = lastY = pane.y;
    following = true;
    more(pane.left >= 60);
  }
  pane.onScroll(() => {
    if (!open) return;
    const up = pane.y < lastY;
    lastY = pane.y;
    if (Math.abs(pane.y - putAt) < 4) return;
    putAt = -1;
    following = pane.left < (up ? 3 : 60); // the first move up lets go of the end
    if (following) more(false);
  });
  /** Opened to be read: the page stays there, and does not run on to the end below it. */
  node.addEventListener('click', (e) => {
    const row = e.target.closest('summary, .said');
    if (!row) return;
    const opens = row.matches('.said') ? row.getAttribute('aria-expanded') === 'true' : !row.parentNode.open; // a fold turns after the click
    following = !opens && pane.left < 60;
    putAt = -1;
  });
  /** After something was added: go along with it, or show that there is more below. */
  const grown = () => {
    if (!landed || gone || !work) return;
    const was = tail;
    tail = [work.story.turn, work.story.entries.at(-1)?.seq, reply.hidden, waiting().map((i) => i.id), stuck].join();
    if (!open) return void (was !== tail && goingOn() && toEnd());
    if (following && !writing()) return toEnd();
    if (!was || was === tail || pane.left <= 60) return;
    following = false; // it came while something was written: gone to when the human wants to
    more(true);
  };
  const stage = () => `${work.story.turn}|${goingOn()}`;
  /** Work that is going on, or stopped on the way, begins where it is now; finished work at its beginning. */
  const land = () => {
    if (!work || !node.isConnected) return;
    // The page that is read is not taken away from under the eyes, whatever comes.
    if (landed === stage() || (open && landed && !behind)) return;
    landed = stage();
    following = false;
    pane.to(0);
    if (goingOn()) toEnd();
    grown();
    way();
  };

  const waiting = () => ctx.home?.items.filter((i) => i.sessionId === id) ?? [];
  const live = () => (ctx.home && [...ctx.home.running, ...ctx.home.done].find((s) => s.id === id)) ?? null;
  /** What was heard last counts: just after an instruction, the page itself is ahead of the list. */
  const ahead = () => !!work && work.heard > ctx.heard && !!live() && live().rev !== work.rev;
  const now = () => (ahead() ? rowOf(work) : live() ?? rowOf(work) ?? ctx.born.get(id) ?? null);
  const goingOn = () => waiting().length > 0 || (!!work && (busy(work) || work.state === 'stopped'));

  async function load() {
    if (asking || isNew(id)) return;
    asking = true;
    const r = await fetchWork(id);
    asking = false;
    if (r.status === 200) {
      work = r.body;
      gone = null;
      if (!live()) ctx.draw(); // on no list: only now is it known what it is
      if (open && work.unread && !document.hidden) void ask(`/p/work/${id}/seen`, {});
      const change = () => (paint(), draw());
      if (open) (pane.steady(change), grown(), land());
      else change();
      behind = false;
    } else if (r.status === 404) {
      gone = 'この作業は見つかりません';
      draw();
    } else return; // no answer: asked again with the next that is heard of the PC, not without pause
    me.onLoad();
  }

  function paint() {
    put(notes, [work.error, work.notes], work.error && el('div', { class: 'box err' }, work.error), work.notes.map((n) => el('details', { class: 'sys' }, el('summary', {}, icon('info'), el('span', {}, n.text.split('\n')[0])), el('p', { class: 'small' }, n.text))));
    // What was asked: two lines of it, all of it on a tap.
    put(request, [work.request, work.requestFiles], work.request && saidBox(work.request), work.requestFiles?.length > 0 && el('div', { class: 'sentfiles' }, work.requestFiles.map((n) => el('span', { class: 'small' }, icon('file'), n))));
    const { story } = work;
    // While it goes on (and when it stopped on the way) its words are in the story, the last ones too.
    const going = busy(work) || work.state === 'stopped';
    tale.draw(story, going, (!open || behind) && landed !== stage());
    put(reply, [work.reply, busy(work)], () => (work.reply ? [markdown(work.reply), wroteAt] : !busy(work) && !story.entries.length && el('p', { class: 'calm' }, 'まだ返答はありません')));
    reply.hidden = going && !work.replyBefore && story.entries.some((e) => e.seq === story.reply);
    // An answer to what was asked before stands above the new request, as in any conversation.
    if ((request.previousSibling === reply) !== !!work.replyBefore) (work.replyBefore ? request.before(reply) : asks.after(reply));
    const left = work.steps.filter((x) => !x.done);
    put(steps, left, left.length > 0 && el('section', { class: 'yours' }, el('h2', {}, icon('user'), 'PCでのあなたの作業'), el('ul', {}, left.map((x) => el('li', {}, x.title, x.detail && el('div', { class: 'small' }, x.detail))))));
  }

  const saidBox = (words) => {
    const box = el('button', { type: 'button', class: 'said', 'aria-expanded': 'false', 'aria-label': '最後に出した指示', onclick: () => box.setAttribute('aria-expanded', String(box.getAttribute('aria-expanded') !== 'true')) }, el('span', {}, words));
    return box;
  };

  function draw() {
    if (gone) return void (node.firstChild.isConnected && fill(node, el('p', { class: 'calm none' }, gone)));
    const s = now();
    const items = waiting();
    if (!s) say(title, ctx.home?.items.find((i) => i.sessionId === id)?.title ?? '読み込んでいます…');
    else {
      const shown = items.length ? { ...s, state: 'waiting_for_user' } : s;
      const look = lampOf(shown);
      if (lamp.dataset.sig !== look.icon + look.tone) {
        lamp.dataset.sig = look.icon + look.tone;
        fill(lamp, icon(look.icon, `${look.tone}${look.spin ? ' spin' : ''}`));
      }
      say(title, s.title);
      say(state, [s.project, s.provider && s.provider !== 'claude' && PROVIDER[s.provider], look.word, busy(shown) && !items.length && lasting(s.since, ctx.now()), s.state === 'done' && ago(work?.replyAt ?? s.since, ctx.now()), s.guarded === 'strict' && '厳格モード'].filter(Boolean).join('・'));
      // This moment, at the end of the story; its own last words, and what Orrery noted, stand there already.
      const act = live()?.activity?.text ?? '';
      const words = work?.story.entries.at(-1)?.said;
      tale.doing(shown.state !== 'running' ? null : words?.trimStart().startsWith(act) || work?.notes.some((n) => n.text.startsWith(act)) ? '' : act);
    }
    asked(items);
    const mine = isNew(id) ? ctx.outbox.entries.filter((e) => newId(e) === id) : ctx.outbox.of(id);
    unsent(mine.filter((e) => ['send', 'start'].includes(e.kind)));
    stuck = mine.findLast((e) => e.kind === 'send' && e.state !== 'sending')?.id ?? null;
    gist.hidden = !!work || isNew(id);
    say(gist, work ? '' : s?.snippet ?? '');
    if (!work) return;
    say(wroteAt, work.replyAt ? clock(work.replyAt, ctx.now()) : '');
    sync(held, work.held ? [work.held] : [], () => 'held', (t) => `${t}|${mine.filter((e) => e.kind === 'unsend').map((e) => e.state)}`, (t) => el('div', { class: 'box' },
      el('p', { class: 'small' }, '今の作業が終わったら送ります'), el('p', {}, t),
      el('button', { type: 'button', disabled: mine.some((e) => e.kind === 'unsend' && e.state === 'sending'), onclick: () => ctx.outbox.add({ kind: 'unsend', path: `/p/work/${id}/unsend`, body: {}, about: id }) }, '取り消す')));
  }

  const written = new MutationObserver(() => me.onChange());
  written.observe(node, { childList: true, characterData: true, subtree: true });
  const me = {
    id,
    pane,
    node: pane.node,
    /** Its name, as it stands on the page. */
    head,
    title,
    get work() { return work; },
    get gone() { return gone; },
    now,
    load,
    /** Asked first: it waits for the human, or it is on its way. */
    get busy() { return waiting().length > 0 || (!!now() && busy(now())); },
    /** There is more below than is seen (work.js shows the way there); and whether it waits for the human. */
    onMore: (_is, _stuck) => {},
    /** The PC's word on it came: for its bar. */
    onLoad: () => {},
    /** What stands on it has changed (`changed`: the same, asked before that was told): for whoever lays it out as a card. */
    onChange: () => {},
    changed: () => written.takeRecords().length > 0,
    /** The PC's state came, or something was done here. want: its page is to be there. live: and to be as new as can be. */
    update({ want = false, live: fresh = false } = {}) {
      if (open) (pane.steady(draw), grown());
      else draw();
      const l = live();
      const old = () => l && !ahead() && (fresh ? l.rev !== work.rev : l.state !== work.state);
      if (!gone && (work ? (fresh || want) && old() : want)) void load();
      else if (open) land();
    },
    /** It is laid on a card, perhaps not for the first time. */
    anew() {
      lay = pane.was;
    },
    /** As a card: what is on it has been laid out, and it shows where the work is now. */
    settle() {
      if (!open) (again(), grown(), land());
    },
    /** It is over the whole screen now, and read. */
    read() {
      again();
      open = true;
      behind = !!work && !!live() && live().rev !== work.rev;
      for (const n of asks.children) delete n.dataset.sig; // drawn anew: what was filled in over the cards stands here, too
      draw();
      land();
      way();
      following = goingOn() && pane.left < 60;
      void load();
    },
    leave() {
      open = false;
      if (work && landed) landed = stage(); // what happened while it was read has been seen: it lies there as it was left
      me.onMore = me.onLoad = () => {};
    },
    /** Its end, and along with it from now on. */
    toEnd() {
      pane.toEnd();
      following = true;
      more(false);
    },
    /**
     * How much further up its page lies on the card than when it is read (px of the page): its name is written above the card, and
     * the room for the bar is not needed there. room: how much of the card is seen, when what waits for the human covers the rest.
     */
    lead(room = Infinity) {
      const first = [...node.children].find((n) => n !== head && n.offsetHeight);
      const top = (first ? first.offsetTop : 0) - 24 - pane.y;
      if (asks.firstChild) return Math.max(top, asks.offsetTop - pane.y - room);
      if (top > 0 || pane.left > 4) return Math.max(0, top);
      return Math.max(top, 40 - (parseFloat(getComputedStyle(node).paddingBottom) || 40));
    },
  };
  if (work) paint();
  return me;
}
