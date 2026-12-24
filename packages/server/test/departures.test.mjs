// New work without a chosen workspace, in the page's logic layer (public/js/logic/departures.js): what its words name
// starts after a moment, anything less sure is a question, and nothing written is ever lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveWork } from '../public/js/logic/actions.js';
import { cancelDeparture, depart, departWait, dropPart, goDeparture, goParts, holdDeparture, keepWhole, namedIn, place, restoreDepartures, setPart } from '../public/js/logic/departures.js';
import { store } from '../public/js/logic/store.js';
import { choiceFor, keepWorkspaceChoice } from '../public/js/logic/usual.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await sleep(5); assert.ok(check(), 'timed out'); };
const kept = new Map();
globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)) };

function server(answers = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ path, body });
    await sleep(5);
    const a = answers[path];
    const [status, answer] = (typeof a === 'function' ? a(body) : a) ?? [200, path === '/api/sessions' ? { sessionId: `s${calls.length}` } : path === '/api/route/suggest' ? { candidates: [...body.shown, 'p3'], said: '' } : path.startsWith('/api/models/') ? { models: [{ id: 'opus', label: 'Opus', efforts: ['low', 'medium'], isDefault: true }] } : path === '/api/route/learn' ? { alias: null } : { ok: true }];
    return new Response(JSON.stringify(answer), { status });
  };
  calls.started = () => calls.filter((c) => c.path === '/api/sessions').map((c) => c.body);
  calls.learnt = () => calls.filter((c) => c.path === '/api/route/learn').map((c) => c.body);
  return calls;
}
const NAMED = { kind: 'named', projectId: 'p1', heard: 'orrery', alias: false, candidates: [] };
const UNKNOWN = { kind: 'unknown', heard: '', near: [], candidates: ['p2', 'p1'] };

function reset() {
  kept.clear();
  departWait.ms = 60;
  store.effects = [];
  store.departures = [];
  store.notices.length = 0;
  store.sending.length = 0;
  store.moving.clear();
  store.newDraft = { prompt: '', error: '', sent: null, fill: null, back: null, workspaces: null };
  store.receive({ sessions: [{ id: 's1', projectId: 'p1', projectName: 'orrery', taskTitle: '見出し', updatedAt: 1 }], items: [], counts: {}, settings: { voice: {} }, auth: { claude: {}, codex: {} },
    projects: [{ id: 'p1', name: 'orrery', rootPath: 'C:\\o' }, { id: 'p2', name: 'ledger', rootPath: 'C:\\l', approvalMode: 'edits' }, { id: 'p3', name: 'tsuzuri', rootPath: 'C:\\r' }] });
}

test('a named request shows where it goes, starts there after a moment, with that workspace\'s own AI and settings', async () => {
  reset();
  const calls = server({ '/api/route': [200, NAMED] });
  keepWorkspaceChoice('p1', { provider: 'claude', model: 'opus', effort: 'low' });
  store.newDraft.prompt = 'orreryで直して';
  void depart({ text: 'orreryで直して' });
  assert.equal(store.departures[0].state, 'reading', 'it shows at once');
  assert.equal(store.newDraft.prompt, '', 'and the box is free');
  await until(() => store.departures[0]?.state === 'leaving');
  assert.equal(calls.started().length, 0);
  assert.equal(JSON.parse(kept.get('crDepartures')).length, 1, 'kept until it starts');
  await until(() => calls.started().length === 1);
  const b = calls.started()[0];
  assert.deepEqual([b.projectId, b.provider, b.model, b.effort, b.approvalMode, b.placed], ['p1', 'claude', 'opus', 'low', 'auto', { by: 'named', named: 'p1', offered: [], heard: '' }]);
  assert.ok(!('worktree' in b), 'the workspace decides');
  await until(() => store.newDraft.sent);
  assert.equal(store.newDraft.sent.where, 'orrery');
  assert.equal(kept.get('crDepartures'), '[]');
  assert.equal(calls.learnt().length, 0);
});

test('in that moment it can be stopped, taken back, or sent elsewhere; what was set by hand stays', async () => {
  reset();
  let calls = server({ '/api/route': [200, { ...NAMED, alias: true, heard: 'orally' }] });
  await depart({ text: 'orallyで直して', suffix: '\n\n添付A', ai: { provider: 'codex', model: 'gpt', effort: 'high' }, approvalMode: 'ask', worktree: true });
  const [d] = store.departures;
  holdDeparture(d.id);
  await sleep(100);
  assert.equal(calls.started().length, 0, 'held: it waits for a press');
  place(d.id, 'p2');
  await until(() => calls.started().length === 1);
  const b = calls.started()[0];
  assert.deepEqual([b.projectId, b.provider, b.approvalMode, b.worktree, b.prompt, b.placed.by, b.placed.named], ['p2', 'codex', 'ask', true, 'orallyで直して\n\n添付A', 'asked', 'p1']);
  assert.deepEqual(calls.learnt(), [{ text: 'orallyで直して', projectId: 'p2', wrong: { projectId: 'p1', heard: 'orally' } }]);

  reset();
  calls = server({ '/api/route': [200, NAMED] });
  await depart({ text: 'orreryで直して', suffix: '\n\n添付A' });
  store.newDraft.prompt = '次の依頼';
  cancelDeparture(store.departures[0].id);
  assert.equal(store.newDraft.back, 'orreryで直して\n\n添付A\n\n次の依頼', 'what is being written is kept, too');
  await sleep(100);
  assert.equal(calls.started().length, 0);

  await depart({ text: 'orreryで直して' });
  goDeparture(store.departures[0].id);
  await until(() => calls.started().length === 1);
  await sleep(100);
  assert.equal(calls.started().length, 1, 'started once');
});

test('without a name nothing starts: two are offered at once, a third joins without moving them, and the pick teaches', async () => {
  reset();
  const calls = server({ '/api/route': [200, UNKNOWN], '/api/route/suggest': [200, { candidates: ['p3', 'p2', 'p1'], said: 'オルリー' }], '/api/route/learn': [200, { alias: 'オルリー' }] });
  void depart({ text: 'えっとオルリーの設定を直して' });
  await until(() => store.departures[0].state === 'asking');
  assert.deepEqual([store.departures[0].candidates, store.departures[0].looking], [['p2', 'p1'], true]);
  await until(() => !store.departures[0].looking);
  assert.deepEqual(store.departures[0].candidates, ['p2', 'p1', 'p3']);
  await sleep(100);
  assert.equal(calls.started().length, 0);
  place(store.departures[0].id, 'p1');
  await until(() => calls.started().length === 1 && store.notices.length === 1);
  assert.deepEqual(calls.learnt(), [{ text: 'えっとオルリーの設定を直して', said: 'オルリー', projectId: 'p1' }]);
  assert.match(store.notices[0].text, /「オルリー」を orrery の別名として覚えました/);
  store.notices[0].action.run();
  await until(() => calls.some((c) => c.path === '/api/projects/p1/forget-alias'));
});

const DIARY = { key: 'k', path: 'C:\\y\\diarybox', name: 'diarybox', where: '~\\y' };

test('a folder named outright is where it goes: it is added only when the work starts, and can be stopped before', async () => {
  reset();
  const calls = server({ '/api/route': [200, UNKNOWN], '/api/route/folder': [200, { folder: DIARY, near: [], only: false }], '/api/projects': [200, { projectId: 'p9' }] });
  await depart({ text: 'diaryboxで、記録を直して' });
  assert.deepEqual([store.departures[0].state, store.departures[0].projectId], ['leaving', 'path:C:\\y\\diarybox']);
  cancelDeparture(store.departures[0].id);
  await sleep(100);
  assert.equal(calls.some((c) => c.path === '/api/projects'), false, 'taken back: nothing was added');
  await depart({ text: 'diaryboxで、記録を直して' });
  await until(() => calls.started().length === 1);
  assert.deepEqual([calls.started()[0].projectId, calls.started()[0].placed.by, calls.started()[0].approvalMode], ['p9', 'named', 'auto']);
  assert.match(store.notices[0].text, /diarybox をワークスペースに追加しました/);
});

test('a folder the helper finds joins the others without moving them, and nothing is added before it is picked', async () => {
  reset();
  const calls = server({ '/api/route': [200, UNKNOWN], '/api/route/folder/search': [200, { folders: [DIARY] }], '/api/projects': [200, { projectId: 'p9' }] });
  await depart({ text: '制作の記録アプリを直して' });
  await until(() => !store.departures[0].looking);
  const [d] = store.departures;
  assert.deepEqual([d.state, d.candidates, d.folders], ['asking', ['p2', 'p1', 'p3'], [DIARY]]);
  await sleep(100);
  assert.equal(calls.some((c) => c.path === '/api/projects' || c.path === '/api/sessions'), false);
  place(d.id, 'path:C:\\y\\diarybox');
  await until(() => calls.started().length === 1);
  assert.deepEqual([calls.started()[0].projectId, calls.started()[0].placed.by], ['p9', 'asked']);
  assert.equal(calls.learnt().length, 0);

  // Refused: the words come back.
  reset();
  server({ '/api/route': [200, UNKNOWN], '/api/route/folder': [200, { folder: null, near: [DIARY], only: false }], '/api/projects': [400, { error: 'フォルダが見つかりません' }] });
  await depart({ text: 'diaryboxの記録を直して' });
  await until(() => store.departures[0]?.folders.length === 1);
  place(store.departures[0].id, 'path:C:\\y\\diarybox');
  await until(() => store.newDraft.back !== null);
  assert.equal(store.newDraft.back, 'diaryboxの記録を直して');
});

test('a folder the helper is sure of is gone to by itself, after a moment in which it can be stopped', async () => {
  const sure = { '/api/route': [200, UNKNOWN], '/api/route/folder/search': [200, { folders: [DIARY], sure: true }], '/api/projects': [200, { projectId: 'p9' }] };
  reset();
  departWait.found = 80;
  let calls = server(sure);
  await depart({ text: '制作の記録アプリを直して' });
  await until(() => store.departures[0]?.state === 'leaving');
  const [d] = store.departures;
  assert.deepEqual([d.projectId, d.by, d.wait, d.looking], ['path:C:\\y\\diarybox', 'found', 80, false]);
  assert.equal(calls.some((c) => c.path === '/api/projects'), false);
  await until(() => calls.started().length === 1);
  assert.deepEqual([calls.started()[0].projectId, calls.started()[0].placed.by, calls.started()[0].placed.named], ['p9', 'found', null]);
  assert.match(store.notices[0].text, /diarybox をワークスペースに追加しました/);

  // Stopped, or the human is choosing already: it waits.
  reset();
  calls = server(sure);
  void depart({ text: '制作の記録アプリを直して' });
  await until(() => store.departures[0]?.state === 'asking');
  holdDeparture(store.departures[0].id);
  await until(() => store.departures[0].folders.length === 1);
  await sleep(150);
  assert.deepEqual([store.departures[0].state, calls.started().length], ['asking', 0]);

  // After a reload it is a question, whatever is found.
  reset();
  calls = server(sure);
  await depart({ text: '制作の記録アプリを直して' });
  await until(() => store.departures[0]?.state === 'leaving');
  const was = kept.get('crDepartures');
  cancelDeparture(store.departures[0].id);
  kept.set('crDepartures', was);
  restoreDepartures();
  await until(() => !store.departures[0].looking);
  await sleep(150);
  assert.deepEqual([store.departures[0].state, calls.started().length], ['asking', 0]);

  // The words brought up another folder than the helper means: the human says.
  reset();
  calls = server({ ...sure, '/api/route/folder': [200, { folder: null, near: [{ ...DIARY, path: 'C:\\y\\other', name: 'other' }], only: false }] });
  await depart({ text: 'otherみたいに制作の記録アプリを直して' });
  await until(() => !store.departures[0].looking);
  await sleep(150);
  assert.deepEqual([store.departures[0].state, store.departures[0].folders.map((f) => f.name), calls.started().length], ['asking', ['other'], 0]);
});

test('something new is offered as a folder to be made; it is made when it is pressed', async () => {
  reset();
  const calls = server({ '/api/route': [200, UNKNOWN], '/api/route/folder/search': [200, { folders: [{ ...DIARY, make: true }], sure: false }], '/api/projects': [200, { projectId: 'p9' }] });
  await depart({ text: '日記アプリを新しく作って' });
  await until(() => !store.departures[0].looking);
  assert.equal(calls.some((c) => c.path === '/api/projects'), false);
  place(store.departures[0].id, 'make:C:\\y\\diarybox');
  await until(() => calls.started().length === 1);
  assert.deepEqual(calls.find((c) => c.path === '/api/projects').body, { path: 'C:\\y\\diarybox', create: true });
  assert.match(store.notices[0].text, /フォルダを作り、diarybox をワークスペースに追加しました/);
});

test('"where?" is answered by the name alone; a name with no question open is not a request', async () => {
  reset();
  const calls = server({ '/api/route': (b) => [200, b.text === 'tsuzuri' ? { kind: 'name', projectId: 'p3', heard: 'tsuzuri', candidates: [] } : b.text === 'ツヅリー' ? { kind: 'unknown', heard: 'ツヅリー', near: ['p3'], candidates: ['p3', 'p2'] } : UNKNOWN] });
  await depart({ text: '字幕を付けて' });
  await until(() => !store.departures[0].looking);
  await depart({ text: 'ツヅリー' });
  assert.equal(store.departures.length, 1, 'a misheard answer is no request of its own');
  assert.equal(store.departures[0].candidates[0], 'p3', 'it moves its workspace to the front');
  assert.equal(calls.started().length, 0);
  await depart({ text: 'tsuzuri' });
  await until(() => calls.started().length === 1);
  assert.deepEqual([calls.started()[0].projectId, calls.started()[0].prompt], ['p3', '字幕を付けて']);
  await depart({ text: 'tsuzuri' });
  assert.equal(store.departures.length, 0);
  assert.equal(store.newDraft.back, 'tsuzuri');
  assert.match(store.newDraft.error, /tsuzuriで何をするかも/);
});

test('several workspaces: the parts are shown, can be put right, and start together only when each has its place', async () => {
  reset();
  const split = { kind: 'split', candidates: ['p2'], parts: [{ projectId: '', text: 'アイコンを直して。' }, { projectId: 'p2', text: 'それとledgerで表を直して' }, { projectId: 'p3', text: 'あとtsuzuriで字幕' }] };
  const calls = server({ '/api/route': [200, split] });
  await depart({ text: '全部' });
  const [d] = store.departures;
  goParts(d.id);
  await sleep(100);
  assert.equal(calls.started().length, 0, 'one of them has no place yet');
  setPart(d.id, 0, 'p1');
  dropPart(d.id, 2);
  goParts(d.id);
  await until(() => calls.started().length === 2);
  assert.deepEqual(calls.started().map((b) => [b.projectId, b.prompt, b.placed.by]).sort(), [['p1', 'アイコンを直して。', 'split'], ['p2', 'それとledgerで表を直して', 'split']]);
  assert.equal(store.departures.length, 0);

  await depart({ text: '全部' });
  keepWhole(store.departures[0].id);
  assert.deepEqual([store.departures[0].state, store.departures[0].candidates], ['asking', ['p2', 'p3']], 'one request after all: asked, never guessed');
});

test('a server that cannot tell, or refuses, loses nothing and starts nothing by itself', async () => {
  reset();
  let calls = server({ '/api/route': [500, { error: 'x' }], '/api/route/suggest': [500, {}] });
  await depart({ text: 'orreryで直して' });
  await until(() => !store.departures[0].looking);
  assert.deepEqual([store.departures[0].state, store.departures[0].candidates], ['asking', ['p1', 'p2', 'p3']]);
  reset();
  calls = server({ '/api/route': [200, NAMED], '/api/sessions': [409, { error: '断られました' }] });
  await depart({ text: 'orreryで直して' });
  await until(() => store.notices.length === 1);
  assert.match(store.notices[0].text, /断られました/);
  assert.equal(store.newDraft.back, 'orreryで直して');
  assert.equal(calls.started().length, 1);
});

test('after the page is loaded again, what was about to start is a question', async () => {
  reset();
  const calls = server({ '/api/route': [200, NAMED] });
  departWait.ms = 5000;
  await depart({ text: 'orreryで直して' });
  const saved = kept.get('crDepartures');
  cancelDeparture(store.departures[0].id);
  kept.set('crDepartures', saved);
  restoreDepartures();
  await until(() => store.departures[0] && !store.departures[0].looking);
  assert.deepEqual([store.departures[0].state, store.departures[0].candidates[0], store.departures[0].text], ['asking', 'p1', 'orreryで直して']);
  await sleep(50);
  assert.equal(calls.started().length, 0);
  kept.set('crDepartures', '{broken');
  store.departures = [];
  restoreDepartures();
  assert.equal(store.departures.length, 0);
});

test('while typing, only a surely named workspace shows; a workspace never used gets the agent used last', async () => {
  reset();
  server({ '/api/route': (b) => [200, b.text.startsWith('orrery') ? NAMED : UNKNOWN] });
  assert.equal(await namedIn('orreryで'), 'p1');
  assert.equal(await namedIn('設定を'), '');
  assert.equal(await namedIn('  '), '');
  kept.set('crProvider', 'claude');
  assert.deepEqual(await choiceFor('p3'), { provider: 'claude', model: 'opus', effort: 'medium' });
});

test('moving work shows at once, says what was changed where it ran, and a refusal leaves it', async () => {
  reset();
  server({ '/api/sessions/s1/move': [200, { sessionId: 's9', changed: { files: ['a.js', 'b.js'], committed: [] }, alias: null }] });
  const going = moveWork('s1', 'p2');
  assert.equal(store.moving.get('s1'), 'ledger');
  assert.equal((await going).sessionId, 's9');
  assert.equal(store.moving.size, 0);
  assert.match(store.notices[0].text, /ledger でやり直しています。orrery で変わったファイルが2件/);
  server({ '/api/sessions/s1/move': [409, { error: '止められませんでした' }] });
  assert.equal(await moveWork('s1', 'p2'), null);
  assert.match(store.notices[1].text, /止められませんでした/);
});
