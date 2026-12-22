// Voice input on the server: a recording becomes text (with a stand-in recogniser), the text becomes a plan (with a
// stand-in planner), and the model that does the real recognising is fetched, checked and reported honestly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlCore, MemoryEventStore } from '#core';
import type { ModelChoice, ProviderId } from '#core';
import { Assistant } from '../src/application/assistant.ts';
import type { AssistantModel, HelperModel } from '../src/application/assistant.ts';
import { HttpError } from '../src/application/errors.ts';
import type { Runtime } from '../src/application/runtime.ts';
import { Routing } from '../src/application/routing.ts';
import { MAX_VOICE_BYTES, Voice } from '../src/application/voice.ts';
import { ChosenSpeech, DEFAULT_SPEECH_MODEL, QUICK_SPEECH_MODEL, SPEECH_MODELS, SPEECH_SAMPLE_RATE, SherpaSpeech, dropLoop, joinTranscripts, splitAtPauses, tidyTranscript } from '../src/infrastructure/speech.ts';
import { PauseCutter } from '../src/infrastructure/speech-cut.ts';
import type { Speech, SpeechModel } from '../src/infrastructure/speech.ts';
import type { VoicePlanInput, VoiceTask, VoiceTidyInput } from '../../provider-shared/src/voice-plan.ts';

const nothing = async () => null;
const base: AssistantModel = { generateTitle: nothing, readFinalReply: nothing, readCommandResult: nothing, clarifyChecks: nothing, extractPreferences: nothing, tunePreferences: nothing, routeKnowledge: nothing };

function setup(opts: { plan?: (input: VoicePlanInput) => { tasks: VoiceTask[] } | null; tidy?: (input: VoiceTidyInput) => string | null; signedIn?: Partial<Record<ProviderId, boolean | null>>; models?: (p: ProviderId) => Promise<ModelChoice[]> } = {}) {
  const events = new MemoryEventStore();
  const core = new ControlCore({ store: events } as never);
  core.start();
  const rt = { core, store: { firstRequests: () => [] }, closing: false, notify: () => {}, adapters: {} } as unknown as Runtime;
  const heard: Float32Array[] = [];
  const speech: Speech & { prepared: number; warmed: number } = {
    prepared: 0,
    warmed: 0,
    status: () => ({ id: 'test', state: 'ready', progress: 1, bytes: 1, label: 'test', error: null }),
    prepare: async () => { speech.prepared++; },
    warm: () => { speech.warmed++; },
    transcribe: async (samples) => (heard.push(samples), 'テストを足して'),
    close: () => {},
  };
  const warmed: string[] = [];
  const asked: { input: VoicePlanInput; choice: unknown }[] = [];
  const tidied: { input: VoiceTidyInput; choice: unknown }[] = [];
  const helper = (provider: ProviderId): HelperModel => ({ extractPreferences: nothing, tunePreferences: nothing, planVoice: async (input, choice) => (asked.push({ input, choice: { provider, ...choice } }), opts.plan ? opts.plan(input) : { tasks: [{ sessionId: '', projectId: input.projects[0]!.id, provider: 'claude', model: 'opus', effort: 'medium', prompt: 'やって' }] }), tidyVoice: async (input, choice) => (tidied.push({ input, choice: { provider, ...choice } }), opts.tidy ? opts.tidy(input) : input.transcript.replace('プランビ', 'プランB')), warmVoice: (kind) => void warmed.push(`${provider} ${kind}`) });
  const assistant = new Assistant(rt, base, { claude: helper('claude'), codex: helper('codex') });
  const signedIn = { claude: true, codex: true, ...opts.signedIn };
  const accounts = {
    view: () => ({ claude: { loggedIn: signedIn.claude, plan: null, loginInProgress: false, error: null }, codex: { loggedIn: signedIn.codex, plan: null, loginInProgress: false, error: null } }),
    listModels: opts.models ?? (async (p: ProviderId) => (p === 'claude' ? [{ id: 'default', label: '既定' }, { id: 'opus', label: 'Opus', efforts: ['low', 'medium'], isDefault: true }] : [{ id: 'gpt', label: 'GPT' }])),
  };
  const voice = new Voice(rt, { speech, assistant, accounts: accounts as never, routing: new Routing(rt, assistant) });
  return { core, events, voice, speech, heard, asked, tidied, warmed };
}

const pcm = (seconds: number, amplitude: number) => {
  const b = Buffer.alloc(Math.floor(seconds * SPEECH_SAMPLE_RATE) * 2);
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * amplitude * 32767), i * 2);
  return b;
};
const status = async (work: Promise<unknown>) => work.then(() => 200, (e) => (e instanceof HttpError ? e.status : -1));

test('a recording reaches the recogniser as samples; silence and slips of the key never do', async () => {
  const t = setup();
  assert.deepEqual(await t.voice.transcribe(pcm(1, 0.5)), { text: 'テストを足して' });
  assert.equal(t.heard[0]!.length, SPEECH_SAMPLE_RATE);
  assert.ok(Math.abs(Math.max(...t.heard[0]!) - 0.5) < 0.01, '16-bit samples are scaled back to -1..1');
  assert.deepEqual(await t.voice.transcribe(pcm(1, 0.001)), { text: '' }, 'a muted microphone is not sent to the model');
  assert.deepEqual(await t.voice.transcribe(pcm(0.1, 0.5)), { text: '' }, 'a tenth of a second is not a request');
  assert.equal(t.heard.length, 1);
  assert.equal(await status(t.voice.transcribe('text')), 400);
  assert.equal(await status(t.voice.transcribe(Buffer.alloc(3))), 400);
  assert.equal(await status(t.voice.transcribe(Buffer.alloc(MAX_VOICE_BYTES + 2))), 413);
});

test('a recogniser that cannot run is an answer the page can show, not a crash', async () => {
  const t = setup();
  t.speech.transcribe = async () => { throw new Error('音声認識を起動できませんでした'); };
  assert.equal(await status(t.voice.transcribe(pcm(1, 0.5))), 503);
});

test('opening the layer fetches the model if needed and loads it before the human has finished speaking', async () => {
  const t = setup();
  t.voice.prepare();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([t.speech.prepared, t.speech.warmed], [1, 1]);
  assert.equal(t.voice.view().model.state, 'ready');
});

test('the planner is shown every workspace, every signed-in agent and the human\'s own habits, and is the AI chosen in settings', async () => {
  const t = setup();
  const a = t.core.addProject('orrery', process.cwd());
  const b = t.core.addProject('ledger', tmpdir());
  const s = t.core.createSession({ projectId: b, provider: 'codex', title: '移行スクリプト' });
  t.core.setProjectOptions(a, { description: '  エージェントを並行して動かすアプリ  ' });
  t.core.setSettings({ voice: { plannerAi: { provider: 'codex', model: 'gpt', effort: 'low' } } as never });
  const r = await t.voice.plan({ text: '  テストを足して  ', lastProjectId: 'gone', usual: { [a]: { provider: 'claude', model: 'opus' }, [b]: { provider: 'gemini' }, other: { provider: 'claude' } } });
  assert.equal(r.tasks.length, 1);
  const { input, choice } = t.asked[0]!;
  assert.deepEqual(choice, { provider: 'codex', model: 'gpt', effort: 'low' });
  assert.equal(input.transcript, 'テストを足して');
  assert.deepEqual(input.projects.map((p) => [p.id, p.name, p.usual, p.recent]), [[a, 'orrery', { provider: 'claude', model: 'opus' }, []], [b, 'ledger', null, ['移行スクリプト']]]);
  assert.deepEqual(input.projects.map((p) => p.description), ['エージェントを並行して動かすアプリ', ''], 'each workspace comes with the description written in settings');
  assert.equal(input.defaultProjectId, t.core.state.sessions.get(s.id)!.projectId, 'an unknown "last workspace" falls back to the one worked in most recently');
  assert.deepEqual(input.agents.map((x) => [x.provider, x.models.map((m) => m.id)]), [['claude', ['opus']], ['codex', ['gpt']]], 'the "default" pseudo-model is not offered');
  assert.equal((await t.voice.plan({ text: 'x', lastProjectId: a })).tasks.length, 1);
  assert.equal(t.asked[1]!.input.defaultProjectId, a);
});

test('a planned piece of work has a workspace only where the words name one; otherwise it is left open, with some to pick', async () => {
  let project = '';
  const t = setup({ plan: () => ({ tasks: [{ sessionId: '', projectId: project, provider: 'claude', model: 'opus', effort: 'medium', prompt: '設定画面を直して' }] }) });
  const orrery = t.core.addProject('Orrery', process.cwd());
  const ledger = t.core.addProject('Ledger', tmpdir());
  project = ledger;
  const plan = async (text: string) => (await t.voice.plan({ text })).tasks.map((x) => [x.projectId, x.sure, x.candidates]);
  assert.deepEqual(await plan('Orreryで設定画面を直して'), [[orrery, true, []]], 'the words win over the planner');
  assert.deepEqual(await plan('設定画面を直して'), [['', false, [ledger, orrery]]], 'the planner only orders what is offered');
  assert.deepEqual(await plan('orallyで設定画面を直して'), [['', false, [orrery, ledger]]], 'a misheard name is offered first, never taken');
  assert.deepEqual(await plan('Orreryで設定を直して。あとLedgerで表を直して'), [['', false, [orrery, ledger]]], 'two places, one piece of work: asked');
  assert.deepEqual(await plan('Orreryです'), [[orrery, false, []]], 'a name alone starts nothing');
  t.core.setProjectOptions(orrery, { aliases: ['orally'] });
  assert.deepEqual(await plan('orallyで設定画面を直して'), [[orrery, true, []]]);
  assert.ok(t.asked.at(-1)!.input.words?.includes('orally→Orrery'), 'the planner spells it right, too');
});

test('of two places named, one may be answered as a reply: the other piece keeps the place that was said', async () => {
  let ids = { orrery: '', ledger: '', session: '' };
  const t = setup({ plan: () => ({ tasks: [
    { sessionId: ids.session, projectId: ids.orrery, provider: 'claude', model: 'opus', effort: '', prompt: 'それでお願い' },
    { sessionId: '', projectId: ids.ledger, provider: 'claude', model: 'opus', effort: 'medium', prompt: '表を直して' }] }) });
  const orrery = t.core.addProject('Orrery', process.cwd());
  ids = { orrery, ledger: t.core.addProject('Ledger', tmpdir()), session: t.core.createSession({ projectId: orrery, provider: 'claude', title: '設定' }).id };
  const { tasks } = await t.voice.plan({ text: 'Orreryの設定はそれでお願い。あとLedgerで表を直して' });
  assert.deepEqual(tasks.map((x) => [x.sessionId, x.projectId, x.sure]), [[ids.session, orrery, false], ['', ids.ledger, true]]);
});

test('open work is offered as something the words may answer: not what was put away or accepted', async () => {
  const t = setup();
  const p = t.core.addProject('orrery', process.cwd());
  const a = t.core.createSession({ projectId: p, provider: 'claude', title: 'READMEの更新' });
  const b = t.core.createSession({ projectId: p, provider: 'codex', title: '片付け済み' });
  const c = t.core.createSession({ projectId: p, provider: 'codex', title: '完了済み' });
  for (const s of [b, c]) t.core.sessionUpdate(s.id, { lifecycle: 'turn_finished' });
  assert.ok(t.core.setArchived(b.id, true).ok);
  assert.ok(t.core.setAccepted(c.id, true).ok);
  await t.voice.plan({ text: 'それでいい' });
  const offered = t.asked[0]!.input.sessions;
  assert.deepEqual(offered.map((s) => [s.id, s.title, s.projectId, s.provider]), [[a.id, 'READMEの更新', p, 'claude']]);
  assert.ok(offered[0]!.state, 'its state is described');
});

test('only agents that are signed in are offered; a model list that cannot be read leaves the agent usable', async () => {
  const t = setup({ signedIn: { codex: false }, models: async () => { throw new Error('offline'); } });
  t.core.addProject('orrery', process.cwd());
  await t.voice.plan({ text: 'x' });
  assert.deepEqual(t.asked[0]!.input.agents, [{ provider: 'claude', models: [] }]);
});

test('what cannot be planned is refused with a reason, before or after the planner is asked', async () => {
  const none = setup();
  assert.equal(await status(none.voice.plan({ text: 'x' })), 409, 'no workspace yet');
  const t = setup({ plan: () => null });
  t.core.addProject('orrery', process.cwd());
  assert.equal(await status(t.voice.plan({ text: '   ' })), 400);
  assert.equal(await status(t.voice.plan({ text: 'x' })), 502, 'the planner gave no usable answer');
  const empty = setup({ plan: () => ({ tasks: [] }) });
  empty.core.addProject('orrery', process.cwd());
  assert.equal(await status(empty.voice.plan({ text: 'えーと' })), 422, 'nothing was asked for');
  const out = setup({ signedIn: { claude: false, codex: false } });
  out.core.addProject('orrery', process.cwd());
  assert.equal(await status(out.voice.plan({ text: 'x' })), 409);
  assert.equal(out.asked.length, 0);
});

test('voice settings: defaults, validation, and no event when nothing changes', () => {
  const { core, events } = setup();
  assert.deepEqual(core.state.settings.voice, { plannerAi: { provider: 'claude', model: 'haiku', effort: 'low' }, confirm: true });
  core.setSettings({ voice: { recognizer: ' sense-voice-small ', words: '  Orrery \r\n\n takanaEditor\n' } as never });
  assert.deepEqual([core.state.settings.voice.recognizer, core.state.settings.voice.words], ['sense-voice-small', 'Orrery\ntakanaEditor'], 'one word a line, blank lines dropped');
  core.setSettings({ voice: { recognizer: undefined, words: '' } as never });
  assert.equal(core.state.settings.voice.recognizer, 'sense-voice-small', 'what is not in the patch stays');
  core.setSettings({ voice: { confirm: false } as never });
  assert.deepEqual(core.state.settings.voice, { plannerAi: { provider: 'claude', model: 'haiku', effort: 'low' }, confirm: false, recognizer: 'sense-voice-small', words: '' }, 'one field at a time');
  core.setSettings({ voice: { plannerAi: { provider: 'gemini', model: ' m ', effort: 'x'.repeat(99) } } as never });
  assert.deepEqual(core.state.settings.voice.plannerAi, { provider: 'claude', model: 'm', effort: 'x'.repeat(30) });
  assert.equal(core.state.settings.voice.confirm, false);
  const before = events.readAll().length;
  core.setSettings({ voice: { confirm: false } as never });
  assert.equal(events.readAll().length, before);
  core.setSettings({ voice: { confirm: true } as never });
  assert.equal(events.readAll().length, before + 1);
});

test('the transcript is written the way the language is written', () => {
  assert.equal(tidyTranscript('<|ja|><|NEUTRAL|>オーラリー の ホーム 画面 の バグ を 直 して、それ と ユニティ'), 'オーラリーのホーム画面のバグを直して、それとユニティ');
  assert.equal(tidyTranscript('Please refactor  the settings view'), 'Please refactor the settings view');
  assert.equal(tidyTranscript('README を update して pull request も'), 'READMEをupdateしてpull requestも');
  assert.equal(tidyTranscript('   '), '');
});

test('a recogniser stuck in a loop is cut back to what was said once; real repetition and subtitles in silence are told apart', () => {
  // Whisper, given 2.8 s of "Orreryの設定画面を開いて", ran on until it hit the token limit.
  assert.equal(tidyTranscript('オルリーの設定画面を開いて、オルリーの設定画面を開いて、オルリーの設定画面を開いて、オルリー'), 'オルリーの設定画面を開いて');
  assert.equal(dropLoop('テストを直して。はい、はい、はい、はい、はい、は'), 'テストを直して。はい');
  assert.equal(dropLoop('READMEを直して、READMEを直して'), 'READMEを直して', 'a long stretch twice, to the very end, is a loop');
  for (const kept of ['AとBとC', 'はいはい', 'まずテスト、次にテスト', 'ドンドン進めて', 'じゃあプランBでお願い。']) assert.equal(dropLoop(kept), kept);
  assert.equal(tidyTranscript('ご視聴ありがとうございました。'), '');
  assert.equal(tidyTranscript('Thank you for watching!'), '');
  assert.equal(tidyTranscript('ご視聴ありがとうございましたと書いて'), 'ご視聴ありがとうございましたと書いて', 'said as part of a request, it stays');
});

test('the recogniser is the one chosen in settings; an unknown choice is the default, and the other lets its memory go', async () => {
  assert.equal(DEFAULT_SPEECH_MODEL, 'sense-voice-small', 'by default what was said is read at once');
  assert.deepEqual(SPEECH_MODELS.map((m) => m.id), ['sense-voice-small', 'whisper-turbo']);
  const whisper = SPEECH_MODELS[1]!;
  const config = whisper.config('/m') as { whisper: { language: string } };
  assert.equal(config.whisper.language, '', 'the language is detected: forced to Japanese, English speech turns into nonsense');
  assert.ok(Number(whisper.streamOptions?.max_tokens_per_second) >= 15, 'quick Japanese is not cut short');
  let chosen: string | undefined;
  const root = mkdtempSync(join(tmpdir(), 'orrery-voice-'));
  const speech = new ChosenSpeech(root, () => {}, () => chosen);
  assert.equal(speech.status().id, 'sense-voice-small');
  chosen = 'whisper-turbo';
  assert.equal(speech.status().id, 'whisper-turbo');
  chosen = 'nothing-like-it';
  assert.equal(speech.status().id, 'sense-voice-small');
  assert.deepEqual(speech.choices().map((c) => [c.id, c.state, !!c.note]), [['sense-voice-small', 'missing', true], ['whisper-turbo', 'missing', true]]);
  speech.close();
});

test('a spoken reply has its English put back with the human\'s words and the work it answers; plain Japanese is not sent to an AI', async () => {
  const t = setup();
  const p = t.core.addProject('ledger', join(tmpdir(), 'ledger-app'));
  const s = t.core.createSession({ projectId: p, provider: 'claude', title: 'プランの比較' });
  t.core.setSettings({ voice: { plannerAi: { provider: 'codex', model: 'gpt', effort: 'low' }, words: 'Unity\nOrrery' } as never });
  assert.deepEqual(await t.voice.tidy({ text: ' じゃあプランビでお願い ', sessionId: s.id }), { text: 'じゃあプランBでお願い' });
  const { input, choice } = t.tidied[0]!;
  assert.deepEqual(choice, { provider: 'codex', model: 'gpt', effort: 'low' }, 'the AI chosen for voice input');
  assert.deepEqual(input.words, ['Unity', 'Orrery', 'Claude Code', 'Codex', 'ledger', 'ledger-app'], 'the human\'s own words first, then the app, its agents and the workspaces');
  assert.match(input.context, /プランの比較/);
  assert.deepEqual(await t.voice.tidy({ text: 'テストを全部実行して' }), { text: 'テストを全部実行して' });
  assert.deepEqual(await t.voice.tidy({ text: 'それで進めてください。' }), { text: 'それで進めてください。' });
  assert.equal(t.tidied.length, 2, 'no katakana and no Latin letters: nothing to put back, nothing waited for');
  assert.equal(await status(t.voice.tidy({ text: '  ' })), 400);
  const down = setup({ tidy: () => null });
  assert.deepEqual(await down.voice.tidy({ text: 'プランビで' }), { text: 'プランビで' }, 'an AI that cannot help leaves the words as heard');
});

test('the planner is given the human\'s words to spell with', async () => {
  const t = setup();
  t.core.addProject('orrery', process.cwd());
  t.core.setSettings({ voice: { words: 'Unity' } as never });
  await t.voice.plan({ text: 'オルリーの設定画面' });
  assert.deepEqual(t.asked[0]!.input.words?.slice(0, 3), ['Unity', 'Orrery', 'Claude Code']);
});

/** `seconds` of a steady tone (speech, to the cutter) or of silence, as samples. */
const tone = (seconds: number, amplitude = 0.3) => Float32Array.from({ length: Math.floor(seconds * SPEECH_SAMPLE_RATE) }, (_, i) => Math.sin(i / 8) * amplitude);
const hush = (seconds: number) => new Float32Array(Math.floor(seconds * SPEECH_SAMPLE_RATE));
const toPcm = (...pieces: Float32Array[]) => {
  const b = Buffer.alloc(pieces.reduce((n, p) => n + p.length, 0) * 2);
  let at = 0;
  for (const p of pieces) for (const v of p) b.writeInt16LE(Math.round(v * 32767), at++ * 2);
  return b;
};
const secondsOf = (samples: Float32Array) => samples.length / SPEECH_SAMPLE_RATE;
const tick = () => new Promise((r) => setImmediate(r));

test('speech is cut into the stretches between pauses as it arrives, however it is handed over', () => {
  const said = [hush(0.5), tone(2), hush(0.3), tone(1), hush(1), tone(1.5), hush(0.1)];
  const all = new Float32Array(said.reduce((n, p) => n + p.length, 0));
  said.reduce((at, p) => (all.set(p, at), at + p.length), 0);
  for (const step of [all.length, 4000, 333]) {
    const cutter = new PauseCutter(25);
    const cut: Float32Array[] = [];
    let seen = false;
    for (let at = 0; at < all.length; at += step) {
      cut.push(...cutter.feed(all.subarray(at, at + step)));
      // 4.7 s in: the first stretch is over (0.6 s of silence ended it) and nothing has been said since.
      if (!seen && step === 333 && at + step >= 4.7 * SPEECH_SAMPLE_RATE) {
        seen = true;
        assert.deepEqual([cut.length, cutter.speaking, cutter.quiet > 0.7], [1, false, true]);
      }
    }
    assert.equal(cut.length, 1, 'a breath (0.3 s) does not end a stretch; a pause (1 s) does');
    assert.ok(Math.abs(secondsOf(cut[0]!) - 3.7) < 0.1, `the silence before the first word is left out, a little is kept on each side: ${secondsOf(cut[0]!)}`);
    assert.equal(cutter.speaking, true);
    const last = cutter.end()!;
    assert.ok(Math.abs(secondsOf(last) - 1.8) < 0.1, `the last stretch: ${secondsOf(last)}`);
    assert.ok(Math.abs(cutter.peak - 0.3) < 0.01);
  }
  // A click is not words: nothing to read, and it does not hold back what follows.
  const quiet = new PauseCutter(25);
  assert.deepEqual(quiet.feed(new Float32Array([...hush(1), ...tone(0.06), ...hush(2)])), []);
  assert.deepEqual([quiet.speaking, quiet.end()], [false, null]);
  // Said without a pause for longer than the recogniser reads well: cut anyway, losing nothing.
  const long = new PauseCutter(5);
  const pieces = long.feed(tone(12));
  const rest = long.end()!;
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every((x) => secondsOf(x) <= 5));
  assert.ok(Math.abs(pieces.reduce((n, x) => n + x.length, 0) + rest.length - 12 * SPEECH_SAMPLE_RATE) <= 320);
  assert.equal(joinTranscripts(['直して。', '', 'それと', 'fix the', 'tests']), '直して、それとfix the tests');
  // A recogniser ends every stretch with a full stop, but most stretches end at a breath: the stop stays only where a
  // sentence does end, and at the very end.
  assert.equal(joinTranscripts(['今日は3つお願いがあります。', '次に。', 'Unity Runner.', 'のプレイヤーを調整して。', '最後に。', 'Read me.', 'に追記してください。']),
    '今日は3つお願いがあります。次に、Unity Runnerのプレイヤーを調整して、最後に、Read meに追記してください。');
  assert.equal(joinTranscripts(['Please update the README.', 'Then open a pull request.']), 'Please update the README. Then open a pull request.');
  assert.equal(joinTranscripts(['直して。']), '直して。', 'the last stretch keeps what the recogniser gave it');
});

test('a recording sent while it is made is read stretch by stretch: only the last is left when the human stops', async () => {
  const t = setup();
  const says = ['READMEを直して。', 'それとテストも。'];
  t.speech.transcribe = async (samples) => (t.heard.push(samples), says[t.heard.length - 1] ?? '');
  t.voice.prepare({ id: 'r1' });
  assert.deepEqual(await t.voice.hear('r1', toPcm(hush(0.3), tone(2), hush(0.4))), {});
  assert.equal(t.heard.length, 0, 'still inside the first stretch');
  await t.voice.hear('r1', toPcm(hush(0.4), tone(1)));
  assert.equal(t.heard.length, 1, 'the pause ended it: read while the human goes on');
  assert.deepEqual(await t.voice.hear('r1', toPcm(tone(0.5), hush(0.1)), true), { text: 'READMEを直して、それとテストも。' });
  assert.equal(t.heard.length, 2);
  assert.ok(Math.abs(secondsOf(t.heard[1]!) - 1.8) < 0.15, `only what was not yet read is read at the end: ${secondsOf(t.heard[1]!)}`);

  // Silence, a slip of the key, a bad name, a recording that goes on too long, a recogniser that cannot run.
  assert.deepEqual(await t.voice.hear('r2', toPcm(hush(2)), true), { text: '' });
  assert.deepEqual(await t.voice.hear('r3', toPcm(tone(0.1)), true), { text: '' });
  assert.equal(t.heard.length, 2);
  // A word too short for the cutter to call speech is still read, with all that was recorded around it.
  assert.deepEqual(await t.voice.hear('r3b', toPcm(hush(0.3), tone(0.1), hush(0.3)), true), { text: '' });
  assert.equal(t.heard.length, 3);
  assert.ok(Math.abs(secondsOf(t.heard[2]!) - 0.7) < 0.01);
  t.heard.length = 2;
  assert.equal(await status(t.voice.hear('../x', toPcm(tone(1)))), 400);
  assert.equal(await status(t.voice.hear('r4', Buffer.alloc(3))), 400);
  await t.voice.hear('r5', Buffer.alloc(MAX_VOICE_BYTES - 2));
  assert.equal(await status(t.voice.hear('r5', Buffer.alloc(4))), 413);
  t.speech.transcribe = async () => { throw new Error('音声認識を起動できませんでした'); };
  assert.equal(await status(t.voice.hear('r6', toPcm(tone(1)), true)), 503);
});

test('when the human falls silent the plan is made ahead: asked for with the same words, it is there already', async () => {
  const t = setup({ plan: (input) => ({ tasks: [{ sessionId: '', projectId: input.projects[0]!.id, provider: 'claude', model: 'opus', effort: 'medium', prompt: input.transcript }] }) });
  const p = t.core.addProject('orrery', process.cwd());
  const says = ['READMEを直して。', 'それとテストも。'];
  t.speech.transcribe = async (samples) => (t.heard.push(samples), says[t.heard.length - 1] ?? '');
  t.voice.prepare({ id: 'r1', lastProjectId: p, usual: {} });
  assert.deepEqual(t.warmed, ['claude plan'], 'the AI that reads the words is started as the human begins to speak');
  await t.voice.hear('r1', toPcm(tone(2), hush(0.7)));
  await tick();
  assert.equal(t.asked.length, 0, 'a pause is not yet the end');
  await t.voice.hear('r1', toPcm(hush(0.4)));
  await tick();
  assert.deepEqual(t.asked.map((a) => a.input.transcript), ['READMEを直して。'], 'quiet for a second: planned without being asked');
  assert.deepEqual(t.warmed, ['claude plan', 'claude plan'], 'and another helper waits, should they go on');
  // They stop there: the page's request is answered with the plan already made.
  assert.deepEqual(await t.voice.hear('r1', toPcm(hush(0.2)), true), { text: 'READMEを直して。' });
  const plan = await t.voice.plan({ text: 'READMEを直して。', lastProjectId: p, usual: {} });
  assert.equal(plan.tasks[0]!.prompt, 'READMEを直して。');
  assert.equal(t.asked.length, 1, 'the planner was asked once');
  await t.voice.plan({ text: 'READMEを直して。', lastProjectId: p, usual: {} });
  assert.equal(t.asked.length, 2, 'a plan made ahead is given out once');

  // They go on: the plan made ahead is not the answer; all that was said is planned.
  t.heard.length = 0;
  t.asked.length = 0;
  t.voice.prepare({ id: 'r2', lastProjectId: p, usual: {} });
  await t.voice.hear('r2', toPcm(tone(2), hush(1.2)));
  await tick();
  assert.equal(t.asked.length, 1);
  assert.deepEqual(await t.voice.hear('r2', toPcm(tone(1)), true), { text: 'READMEを直して、それとテストも。' });
  const both = await t.voice.plan({ text: 'READMEを直して、それとテストも。', lastProjectId: p, usual: {} });
  assert.equal(both.tasks[0]!.prompt, 'READMEを直して、それとテストも。');
  assert.equal(t.asked.length, 2);

  // A plan made ahead that failed is not kept: the page's own request asks again.
  let fail = true;
  const f = setup({ plan: () => (fail ? null : { tasks: [{ sessionId: '', projectId: 'x', provider: 'claude', model: 'opus', effort: 'medium', prompt: 'やって' }] }) });
  f.core.addProject('orrery', process.cwd());
  f.voice.prepare({ id: 'r1' });
  await f.voice.hear('r1', toPcm(tone(2), hush(1.2)));
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(f.asked.length, 1);
  fail = false;
  await f.voice.hear('r1', Buffer.alloc(0), true);
  assert.equal((await f.voice.plan({ text: 'テストを足して' })).tasks.length, 1);
  assert.equal(f.asked.length, 2);
});

test('a reply spoken on a piece of work has its English put back ahead, too', async () => {
  const t = setup();
  const p = t.core.addProject('orrery', process.cwd());
  const s = t.core.createSession({ projectId: p, provider: 'claude', title: '計画の相談' });
  t.speech.transcribe = async () => 'プランビでお願い';
  t.voice.prepare({ id: 'r1', replyTo: s.id });
  assert.deepEqual(t.warmed, ['claude tidy']);
  await t.voice.hear('r1', toPcm(tone(1.5), hush(1.2)));
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(t.tidied.length, 1);
  assert.equal(t.asked.length, 0, 'no planner reads a reply');
  assert.deepEqual(await t.voice.hear('r1', Buffer.alloc(0), true), { text: 'プランビでお願い' });
  assert.deepEqual(await t.voice.tidy({ text: 'プランビでお願い', sessionId: s.id }), { text: 'プランBでお願い' });
  assert.equal(t.tidied.length, 1, 'asked once');
});

test('the words go back to the page while they are said: the stretch being said is read again as it grows', async () => {
  const t = setup();
  // A quick recogniser that says how much it was given, and a chosen one that takes its time.
  const drafts: number[] = [];
  t.speech.draft = async (samples) => (drafts.push(secondsOf(samples)), `下書き${secondsOf(samples).toFixed(1)}。`);
  let settle: ((text: string) => void)[] = [];
  t.speech.transcribe = (samples) => (t.heard.push(samples), new Promise((r) => settle.push(r)));
  t.voice.prepare({ id: 'r1', dictate: true });

  assert.deepEqual(await t.voice.hear('r1', toPcm(hush(0.3), tone(0.3))), { live: '' }, 'a syllable is not read yet: a recogniser makes a word up from it');
  assert.deepEqual(drafts, []);
  assert.deepEqual(await t.voice.hear('r1', toPcm(tone(0.7))), { live: '下書き1.2' }, 'the full stop of words still being said is left out');
  assert.deepEqual(await t.voice.hear('r1', toPcm(tone(1))), { live: '下書き2.2' }, 'read again from its start, with what was added');
  assert.equal(t.heard.length, 0, 'the chosen recogniser reads nothing until a pause ends the stretch');

  // A pause ends the stretch: it keeps its quick words until the chosen recogniser has read it.
  const closed = await t.voice.hear('r1', toPcm(hush(0.7)));
  assert.equal(t.heard.length, 1);
  assert.match(closed.live!, /^下書き2\.[24]/);
  await tick();
  assert.equal((await t.voice.hear('r1', toPcm(hush(0.1)))).live, '下書き2.4。', 'the quick reading of the whole stretch, until the better one is there');
  settle[0]!('READMEを直します。');
  await tick();
  assert.equal((await t.voice.hear('r1', toPcm(tone(1)))).live, 'READMEを直します。下書き1.2', 'the chosen recogniser\'s words take their place; the next stretch follows');
  assert.equal(t.asked.length, 0, 'dictated words are not planned ahead');

  // The end does not wait long for the chosen recogniser: the quick words are given, the better ones afterwards.
  const end = await t.voice.hear('r1', toPcm(tone(0.5)), true, 20);
  assert.deepEqual(end, { text: 'READMEを直します。下書き1.7。', pending: true });
  assert.equal(await status(t.voice.hear('r1', toPcm(tone(1)))), 409, 'a recording that has ended takes no more');
  const better = t.voice.settled('r1');
  settle[1]!('それとテストも。');
  assert.deepEqual(await better, { text: 'READMEを直します。それとテストも。' });
  assert.equal(await status(t.voice.settled('r1')), 404, 'given once');
  assert.equal(await status(t.voice.settled('nothing')), 404);

  // Read in time, the end is simply the end; and asked without a limit, it waits as it always did.
  settle = [];
  await t.voice.hear('r2', toPcm(tone(1.5)));
  const waited = t.voice.hear('r2', Buffer.alloc(0), true, 5000);
  await tick();
  settle[0]!('プランBで。');
  assert.deepEqual(await waited, { text: 'プランBで。' });
  assert.equal(await status(t.voice.settled('r2')), 404, 'nothing is kept of a recording that was read in time');
});

test('where the chosen recogniser is the quick one, a stretch is read once; without a quick one, the page is told nothing while speaking', async () => {
  const t = setup();
  const drafts: Float32Array[] = [];
  t.speech.draft = async (samples) => (drafts.push(samples), '下書き。');
  t.speech.quick = () => true;
  t.speech.transcribe = async (samples) => (t.heard.push(samples), 'テストを足して。');
  await t.voice.hear('r1', toPcm(tone(1.5)));
  assert.equal(drafts.length, 1, 'the stretch being said');
  assert.deepEqual(await t.voice.hear('r1', toPcm(hush(0.7))), { live: '下書き' }, 'the words it had while it was said stay until it is read');
  await tick();
  assert.deepEqual(await t.voice.hear('r1', toPcm(hush(0.1))), { live: 'テストを足して。' });
  assert.deepEqual([drafts.length, t.heard.length], [1, 1], 'the ended stretch is not read a second time');
  assert.deepEqual(await t.voice.hear('r1', Buffer.alloc(0), true, 400), { text: 'テストを足して。' });

  // A quick recogniser whose model is not here yet answers null: nothing shows, nothing breaks.
  t.speech.draft = async () => null;
  t.speech.quick = () => false;
  assert.deepEqual(await t.voice.hear('r2', toPcm(tone(1.5))), { live: '' });
  assert.deepEqual(await t.voice.hear('r2', Buffer.alloc(0), true, 0), { text: 'テストを足して。' }, 'with no quick words to give, the end waits for the reading');

  const plain = setup();
  assert.deepEqual(await plain.voice.hear('r1', toPcm(tone(1.5))), {});
});

test('the quick recogniser reads while the chosen one\'s model is still on its way', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orrery-voice-'));
  const file = Buffer.from('model');
  const model = (id: string): SpeechModel => ({ id, label: id, repo: 'who/what', revision: 'abc', files: [{ name: 'm.onnx', bytes: file.length }], config: () => ({}), maxSeconds: 25, note: '' });
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  const fetched: string[] = [];
  const fetchFake = (async (url: string) => {
    fetched.push(String(url));
    if (fetched.length > 1) await held;
    return new Response(file, { status: 200 });
  }) as unknown as typeof fetch;
  let chosen = 'slow';
  const speech = new ChosenSpeech(root, () => {}, () => chosen, { models: [model(QUICK_SPEECH_MODEL), model('slow')], fetch: fetchFake });
  assert.equal(await speech.draft(new Float32Array(16000)), null, 'no quick words before its model is here, and no waiting for it');
  await speech.prepare();
  assert.equal(fetched.length, 2, 'the quick one first: a reading can be made as soon as it is here; then the chosen one');
  assert.deepEqual([speech.status().id, speech.status().state, speech.waiting()?.id, speech.waiting()?.state, speech.quick()], ['slow', 'downloading', QUICK_SPEECH_MODEL, 'ready', true]);
  release();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual([speech.status().state, speech.waiting(), speech.quick()], ['ready', null, false], 'once it has arrived the chosen one reads');
  chosen = QUICK_SPEECH_MODEL;
  assert.deepEqual([speech.waiting(), speech.quick()], [null, true]);
  speech.close();
});

test('a stretch read while it is said ends at a breath once it has run on, and a cut in mid-speech leaves no full stop', async () => {
  // Only a real pause ends a stretch by default; told to be eager, a breath does once the stretch is long enough.
  const said = [tone(3.5), hush(0.4), tone(1), hush(0.4), tone(1)];
  const calm = new PauseCutter(25);
  assert.equal(said.flatMap((p) => calm.feed(p)).length, 0);
  const eager = new PauseCutter(25, 3);
  const cut = said.flatMap((p) => eager.feed(p));
  assert.equal(cut.length, 1, 'the long stretch ends at the breath; the short one after it does not');
  assert.ok(Math.abs(secondsOf(cut[0]!) - 3.7) < 0.1);
  assert.equal(eager.midSpeech(cut[0]!), false);

  // Said without a breath for longer than is read at once: cut where it is quietest, and the words run on.
  const t = setup();
  t.speech.draft = async () => '下書き';
  const says = ['送信。', 'されるようにして。', 'テストも。'];
  t.speech.transcribe = async (samples) => (t.heard.push(samples), says[t.heard.length - 1] ?? '');
  await t.voice.hear('r1', toPcm(tone(10.5)));
  assert.equal(t.heard.length, 1, 'ten seconds without a breath');
  await t.voice.hear('r1', toPcm(tone(3), hush(0.4)));
  assert.equal(t.heard.length, 2, 'a breath ends what followed');
  assert.deepEqual(await t.voice.hear('r1', toPcm(tone(1)), true), { text: '送信されるようにして、テストも。' });
});

test('a long recording is cut at its quietest moments, losing nothing', () => {
  const rate = 100;
  const samples = new Float32Array(rate * 70).fill(0.5);
  for (let i = rate * 22; i < rate * 23; i++) samples[i] = 0; // a pause 22 s in
  const parts = splitAtPauses(samples, 25, rate);
  assert.equal(parts.reduce((n, p) => n + p.length, 0), samples.length);
  assert.ok(parts.every((p) => p.length <= 25 * rate));
  assert.ok(parts[0]!.length > 22 * rate && parts[0]!.length < 23 * rate, `the first cut falls in the pause: ${parts[0]!.length}`);
  assert.equal(splitAtPauses(new Float32Array(rate * 3), 25, rate).length, 1);
});

test('the model is downloaded once, checked against its size and hash, and a bad download is not kept', async () => {
  const good = Buffer.from('the model');
  const model = (sha256: string): SpeechModel => ({ id: 'm', label: 'M', repo: 'who/what', revision: 'abc', files: [{ name: 'model.onnx', bytes: good.length, sha256 }, { name: 'tokens.txt', bytes: 2 }], config: () => ({}), maxSeconds: 25, note: '' });
  const urls: string[] = [];
  const fetchFake = (async (url: string) => (urls.push(url), new Response(url.endsWith('tokens.txt') ? 'ab' : good))) as unknown as typeof fetch;
  const hash = createHash('sha256').update(good).digest('hex');

  const root = mkdtempSync(join(tmpdir(), 'orrery-voice-'));
  let told = 0;
  const speech = new SherpaSpeech(root, () => told++, { model: model(hash), fetch: fetchFake });
  assert.equal(speech.status().state, 'missing');
  const both = [speech.prepare(), speech.prepare()];
  assert.equal(speech.status().state, 'downloading');
  await Promise.all(both);
  assert.deepEqual(speech.status(), { id: 'm', state: 'ready', progress: 1, bytes: good.length + 2, label: 'M', error: null });
  assert.deepEqual(urls, ['https://huggingface.co/who/what/resolve/abc/model.onnx', 'https://huggingface.co/who/what/resolve/abc/tokens.txt'], 'asked for once, at the pinned revision');
  assert.equal(readFileSync(join(root, 'm', 'model.onnx'), 'utf8'), 'the model');
  assert.ok(told >= 2, 'the page is told when the download starts and ends');
  await speech.prepare();
  assert.equal(urls.length, 2, 'nothing is fetched again');

  const bad = mkdtempSync(join(tmpdir(), 'orrery-voice-'));
  const broken = new SherpaSpeech(bad, () => {}, { model: model('0'.repeat(64)), fetch: fetchFake });
  await assert.rejects(broken.prepare(), /内容が一致しません/);
  assert.equal(broken.status().state, 'failed');
  assert.deepEqual(readdirSync(join(bad, 'm')), [], 'a file that fails its check is thrown away');
  const offline = new SherpaSpeech(mkdtempSync(join(tmpdir(), 'orrery-voice-')), () => {}, { model: model(hash), fetch: (async () => new Response('', { status: 404 })) as unknown as typeof fetch });
  await assert.rejects(offline.prepare(), /HTTP 404/);
  assert.match(offline.status().error ?? '', /ダウンロードできませんでした/);
});
