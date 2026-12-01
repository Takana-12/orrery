// Real Electron renderer → HTTP → SQLite. No everyday profile, provider process, or live session is opened.
// Run: npm run test:session-title-ui
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { ControlCore } from '#core';
import { App } from '../src/app.ts';
import { Accounts } from '../src/application/accounts.ts';
import { SqliteStore } from '../src/infrastructure/sqlite-store.ts';
import { startHttp } from '../src/interface/http/server.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
mkdirSync(join(root, '.control-room'), { recursive: true });
const out = mkdtempSync(join(root, '.control-room/session-title-ui-'));
const db = join(out, 'test.sqlite');
mkdirSync(join(out, 'profile'));
app.setPath('userData', join(out, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
Accounts.prototype.watch = () => {};
Accounts.prototype.refreshLimits = async () => [];
Accounts.prototype.listModels = async () => [];

let control, server, win;
const errors = [];
const run = (code) => win.webContents.executeJavaScript(code);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, label) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(50); }
  throw new Error(`Timed out: ${label}`);
}
async function click(selector) {
  const point = await run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  win.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
}
async function key(keyCode) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
  await sleep(30);
}
const heading = () => run('document.querySelector(".s-name h1")?.textContent ?? ""');
const editing = () => run('!!document.querySelector(".s-name-input")');
async function edit(text) {
  await click('.s-name button[aria-label="名前を変える"]');
  await until(editing, 'name editor');
  assert.equal(await run('document.activeElement.placeholder'), 'セッション名');
  await win.webContents.insertText(text);
}

async function verify() {
  let id;
  try {
    control = new App({ dbPath: db });
    const projectId = control.core.addProject('編集テスト', out);
    const s = control.core.createSession({ projectId, provider: 'claude', title: '依頼内容を見出しにするルールに従い、日本語・18文字以内の体言止めで出力します' });
    id = s.id;
    const storedName = () => control.core.state.tasks.get(s.taskId).title;
    const port = 4887;
    server = await startHttp({ app: control, port, token: 'session-title-ui', uiDir: join(root, 'packages/server/public') });
    win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    win.webContents.focus();
    win.webContents.on('console-message', (details) => { if (details.level === 'error') errors.push(details.message); });
    await win.loadURL(`http://127.0.0.1:${port}/#token=session-title-ui`);
    await until(() => run('!!document.querySelector(".home")'), 'home');
    await run(`location.hash = ${JSON.stringify(`#/s/${id}`)}`);
    await until(() => run('!!document.querySelector(".s-name")'), 'session');
    await run(`(() => {
      const fetchReal = window.fetch.bind(window);
      window.renameCalls = [];
      window.fetch = async (url, init) => {
        if (!String(url).endsWith('/rename')) return fetchReal(url, init);
        window.renameCalls.push(JSON.parse(init.body));
        if (window.refuseRename) return new Response(JSON.stringify({ error: '保存テストの拒否' }), { status: 409, headers: { 'content-type': 'application/json' } });
        if (window.holdRename) return new Promise((resolve) => { window.releaseRename = async () => resolve(await fetchReal(url, init)); });
        return fetchReal(url, init);
      };
    })()`);

    // The pencil works in Electron; a server push does not discard a draft or the caret.
    await edit('セッション名の編集');
    control.core.renameTask(id, '生成が後から完了');
    await until(async () => (await run('import("/js/logic/store.js").then(({ store }) => store.state.sessions.find((s) => s.id === ' + JSON.stringify(id) + ').taskTitle)')) === '生成が後から完了', 'server push during edit');
    assert.equal(await run('document.querySelector(".s-name-input").value'), 'セッション名の編集');
    assert.equal(await run('document.activeElement.className'), 's-name-input');
    await sleep(600);
    writeFileSync(join(out, 'editing.png'), (await win.webContents.capturePage()).toPNG());

    // Saving is immediate, even while the real HTTP request is held back.
    await run('window.holdRename = true');
    await click('.s-name-save');
    await until(async () => (await heading()) === 'セッション名の編集', 'optimistic name');
    assert.equal(await editing(), false);
    assert.equal(storedName(), '生成が後から完了');
    assert.equal(await run('window.renameCalls.length'), 1, 'a click saves once');
    await run('window.holdRename = false; window.releaseRename()');
    await until(() => storedName() === 'セッション名の編集', 'SQLite-backed name');

    await edit('Enterで保存');
    await key('ENTER');
    await until(() => storedName() === 'Enterで保存', 'Enter save');
    assert.equal(await editing(), false);
    assert.equal(await run('document.activeElement.tagName'), 'BODY', 'the input no longer takes keys');

    await edit('外側で保存');
    await click('.s-body');
    await until(() => storedName() === '外側で保存', 'outside click save');
    assert.equal(await editing(), false);

    const callsBeforeCancel = await run('window.renameCalls.length');
    await edit('保存しない');
    await key('ESCAPE');
    assert.equal(await heading(), '外側で保存');
    assert.equal(await run('window.renameCalls.length'), callsBeforeCancel);
    await edit('   ');
    await key('ENTER');
    assert.equal(await heading(), '外側で保存');
    assert.equal(await run('window.renameCalls.length'), callsBeforeCancel);

    // IME Enter confirms composition without submitting a partially composed name.
    await edit('変換中');
    await run('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }))');
    assert.equal(await editing(), true);
    await key('ESCAPE');

    // Refusal rolls the optimistic name back and tells the human what happened.
    await run('window.refuseRename = true');
    await edit('拒否される名前');
    await click('.s-name-save');
    await until(async () => (await heading()) === '外側で保存', 'name rolled back');
    await until(() => run('document.querySelector(".s-head .err").textContent.includes("保存テストの拒否")'), 'save error');
    assert.equal(storedName(), '外側で保存');

    await win.reload();
    await until(async () => (await heading().catch(() => '')) === '外側で保存', 'name after reload');
    writeFileSync(join(out, 'saved.png'), (await win.webContents.capturePage()).toPNG());
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(error);
    errors.push(String(error.stack || error));
    if (win && !win.isDestroyed()) {
      console.log(await run('JSON.stringify({ active: document.activeElement.tagName, hash: location.hash, title: document.querySelector(".s-name")?.textContent, calls: window.renameCalls })').catch(() => 'No renderer'));
      writeFileSync(join(out, 'failed.png'), (await win.webContents.capturePage()).toPNG());
    }
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (server) { server.closeAllConnections(); server.close(); }
    if (control) await control.shutdown();
  }
  if (!errors.length) {
    const persisted = new SqliteStore(db);
    try {
      const restored = new ControlCore({ store: persisted });
      assert.equal(restored.state.tasks.get(restored.state.sessions.get(id).taskId).title, '外側で保存');
    } catch (error) { errors.push(String(error.stack || error)); }
    finally { persisted.close(); }
  }
  writeFileSync(join(out, 'result.json'), JSON.stringify({ ok: !errors.length, errors }));
  console.log(JSON.stringify({ ok: !errors.length, evidence: out, errors }));
  app.exit(errors.length ? 1 : 0);
}
app.whenReady().then(verify).catch((error) => { console.error(error); app.exit(1); });
