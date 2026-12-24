// How the pages of the phone move, measured while real touches move them (phone-screen.mjs): that they stay with the finger, go
// on as fast as it was, can be caught on the way, give at their ends and never jump; what throwing one up does; that glass
// stays where it belongs; and that a movement makes the browser lay out the pages only a few times.
// What can be done on them is phone-ui.mjs. Leaves pictures in the folder it names.
// Run: npm run test:phone-ui
import assert from 'node:assert/strict';
import { nativeTheme } from 'electron';
import { phoneScreen, run, sleep } from './phone-screen.mjs';

const LONG = Array.from({ length: 14 }, (_, i) => `### ${i + 1}つ目\n\n${'読み進めるための、少し長い段落です。'.repeat(5)}`).join('\n\n');
const near = (is, wanted, by, what) => assert.ok(Math.abs(is - wanted) <= by, `${what}: ${is}, not ${wanted} (±${by})`);
const most = (list) => Math.max(...list.map(Math.abs));
/** A page: over the whole screen, and so far above it that its round corners are out of sight. */
const OVER = 66;
const FULL = { left: 0, top: -OVER, right: 375, bottom: 740 };

run(async (ready) => {
  const t = await phoneScreen();
  ready(t);
  const { w, ids, page, js, cdp, size, load, frames, until, shot, middle, touch, drag, flick, press, tap, pressed, pages, step } = t;
  const { core } = w.app;
  const { state, rest } = pages;
  const pick = async (id) => {
    await tap(`.tabs [data-tab=${id}]`);
    assert.equal(await js(`document.querySelector('.tabs [aria-selected=true]').dataset.tab`), id, `${id} is shown`);
    await rest();
  };
  /** Where this card is now. */
  const at = (id) => js(`(({ left, top, right, bottom }) => ({ left, top, right, bottom }))(${pages.card(id)}.querySelector('.face').getBoundingClientRect())`);
  const middleOf = ({ left, top, right, bottom }) => ({ x: (left + right) / 2, y: (top + bottom) / 2 });
  const all = async () => {
    await js(`location.hash = '#/'`);
    await until(`!deck.paged && document.querySelector('#bar .lens')`, 'all pages');
    await rest();
  };
  const yes = async () => {
    await until(`document.querySelector('.popup .go')?.disabled === false`, 'it asks first');
    await tap('.popup .go');
    await until(`!document.querySelector('.popup')`, 'answered');
    await rest();
  };
  /**
   * Draw by so much, and see after each move how far `what` (left, bottom...: of a card) is from where the finger has taken it. It is
   * taken once the finger has gone far enough to mean something. Answers how far off it was, and where it was when it was taken.
   */
  const drawn = async (start, dx, dy, { id, what, steps, hold = null, also = () => {} }) => {
    const [off, along] = [[], what === 'bottom' ? 1 : 0];
    let from = null;
    await drag(start, dx, dy, { steps, hold, each: async (_i, ...finger) => {
      const now = (await at(id))[what];
      if (!from) return void ((await js('deck.moving')) && (from = { finger: finger[along], now }));
      off.push(now - from.now - (finger[along] - from.finger));
      await also();
    } });
    assert.ok(off.length > steps / 2, 'it is taken soon');
    return { off: most(off), taken: from.now };
  };
  /** Glass is what is pressed, never on other glass, never on a page; and what is on it scrolls, not the glass. */
  const glassy = async (where) => {
    const bad = await js(`(() => {
      const seen = [...document.querySelectorAll('body *')].filter((e) => e.checkVisibility());
      return seen.flatMap((e) => {
        const s = getComputedStyle(e);
        const name = e.className || e.tagName;
        return [
          s.backdropFilter !== 'none' && !e.matches('.glass, .edge') && name + ' shines through',
          e.matches('.glass') && e.parentElement.closest('.glass') && name + ' lies on glass',
          e.matches('.glass') && e.closest('.sheet') && name + ' is on a page',
          e.matches('.glass') && /auto|scroll/.test(s.overflowY) && name + ' scrolls',
        ].filter(Boolean);
      });
    })()`);
    assert.deepEqual(bad, [], `${where}: glass where it belongs`);
  };

  /** What a finger would press, all over the screen, although it is not seen; and what is seen over the page that is read. */
  const stray = () => js(`(() => {
    const all = new Set();
    for (let y = 6; y < innerHeight; y += 23) for (let x = 6; x < innerWidth; x += 29) {
      const c = document.elementFromPoint(x, y)?.closest('.card');
      if (c && (deck.paged ? !c.matches('.now') : c.matches('.far'))) all.add(c.card.id);
    }
    if (deck.paged) for (const f of document.querySelectorAll('.card:not(.now) .face')) {
      const r = f.getBoundingClientRect();
      if (f.checkVisibility({ visibilityProperty: true }) && r.right > 1 && r.left < innerWidth - 1) all.add(f.closest('.card').card.id);
    }
    return [...all];
  })()`);
  /** How far down the page of this work is, on its card or read. */
  const down = (id) => js(`deck.sheet('${id}').pane.y`);

  /** What is seen there (px of the page), once it has been drawn: at(x, y) answers its colour. */
  const picture = async (width, height) => {
    await frames(3);
    await sleep(350);
    const taken = await page.capturePage({ x: 0, y: 0, width, height });
    const [dots, k] = [taken.toBitmap(), taken.getSize().width / width];
    const wide = Math.round(width * k);
    return { dots, at: (x, y) => { const i = (Math.round(y * k) * wide + Math.round(x * k)) * 4; return [dots[i + 2], dots[i + 1], dots[i]]; } };
  };
  /** How many dots of two pictures are not alike. */
  const unlike = (a, b) => {
    assert.equal(a.dots.length, b.dots.length);
    let n = 0;
    for (let i = 0; i < a.dots.length; i++) if (Math.abs(a.dots[i] - b.dots[i]) > 1) (n++, i |= 3);
    return n;
  };
  /** How much is seen of what softens the edge under the clock. */
  const soft = () => js(`Number(getComputedStyle(document.querySelector('.edge.high')).opacity)`);
  const inTheme = async (theme) => {
    nativeTheme.themeSource = theme;
    await until(`matchMedia('(prefers-color-scheme: ${theme})').matches`, theme);
    await frames(3); // a page is told of it with the next picture
  };

  /** Two fingers: Safari tells of them (gesturestart, -change, -end), here they are told by hand. Answers how far it is a page. */
  const pinch = (kind, scale) => js(`(() => { const e = new Event('gesture${kind}', { cancelable: true, bubbles: true }); e.scale = ${scale}; document.querySelector('#deck').dispatchEvent(e); return deck.state().p; })()`);

  const works = [];
  for (let i = 1; i <= 9; i++) {
    const s = core.createSession({ projectId: w.app.phone.home().projects.find((p) => p.name === '研究ノート').id, provider: 'claude', title: `調べもの ${i}`, approvalMode: 'auto' });
    w.sink.transcript(s.id, { role: 'user', text: `調べもの ${i} をお願いします` });
    core.sessionUpdate(s.id, { lifecycle: 'running' });
    core.sessionUpdate(s.id, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed', lastText: LONG });
    works.push(s.id);
    await sleep(5); // each at its own time
  }
  w.sink.transcript(ids.run, { role: 'assistant', text: LONG });
  await until(`ctx.rows.done.length === 11 && document.querySelector('.panel .ask') && !deck.moving`, 'eleven results');

  // ---- drawn through ----
  await pick('done');
  let order = await js('deck.order');
  const last = order.length - 1;
  const one = order[6];
  await pages.to(one);
  const home = await at(one);
  await glassy('the cards');
  const right = await drawn(middleOf(home), 130, 2, { id: one, what: 'left', steps: 13 });
  assert.ok(right.off <= 1, `the card stays under the finger: off by ${right.off}`);
  near(right.taken, home.left, 0.1, 'and does not jump to it when it is taken');
  await rest();
  await pages.to(one);
  // To the left it goes into the pile, and the next one comes with the finger.
  const left = await drawn(middleOf(home), -130, 2, { id: order[7], what: 'left', steps: 13 });
  assert.ok(left.off <= 1, `the next one comes with the finger: off by ${left.off}`);
  await rest();
  step('the cards stay under the finger, to the pixel');

  await pages.to(one);
  await flick(middleOf(home), 32, 0, 100);
  await rest();
  assert.equal((await state()).s, 5, 'a small flick: one card, however small');
  await pages.to(order[last]);
  await flick(middleOf(home), 210, 4, 55);
  await rest();
  const far = last - (await state()).s;
  assert.ok(far >= 4 && Number.isInteger(far), `a strong one carries on over several cards (${far})`);
  // Past the end there is nothing: it gives less and less, and comes back.
  await pages.to(order[last]);
  const pulls = [];
  await drag(middleOf(home), -240, 0, { steps: 12, each: async () => pulls.push((await state()).s - last) });
  const px = pulls.map((x) => x * (375 * 0.935 - home.left));
  assert.ok(px.at(-1) > 25 && px.at(-1) < 130, `240px of the finger move the end by ${px.at(-1)}px`);
  assert.ok(px[11] - px[10] < px[3] - px[2], 'the further, the less');
  await rest();
  assert.equal((await state()).s, last, 'let go, it comes back');
  step('a flick carries on as fast as it was, and the row gives at its end');

  // ---- caught on its way ----
  let held = 0;
  for (let n = 1; ; n++) {
    await pages.to(order[last]);
    await flick(middleOf(home), 200, 0, 55);
    await until(`deck.state().s < ${last - 0.7}`, 'it is on its way');
    await touch('touchStart', 187, 300);
    const now = await state();
    held = now.s;
    if (Math.abs(held - now.row.indexOf(now.front)) > 0.06) break;
    // This window can be so slow that the row has all but arrived when the touch is told: then it is a press, and proves nothing.
    assert.ok(n < 6, 'a touch comes while it is on its way');
    await touch('touchCancel');
    await rest();
  }
  const front = await js('deck.front');
  await sleep(250);
  assert.equal((await state()).s, held, 'touched, it stands still at once');
  assert.ok(held % 1 || held > 0, 'on the way');
  await touch('touchEnd');
  await until('!deck.moving', 'let go, it finds the nearest place');
  near((await state()).s, held, 0.51, 'that is the nearest one');
  assert.equal(await js('location.hash.length < 3'), true, 'the touch that caught it has opened nothing');
  assert.ok(front);
  // The click of a finger that has drawn may be told late by a busy phone.
  await drag(middleOf(home), 60, 0, { steps: 6, ms: 24, settle: 0 });
  await sleep(200);
  await js(`${pages.card('ID').replace("'ID'", 'deck.front')}.querySelector('.press').click()`);
  await sleep(100);
  assert.equal(await js('deck.paged'), false, 'also when that is told late');
  await rest();
  step('what moves is caught with a touch, and opens nothing');

  // ---- however it is held and let go, it comes to rest where it belongs ----
  const still = async (what) => {
    await rest();
    const s = await state();
    assert.deepEqual([s.row[s.s], s.p, await js(`[...document.querySelectorAll('.card')].every((c) => !c.card.lift.x) && !document.documentElement.classList.contains('lifted')`)], [s.front, s.paged ? 1 : 0, true], `${what}: what is in front stands in the middle, and nothing hangs in the air`);
    return s;
  };
  await pages.to(order[last]);
  await flick(middleOf(home), 200, 0, 55);
  await until(`deck.state().s < ${last - 0.7}`, 'on its way');
  await drag(middleOf(home), 3, -60, { steps: 6 });
  await still('caught, pushed up a little and let go');
  // One finger has lifted it, and a second one comes to pinch.
  await touch('touchStart', 187, 300);
  for (const y of [285, 270, 255]) (await touch('touchMove', 187, y), await js(`heard(187, ${y})`));
  await pinch('start', 1);
  await pinch('change', 1.07);
  await pinch('change', 1.1);
  await pinch('end', 1.1);
  await touch('touchEnd');
  await still('lifted and pinched at once');
  await sleep(100); // the click of that touch is over
  await pages.open(one);
  const grip = await middle('#bar .row');
  const here = order.indexOf(one);
  // A second push of the bar while the page of the first is still coming.
  await flick(grip, 150, 0, 60);
  await until(`deck.front === '${order[here - 1]}'`, 'turned at once');
  assert.ok((await state()).moving, 'still coming');
  assert.equal(await js(`document.querySelector('#bar .field').offsetWidth`), 355, 'the bar of the next page is all there, for the next push');
  await flick(grip, 150, 0, 60);
  assert.equal((await still('two pushes, one after the other')).front, order[here - 2], 'two pages further');
  assert.equal(await js('location.hash'), `#/w/${order[here - 2]}`);
  await flick(grip, -150, 0, 60);
  await until(`deck.front === '${order[here - 1]}'`, 'turned back');
  await drag(grip, -9, 0, { steps: 3, ms: 8 });
  assert.equal((await still('touched on its way, and let go')).front, order[here - 1], 'the page that was turned to');
  assert.equal(await js('location.hash'), `#/w/${order[here - 1]}`);
  // The bar gives way to another one under the finger.
  await touch('touchStart', grip.x, grip.y);
  for (const x of [15, 30, 45]) (await touch('touchMove', grip.x + x, grip.y), await js(`heard(${grip.x + x}, ${grip.y})`));
  await js(`location.hash = '#/'`);
  await until(`document.querySelector('#bar .lens')`, 'all of them, from elsewhere');
  await touch('touchEnd');
  await still('the bar went away under the finger');
  await pages.to(order[last]);
  await flick(middleOf(home), 32, 0, 100);
  assert.equal((await still('and a finger is heard as before')).front, order[last - 1]);
  step('however it is held and let go, it comes to rest where it belongs');

  // ---- a finger rests on a card ----
  await pages.to(one);
  await sleep(400); // its neighbours are made ready
  const cards = () => picture(375, Math.round(home.bottom) + 20);
  for (const theme of ['dark', 'light']) {
    await inTheme(theme);
    const before = await cards();
    for (const [what, x, y] of [['the card', 187, 300], ['its name', 187, home.top - 24], ['the one behind it', 16, 300], ['the one after it', 370, 300]]) {
      const under = `document.elementFromPoint(${x}, ${y})`;
      assert.equal(await js(`${under}.matches('.press')`), true, `${what} can be pressed`);
      await touch('touchStart', x, y);
      const gone = await pressed(under);
      const touched = await cards();
      if (y === 300 && x === 187) await shot(`pressed-${theme}`);
      await gone();
      await touch('touchCancel');
      await rest();
      assert.equal(unlike(before, touched), 0, `${theme}: a finger on ${what} lays nothing over it`);
    }
  }
  await inTheme('dark');
  assert.equal(await js('deck.paged'), false, 'and nothing is opened');
  step('a finger that rests on a card changes nothing on it');

  // ---- opened ----
  await pages.to(one);
  await sleep(400); // its neighbours are made ready
  await js(`window.sheetWas = ${pages.card(one)}.querySelector('.sheet'); window.film = watchCard('${one}'); true`);
  await press(middleOf(home));
  assert.equal(await js('deck.paged'), true, 'pressed: it opens at once');
  await rest();
  const film = await js('film()');
  assert.ok(film.every((f, i) => !i || (f.top <= film[i - 1].top + 0.6 && f.bottom >= film[i - 1].bottom - 0.6 && f.left <= film[i - 1].left + 0.6)), 'the card itself grows, from where it is, and never back');
  assert.deepEqual(await at(one), FULL, 'to the whole screen');
  assert.equal(await js(`${pages.card(one)}.querySelector('.sheet') === sheetWas && sheetWas.closest('.now') !== null`), true, 'the page that is read is the one that was on the card');
  assert.deepEqual(await stray(), [], 'no other card can be pressed through it');
  /** The page that is read lies over all the others. */
  const over = () => js(`(() => { const now = document.querySelector('.card.now'); return [...document.querySelectorAll('.card')].every((c) => c === now || Number(c.style.zIndex) < Number(now.style.zIndex)); })()`);
  assert.equal(await over(), true, 'the one to the right of it throws no shadow on it');
  await glassy('a page');
  step('a card that is pressed grows into its page at once');

  // ---- its upper edge goes out of sight under the clock: it does not come to stand there, and vanish at the end ----
  for (const theme of ['dark', 'light']) {
    await inTheme(theme);
    const read = await picture(375, 100);
    await all();
    await sleep(300);
    await js(`${pages.card(one)}.querySelector('.press').click(); new Promise((ok) => requestAnimationFrame(ok))`);
    const nearly = await js(`(() => { window.ways = document.getAnimations().filter((a) => a.effect.target.closest('.card') && a.effect.getTiming().iterations === 1); for (const a of ways) (a.pause(), (a.currentTime = 330)); return deck.moving; })()`);
    assert.equal(nearly, true, 'still on its way');
    const top = await at(one);
    assert.ok(top.left < 3 && top.top < -OVER + 6 && top.top > -OVER, `all but there (${JSON.stringify(top)})`);
    const coming = await picture(375, 100);
    // A corner that stood there would be seen beside the words, where there is only paper.
    const paper_ = await js(`getComputedStyle(document.body).backgroundColor.match(/\\d+/g).map(Number)`);
    const line = (p) => most(Array.from({ length: 80 }, (_, y) => most(p.at(6, y).map((v, i) => v - paper_[i]))));
    assert.deepEqual([line(coming) <= 4, line(read) <= 4], [true, true], `${theme}: no line and no corner is left below the clock (${line(coming)}, ${line(read)})`);
    await js('for (const a of ways) a.finish(); true');
    await rest();
  }
  await inTheme('dark');
  step('its upper edge goes out of sight under the clock');

  // ---- the bar: up is back to all, sideways is the next one ----
  const bar = await middle('#bar .row');
  await js(`document.querySelector('.card.now .pane').scrollTop = 900`);
  await sleep(120);
  const line = () => js(`[...${pages.card(one)}.querySelectorAll('.sheet :is(h3, h4, h5)')].find((n) => n.textContent.includes('6つ目')).getBoundingClientRect().top`);
  const lines = [await line()];
  let lies = null;
  const up = await drawn(bar, 2, -150, { id: one, what: 'bottom', steps: 15, also: async () => lines.push(await line()), hold: async () => { lies = await over(); } });
  assert.equal(lies, false, 'drawn up it is one of them: the next can come over it');
  assert.ok(up.off <= 1, `its lower edge stays with the finger: off by ${up.off}`);
  near(up.taken, 740, 0.1, 'from the first moment on');
  const moved = most(lines.slice(1).map((y, i) => y - lines[i]));
  assert.ok(moved < 24, `a page that has been scrolled does not jump: ${moved}px for 10px of the finger`);
  await until(`!deck.paged && ['', '#/'].includes(location.hash)`, 'pushed up: all of them');
  await rest();
  near((await at(one)).left, home.left, 0.6, 'it lies where it lay');
  near((await at(one)).top, home.top, 0.6, 'and as high');
  await pages.open(one);
  assert.ok(Math.abs((await js(`document.querySelector('.card.now .pane').scrollTop`)) - 900) < 2, 'opened again, it is where it was left');
  await drag(bar, 1, -26, { steps: 8, ms: 24 });
  await rest();
  assert.equal(await js('deck.paged'), true, 'only a little: it falls back');
  assert.deepEqual([await at(one), await over()], [FULL, true]);
  const turned = await drawn(bar, 150, -2, { id: one, what: 'left', steps: 15, hold: () => shot('turning') });
  assert.ok(turned.off <= 1, `turned, the page stays with the finger: off by ${turned.off}`);
  await until(`location.hash === '#/w/${order[5]}'`, 'the one to the left of it');
  await rest();
  const ends = await js('deck.order.at(-1)');
  await js(`location.hash = '#/w/${ends}'`);
  await until(`deck.front === '${ends}' && !deck.moving`, 'the last one');
  let least = 0;
  await drag(bar, -200, 0, { steps: 10, each: async () => { least = Math.min(least, (await at(ends)).left); } });
  assert.ok(least < -20 && least > -120, `at the end it gives (${least}px for 200px)`);
  await rest();
  assert.equal((await at(ends)).left, 0, 'and comes back');
  await all();
  step('pushed by its bar a page stays with the finger, up and sideways, scrolled or not');

  // ---- a page keeps its place, also while its card is not there; and those beside a page are ready ----
  await pick('run');
  await pages.to(ids.run);
  const end = await down(ids.run);
  assert.ok(end > 300, `going on, it shows where it is now (${end})`);
  await pick('done');
  await pages.to(one);
  near(await down(one), 900, 2, 'read, it lies as it was left');
  await pick('run');
  await pages.to(ids.run);
  near(await down(ids.run), end, 2, 'shown again: still where it is now');
  await pick('done');
  const edge = await js('deck.order.at(-1)');
  await pages.open(edge);
  assert.equal(await js(`ctx.order[ctx.order.indexOf('${edge}') + 1]`), ids.run, 'beside the last result lies the first that is going on');
  await frames(4);
  near(await down(ids.run), end, 2, 'ready before it is drawn in');
  await drag(bar, 1, -26, { steps: 8, ms: 24 });
  await rest();
  assert.equal(await js('location.hash'), `#/w/${edge}`, 'pushed only a little: it is read on');
  await flick(bar, -150, 0, 60);
  await until(`deck.front === '${ids.run}' && !deck.moving`, 'and what lay beside it still does');
  await all();
  // A finger only rests on the bar when the page has grown: the others find their places all the same.
  await pick('done');
  await pages.to(one);
  await press(middleOf(home));
  await touch('touchStart', bar.x, bar.y);
  await sleep(1000);
  assert.deepEqual([await js('deck.front'), await stray()], [one, []], 'nothing lies over the page that was opened');
  await touch('touchEnd');
  await js('document.activeElement.blur()');
  await rest();
  await all();
  // Another kind is wanted while the page is still on its way back to its card.
  await pages.open(await js('deck.order.at(-1)'));
  const early = await js(`new Promise((ok) => { location.hash = '#/'; setTimeout(() => { const on = deck.moving; document.querySelector('.tabs [data-tab=run]').click(); setTimeout(ctx.draw, 20); setTimeout(ctx.draw, 60); ok(on); }, 380); })`);
  assert.equal(early, true, 'it is still on its way');
  await until(`!deck.moving && document.querySelector('.tabs [aria-selected=true]').dataset.tab === 'run'`, 'the other kind');
  assert.deepEqual(await js('deck.order'), await js('ctx.rows.run.map((s) => s.id)'), 'and nothing else lies there');
  step('a page keeps its place, and what lies beside it is ready');

  // ---- two fingers ----
  await pick('done');
  await pages.open(one);
  await pinch('start', 1);
  await pinch('change', 0.93);
  const half = await pinch('change', 0.8);
  assert.ok(half > 0.2 && half < 0.8, 'the page gets smaller between the fingers');
  await pinch('end', 0.8);
  await until(`!deck.paged && !deck.moving`, 'let go: all of them');
  await pinch('start', 1);
  await pinch('change', 1.07);
  assert.ok((await pinch('change', 1.3)) > 0.4, 'a card is spread');
  await pinch('end', 1.3);
  await until(`deck.paged && deck.front === '${one}' && !deck.moving`, 'to its page');
  await all();
  step('two fingers make a page a card, and a card a page');

  // ---- thrown up ----
  await pages.to(one);
  order = await js('deck.order'); // what has been read lies further back, once it is laid anew
  const beside = order[order.indexOf(one) - 1];
  await flick(middleOf(home), 4, -280, 80);
  await until(`document.querySelector('.popup .go')?.disabled === false`, 'thrown up: it asks');
  await rest();
  const hung = await at(one);
  assert.ok(hung.top < home.top - 40 && hung.bottom > 300, 'it hangs there while it asks');
  assert.equal(await soft(), 1, 'and goes out of sight softly under the clock');
  await glassy('the question');
  await shot('thrown');
  await tap('.popup button:not(.go)');
  await until(`!document.querySelector('.popup') && !deck.moving`, 'no');
  near((await at(one)).top, home.top, 0.6, 'no: it comes down again');
  await until(`getComputedStyle(document.querySelector('.edge.high')).opacity === '0'`, 'and nothing lies over the names');
  await flick(middleOf(home), 4, -280, 80);
  await yes();
  assert.deepEqual(await js('deck.order'), order.filter((id) => id !== one), 'yes: it has gone, and only it');
  near((await at(await js('deck.front'))).left, home.left, 0.6, 'the next one is in the middle');
  assert.equal(await js(`document.querySelectorAll('.card').length`), order.length - 1, 'nothing of it is left');
  await tap('.foot button:not([hidden])');
  await until(`deck.front === '${one}' && !deck.moving`, 'taken back: it comes to the front');
  assert.deepEqual(await js('deck.order'), order, 'to where it was');
  await drag(middleOf(home), 2, -60, { steps: 8, ms: 24 });
  await rest();
  assert.equal(await js(`!!document.querySelector('.popup')`), false, 'lifted a little and let go: nothing');
  // It comes in over all the others; whoever goes on to the next one meanwhile finds that in front.
  await flick(middleOf(home), 4, -280, 80);
  await yes();
  const after = order[order.indexOf(one) + 1];
  assert.equal(await js(`new Promise((ok) => { document.querySelector('.foot button:not([hidden])').click(); setTimeout(() => { const on = deck.moving && deck.front === '${one}'; deck.to('${after}'); ok(on); }, 250); })`), true, 'it is coming in');
  await rest();
  assert.equal(await js(`document.elementFromPoint(${home.left + 14}, 300).closest('.card').card.id`), after, 'it lies on what came in');
  // One that is going on is not ended by a stroke of the thumb: it gives, and stopping it is offered.
  await pick('run');
  await pages.to(ids.run);
  const running = await at(ids.run);
  let highest = 0;
  await drag(middleOf(running), 2, -300, { steps: 10, each: async () => { highest = Math.min(highest, (await at(ids.run)).top - running.top); } });
  assert.ok(highest < -20 && highest > -95, `it gives, and no more (${highest}px for 300px)`);
  await rest();
  near((await at(ids.run)).top, running.top, 0.6, 'and comes down');
  await until(`[...document.querySelectorAll('.foot .no:not([hidden])')].some((b) => b.offsetParent)`, 'stopping it is offered');
  await shot('running');
  await tap('.foot .no');
  assert.match(await js(`document.querySelector('.foot .no').textContent`), /止めています/, 'pressed, it says so at once');
  await until(`!ctx.rows.run.some((s) => s.id === '${ids.run}' && s.state === 'running')`, 'it stops');
  step('thrown up, a page is put away after a question; what is going on is offered to be stopped');

  // ---- requests: what is in front is what is asked ----
  await pick('done');
  await pick('run');
  const asks = () => js(`ctx.rows.run.filter((s) => s.items).map((s) => s.id)`);
  await pages.to(ids.ask3);
  await until(`!document.querySelector('.panel').hidden`, 'its request stands over the cards');
  await glassy('a request');
  await flick(middleOf(running), 60, 0);
  await until(`deck.front !== '${ids.ask3}' && !deck.moving`, 'drawn on to other work');
  const calm = await js('deck.front');
  assert.ok(!(await asks()).includes(calm), 'that asks nothing');
  await sleep(700);
  assert.deepEqual([await js('deck.front'), await js(`document.querySelector('.panel').hidden`)], [calm, true], 'it stays, and nothing is asked over it');
  await pages.to(ids.ask3);
  await until(`document.querySelector('.panel .go')?.checkVisibility()`, 'asked again');
  await sleep(500); // what has only just come is not pressed
  const were = await asks();
  assert.ok(were.length > 1, 'more than one waits');
  const go = await middle('.panel .go');
  await press(go);
  await press(go);
  await press(go);
  await sleep(900);
  assert.deepEqual(await asks(), were.filter((id) => id !== ids.ask3), 'pressed three times: only what was asked there is answered');
  await rest();
  step('what is pressed twice answers only what was asked');

  // ---- new work comes from the box it was written in ----
  await until(`document.querySelector('#bar .field').offsetWidth < 60`, 'the magnifier');
  await tap('#bar .lens');
  await page.insertText('家計簿の集計を月ごとにして');
  await until(`document.querySelector('.tools .chip b').textContent === '家計簿'`, 'the place its words name');
  await glassy('the magnifier');
  await until(`document.querySelector('#bar .act').getBoundingClientRect().width > 40`, 'the button to send it');
  await sleep(550); // what comes to the place of the magnifier is not pressed with it
  await js(`window.tops = []; window.on = true; (function look() { const c = ${pages.card('ID').replace("'ID'", 'deck.front')}; if (c) tops.push([deck.front, c.querySelector('.face').getBoundingClientRect().top]); if (on) requestAnimationFrame(look); })(); true`);
  await tap('#bar .act');
  await until(`ctx.rows.run.find((s) => s.id === deck.front)?.title.includes('家計簿') && !deck.moving`, 'the new work is in front');
  await js('on = false');
  const tops = (await js('tops')).filter(([id], _i, a) => id === a.at(-1)[0] || /^new/.test(id)).map(([, y]) => y);
  assert.ok(Math.max(...tops) > 370, `it comes from below (${Math.round(Math.max(...tops))}px)`);
  near(tops.at(-1), home.top, 1, 'to its place');
  step('new work comes up from the box it was written in');

  // ---- how often the browser lays out the pages before they move ----
  await cdp('Performance.enable');
  const layouts = async (act) => {
    const count = async () => (await cdp('Performance.getMetrics')).metrics.find((m) => m.name === 'LayoutCount').value;
    const before = await count();
    await act();
    await frames(2); // it is on its way; the bar, which changes its width meanwhile, is laid out by itself
    const n = (await count()) - before;
    await rest();
    return n;
  };
  await pick('done');
  await pages.to(one);
  await pages.open(one);
  await all();
  await sleep(500);
  const glides = await layouts(() => js(`deck.to('${order[4]}')`));
  await pages.to(one);
  await sleep(500);
  const opens = await layouts(() => js(`${pages.card(one)}.querySelector('.press').click()`));
  const closes = await layouts(() => js(`document.querySelector('#bar .pages').click()`));
  assert.ok(glides <= 2 && opens <= 6 && closes <= 6, `laid out ${glides} times for a flick, ${opens} to open, ${closes} to close`);
  step(`a movement makes the browser lay out only a few times (${glides} for a flick, ${opens} to open, ${closes} to close)`);

  // ---- without fingers, and for whom flying things are not good ----
  await js(`${pages.card(one)}.querySelector('.press').focus()`);
  const arrow = (key) => cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: key === 'ArrowLeft' ? 37 : 39 });
  await arrow('ArrowLeft');
  await until(`deck.front === '${beside}' && document.activeElement.closest('.card').card.id === '${beside}' && !deck.moving`, 'with a keyboard, too');
  await arrow('ArrowRight');
  await until(`deck.front === '${one}' && !deck.moving`, 'and back');
  // By ear: the newest first, whatever order they were made in; then its page, and back to where one was.
  const heard = async () => {
    const { nodes } = await cdp('Accessibility.getFullAXTree');
    const of = new Map(nodes.map((n) => [n.nodeId, n]));
    const all = [];
    const walk = (n, inMain) => {
      const main = inMain || n.role?.value === 'main';
      if (main && !n.ignored && n.role?.value === 'button') all.push(n.name?.value ?? '');
      for (const id of n.childIds ?? []) if (of.has(id)) walk(of.get(id), main);
    };
    walk(nodes[0], false);
    return all.map((x) => x.split('、')[0]);
  };
  assert.deepEqual(await heard(), (await pages.names('done')).reverse(), 'the newest first');
  const on = () => js(`((n) => [n.tagName, n.closest('.card')?.card.id])(document.activeElement)`);
  const ring = () => js(`getComputedStyle(document.activeElement).outlineStyle`);
  assert.equal(await ring(), 'solid', 'whoever goes by keys sees where');
  await arrow('Enter');
  await cdp('Input.dispatchKeyEvent', { type: 'char', text: '\r' });
  await until(`deck.paged && !deck.moving`, 'opened with the key');
  assert.deepEqual(await on(), ['H1', one], 'one is at its name');
  await all();
  assert.deepEqual(await on(), ['BUTTON', one], 'and at its card again');
  await pages.open(one);
  await all();
  assert.deepEqual([await on(), await ring()], [['BUTTON', one], 'none'], 'to a finger there is no ring');
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await until(`matchMedia('(prefers-reduced-motion: reduce)').matches`, 'less movement is wished for');
  await js(`${pages.card(one)}.querySelector('.press').click()`);
  await sleep(0);
  const flying = `document.getAnimations().filter((a) => a.effect.target.closest?.('.card') && !a.effect.target.matches('.spin') && a.effect.getKeyframes().some((k) => k.transform)).map((a) => a.effect.target.className)`;
  assert.deepEqual(await js(`[deck.state().p, ${flying}]`), [1, []], 'nothing flies: it is there');
  const marks = () => js(`['paged', 'moving', 'lifted'].filter((c) => document.documentElement.classList.contains(c))`);
  await rest();
  await sleep(300);
  assert.deepEqual(await marks(), ['paged'], 'and it has come to rest');
  await all();
  await sleep(400); // it is there at once, and a second tap on what was there before counts for nothing (overview.js: pick)
  await pick('run');
  await until(`document.querySelector('.panel')?.checkVisibility({ opacityProperty: true, visibilityProperty: true })`, 'what waits is asked');
  assert.deepEqual(await marks(), []);
  await pick('done');
  await cdp('Emulation.setEmulatedMedia', { features: [] });
  await until(`!matchMedia('(prefers-reduced-motion: reduce)').matches`, 'and not any more');
  step('with the keys, and without flying about');

  // ---- what the phone paints behind its clock, and on its side ----
  // An iPhone takes the colour of the page when it is started, and keeps it: whatever is shown begins in that colour, without an edge.
  const paper = () => js(`getComputedStyle(document.body).backgroundColor.match(/\\d+/g).map(Number)`);
  const apart = (a, b) => most(a.map((v, i) => v - b[i]));
  for (const theme of ['dark', 'light']) {
    await inTheme(theme);
    const clock = await paper();
    for (const where of ['all pages', 'a question', 'a page']) {
      if (where === 'a page') await pages.open(one);
      if (where === 'a question') (await tap('.away'), await until(`document.querySelector('.popup .go')?.disabled === false`, 'it asks'), await rest());
      assert.deepEqual(await paper(), clock, `${theme}, ${where}: that colour stays`);
      const { at: dot } = await picture(375, 80);
      for (const x of [2, 187, 372]) assert.ok(apart(dot(x, 0), clock) <= 2, `${theme}, ${where}: it begins in ${dot(x, 0)}, and the clock stands on ${clock}`);
      // From one px to the next: the sky leaves that colour by up to 3 of 255, and the least edge there was made 9.
      const down = Array.from({ length: 64 }, (_, y) => apart(dot(2, y + 1), dot(2, y)));
      assert.ok(most(down) <= 4, `${theme}, ${where}: no edge below the clock (${down})`);
      if (where === 'a question') (await tap('.popup button:not(.go)'), await until(`!document.querySelector('.popup') && !deck.moving`, 'no'));
    }
    await all();
  }
  await inTheme('dark');
  await size(740, 375);
  await sleep(300);
  await rest();
  const wide = await at(await js('deck.front'));
  const low = await js(`document.querySelector('#bar .row').getBoundingClientRect().top`);
  assert.ok(wide.top > 30 && wide.bottom <= low + 1 && wide.right - wide.left > 200, `on its side the card has room (${JSON.stringify(wide)}, bar at ${low})`);
  await shot('landscape');
  assert.deepEqual([await stray(), await soft()], [[], 0], 'nothing can be pressed that is not seen, and nothing lies over the names');
  await pages.open(await js('deck.front'));
  await shot('landscape-page');
  await all();
  await size(375, 740);
  await sleep(300);
  await rest();
  near((await at(await js('deck.front'))).left, home.left, 0.6, 'turned back: as before');
  // Turned while something is written: the keyboard stays, and what lies beside the page stays beside it.
  await pages.open(one);
  await tap('#bar textarea');
  await js('keyboard(300)');
  await sleep(300);
  await size(740, 375);
  await js('keyboard(190)');
  await sleep(500);
  assert.deepEqual([await js(`document.activeElement.matches('#bar textarea')`), (await at(one)).right, await stray()], [true, 740, []], 'the page is as wide as the screen, and alone on it');
  await js('document.activeElement.blur(); keyboard(0)');
  await size(375, 740);
  await sleep(300);
  await all();
  step('the colours behind the clock, and a phone on its side');

  // ---- many of them ----
  // Where nothing comes, what lay there goes at once; where nothing was, what comes is there, and does not rush by.
  await pick('done');
  const count = await js('deck.order.length');
  const left_ = await js(`new Promise((ok) => { const c = ${pages.card('ID').replace("'ID'", 'deck.front')}; deck.fill([], { side: 1 }); setTimeout(() => ok(Number(getComputedStyle(c.querySelector('.body')).opacity)), 320); })`);
  assert.ok(left_ < 0.1, `gone while its place is taken by nothing (${left_})`);
  await until(`deck.order.length === ${count}`, 'they come back');
  assert.equal((await state()).s, count - 1, 'there at once');
  for (let i = 1; i <= 14; i++) {
    const s = core.createSession({ projectId: w.app.phone.home().projects[1].id, provider: 'claude', title: `長い列 ${i}`, approvalMode: 'auto' });
    w.sink.transcript(s.id, { role: 'user', text: `長い列 ${i}` });
    core.sessionUpdate(s.id, { lifecycle: 'running' });
  }
  await load();
  await until(`ctx.rows.run.length > 15 && deck.front && !deck.moving`, 'begun anew with a long row');
  await sleep(300);
  const read_ = await js(`performance.getEntriesByType('resource').filter((e) => e.name.includes('/p/work/')).length`);
  assert.ok(read_ <= 5, `only those in reach are read at the PC (${read_})`);
  await js(`deck.to(deck.order[0])`);
  await rest();
  const same = await js(`import('/sheet.js').then(({ sheetOf }) => { const all = [...document.querySelectorAll('.card')].map((c) => c.card).filter((c) => c.sheet); return [all.length, all.filter((c) => sheetOf(c.id) !== c.sheet).length]; })`);
  assert.ok(same[0] > 14 && same[1] === 0, `each card holds the very page its bar will speak of (${same})`);
  step('from an empty row to a long one');
});
