// An agent that never answers must not take the app with it: with every connection of the page waiting for an answer
// that never comes, 終了 still gets through at once. In a real window (the browser's limit of six connections is the
// point), isolated from the everyday app, and no provider is ever asked.
// Run: npm run test:stuck-ui   (STUCK_UI_DIR: another copy of the UI to try it on)
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { App } from '../src/app.ts';
import { Accounts } from '../src/application/accounts.ts';
import { startHttp } from '../src/interface/http/server.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
mkdirSync(join(root, '.control-room'), { recursive: true });
const out = mkdtempSync(join(root, '.control-room/stuck-ui-'));
app.setPath('userData', join(out, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
let usageAsks = 0;
Accounts.prototype.watch = () => {};
Accounts.prototype.usageSummary = () => { usageAsks++; return new Promise(() => {}); };
Accounts.prototype.listModels = () => new Promise(() => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  let ok = false, control, server;
  try {
    control = new App({ dbPath: join(out, 'test.sqlite') });
    const hold = createServer();
    await new Promise((r) => hold.listen(0, '127.0.0.1', r));
    const { port } = hold.address();
    await new Promise((r) => hold.close(r));
    let stops = 0;
    server = await startHttp({ app: control, port, token: 'stuck', uiDir: process.env.STUCK_UI_DIR ?? join(root, 'packages/server/public'), onShutdownRequest: () => stops++ });
    const win = new BrowserWindow({ show: false, width: 1000, height: 700, webPreferences: { offscreen: true, backgroundThrottling: false } });
    const run = (code) => win.webContents.executeJavaScript(code);
    await win.loadURL(`http://127.0.0.1:${port}/#token=stuck`);
    for (let i = 0; i < 60 && !(await run('!!document.querySelector(".home")')); i++) await sleep(50);
    // The usage is read every 90 seconds: as if ten minutes had gone by.
    await run(`import('/js/logic/actions.js').then((m) => { for (let i = 0; i < 8; i++) void m.loadUsage(); })`);
    await sleep(500);
    console.log(`asked for the usage ${usageAsks} times`);
    // And whatever else could hang. (Each its own address: the browser holds back the same read for some 20 seconds,
    // while the first is open, and only then lets it take a connection of its own.)
    await run(`import('/js/logic/api.js').then((m) => { for (let i = 0; i < 8; i++) void m.api('/api/models/codex?' + i); })`);
    await sleep(500);
    const t = Date.now();
    await run(`import('/js/logic/actions.js').then((m) => { void m.shutdownApp(); })`);
    while (!stops && Date.now() - t < 5000) await sleep(20);
    console.log(`終了 ${stops ? `arrived after ${Date.now() - t}ms` : 'never arrived'}`);
    assert.equal(stops, 1, '終了 gets through');
    assert.equal(usageAsks, 1, 'the usage is asked for once, not once more every time');
    // Nobody there to stop it: said on the screen, and the screen can be used again.
    await sleep(100);
    server.removeAllListeners('request');
    server.on('request', () => {});
    await run(`import('/js/logic/actions.js').then((m) => { window.again = m.shutdownApp().then((r) => r.status); })`);
    assert.equal(await run('!!document.querySelector(".shutdown-veil")'), true);
    assert.equal(await run('window.again'), 0, 'given up after ten seconds');
    await sleep(50);
    assert.equal(await run('!!document.querySelector(".shutdown-veil")'), false);
    assert.match(await run('document.querySelector("#notices").textContent'), /停止できませんでした/);
    ok = true;
    win.destroy();
  } catch (e) { console.error(String(e.message ?? e)); }
  server?.closeAllConnections(); server?.close();
  await control?.shutdown();
  console.log(JSON.stringify({ ok }));
  if (ok) try { rmSync(out, { recursive: true, force: true }); } catch {}
  app.exit(ok ? 0 : 1);
});
