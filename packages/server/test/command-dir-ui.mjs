// A command the agent wrote runs in the folder it was written for: the question shows the cd that comes first and why,
// another folder can be picked there, and the result says where it ran. A block of `cd` and commands is runnable too.
// Real Electron renderer → HTTP → App.runForHuman → a real shell (the commands only print the folder they run in).
// Run: npm run test:command-dir-ui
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
const out = mkdtempSync(join(root, '.control-room/command-dir-ui-'));
const work = join(out, 'repo');
for (const d of ['apps/web', 'apps/api', 'backend']) mkdirSync(join(work, d), { recursive: true });
writeFileSync(join(work, 'apps/web/package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
writeFileSync(join(work, 'apps/api/package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
mkdirSync(join(out, 'profile'));
app.setPath('userData', join(out, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
Accounts.prototype.watch = () => {};
Accounts.prototype.refreshLimits = async () => [];
Accounts.prototype.listModels = async () => [];

const PRINT = 'node -e "console.log(\'HERE=\'+process.cwd())"';
const REPLY = [
  '変更しました。確認のため、`apps/web` で次を実行してください。',
  '',
  `\`${PRINT}\``,
  '',
  'API 側はこちらです。',
  '',
  '```bash',
  'cd backend',
  `${PRINT.replace('HERE', 'BACK')}`,
  '```',
  '',
  `最後に \`cd apps/api && ${PRINT.replace('HERE', 'API')}\` も。`,
  '',
  '両方で同じものを:',
  '',
  '```',
  'cd apps/web',
  PRINT.replace('HERE', 'DUP'),
  'cd ../api',
  PRINT.replace('HERE', 'DUP'),
  '```',
  '',
  '開発サーバーは `npm run dev` です。',
].join('\n');

let control, server, win;
const errors = [];
const run = (code) => win.webContents.executeJavaScript(code);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, label, tries = 200) {
  for (let i = 0; i < tries; i++) { if (await check()) return; await sleep(50); }
  throw new Error(`Timed out: ${label}`);
}
const shot = async (name) => writeFileSync(join(out, name), (await win.webContents.capturePage()).toPNG());
const text = (sel) => run(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);

async function verify() {
  try {
    control = new App({ dbPath: join(out, 'test.sqlite') });
    const projectId = control.core.addProject('repo', work);
    const s = control.core.createSession({ projectId, provider: 'claude', title: 'フォルダを合わせて実行' });
    control.store.appendTranscript(s.id, 'assistant', REPLY);
    control.core.sessionUpdate(s.id, { process: 'alive', lifecycle: 'running' });
    control.core.sessionUpdate(s.id, { lifecycle: 'turn_finished', lastText: REPLY });
    const port = 4891;
    server = await startHttp({ app: control, port, token: 'command-dir-ui', uiDir: join(root, 'packages/server/public') });
    win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    win.webContents.on('console-message', (d) => { if (d.level === 'error') errors.push(d.message); });
    await win.loadURL(`http://127.0.0.1:${port}/#token=command-dir-ui`);
    await until(() => run('!!document.querySelector(".home")'), 'home');
    await run(`location.hash = ${JSON.stringify(`#/s/${s.id}`)}`);
    await until(() => run('document.querySelectorAll("button.cmd:not(.path)").length >= 3'), 'command buttons');

    // 1. "`apps/web` で" before the command: the question shows the cd into apps/web, and why.
    await run(`[...document.querySelectorAll('button.cmd:not(.path)')].find((b) => b.textContent.includes('HERE=')).click()`);
    await until(() => run('!!document.querySelector("dialog.cmd-dialog .cd-cd")?.textContent'), 'the folder in the question');
    const cdText = await text('dialog.cmd-dialog .cd-cd');
    assert.match(cdText, /^cd .*apps[\\/]web/);
    assert.match(await text('dialog.cmd-dialog .cd-why'), /apps\/web で実行/);
    assert.equal(await run('!!document.querySelector("dialog.cmd-dialog select.cd-pick")'), true, 'other folders can be picked');
    await sleep(200);
    await shot('1-question.png');
    await run(`document.querySelector('dialog.cmd-dialog button[value=run]').click()`);
    await until(() => run('!!document.querySelector(".run-result.ok, .run-result.ng")'), 'result');
    assert.match(await text('.run-result pre'), /HERE=.*apps[\\/]web/);
    assert.equal(await text('.run-result .ran-in'), 'apps/web で実行');
    await shot('2-result.png');

    // 2. Picking another folder in the question runs it there.
    await run(`[...document.querySelectorAll('button.cmd:not(.path)')].find((b) => b.textContent.includes('HERE=')).click()`);
    await until(() => run('!!document.querySelector("dialog.cmd-dialog select.cd-pick")'), 'picker');
    await run(`(() => { const p = document.querySelector('dialog.cmd-dialog select.cd-pick'); p.value = [...p.options].find((o) => o.textContent.startsWith('作業フォルダ')).value; p.dispatchEvent(new Event('change')); })()`);
    assert.match(await text('dialog.cmd-dialog .cd-why'), /選んだフォルダ/);
    await run(`document.querySelector('dialog.cmd-dialog button[value=run]').click()`);
    await until(async () => (await text('.run-result .ran-in')) === '作業フォルダ で実行', 'ran in the work folder');
    assert.match(await text('.run-result pre'), new RegExp(`HERE=${work.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\\s*$`));

    // 3. A block of `cd backend` + a command: the command is a button, and it runs in backend.
    assert.equal(await run(`!!document.querySelector('pre.code .cd-step')`), true, 'the cd line is shown with the command');
    await run(`[...document.querySelectorAll('button.cmd:not(.path)')].find((b) => b.textContent.includes('BACK=')).click()`);
    await until(() => run('!!document.querySelector("dialog.cmd-dialog .cd-cd")?.textContent'), 'question for the block');
    assert.match(await text('dialog.cmd-dialog .cd-cd'), /backend/);
    await run(`document.querySelector('dialog.cmd-dialog button[value=run]').click()`);
    await until(() => run(`[...document.querySelectorAll('.run-result pre')].some((p) => /BACK=.*backend/.test(p.textContent))`), 'ran in backend');

    // 4. `cd apps/api && ...`: clickable, and the rest runs in apps/api (without the question this time).
    await run(`document.querySelector('dialog.cmd-dialog')?.close()`);
    await control.setSettings({ confirmCommands: false });
    await sleep(300);
    await run(`[...document.querySelectorAll('button.cmd:not(.path)')].find((b) => b.textContent.includes('API=')).click()`);
    await until(() => run(`[...document.querySelectorAll('.run-result pre')].some((p) => /API=.*apps[\\\\/]api/.test(p.textContent))`), 'ran in apps/api');
    assert.equal(await run('!!document.querySelector("dialog.cmd-dialog")'), false, 'no question when it is turned off');
    await sleep(200);
    await shot('3-all.png');

    // 5. The same command twice in one block, after different cds: each runs where it was written.
    const dup = (i) => run(`[...document.querySelectorAll('button.cmd:not(.path)')].filter((b) => b.textContent.includes('DUP='))[${i}].click()`);
    const dupRan = (re) => until(() => run(`[...document.querySelectorAll('.run-result pre')].some((p) => ${re}.test(p.textContent))`), String(re));
    await dup(0);
    await dupRan(/DUP=.*apps[\\/]web\s*$/);
    await dup(1);
    await dupRan(/DUP=.*apps[\\/]api\s*$/);

    // 6. The result offers to run again in a folder of one's choosing: the question shows even though it is off.
    await run(`[...document.querySelectorAll('.run-result button')].find((b) => b.textContent.includes('場所を選んで再実行')).click()`);
    await until(() => run('!!document.querySelector("dialog.cmd-dialog select.cd-pick")'), 'the question to pick the folder');
    assert.match(await text('dialog.cmd-dialog .cd-cd'), /^cd apps\/api/, 'the re-run keeps where it was written');
    await run(`document.querySelector('dialog.cmd-dialog button[value=cancel]').click()`);
    await until(() => run('!document.querySelector("dialog.cmd-dialog")'), 'the question closed');

    // 7. A guess (npm run dev does not fit the work folder; only apps/web has that script) is asked about even when
    //    the question is turned off. Backing out runs nothing.
    await run(`[...document.querySelectorAll('button.cmd:not(.path)')].find((b) => b.textContent === 'npm run dev').click()`);
    await until(() => run('!!document.querySelector("dialog.cmd-dialog .cd-cd")?.textContent'), 'the question for a guess');
    assert.match(await text('dialog.cmd-dialog h2'), /場所を確かめて/);
    assert.match(await text('dialog.cmd-dialog .cd-cd'), /^cd apps\/web/);
    assert.match(await text('dialog.cmd-dialog .cd-why'), /推測/);
    await sleep(200);
    await shot('4-guess.png');
    await run(`document.querySelector('dialog.cmd-dialog button[value=cancel]').click()`);
    assert.deepEqual(errors, []);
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
