// こだわり診断 in the real window, against the real server and database; the helper's answer is made up (checkup-world.ts).
// From the settings: look, see the steps, take one, leave one, take the rest, take one out again, and what a refusal says.
// Run: npm run test:checkup-ui   (pictures go to the folder it names)
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const dir = mkdtempSync(join(tmpdir(), 'orrery-checkup-ui-'));
const shots = process.env.CHECKUP_SHOTS ?? join(dir, 'shots');
mkdirSync(shots, { recursive: true });
app.setPath('userData', join(dir, 'profile'));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.on('window-all-closed', () => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await app.whenReady();
  const { checkupWorld } = await import('./checkup-world.ts');
  const { startHttp } = await import('../src/interface/http/server.ts');
  const x = checkupWorld();
  x.app.setSettings({ preamble: '回答は日本語で。\nサブエージェントなど他のエージェントにタスクを振るときはopus5.5を基本として。\n100点で満足せず、貪欲に300点や500点の結果を目指し続けて。', sideChat: { provider: 'claude', model: 'claude-opus-4-6', effort: 'max' } });
  x.app.addKnowledgeEntry({ domainId: 'ui', text: '削除は、押されただけでは実行せず、確認を挟む。\n\n確認ダイアログは一切出さない。押したらすぐ実行する。' });
  const f = (ref, kind, title, why, before, after, ai = null) => ({ ref, kind, title, why, guide: 1, before, after, ai });
  x.w.summary = '確認についての食い違いを最初に直すのがおすすめです。ほかに、古いモデル名と、終わりの分からない要求があります。';
  x.w.findings = [
    f('T2', 'conflict', '削除の確認の指示が正反対', '「確認を挟む」と「一切出さない」が並び、AIがどちらに従うか決まりません。削除だけを例外にすれば、誤って消さないための確認を残したまま、ほかはすぐ実行できます。', '確認ダイアログは一切出さない。押したらすぐ実行する。', '削除のほかは確認ダイアログを出さず、押したらすぐ実行する。'),
    f('T1', 'stale', '任せ先のモデル名が古い', '1つ前のモデル名です。「最新のOpus」と書けば、世代が変わっても直さずに済みます。', 'opus5.5', '最新のOpus'),
    f('T1', 'vague', '「500点」の終わりが分からない', 'どこまでやれば達成かを確かめられず、時間と利用枠を使い続けるおそれがあります。', '結果を目指し続けて。', '結果を目指して。始める前に「何を満たせばその点数か」を確かめられる条件で決め、見直しは2回までにする。'),
    f('S3', 'stale', '古いモデルのまま考えすぎの設定', '新しいOpusの標準の思考量で、質を保ったまま速く返ります。', '', '', { model: 'opus', effort: 'medium' }),
  ];
  const { freePort } = await import('./phone-world.ts');
  const port = await freePort();
  await startHttp({ app: x.app, port, token: 'checkup', uiDir: resolve(dirname(fileURLToPath(import.meta.url)), '../public') });
  const errors = [];
  const win = new BrowserWindow({ show: false, x: -6000, y: 0, skipTaskbar: true, focusable: false, width: 1180, height: 900, useContentSize: true, frame: false, webPreferences: { backgroundThrottling: false } });
  win.showInactive();
  const page = win.webContents;
  page.on('console-message', (d) => { if (d.level === 'error') errors.push(d.message); });
  await win.loadURL(`http://127.0.0.1:${port}/#token=checkup`);
  const js = (code) => page.executeJavaScript(code);
  let n = 0;
  const shot = async (name) => { await sleep(300); await page.capturePage(); await sleep(80); writeFileSync(join(shots, `${String(n++).padStart(2, '0')}-${name}.png`), (await page.capturePage()).toPNG()); };
  const until = async (code, what) => {
    for (let i = 0; i < 80; i++) { if (await js(`!!(${code})`)) return; await sleep(50); }
    await shot('failed');
    throw new Error(`did not happen: ${what}\n${errors.join('\n')}`);
  };
  /** A real click on the button with this word (inside `within`). */
  const click = async (word, within = 'main') => {
    const at = await js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(within)} + ' button')].find((e) => e.offsetParent && e.textContent.trim() === ${JSON.stringify(word)}); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const p = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; return b.contains(document.elementFromPoint(p.x, p.y)) ? p : null; })()`);
    assert.ok(at, `「${word}」 can be pressed`);
    for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await sleep(60);
  };
  const item = (t) => `[...document.querySelectorAll('.ck-item')].find((e) => e.textContent.includes(${JSON.stringify(t)}))`;
  const step = (s) => console.log(`ok  ${s}`);

  await until(`document.querySelector('.home')`, 'the window is up');
  await js(`location.hash = '#/settings'`);
  await until(`[...document.querySelectorAll('.set-row')].some((e) => e.textContent.includes('こだわり診断'))`, 'the settings offer it');
  await js(`[...document.querySelectorAll('.set-row')].find((e) => e.textContent.includes('こだわり診断')).scrollIntoView({ block: 'center' })`);
  await shot('settings');
  await click('診断');
  await until(`location.hash === '#/knowledge/checkup'`, 'its own screen');
  await shot('start');

  let open;
  x.w.gate = new Promise((r) => (open = r));
  const before = x.app.core.state.settings.preamble;
  await click('診断する');
  await until(`document.querySelector('.ck-steps .now')?.textContent.includes('照らし合わせる')`, 'the steps are shown');
  await shot('running');
  open();
  await until(`document.querySelectorAll('.ck-item').length === 4`, 'the proposals');
  assert.equal(x.app.core.state.settings.preamble, before, 'nothing has changed yet');
  await shot('proposals');
  const right = await js(`(() => { const [a, b] = [...document.querySelectorAll('.ck-item .ck-acts button')].map((e) => [e.textContent.trim(), e.getBoundingClientRect().left]); return a[0] === '見送る' && b[0] === '入れる' && a[1] < b[1]; })()`);
  assert.ok(right, '入れる is at the right');
  step('looking changes nothing and shows the proposals');

  await click('入れる', '.ck-item:first-child');
  await until(`${item('正反対')}.classList.contains('applied')`, 'it folds at once');
  await until(`true`, '');
  for (let i = 0; i < 40 && ![...x.app.core.state.knowledge.entries.values()][0].text.includes('削除のほかは'); i++) await sleep(40);
  assert.match([...x.app.core.state.knowledge.entries.values()][0].text, /挟む。\n\n削除のほかは/);
  await click('見送る', '.ck-item:nth-child(3)');
  await until(`${item('500点')}.classList.contains('skipped')`, 'left as it is');
  await shot('decided');
  step('one is put in, one is left');

  // Edited elsewhere meanwhile: refused, with the reason in its place.
  x.app.setSettings({ preamble: before.replace('opus5.5', 'fable') });
  await click('残りをすべて入れる');
  await until(`document.querySelector('.ck-err:not([hidden])') && ${item('考えすぎ')}.classList.contains('applied')`, 'the other goes in, this one says why not');
  assert.match(await js(`${item('モデル名が古い')}.textContent`), /文章が変わっています/);
  assert.equal(x.app.core.state.settings.sideChat.model, 'opus');
  assert.match(x.app.core.state.settings.preamble, /fable/);
  await shot('refused');
  await click('元の文に戻す', '.ck-item:first-child');
  await until(`!${item('正反対')}.classList.contains('decided')`, 'offered again');
  for (let i = 0; i < 40 && [...x.app.core.state.knowledge.entries.values()][0].text.includes('削除のほかは'); i++) await sleep(40);
  assert.match([...x.app.core.state.knowledge.entries.values()][0].text, /一切出さない/);
  step('what changed meanwhile is not overwritten, and one is taken out again');

  await js(`document.documentElement.dataset.theme = 'light'`);
  win.setContentSize(520, 900);
  await sleep(300);
  assert.ok(await js(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth`), 'fits a narrow window');
  await js(`document.querySelector('.ck-src').open = true`);
  await shot('narrow-light');
  await js(`location.hash = '#/knowledge'`);
  win.setContentSize(1180, 900);
  await until(`document.querySelector('.kn-tune-open')`, 'the こだわり screen');
  await shot('knowledge');
  assert.deepEqual(errors, []);
  console.log(`pictures: ${shots}`);
}
main().then(() => app.exit(0), (e) => { console.error(e); app.exit(1); });
