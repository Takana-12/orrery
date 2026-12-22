// The work's folder above each session is an underlined link that opens that folder.
// Real Electron renderer → HTTP → App.openPath (the system's opener is replaced by a recorder; nothing really opens).
// Run: npm run test:session-cwd-ui
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { App } from '../src/app.ts';
import { Accounts } from '../src/application/accounts.ts';
import { startHttp } from '../src/interface/http/server.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
mkdirSync(join(root, '.control-room'), { recursive: true });
const out = mkdtempSync(join(root, '.control-room/session-cwd-ui-'));
const work = join(out, 'work folder');
mkdirSync(work);
mkdirSync(join(out, 'profile'));
app.setPath('userData', join(out, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
Accounts.prototype.watch = () => {};
Accounts.prototype.refreshLimits = async () => [];
Accounts.prototype.listModels = async () => [];

let control, server, win;
const errors = [];
const opened = [];
const run = (code) => win.webContents.executeJavaScript(code);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, label) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(50); }
  throw new Error(`Timed out: ${label}`);
}
async function clickAt(point) {
  win.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
}
const box = (sel) => run(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);

async function verify() {
  try {
    control = new App({ dbPath: join(out, 'test.sqlite'), openPath: (path, reveal) => opened.push({ path, reveal }) });
    const projectId = control.core.addProject('フォルダ', work);
    const s = control.core.createSession({ projectId, provider: 'claude', title: 'フォルダを開く' });
    const port = 4889;
    server = await startHttp({ app: control, port, token: 'session-cwd-ui', uiDir: join(root, 'packages/server/public') });
    win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    win.webContents.focus();
    win.webContents.on('console-message', (d) => { if (d.level === 'error') errors.push(d.message); });
    await win.loadURL(`http://127.0.0.1:${port}/#token=session-cwd-ui`);
    await until(() => run('!!document.querySelector(".home")'), 'home');
    await run(`location.hash = ${JSON.stringify(`#/s/${s.id}`)}`);
    // It is in the panel with everything about the work.
    await until(() => run('!!document.querySelector(".about-btn")'), 'session');
    await run('document.querySelector(".about-btn").click()');
    await until(() => run('!!document.querySelector(".s-meta button.open-dir")'), 'folder link');
    await sleep(500);

    // It reads as a link: the folder's full path, underlined, a pointer, reachable by Tab.
    const link = '.s-meta button.open-dir';
    assert.equal(await run(`document.querySelector(${JSON.stringify(link)}).textContent`), work);
    const look = await run(`(() => { const c = getComputedStyle(document.querySelector(${JSON.stringify(link)})); return { deco: c.textDecorationLine, cursor: c.cursor }; })()`);
    assert.equal(look.deco, 'underline');
    assert.equal(look.cursor, 'pointer');

    // A click near its edge (inside the enlarged hit area, outside the text) opens the folder itself, not a reveal.
    const b = await box(link);
    await clickAt({ x: Math.round(b.x + 2), y: Math.round(b.y + b.h / 2) });
    await until(() => opened.length === 1, 'folder opened');
    assert.deepEqual(opened[0], { path: work, reveal: false });
    await sleep(400);
    writeFileSync(join(out, 'session-cwd.png'), (await win.webContents.capturePage()).toPNG());

    // From the keyboard too.
    await run(`document.querySelector(${JSON.stringify(link)}).focus()`);
    assert.equal(await run('document.activeElement.classList.contains("open-dir")'), true);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await until(() => opened.length === 2, 'opened from the keyboard');
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(error);
    errors.push(String(error.stack || error));
    if (win && !win.isDestroyed()) writeFileSync(join(out, 'failed.png'), (await win.webContents.capturePage()).toPNG());
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (server) { server.closeAllConnections(); server.close(); }
    if (control) await control.shutdown();
  }
  console.log(JSON.stringify({ ok: !errors.length, evidence: out, opened, errors }));
  app.exit(errors.length ? 1 : 0);
}
app.whenReady().then(verify).catch((error) => { console.error(error); app.exit(1); });
