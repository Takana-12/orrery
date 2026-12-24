// A phone for the tests: the phone's page in a window of its own, touched with Chromium's own touch input, against the real
// phone server with a stand-in agent (phone-sample.ts). iOS's keyboard is a stand-in, too: visualViewport says what iOS says.
// phone-ui.mjs goes through what can be done, phone-deck-ui.mjs looks at how the pages move, phone-line-ui.mjs at what becomes
// of what was written when the PC does not answer. Pictures are left in a folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the page itself has to know, before anything of it runs. */
function inThePage() {
  const vv = new EventTarget();
  let [kb, pan] = [0, 0];
  const full = () => document.documentElement.clientHeight;
  Object.defineProperties(vv, { height: { get: () => full() - kb }, offsetTop: { get: () => pan }, scale: { get: () => 1 } });
  Object.defineProperty(window, 'visualViewport', { value: vv });
  /** The keyboard covers `k`, iOS has pushed the screen up by `up`; `tell`: whether it says so. */
  window.keyboard = (k, up = 0, tell = true) => {
    [kb, pan] = [k, up];
    if (tell) for (const e of ['resize', 'scroll']) vv.dispatchEvent(new Event(e));
  };
  let last = null;
  addEventListener('pointermove', (e) => { last = e; }, true);
  window.clicks = 0;
  addEventListener('click', () => clicks++, true);
  /** The page has heard that the finger is there (what moves less than a finger trembles it is not told: then not longer than some pictures). */
  window.heard = (x, y) => new Promise((ok) => {
    let k = 6;
    const look = () => (k-- && !(last && Math.abs(last.clientX - x) < 0.6 && Math.abs(last.clientY - y) < 0.6) ? requestAnimationFrame(look) : ok());
    look();
  });
  const tenth = (x) => Math.round(x * 10) / 10;
  /** hidden: how much of the bar cannot be seen. y, read: how far the open page is, and where what is read on it stands; else where the cards stand. */
  window.look = () => {
    const bar = document.querySelector('#bar').getBoundingClientRect();
    const page = document.querySelector('.card.now');
    const read = page ? [...page.querySelectorAll('.tale > .md, .ask')].filter((e) => e.offsetParent).slice(0, 1) : document.querySelectorAll('.card:not(.far) .face');
    return { hidden: Math.max(0, pan - bar.top, bar.bottom - (pan + full() - kb)), bar: bar.top, y: page?.querySelector('.pane').scrollTop ?? 0, read: [...read].map((e) => { const r = e.getBoundingClientRect(); return `${tenth(r.left)} ${tenth(r.top)} ${tenth(r.width)}`; }).join(', ') };
  };
  /** Where a card and its page are in each picture, until `stop`: { at (ms), left, top, right, bottom, line }. line: the top of `words` on it. */
  window.watchCard = (id, words = '') => {
    const card = [...document.querySelectorAll('.card')].find((c) => c.card.id === id);
    const line = words && [...card.querySelectorAll('.sheet :is(h3, h4, h5, p, li)')].find((n) => n.textContent.includes(words));
    const all = [];
    let on = true;
    const look = () => {
      if (!on || !card.isConnected) return;
      const { left, top, right, bottom } = card.querySelector('.face').getBoundingClientRect();
      all.push({ at: document.timeline.currentTime, left, top, right, bottom, line: line ? line.getBoundingClientRect().top : 0 });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    return () => { on = false; return all; };
  };
}

export async function phoneScreen({ width = 375, height = 740 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orrery-phone-ui-'));
  const shots = process.env.PHONE_SHOTS ?? join(dir, 'shots');
  mkdirSync(shots, { recursive: true });
  app.setPath('userData', join(dir, 'profile'));
  app.disableHardwareAcceleration();
  // Beside the screen, not hidden: a hidden window draws once a second, and touches are handed over with the drawing.
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.on('window-all-closed', () => {});
  await app.whenReady();
  const { phoneSample } = await import('./phone-sample.ts');
  const sample = await phoneSample({ paired: true, port: 0 });
  const errors = [];
  const win = new BrowserWindow({ show: false, x: -4000, y: 0, skipTaskbar: true, focusable: false, width, height, useContentSize: true, frame: false, webPreferences: { backgroundThrottling: false } });
  const page = win.webContents;
  win.showInactive();
  page.on('console-message', (d) => { if (d.level === 'error') errors.push(d.message); });
  page.on('render-process-gone', (_e, d) => errors.push(`the page went away: ${d.reason}`));
  page.debugger.attach('1.3');
  const cdp = (m, p) => page.debugger.sendCommand(m, p);
  await win.loadURL('about:blank'); // before there is a page, nothing can be told to it
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cdp('Page.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${inThePage.toString()})()` });

  /** A page that is busy without end fails the test, instead of keeping it waiting. */
  const js = async (code) => {
    let late = 0;
    const never = new Promise((_ok, no) => { late = setTimeout(() => no(new Error('it does not answer')), 30_000); });
    try {
      return await Promise.race([page.executeJavaScript(code), never]);
    } catch (e) {
      throw new Error(`${e.message}\n${code}\n${errors.join('\n')}`);
    } finally {
      clearTimeout(late);
    }
  };
  const size = async (w, h) => {
    win.setContentSize(w, h);
    await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
  };
  const load = async () => {
    await win.loadURL(sample.url);
    // For the tests only: how the pages stand, and what the phone knows.
    await js(`Promise.all([import('/deck.js'), import('/context.js')]).then(([d, c]) => { Object.assign(window, { deck: d.deck, ctx: c.ctx }); })`);
  };
  await size(width, height);
  await load();

  let n = 0;
  async function shot(name) {
    await sleep(350);
    writeFileSync(join(shots, `${String(n++).padStart(2, '0')}-${name}.png`), (await page.capturePage()).toPNG());
  }
  /** So many pictures have been drawn: without a graphics chip that takes its time. */
  const frames = (k) => js(`new Promise((ok) => { let k = ${k}; const next = () => (k-- ? requestAnimationFrame(next) : ok()); next(); })`);
  const until = async (code, what) => {
    for (let i = 0; i < 80; i++) {
      if (await js(`!!(${code})`)) return;
      await sleep(60);
    }
    await shot('failed');
    throw new Error(`did not happen: ${what}\n${errors.join('\n')}`);
  };
  const middle = async (sel) => {
    const at = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: e.closest('#bar') ? 'nearest' : 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    assert.ok(at, `${sel} is on the screen`);
    return at;
  };
  /** at (s): when the finger did it, for whatever counts how fast it was; else now. */
  const touch = (type, x, y, at) => Promise.race([cdp('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }], ...(at ? { timestamp: at } : {}) }), sleep(3000).then(async () => { throw new Error(`${type} at ${x},${y} was not taken; the page ${await Promise.race([js('performance.now()'), sleep(3000).then(() => 'does not answer')])}`); })]);
  /** From there by so much. each(i, x, y): after each move, once the page has heard of it. hold(): before it is let go. */
  const drag = async (from, dx, dy, { hold = null, each = null, steps = 8, ms = 16, settle = 80 } = {}) => {
    await touch('touchStart', from.x, from.y);
    for (let i = 1; i <= steps; i++) {
      const [x, y] = [from.x + (dx * i) / steps, from.y + (dy * i) / steps];
      await touch('touchMove', x, y);
      if (each) (await js(`heard(${x}, ${y})`), await each(i, x, y));
      else await sleep(ms);
    }
    if (hold) await hold();
    await touch('touchEnd');
    await sleep(settle);
  };
  /** A flick: over in `ms`, and said to be so, also when this machine takes longer to hand it on. */
  const flick = async (from, dx, dy, ms = 60) => {
    const [t0, steps] = [Date.now(), 5];
    const then = async (type, i) => {
      const at = t0 + (Math.min(i, steps) * ms) / steps + (i > steps ? 4 : 0);
      await sleep(Math.max(0, at - Date.now()));
      await touch(type, from.x + (dx * i) / steps, from.y + (dy * i) / steps, at / 1000);
    };
    await then('touchStart', 0);
    for (let i = 1; i <= steps; i++) await then('touchMove', i);
    await then('touchEnd', steps + 1);
    flew = true;
  };
  let flew = false;
  const press = async ({ x, y }) => {
    const before = flew && (await js('clicks'));
    await touch('touchStart', x, y);
    await touch('touchEnd');
    if (!flew) return;
    // With touches that are only told to it, Chromium takes the first tap after a flick for the one that stops it, and makes no click of it.
    flew = false;
    await sleep(80);
    if ((await js('clicks')) === before) await press({ x, y });
  };
  const tap = async (sel) => {
    const at = await middle(sel);
    const hit = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); const h = document.elementFromPoint(${at.x}, ${at.y}); return e.contains(h) || h?.contains(e) || h?.outerHTML.slice(0, 120); })()`);
    assert.equal(hit, true, `${sel} can be reached by a finger`);
    await press(at);
    await sleep(60);
  };
  /**
   * What the stylesheet says of something that is pressed (:active): a touch that is only told to the page leaves that out, so it is
   * switched on for all that `code` finds. Answers what ends it.
   */
  const pressed = async (code) => {
    await js(`document.querySelectorAll('[data-pressed]').forEach((e) => e.removeAttribute('data-pressed')); [${code}].flat().forEach((e) => { e.dataset.pressed = ''; })`);
    for (const what of ['DOM', 'CSS']) await cdp(`${what}.enable`);
    const { root } = await cdp('DOM.getDocument', { depth: 0 });
    const { nodeIds } = await cdp('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-pressed]' });
    for (const nodeId of nodeIds) await cdp('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] });
    assert.ok(nodeIds.length && (await js(`document.querySelector('[data-pressed]').matches(':active')`)), `pressed: ${code}`);
    return async () => { for (const what of ['CSS', 'DOM']) await cdp(`${what}.disable`); };
  };
  const type = async (sel, text) => {
    await tap(sel);
    await until(`document.activeElement === document.querySelector(${JSON.stringify(sel)})`, `${sel} takes the keyboard`);
    await page.insertText(text);
  };
  const attach = async (...files) => {
    const { root } = await cdp('DOM.getDocument', {});
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#bar input[type=file]' });
    await cdp('DOM.setFileInputFiles', { nodeId, files });
  };
  /** Neither the page that is read, nor the bar, nor a question. Cards may lie beside the screen. */
  const fits = async (where) => {
    const wide = await js(`(() => { const all = [...document.querySelectorAll('.card.now .pane, #bar, .popup')]; if (all.every((n) => n.scrollWidth <= n.clientWidth)) return []; return all.flatMap((n) => [...n.querySelectorAll('*')]).filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 4).map((e) => e.outerHTML.slice(0, 120)); })()`);
    assert.deepEqual(wide, [], `${where}: nothing is wider than the screen`);
  };

  // ---- the pages ----
  const card = (id) => `[...document.querySelectorAll('.card')].find((c) => c.card.id === '${id}')`;
  const pages = {
    /** s: which place of the row is in the middle; p: 0 cards, 1 a page. */
    state: () => js(`(({ s, p, row, front, paged, moving }) => ({ s, p, row, front, paged, moving }))(deck.state())`),
    rest: () => until('!deck.moving', 'everything comes to rest'),
    card,
    /** The work with this in its name. */
    id: (words) => js(`Object.values(ctx.rows).flat().find((s) => s.title.includes(${JSON.stringify(words)}))?.id ?? null`),
    names: (kind) => js(`ctx.rows.${kind}.map((s) => s.title)`),
    /** Bring this one to the middle. */
    async to(id) {
      await js(`deck.to('${id}')`);
      await until(`deck.front === '${id}' && !deck.moving`, `${id} is in front`);
    },
    /** Press the card in front with a finger. */
    async open(id) {
      if (id) await pages.to(id);
      await js(`document.querySelectorAll('[data-t]').forEach((e) => e.removeAttribute('data-t')); ${card('ID').replace("'ID'", 'deck.front')}.dataset.t = '1'`);
      await tap('[data-t] .press');
      await until('deck.paged', 'the card is opened');
      await pages.rest();
    },
  };
  const step = (s) => console.log(`ok  ${s}`);
  return { ...sample, dir, shots, errors, win, page, cdp, js, size, load, shot, frames, until, middle, touch, drag, flick, press, tap, pressed, type, attach, fits, pages, step };
}

/** Run it, say where the pictures are, and go. */
export function run(main) {
  let screen = null;
  main((s) => (screen = s)).then(() => {
    assert.deepEqual(screen.errors, [], 'no errors in the page');
    console.log(`pictures: ${screen.shots}`);
    app.exit(0);
  }).catch((e) => {
    console.error(e, `\npictures: ${screen?.shots}`);
    app.exit(1);
  });
}
