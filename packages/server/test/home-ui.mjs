// The home screen, the corner, a work's screen and the boxes at rest, in a real window with real input. Isolated from
// the everyday app: its own profile, database and port, and no provider is ever asked.
// Run: npm run test:home-ui
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { App } from '../src/app.ts';
import { Accounts } from '../src/application/accounts.ts';
import { startHttp } from '../src/interface/http/server.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
mkdirSync(join(root, '.control-room'), { recursive: true });
const out = mkdtempSync(join(root, '.control-room/home-ui-'));
app.setPath('userData', join(out, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
Accounts.prototype.watch = () => {};
Accounts.prototype.refreshLimits = async () => [];
Accounts.prototype.listModels = async (p) => (p === 'claude' ? [{ id: 'opus', label: 'Opus', efforts: ['low', 'medium', 'high'], isDefault: true }] : [{ id: 'gpt', label: 'GPT', efforts: ['low', 'medium', 'high'], isDefault: true }]);
const LIMITS = (five, week) => ({ limits: [{ label: '5時間枠', kind: 'five_hour', usedPercent: five, state: 'ok', resetsAt: null }, { label: '週間枠', kind: 'weekly', usedPercent: week, state: 'ok', resetsAt: null }], limitsAt: Date.now(), limitsError: null, today: { input: 0, output: 0, cached: 0, turns: 0 }, week: { input: 0, output: 0, cached: 0, turns: 0 } });
/** Replies: refused while `refuse` is set. */
const replies = [];
let refuse = false;
App.prototype.sendMessage = async function (sessionId, words) {
  if (refuse) throw new Error('いまは送れません');
  replies.push({ sessionId, words });
  return { ok: true };
};
Accounts.prototype.usageSummary = async () => ({ claude: LIMITS(34, 92), codex: LIMITS(12, 70) });

let control, server, win;
const errors = [];
const run = (code) => win.webContents.executeJavaScript(code);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, label) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(50); }
  throw new Error(`Timed out: ${label}`);
}
const has = (sel) => run(`!!document.querySelector(${JSON.stringify(sel)})`);
const count = (sel) => run(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const text = (sel) => run(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
/** What can be pressed in `sel`, by the name a screen reader says. */
const buttons = (sel) => run(`[...document.querySelectorAll(${JSON.stringify(sel + ' button')})].filter((b) => b.getClientRects().length).map((b) => b.getAttribute('aria-label') ?? b.textContent.trim())`);
async function clickAt(x, y) {
  win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  await sleep(60);
}
async function click(sel) {
  const p = await run(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  await clickAt(p.x, p.y);
}
async function key(keyCode, modifiers = []) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await sleep(60);
}
/**
 * The sun on its way to another screen, noted at every frame: its middle, its width, and whether it is still the one
 * sphere there is. It must start where it was, never turn back or jump, and end where it stays.
 */
async function sunGoes(hash, sel) {
  const path = await run(`new Promise((done) => {
    const sun = document.querySelector('#corner .voice-orb, .home .voice-orb');
    const seen = [];
    const note = () => { const r = sun.getBoundingClientRect(); seen.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, one: sun.isConnected && document.querySelectorAll('.app .voice-orb').length === 1 && getComputedStyle(sun).opacity === '1' }); };
    note();
    const t0 = performance.now();
    location.hash = ${JSON.stringify(hash)};
    const step = () => { note(); if (performance.now() - t0 < 1300) requestAnimationFrame(step); else done(seen); };
    requestAnimationFrame(step);
  })`);
  assert.ok(await has(sel), `${hash}: ${sel}`);
  const [a, z] = [path[0], path.at(-1)];
  assert.ok(path.every((p) => p.one), 'one sphere all the way');
  assert.ok(Math.hypot(a.x - z.x, a.y - z.y) > 200 && Math.abs(a.w - z.w) > 100, 'it did travel');
  const whole = Math.hypot(a.x - z.x, a.y - z.y);
  /** How far along it is, by place and by size: 0 at the start, 1 at the end. */
  const along = path.map((p) => [1 - Math.hypot(p.x - z.x, p.y - z.y) / whole, (p.w - a.w) / (z.w - a.w)]);
  along.forEach(([place, size], i) => {
    assert.ok(Math.abs(place - size) < 0.02, `its size goes with its place (${place.toFixed(2)}, ${size.toFixed(2)})`);
    if (i) assert.ok(place >= along[i - 1][0] - 0.005, 'it never turns back');
  });
  assert.ok(along.filter(([p]) => p > 0.02 && p < 0.98).length >= 8, 'seen on its way, not cut');
  return z;
}
const go = async (hash, sel) => { await run(`location.hash = ${JSON.stringify(hash)}`); await until(() => has(sel), `${hash}: ${sel}`); };
const write = (sel, words) => run(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); b.value = ${JSON.stringify(words)}; b.dispatchEvent(new Event('input', { bubbles: true })); })()`);
async function shot(name) {
  await sleep(350);
  writeFileSync(join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());
}

/** Invented work, one piece in each state. */
function seed() {
  const { core, journal } = control;
  const p = core.addProject('orrery', 'D:\\dev\\orrery');
  const make = (title, lifecycle, extra = {}) => {
    const id = core.createSession({ projectId: p, provider: 'claude', title, model: 'opus' }).id;
    journal.write(id, 'user', `${title}をお願いします`);
    for (let i = 0; i < 5; i++) journal.write(id, 'tool', `▸ Bash: npm test ${i}`);
    journal.write(id, 'assistant', 'できました。');
    core.sessionUpdate(id, { lifecycle, process: 'alive', ...extra });
    return id;
  };
  const ids = { runs: make('設定画面を直す', 'running'), done: make('READMEの更新', 'turn_finished'), old: make('起動を速くする', 'turn_finished'), asks: make('請求テーブルの設計', 'waiting_for_user'), stopped: make('ログの整理', 'error') };
  core.attentionOpen({ sessionId: ids.asks, requestId: 'q1', type: 'user_question', summary: '持ち方を選んでください', reply: () => {}, questions: [{ id: 'q', header: '設計', text: 'どちらにしますか？', multiSelect: false, allowFreeText: true, isSecret: false, options: [{ label: '列を足す' }, { label: '表を分ける' }] }] });
  core.markSeen(ids.old);
  ids.away = make('片付けた作業', 'turn_finished');
  core.setArchived(ids.away, true);
  return ids;
}

async function verify() {
  try {
    control = new App({ dbPath: join(out, 'test.sqlite') });
    const ids = seed();
    // The application validates Host against the requested port, so choose a free port before starting it.
    const reservation = createServer();
    await new Promise((r) => reservation.listen(0, '127.0.0.1', r));
    const port = reservation.address().port;
    await new Promise((r) => reservation.close(r));
    server = await startHttp({ app: control, port, token: 'home-ui', uiDir: join(root, 'packages/server/public') });
    win = new BrowserWindow({ show: false, width: 1280, height: 860, useContentSize: true, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    win.webContents.focus();
    win.webContents.on('console-message', (d) => { if (d.level === 'error') errors.push(d.message); });
    await win.loadURL(`http://127.0.0.1:${port}/#token=home-ui`);
    await until(() => has('.o-dot[data-kind=ask]'), 'home');
    await sleep(600);

    // Home: the sky and the box. Nothing beside them but one menu.
    assert.equal(await run('document.querySelector("#corner").hidden'), true, 'no corner on home');
    await until(async () => /Opus/.test(await text('form.new .ai-chip')), 'the model');
    assert.deepEqual(await buttons('.home .s-foot form'), ['ファイルを添付', await run('document.querySelector("form.new .ai-chip").title'), await run('document.querySelector(".home form button.mic, .home form [aria-label*=\'声\'], .home form [aria-label*=\'音声\']")?.getAttribute("aria-label")')], 'at rest: a +, who answers, and a microphone');
    assert.deepEqual(await run('[...document.querySelectorAll(".o-dot")].map((d) => d.dataset.kind).sort()'), ['ask', 'done', 'finished', 'problem', 'running'].sort());
    assert.equal(await run(`getComputedStyle(document.querySelector('.o-dot[data-kind=ask] .name')).opacity`), '1', 'what waits is named');
    assert.equal(await run(`getComputedStyle(document.querySelector('.o-dot[data-kind=finished] .name')).opacity`), '0', 'a finished reply is a light until it is pointed at');
    await shot('01-home');
    await write('form.new textarea', '設定の文字を減らして');
    assert.ok((await buttons('.home .s-foot form')).length >= 5, 'the choices and the send button come with the words');
    await shot('02-writing');
    await write('form.new textarea', '');
    assert.equal((await buttons('.home .s-foot form')).length, 3, 'and go with them');
    // Before a word is written: who answers and how hard it thinks, with one press.
    await click('form.new .ai-chip');
    await until(() => has('.ai-menu:popover-open'), 'who answers');
    await sleep(250);
    await shot('02b-ai-at-rest');
    await click('.ag-row[data-model=opus] [data-effort=high]');
    assert.match(await run('document.querySelector("form.new .ai-chip").title'), /Claude Code・Opus・思考量 高/);
    await until(async () => !(await has('.ai-menu:popover-open')), 'the menu goes');
    await click('form.new .ai-chip');
    await until(() => has('.ai-menu:popover-open'), 'who answers, again');
    await sleep(250);
    await click('.ag-row[data-model=gpt] [data-effort=low]');
    await until(async () => /Codex・GPT・思考量 低/.test(await run('document.querySelector("form.new .ai-chip").title')), 'Codex, with one press');
    await until(async () => !(await has('.ai-menu:popover-open')), 'the menu closed');

    // The menu: inside the window, closed by Escape, by its button and by leaving the screen.
    await click('.home-menu');
    await until(() => has('.home-menu-list:popover-open'), 'the menu');
    assert.equal(await run(`(() => { const r = document.querySelector('.home-menu-list').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`), true);
    await shot('03-menu');
    await key('ESCAPE');
    await until(async () => !(await has('.home-menu-list')), 'Escape closes it');
    await sleep(220);
    await click('.home-menu');
    await until(() => has('.home-menu-list:popover-open'), 'the menu again');
    await click('.home-menu-list .menu-item[title^="設定"]');
    await until(() => has('.set-toc'), 'the settings');
    await until(async () => !(await has('.menu')), 'the menu gone');

    // The settings carry their own table of contents.
    await click('.set-toc .toc-row:nth-child(5)');
    assert.equal(await run('document.querySelector(".set-toc [aria-current]") === document.querySelector(".set-toc .toc-row:nth-child(5)")'), true);
    await until(() => run('document.querySelector("#main").scrollTop > 100'), 'the section to come');
    await shot('04-settings');

    // Between home and another screen the sun is one and the same sphere: it glides, its light with it.
    const middle = await sunGoes('#/', '.home');
    assert.ok(Math.abs(middle.x - await run('innerWidth / 2')) < 1, 'in the middle of home');
    await sunGoes('#/settings', '.set-toc');
    // Turned back half-way, it goes on from where it is.
    await run("location.hash = '#/'");
    await sleep(230);
    const half = await run(`(() => { const r = document.querySelector('.home .voice-orb').getBoundingClientRect(); return r.x + r.width / 2; })()`);
    const back = await run(`new Promise((done) => { location.hash = '#/settings'; const look = () => { const n = document.querySelector('#corner .voice-orb'); if (!n) return requestAnimationFrame(look); const r = n.getBoundingClientRect(); done(r.x + r.width / 2); }; requestAnimationFrame(look); })`);
    assert.ok(half > 60 && Math.abs(back - half) < 160, `turned back from where it was (${half} → ${back})`);
    await sleep(700);

    // What is left of the plans is on every screen, at the bottom left.
    assert.match(await run('document.querySelector("#limits").getAttribute("aria-label")'), /残り66%.*残り8%.*残り88%.*残り30%/);

    // The corner: the sun and a light per other thing that waits. The sun leads home.
    assert.deepEqual(await run('[...document.querySelectorAll(".c-light")].map((n) => n.className)'), ['c-light you', 'c-light bad', 'c-light ring']);
    await click('.c-home');
    await until(() => has('.home'), 'home');
    await until(() => has('.home .voice-orb'), 'the sun is there');
    await sleep(700);

    // Every light opens a panel with something in it. For a piece of work: a box to write in at once, and the way to
    // its own screen. The connection is not said to be lost over it, and the next picture from the server is drawn.
    const bannerShown = () => run('!document.querySelector("#banner").hidden');
    for (const [kind, id] of [['finished', ids.done], ['problem', ids.stopped], ['running', ids.runs], ['ask', ids.asks]]) {
      await click(`.o-dot[data-kind=${kind}]`);
      await until(() => has('.orbit-panel:not(.leaving) .op-body > *'), `${kind}: its panel is not empty`);
      control.core.sessionUpdate(ids.runs, { lastText: `次の知らせ ${kind}` });
      await sleep(250);
      assert.equal(await bannerShown(), false, `${kind}: no word of a lost connection`);
      assert.ok(await run(`import('/js/logic/store.js').then(({ store }) => store.server.sessions.some((s) => s.lastText === '次の知らせ ${kind}'))`), 'what the server sends still arrives');
      if (kind === 'finished' || kind === 'problem') {
        assert.equal(await run('document.activeElement.matches(".orbit-panel:not(.leaving) .composer textarea")'), true, `${kind}: ready to be written in`);
        assert.equal(await has('.orbit-panel:not(.leaving) .dictate'), true, `${kind}: and spoken into`);
        await win.webContents.insertText('続きを');
        // The rest of the panel changes under it: what is being written, and the cursor, stay.
        await run('void (window.box = document.activeElement)');
        control.core.sessionUpdate(id, { lastText: '書いている間に変わった', ...(kind === 'problem' ? { error: '書いている間に変わった' } : {}) });
        await until(async () => (await text('.orbit-panel:not(.leaving) .op-body'))?.includes('書いている間に変わった'), 'the row follows');
        await win.webContents.insertText('お願い');
        assert.equal(await run('document.activeElement === window.box && window.box.value'), '続きをお願い');
        await shot(`04-panel-${kind}`);
        await write('.orbit-panel:not(.leaving) .composer textarea', '');
      }
      await click('.orbit-panel:not(.leaving) .op-open');
      await until(async () => (await run('location.hash')) === `#/s/${id}`, `${kind}: its own screen`);
      await go('#/', '.home');
      await sleep(700);
    }

    // Sent from the panel: the work goes on and the panel closes. Refused: it is said, and the words are kept.
    refuse = true;
    await click('.o-dot[data-kind=problem]');
    await until(() => run('!!document.activeElement?.matches(".orbit-panel:not(.leaving) .composer textarea")'), 'the box');
    await win.webContents.insertText('続けてください');
    await key('ENTER', ['control']);
    await until(async () => (await text('#notices'))?.includes('いまは送れません'), 'the refusal is said');
    await sleep(900);
    refuse = false;
    await click('.o-dot[data-kind=problem]');
    await until(() => run('document.activeElement?.value === "続けてください"'), 'the words are still in the box');
    await click('.orbit-panel:not(.leaving) .composer .primary');
    await until(() => replies.length === 1, 'sent');
    assert.deepEqual(replies[0], { sessionId: ids.stopped, words: '続けてください' });
    await until(async () => !(await has('.orbit-panel:not(.leaving)')), 'the panel closes');
    await sleep(3600); // nobody answers here: the light is back once the effect has run out
    await until(() => has('.o-dot[data-kind=problem]:not(:disabled)'), 'the light is back');

    // A light opens its panel; the point at the end holds all finished work.
    await until(() => has('.o-dot[data-kind=done]'), 'the last point');
    await run(`document.querySelector('.o-dot[data-kind=done]').click()`);
    await until(() => has('.done-list'), 'the finished work');
    assert.deepEqual(await run('[...document.querySelectorAll(".done-row .t")].map((n) => n.textContent).sort()'), ['READMEの更新', '起動を速くする'].sort());
    await shot('05-finished');
    await run(`document.querySelector('.done-row .open').click()`);
    await until(() => has('.session:not(.home) .s-name'), 'the work');

    // A work's screen: its conversation, icons, and one panel with everything about it.
    await go(`#/s/${ids.done}`, '.msg.assistant');
    await until(async () => (await text('.s-name h1')) === 'READMEの更新', 'its title');
    assert.equal(await text('.did summary'), '5', 'what the agent did is one line');
    assert.equal(await count('.msg.tool'), 0);
    await click('.did summary');
    await until(async () => (await count('.msg.tool')) === 5, 'opened: each of them');
    assert.equal(await run('document.querySelector(".s-about").getClientRects().length'), 0);
    await shot('06-work');
    await click('.about-btn');
    await until(() => run('document.querySelector(".s-about").getClientRects().length > 0'), 'the panel');
    await sleep(400);
    assert.match(await text('.s-meta'), /ワークスペースorrery/);
    await shot('07-about');
    await key('ESCAPE');
    await until(() => run('document.querySelector(".s-about").hidden'), 'Escape closes it');
    assert.equal(await run('document.activeElement.classList.contains("about-btn")'), true, 'the focus is back');
    await click('.about-btn');
    await sleep(400);
    await clickAt(300, 500);
    await until(() => run('document.querySelector(".s-about").hidden'), 'a click beside it closes it');

    // Steered from the phone: the panel says it is in 厳格モード, and that is where it is taken off.
    control['guard'].set(ids.done, 'strict');
    await click('.about-btn');
    await until(() => has('.s-meta .guard-tag'), '厳格モード is shown');
    await shot('07b-guarded');
    await run('void (window.confirm = () => true)');
    await click('.s-meta .guard-tag');
    await until(async () => !(await has('.s-meta .guard-tag')), 'taken off at once');
    await until(() => !control.snapshot().sessions.find((s) => s.id === ids.done).guarded, 'and on the server');
    await key('ESCAPE');
    await until(() => run('document.querySelector(".s-about").hidden'), 'closed again');

    // Calling it done takes one press; it goes, and the screen goes home.
    await click('.done-btn');
    await until(() => has('.home'), 'home after it is done');
    await until(() => control.core.state.sessions.get(ids.done).archived, 'put away');

    // Put-away work is not in what the server keeps sending; its own screen still opens in full.
    assert.equal(await run(`import('/js/logic/store.js').then(({ store }) => store.server.sessions.some((s) => s.id === ${JSON.stringify(ids.away)}))`), false);
    await go(`#/s/${ids.away}`, '.msg.assistant');
    assert.equal(await text('.s-name h1'), '片付けた作業');
    await go('#/archive', '.pad');
    await until(async () => (await text('.pad'))?.includes('片付けた作業'), 'the archive list');

    // Tab goes from one work to the next without a list on screen.
    await go(`#/s/${ids.asks}`, '.s-name');
    await run('document.activeElement?.blur()');
    await key('TAB');
    await until(async () => { const h = await run('location.hash'); return h !== `#/s/${ids.asks}` && h.startsWith('#/s/'); }, 'the next work');

    // Narrow, and light: nothing sticks out.
    await run('document.documentElement.dataset.theme = "light"');
    win.setContentSize(400, 760);
    for (const [i, hash] of ['#/', `#/s/${ids.runs}`, `#/s/${ids.asks}`, '#/settings', '#/usage', '#/archive', '#/schedules'].entries()) {
      await run(`location.hash = ${JSON.stringify(hash)}`);
      await sleep(550);
      assert.equal(await run('document.documentElement.scrollWidth <= innerWidth && document.querySelector("#main").scrollWidth <= document.querySelector("#main").clientWidth'), true, `${hash} fits`);
      // What is left of the plans has a line of its own under the page: nothing lies over it.
      assert.equal(await run('(() => { const l = document.querySelector("#limits").getBoundingClientRect(); return l.height > 0 && l.left >= 0 && l.bottom <= innerHeight && document.querySelector("#limits").scrollWidth <= innerWidth && document.querySelector("#main").getBoundingClientRect().bottom <= l.top + 0.5; })()'), true, `${hash}: the limits fit`);
      await shot(`08-narrow-${i}`);
    }

    // Asked for less motion: the sun does not travel.
    win.setContentSize(1280, 860);
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await go('#/', '.home');
    await run(`location.hash = '#/s/${ids.runs}'`);
    await sleep(60);
    assert.equal(await run('document.querySelector("#corner .voice-orb").getAnimations().length'), 0);
    await shot('09-light-work');
    await go('#/', '.home');
    await shot('10-light-home');
    assert.deepEqual(errors, []);
  } catch (error) {
    errors.push(String(error.stack || error));
    console.error(error);
    if (win && !win.isDestroyed()) await shot('failed').catch(() => {});
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (server) { server.closeAllConnections(); server.close(); }
    if (control) await control.shutdown();
  }
  writeFileSync(join(out, 'result.json'), JSON.stringify({ ok: !errors.length, errors }));
  console.log(JSON.stringify({ ok: !errors.length, evidence: out, errors }));
  app.exit(errors.length ? 1 : 0);
}
app.whenReady().then(verify).catch((error) => { console.error(error); app.exit(1); });
