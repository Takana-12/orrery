// Voice input in the page's logic layer (public/js/logic/voice.js), without a browser or a microphone: every step
// shows at once, what the server refuses is said and nothing is lost, and work starts with each workspace's own settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setVoiceSettings } from '../public/js/logic/actions.js';
import { store } from '../public/js/logic/store.js';
import { departWait } from '../public/js/logic/departures.js';
import { SETTLE_WAIT_MS, beginVoice, cancelVoice, confirmVoice, coolVoice, dropVoiceTask, endVoice, holdVoice, setVoicePrompt, setVoiceTask, voiceIo, voiceLevel, voiceReplyTargets, voiceToBox, warmVoice } from '../public/js/logic/voice.js';
import { beginDictation, dictationKey, endDictation, placeWords, toggleDictation } from '../public/js/logic/dictation.js';
import { micProblem, toPcm16 } from '../public/js/logic/voice-capture.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PLAN = { tasks: [
  { projectId: 'p1', provider: 'claude', model: 'opus', effort: 'medium', prompt: 'ホーム画面のバグを直して。' },
  { projectId: 'p2', provider: 'codex', model: 'gpt', effort: 'high', prompt: '移行スクリプトにテストを足して。' },
] };

/** The server: answers by path after a moment. `answers[path]` = [status, body]; anything else is 200 { ok: true }. */
function server(answers = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body ?? null;
    calls.push({ path, body });
    await sleep(5);
    const said = { text: ' orreryのバグを直して、それとledgerにテストを足して ' };
    const [status, answer] = answers[path.split('?')[0]] ?? [200, path.startsWith('/api/voice/hear?') ? (path.endsWith('&end=1') ? said : {}) : path === '/api/voice/transcribe' ? { text: ' orreryのバグを直して、それとledgerにテストを足して ' } : path === '/api/voice/plan' ? PLAN : path === '/api/sessions' ? { sessionId: `s${calls.length}` } : { ok: true }];
    return new Response(JSON.stringify(answer), { status });
  };
  return calls;
}
/** A microphone that is open after a moment and gives back `seconds` of speech at `peak`. */
function mic({ seconds = 2, peak = 0.4, refuse = null } = {}) {
  const m = { opened: 0, stopped: 0, cancelled: 0 };
  voiceIo.openMic = async () => {
    m.opened++;
    await sleep(5);
    if (refuse) throw Object.assign(new Error('no'), { name: refuse });
    return { level: () => 0.5, stop: () => (m.stopped++, { pcm: new Int16Array(16000 * seconds), seconds, peak }), cancel: () => void m.cancelled++ };
  };
  return m;
}
/** Work going on: s1 has answered and waits, s2 was put away, s3 was accepted as done. */
const SESSIONS = [
  { id: 's1', projectId: 'p2', provider: 'codex', model: 'gpt', effort: 'high', taskTitle: 'READMEの更新', projectName: 'ledger', lifecycle: 'turn_finished', completion: 'unverified', archived: false, updatedAt: 2 },
  { id: 's2', projectId: 'p1', provider: 'claude', model: 'opus', effort: '', taskTitle: '片付け済み', projectName: 'orrery', lifecycle: 'turn_finished', completion: 'unverified', archived: true, updatedAt: 3 },
  { id: 's3', projectId: 'p1', provider: 'claude', model: 'opus', effort: '', taskTitle: '完了済み', projectName: 'orrery', lifecycle: 'turn_finished', completion: 'accepted', archived: false, updatedAt: 1 },
  { id: 's4', projectId: 'p1', provider: 'claude', model: 'opus', effort: '', taskTitle: 'ホーム画面', projectName: 'orrery', lifecycle: 'turn_finished', completion: 'unverified', archived: false, updatedAt: 4 },
];

/** One request whose workspace was named (`sure`), and one whose workspace was not. */
const SURE = { tasks: [{ projectId: 'p1', provider: 'claude', model: 'opus', effort: 'medium', prompt: 'ホーム画面のバグを直して。', sure: true, candidates: [], heard: '' }] };
const UNSURE = { tasks: [{ projectId: '', provider: 'claude', model: 'opus', effort: 'medium', prompt: '設定を直して。', sure: false, candidates: ['p2', 'p1'], heard: '' }] };

function reset({ confirm = true, confirmNamed = false } = {}) {
  cancelVoice();
  store.effects = [];
  store.departures = [];
  store.notices.length = 0;
  store.sending.length = 0;
  store.outbox.clear();
  store.composerDrafts.clear();
  store.composerFill.clear();
  store.newDraft = { prompt: '', error: '', sent: null, fill: null };
  store.receive({
    sessions: structuredClone(SESSIONS), items: [], counts: {},
    settings: { maxConcurrent: 3, minFreeMemoryMB: 0, voice: { plannerAi: { provider: 'claude', model: 'haiku', effort: '' }, confirm, ...(confirmNamed ? { confirmNamed } : {}) } },
    auth: { claude: { loginInProgress: false }, codex: { loginInProgress: false } },
    projects: [{ id: 'p1', name: 'orrery', rootPath: 'C:\\work\\orrery' }, { id: 'p2', name: 'ledger', rootPath: 'C:\\work\\ledger', approvalMode: 'edits', useWorktree: false }],
    voice: { model: { state: 'ready', progress: 1 } },
  });
}
const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await sleep(5); assert.ok(check(), 'timed out'); };

test('hold, speak, release: listening shows at once, then what was heard, then the plan; go starts each piece its own way', async () => {
  reset();
  const calls = server();
  mic();
  store.newDraft.prompt = '書きかけ';
  beginVoice('hold');
  assert.deepEqual([store.voice.phase, store.voice.live], ['listening', false], 'the layer opens before the microphone has answered');
  await until(() => store.voice.live);
  assert.equal(voiceLevel(), 0.5);
  const done = endVoice();
  assert.equal(store.voice.phase, 'thinking', 'releasing the key shows at once');
  await until(() => store.voice.text);
  assert.equal(store.voice.text, 'orreryのバグを直して、それとledgerにテストを足して');
  assert.equal(store.voice.phase, 'thinking', 'what was heard shows while the work is still being planned');
  await done;
  assert.equal(store.voice.phase, 'review');
  assert.deepEqual(store.voice.tasks.map((t) => [t.projectId, t.provider, t.model, t.effort]), [['p1', 'claude', 'opus', 'medium'], ['p2', 'codex', 'gpt', 'high']]);
  assert.equal(calls.find((c) => c.path === '/api/voice/transcribe').body.length, 32000, 'the recording is sent as it is: 16-bit samples');
  assert.equal(calls.find((c) => c.path === '/api/voice/plan').body.text, store.voice.text);
  assert.equal(calls.filter((c) => c.path === '/api/sessions').length, 0, 'nothing starts before the human says go');

  confirmVoice();
  assert.equal(store.voice.phase, 'off', 'the layer closes at once');
  assert.deepEqual(store.sending.map((x) => [x.title, x.projectName, x.provider]), [['ホーム画面のバグを直して。', 'orrery', 'claude'], ['移行スクリプトにテストを足して。', 'ledger', 'codex']], 'each piece shows in the rail, with its workspace');
  assert.equal(store.newDraft.prompt, '書きかけ', 'what was being typed in the new-work box is left alone');
  await until(() => store.sending.every((x) => x.sessionId));
  const started = calls.filter((c) => c.path === '/api/sessions').map((c) => c.body).sort((a, b) => a.projectId.localeCompare(b.projectId));
  assert.deepEqual(started.map((b) => [b.projectId, b.provider, b.model, b.effort, b.prompt, b.approvalMode]), [
    ['p1', 'claude', 'opus', 'medium', 'ホーム画面のバグを直して。', 'auto'],
    ['p2', 'codex', 'gpt', 'high', '移行スクリプトにテストを足して。', 'ask'], // "edits" is not a Codex mode: ask every time, as the new-work box does
  ]);
  assert.ok(started.every((b) => !('worktree' in b)), 'the worktree is left to each workspace\'s own setting');
});

/** Speak, and let the layer do what it does with what was heard. */
async function speak(mode = 'toggle', opts) {
  beginVoice(mode, opts);
  await until(() => store.voice.live);
  await endVoice();
}
const started = (calls) => calls.filter((c) => c.path === '/api/sessions').map((c) => c.body);

test('one request that named its workspace starts by itself after a moment; touched, or set so, it waits', async () => {
  departWait.ms = 60;
  reset();
  let calls = server({ '/api/voice/plan': [200, SURE] });
  mic();
  await speak();
  assert.equal(store.voice.phase, 'review', 'where it goes is shown first');
  assert.ok(store.voice.leaveAt > Date.now());
  assert.equal(started(calls).length, 0);
  await until(() => started(calls).length === 1);
  assert.equal(store.voice.phase, 'off');
  assert.deepEqual([started(calls)[0].projectId, started(calls)[0].placed], ['p1', { by: 'named', named: 'p1', offered: [], heard: '' }]);

  for (const touch of [holdVoice, () => setVoiceTask(store.voice.tasks[0].key, { model: 'sonnet' }), cancelVoice]) {
    reset();
    calls = server({ '/api/voice/plan': [200, SURE] });
    await speak();
    touch();
    await sleep(120);
    assert.equal(started(calls).length, 0, 'it no longer starts by itself');
  }
  reset({ confirmNamed: true });
  calls = server({ '/api/voice/plan': [200, SURE] });
  await speak();
  assert.deepEqual([store.voice.phase, store.voice.leaveAt], ['review', 0]);
  reset({ confirm: false });
  calls = server({ '/api/voice/plan': [200, SURE] });
  await speak();
  assert.equal(store.voice.phase, 'off', 'with confirmation off it does not even wait');
  await until(() => started(calls).length === 1);
  departWait.ms = 5000;
});

test('a request that did not say where never starts, whatever the settings, until the human has said where', async () => {
  for (const confirm of [true, false]) {
    reset({ confirm });
    const calls = server({ '/api/voice/plan': [200, UNSURE] });
    mic();
    await speak();
    assert.deepEqual([store.voice.phase, store.voice.leaveAt], ['review', 0]);
    confirmVoice(); // Enter
    assert.equal(store.voice.phase, 'review');
    assert.equal(started(calls).length, 0);
    setVoiceTask(store.voice.tasks[0].key, { projectId: 'p2' });
    confirmVoice();
    await until(() => started(calls).length === 1);
    assert.deepEqual([started(calls)[0].projectId, started(calls)[0].placed.by, started(calls)[0].placed.offered], ['p2', 'asked', ['p2', 'p1']]);
    assert.deepEqual(calls.find((c) => c.path === '/api/route/learn').body, { text: 'orreryのバグを直して、それとledgerにテストを足して', projectId: 'p2' }, 'what was heard may hold a misheard name');
  }
  // Several pieces of work are always shown first.
  reset({ confirm: false });
  const calls = server();
  await speak();
  assert.equal(store.voice.phase, 'review');
  assert.equal(started(calls).length, 0);
});

test('"where?" can be answered by saying the name; anything else said is a new request', async () => {
  reset();
  let calls = server({ '/api/voice/plan': [200, UNSURE], '/api/route': [200, { kind: 'name', projectId: 'p1', heard: 'orrery', candidates: [] }] });
  mic();
  await speak();
  await speak();
  assert.equal(calls.filter((c) => c.path === '/api/voice/plan').length, 1, 'the answer is not planned as a request');
  await until(() => started(calls).length === 1);
  assert.deepEqual([started(calls)[0].projectId, started(calls)[0].prompt], ['p1', '設定を直して。']);
  // The question above the new-work box is answered the same way.
  reset();
  calls = server({ '/api/route': [200, { kind: 'name', projectId: 'p2', heard: 'ledger', candidates: [] }] });
  store.departures = [{ id: 'd1', state: 'asking', text: '表を直して', suffix: '', ai: { provider: 'claude', model: 'opus', effort: '' }, approvalMode: null, worktree: null, codexPolicy: '', projectId: '', named: null, heard: '', answer: '', candidates: ['p1'], said: '', looking: false, leaveAt: 0, parts: [] }];
  await speak();
  await until(() => started(calls).length === 1);
  assert.deepEqual([started(calls)[0].projectId, started(calls)[0].prompt, store.departures.length, store.voice.phase], ['p2', '表を直して', 0, 'off']);
  reset();
  calls = server({ '/api/voice/plan': [200, UNSURE], '/api/route': [200, { kind: 'unknown', heard: '', near: [], candidates: [] }] });
  await speak();
  await speak();
  assert.equal(calls.filter((c) => c.path === '/api/voice/plan').length, 2);
});

test('a name that led to the wrong workspace is put right when the human changes it', async () => {
  reset();
  const calls = server({ '/api/voice/plan': [200, { tasks: [{ ...SURE.tasks[0], heard: 'オルリー' }] }] });
  mic();
  await speak();
  setVoiceTask(store.voice.tasks[0].key, { projectId: 'p2' });
  confirmVoice();
  await until(() => calls.some((c) => c.path === '/api/route/learn'));
  assert.deepEqual(calls.find((c) => c.path === '/api/route/learn').body.wrong, { projectId: 'p1', heard: 'オルリー' });
});

test('the plan can be changed before it starts: where, who, or not at all', async () => {
  reset();
  const calls = server();
  mic();
  beginVoice();
  await until(() => store.voice.live);
  await endVoice();
  const [a, b] = store.voice.tasks;
  setVoiceTask(a.key, { projectId: 'p2' });
  setVoiceTask(a.key, { provider: 'codex', model: 'gpt', effort: 'low' });
  dropVoiceTask(b.key);
  assert.equal(store.voice.tasks.length, 1);
  confirmVoice();
  await until(() => calls.some((c) => c.path === '/api/sessions'));
  await sleep(30);
  const sent = calls.filter((c) => c.path === '/api/sessions').map((c) => c.body);
  assert.deepEqual(sent.map((x) => [x.projectId, x.provider, x.model, x.effort]), [['p2', 'codex', 'gpt', 'low']]);
  // Taking the last one out is the same as cancelling.
  beginVoice();
  await until(() => store.voice.live);
  await endVoice();
  for (const t of [...store.voice.tasks]) dropVoiceTask(t.key);
  assert.equal(store.voice.phase, 'off');
});

test('the words of the plan are rewritten where they are shown and sent as rewritten; one rubbed out is not sent', async () => {
  reset();
  const calls = server();
  mic();
  beginVoice();
  await until(() => store.voice.live);
  await endVoice();
  const [a, b] = store.voice.tasks;
  setVoicePrompt(a.key, '  書き直した依頼\n二行目  ');
  setVoicePrompt(b.key, '   ');
  assert.equal(store.voice.phase, 'review', 'rewriting does not move on by itself');
  confirmVoice();
  assert.equal(store.voice.phase, 'off');
  await until(() => calls.some((c) => c.path === '/api/sessions'));
  await sleep(30);
  assert.deepEqual(calls.filter((c) => c.path === '/api/sessions').map((c) => c.body.prompt ?? c.body.text), ['書き直した依頼\n二行目']);
  // Every request rubbed out: nothing is sent, the layer just closes.
  const before = calls.length;
  beginVoice();
  await until(() => store.voice.live);
  await endVoice();
  for (const t of store.voice.tasks) setVoicePrompt(t.key, '');
  confirmVoice();
  assert.equal(store.voice.phase, 'off');
  await sleep(30);
  assert.equal(calls.slice(before).filter((c) => c.path === '/api/sessions').length, 0);
});

test('a slip of the key or a silent microphone asks the server nothing and just closes', async () => {
  for (const rec of [{ seconds: 0.2 }, { peak: 0.001 }]) {
    reset();
    const calls = server();
    mic(rec);
    beginVoice();
    await until(() => store.voice.live);
    await endVoice();
    assert.equal(store.voice.phase, 'off');
    assert.equal(calls.filter((c) => c.path !== '/api/voice/prepare').length, 0);
  }
  // Released before the microphone was even open.
  reset();
  const m = mic();
  beginVoice();
  await endVoice();
  assert.equal(store.voice.phase, 'off');
  await sleep(20);
  assert.equal(m.cancelled, 1, 'the microphone that opened too late is closed again');
});

test('what goes wrong is said in the layer, and what was heard can still be taken to the new-work box', async () => {
  reset();
  mic();
  server({ '/api/voice/transcribe': [200, { text: '' }] });
  beginVoice();
  await until(() => store.voice.live);
  await endVoice();
  assert.deepEqual([store.voice.phase, store.voice.error], ['error', '聞き取れませんでした']);

  server({ '/api/voice/transcribe': [503, { error: '音声認識を起動できませんでした' }] });
  beginVoice(); // speaking again from the error
  await until(() => store.voice.live);
  await endVoice();
  assert.deepEqual([store.voice.phase, store.voice.error], ['error', '音声認識を起動できませんでした']);

  server({ '/api/voice/plan': [502, { error: '依頼を読み取れませんでした' }] });
  beginVoice();
  await until(() => store.voice.live);
  await endVoice();
  assert.deepEqual([store.voice.phase, store.voice.error, store.voice.text], ['error', '依頼を読み取れませんでした', 'orreryのバグを直して、それとledgerにテストを足して']);
  voiceToBox();
  assert.equal(store.voice.phase, 'off');
  assert.equal(store.newDraft.fill, 'orreryのバグを直して、それとledgerにテストを足して');

  for (const [name, word] of [['NotAllowedError', 'マイクを使う許可がありません'], ['NotFoundError', 'マイクが見つかりません'], ['AbortError', 'マイクを開けませんでした']]) {
    reset();
    server();
    mic({ refuse: name });
    beginVoice();
    await until(() => store.voice.phase === 'error');
    assert.equal(store.voice.error, word);
    assert.equal(micProblem({ name }), word);
  }
});

test('cancelling closes at once and a late answer changes nothing; work that cannot start says so', async () => {
  reset();
  const calls = server();
  const m = mic();
  beginVoice();
  await until(() => store.voice.live);
  cancelVoice();
  assert.equal(store.voice.phase, 'off');
  assert.equal(m.cancelled, 1);
  beginVoice();
  await until(() => store.voice.live);
  const reading = endVoice();
  cancelVoice(); // Esc while it is being read
  await reading;
  await sleep(30);
  assert.equal(store.voice.phase, 'off');
  assert.equal(calls.filter((c) => c.path === '/api/voice/plan').length, 0);

  reset({ confirm: false });
  server({ '/api/sessions': [409, { error: '断られました' }] });
  mic();
  beginVoice();
  await until(() => store.voice.live);
  await endVoice();
  confirmVoice();
  await until(() => store.notices.length === 2);
  assert.match(store.notices[0].text, /「ホーム画面のバグを直して。」を始められませんでした: 断られました/);
  assert.ok(store.sending.every((x) => x.error), 'the rail shows which could not be sent');
});

test('voice settings show at once and are taken back if refused', async () => {
  reset();
  server();
  const ok = setVoiceSettings({ confirm: false });
  assert.equal(store.state.settings.voice.confirm, false);
  assert.deepEqual(store.state.settings.voice.plannerAi, { provider: 'claude', model: 'haiku', effort: '' }, 'the other field is untouched');
  await ok;
  server({ '/api/settings': [409, { error: '断られました' }] });
  store.receive({ ...store.server });
  const refused = setVoiceSettings({ plannerAi: { provider: 'codex', model: 'gpt', effort: 'low' } });
  assert.deepEqual(store.state.settings.voice.plannerAi, { provider: 'codex', model: 'gpt', effort: 'low' });
  await refused;
  assert.deepEqual(store.state.settings.voice.plannerAi, { provider: 'claude', model: 'haiku', effort: '' });
  assert.equal(store.notices.length, 1);
});

test('spoken on a piece of work\'s screen, all of it is a reply to that work: no planner, sent as if typed there', async () => {
  reset();
  const calls = server({ '/api/voice/tidy': [200, { text: 'Orreryのバグを直して、それとledgerにテストを足して' }] });
  mic();
  beginVoice('hold', { replyTo: 's1' });
  assert.equal(store.voice.replyTo, 's1');
  await until(() => store.voice.live);
  await endVoice();
  assert.equal(store.voice.phase, 'review');
  assert.equal(calls.filter((c) => c.path === '/api/voice/plan').length, 0, 'no planner reads it');
  assert.deepEqual(calls.find((c) => c.path === '/api/voice/tidy').body, { text: 'orreryのバグを直して、それとledgerにテストを足して', sessionId: 's1' }, 'its English is put back, knowing which work it answers');
  assert.equal(store.voice.text, 'Orreryのバグを直して、それとledgerにテストを足して');
  assert.deepEqual(store.voice.tasks.map((t) => [t.sessionId, t.projectId, t.provider, t.prompt]), [['s1', 'p2', 'codex', 'Orreryのバグを直して、それとledgerにテストを足して']]);
  confirmVoice();
  assert.equal(store.voice.phase, 'off');
  assert.deepEqual(store.outbox.get('s1').map((m) => m.text), ['Orreryのバグを直して、それとledgerにテストを足して'], 'the reply shows in that conversation at once');
  assert.equal(store.sending.length, 0, 'no new work');
  await until(() => calls.some((c) => c.path === '/api/sessions/s1/message'));
  assert.equal(calls.find((c) => c.path === '/api/sessions/s1/message').body.text, 'Orreryのバグを直して、それとledgerにテストを足して');

  // Tidying that fails leaves the words as they were heard.
  reset();
  server({ '/api/voice/tidy': [502, { error: 'no' }] });
  mic();
  beginVoice('hold', { replyTo: 's1' });
  await until(() => store.voice.live);
  await endVoice();
  assert.deepEqual(store.voice.tasks.map((t) => t.prompt), ['orreryのバグを直して、それとledgerにテストを足して']);
  cancelVoice();
  assert.equal(calls.filter((c) => c.path === '/api/sessions').length, 0);

  // With confirmation off it goes at once; work that is no longer there is no target (the planner decides instead).
  reset({ confirm: false });
  const again = server();
  mic();
  beginVoice('toggle', { replyTo: 's1' });
  await until(() => store.voice.live);
  await endVoice();
  assert.equal(store.voice.phase, 'off');
  await until(() => again.some((c) => c.path === '/api/sessions/s1/message'));
  reset();
  beginVoice('hold', { replyTo: 'gone' });
  assert.equal(store.voice.replyTo, '');
});

test('spoken elsewhere, the planner decides which parts answer which work; each is sent or started its own way', async () => {
  reset();
  const calls = server({ '/api/voice/plan': [200, { tasks: [
    { sessionId: 's1', projectId: 'p2', provider: 'codex', model: 'gpt', effort: '', prompt: '短い方で' },
    { sessionId: 'gone', projectId: 'p1', provider: 'claude', model: 'opus', effort: 'medium', prompt: '新しく' },
    { sessionId: '', projectId: 'p1', provider: 'claude', model: 'opus', effort: 'medium', prompt: 'ホームを直して' },
  ] }] });
  mic();
  beginVoice();
  await until(() => store.voice.live);
  await endVoice();
  assert.deepEqual(store.voice.tasks.map((t) => t.sessionId), ['s1', '', ''], 'a reply to work that is not there is new work');
  confirmVoice();
  assert.deepEqual(store.outbox.get('s1').map((m) => m.text), ['短い方で']);
  assert.deepEqual(store.sending.map((x) => x.title), ['新しく', 'ホームを直して']);
  await until(() => calls.filter((c) => c.path === '/api/sessions').length === 2 && calls.some((c) => c.path === '/api/sessions/s1/message'));
});

test('a reply can be turned into new work, sent to other work, or taken to that work\'s reply box', async () => {
  reset();
  const calls = server();
  mic();
  beginVoice('hold', { replyTo: 's1' });
  await until(() => store.voice.live);
  await endVoice();
  const [t] = store.voice.tasks;
  assert.deepEqual(voiceReplyTargets('s1').map((s) => s.id), ['s4', 's1'], 'open work only, most recent first');
  assert.deepEqual(voiceReplyTargets('s2').map((s) => s.id), ['s4', 's2', 's1'], 'the present target is kept even when put away');
  setVoiceTask(t.key, { sessionId: 's4' });
  setVoiceTask(t.key, { sessionId: '' });
  confirmVoice();
  await until(() => calls.some((c) => c.path === '/api/sessions'));
  assert.deepEqual([calls.find((c) => c.path === '/api/sessions').body.projectId, calls.find((c) => c.path === '/api/sessions').body.provider], ['p2', 'codex'], 'new work starts where the work it was answering is, with its AI');
  assert.ok(!calls.some((c) => c.path.endsWith('/message')));

  reset();
  server();
  mic();
  store.composerDrafts.set('s1', '書きかけ');
  beginVoice('hold', { replyTo: 's1' });
  await until(() => store.voice.live);
  await endVoice();
  assert.equal(voiceToBox(), '#/s/s1');
  assert.equal(store.voice.phase, 'off');
  assert.equal(store.composerDrafts.get('s1'), '書きかけ\norreryのバグを直して、それとledgerにテストを足して', 'added after what was being written, never over it');
  assert.ok(store.composerFill.has('s1'), 'the box takes it when drawn');
  assert.equal(store.newDraft.fill, null);
});

test('a reply that is refused is said, and the words go back into that work\'s reply box', async () => {
  reset({ confirm: false });
  server({ '/api/sessions/s1/message': [409, { error: '断られました' }] });
  mic();
  beginVoice('hold', { replyTo: 's1' });
  await until(() => store.voice.live);
  await endVoice();
  await until(() => store.notices.length === 1);
  assert.match(store.notices[0].text, /「READMEの更新」に送れませんでした: 断られました/);
  assert.equal(store.composerDrafts.get('s1'), 'orreryのバグを直して、それとledgerにテストを足して');
  assert.ok(store.composerFill.has('s1'));
  assert.equal((store.outbox.get('s1') ?? []).length, 0, 'what was not sent does not stay in the conversation');
});

test('the microphone opens the moment Space goes down: the start takes it, a short press closes it, and none opens without leave', async () => {
  // Held: the microphone opened at the key's press is the one listened to, so the first words are kept.
  reset();
  voiceIo.micGranted = () => true;
  const calls = server();
  let m = mic();
  warmVoice();
  assert.equal(m.opened, 1, 'opened before it is known to be a hold');
  await sleep(20);
  beginVoice('hold');
  await until(() => store.voice.live);
  assert.equal(m.opened, 1, 'the start does not open a second one');
  await endVoice();
  assert.equal(m.stopped, 1);
  assert.equal(calls.filter((c) => c.path === '/api/voice/transcribe').length, 1);

  // Released sooner: closed again, nothing shown, nothing asked.
  reset();
  m = mic();
  warmVoice();
  coolVoice();
  await sleep(20);
  assert.deepEqual([m.opened, m.cancelled, store.voice.phase], [1, 1, 'off']);

  // A cancel closes it too.
  reset();
  m = mic();
  warmVoice();
  cancelVoice();
  await sleep(20);
  assert.equal(m.cancelled, 1);

  // Not yet allowed: a short press must not bring up the browser's question; the start asks as before.
  reset();
  voiceIo.micGranted = () => false;
  m = mic();
  warmVoice();
  assert.equal(m.opened, 0);
  beginVoice('hold');
  await until(() => store.voice.live);
  assert.equal(m.opened, 1);
  cancelVoice();
});

/** A microphone that also hands over what it has heard a piece at a time (`take`), as the real one does. */
function feedingMic() {
  const m = mic();
  const open = voiceIo.openMic;
  voiceIo.openMic = async () => ({ ...(await open()), take: () => new Int16Array(4000) });
  return m;
}

test('the recording is sent on while the human speaks; when they stop, only the last piece is left to send', async () => {
  reset();
  const calls = server();
  feedingMic();
  beginVoice('hold');
  const id = calls.find((c) => c.path === '/api/voice/prepare').body.id;
  assert.match(id, /^[\w-]{8,64}$/, 'the recording is named before a word is said, with what the plan will be asked with');
  assert.deepEqual(Object.keys(calls[0].body), ['id', 'replyTo', 'lastProjectId', 'usual']);
  await until(() => store.voice.live);
  await until(() => calls.filter((c) => c.path === `/api/voice/hear?id=${id}`).length >= 2);
  assert.ok(calls.filter((c) => c.path.startsWith('/api/voice/hear')).every((c) => c.body.length === 4000));
  await endVoice();
  assert.equal(calls.filter((c) => c.path === `/api/voice/hear?id=${id}&wait=${SETTLE_WAIT_MS}&end=1`).length, 1, 'the end waits only a moment for a slower recogniser');
  assert.equal(calls.filter((c) => c.path === '/api/voice/transcribe').length, 0, 'nothing is sent twice');
  assert.deepEqual([store.voice.phase, store.voice.text], ['review', 'orreryのバグを直して、それとledgerにテストを足して']);
  const sent = calls.filter((c) => c.path.startsWith('/api/voice/hear')).length;
  await sleep(600);
  assert.equal(calls.filter((c) => c.path.startsWith('/api/voice/hear')).length, sent, 'nothing more is sent once the human has stopped');
  cancelVoice();

  // Pieces that do not get through: the whole recording is sent at the end, as before.
  reset();
  const broken = server({ '/api/voice/hear': [500, { error: 'no' }] });
  feedingMic();
  beginVoice('hold');
  await until(() => store.voice.live);
  await until(() => broken.some((c) => c.path.startsWith('/api/voice/hear')));
  await endVoice();
  assert.equal(broken.filter((c) => c.path.startsWith('/api/voice/hear')).length, 1, 'after one refusal no more pieces are sent');
  assert.equal(broken.filter((c) => c.path === '/api/voice/transcribe').length, 1);
  assert.equal(store.voice.phase, 'review');

  // Cancelled while speaking: the pieces stop.
  reset();
  const stopped = server();
  feedingMic();
  beginVoice('toggle');
  await until(() => store.voice.live);
  cancelVoice();
  await sleep(50);
  const n = stopped.length;
  await sleep(600);
  assert.equal(stopped.length, n);
});

test('the words show while they are said: each piece sent is answered with the words so far', async () => {
  reset();
  let n = 0;
  const calls = server();
  const plain = globalThis.fetch;
  // The server reads as the recording grows: every piece is answered with all the words up to it.
  const LIVE = ['ホーム', 'ホーム画面の', 'ホーム画面のバグを直して'];
  globalThis.fetch = async (url, init) => (String(url).startsWith('/api/voice/hear?') && !String(url).endsWith('&end=1')
    ? (calls.push({ path: String(url), body: init.body }), await sleep(5), new Response(JSON.stringify({ live: LIVE[Math.min(n++, LIVE.length - 1)] }), { status: 200 }))
    : plain(url, init));
  feedingMic();
  beginVoice('hold');
  const seen = new Set();
  await until(() => (seen.add(store.voice.text), store.voice.text === LIVE[2]));
  assert.deepEqual([...seen].filter(Boolean), LIVE, 'each reading shows, in order, while the microphone is still open');
  assert.equal(store.voice.phase, 'listening');
  // One piece at a time: the next goes only when the last is answered, so a slow recogniser is never flooded.
  const hears = calls.filter((c) => c.path.startsWith('/api/voice/hear'));
  assert.ok(hears.length >= 3);
  await endVoice();
  assert.equal(store.voice.text, 'orreryのバグを直して、それとledgerにテストを足して', 'the end answers with all that was said');
  // An answer that arrives after the layer has closed changes nothing.
  cancelVoice();
  await sleep(30);
  assert.equal(store.voice.text, '');
});

/** A text box as dictation sees it: its text, its cursor, and what the chip shows. */
function box(value = '', at = value.length) {
  const b = { value, start: at, end: at, on: false, live: false, there: true, writes: 0 };
  b.sink = {
    read: () => ({ value: b.value, start: b.start, end: b.end }),
    write: (v, caret) => { b.value = v; b.start = b.end = caret; b.writes++; },
    alive: () => b.there,
    state: (on, live, settling) => { b.on = on; b.live = live; b.settling = !!settling; },
  };
  return b;
}
/** A server that reads as the recording grows (`live`, one for each piece), and ends with `last`. */
function liveServer(live, last, extra = {}) {
  let n = 0;
  const calls = server(extra);
  const plain = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (!path.startsWith('/api/voice/hear?') || extra['/api/voice/hear']) return plain(url, init);
    calls.push({ path, body: init.body });
    await sleep(5);
    return new Response(JSON.stringify(path.endsWith('&end=1') ? last : { live: live[Math.min(n++, live.length - 1)] }), { status: 200 });
  };
  return calls;
}

test('dictation writes what is said into the box while it is said, where the cursor was', async () => {
  reset();
  const calls = liveServer(['テスト', 'テストを足して'], { text: 'テストを足して。' });
  feedingMic();
  const b = box('まず、ね', 3); // the cursor after "まず、"
  toggleDictation('new', b.sink);
  assert.deepEqual([b.on, b.live, dictationKey()], [true, false, 'new'], 'the chip shows at once that it listens');
  await until(() => b.live);
  assert.deepEqual(calls[0], { path: '/api/voice/prepare', body: { id: calls[0].body.id, dictate: true } }, 'no AI is woken: the words are not planned');
  await until(() => b.value === 'まず、テストを足してね');
  assert.equal(b.start, 'まず、テストを足して'.length, 'the cursor follows the words');
  toggleDictation('new', b.sink);
  assert.deepEqual([b.on, dictationKey()], [false, ''], 'pressed again, it stops at once');
  await until(() => b.value === 'まず、テストを足して。ね');
  assert.equal(calls.filter((c) => c.path === '/api/voice/plan' || c.path === '/api/voice/tidy').length, 0);
  assert.equal(store.voice.phase, 'off', 'the voice layer never opens');
});

test('a slower recogniser\'s better words replace the quick ones when they arrive, unless the box was touched', async () => {
  reset();
  const calls = liveServer(['ギットハブにプッシュ'], { text: 'ギットハブにプッシュして。', pending: true }, { '/api/voice/settled': [200, { text: 'GitHubにpushして。' }] });
  feedingMic();
  const b = box();
  beginDictation('s:s1', b.sink);
  await until(() => b.value === 'ギットハブにプッシュ');
  endDictation();
  await until(() => b.value === 'GitHubにpushして。');
  assert.deepEqual(calls.find((c) => c.path === '/api/voice/settled').body, { id: calls[0].body.id });

  // Typed into meanwhile: the box is the human's again, and nothing more is written to it.
  reset();
  liveServer(['ギットハブにプッシュ'], { text: 'ギットハブにプッシュして。', pending: true }, { '/api/voice/settled': [200, { text: 'GitHubにpushして。' }] });
  feedingMic();
  const c = box();
  beginDictation('new', c.sink);
  await until(() => c.value === 'ギットハブにプッシュ');
  endDictation();
  c.value = 'ギットハブにプッシュ、あとで';
  await sleep(80);
  assert.equal(c.value, 'ギットハブにプッシュ、あとで');
});

test('dictation ends when the box is sent or goes away, when another box or the voice layer takes the microphone', async () => {
  reset();
  liveServer(['テスト'], { text: 'テスト。' });
  const m = feedingMic();
  const b = box();
  beginDictation('new', b.sink);
  await until(() => b.value === 'テスト');
  // Sent: the box is empty again. The words still on their way are not written into it.
  b.value = '';
  await until(() => !b.on);
  await sleep(40);
  assert.deepEqual([b.value, dictationKey(), m.stopped], ['', '', 1]);

  // Another box: the first stops.
  const first = box();
  const second = box();
  beginDictation('new', first.sink);
  await until(() => first.live);
  beginDictation('s:s1', second.sink);
  assert.deepEqual([first.on, second.on, dictationKey()], [false, true, 's:s1']);
  // The voice layer: dictation stops, the layer listens.
  await until(() => second.live);
  beginVoice('toggle');
  assert.deepEqual([second.on, dictationKey(), store.voice.phase], [false, '', 'listening']);
  cancelVoice();

  // The box left the screen while the microphone was still opening: it is closed again.
  const gone = box();
  beginDictation('new', gone.sink);
  gone.there = false;
  const before = m.cancelled;
  await until(() => m.cancelled > before);
  endDictation();

  // A microphone that cannot be opened is said, and the chip goes back.
  reset();
  server();
  mic({ refuse: 'NotAllowedError' });
  const shut = box();
  beginDictation('new', shut.sink);
  await until(() => !shut.on);
  assert.deepEqual(store.notices.map((x) => x.text), ['マイクを使う許可がありません']);
});

test('dictation never takes text away: a selection stays, a restart is not undone by late words, silence is said', async () => {
  // Selected text is not typed over by a voice: the words go after it.
  reset();
  liveServer(['テスト'], { text: 'テスト。' });
  feedingMic();
  const b = box('全部選んだ文', 0);
  b.end = 6;
  beginDictation('new', b.sink);
  await until(() => b.value === '全部選んだ文テスト');
  endDictation();
  await until(() => b.value === '全部選んだ文テスト。');

  // Stopped and started again at once: the better words of the first, arriving late, do not write over the second.
  reset();
  let settle = () => {};
  liveServer(['いち'], { text: 'いち。', pending: true });
  const plain = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url) === '/api/voice/settled'
    ? (await new Promise((r) => { settle = r; }), new Response(JSON.stringify({ text: '一。' }), { status: 200 }))
    : plain(url, init));
  feedingMic();
  const c = box();
  beginDictation('new', c.sink);
  await until(() => c.value === 'いち');
  endDictation();
  await until(() => c.value === 'いち。' && c.settling, 'the chip shows that better words are on their way');
  beginDictation('new', c.sink);
  assert.equal(c.settling, false);
  await until(() => c.live);
  settle();
  await sleep(40);
  assert.deepEqual([c.on, dictationKey()], [true, 'new'], 'the second goes on listening');
  assert.ok(c.value.startsWith('いち。'), 'and what the first wrote is as it was');
  endDictation();
  await sleep(40);

  // Nothing heard at all: said, as the voice layer says it.
  reset();
  liveServer([''], { text: '' });
  feedingMic();
  const q = box('書きかけ');
  beginDictation('new', q.sink);
  await until(() => q.live);
  endDictation();
  await until(() => store.notices.length === 1);
  assert.deepEqual([store.notices[0].text, q.value], ['聞き取れませんでした', '書きかけ']);

  // The recogniser's model is still to be fetched: said when the chip is pressed, not left a mystery.
  reset();
  store.state.voice = { model: { id: 'sense-voice-small', state: 'downloading', progress: 0.3 }, waiting: null };
  liveServer([''], { text: 'あとで入る。' });
  feedingMic();
  const w = box();
  beginDictation('new', w.sink);
  assert.match(store.notices[0].text, /音声認識モデルを準備しています/);
  await until(() => w.live);
  endDictation();
  await until(() => w.value === 'あとで入る。');
});

test('words are placed with a space only where Latin words would run together', () => {
  assert.deepEqual(placeWords('まず、', 'テスト', 'ね'), { value: 'まず、テストね', caret: 6 });
  assert.deepEqual(placeWords('fix', 'the tests', 'now'), { value: 'fix the tests now', caret: 13 });
  assert.deepEqual(placeWords('READMEを', 'update', ''), { value: 'READMEをupdate', caret: 13 });
  assert.deepEqual(placeWords('', '', 'x'), { value: 'x', caret: 0 });
});

test('samples are sent as 16-bit integers, clipped', () => {
  assert.deepEqual([...toPcm16([new Float32Array([0, 1, -1]), new Float32Array([2, -2, 0.5])], 6)], [0, 32767, -32768, 32767, -32768, 16383]);
});
