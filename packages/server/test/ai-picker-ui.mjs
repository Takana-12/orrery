// Real pointer/keyboard input against the home composer, without provider processes or the everyday profile.
// Run: npm run test:ai-picker-ui
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
mkdirSync(join(root, '.control-room'), { recursive: true });
const out = mkdtempSync(join(root, '.control-room/ai-picker-ui-'));
app.setPath('userData', join(out, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
const models = {
  claude: [
    { id: 'opus', label: 'Opus', efforts: ['low', 'medium', 'high', 'max'], isDefault: true },
    { id: 'sonnet', label: 'Sonnet', efforts: ['low', 'medium', 'high'] },
    { id: 'plain', label: 'Without effort', efforts: [] },
  ],
  codex: [{ id: 'codex', label: 'Codex', efforts: ['low', 'medium', 'high', 'xhigh'], isDefault: true }],
};
const html = `<!doctype html><html lang="ja" data-theme="light"><link rel="stylesheet" href="/app.css">
<style>#fixture { position: fixed; left: 240px; bottom: 32px; width: min(680px, calc(100vw - 256px)); }</style>
<div id="fixture"></div><script type="module">
import { store } from '/js/logic/store.js';
import { ensureModels } from '/js/logic/ai.js';
import { newWorkForm } from '/js/ui/views/new-work.js';
store.state = { projects: Array.from({length: 35}, (_, i) => ({ id: 'p' + i, name: 'Workspace ' + i, rootPath: '/work/' + i })),
  settings: { providers: ['claude', 'codex'] }, auth: { claude: {loggedIn: true}, codex: {loggedIn: true} } };
localStorage.setItem('crProvider', 'claude');
localStorage.setItem('crChoice:claude', JSON.stringify({model: 'opus', effort: 'medium'}));
await Promise.all(['claude', 'codex'].map(ensureModels));
document.querySelector('#fixture').append(newWorkForm().node);
// The other choices come with the words.
const box = document.querySelector('#fixture textarea');
box.value = '直して';
box.dispatchEvent(new Event('input', { bubbles: true }));
window.ready = true;
</script></html>`;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path.startsWith('/api/models/')) {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ models: models[path.split('/').at(-1)] ?? [] }));
  }
  if (path === '/') { res.setHeader('content-type', 'text/html; charset=utf-8'); return res.end(html); }
  if (!/^\/(js\/[\w/.-]+\.js|app\.css)$/.test(path) || path.includes('..')) { res.writeHead(404); return res.end(); }
  res.setHeader('content-type', extname(path) === '.css' ? 'text/css' : 'text/javascript');
  res.end(readFileSync(join(root, 'packages/server/public', path)));
});
let win;
const errors = [];
const run = (code) => win.webContents.executeJavaScript(code);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, label) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(30); }
  throw new Error(`Timed out: ${label}`);
}
async function point(selector) {
  return run(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.scrollIntoView({block: 'nearest'}); const r = n.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
}
async function hover(selector) {
  const p = await point(selector);
  win.webContents.sendInputEvent({type: 'mouseMove', ...p});
  await sleep(250);
}
async function click(selector) {
  await hover(selector);
  const p = await point(selector);
  win.webContents.sendInputEvent({type: 'mouseDown', ...p, button: 'left', clickCount: 1});
  win.webContents.sendInputEvent({type: 'mouseUp', ...p, button: 'left', clickCount: 1});
  await sleep(250);
}
async function key(keyCode) {
  win.webContents.sendInputEvent({type: 'keyDown', keyCode});
  if (keyCode === 'Enter') win.webContents.sendInputEvent({type: 'char', keyCode: '\r'});
  win.webContents.sendInputEvent({type: 'keyUp', keyCode});
  await sleep(250);
}
const choice = () => run(`JSON.parse(localStorage.getItem('crChoice:claude'))`);
const sub = '.ai-sub:not(.leaving)';
const effort = '.ai-efforts:not(.leaving)';
const model = (id) => `${sub} [data-model="${id}"]`;
async function open() { await click('.ai-chip'); await hover('.ai-agent[data-agent="claude"]'); }
async function screenshot(name) { writeFileSync(join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG()); }

async function verify() {
try {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  win = new BrowserWindow({ width: 1400, height: 1000, show: false, webPreferences: { backgroundThrottling: false, offscreen: true } });
  win.webContents.focus();
  win.webContents.on('console-message', (details) => { if (details.level === 'error') errors.push(details.message); });
  await win.loadURL(`http://127.0.0.1:${server.address().port}`);
  await until(() => run('window.ready === true'), 'home composer');
  await click('button.chip[aria-haspopup][aria-label^="ワークスペース"]');
  const height = await run('document.querySelector(".workspace-menu").getBoundingClientRect().height');
  assert.equal(height, 660);
  await screenshot('workspaces');
  await key('Escape');
  await open();
  await hover(model('sonnet'));
  assert.deepEqual(await choice(), { model: 'opus', effort: 'medium' }, 'hover does not change the choice');
  assert.equal(await run(`document.querySelector('${effort} .fx-word').textContent`), '中');
  // Beside the models, on whichever side there is room: the agents, the models and the effort never lie over each other.
  assert.equal(await run(`(() => {
    const [e, m, a] = ['${effort}', '${sub}', '.ai-menu'].map((x) => document.querySelector(x).getBoundingClientRect());
    const apart = (p, q) => p.left >= q.right || q.left >= p.right;
    return apart(e, m) && apart(m, a) && apart(e, a) && [e, m, a].every((r) => r.left >= 0 && r.right <= innerWidth);
  })()`), true, 'side by side, inside the window');
  assert.equal(await run('!!document.querySelector(".ai-menu > .fx")'), true, 'original gauge remains');
  await screenshot('model-effort-light');
  await click(`${effort} .fx-bar:nth-child(3)`);
  assert.deepEqual(await choice(), { model: 'sonnet', effort: 'high' });
  assert.equal(await run('!!document.querySelector(".ai-menu:popover-open")'), false);

  await open();
  await click(model('opus'));
  assert.deepEqual(await choice(), { model: 'opus', effort: 'high' }, 'model-only choice preserves supported effort');
  await click('.ai-chip');
  await click('.ai-menu > .fx .fx-bar:nth-child(2)');
  assert.deepEqual(await choice(), { model: 'opus', effort: 'medium' }, 'original gauge still works');
  await key('Escape');

  await open();
  await hover(model('sonnet'));
  await hover(model('plain'));
  assert.equal(await run(`!!document.querySelector('${effort}')`), false, 'no gauge for unsupported models');
  await click(model('plain'));
  assert.deepEqual(await choice(), { model: 'plain', effort: '' });

  await click('.ai-chip');
  await key('Right'); // agent -> models
  await key('Up'); // selected plain -> sonnet
  await key('Right'); // model -> effort
  assert.equal(await run('document.activeElement.closest(".ai-efforts") !== null'), true);
  await key('Enter');
  assert.deepEqual(await choice(), { model: 'sonnet', effort: 'medium' });

  await run('document.documentElement.dataset.theme = "dark"');
  await open();
  await hover(model('opus'));
  await screenshot('model-effort-dark');
  await key('Escape');
  win.setContentSize(760, 620);
  await open();
  await hover(model('opus'));
  assert.equal(await run(`(() => { const r = document.querySelector('${effort}').getBoundingClientRect(); return r.left >= 7 && r.right <= innerWidth - 7 && r.top >= 7 && r.bottom <= innerHeight - 7; })()`), true, 'effort fits a small window');
  await screenshot('model-effort-small');
  await click(`${effort} .fx-bar:nth-child(4)`);
  assert.deepEqual(await choice(), { model: 'opus', effort: 'max' });
  await click('.ai-chip');
  await click('.ai-chip');
  assert.equal(await run('!!document.querySelector(".ai-menu:popover-open")'), false, 'chip click closes');
  await click('.ai-chip');
  win.webContents.sendInputEvent({ type: 'mouseDown', x: 24, y: 24, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: 24, y: 24, button: 'left', clickCount: 1 });
  await sleep(250);
  assert.equal(await run('!!document.querySelector(".ai-menu:popover-open")'), false, 'outside click closes');
  assert.deepEqual(errors, []);
  console.log(`AI picker UI passed. Screenshots: ${out}`);
} catch (error) {
  console.error(error);
  if (win) await screenshot('failure');
  process.exitCode = 1;
} finally {
  win?.destroy();
  await new Promise((r) => server.close(r));
  app.exit(process.exitCode ?? 0);
}
}
app.whenReady().then(verify).catch((error) => { console.error(error); app.exit(1); });
