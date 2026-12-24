// Isolated Electron test of work that finds its own workspace: real UI → real HTTP → application → real git folders,
// with stand-in agents (no provider is called) and a stand-in helper model.
// Run: npm run test:place-ui       Screenshots go under .control-room/place-ui-*/.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, session } from 'electron';
import { allowMicrophoneOnly } from '../../../apps/desktop/permissions.mjs';
import { ClaudeAdapter } from '../../provider-claude/src/index.ts';
import { CodexAdapter } from '../../provider-codex/src/index.ts';
import { App } from '../src/app.ts';
import { Accounts } from '../src/application/accounts.ts';
import { Assistant } from '../src/application/assistant.ts';
import { startHttp } from '../src/interface/http/server.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
mkdirSync(join(root, '.control-room'), { recursive: true });
const out = mkdtempSync(join(root, '.control-room/place-ui-'));
const fail = (error) => { writeFileSync(join(out, 'result.json'), JSON.stringify({ ok: false, error: String(error?.stack || error) })); app.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
mkdirSync(join(out, 'profile'), { recursive: true });
app.setPath('userData', join(out, 'profile'));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.on('window-all-closed', () => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MODELS = { claude: [{ id: 'opus', label: 'Opus', efforts: ['low', 'medium', 'high'], isDefault: true }, { id: 'haiku', label: 'Haiku', efforts: [] }], codex: [{ id: 'gpt-codex', label: 'GPT Codex', efforts: ['low', 'medium'], isDefault: true }] };
Accounts.prototype.watch = () => {};
Accounts.prototype.refreshLimits = async () => [];
Accounts.prototype.listModels = async (provider) => MODELS[provider];
Accounts.prototype.view = () => ({ claude: { loggedIn: true, plan: null, loginInProgress: false, error: null }, codex: { loggedIn: true, plan: null, loginInProgress: false, error: null } });
Assistant.prototype.queue = () => {};
let foundFolder = null;
let folderGuess = {};
Assistant.prototype.findFolder = async () => { await sleep(900); return { folders: foundFolder ? [foundFolder] : [], sure: false, make: null, ...folderGuess }; };
let guess = null;
Assistant.prototype.guessPlace = async () => { await sleep(500); return guess; };
let SAID = '';
let plan = [];
Assistant.prototype.planVoice = async (input) => ({ tasks: plan.map((t) => ({ sessionId: '', projectId: input.projects.at(-1).id, provider: 'claude', model: 'opus', effort: 'medium', ...t })) });

/** Agents that take the work, stay "running" until stopped, and are told apart by the folder they were started in. */
const started = [];
const live = new Set();
let control, server, win;
for (const A of [ClaudeAdapter, CodexAdapter]) {
  A.prototype.startSession = async (req) => {
    started.push(req);
    live.add(req.sessionId);
    control.core.sessionUpdate(req.sessionId, { lifecycle: 'running', process: 'alive' });
    control.journal.write(req.sessionId, 'user', req.shownPrompt ?? req.prompt);
  };
  A.prototype.isLive = (id) => live.has(id);
  A.prototype.interrupt = async (id) => { await sleep(300); control.core.sessionUpdate(id, { lifecycle: 'interrupted' }); };
  A.prototype.stop = async (id) => void live.delete(id);
}
const speech = { status: () => ({ id: 'x', label: 'x', state: 'ready', progress: 1, bytes: 1, error: null }), choices: () => [], prepare: async () => {}, warm: () => {}, transcribe: async () => SAID, draft: async () => null, close: () => {} };

const WAIT = 2000; // the moment before a start, shortened for the test (5 s in the app)
const errors = [];
const until = async (check, what) => { for (let i = 0; i < 200; i++) { if (await check()) return; await sleep(50); } throw new Error(`Timed out waiting for: ${what}`); };
const run = (code) => win.webContents.executeJavaScript(code);
const text = (sel) => run(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const has = (sel) => run(`!!document.querySelector(${JSON.stringify(sel)})`);
const key = (keyCode) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode }); };
const shot = async (name) => writeFileSync(join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());
/** A real mouse click at the middle of the first match (with `word` in it, if given). */
const click = async (sel, word = '') => {
  const at = await run(`(() => { const n = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.includes(${JSON.stringify(word)})); if (!n) return null; const r = n.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
  assert.ok(at, `nothing to click: ${sel} ${word}`);
  const [x, y] = at;
  for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
  await sleep(120);
};
const write = async (words) => {
  await run(`(() => { const b = document.querySelector('form.new textarea'); b.focus(); b.value = ${JSON.stringify(words)}; b.dispatchEvent(new Event('input', { bubbles: true })); })()`);
};
const send = async (words) => { await write(words); await click('form.new button[type=submit]'); };
const at = (n) => started[n]?.cwd.split(/[\\/]/).pop();

async function verify() {
  try {
    const folder = (n) => {
      const d = join(out, n);
      mkdirSync(d);
      const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: d, windowsHide: true });
      writeFileSync(join(d, 'README.md'), n);
      git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'first');
      return d;
    };
    control = new App({ dbPath: join(out, 'test.sqlite'), speech, workRoots: () => [{ path: join(out, 'disk'), skip: [] }], pickFolder: async () => join(out, 'disk', 'recipes') });
    mkdirSync(join(out, 'disk'));
    for (const n of ['disk/diarybox', 'disk/kakeibo', 'disk/recipes', 'disk/voicebook', 'disk/herbarium', 'disk/birdsong']) folder(n);
    const [orrery, komeshi, tsuzuri, report] = [['orrery', 'Orrery（エディタ）'], ['komeshi', '株式会社Komeshi'], ['video', 'Tsuzuri（動画）'], ['report', '授業課題']].map(([n, name]) => control.addProject(folder(n), name));
    control.setProjectOptions(komeshi, { approvalMode: 'ask' });
    control.setSettings({ maxConcurrent: 20, minFreeMemoryMB: 0 });
    const port = Number(process.env.ORRERY_TEST_PORT || 4876);
    server = await startHttp({ app: control, port, token: 'place-ui-test', uiDir: join(root, 'packages/server/public') });
    const page = `http://127.0.0.1:${port}`;
    allowMicrophoneOnly(session.defaultSession, page);
    win = new BrowserWindow({ show: false, width: 1280, height: 860, webPreferences: { contextIsolation: true, nodeIntegration: false, offscreen: true } });
    win.webContents.on('console-message', (d) => { if (d.level === 'error') errors.push(d.message); });
    await win.loadURL(page + '/#token=place-ui-test');
    await until(() => has('form.new textarea'), 'the home screen');
    win.webContents.focus();
    const quicker = () => run(`import('/js/logic/departures.js').then((m) => { m.departWait.ms = ${WAIT}; })`);
    await quicker();
    const chip = 'form.new .chip[aria-label^="ワークスペース"] .v';
    const visible = (sel) => run(`!!document.querySelector(${JSON.stringify(sel)})?.offsetParent`);

    // Nothing chosen: 自動. The name shows on the chip as soon as it is written, with what follows from the place.
    assert.equal(await text(chip), '自動');
    assert.equal(await visible('form.new .chip[aria-label^="承認"]'), false);
    await shot('01-empty');
    await write('Komeshiの料金ページを直して');
    await until(async () => (await text(chip)) === '自動: 株式会社Komeshi', 'the named workspace on the chip');
    assert.match(await run(`document.querySelector('form.new .chip[aria-label^="承認"]').title`), /毎回|確認/, 'approvals follow the workspace');
    await shot('02-named-while-typing');
    await write('');
    await until(async () => (await text(chip)) === '自動', 'the chip back to 自動');

    // Named: where it goes shows, and it starts there by itself after the moment.
    await send('Orreryで、設定画面の文字を減らして');
    await until(() => has('.dep.leaving'), 'the slip that says where it goes');
    assert.equal(await run('document.querySelector("form.new textarea").value'), '', 'the box is free at once');
    assert.match(await text('.dep.leaving'), /Orrery（エディタ）で始めます/);
    await sleep(400);
    await shot('03-leaving');
    assert.equal(started.length, 0);
    await until(() => started.length === 1, 'the start');
    assert.equal(at(0), 'orrery');
    await until(() => has('.sent-note b'), 'the note');
    await sleep(250);
    await shot('04-started');

    // Looking at where else it could go stops the clock; a pick sends it there.
    await send('Orreryで、READMEを直して');
    await until(() => has('.dep.leaving'), 'the second slip');
    await click('.dep.leaving button', '場所を変える');
    await until(() => has('.menu:popover-open'), 'the workspaces');
    const [button, menu] = await run('[document.querySelector(".dep [aria-haspopup]"), document.querySelector(".menu:popover-open")].map((n) => { const r = n.getBoundingClientRect(); return { x: r.left, top: r.top, bottom: r.bottom }; })');
    assert.ok(Math.abs(menu.x - button.x) < 4 && (Math.abs(menu.bottom - button.top) < 12 || Math.abs(menu.top - button.bottom) < 12), `the menu opens at its button: ${JSON.stringify({ button, menu })}`);
    await sleep(WAIT + 400);
    assert.equal(started.length, 1, 'nothing starts while the human is choosing');
    await shot('05-change-place');
    await click('.menu:popover-open .menu-item', 'Komeshi');
    await until(() => started.length === 2, 'the start elsewhere');
    assert.equal(at(1), 'komeshi');

    // A misheard name: asked, the likeliest first; the pick is remembered, and the same words then need no question.
    folderGuess = { projectIds: [report], said: 'orally' };
    await send('orallyの設定画面を直して');
    await until(() => has('.dep.asking'), 'the question');
    assert.equal(await text('.dep.asking [data-place]'), 'Orrery（エディタ）');
    await until(async () => (await run('document.querySelectorAll(".dep.asking [data-place]").length')) === 3, 'the third to join');
    assert.equal(await text('.dep.asking [data-place]'), 'Orrery（エディタ）', 'the first stays where it was');
    await shot('06-asking');
    assert.equal(started.length, 2);
    // The AI in view when it was sent is the one it starts with, whatever this workspace was last used with.
    const inView = await run('document.querySelector("form.new .ai-chip").title');
    assert.match(inView, /Claude Code・Opus/);
    await run(`localStorage.setItem('crChoiceWs:${orrery}', JSON.stringify({ provider: 'codex', model: 'gpt-codex', effort: 'low' }))`);
    await click('.dep.asking [data-place]', 'Orrery');
    await until(() => started.length === 3, 'the start after the pick');
    assert.equal([...control.core.state.sessions.values()].at(-1).provider, 'claude', 'the AI in view');
    await run(`localStorage.removeItem('crChoiceWs:${orrery}')`);
    assert.equal(at(2), 'orrery');
    await until(async () => /「orally」を Orrery.*覚えました/.test(await text('.notice') ?? ''), 'what was learnt');
    await shot('07-learnt');
    await send('orallyの音声を直して');
    await until(() => has('.dep.leaving'), 'no question this time');
    await click('.dep.leaving button[aria-label^="やめる"]');
    await until(async () => (await run('document.querySelector("form.new textarea").value')) === 'orallyの音声を直して', 'the words back in the box');
    assert.equal(await has('.dep'), false);
    // The notice takes it back.
    await click('.notice .act', '取り消す');
    await until(() => control.core.state.projects.get(orrery).aliases.length === 0, 'the name forgotten');

    // No name at all: nothing starts; the name alone answers.
    guess = null;
    await send('字幕を大きくして');
    await until(() => has('.dep.asking'), 'the question');
    await sleep(800);
    assert.equal(started.length, 3);
    await send('Tsuzuri');
    await until(() => started.length === 4, 'the start after the answer');
    assert.equal(at(3), 'video');
    assert.equal(started[3].shownPrompt ?? started[3].prompt, '字幕を大きくして');

    // Two places in one request: shown as two, started on the word. Light theme, narrow window.
    await run(`document.documentElement.dataset.theme = 'light'`);
    win.setSize(520, 860);
    await send('Orreryで設定画面を直して。あとKomeshiのトップの見出しも変えて');
    await until(() => has('.dep.split'), 'the parts');
    await sleep(400);
    await shot('08-split-narrow-light');
    assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'), true, 'no horizontal overflow');
    assert.equal(started.length, 4);
    win.setSize(1280, 860);
    await sleep(300);
    await click('.dep.split .primary');
    await until(() => started.length === 6, 'both parts');
    assert.deepEqual([at(4), at(5)].sort(), ['komeshi', 'orrery']);

    // Started in the wrong place after all: stopped there, done over, and what changed is in the record.
    await run(`document.documentElement.dataset.theme = 'dark'`);
    writeFileSync(join(out, 'video', 'made-by-the-agent.txt'), 'x');
    const wrong = started[3].sessionId;
    await run(`location.hash = '#/s/${wrong}'`);
    await until(() => has('.about-btn'), 'the work on screen');
    await click('.about-btn');
    await until(() => has('.sa-acts .move-work'), 'the button to do it over');
    await sleep(500);
    await click('.sa-acts .move-work');
    await until(() => has('.menu:popover-open'), 'the workspaces');
    await shot('09-move-menu');
    await click('.menu:popover-open .menu-item', '授業課題');
    await until(async () => /へ移しています/.test(await text('.s-title') ?? ''), 'the move to show at once');
    await until(() => started.length === 7, 'the work done over');
    assert.equal(at(6), 'report');
    await until(async () => (await run('location.hash')) === `#/s/${started[6].sessionId}`, 'the new work on screen');
    await until(async () => /made-by-the-agent\.txt/.test(await text('.session') ?? ''), 'what changed, in the record');
    await sleep(300);
    await shot('10-moved');
    assert.equal(control.core.state.sessions.get(wrong).lifecycle, 'interrupted');

    // Chosen by hand: as ever, at once, whatever the words say; then the box is back at 自動.
    await run('location.hash = "#/new"');
    await until(() => has('form.new textarea'), 'home');
    assert.equal(await visible('form.new .chip[aria-label^="ワークスペース"]'), false, 'at rest the box has no choices');
    await write('レポート');
    await click('form.new .chip[aria-label^="ワークスペース"]');
    await until(() => has('.menu:popover-open'), 'the workspaces');
    await shot('11-chip-menu');
    await click('.menu:popover-open .menu-item', '授業課題');
    assert.equal(await text(chip), '授業課題');
    await write('');
    assert.equal(await visible(chip), true, 'a place chosen by hand stays in view');
    await send('Orreryについてのレポートを書いて');
    await until(() => started.length === 8, 'the start');
    assert.equal(at(7), 'report');
    await until(async () => (await text(chip)) === '自動', 'the box back at 自動');

    // Reloaded in the middle of the moment: it comes back as a question.
    await send('Orreryで、ロゴを直して');
    await until(() => has('.dep.leaving'), 'the slip');
    await win.webContents.reload();
    await sleep(800);
    await until(() => has('.dep.asking'), 'the question after the reload');
    await quicker();
    await sleep(WAIT + 400);
    assert.equal(started.length, 8, 'nothing starts by itself after a reload');
    await click('.dep button[aria-label^="やめる"]');
    await write('');

    // By voice: named, it starts after the moment; not named, it asks and waits.
    const speak = async (said, tasks) => {
      SAID = said; plan = tasks;
      await run(`import('/js/logic/voice.js').then((m) => m.beginVoice('toggle'))`);
      await until(() => run(`import('/js/logic/store.js').then((m) => m.store.voice.live)`), 'the microphone');
      await sleep(1500); // the test device only beeps now and then: a shorter recording may be silent
      await run(`import('/js/logic/voice.js').then((m) => void m.endVoice())`);
      await until(() => has('.voice-task'), 'the plan');
      await sleep(500);
    };
    await run('document.querySelector("form.new textarea").blur()');
    await speak('設定画面の文字を減らして', [{ prompt: '設定画面の文字を減らして' }]);
    assert.match(await text('.voice-task .vt-ask'), /どこの作業？/);
    assert.equal(await run('document.querySelector(".voice-bar .primary").disabled'), true);
    await shot('12-voice-asks');
    await sleep(WAIT + 400);
    assert.equal(started.length, 8, 'it never starts by itself');
    await click('.vt-ask [data-place]', 'Orrery');
    await until(() => started.length === 9, 'the start after the pick');
    assert.equal(at(8), 'orrery');
    await sleep(700);
    await speak('Tsuzuriの字幕を大きくして', [{ prompt: '字幕を大きくして' }]);
    assert.ok(await has('.v-leaving'), 'the moment shows');
    assert.equal(await text('.voice-task .chip[aria-label^="ワークスペース"] .v'), 'Tsuzuri（動画）', 'the words win over the planner');
    await shot('13-voice-leaving');
    await until(() => started.length === 10, 'the start by itself');
    assert.equal(at(9), 'video');

    // Settings: the names of a workspace, and when voice waits.
    control.setProjectOptions(orrery, { aliases: ['orally', 'オーラリー'] });
    await run('location.hash = "#/settings"');
    await until(() => has('button[aria-label="Orrery（エディタ） の別名"].on'), 'the aliases in settings');
    await run(`document.querySelector('button[aria-label="Orrery（エディタ） の別名"]').scrollIntoView({ block: 'center' })`);
    await sleep(300);
    assert.equal(await run('[...document.querySelectorAll(".set-row.proj .ctl")].every((c) => new Set([...c.children].map((n) => { const r = n.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2 / 4); })).size === 1 && c.children.length === document.querySelector(".set-head").children.length - 1)'), true, 'every control of a workspace on one line, under its heading');
    await shot('14a-settings-projects');
    await click('button[aria-label="Orrery（エディタ） の別名"]');
    await until(() => has('dialog[open] textarea'), 'the box of aliases');
    assert.equal(await run('document.querySelector("dialog[open] textarea").value'), 'orally\nオーラリー');
    await sleep(400);
    await shot('14-aliases');
    await run('(() => { const b = document.querySelector("dialog[open] textarea"); b.value = "orally\\nTsuzuri"; })()');
    await click('dialog[open] .primary');
    await until(async () => /すでに Tsuzuri/.test(await run('[...document.querySelectorAll(".notice")].map((n) => n.textContent).join()')), 'a name already taken to be refused');
    assert.deepEqual(control.core.state.projects.get(orrery).aliases, ['orally', 'オーラリー']);
    await run(`document.querySelector('#set-voice').scrollIntoView()`);
    await sleep(300);
    await shot('15-settings-voice');

    // It fits no workspace. A folder of this computer named outright: it goes there, and that becomes a workspace.
    await run('location.hash = "#/new"');
    await until(() => has('form.new textarea'), 'home');
    const count = () => control.core.state.projects.size;
    await send('diaryboxで、記録の画面を直して');
    await until(() => has('.dep.leaving'), 'the slip for the folder');
    assert.match(await text('.dep.leaving'), /diaryboxを追加して始めます/);
    assert.equal(count(), 4, 'nothing is added yet');
    await sleep(300);
    await shot('16-folder-leaving');
    await until(() => started.length === 11, 'the start in the folder');
    assert.equal(at(10), 'diarybox');
    assert.equal(count(), 5);
    await until(async () => /diarybox をワークスペースに追加しました/.test(await run('[...document.querySelectorAll(".notice")].map((n) => n.textContent).join()')), 'the notice');
    await sleep(300);
    await shot('17-folder-added');
    // Found by the helper: offered beside the others, which stay where they are; one press adds it and starts.
    foundFolder = join(out, 'disk', 'kakeibo');
    await send('家計簿アプリの合計がずれるので直して');
    await until(() => has('.dep.asking'), 'the question');
    const first = () => run('(() => { const r = document.querySelector(".dep.asking [data-place]").getBoundingClientRect(); return [r.left, r.right]; })()');
    const stood = await first();
    await until(() => has('.dep.asking .found-folder'), 'the folder that was found');
    await until(async () => !(await has('.dep-more')), 'the end of the search');
    assert.deepEqual(await first(), stood);
    await shot('18-folder-found');
    win.setSize(520, 860);
    await sleep(300);
    assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'), true, 'no horizontal overflow');
    await shot('19-folder-found-narrow');
    win.setSize(1280, 860);
    await sleep(300);
    assert.equal(count(), 5);
    await click('.dep.asking .found-folder');
    await until(() => started.length === 12, 'the start in the folder found');
    assert.equal(at(11), 'kakeibo');
    assert.equal(count(), 6);
    // None found: the folder is opened by hand, from the same slip.
    foundFolder = null;
    await send('夕飯の献立を考えて');
    await until(() => has('.dep.asking'), 'the question');
    await click('.dep.asking button', 'ほか');
    await until(() => has('.menu:popover-open'), 'the workspaces');
    await shot('20-other-menu');
    await click('.menu:popover-open .menu-item', '別のフォルダを開く');
    await until(() => started.length === 13, 'the start in the folder picked');
    assert.equal(at(12), 'recipes');
    // By voice, the same.
    foundFolder = join(out, 'disk', 'voicebook');
    await run('document.querySelector("form.new textarea").blur()');
    await speak('声の本の目次を直して', [{ prompt: '声の本の目次を直して' }]);
    await until(() => has('.vt-ask .found-folder'), 'the folder, in the voice layer');
    await sleep(400);
    await shot('21-voice-folder');
    await click('.vt-ask .found-folder');
    await until(() => started.length === 14, 'the start');
    assert.equal(at(13), 'voicebook');

    // The helper is sure: it goes there by itself after a moment, and that can be stopped.
    folderGuess = { sure: true };
    foundFolder = join(out, 'disk', 'herbarium');
    await run('location.hash = "#/new"');
    await until(() => has('form.new textarea'), 'home');
    await send('押し花の図鑑アプリの検索を直して');
    await until(() => has('.dep.leaving'), 'the slip for the folder the helper is sure of');
    assert.match(await text('.dep.leaving'), /herbariumを追加して始めます/);
    assert.equal(await run('getComputedStyle(document.querySelector(".dep-run")).animationDuration'), '10s');
    const had = count();
    await sleep(300);
    await shot('22-found-leaving');
    await until(() => started.length === 15, 'the start by itself');
    assert.equal(at(14), 'herbarium');
    assert.equal(count(), had + 1);
    // By voice, the same.
    foundFolder = join(out, 'disk', 'birdsong');
    await run('document.querySelector("form.new textarea").blur()');
    await speak('鳥の声の図鑑を直して', [{ prompt: '鳥の声の図鑑を直して' }]);
    await until(() => has('.v-leaving'), 'the voice plan about to start');
    await sleep(400);
    await shot('23-voice-found-leaving');
    await until(() => started.length === 16, 'the start by itself, by voice');
    assert.equal(at(15), 'birdsong');
    // Something new: a folder is made for it when it is pressed.
    foundFolder = null;
    folderGuess = { make: { parent: join(out, 'disk'), name: '観葉植物ノート' } };
    await send('観葉植物の水やりを記録するアプリを作って');
    await until(() => has('.dep.asking .found-folder'), 'the folder to be made');
    assert.match(await text('.dep.asking .found-folder'), /観葉植物ノート.*新しく作る/);
    await until(async () => !(await has('.dep-more')), 'the end of the search');
    await shot('24-make');
    assert.equal(existsSync(join(out, 'disk', '観葉植物ノート')), false);
    await click('.dep.asking .found-folder');
    await until(() => started.length === 17, 'the start in the new folder');
    assert.equal(at(16), '観葉植物ノート');
    folderGuess = {};

    const placed = control.store.readPlacements();
    assert.equal(placed.filter((p) => p.by !== 'manual').length, started.length - 1);
    const real = errors.filter((e) => !/409/.test(e)); // the refusal just above
    assert.equal(real.length, 0, real.join('\n'));
    console.log(JSON.stringify({ ok: true, started: started.length, screenshots: out }));
    writeFileSync(join(out, 'result.json'), JSON.stringify({ ok: true }));
  } catch (error) {
    console.error(error, errors);
    writeFileSync(join(out, 'result.json'), JSON.stringify({ ok: false, error: String(error.stack || error), errors }));
    if (win && !win.isDestroyed()) await shot('failed').catch(() => {});
    process.exitCode = 1;
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (server) { server.closeAllConnections(); server.close(); }
    if (control) await control.shutdown();
    app.exit(process.exitCode ?? 0);
  }
}
app.whenReady().then(verify);
