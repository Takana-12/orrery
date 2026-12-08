// Real Electron input against two things that are easy to break without noticing:
//  - the window itself never scrolls (only the rail and the screen do), even when hidden text sits far down a long
//    list or the connection banner is shown;
//  - in a question, the written answer is a choice of its own: typing chooses it, choosing another option afterwards
//    sends that option although the text stays in the box.
// Run: npm run test:question-ui
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const pub = join(root, 'packages/server/public');
mkdirSync(join(root, '.control-room'), { recursive: true });
const out = mkdtempSync(join(root, '.control-room/question-ui-'));
app.setPath('userData', join(out, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

// The real page head and CSS, without the app; the fixture fills it with what used to push the page down.
const pageFixture = `<script type="module">
const long = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
document.querySelector('#banner').hidden = false;
document.querySelector('#banner').textContent = 'Orreryとの接続が切れました。';
document.querySelector('#rail').innerHTML = '<div class="rail-scroll">' + long(40, (i) => '<button class="strip"><span></span><span class="t">作業 ' + i + '</span></button>') +
  '<div class="group" id="far-group"><span class="sr-only">実行中</span>4</div>' + long(10, (i) => '<button class="strip"><span></span><span class="t">実行中 ' + i + '</span></button>') + '</div>';
document.querySelector('#main').innerHTML = '<div class="pad">' + long(80, (i) => '<p>行 ' + i + '</p>') + '<p id="far-main"><span class="sr-only">隠し</span>最後</p></div>';
document.querySelector('#live').textContent = '読み上げ';
window.ready = true;
</script>`;
const questionFixture = `<!doctype html><html lang="ja"><link rel="stylesheet" href="/app.css">
<body style="display:block; overflow:auto"><div id="banner" hidden></div><div class="pad" id="fixture"></div><script type="module">
import { store } from '/js/logic/store.js';
import { collectAnswers } from '/js/logic/actions.js';
import { ticket } from '/js/ui/ticket.js';
const item = { id: 'q1', sessionId: 's1', status: 'pending', type: 'user_question', createdAt: Date.now(), taskTitle: '設計', summary: '監視はどうしますか？',
  source: { provider: 'claude', requestId: 'r1', providerSessionId: 'p1', generation: 1 }, allowDecline: false, context: null,
  questions: [
    { id: 'a', text: '監視はどうしますか？', options: [{ label: 'UptimeRobot', description: '無料' }, { label: 'Better Stack' }], multiSelect: false, allowFreeText: true },
    { id: 'b', text: 'どれを入れますか？', options: [{ label: 'ログ' }, { label: '通知' }], multiSelect: true, allowFreeText: true },
  ] };
store.state = { sessions: [], items: [item] };
document.querySelector('#fixture').append(ticket(item, { linkToSession: false }));
window.answers = () => collectAnswers(item);
window.ready = true;
</script></body></html>`;

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/page') {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(readFileSync(join(pub, 'index.html'), 'utf8').replace('<script type="module" src="/js/main.js"></script>', pageFixture));
  }
  if (path === '/question') { res.setHeader('content-type', 'text/html; charset=utf-8'); return res.end(questionFixture); }
  if (!/^\/(js\/[\w/.-]+\.js|app\.css)$/.test(path) || path.includes('..')) { res.writeHead(404); return res.end(); }
  res.setHeader('content-type', extname(path) === '.css' ? 'text/css' : 'text/javascript');
  res.end(readFileSync(join(pub, path)));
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
  return run(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(); return { x: Math.round(r.x + Math.min(r.width / 2, 12)), y: Math.round(r.y + r.height / 2) }; })()`);
}
async function click(selector) {
  const p = await point(selector);
  win.webContents.sendInputEvent({ type: 'mouseMove', ...p });
  win.webContents.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
  await sleep(120);
}
async function type(text) {
  for (const ch of text) win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
  await sleep(120);
}
async function screenshot(name) { writeFileSync(join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG()); }
const checked = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).checked`);
const pageScroll = () => run('({ top: document.scrollingElement.scrollTop, height: document.scrollingElement.scrollHeight, view: innerHeight })');

async function verify() {
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    win = new BrowserWindow({ width: 1200, height: 800, show: false, webPreferences: { backgroundThrottling: false, offscreen: true } });
    win.webContents.focus();
    win.webContents.on('console-message', (details) => { if (details.level === 'error') errors.push(details.message); else if (process.env.DEBUG_UI) console.log(details.message); });

    // ---- the window does not scroll ----
    await win.loadURL(`${base}/page`);
    await until(() => run('window.ready === true'), 'page fixture');
    let s = await pageScroll();
    assert.equal(s.height, s.view, 'nothing reaches below the window, banner shown and hidden text far down');
    assert.equal(await run('document.querySelector(".app").getBoundingClientRect().bottom'), s.view, 'the app ends at the window edge under the banner');
    await run('window.scrollTo(0, 500); document.querySelector("#far-group").scrollIntoView(); document.querySelector("#far-main").scrollIntoView()');
    await sleep(100);
    s = await pageScroll();
    assert.equal(s.top, 0, 'not even a script moves the window');
    assert.ok(await run('document.querySelector(".rail-scroll").scrollTop > 0 && document.querySelector("#main").scrollTop > 0'), 'the rail and the screen still scroll inside');
    win.webContents.sendInputEvent({ type: 'mouseWheel', x: 600, y: 400, deltaX: 0, deltaY: -2000 });
    await sleep(150);
    assert.equal((await pageScroll()).top, 0, 'the wheel moves no window either');
    await run('document.querySelector("#banner").hidden = true');
    s = await pageScroll();
    assert.equal(s.height, s.view, 'and without the banner');
    await screenshot('page');
    // Phones keep the page scroll (one column, the list under the screen).
    win.setContentSize(500, 800);
    await until(() => run('innerWidth === 500'), 'phone width');
    assert.ok((await pageScroll()).height > 800, 'a phone scrolls the page itself');
    win.setContentSize(1200, 800);

    // ---- the written answer is a choice ----
    await win.loadURL(`${base}/question`);
    await until(() => run('window.ready === true'), 'question fixture');
    const opt = (q, i) => `.qblock:nth-child(${q} of .qblock) .choice:nth-child(${i} of .choice) input`;
    const freeBox = (q) => `.qblock:nth-child(${q} of .qblock) .choice.free input:not([type=text])`;
    const freeText = (q) => `.qblock:nth-child(${q} of .qblock) .choice.free input[type=text]`;
    assert.equal(await run(`document.querySelector('${freeText(1)}').placeholder`), 'ほかの答えを入力');
    assert.equal(await run(`(() => { const b = document.querySelector('${freeBox(1)}').getBoundingClientRect(), t = document.querySelector('${freeText(1)}').getBoundingClientRect(); return b.right < t.left; })()`), true, 'its button sits left of the box');
    await click(opt(1, 1));
    assert.equal(await checked(opt(1, 1)), true);
    await click(freeText(1));
    assert.equal(await checked(opt(1, 1)), true, 'only clicking into the box chooses nothing');
    await type('Grafana');
    assert.equal(await checked(freeBox(1)), true, 'typing chooses the written answer');
    assert.equal(await checked(opt(1, 1)), false, 'and lets go of the option chosen before');
    assert.equal(await run('document.querySelectorAll(".qblock:nth-child(1 of .qblock) .choice:has(input:checked)").length'), 1, 'one row looks chosen');
    await screenshot('question-written');
    await click(opt(1, 2));
    assert.equal(await checked(opt(1, 2)), true);
    assert.equal(await checked(freeBox(1)), false);
    assert.equal(await run(`document.querySelector('${freeText(1)}').value`), 'Grafana', 'the text stays');
    // Multi-select: the written answer joins the ticked options.
    await click(opt(2, 1));
    await click(freeText(2));
    await type('監査');
    assert.equal(await checked(opt(2, 1)), true);
    assert.equal(await checked(freeBox(2)), true);
    assert.deepEqual((await run('window.answers()')).answers, { a: ['Better Stack'], b: ['ログ', '監査'] }, 'a later choice wins over the kept text');
    await screenshot('question-option-again');
    // Choosing the written answer again by its button (or its number key) sends it and puts the cursor in the box.
    await click(freeBox(1));
    assert.equal(await checked(opt(1, 2)), false);
    assert.equal(await run(`document.activeElement === document.querySelector('${freeText(1)}')`), true);
    assert.deepEqual((await run('window.answers()')).answers.a, ['Grafana']);
    assert.equal(await run(`document.querySelector('${freeBox(1)}').dataset.key`), '3', 'its number key comes right after the options');
    // Emptying the box un-chooses it.
    await run(`(() => { const t = document.querySelector('${freeText(2)}'); t.value = ''; t.dispatchEvent(new Event('input')); })()`);
    assert.equal(await checked(freeBox(2)), false);
    assert.deepEqual((await run('window.answers()')).answers.b, ['ログ']);
    await run('document.documentElement.dataset.theme = "light"');
    await screenshot('question-light');
    assert.deepEqual(errors, []);
    console.log(`Question and page-scroll UI passed. Screenshots: ${out}`);
  } catch (error) {
    console.error(error, errors);
    if (win) await screenshot('failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    win?.destroy();
    await new Promise((r) => server.close(r));
    app.exit(process.exitCode ?? 0);
  }
}
app.whenReady().then(verify).catch((error) => { console.error(error); app.exit(1); });
