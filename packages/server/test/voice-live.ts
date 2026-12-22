// Live check of voice input against the real things: the speech model (downloaded on first run, 230 MB to 1 GB, into
// .control-room/models, or VOICE_MODELS_DIR) and the real planner model (costs a little plan usage).
//   node packages/server/test/voice-live.ts [recording.wav ...]     (16 kHz mono 16-bit WAV)
//   node packages/server/test/voice-live.ts --plan "話した内容"       (planner only)
//   node packages/server/test/voice-live.ts --tidy [recording.wav ...] (each transcript, its English put back)
//   node packages/server/test/voice-live.ts --stream [recording.wav ...] (as the app does it: each recording is fed
//       in at the speed it was spoken, read and planned on the way; says how long the wait is once it has ended.
//       --linger 1.5 goes on listening to silence that long after the last word, as a human slow to let go does;
//       --abrupt ends 0.2 s after the last word, as a human quick to let go does)
//   node packages/server/test/voice-live.ts --live [recording.wav ...] (words while they are said: each recording is
//       fed in at the speed it was spoken, the way the page does it — the next piece goes when the last is answered —
//       and every change of the words is printed with how far behind the voice it came; no AI is asked)
// VOICE_MODEL picks the recogniser (an id of SPEECH_MODELS; the default otherwise).
// Runs under Electron as well (`npx electron packages/server/test/voice-live.ts ...`), which is how the app loads it.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudeAdapter } from '#provider-claude';
import { ControlCore, MemoryEventStore } from '#core';
import type { ProviderSink } from '#core';
import { Assistant } from '../src/application/assistant.ts';
import type { Runtime } from '../src/application/runtime.ts';
import { Voice } from '../src/application/voice.ts';
import { ChosenSpeech, SPEECH_SAMPLE_RATE } from '../src/infrastructure/speech.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const args = process.argv.slice(2).filter((a) => !a.endsWith('voice-live.ts'));
const planAt = args.indexOf('--plan');
const said = planAt >= 0 ? [args[planAt + 1] ?? ''] : [];
const wavs = args.filter((a) => a.toLowerCase().endsWith('.wav'));
const tidy = args.includes('--tidy');
const stream = args.includes('--stream');
const linger = args.includes('--linger') ? Number(args[args.indexOf('--linger') + 1]) || 0 : 0;
/** What the tidying is told the human says: the same kind of list the app builds (own words, the app, workspaces). */
const WORDS = ['Orrery', 'Claude Code', 'Codex', 'takanaEditor', 'UnityRunner', 'ledger'];

/** The samples of a plain PCM WAV file (16-bit mono at the recogniser's rate). */
function readWav(file: string): Float32Array {
  const b = readFileSync(file);
  let at = 12;
  let rate = 0;
  while (at + 8 <= b.length) {
    const id = b.toString('ascii', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') rate = b.readUInt32LE(at + 12);
    if (id === 'data') {
      if (rate !== SPEECH_SAMPLE_RATE) throw new Error(`${file}: ${rate} Hz（16000 Hz のWAVを渡してください）`);
      const out = new Float32Array(Math.floor(Math.min(size, b.length - at - 8) / 2));
      for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(at + 8 + i * 2) / 32768;
      return out;
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${file}: WAVではありません`);
}

let ok = true;
if (args.includes('--live')) {
  const core = new ControlCore({ store: new MemoryEventStore() } as never);
  core.start();
  const rt = { core, closing: false, notify: () => {}, adapters: {} } as unknown as Runtime;
  const speech = new ChosenSpeech(process.env.VOICE_MODELS_DIR ?? join(root, '.control-room/models'), () => {}, () => process.env.VOICE_MODEL);
  await speech.prepare();
  const voice = new Voice(rt, { speech, assistant: {} as never, accounts: {} as never, routing: {} as never });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const toPcm = (piece: Float32Array) => {
    const b = Buffer.alloc(piece.length * 2);
    for (let i = 0; i < piece.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(piece[i]! * 32767))), i * 2);
    return b;
  };
  // Load the recognisers before the clock starts, as opening the layer does.
  voice.prepare({ id: 'warm', dictate: true });
  await voice.hear('warm', toPcm(new Float32Array(SPEECH_SAMPLE_RATE).map((_, i) => Math.sin(i / 8) * 0.3)), true);
  for (const [n, file] of wavs.entries()) {
    const said = readWav(file);
    const id = `live-${n}`;
    voice.prepare({ id, dictate: true });
    console.log(`
${file} (${(said.length / SPEECH_SAMPLE_RATE).toFixed(1)} s, ${speech.status().id})`);
    const began = Date.now();
    let sent = 0;
    let shown = '';
    let turns = 0;
    let slowest = 0;
    while (sent < said.length) {
      // What the microphone has heard by now.
      const upTo = Math.min(said.length, Math.floor(((Date.now() - began) / 1000) * SPEECH_SAMPLE_RATE));
      if (upTo <= sent) { await sleep(20); continue; }
      const asked = Date.now();
      const r = await voice.hear(id, toPcm(said.subarray(sent, upTo)));
      sent = upTo;
      turns++;
      slowest = Math.max(slowest, Date.now() - asked);
      if (r.live !== undefined && r.live !== shown) {
        shown = r.live;
        console.log(`  ${((Date.now() - began) / 1000).toFixed(2)} s (said up to ${(upTo / SPEECH_SAMPLE_RATE).toFixed(2)} s, read in ${Date.now() - asked} ms): ${shown}`);
      }
      await sleep(Math.max(0, 100 - (Date.now() - asked)));
    }
    const ended = Date.now();
    const last = await voice.hear(id, Buffer.alloc(0), true, 400);
    console.log(`  end +${Date.now() - ended} ms${last.pending ? ' (quick words; better ones on their way)' : ''}: ${last.text}`);
    if (last.pending) console.log(`  settled +${((await voice.settled(id)), Date.now() - ended)} ms`);
    console.log(`  ${turns} pieces, the slowest answered in ${slowest} ms`);
    ok &&= !!last.text;
  }
  speech.close();
  process.exit(ok ? 0 : 1);
}
if (stream) {
  const sink = { processSpawned() {}, sessionUpdate() {}, transcript() {}, usage() {}, usageLimits() {}, usageBlocked() {}, saveRaw: () => '', attentionOpen: () => '', attentionAcknowledged() {}, attentionWithdrawn() {} } as unknown as ProviderSink;
  const claude = new ClaudeAdapter(sink);
  const core = new ControlCore({ store: new MemoryEventStore() } as never);
  core.start();
  const orrery = core.addProject('orrery', root);
  core.addProject('UnityRunner', join(root, 'apps'));
  core.addProject('ledger', join(root, 'docs'));
  core.setSettings({ voice: { words: WORDS.join('\n') } as never });
  const rt = { core, closing: false, notify: () => {}, adapters: {} } as unknown as Runtime;
  const speech = new ChosenSpeech(process.env.VOICE_MODELS_DIR ?? join(root, '.control-room/models'), () => {}, () => process.env.VOICE_MODEL);
  await speech.prepare();
  const assistant = new Assistant(rt, claude as never, { claude: claude as never });
  const accounts = { view: () => ({ claude: { loggedIn: true }, codex: { loggedIn: false } }), listModels: () => claude.listModels() };
  const voice = new Voice(rt, { speech, assistant, accounts: accounts as never, routing: { route: () => ({ kind: 'unknown', heard: '', near: [], candidates: [] }) } });
  await claude.listModels();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const PIECE = SPEECH_SAMPLE_RATE / 4;
  for (const [n, file] of wavs.entries()) {
    let said = readWav(file);
    if (args.includes('--abrupt')) {
      let last = said.length - 1;
      while (last > 0 && Math.abs(said[last]!) < 0.01) last--;
      said = said.subarray(0, Math.min(said.length, last + SPEECH_SAMPLE_RATE / 5));
    }
    const samples = new Float32Array(said.length + Math.floor(linger * SPEECH_SAMPLE_RATE));
    samples.set(said);
    const id = `live-${n}`;
    voice.prepare({ id, lastProjectId: orrery, usual: {} });
    const began = Date.now();
    for (let at = 0; at < samples.length; at += PIECE) {
      const piece = samples.subarray(at, at + PIECE);
      const b = Buffer.alloc(piece.length * 2);
      for (let i = 0; i < piece.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(piece[i]! * 32767))), i * 2);
      await voice.hear(id, b);
      // Kept to the clock, so the reading that goes on meanwhile is not counted as time spent speaking.
      await sleep(Math.max(0, began + ((at + piece.length) / SPEECH_SAMPLE_RATE) * 1000 - Date.now()));
    }
    const ended = Date.now();
    const { text } = await voice.hear(id, Buffer.alloc(0), true);
    const heardAt = Date.now();
    const plan = await voice.plan({ text, lastProjectId: orrery, usual: {} }).catch((e) => ({ tasks: [], error: String(e?.message ?? e) }));
    console.log(`\n${(said.length / SPEECH_SAMPLE_RATE).toFixed(1)} s of speech${linger ? ` + ${linger} s of silence` : ''} (${speech.status().id})`);
    console.log(`  heard ${heardAt - ended} ms after the end: ${text}`);
    console.log(`  planned ${Date.now() - ended} ms after the end: ${JSON.stringify(plan.tasks.map((t) => `${t.model}/${t.effort} ${t.prompt}`))}${'error' in plan ? ` ${plan.error}` : ''}`);
    ok &&= plan.tasks.length > 0;
  }
  speech.close();
  await claude.shutdown();
  process.exit(ok ? 0 : 1);
}
if (wavs.length) {
  let last = '';
  const speech = new ChosenSpeech(process.env.VOICE_MODELS_DIR ?? join(root, '.control-room/models'), () => {
    const s = speech.status();
    const line = `${s.id} ${s.state} ${Math.round(s.progress * 100)}%`;
    if (line !== last) console.log(`[model] ${(last = line)}`);
  }, () => process.env.VOICE_MODEL);
  const started = Date.now();
  await speech.prepare();
  console.log(`[model] ready in ${Date.now() - started} ms: ${JSON.stringify(speech.status())}`);
  for (const file of wavs) {
    const samples = readWav(file);
    const t = Date.now();
    const text = await speech.transcribe(samples);
    console.log(`${(samples.length / SPEECH_SAMPLE_RATE).toFixed(1)} s of speech, ${Date.now() - t} ms: ${text}`);
    said.push(text);
    ok &&= !!text;
  }
  speech.close();
}

if (tidy) {
  const sink = { processSpawned() {}, sessionUpdate() {}, transcript() {}, usage() {}, usageLimits() {}, usageBlocked() {}, saveRaw: () => '', attentionOpen: () => '', attentionAcknowledged() {}, attentionWithdrawn() {} } as unknown as ProviderSink;
  const claude = new ClaudeAdapter(sink);
  for (const transcript of said.filter(Boolean)) {
    const t = Date.now();
    const fixed = await claude.tidyVoice({ transcript, words: WORDS, context: '' });
    console.log(`[tidy] ${Date.now() - t} ms: ${transcript}  ->  ${fixed ?? '(as heard)'}`);
  }
  await claude.shutdown();
}

if (planAt >= 0 || process.env.VOICE_LIVE_PLAN === '1') {
  const sink = { processSpawned() {}, sessionUpdate() {}, transcript() {}, usage() {}, usageLimits() {}, usageBlocked() {}, saveRaw: () => '', attentionOpen: () => '', attentionAcknowledged() {}, attentionWithdrawn() {} } as unknown as ProviderSink;
  const claude = new ClaudeAdapter(sink);
  const models = (await claude.listModels()).filter((m) => m.id !== 'default').map((m) => ({ id: m.id, label: m.label, description: m.description ?? '', efforts: m.efforts ?? [], isDefault: !!m.isDefault, defaultEffort: m.defaultEffort ?? null }));
  for (const transcript of said.filter(Boolean)) {
    const t = Date.now();
    const r = await claude.planVoice({
      transcript,
      projects: [
        { id: 'p1', name: 'orrery', path: 'C:\\work\\orrery', description: 'AIエージェントを並行して動かすデスクトップアプリ', recent: ['ホーム画面の入力欄の修正', '設定画面の目次'], usual: { provider: 'claude', model: 'opus' } },
        { id: 'p2', name: 'UnityRunner', path: 'C:\\work\\unity-runner', description: 'Unity製の横スクロールアクションゲーム', recent: ['プレイヤーの二段ジャンプ', '敵のスポーン調整'], usual: null },
        { id: 'p3', name: 'ledger', path: 'C:\\work\\ledger', description: '', recent: ['SQLiteストアの移行スクリプト'], usual: { provider: 'codex', model: '' } },
      ],
      agents: [{ provider: 'claude', models }, { provider: 'codex', models: [{ id: 'gpt-codex', label: 'GPT Codex', description: 'Codex の標準モデル', efforts: ['low', 'medium', 'high'], isDefault: true, defaultEffort: 'medium' }] }],
      sessions: [],
      defaultProjectId: 'p1',
      words: WORDS,
    });
    console.log(`\n[plan] ${Date.now() - t} ms: ${transcript}`);
    console.log(JSON.stringify(r, null, 2));
    ok &&= !!r?.tasks.length;
  }
  await claude.shutdown();
}
process.exit(ok ? 0 : 1);
