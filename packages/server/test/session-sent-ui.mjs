// "送ったメッセージ" in the panel of a piece of work: the list, going to one far back in the record, coming back.
// Real Electron renderer → HTTP → SQLite. No agent runs.
// Run: npm run test:session-sent-ui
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
const out = mkdtempSync(join(root, '.control-room/session-sent-ui-'));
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

async function click(sel) {
  const b = await box(sel);
  await clickAt({ x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2) });
}
const shot = async (name) => writeFileSync(join(out, name), (await win.webContents.capturePage()).toPNG());
const text = (sel) => run(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);
const rows = () => run('[...document.querySelectorAll(".sent-list li .sent-text")].map((n) => n.textContent)');
/** Whether a message is inside the part of the conversation that is on screen. */
const inView = (word) => run(`(() => { const n = [...document.querySelectorAll('.msg.user')].find((x) => x.textContent.includes(${JSON.stringify(word)})); if (!n) return false; const r = n.getBoundingClientRect(), b = document.querySelector('.s-body').getBoundingClientRect(); return r.top >= b.top && r.top < b.bottom; })()`);
const panelGone = () => run('document.querySelector(".s-about").hidden');

async function verify() {
  try {
    control = new App({ dbPath: join(out, 'test.sqlite') });
    const projectId = control.core.addProject('一覧', work);
    const s = control.core.createSession({ projectId, provider: 'claude', title: '送ったメッセージ' });
    const empty = control.core.createSession({ projectId, provider: 'claude', title: '空の作業' });
    const say = (role, t) => control.journal.write(s.id, role, t);
    say('user', '最初の依頼です。ログイン画面を作ってください。\n・メールとパスワード\n・失敗したら理由を出す\n・見た目は今の画面に合わせる\n・テストも書く');
    for (let i = 0; i < 700; i++) { say('tool', `▶ Bash {"command":"echo ${i}"}`); if (i % 10 === 0) say('assistant', `途中の報告 ${i}`); }
    say('user', 'ボタンの色を青にして');
    for (let i = 0; i < 20; i++) say('assistant', `色を直しました ${i}`);
    say('user', 'トークン制限が来て止まっていました。今は復活したので作業を再開してください');
    say('user', '最後の依頼');
    for (let i = 0; i < 20; i++) say('assistant', `完了しました ${i}`);
    const port = 4893;
    server = await startHttp({ app: control, port, token: 'session-sent-ui', uiDir: join(root, 'packages/server/public') });
    win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    win.webContents.focus();
    win.webContents.on('console-message', (d) => { if (d.level === 'error') errors.push(d.message); });
    await win.loadURL(`http://127.0.0.1:${port}/#token=session-sent-ui`);
    await until(() => run('!!document.querySelector(".home")'), 'home');
    await run(`location.hash = ${JSON.stringify(`#/s/${s.id}`)}`);
    await until(() => run('!!document.querySelector(".msg.user")'), 'record');
    assert.equal(await inView('最初の依頼'), false);

    // The panel's first page has the way in; the list takes its place, newest first, without what Orrery sent.
    await click('.about-btn');
    await until(() => run('!!document.querySelector(".sent-open")'), 'way in');
    await sleep(450);
    await shot('panel.png');
    await click('.sent-open');
    assert.equal(await text('.sa-head h2'), '送ったメッセージ');
    const listed = await rows();
    assert.equal(listed.length, 3);
    assert.equal(listed[0], '最後の依頼');
    assert.match(listed[2], /^最初の依頼/);
    assert.equal(await run('getComputedStyle(document.querySelector(".s-meta")).display'), 'none');
    await sleep(100);
    await shot('list.png');

    // A new message appears in the open list by itself.
    say('user', 'あとから届いた依頼');
    await until(async () => (await rows())[0] === 'あとから届いた依頼', 'new message');

    // Far back, not read yet: a press reads as far as it stands, leaves the panel, and marks it.
    await click('.sent-list li:last-child .sent-go');
    await until(() => inView('最初の依頼'), 'first message in view');
    assert.equal(await run('!!document.querySelector(".msg.found")'), true);
    await sleep(120);
    await shot('found.png');
    assert.equal(await run("[document.documentElement, document.querySelector('main')].some((n) => n && n.scrollWidth > n.clientWidth)"), false, "no sideways scrolling while the panel leaves");
    await until(panelGone, 'panel gone');
    const seqs = await run('[...document.querySelectorAll(".msg.user")].map((n) => +n.dataset.seq)');
    assert.deepEqual(seqs, [...new Set(seqs)].sort((a, b) => a - b), 'each once, in order');
    assert.equal(await run('[...document.querySelectorAll(".msg.assistant")].length'), 110);

    // Back to the same list; another one, already read, is there at once.
    await click('.about-btn');
    assert.equal(await text('.sa-head h2'), '送ったメッセージ');
    await sleep(400);
    await click('.sent-list li:nth-child(3) .sent-go');
    await until(() => inView('ボタンの色'), 'second message in view');
    await until(panelGone, 'panel gone again');

    // The arrow goes back to the panel's first page; closing it does so for the next opening.
    await click('.about-btn');
    await sleep(400);
    await click('.sa-back');
    assert.equal(await text('.sa-head h2'), 'この作業');
    assert.equal(await run('document.activeElement.className.includes("sent-open")'), true);
    await click('.sent-open');
    await run('document.querySelector(".s-about [aria-label=閉じる]").click()');
    await until(panelGone, 'closed');
    await click('.about-btn');
    assert.equal(await text('.sa-head h2'), 'この作業');

    // The record is behind the human's steps: going to a message brings the record forward.
    control.core.sessionUpdate(s.id, { lifecycle: 'running' });
    control.core.sessionUpdate(s.id, { lifecycle: 'turn_finished' });
    control.core.setHumanSteps(s.id, [{ text: '実機で確かめる' }]);
    await until(() => run('!!document.querySelector(".session.steps-mode")'), 'steps');
    await sleep(400);
    await click('.sent-open');
    await click('.sent-list li:last-child .sent-go');
    await until(() => inView('最初の依頼'), 'in view from the steps');
    await sleep(300);
    assert.equal(await inView('最初の依頼'), true, 'it stays there');

    // The reading is refused: said, and read again at the next opening.
    await run('(() => { const real = window.fetch.bind(window); window.fetch = (u, i) => window.refuse && String(u).endsWith("/sent") ? Promise.resolve(new Response("{}", { status: 500, headers: { "content-type": "application/json" } })) : real(u, i); window.refuse = true; })()');
    await run(`location.hash = ${JSON.stringify(`#/s/${empty.id}`)}`);
    await until(async () => (await text('.s-name h1')) === '空の作業', 'empty work');
    await click('.about-btn');
    await sleep(400);
    await click('.sent-open');
    await until(async () => (await text('.sent .note')).includes('読み込めません'), 'refused');
    await run('window.refuse = false');
    await click('.sa-back');
    await click('.sent-open');
    await until(async () => (await text('.sent .note')) === 'まだありません。', 'empty list');

    // A narrow window, in the light.
    await run('document.documentElement.dataset.theme = "light"');
    win.setContentSize(420, 760);
    await run(`location.hash = ${JSON.stringify(`#/s/${s.id}`)}`);
    await until(async () => (await text('.s-name h1')) === '送ったメッセージ', 'back');
    await click('.about-btn');
    await sleep(400);
    await click('.sent-open');
    await until(async () => (await rows()).length === 4, 'list again');
    await sleep(100);
    await shot('narrow.png');
    assert.equal(await run('(() => { const n = document.querySelector(".s-about"); return n.scrollWidth <= n.clientWidth; })()'), true);
    assert.deepEqual(errors.filter((e) => !/500/.test(e)), []);
  } catch (error) {
    console.error(error);
    errors.push(String(error.stack || error));
    if (win && !win.isDestroyed()) await shot('failed.png');
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (server) { server.closeAllConnections(); server.close(); }
    if (control) await control.shutdown();
  }
  console.log(JSON.stringify({ ok: !errors.length, evidence: out, errors }));
  app.exit(errors.length ? 1 : 0);
}
app.whenReady().then(verify).catch((error) => { console.error(error); app.exit(1); });
