// Real Electron pointer input, layout and popovers, isolated from the everyday app profile and providers.
// Run: npm run test:rail-ui
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { App } from '../src/app.ts';
import { Accounts } from '../src/application/accounts.ts';
import { startHttp } from '../src/interface/http/server.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
mkdirSync(join(root, '.control-room'), { recursive: true });
const out = mkdtempSync(join(root, '.control-room/rail-ui-'));
app.setPath('userData', join(out, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
Accounts.prototype.watch = () => {};
Accounts.prototype.refreshLimits = async () => [];
Accounts.prototype.listModels = async () => [];

let control, server, bootServer, win;
const errors = [];
const run = (code) => win.webContents.executeJavaScript(code);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, label) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(50); }
  throw new Error(`Timed out: ${label}`);
}
const width = () => run('document.querySelector(".rail").getBoundingClientRect().width');
const compact = () => run('document.documentElement.hasAttribute("data-rail-collapsed")');
async function point(selector) {
  return run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
}
async function mouse(type, x, y, extra = {}) {
  win.webContents.sendInputEvent({ type, x, y, ...(type === 'mouseMove' && extra.button === 'left' ? { modifiers: ['leftButtonDown'] } : {}), ...extra });
  await sleep(40);
}
async function click(selector) {
  const { x, y } = await point(selector);
  await mouse('mouseMove', x, y);
  await mouse('mouseDown', x, y, { button: 'left', clickCount: 1 });
  await mouse('mouseUp', x, y, { button: 'left', clickCount: 1 });
}
async function key(keyCode, modifiers = []) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await sleep(40);
}
async function drag(xs) {
  const { x, y } = await point('#rail-grip');
  await mouse('mouseMove', x, y);
  await mouse('mouseDown', x, y, { button: 'left', clickCount: 1 });
  for (const to of xs) await mouse('mouseMove', to, y, { button: 'left' });
  await mouse('mouseUp', xs.at(-1), y, { button: 'left', clickCount: 1 });
}
async function screenshot(name) {
  await run('Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished))');
  writeFileSync(join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());
}

async function verify() {
  try {
    control = new App({ dbPath: join(out, 'test.sqlite') });
    const uiDir = join(root, 'packages/server/public');
    // The application validates Host against the requested port, so choose a free port before starting it.
    const reservation = createServer();
    await new Promise(r => reservation.listen(0, '127.0.0.1', r));
    const port = reservation.address().port;
    await new Promise(r => reservation.close(r));
    server = await startHttp({ app: control, port, token: 'rail-ui', uiDir });
    const url = `http://127.0.0.1:${server.address().port}/`;
    win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    win.webContents.focus();
    win.webContents.on('console-message', (details) => { if (details.level === 'error') errors.push(details.message); });
    await win.loadURL(`${url}#token=rail-ui`);
    await until(() => run('!!document.querySelector(".foot-menu")'), 'rail');
    await until(() => run('!!document.querySelector(".rail-limits .batt")'), 'limits');
    // The service readings are fixed for the screenshots; ordinary accounts are never queried.
    await run(`import('/js/logic/store.js').then(({store}) => {
      store.limitsCache = { at: Date.now(), data: Object.fromEntries(['claude', 'codex'].map((p, i) => [p, { limits: [
        { kind: 'five_hour', usedPercent: 25 + 10 * i }, { kind: 'weekly', usedPercent: 72 + 10 * i }
      ] }])) }; store.changed();
    })`);
    assert.equal(await width(), 292);
    await drag([350]);
    assert.equal(await width(), 350);
    await screenshot('expanded');

    // Reach the old minimum, pull beyond it, and see the snap before releasing the mouse.
    const p = await point('#rail-grip');
    await mouse('mouseDown', p.x, p.y, { button: 'left', clickCount: 1 });
    await mouse('mouseMove', 200, p.y, { button: 'left' });
    assert.equal(await width(), 200);
    await mouse('mouseMove', 180, p.y, { button: 'left' });
    assert.equal(await width(), 200);
    await mouse('mouseMove', 168, p.y, { button: 'left' });
    assert.equal(await width(), 48);
    await mouse('mouseUp', 168, p.y, { button: 'left', clickCount: 1 });
    assert.equal(await compact(), true);
    assert.equal(await run('localStorage.getItem("crRailExpandedW")'), '350');
    assert.deepEqual(await run(`[...document.querySelectorAll('.rail button')].filter(b => b.getClientRects().length).map(b => b.className)`), ['quiet ib rail-expand', 'rail-limits', 'quiet foot-menu']);
    assert.equal(await run(`document.querySelector('.rail').scrollWidth <= 48`), true, 'no overflow');
    assert.equal(await run(`(() => { const r = document.querySelector('.rail-limits .batt').getBoundingClientRect(); return r.height > r.width; })()`), true, 'vertical batteries');
    assert.equal(await run(`(() => { const cells = [...document.querySelectorAll('.rail-limits .batt i')]; return cells[0].getBoundingClientRect().top > cells[4].getBoundingClientRect().top; })()`), true, 'batteries fill upward');
    await screenshot('compact');

    // The compact menu opens fully inside the viewport and closes with Escape, its button and outside input.
    await click('.foot-menu');
    assert.equal(await run('!!document.querySelector(".foot-menu-list:popover-open")'), true);
    assert.equal(await run(`(() => { const r = document.querySelector('.foot-menu-list').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`), true);
    await screenshot('compact-menu');
    await run('document.documentElement.dataset.theme = "light"');
    await screenshot('compact-menu-light');
    await run('document.documentElement.dataset.theme = "dark"');
    await key('ESCAPE');
    await until(() => run('!document.querySelector(".foot-menu-list")'), 'Escape closes menu');
    await click('.foot-menu');
    await click('.foot-menu');
    await until(() => run('!document.querySelector(".foot-menu-list")'), 'button closes menu');
    await sleep(220);
    await click('.foot-menu');
    await click('.rail-expand');
    await until(() => run('!document.querySelector(".foot-menu-list")'), 'outside closes menu');
    assert.equal(await width(), 350, 'expand button restores the width before the drag');

    await drag([200, 168]);
    await win.reload();
    await until(() => run('!!document.querySelector(".foot-menu")').catch(() => false), 'reload');
    assert.equal(await width(), 48);
    await drag([60]);
    assert.equal(await width(), 48, 'small jitter stays compact');
    await drag([72]);
    assert.equal(await width(), 350, 'a right pull restores the remembered width');
    await drag([400]);
    assert.equal(await width(), 400);

    // Window clamping must not overwrite the preferred width, including during a cancelled gesture.
    win.setSize(620, 900);
    await until(async () => (await width()) === 300, 'narrow desktop clamp');
    win.setSize(1280, 900);
    await until(async () => (await width()) === 400, 'restore preferred width');
    const cancel = await point('#rail-grip');
    await mouse('mouseDown', cancel.x, cancel.y, { button: 'left', clickCount: 1 });
    await mouse('mouseMove', 168, cancel.y, { button: 'left' });
    assert.equal(await width(), 48);
    await run(`(() => { const g = document.querySelector('#rail-grip'); g.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 })); })()`);
    await mouse('mouseUp', 168, cancel.y, { button: 'left', clickCount: 1 });
    assert.equal(await width(), 400);
    assert.equal(await run('document.body.classList.contains("resizing")'), false);

    // Keyboard controls reach both states too; Home always restores the standard width.
    await run('document.querySelector("#rail-grip").focus()');
    await key('HOME');
    assert.equal(await width(), 292);
    for (let i = 0; i < 3; i++) await key('LEFT', ['shift']);
    assert.equal(await width(), 200);
    await key('LEFT');
    assert.equal(await width(), 48);
    await key('RIGHT');
    assert.equal(await width(), 200);
    await key('HOME');
    assert.equal(await width(), 292);

    // Ctrl+B shuts and reopens the rail in one press each, at the width it had, and works while typing.
    await drag([330]);
    assert.equal(await width(), 330);
    await run(`(() => { const t = document.createElement('textarea'); t.id = 'typing'; document.querySelector('#main').append(t); t.focus(); })()`);
    await key('B', ['control']);
    assert.equal(await compact(), true, 'Ctrl+B shuts the rail');
    assert.equal(await width(), 48);
    assert.equal(await run('localStorage.getItem("crRailW")'), '48', 'the shut state is kept');
    assert.equal(await run('localStorage.getItem("crRailExpandedW")'), '330', 'the width to come back to is kept');
    assert.equal(await run('document.activeElement.id'), 'typing', 'typing keeps its place');
    assert.equal(await run('document.querySelector("#typing").value'), '', 'nothing is typed');
    await key('B', ['control']);
    assert.equal(await compact(), false, 'Ctrl+B reopens the rail');
    assert.equal(await width(), 330, 'at the width before');
    await run('document.querySelector("#typing").remove()');
    // A held key toggles once, not on every repeat.
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'B', modifiers: ['control'] });
    for (let i = 0; i < 3; i++) win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'B', modifiers: ['control', 'isAutoRepeat'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'B', modifiers: ['control'] });
    await sleep(80);
    assert.equal(await compact(), true, 'held Ctrl+B toggles once');
    await key('B', ['control']);
    // Focus on something that disappears moves to what stands in its place, both ways.
    await run('document.querySelector(".tally .home").focus()');
    await key('B', ['control']);
    assert.equal(await run('document.activeElement.classList.contains("rail-expand")'), true, 'focus goes to the expand button');
    await key('B', ['control']);
    assert.equal(await run('document.activeElement.id'), 'rail-grip', 'focus goes to the grip');
    assert.equal(await width(), 330);
    await key('HOME');
    assert.equal(await width(), 292);
    await drag([200, 168]);
    win.setSize(500, 900);
    await until(() => run('innerWidth === 500'), 'phone width');
    assert.equal(await run('getComputedStyle(document.querySelector(".rail-expand")).display'), 'none');
    assert.notEqual(await run('getComputedStyle(document.querySelector(".rail-scroll")).display'), 'none');
    await key('B', ['control']);
    assert.equal(await compact(), true, 'Ctrl+B does nothing at phone width, where the rail has no compact form');
    win.setSize(1280, 900);
    await until(async () => (await width()) === 48, 'compact desktop after phone width');

    // Serve the real head and CSS without the deferred app. This observes the saved layout before UI mount.
    bootServer = createServer((req, res) => {
      const file = req.url === '/' ? 'index.html' : req.url.slice(1);
      if (!['index.html', 'app.css', 'js/theme-boot.js'].includes(file)) return void res.writeHead(404).end();
      const body = readFileSync(join(uiDir, file), 'utf8').replace('<script type="module" src="/js/main.js"></script>', '');
      res.setHeader('content-type', file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html');
      res.end(body);
    });
    await new Promise(r => bootServer.listen(0, '127.0.0.1', r));
    const bootUrl = `http://127.0.0.1:${bootServer.address().port}/`;
    await win.loadURL(bootUrl);
    await run('localStorage.setItem("crRailW", "48"); localStorage.setItem("crRailExpandedW", "350")');
    await win.reload();
    await until(() => run('document.readyState === "complete"').catch(() => false), 'pre-mount compact frame');
    assert.equal(await width(), 48, 'compact layout is correct before the module mounts');
    assert.equal(await run('document.querySelector("#main").getBoundingClientRect().left'), 48);
    await run('localStorage.setItem("crRailW", "350")');
    await win.reload();
    await until(() => run('document.readyState === "complete"').catch(() => false), 'pre-mount expanded frame');
    assert.equal(await width(), 350, 'expanded layout is correct before the module mounts');
    assert.deepEqual(errors, []);
  } catch (error) {
    errors.push(String(error.stack || error));
    console.error(error);
    if (win && !win.isDestroyed()) await screenshot('failed').catch(() => {});
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    for (const s of [server, bootServer]) if (s) { s.closeAllConnections(); s.close(); }
    if (control) await control.shutdown();
  }
  writeFileSync(join(out, 'result.json'), JSON.stringify({ ok: !errors.length, errors }));
  console.log(JSON.stringify({ ok: !errors.length, evidence: out, errors }));
  app.exit(errors.length ? 1 : 0);
}
app.whenReady().then(verify).catch((error) => { console.error(error); app.exit(1); });
