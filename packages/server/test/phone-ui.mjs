// What can be done on the phone, with real touches (phone-screen.mjs): answering, putting work away and taking it back, reading
// a page and turning to the next, going on with work and its files, following it live, the magnifier and where new work goes,
// words kept while moving about, writing with the iPhone's keyboard up, and nothing wider than the screen on a small phone.
// How the pages move is phone-deck-ui.mjs. Leaves pictures in the folder it names.
// Run: npm run test:phone-ui
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nativeImage, nativeTheme } from 'electron';
import { phoneScreen, run, sleep } from './phone-screen.mjs';

/** The page that is open. */
const NOW = '.card.now ';
/** How far it is from its end. */
const LEFT = `(({ scrollHeight: h, clientHeight: c, scrollTop: y }) => h - c - y)(document.querySelector('${NOW}.pane'))`;

run(async (ready) => {
  const t = await phoneScreen();
  ready(t);
  const { w, ids, dir, page, js, cdp, frames, until, shot, middle, touch, drag, press, tap, pressed, type, attach, fits, pages, step } = t;
  const hash = () => js('location.hash');
  const front = () => js('deck.front');
  const scrolled = () => js(`document.querySelector('${NOW}.pane').scrollTop`);
  const scroll = (to) => js(`document.querySelector('${NOW}.pane').scrollTop = ${to}`);
  const onTab = () => js(`document.querySelector('.tabs [aria-selected=true]')?.dataset.tab`);
  const pick = async (id) => {
    await tap(`.tabs [data-tab=${id}]`);
    assert.equal(await onTab(), id, `${id} is shown at once`);
    await pages.rest();
  };
  const yes = async () => {
    await until(`document.querySelector('.popup .go')?.disabled === false`, 'it asks first');
    await tap('.popup .go');
    await until(`!document.querySelector('.popup')`, 'answered');
    await pages.rest();
  };
  /** Straight to a page, as from a link; to all of them with nothing. */
  const go = async (id = null) => {
    await js(`location.hash = '${id ? `#/w/${id}` : '#/'}'`);
    await until(id ? `deck.paged && deck.front === '${id}'` : `!deck.paged && document.querySelector('#bar .lens')`, id ? 'the page' : 'all pages');
    await pages.rest();
  };

  await until(`document.querySelector('.panel .ask') && !deck.moving`, 'the overview is drawn');
  assert.equal(await onTab(), 'run', 'it opens where something waits');
  await fits('overview');
  await shot('overview');

  // ---- answering where it stands: the risky one needs a second tap ----
  assert.equal(await front(), ids.ask1, 'what waits longest is in front');
  assert.equal(await js(`document.querySelectorAll('.panel .ask').length`), 1, 'only its own request');
  const waiting = () => js(`ctx.rows.run.filter((s) => s.items).length`);
  const asked = await waiting();
  await tap('.panel .go');
  await sleep(100);
  assert.ok(await js(`document.querySelector('.panel .sure')?.disabled`), 'a second tap at once does nothing');
  await sleep(800);
  await shot('risky');
  await tap('.panel .sure');
  await until(`deck.front !== '${ids.ask1}' && !deck.moving && document.querySelector('.panel .ask')`, 'answered: the next request comes to the front by itself');
  assert.equal(await waiting(), asked - 1);
  await shot('next-request');
  step('a request is answered over the cards, a risky one with two taps, and the next one comes');

  // ---- put away with the button, and taken back ----
  await pick('done');
  assert.deepEqual((await pages.names('done')).sort(), ['READMEの英訳', 'カートの合計金額のずれを直す'], 'only finished work');
  await shot('tab-done');
  const readme = await pages.id('READMEの英訳');
  const has = (id) => js(`deck.order.includes('${id}')`);
  await pages.to(readme);
  await tap('.away');
  await until(`document.querySelector('dialog.popup[open]')`, 'it asks first');
  assert.match(await js(`document.querySelector('.popup').textContent`), /アーカイブしますか？READMEの英訳/);
  assert.ok(await js(`document.querySelector('.popup .go').disabled`), 'a quick second tap does not answer it');
  await sleep(500);
  await shot('confirm');
  await tap('.popup button:not(.go)');
  await until(`!document.querySelector('.popup')`, 'closed');
  assert.ok(await has(readme), 'no: it stays');
  await pages.rest();
  await tap('.away');
  await until(`document.querySelector('.popup')`, 'asked');
  await press({ x: 180, y: 40 });
  await until(`!document.querySelector('.popup')`, 'a press beside it is a no');
  assert.ok(await has(readme));
  await pages.rest();
  await tap('.away');
  await yes();
  assert.equal(await has(readme), false, 'put away');
  await until(`document.querySelector('.foot button:not([hidden])')?.textContent === '元に戻す'`, 'a way back is offered');
  await shot('put-away');
  await tap('.foot button:not([hidden])');
  await until(`deck.front === '${readme}' && !deck.moving`, 'taken back, and in front');
  // The PC says no: it is there again, and why is told until one goes on to other work.
  await js(`window.fetchWas = window.fetch; window.fetch = (path, how) => (/accept$/.test(path) ? Promise.resolve(Response.json({ error: 'PCで開かれています' }, { status: 409 })) : fetchWas(path, how)); true`);
  await tap('.away');
  await yes();
  await until(`document.querySelector('.fault.told')?.checkVisibility({ visibilityProperty: true, opacityProperty: true })`, 'what went wrong is told');
  assert.match(await js(`document.querySelector('.fault.told').textContent`), /^READMEの英訳：アーカイブできませんでした：PCで開かれています$/);
  assert.ok(await has(readme), 'and it is there again');
  await fits('what went wrong');
  await shot('refused');
  await js('window.fetch = fetchWas; true');
  await pages.to(await js('deck.order.find((id) => id !== deck.front)'));
  await until(`document.querySelector('.fault.told').hidden`, 'gone on to other work: enough said');
  await pages.to(ids.cart);
  await pages.to(readme);
  assert.ok(await js(`document.querySelector('.fault.told').hidden`), 'and it is not said again');
  await tap('.away');
  await yes();
  step('work is put away after a question, and taken back');

  // ---- the switch: what stopped, and a finger run along it ----
  assert.deepEqual(await js(`[...document.querySelectorAll('.tabs [data-tab]')].map((b) => b.dataset.tab)`), ['halt', 'done', 'run'], 'no archive on the phone');
  await pick('halt');
  assert.equal(await js(`document.querySelector('#none').textContent`), '止まっている作業はありません');
  await shot('tab-stopped');
  const seat = (id) => middle(`.tabs [data-tab=${id}]`);
  const [left, right] = [await seat('halt'), await seat('run')];
  await drag(left, right.x - left.x, 0);
  assert.equal(await onTab(), 'run', 'the lens follows the finger');
  await pages.rest();
  step('the switch shows one kind of work at a time');

  // ---- a page, its neighbours, back to all ----
  await pick('done');
  await pages.open(ids.cart);
  assert.equal(await hash(), `#/w/${ids.cart}`);
  assert.deepEqual(await js(`((b) => [b.dataset.due, b.getAttribute('aria-label'), b.querySelector('.dot').checkVisibility()])(document.querySelector('#bar .pages'))`), ['acc', `一覧（${await js('ctx.order.length')}件、判断待ちあり）`, true], 'the way back says that something waits there');
  await until(`document.querySelector('${NOW}.md table')`, 'what came back');
  await fits('a page');
  assert.match(await js(`document.querySelector('${NOW}time').textContent`), /^\d+:\d\d$/, 'when the latest answer was written');
  assert.match(await js(`document.querySelector('${NOW}header .small').textContent`), /返答が完了・(たった今|\d+分前)/);
  await sleep(600); // a button that has just changed its meaning is not pressed yet
  await tap('#bar .act');
  await until(`document.querySelector('.popup .go')?.disabled === false`, 'the page asks, too');
  await fits('the question before archiving');
  await shot('confirm-page');
  await tap('.popup button:not(.go)');
  assert.equal(await hash(), `#/w/${ids.cart}`, 'no: still here');
  await until(`!document.querySelector('.popup')`, 'closed');
  await shot('page');
  let at = await middle('#bar .row');
  await drag({ x: at.x + 60, y: at.y }, -130, 3, { hold: () => shot('pushing') });
  await until(`location.hash !== '#/w/${ids.cart}' && location.hash.startsWith('#/w/')`, 'pushed to the next page');
  await pages.rest();
  await shot('next-page');
  assert.notEqual(await js(`document.activeElement.tagName`), 'TEXTAREA', 'a push does not open the keyboard');
  at = await middle('#bar .row');
  await drag({ x: at.x - 60, y: at.y }, 130, 3);
  await until(`location.hash === '#/w/${ids.cart}'`, 'and back');
  await pages.rest();
  at = await middle('#bar .row');
  await drag({ x: at.x, y: at.y }, 3, -130, { hold: () => shot('pulling-up') });
  await until(`['', '#/'].includes(location.hash)`, 'pushed up to all pages');
  await pages.rest();
  step('the bar turns the pages and leads to all of them');

  // ---- words are kept while moving about; going on with work, with a file ----
  await pages.open(ids.cart);
  /** Where what is pressed in the box stands, from the lower edge of the screen: it has not moved when that is the same. */
  const ends = () => js(`['.pages', '.add', '.act'].map((n) => { const r = document.querySelector('#bar ' + n).getBoundingClientRect(); return [r.left, r.right, innerHeight - r.bottom].map(Math.round).join(); })`);
  /** How much of the width of the screen the box and its words have; and how high the box is. */
  const room = () => js(`(() => { const [f, t] = ['.field', 'textarea'].map((n) => document.querySelector('#bar ' + n)); const s = getComputedStyle(t); return { box: f.offsetWidth / innerWidth, words: (t.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)) / innerWidth, high: f.offsetHeight }; })()`);
  const formed_ = () => until(`!document.querySelector('#bar .field').getAnimations().length`, 'the box has its shape');
  await formed_();
  const [line, stood_] = [await room(), await ends()];
  assert.ok(line.box > 0.93 && line.high === 54, `nothing written: one line, as wide as the screen (${JSON.stringify(line)})`);
  await tap('#bar textarea');
  await formed_();
  const taken = await room();
  assert.ok(taken.words > 0.84 && taken.high > 80, `taken up, the words have the width of the screen (${JSON.stringify(taken)})`);
  assert.deepEqual(await ends(), stood_, 'and what is pressed stays where it was');
  await js(`document.activeElement.blur()`);
  await until(`document.querySelector('#bar .field').offsetHeight === 54`, 'nothing written, and put down: one line again');
  // Between its buttons the box is the box, too.
  await tap('#bar textarea');
  await formed_();
  const between = await js(`(() => { const [a, b] = ['.add', '.act'].map((n) => document.querySelector('#bar ' + n).getBoundingClientRect()); return { x: (a.right + b.left) / 2, y: a.top + a.height / 2 }; })()`);
  await press(between);
  assert.equal(await js('document.activeElement.tagName'), 'TEXTAREA', 'a press between the buttons leaves the keyboard up');
  await type('#bar textarea', '続きの下書き');
  await shot('writing');
  await js(`document.activeElement.blur()`);
  await sleep(400);
  assert.deepEqual([(await room()).high, await ends()], [taken.high, stood_], 'with words in it, it stays as it is');
  await press(between);
  await until(`document.activeElement.tagName === 'TEXTAREA'`, 'and there it can be taken up');
  await tap('#bar .pages');
  await until(`!deck.paged && !deck.moving`, 'all pages');
  assert.equal(await onTab(), 'done', 'the kind that was shown');
  await pages.open(ids.cart);
  await until(`document.querySelector('#bar textarea')?.value === '続きの下書き'`, 'the words are still there');
  step('words not sent are kept');
  const doc = join(dir, '見積もり.pdf');
  writeFileSync(doc, Buffer.alloc(900 * 1024, 7));
  const pic = join(dir, '写真.png');
  writeFileSync(pic, nativeImage.createFromBitmap(Buffer.alloc(200 * 120 * 4, 160), { width: 200, height: 120 }).toPNG());
  await attach(doc, pic);
  await until(`document.querySelectorAll('.tray .file').length === 2`, 'both files are shown at once');
  await until(`document.querySelectorAll('.tray .file.ready').length === 2`, 'both arrive');
  await shot('files');
  await fits('with files');
  await tap('#bar .act');
  await until(`document.querySelector('#bar textarea').value === '' && !document.querySelector('.tray .file')`, 'the box is empty at once');
  await until(`document.querySelector('#bar .act')?.getAttribute('aria-label') === '止める'`, 'it is going on again');
  await until(`[...document.querySelectorAll('${NOW}.sentfiles span')].some((e) => e.textContent.includes('見積もり.pdf'))`, 'the page shows what was sent');
  await until(`document.querySelector('${NOW}.md').compareDocumentPosition(document.querySelector('${NOW}.said')) & Node.DOCUMENT_POSITION_FOLLOWING`, 'the answer to the request before stands above the new one');
  // Every place was taken: it was waiting for its turn, and is shown all the same.
  w.app.setSettings({ maxConcurrent: 9 });
  for (let i = 0; i < 50 && !w.sent.length; i++) await sleep(60);
  assert.match(w.sent[0]?.text ?? '', /続きの下書き[\s\S]*見積もり\.pdf[\s\S]*写真\.png/, 'the agent gets the words and both files');
  await shot('sent');
  step('going on with work, with two files');

  // ---- sent before the file is there, and gone to another page: it goes all the same ----
  await attach(doc);
  await type('#bar textarea', '資料が届いたら');
  await js(`document.querySelector('#bar .act').click(); location.hash = '#/w/${ids.run}'`);
  for (let i = 0; i < 80 && !w.app.phone.work(ids.cart).held?.includes('資料が届いたら'); i++) await sleep(60);
  assert.match(w.app.phone.work(ids.cart).held ?? '', /資料が届いたら[\s\S]*見積もり/, 'the message went with its file');
  step('a message waiting for its file goes from any page');

  // ---- how it is going: said and done in turn, live, and folded away once there is a reply ----
  await until(`deck.front === '${ids.run}' && !deck.moving`, 'the work that goes on');
  await until(`document.querySelectorAll('${NOW}.tale > .md').length === 2`, 'what the agent said on the way');
  await until(`document.querySelector('${NOW}.now-doing')?.textContent.includes('npm run build')`, 'and what it does now');
  assert.deepEqual(await js(`[...document.querySelectorAll('${NOW}.did > summary')].map((e) => e.textContent)`), ['3', '2']);
  assert.ok(await js(`${LEFT} < 4`), 'opened where it is now');
  await fits('the story');
  assert.deepEqual(await js(`[...document.querySelectorAll('${NOW}.tale > .md')].map((e) => getComputedStyle(e, '::after').content !== 'none')`), [false, true], 'the time of the latest only');
  await shot('story');
  // Opened at the very end of the page, and then something happens: what is being read stays where it is.
  await scroll(1e6);
  await tap(`${NOW}.did > summary`);
  await until(`document.querySelectorAll('${NOW}.did .step').length === 6`, 'each thing it did');
  const stood = await scrolled();
  w.sink.transcript(ids.run, { role: 'tool', text: '✔ checked' });
  await sleep(400);
  assert.equal(await scrolled(), stood, 'opened by hand: the page does not run on to the end');
  await tap(`${NOW}.did .step summary`);
  await until(`document.querySelector('${NOW}.did .step pre').textContent.includes('file_path: src/pages/list.tsx')`, 'all of it');
  await fits('the story opened');
  await shot('story-opened');
  const told = (role, text) => w.sink.transcript(ids.run, { role, text });
  await scroll(1e6);
  await sleep(100);
  told('tool', '✔ built in 3.1s');
  told('assistant', Array.from({ length: 12 }, (_, i) => `ビルドが通りました（${i + 1}）。表示の速さを測り直しています。`).join('\n\n'));
  await until(`document.querySelectorAll('${NOW}.tale > .md').length === 3`, 'it comes by itself');
  await sleep(150);
  assert.ok(await js(`(() => { const t = document.querySelector('${NOW}.tale > .md:last-of-type').getBoundingClientRect().top; return t > -4 && t < innerHeight * .8; })()`), 'followed: what was just said is read from its beginning');
  assert.ok(await js(`document.querySelector('${NOW}.did').open && document.querySelector('${NOW}.did .step').open`), 'what was opened stays open');
  assert.equal(await js(`document.querySelector('${NOW}.now-doing').textContent`), '実行中', 'its own words are not repeated under them');
  await scroll(0);
  await sleep(100);
  told('tool', '▶ Bash {"command":"npm run bench"}');
  await until(`document.querySelector('.todown')?.offsetParent`, 'scrolled away: told that there is more');
  assert.equal(await scrolled(), 0, 'and not moved');
  await shot('story-more');
  await tap('.todown');
  await until(`${LEFT} < 4 && !document.querySelector('.todown').offsetParent`, 'one press, and there');
  const over = (id, text) => w.app.core.sessionUpdate(id, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed', lastText: text });
  told('assistant', '一覧の表示が2.1秒から0.3秒になりました。');
  over(ids.run, '一覧の表示が2.1秒から0.3秒になりました。');
  await until(`document.querySelector('${NOW}.now-doing').hidden && [...document.querySelectorAll('${NOW}.md')].filter((e) => e.offsetParent && e.textContent.includes('0.3秒')).length === 1`, 'the reply, once');
  assert.ok(await js(`document.querySelector('${NOW}.story').open`), 'not folded under the eyes of who reads it');
  await shot('story-done');
  const place = await scrolled();
  await go(ids.cart);
  await go(ids.run);
  assert.deepEqual([await scrolled(), await js(`document.querySelector('${NOW}.story').open`)], [place, true], 'come back to, it lies there as it was left');
  // Over while nobody was reading it: one line above the reply.
  const { core } = w.app;
  const add = (title, more, old = false) => {
    const s = core.createSession({ projectId: w.app.phone.home().projects.find((p) => p.name === '研究ノート').id, provider: 'claude', title, approvalMode: 'auto' });
    core.sessionUpdate(s.id, { lifecycle: 'running' });
    if (more) core.sessionUpdate(s.id, more);
    if (old) Object.assign(core.state.sessions.get(s.id), { unread: false, lifecycleSince: Date.now() - 3 * 86400_000 });
    return s.id;
  };
  const unseen = add('見ていない間に終わる作業');
  w.sink.transcript(unseen, { role: 'user', text: '調べてください' });
  for (const text of ['調べ始めます。', '▶ Grep {"pattern":"x"}', '✔ 1', '分かりました。\n\n次の3つです。']) w.sink.transcript(unseen, { role: /^[▶✔]/.test(text) ? 'tool' : 'assistant', text });
  await until(`deck.order.includes('${unseen}')`, 'it is there');
  await go(unseen);
  await until(`document.querySelectorAll('${NOW}.tale > .md').length === 2`, 'read while it goes on');
  await go(ids.cart);
  over(unseen, '分かりました。\n\n次の3つです。');
  await until(`ctx.rows.done.some((s) => s.id === '${unseen}')`, 'it has ended');
  await go(unseen);
  await until(`deck.sheet('${unseen}').work.state === 'done'`, 'and is looked at again');
  assert.equal(await js(`document.querySelector('${NOW}.story > summary').textContent`), '経過 1');
  assert.deepEqual([await js(`document.querySelector('${NOW}.story').open`), await scrolled()], [false, 0], 'finished: one line above the reply');
  await shot('story-folded');
  await tap(`${NOW}.story > summary`);
  await until(`document.querySelector('${NOW}.tale .md').getBoundingClientRect().height > 0`, 'and opened again');
  step('how the work is going is read on its page, live, and folded once there is a reply');

  // ---- the magnifier: it grows where it stands, the cards behind are blurred and cannot be pressed ----
  const BOX = '#bar textarea[placeholder="頼む・作業を探す"]';
  const wide = () => js(`document.querySelector('#bar .field').getBoundingClientRect().width`);
  const opened = () => js(`document.querySelector('#bar').classList.contains('open')`);
  /** Press the magnifier, once it stands where it stands. */
  const grow = async () => {
    await until(`document.querySelector('#bar .field').getBoundingClientRect().width < 60`, 'the box is a magnifier');
    await tap('#bar .lens');
    assert.equal(await opened(), true, 'one press, and it is open');
  };
  await tap('#bar .pages');
  await until(`document.querySelector('#bar .lens') && !deck.moving`, 'all pages, with the magnifier');
  assert.ok((await wide()) < 60, 'closed it is only a magnifier');
  await pick('done');
  await shot('lens');
  await tap('#bar .lens');
  assert.ok(await js(`document.activeElement === document.querySelector('${BOX}')`), 'one press, and it can be written');
  await sleep(350);
  assert.ok((await wide()) > 330, 'it has grown to the whole width');
  assert.equal(await js(`getComputedStyle(document.querySelector('#deck')).filter`), 'blur(7px)');
  assert.equal(await js(`document.querySelector('#deck').inert`), true);
  await until(`document.querySelector('.field .chip b').textContent === 'Opus 5.6'`, 'the newest model is shown');
  await shot('lens-open');
  await fits('the open box');
  // Looking for work.
  await page.insertText('カート');
  await until(`document.querySelectorAll('.found button').length === 1`, 'the work with that name');
  await shot('lens-found');
  await tap('.found button');
  await until(`location.hash === '#/w/${ids.cart}'`, 'found, and gone to');
  await pages.rest();
  assert.equal(await js(`document.querySelector('#deck').inert || document.documentElement.classList.contains('asking')`), false, 'nothing stays blurred');
  await tap('#bar .pages');
  await until(`document.querySelector('#bar .lens') && !deck.moving`, 'all pages again');
  assert.equal(await js(`document.querySelector('${BOX}').value`), '', 'a word that was looked for is not kept as a request');
  // Beside it: closed, the words kept and seen.
  await tap('#bar .lens');
  await page.insertText('あとで続きを書く');
  await sleep(300);
  await press({ x: 180, y: 150 });
  await sleep(350);
  assert.equal(await opened(), false, 'a press on the blurred cards closes it');
  assert.ok(['', '#/'].includes(await hash()), 'and presses nothing there');
  assert.equal(await js(`document.querySelector('.lens').dataset.mark`), 'pencil', 'and says that something is written');
  await shot('lens-draft');
  await tap('#bar .lens');
  assert.equal(await js(`document.querySelector('${BOX}').value`), 'あとで続きを書く');
  step('the magnifier grows into the box, finds work, and keeps what was written');

  // ---- a place its words name, with a model and an effort ----
  await js(`document.querySelector('${BOX}').select()`);
  await page.insertText('家計簿の集計を月ごとにして');
  await until(`document.querySelector('.tools .chip b').textContent === '家計簿'`, 'the workspace the words name is chosen');
  await tap('.field .chip');
  await until(`document.querySelectorAll('.choices .ag-cell').length > 10`, 'models down, efforts across');
  await shot('lens-ai');
  await fits('the choice of models');
  assert.deepEqual(await js(`[...document.querySelectorAll('.choices .ag-name')].map((b) => b.textContent)`), ['既定', 'Fable 5.2', 'Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'], 'only the newest of each family');
  const aiSays = (words) => `document.querySelector('.field .chip').getAttribute('aria-label') === '${words}'`;
  const point = (id, effort) => middle(`.ag-row[data-model=${id}] [data-effort=${effort}]`);
  assert.ok(await js(`document.activeElement === document.querySelector('${BOX}')`), 'the keyboard stays');
  // Drawn with the finger: seen on the way, chosen when it is let go, and not at all when it is drawn away.
  const from = await point('opus', 'medium');
  const past = await point('fable', 'high');
  await touch('touchStart', from.x, from.y);
  await touch('touchMove', past.x, past.y);
  await until(`document.querySelector('.ag [aria-checked=true]').getAttribute('aria-label') === 'Fable 5.2・思考量 高'`, 'the mark follows the finger');
  await shot('lens-ai-drawn');
  await touch('touchMove', 180, 60);
  await touch('touchEnd');
  await sleep(300);
  assert.ok(await js(aiSays('モデル：Opus 5.6、思考量：中')), 'drawn away: as it was');
  assert.equal(await opened(), true);
  await drag(from, past.x - from.x, past.y - from.y);
  await until(aiSays('モデル：Fable 5.2、思考量：高'), 'one drag chooses both');
  await until(`document.querySelector('.choices').hidden`, 'settled: the grid goes');
  assert.equal(await opened(), true, 'the box stays');
  await tap('.field .chip');
  await until(`!document.querySelector('.choices').hidden`, 'the grid again');
  await tap('.ag-row[data-model=sonnet] [data-effort=high]');
  await until(aiSays('モデル：Sonnet 5.6、思考量：高'), 'one press chooses both');
  await until(`document.querySelector('.choices').hidden`, 'settled again');
  await shot('new-work');
  let before = w.started.length;
  await tap('#bar .act');
  assert.equal(await opened(), false, 'sent: the box is a magnifier again at once');
  assert.equal(await onTab(), 'run', 'and what goes on is shown');
  assert.match(await js(`${pages.card('ID').replace("'ID'", 'deck.front')}.querySelector('.name').textContent`), /家計簿の集計を月ごとにして.*家計簿/, 'with the new work in front');
  for (let i = 0; i < 50 && w.started.length === before; i++) await sleep(60);
  assert.deepEqual([w.started.at(-1).model, w.started.at(-1).effort], ['sonnet', 'high'], 'the agent gets the model and the effort');
  await until(`deck.front === '${w.started.at(-1).sessionId}' && !deck.moving`, 'the same card is the work of the PC');
  await shot('new-work-sent');
  step('new work goes to the workspace its words name, with the chosen model and effort');

  // ---- no place named: it asks where, and starts with one tap ----
  const realFind = w.app.phone.findFolders.bind(w.app.phone);
  w.app.phone.findFolders = async () => ({ folders: [] });
  let think;
  w.app.routing.suggest = ({ shown }) => new Promise((ok) => (think = () => ok({ candidates: [...shown, w.app.phone.home().projects.find((p) => p.name === 'ブログ').id], said: '' })));
  await grow();
  await page.insertText('先週の結果を表にまとめて');
  await sleep(500);
  assert.equal(await js(`document.querySelector('.tools .chip b').textContent`), '自動');
  before = w.started.length;
  await tap('#bar .act');
  await until(`document.querySelector('.whither')?.offsetParent`, 'it asks where');
  for (let i = 0; i < 50 && !think; i++) await sleep(60);
  const formed = () => until(`!document.querySelector('.whither').getAnimations().length`, 'it has taken its shape');
  await formed();
  await shot('where-looking');
  const placesAt = () => js(`[...document.querySelectorAll('.answers button:not(.more)')].map((b) => b.textContent + Math.round(b.getBoundingClientRect().top))`);
  const early = await placesAt();
  think();
  await until(`!document.querySelector('.answers .wait')`, 'the opinion came');
  assert.deepEqual((await placesAt()).slice(0, early.length), early, 'what was offered has not moved');
  await until(`document.querySelector('.answers').textContent.includes('ブログ')`, 'the helper has its say');
  assert.equal(await js(`document.querySelectorAll('.answers button:not(.more)').length`), 3);
  await shot('where');
  await fits('the question');
  assert.equal(w.started.length, before, 'nothing starts by itself');
  await tap('.answers .more');
  await until(`document.querySelectorAll('.answers button').length === 7`, 'every workspace');
  await shot('where-all');
  await js(`[...document.querySelectorAll('.answers button')].find((b) => b.textContent === 'ブログ').dataset.t = 'blog'`);
  await tap('[data-t=blog]');
  assert.equal(await opened(), false, 'one tap, and it is on its way');
  for (let i = 0; i < 50 && w.started.length === before; i++) await sleep(60);
  assert.equal(w.started.length, before + 1);
  assert.match(w.started.at(-1).cwd, /ブログ/);
  assert.equal(w.started.at(-1).model, 'sonnet', 'the AI that was shown');
  step('without a named place it asks, and starts where it is told');

  // ---- it fits no workspace: a folder of the PC is offered above them, and becomes one with one tap ----
  let look;
  w.app.phone.findFolders = async () => { await new Promise((ok) => (look = ok)); return realFind('diaryboxで、直して'); };
  mkdirSync(join(w.home, 'disk', 'diarybox', '.git'), { recursive: true });
  w.app.routing.suggest = async ({ shown }) => ({ candidates: shown, said: '' });
  before = w.started.length;
  const had = core.state.projects.size;
  await grow();
  await page.insertText('制作日記のアプリの記録画面を直して');
  await sleep(500);
  await tap('#bar .act');
  await until(`document.querySelector('.whither')?.offsetParent && !document.querySelector('.answers .wait')`, 'it asks where');
  for (let i = 0; i < 50 && !look; i++) await sleep(60);
  await formed();
  const still = await placesAt();
  look();
  await until(`document.querySelector('.answers .found-folder')`, 'the folder that was found');
  assert.deepEqual((await placesAt()).slice(1), still, 'nothing moved under the thumb');
  await shot('where-folder');
  await fits('a found folder');
  assert.equal(core.state.projects.size, had, 'nothing is added before the tap');
  await tap('.answers .found-folder');
  for (let i = 0; i < 50 && w.started.length === before; i++) await sleep(60);
  assert.match(w.started.at(-1).cwd, /diarybox$/);
  assert.equal(core.state.projects.size, had + 1);
  w.app.phone.findFolders = async () => ({ folders: [] });
  step('what fits no workspace goes to a folder that was found, and that becomes one');

  // ---- the PC is sure of the folder: it is shown where it goes, and it goes by itself ----
  mkdirSync(join(w.home, 'disk', 'herbarium', '.git'), { recursive: true });
  w.app.phone.findFolders = () => realFind('herbariumで、直して');
  before = w.started.length;
  await grow();
  await page.insertText('押し花の図鑑の検索を直して');
  await sleep(500);
  await tap('#bar .act');
  await until(`/herbarium を追加して始めます/.test(document.querySelector('.whither .head')?.textContent)`, 'it says where it goes');
  await sleep(1500);
  await shot('where-going');
  await fits('about to go');
  assert.equal(w.started.length, before);
  await tap('.whither .head button'); // stopped: the words are there to be changed
  await sleep(10_500);
  assert.equal(w.started.length, before, 'stopped is stopped');
  await tap('#bar .act');
  await until(`/herbarium を追加して始めます/.test(document.querySelector('.whither .head')?.textContent)`, 'again');
  for (let i = 0; i < 230 && w.started.length === before; i++) await sleep(60);
  assert.match(w.started.at(-1).cwd, /herbarium$/);
  assert.equal(await opened(), false);
  w.app.phone.findFolders = async () => ({ folders: [] });
  // Done with: only so many run at a time.
  await w.app.interrupt(w.started.at(-1).sessionId);
  await w.app.setArchived(w.started.at(-1).sessionId, true);
  step('a folder the PC is sure of is gone to by itself, unless that is stopped');

  // ---- asked where, with a file still on its way, and gone to another page: it goes there with its file ----
  before = w.started.length;
  await grow();
  await attach(doc);
  await page.insertText('この資料を要約して');
  await js(`document.querySelector('#bar .act').click()`);
  await until(`document.querySelector('.answers button:not(.more)')`, 'it asks where');
  const to = await js(`(() => { const b = document.querySelector('.answers button:not(.more)'); const n = b.textContent; b.click(); location.hash = '#/w/${ids.run}'; return n; })()`);
  for (let i = 0; i < 80 && w.started.length === before; i++) await sleep(60);
  assert.equal(w.started.length, before + 1);
  assert.match(w.started.at(-1).prompt, /この資料を要約して[\s\S]*見積もり/);
  assert.equal(core.state.projects.get(core.state.sessions.get(w.started.at(-1).sessionId).projectId).name, to);
  step('a place is asked for before the files are waited for');

  // ---- many: the newest is in front, what has been read lies where it lay, and what is old is put away at once ----
  await go();
  for (let i = 1; i <= 5; i++) add(`先週の調べもの ${i}`, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed', lastText: '調べました。' }, true);
  for (let i = 1; i <= 7; i++) {
    add(`記事の下書き ${i}`, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed', lastText: '書きました。' });
    await sleep(5); // each at its own time
  }
  add('画像の変換', { lifecycle: 'error', error: '接続が切れました' });
  await until(`ctx.rows.done.some((s) => s.title === '記事の下書き 7')`, 'the new results');
  assert.equal(await front(), ids.run, 'what is looked at stays in front, whatever comes');
  await pick('run');
  await pick('done');
  assert.equal(await js(`ctx.rows.done.find((s) => s.id === deck.front).title`), '記事の下書き 7', 'laid anew: the newest');
  assert.equal(await js(`document.querySelector('.foot').hidden`), true, 'nothing more is said over new work');
  await shot('many');
  await pages.to(await pages.id('記事の下書き 5'));
  const row = await js('deck.order');
  await pages.open();
  await until(`ctx.rows.done.find((s) => s.id === deck.front).unread === false`, 'it has been read');
  await tap('#bar .pages');
  await until(`!deck.paged && !deck.moving`, 'back');
  assert.deepEqual([await js('deck.order'), await js(`ctx.rows.done.find((s) => s.id === deck.front).title`)], [row, '記事の下書き 5'], 'read, it goes back to where it was taken from');
  await pages.to(await pages.id('先週の調べもの 2'));
  await until(`document.querySelector('.foot button:not([hidden])')?.textContent === '以前の5件'`, 'what is old can be put away at once');
  await shot('many-old');
  await tap('.foot button:not([hidden])');
  await until(`document.querySelector('.popup p')?.textContent === '5件の作業'`, 'after a question');
  await yes();
  assert.equal((await pages.names('done')).filter((n) => /先週/.test(n)).length, 0);
  await tap('.foot button:not([hidden])');
  await until(`ctx.rows.done.filter((s) => /先週/.test(s.title)).length === 5 && !deck.moving`, 'and all of them come back');
  await pick('halt');
  assert.deepEqual(await pages.names('halt'), ['画像の変換'], 'only what stopped');
  await shot('stopped');
  step('many results: the newest is in front, the order stays while they are read, and old ones go together');

  // ---- writing, with the keyboard up: the box stands on it, and what is read behind does not move ----
  const KB = 336;
  const keyboard = async (...a) => { await js(`keyboard(${a.join()})`); await frames(6); };
  const now = () => js('look()');
  /** Letter by letter, as from a keyboard: each one makes the browser look for the cursor. */
  const letters = async (text, what) => {
    const from = await now();
    for (const c of text) {
      await cdp('Input.dispatchKeyEvent', { type: 'char', text: c });
      const at = await now();
      assert.deepEqual([at.hidden, at.y, at.read], [0, from.y, from.read], `${what}: at "${c}" the box is in sight and nothing behind it moved`);
    }
  };
  const live = add('長い調べもの');
  const adds = (text) => w.sink.transcript(live, { role: 'assistant', text });
  for (let i = 1; i <= 12; i++) adds(`${i}つ目の調べものの結果です。\n\n${'読みながら指示を書くための、少し長い段落です。'.repeat(4)}`);
  await until(`ctx.rows.run.some((s) => s.id === '${live}')`, 'it goes on');
  await go(live);
  await until(`document.querySelectorAll('${NOW}.tale > .md').length === 12`, 'a long story');
  await scroll(700);
  await sleep(100);
  const reading = await now();
  await tap('#bar textarea');
  assert.equal(await js(`document.activeElement.tagName`), 'TEXTAREA', 'one tap takes up the box');
  await keyboard(KB);
  assert.deepEqual([(await now()).hidden, (await now()).read], [0, reading.read], 'the keyboard comes: the box is on it, the page stays');
  await letters('kono mama tsuzukete, saigo ni matomete kudasai. ', 'work');
  await shot('keyboard');
  const box = (await now()).bar;
  await drag({ x: 180, y: 260 }, 0, -120);
  await sleep(300);
  assert.ok((await scrolled()) > reading.y + 60, 'read on while writing');
  assert.equal((await now()).bar, box, 'and the box stays');
  const here = await now();
  adds('書いている間に届いた、新しい返答です。\n\n'.repeat(6));
  await until(`document.querySelector('.todown')?.offsetParent`, 'told that there is more');
  assert.equal((await now()).read, here.read, 'what comes meanwhile does not take the page away');
  await keyboard(KB + 45, 0, false);
  await sleep(300);
  assert.equal((await now()).hidden, 0, 'a higher keyboard, and iOS says nothing: the box is in sight all the same');
  await keyboard(KB, 60);
  await keyboard(KB, KB);
  assert.deepEqual([(await now()).hidden, (await now()).read], [0, here.read], 'iOS pushes the screen up: made up for, without a jump');
  await js(`document.activeElement.blur()`);
  assert.equal(await js(`document.querySelector('#bar').getBoundingClientRect().bottom`), 740, 'put down: the bar is at the bottom at once, whatever iOS still says');
  assert.equal((await now()).y, here.y);
  await keyboard(0);
  // At the very end: that is what stays in sight.
  await scroll(1e6);
  await tap('#bar textarea');
  await keyboard(KB);
  assert.ok(await js(`${LEFT} < 2`), 'read at its end: the end is over the keyboard');
  const last = await now();
  adds('もう一つ届きました。\n\n'.repeat(8));
  await until(`document.querySelector('.todown')?.offsetParent`, 'there is more');
  assert.equal((await now()).y, last.y, 'not even from the end while something is written');
  await letters('a', 'after more has come');
  // What is pressed while the keyboard is up does its work: the page does not slip away from under the finger as it goes.
  await tap('.todown');
  assert.ok(await js(`${LEFT} < 2 && document.activeElement.tagName === 'TEXTAREA'`), 'to the new things, and still writing');
  w.sink.transcript(live, { role: 'tool', text: '▶ Bash {"command":"npm test"}' });
  await until(`document.querySelector('${NOW}.did')`, 'something it did');
  await scroll(1e6);
  await tap(`${NOW}.did > summary`);
  await until(`document.querySelector('${NOW}.did').open && !document.documentElement.classList.contains('typing')`, 'a fold at the end of the page opens, and the keyboard goes');
  // A long draft is taken up where it is pressed, and what is too much for the box can be read with a finger.
  await js(`document.querySelector('#bar textarea').select()`);
  await page.insertText(Array.from({ length: 9 }, (_, i) => `下書きの${i + 1}行目`).join('\n'));
  await js(`document.activeElement.blur()`);
  await keyboard(0);
  const draft = await js(`(({ left, top }) => ({ left, top }))(document.querySelector('#bar textarea').getBoundingClientRect())`);
  await press({ x: draft.left + 40, y: draft.top + 15 + 24 * 7 + 12 });
  await keyboard(KB);
  assert.deepEqual(await js(`(() => { const t = document.activeElement; const y = 15 + 24 * 7; return [t.value.slice(0, t.selectionEnd).split('\\n').length, t.scrollTop <= y && y + 24 <= t.scrollTop + t.clientHeight, getComputedStyle(t).touchAction]; })()`), [8, true, 'pan-y']);
  // Gone from the page in the middle of a word: the field is not there any more, and says nothing.
  await js(`location.hash = '#/w/${ids.ask2}'`);
  await until(`document.querySelector('${NOW}.ask .pick') && !document.documentElement.classList.contains('typing') && !deck.moving`, 'another page, with the whole screen');
  await keyboard(0);
  await tap(`${NOW}.ask input[type=text]`);
  await keyboard(KB);
  assert.ok(await js(`(() => { const r = document.activeElement.getBoundingClientRect(); return document.activeElement.matches('.ask input') && r.top > 0 && r.bottom < document.querySelector('#bar').getBoundingClientRect().top; })()`), 'an answer is written in sight, too');
  await shot('keyboard-answer');
  await js(`document.querySelector('${NOW}.ask .two .go').addEventListener('click', (e) => { window.answered = true; e.stopImmediatePropagation(); }, true)`);
  await tap(`${NOW}.ask .two .go`);
  assert.equal(await js('window.answered'), true, 'and sent with one press');
  await keyboard(0);
  await go();
  // The same answer, written over the cards.
  await until(`document.querySelector('.panel input[type=text]')`, 'its question stands over the cards');
  await tap('.panel input[type=text]');
  await keyboard(KB);
  assert.ok(await js(`(() => { const r = document.activeElement.getBoundingClientRect(); return document.activeElement.matches('.panel input') && r.top > 0 && r.bottom < 740 - ${KB}; })()`), 'and there it is in sight, too');
  await shot('keyboard-panel');
  await js(`document.activeElement.blur()`);
  await keyboard(0);
  await pick('done');
  const shelf = await now();
  await grow();
  await keyboard(KB);
  await letters('kono list no hyouji wo hayaku shite. ', 'magnifier');
  await page.insertText('\nカート'.repeat(9));
  await sleep(200);
  assert.deepEqual([(await now()).hidden, (await now()).read], [0, shelf.read], 'many lines: all of it in sight, and the cards behind have not moved');
  await shot('keyboard-lens');
  await tap('.tools .close');
  await keyboard(0);
  assert.equal((await now()).read, shelf.read, 'closed: as it was');
  // On its side there is hardly any room: what lies above the box goes first.
  await t.size(568, 320);
  await sleep(200);
  await grow();
  await keyboard(200);
  const whole = await js(`(({ top, bottom }) => [top >= 0, bottom <= 120])(document.querySelector('#bar .field').getBoundingClientRect())`);
  assert.deepEqual(whole, [true, true], 'on its side: all of the box is in sight');
  await js(`document.querySelector('.tools .close').click()`);
  await keyboard(0);
  step('writing with the keyboard up: the box is always in sight, and what is behind it stays');

  // ---- the smallest phone, and light ----
  await t.size(320, 568);
  nativeTheme.themeSource = 'light';
  await sleep(300);
  await fits('320px overview');
  await pick('run');
  await fits('320px overview');
  await shot('small-light');
  await go(ids.cart);
  await until(`document.querySelector('${NOW}h1')?.textContent.includes('カート')`, 'the page');
  await fits('320px page');
  await shot('small-light-page');
  await go(ids.ask2);
  await until(`document.querySelector('${NOW}.ask .pick')`, 'a question on its page');
  await fits('320px question');
  await shot('small-light-question');
  /** What has no ground of its own shows none when it is pressed, either: the round shape of a button would appear where nobody sees one. */
  const bare = async (where) => {
    const all = `[...document.querySelectorAll('button')]`;
    const grounds = () => js(`${all}.map((e) => getComputedStyle(e).backgroundColor)`);
    const before = await grounds();
    const gone = await pressed(all);
    const during = await grounds();
    await gone();
    const names = await js(`${all}.map((e) => e.className + ' ' + (e.textContent || e.ariaLabel))`);
    assert.deepEqual(names.filter((_, i) => before[i] === 'rgba(0, 0, 0, 0)' && during[i] !== before[i]), [], `${where}: nothing appears round what is pressed`);
    return during.filter((c, i) => c !== before[i]).length;
  };
  /** All that can be pressed where it stands now is large enough for a thumb. */
  const large = async (where) => {
    const small = await js(`[...document.querySelectorAll('button, summary')].filter((e) => e.offsetParent && getComputedStyle(e).visibility !== 'hidden' && !e.closest('.md, [inert]')).map((e) => [e.textContent || e.ariaLabel, e.getBoundingClientRect()]).filter(([, r]) => r.height < 36 || r.width < 36).map(([t, r]) => t + ' ' + Math.round(r.width) + 'x' + Math.round(r.height))`);
    assert.deepEqual(small, [], `${where}: everything to press is large enough`);
  };
  await large('a page');
  assert.ok((await bare('a page')) > 0, 'while what looks like a button gets lighter');
  await go();
  await large('the overview');
  await bare('the overview');
  await grow();
  await js(`document.activeElement.select()`);
  await page.insertText('ゲームの音量を直して');
  await sleep(700);
  await tap('.field .chip');
  await sleep(300);
  await fits('320px new work');
  await shot('small-light-new-work');
  await large('the open box');
  await bare('the open box');
  step('fits a 320px phone, everything to press is large enough, and nothing appears round what is pressed');
});
