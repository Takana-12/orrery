// What the phone does while the PC has not answered yet, says no, or is not heard at all: nothing that was written is lost,
// nothing is asked without pause, and no press lands on what only just came to that place. With real touches (phone-screen.mjs).
// Run: npm run test:phone-ui
import assert from 'node:assert/strict';
import { phoneScreen, run, sleep } from './phone-screen.mjs';

const NOW = '.card.now ';

run(async (ready) => {
  const t = await phoneScreen();
  ready(t);
  const { w, ids, page, js, until, shot, middle, press, drag, tap, type, fits, pages, step, serve } = t;
  const { core } = w.app;
  const { rest } = pages;
  w.app.setSettings({ maxConcurrent: 20 }); // nothing waits for its turn here
  /** From now on this is what comes of requests to paths like that: 'hold' (until it is let go), 'lost', or what the PC says. */
  const rule = (like, what) => js(`rules.set(${JSON.stringify(like)}, ${JSON.stringify(what)}); true`);
  const free = (like) => js(`rules.delete(${JSON.stringify(like)}); letGo(); true`);
  await js(`(() => {
    const real = window.fetch;
    window.rules = new Map();
    window.asked = [];
    let held = [];
    window.letGo = () => { for (const go of held.splice(0)) go(); };
    window.fetch = async (path, how) => {
      asked.push(path);
      const is = () => [...rules].find(([like]) => path.includes(like))?.[1];
      while (is() === 'hold') await new Promise((ok) => held.push(ok));
      const what = is();
      if (what === 'lost') throw new TypeError('no answer');
      return what ? Response.json({ error: what }, { status: 409 }) : real(path, how);
    };
    return true;
  })()`);
  const says = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
  const pick = async (id) => {
    await tap(`.tabs [data-tab=${id}]`);
    await rest();
  };
  const all = async () => {
    await js(`location.hash = '#/'`);
    await until(`!deck.paged && document.querySelector('#bar .lens')`, 'all pages');
    await rest();
  };
  const ask = async (words) => {
    await until(`document.querySelector('#bar .field').offsetWidth < 60`, 'the magnifier');
    await tap('#bar .lens');
    await js(`document.querySelector('#bar textarea').select()`);
    await page.insertText(words);
    await until(`document.querySelector('.tools .chip b').textContent === 'ブログ'`, 'the place its words name');
    await sleep(550); // what comes to the place of the magnifier is not pressed with it
    await tap('#bar .act');
    await until(`/^new-/.test(deck.front) && !deck.moving`, 'its card is there at once');
  };
  /** Press what says this, in the box of what has not reached the PC. */
  const choose = async (where, words) => {
    await sleep(500); // what has only just come there is not pressed
    await js(`document.querySelectorAll('[data-t]').forEach((e) => e.removeAttribute('data-t')); [...document.querySelectorAll('${where} button')].find((b) => b.textContent === '${words}').dataset.t = '1'`);
    await tap('[data-t]');
  };
  const answer = async (yes) => {
    await until(`document.querySelector('.popup .pair button:last-child')?.disabled === false`, 'it asks first');
    await tap(`.popup .pair button:${yes ? 'last' : 'first'}-child`);
    await until(`!document.querySelector('.popup')`, 'answered');
    await rest();
  };
  await until(`document.querySelector('.panel .ask') && !deck.moving`, 'the overview is drawn');

  // ---- opened before the PC has taken it ----
  await rule('/p/start', 'hold');
  await ask('ブログの見出しを直して');
  await pages.open();
  assert.match(await js('location.hash'), /^#\/w\/new-/);
  assert.match(await says(`${NOW}.sheet`), /ブログの見出しを直して[\s\S]*送っています/, 'its page says that it is on its way');
  const bar = () => js(`[...document.querySelectorAll('#bar .row > :not(.field), #bar .field > *')].filter((n) => n.offsetWidth).map((n) => n.getAttribute('aria-label')?.replace(/（.*/, '') ?? n.className.split(' ')[0])`);
  assert.deepEqual(await bar(), ['一覧'], 'there is nothing to say to it yet, and nothing to stop');
  await shot('on-its-way');
  await free('/p/start');
  await until(`!/new-/.test(location.hash) && deck.paged`, 'the PC has it: the page is that of the work');
  const made = (await js('location.hash')).slice('#/w/'.length);
  assert.equal(await js('deck.front'), made);
  await until(`document.querySelector('#bar .act')?.getAttribute('aria-label') === '止める' && document.querySelector('#bar textarea').offsetWidth > 100`, 'it can be stopped, and be told more');
  await until(`document.querySelector('${NOW}.said')?.textContent === 'ブログの見出しを直して'`, 'and says what was asked');
  await type('#bar textarea', '小見出しも');
  await tap('#bar .act');
  for (let i = 0; i < 60 && !w.app.phone.work(made).held; i++) await sleep(50);
  assert.equal(w.app.phone.work(made).held, '小見出しも', 'more is said to the work itself');
  await until(`deck.order.filter((id) => /^new-/.test(id)).length === 0 && ctx.order.includes('${made}')`, 'one page, not two');
  await all();
  step('work that was only just sent: its page becomes the page of the work');

  // ---- the PC says no ----
  await rule('/p/start', '空きメモリが足りません');
  await ask('ブログの目次を作って');
  await until(`document.querySelector('.panel .lost')`, 'it says so over the card');
  assert.match(await says('.panel .lost'), /送れませんでした：空きメモリが足りません.*ブログの目次を作って/);
  assert.equal(await js(`document.querySelector('.away').checkVisibility({ visibilityProperty: true })`), false, 'there is nothing to put away');
  await shot('refused');
  await pages.open();
  const first = await js('location.hash');
  await choose(`${NOW}`, 'もう一度送る');
  await until(`/new-/.test(location.hash) && location.hash !== '${first}' && document.querySelector('${NOW}.lost')`, 'sent anew: the page goes along with it');
  await choose(`${NOW}`, '書き直す');
  await until(`!deck.paged && document.querySelector('.home.open')`, 'to be written anew: the box is open again');
  assert.deepEqual(await js(`[document.querySelector('#bar textarea').value, document.querySelector('.tools .chip b').textContent]`), ['ブログの目次を作って', 'ブログ'], 'with its words and its place');
  await rest();
  await sleep(550);
  await tap('#bar .act');
  await until(`document.querySelector('.panel .lost') && !deck.moving`, 'refused once more');
  await choose('.panel', 'やめる');
  await answer(false);
  assert.ok(await js(`!!document.querySelector('.panel .lost')`), 'no: it is kept');
  // Thrown up like any other card: it is asked, too, and then it is gone.
  const card = await middle('.card:not(.far) .press');
  const top = () => js(`${pages.card('ID').replace("'ID'", 'deck.front')}.querySelector('.face').getBoundingClientRect().top`);
  const lies = await top();
  await drag({ x: 187, y: 250 }, 2, -240, { steps: 5, ms: 8 });
  await until(`document.querySelector('.popup')`, 'it asks');
  assert.match(await says('.popup'), /この指示を捨てますか？ブログの目次を作って/);
  await fits('the question');
  await answer(false);
  assert.ok(card && Math.abs((await top()) - lies) < 0.6, 'no: it comes down');
  await drag({ x: 187, y: 250 }, 2, -240, { steps: 5, ms: 8 });
  await until(`document.querySelector('.popup')`, 'asked again');
  await answer(true);
  assert.deepEqual(await js(`[deck.order.some((id) => /^new-/.test(id)), ctx.outbox.entries.length]`), [false, 0], 'yes: nothing is left of it');
  await free('/p/start');
  step('new work the PC refuses is sent anew, written anew, or thrown away after a question');

  // ---- a message the PC refuses ----
  await pick('done');
  await rule('/send', 'この作業は閉じられています');
  await pages.open(ids.cart);
  await type('#bar textarea', '端数は切り捨てで');
  await tap('#bar .act');
  await until(`document.querySelector('${NOW}.lost')`, 'refused');
  await all();
  assert.equal(await js(`document.querySelector('.tabs [aria-selected=true]').dataset.tab`), 'run', 'it lies with what waits for the human');
  await until(`document.querySelector('.panel .lost')`, 'and says why');
  // Put away: the PC does it, but the words that did not arrive are still here. It does not hang in the air.
  await drag({ x: 187, y: 250 }, 2, -240, { steps: 5, ms: 8 });
  await answer(true);
  await sleep(600);
  await rest();
  assert.equal(await js('deck.front'), ids.cart, 'kept for what it still has to say');
  assert.ok(Math.abs((await top()) - lies) < 0.6, 'and it has come down again');
  await choose('.panel', '書き直す');
  await until(`location.hash === '#/w/${ids.cart}' && document.querySelector('#bar textarea').value === '端数は切り捨てで'`, 'written anew where it was written');
  await free('/send');
  await w.app.setArchived(ids.cart, false);
  await js(`document.querySelector('#bar textarea').value = ''; document.querySelector('#bar textarea').dispatchEvent(new Event('input', { bubbles: true }))`);
  await all();
  step('a message that is refused goes back into its box, wherever that is');

  // ---- the same on a page that is longer than the screen: it stands at the end ----
  const long = core.createSession({ projectId: w.app.phone.home().projects[0].id, provider: 'claude', title: '長い報告', approvalMode: 'auto' });
  w.sink.transcript(long.id, { role: 'user', text: '長い報告' });
  core.sessionUpdate(long.id, { lifecycle: 'running' });
  core.sessionUpdate(long.id, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed', lastText: '確かめた結果です。\n\n'.repeat(50) });
  await until(`ctx.rows.done.some((s) => s.id === '${long.id}')`, 'a long page');
  await rule('/send', 'この作業は閉じられています');
  await js(`location.hash = '#/w/${long.id}'`);
  await until(`deck.front === '${long.id}' && !deck.moving && document.querySelector('${NOW}.pane').scrollHeight > 1500`, 'it is read');
  const down = () => js(`(() => { const b = document.querySelector('.todown'); return b.checkVisibility() && [b.getAttribute('aria-label'), b.querySelector('.dot').checkVisibility()]; })()`);
  const whole = `((r, bar) => r.height > 80 && r.top > 0 && r.bottom < bar.top)(document.querySelector('${NOW}.lost').getBoundingClientRect(), document.querySelector('#bar .row').getBoundingClientRect())`;
  assert.equal(await down(), false, 'read from its beginning: nothing waits below');
  await type('#bar textarea', '短くまとめて');
  await tap('#bar .act');
  await until(`document.querySelector('${NOW}.lost')`, 'refused');
  await until(whole, 'and all of it is seen, with what can be done');
  await all();
  // Opened at its beginning, as any page that is done: what waits at its end is told.
  await js(`location.hash = '#/w/${long.id}'`);
  await until(`deck.front === '${long.id}' && !deck.moving`, 'read again');
  await js(`document.querySelector('${NOW}.pane').scrollTop = 0; true`);
  await sleep(100);
  await all();
  await js(`location.hash = '#/w/${long.id}'`);
  await until(`deck.front === '${long.id}' && !deck.moving`, 'and once more, where it was left');
  assert.deepEqual(await down(), ['届いていない指示へ', true], 'the way to it is shown, with the mark of what waits for the human');
  await shot('waits-below');
  await tap('.todown');
  await until(whole, 'there it is');
  assert.equal(await down(), false);
  await free('/send');
  await choose(NOW, 'やめる');
  await answer(true);
  assert.deepEqual([await js(`!!document.querySelector('${NOW}.lost')`), await down()], [false, false], 'thrown away: nothing waits there any more');
  await all();
  step('at the end of a long page it is seen at once, and found again');

  // ---- a file that cannot go, and nobody at its box ----
  await pick('run');
  await rule('/p/attachments', 'hold');
  await pages.open(ids.run);
  await js(`(() => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(2000)], '見積もり.pdf', { type: 'application/pdf' })); const i = document.querySelector('#bar input[type=file]'); i.files = d.files; i.dispatchEvent(new Event('change')); })()`);
  await type('#bar textarea', 'この資料に合わせて');
  await sleep(100);
  await tap('#bar .act');
  await until(`document.querySelector('#bar .note[role=status]:not([hidden])')?.textContent === '添付が届いたら送ります'`, 'it waits for its file');
  await all();
  await rule('/p/attachments', '受け取れない形式です');
  await js('letGo()');
  await until(`document.querySelector('.panel .lost')`, 'the file cannot go: that is told');
  assert.match(await says('.panel .lost'), /見積もり\.pdf：受け取れない形式です.*この資料に合わせて/);
  assert.deepEqual(await js(`[...document.querySelectorAll('.panel .lost button')].map((b) => b.textContent)`), ['やめる', '書き直す'], 'it is not sent without its file by mistake');
  await free('/p/attachments');
  await choose('.panel', 'やめる');
  await answer(true);
  await until(`document.querySelector('.panel').hidden || !document.querySelector('.panel .lost')`, 'thrown away');
  step('a message whose file cannot go is not given up silently');

  // ---- requests: pressed twice, and what was begun as an answer ----
  const opened = (id, subject) => w.sink.attentionOpen({ sessionId: id, requestId: crypto.randomUUID(), type: 'permission_approval', summary: '承認', approval: { tool: 'Bash', subject, cwd: w.home, reason: null, decisions: ['accept', 'decline'] }, reply: () => core.sessionUpdate(id, { lifecycle: 'running' }) });
  opened(ids.ask3, 'npm run lint');
  await pages.to(ids.ask3);
  await until(`document.querySelectorAll('.panel .ask').length === 2`, 'two requests of one work');
  await sleep(500);
  const low = await middle('.panel .ask:last-child .go');
  // A second press, in the moment in which the other one comes to the place of the first.
  await js(`new MutationObserver((_all, it) => {
    if (document.querySelectorAll('.panel .ask').length > 1) return;
    it.disconnect();
    const there = document.elementFromPoint(${low.x}, ${low.y}).closest('button');
    window.hit = there.textContent;
    there.click();
  }).observe(document.querySelector('.panel .roll'), { childList: true }); true`);
  const waits = () => js(`ctx.home.items.filter((i) => i.sessionId === '${ids.ask3}').map((i) => i.id)`);
  const two = await waits();
  await press(low);
  await until('window.hit', 'one is answered');
  assert.equal(await js('hit'), '許可', 'the other one stands where that was');
  await sleep(700);
  assert.deepEqual([(await waits()).length, two.length], [1, 2], 'and was not answered with it');
  await tap('.panel .no');
  await type('.panel .ask input', 'まだ直しています');
  await js(`document.activeElement.blur()`);
  const why = `document.querySelector('.panel .ask input')`;
  await pages.to(ids.run);
  await pages.to(ids.ask3);
  await until(`${why}?.checkVisibility() && ${why}.value === 'まだ直しています'`, 'what was written stays, also when one has looked elsewhere');
  await sleep(500);
  await pages.open(ids.ask3);
  assert.equal(await js(`document.querySelector('${NOW}.ask input').value`), 'まだ直しています', 'and stands on its page');
  assert.equal(await says(`${NOW}.ask .no`), '却下する');
  await all();
  step('of two requests a quick second press answers only one, and a reason that was begun is kept');

  // ---- put away and taken back, while another kind is shown ----
  await pick('done');
  const readme = await pages.id('READMEの英訳');
  await pages.to(readme);
  await js(`document.querySelector('.away').focus()`);
  await tap('.away');
  await answer(false);
  assert.ok(await js(`document.activeElement === document.querySelector('.away')`), 'no: one is where one was');
  await tap('.away');
  await answer(true);
  await pick('halt');
  await tap('.foot button:not([hidden])');
  await until(`deck.front === '${readme}' && !deck.moving && document.querySelector('.tabs [aria-selected=true]').dataset.tab === 'done'`, 'taken back: it is shown, wherever one was');

  // ---- what comes and goes by itself moves nothing away from under a finger ----
  await tap('.away');
  await answer(true);
  await pick('run');
  await pages.to(ids.ask1);
  await until(`document.querySelector('.panel .go')?.checkVisibility() && document.querySelector('.foot button:not([hidden])')`, 'a request, and still the way back');
  await rest();
  const place = () => js(`((r) => [r.left, r.top])(document.querySelector('.panel .go').getBoundingClientRect())`);
  await sleep(400);
  const stands = await place();
  await shot('request-and-undo');
  await js(`ctx.finished.notice = null; ctx.draw(); true`);
  await until(`document.querySelector('.foot').hidden`, 'its time is over');
  await sleep(400);
  assert.deepEqual(await place(), stands, 'what is to be pressed has not moved');

  // ---- nothing moves behind what is written ----
  await pick('done');
  await tap('#bar .lens');
  await sleep(400);
  const behind = () => js(`JSON.stringify([deck.order, look().read])`);
  const stood = await behind();
  const other = core.createSession({ projectId: w.app.phone.home().projects[0].id, provider: 'claude', title: '別の作業', approvalMode: 'auto' });
  w.sink.transcript(other.id, { role: 'user', text: '別の作業' });
  core.sessionUpdate(other.id, { lifecycle: 'running' });
  core.sessionUpdate(other.id, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed', lastText: '終わりました。' });
  await until(`ctx.rows.done.some((s) => s.id === '${other.id}')`, 'other work is done meanwhile');
  await sleep(300);
  assert.equal(await behind(), stood, 'nothing has moved');
  await press({ x: 180, y: 150 });
  await until(`deck.order.includes('${other.id}') && !deck.moving`, 'closed: now it is there');
  step('taken back it is shown, and nothing moves behind what is written');

  // ---- the PC is not heard ----
  // On the list, but nobody has looked at it yet: its page has to be asked for.
  const unseen = core.createSession({ projectId: w.app.phone.home().projects[0].id, provider: 'claude', title: 'まだ見ていない作業', approvalMode: 'auto' });
  w.sink.transcript(unseen.id, { role: 'user', text: 'まだ見ていない作業' });
  core.sessionUpdate(unseen.id, { lifecycle: 'running' });
  await until(`ctx.rows.run.some((s) => s.id === '${unseen.id}') && !ctx.works.has('${unseen.id}')`, 'known by name only');
  await rule('/p/', 'lost');
  serve.closeAllConnections();
  await until(`ctx.line === 'off'`, 'the line is down');
  await js(`location.hash = '#/w/${unseen.id}'`);
  await rest();
  await js('asked.length = 0; true');
  await sleep(1500);
  const asks = await js(`asked.filter((p) => p.startsWith('/p/work/')).length`);
  assert.ok(asks < 12, `it is not asked for without pause (${asks} times in 1.5s)`);
  const codex = await pages.id('在庫の集計');
  await js(`location.hash = '#/w/${codex}'`);
  await rest();
  assert.equal(await js(`document.querySelector('.cannot').checkVisibility() && document.querySelector('#bar textarea').hidden && !document.querySelector('#bar .add').checkVisibility()`), true, 'known without its page: Codex is told at the PC');
  await all();
  // Nobody can say where it belongs: that is asked, and what is sent waits here.
  await tap('#bar .lens');
  await page.insertText('ブログの写真を並べ替えて');
  await sleep(550);
  await tap('#bar .act');
  await until(`document.querySelector('.answers button')`, 'it asks where');
  await sleep(300);
  await tap('.answers button');
  await until(`/^new-/.test(deck.front) && !deck.moving`, 'its card is there at once, also now');
  await until(`document.querySelector('.panel .box')`, 'what waits for the line says so');
  assert.match(await says('.panel .box'), /電波が戻ったら送ります.*ブログの写真を並べ替えて/);
  assert.deepEqual(await js(`[...document.querySelectorAll('.panel .box button')].map((b) => b.textContent)`), ['やめる'], 'and can be called off');
  await shot('waits-for-the-line');
  const before = w.started.length;
  await js(`rules.clear(); dispatchEvent(new Event('online')); true`);
  await until(`ctx.line === 'on' && !ctx.outbox.entries.length && !deck.moving`, 'heard again: it goes by itself');
  for (let i = 0; i < 60 && w.started.length === before; i++) await sleep(50);
  assert.equal(w.started.length, before + 1, 'once');
  step('without the PC nothing is asked without pause, and what was sent waits and can be called off');
});
