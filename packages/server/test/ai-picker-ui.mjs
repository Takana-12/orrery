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
const E5 = ['low', 'medium', 'high', 'xhigh', 'max'];
const E6 = [...E5, 'ultra'];
const m = (id, label, efforts = E5, more = {}) => ({ id, label, efforts, ...more });
// As Claude Code and Codex answer (2026-12), and one model that has no effort to choose.
const lists = {
  claude: [m('default', 'Default (recommended)'), m('fable', 'Fable 5.2'), m('haiku', 'Haiku 5.5'), m('opus', 'Opus 5.5'), m('sonnet', 'Sonnet 5.5'), m('claude-fable-5-1', 'Fable 5.1'), m('claude-haiku-4-5-20251001', 'Haiku 4.5', []), m('claude-sonnet-5', 'Sonnet 5'), m('claude-opus-5', 'Opus 5'), m('claude-opus-4-8', 'Opus 4.8'), m('claude-opus-4-6', 'Opus 4.6', ['low', 'medium', 'high', 'max']), m('plain', 'Without effort', [])],
  codex: [m('gpt-6.3-astra', 'GPT-6.3-Astra', [...E6, 'persistent'], { isDefault: true }), m('gpt-6.2-astra', 'GPT-6.2-Astra', E6), m('gpt-6.2-sol', 'GPT-6.2-Sol', E6), m('gpt-6.1-terra', 'GPT-6.1 Terra', E6), m('gpt-6.1-sol', 'GPT-6.1-Sol', E6), m('gpt-6-luna', 'GPT-6-Luna')],
};
let models;
const html = `<!doctype html><html lang="ja" data-theme="light"><link rel="stylesheet" href="/ai-grid.css"><link rel="stylesheet" href="/app.css">
<style>#reply { position: fixed; left: 240px; top: 24px; } #fixture { position: fixed; left: 240px; bottom: 32px; width: min(680px, calc(100vw - 256px)); }</style>
<div id="reply"></div><div id="fixture"></div><script type="module">
import { store } from '/js/logic/store.js';
import { ensureModels } from '/js/logic/ai.js';
import { newWorkForm } from '/js/ui/views/new-work.js';
import { effortPicker } from '/js/ui/effort-picker.js';
store.state = { projects: Array.from({length: 35}, (_, i) => ({ id: 'p' + i, name: 'Workspace ' + i, rootPath: '/work/' + i })),
  settings: { providers: ['claude', 'codex'] }, auth: { claude: {loggedIn: true}, codex: {loggedIn: true} } };
localStorage.setItem('crProvider', 'claude');
// Last used: a model that has a successor by now.
localStorage.setItem('crChoice:claude', JSON.stringify({model: 'claude-opus-4-8', effort: 'medium'}));
await Promise.all(['claude', 'codex'].map(ensureModels));
document.querySelector('#fixture').append(newWorkForm().node);
document.querySelector('#reply').append(effortPicker({ value: { provider: 'claude', model: 'claude-opus-4-6', effort: 'high' }, onChange: (e) => { window.reply = e; } }).node);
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
  if (!/^\/(js\/[\w/.-]+\.js|app\.css|ai-grid\.css)$/.test(path) || path.includes('..')) { res.writeHead(404); return res.end(); }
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
const choice = () => run(`[localStorage.getItem('crProvider'), ...Object.values(JSON.parse(localStorage.getItem('crChoice:' + localStorage.getItem('crProvider'))))].join(' ')`);
const chip = () => run(`document.querySelector('.ai-chip').title`);
const cell = (id, effort) => `.ag-row[data-model="${id}"] [data-effort="${effort}"]`;
const named = (id) => `.ag-row[data-model="${id}"] .ag-name`;
const checked = () => run(`document.querySelector('.ag [aria-checked=true]')?.getAttribute('aria-label') ?? null`);
const isOpen = (menu = '.ai-menu') => run(`!!document.querySelector('${menu}:popover-open')`);
const mouse = async (type, p) => { win.webContents.sendInputEvent({ type, ...p, button: 'left', clickCount: 1, ...(type === 'mouseMove' ? { modifiers: ['leftButtonDown'] } : {}) }); await sleep(60); };
/** Where the disc is drawn, against the point it should be on. */
const off = (sel) => run(`(() => { const [a, b] = ['.ag-mark', ${JSON.stringify(sel)}].map((x) => document.querySelector(x).getBoundingClientRect()); return Math.hypot(a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2); })()`);
const inside = () => run(`(() => { const r = document.querySelector('.ai-menu').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && document.querySelector('.ai-menu').scrollWidth <= document.querySelector('.ai-menu').clientWidth; })()`);
async function open() { await click('.ai-chip'); assert.equal(await isOpen(), true); }
async function screenshot(name) { writeFileSync(join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG()); }

async function verify() {
try {
  const { withNewer } = await import('../src/application/newest-models.ts');
  models = Object.fromEntries(Object.entries(lists).map(([p, l]) => [p, withNewer(l)]));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  win = new BrowserWindow({ width: 1400, height: 1000, show: false, webPreferences: { backgroundThrottling: false, offscreen: true } });
  win.webContents.focus();
  win.webContents.on('console-message', (details) => { if (details.level === 'error') errors.push(details.message); });
  await win.loadURL(`http://127.0.0.1:${server.address().port}`);
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await until(() => run('window.ready === true'), 'home composer');
  await click('button.chip[aria-haspopup][aria-label^="ワークスペース"]');
  const height = await run('document.querySelector(".workspace-menu").getBoundingClientRect().height');
  assert.equal(height, 660);
  await screenshot('workspaces');
  await key('Escape');
  assert.match(await chip(), /Claude Code・Opus 5\.5・思考量 中/, 'the older model used last gives its successor');

  // One press: agent, model and effort.
  await open();
  assert.deepEqual(await run(`[...document.querySelectorAll('.ag-row .ag-name span')].map((n) => n.textContent)`), ['既定', 'Without effort', 'Fable 5.2', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5', '既定', 'GPT-6.3-Astra', 'GPT-6.2-Sol', 'GPT-6.1 Terra', 'GPT-6-Luna'], 'only the newest of each family');
  assert.deepEqual(await run(`[...document.querySelectorAll('.ag-col')].map((n) => n.textContent)`), ['低', '中', '高', '最高', '最大', 'ウルトラ', '持続']);
  assert.equal(await checked(), 'Opus 5.5・思考量 中');
  assert.ok((await off(cell('opus', 'medium'))) < 1, 'the mark is on the chosen point');
  assert.equal(await inside(), true);
  await screenshot('grid-light');
  const was = await run(`JSON.stringify(localStorage)`);
  await hover(cell('gpt-6.2-sol', 'xhigh'));
  assert.equal(await run(`JSON.stringify(localStorage)`), was, 'pointing at a point changes nothing');
  assert.deepEqual(await run(`[document.querySelector('.ag-col.on').textContent, document.querySelector('.ag-row.on').dataset.model]`), ['最高', 'gpt-6.2-sol'], 'and says where it is');
  await screenshot('grid-pointed');
  await click(cell('gpt-6.2-sol', 'xhigh'));
  assert.equal(await choice(), 'codex gpt-6.2-sol xhigh');
  await sleep(150);
  assert.equal(await isOpen(), false, 'settled: the menu goes');

  // Drawn: the mark follows, nothing is chosen before it is let go.
  await open();
  await mouse('mouseMove', await point(cell('gpt-6.2-sol', 'xhigh')));
  await mouse('mouseDown', await point(cell('gpt-6.2-sol', 'xhigh')));
  await mouse('mouseMove', await point(cell('gpt-6-luna', 'high')));
  assert.equal(await checked(), 'GPT-6-Luna・思考量 高', 'seen while it is drawn');
  const wide = await point(cell('gpt-6.2-sol', 'ultra'));
  await mouse('mouseMove', { x: wide.x, y: (await point(cell('opus', 'low'))).y });
  assert.equal(await checked(), 'Opus 5.5・思考量 最大', 'where a model has no such effort, its nearest');
  assert.equal(await choice(), 'codex gpt-6.2-sol xhigh', 'not chosen yet');
  await mouse('mouseMove', await point(cell('sonnet', 'high')));
  await sleep(250);
  assert.ok((await off(cell('sonnet', 'high'))) < 1, 'the mark is where the pointer is');
  await screenshot('grid-drawn');
  await mouse('mouseUp', await point(cell('sonnet', 'high')));
  assert.equal(await choice(), 'claude sonnet high');
  await sleep(300);
  assert.equal(await isOpen(), false);

  // Let go well outside: as it was, and the menu stays.
  await open();
  await mouse('mouseDown', await point(cell('sonnet', 'high')));
  await mouse('mouseMove', await point(cell('fable', 'max')));
  await mouse('mouseMove', { x: 20, y: 20 });
  assert.equal(await checked(), 'Sonnet 5.5・思考量 高');
  await mouse('mouseUp', { x: 20, y: 20 });
  await sleep(250);
  assert.equal(await choice(), 'claude sonnet high', 'drawn away: nothing chosen');
  // Escape while it is drawn calls off the drag only.
  if (!(await isOpen())) await open();
  await mouse('mouseDown', await point(cell('sonnet', 'high')));
  await mouse('mouseMove', await point(cell('fable', 'max')));
  await key('Escape');
  await mouse('mouseUp', await point(cell('fable', 'max')));
  await sleep(200);
  assert.equal(await choice(), 'claude sonnet high');
  if (!(await isOpen())) await open();

  // From a name into the points it is drawn as well.
  await mouse('mouseDown', await point(named('fable')));
  await mouse('mouseMove', await point(cell('fable', 'low')));
  await mouse('mouseUp', await point(cell('fable', 'low')));
  assert.equal(await choice(), 'claude fable low');
  await sleep(300);

  // A name alone keeps the effort; a model without efforts and the agent's own setting have none.
  await open();
  await click(named('haiku'));
  assert.equal(await choice(), 'claude haiku low');
  await open();
  await click(named('plain'));
  assert.equal(await choice(), 'claude plain ');
  await open();
  assert.equal(await checked(), 'Without effort');
  await screenshot('grid-name');
  await click('.ag-name[data-group=codex]');
  assert.match(await chip(), /Codex・既定$/);

  // The keyboard.
  await open();
  await key('Down');
  await key('Right');
  await key('Right');
  await key('Down');
  assert.equal(await run(`document.activeElement.getAttribute('aria-label')`), 'GPT-6.2-Sol・思考量 中');
  assert.match(await chip(), /既定$/, 'moving about chooses nothing');
  assert.deepEqual(await run(`[document.querySelector('.ag-row.on').dataset.model, document.querySelector('.ag-col.on').textContent]`), ['gpt-6.2-sol', '中'], 'and where it is can be seen');
  await screenshot('grid-keyboard');
  await key('Enter');
  assert.equal(await choice(), 'codex gpt-6.2-sol medium');
  await sleep(200);
  assert.equal(await run(`document.activeElement === document.querySelector('.ai-chip')`), true, 'back at the chip');

  // The next reply's effort: the work's own model, older or not.
  await click('.effort-chip');
  assert.deepEqual(await run(`[...document.querySelectorAll('.effort-menu .ag-col, .effort-menu .ag-name')].map((n) => n.textContent)`), ['低', '中', '高', '最大', 'Opus 4.6']);
  await screenshot('grid-reply');
  await click(`.effort-menu ${cell('claude-opus-4-6', 'max')}`);
  assert.equal(await run('window.reply'), 'max');
  assert.equal(await isOpen('.effort-menu'), false);

  await run('document.documentElement.dataset.theme = "dark"');
  await open();
  await screenshot('grid-dark');
  await key('Escape');
  assert.equal(await isOpen(), false);
  win.setContentSize(480, 420);
  await sleep(200);
  await run(`document.querySelector('#fixture').style.left = '16px'`);
  await open();
  assert.equal(await inside(), true, 'fits a small window');
  await screenshot('grid-small');
  await click('.ai-chip');
  assert.equal(await isOpen(), false, 'chip click closes');
  await open();
  await mouse('mouseDown', { x: 4, y: 4 });
  await mouse('mouseUp', { x: 4, y: 4 });
  await sleep(250);
  assert.equal(await isOpen(), false, 'outside click closes');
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
