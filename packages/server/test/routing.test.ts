// Where a request goes (routing), what is learnt when the human puts it right, and doing work over that was started in
// the wrong workspace (placements): the agent there is stopped first, and what changed is told, never taken back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlCore } from '#core';
import type { StartSessionRequest } from '#core';
import { HttpError } from '../src/application/errors.ts';
import { Journal } from '../src/application/journal.ts';
import { PlaceHistory } from '../src/application/place-history.ts';
import { Placements } from '../src/application/placements.ts';
import { Routing } from '../src/application/routing.ts';
import type { Runtime } from '../src/application/runtime.ts';
import { Scheduler } from '../src/application/scheduler.ts';
import { Sessions } from '../src/application/sessions.ts';
import { changesSince, folderState } from '../src/infrastructure/folder-state.ts';
import { SqliteStore } from '../src/infrastructure/sqlite-store.ts';
import type { PlaceGuess, PlaceGuessInput } from '../../provider-shared/src/place-plan.ts';
import { PlaceGuesser } from '../../provider-shared/src/place-plan.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', windowsHide: true });
const status = async (work: Promise<unknown> | (() => unknown)) => {
  try { await (typeof work === 'function' ? work() : work); return 200; } catch (e) { return e instanceof HttpError ? e.status : -1; }
};

function setup({ guess = null as PlaceGuess | null, stuck = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'orrery-route-'));
  const folder = (name: string, repo = true) => {
    const at = join(home, name);
    mkdirSync(at);
    writeFileSync(join(at, 'README.md'), 'one');
    if (repo) { git(at, 'init', '-q'); git(at, 'add', '-A'); git(at, 'commit', '-qm', 'first'); }
    return at;
  };
  const store = new SqliteStore(':memory:');
  const core = new ControlCore({ store });
  core.start();
  const started: StartSessionRequest[] = [];
  const live = new Set<string>();
  const log: string[] = [];
  const adapter = {
    isLive: (id: string) => live.has(id),
    startSession: async (req: StartSessionRequest) => { log.push(`start ${req.cwd}`); started.push(req); live.add(req.sessionId); journal.write(req.sessionId, 'user', req.shownPrompt ?? req.prompt); core.sessionUpdate(req.sessionId, { lifecycle: 'running', process: 'alive' }); },
    interrupt: async (id: string) => { log.push('interrupt'); if (!stuck) core.sessionUpdate(id, { lifecycle: 'interrupted' }); },
    stop: async (id: string) => { log.push('stop'); live.delete(id); },
  };
  const rt = { core, store, closing: false, notify: () => {}, adapters: { claude: adapter, codex: adapter } } as unknown as Runtime;
  const journal = new Journal(rt, (s) => s);
  const sessions = new Sessions(rt, {
    scheduler: new Scheduler(rt, (s) => s), journal,
    secrets: { envFor: () => ({}), redact: (s: string) => s },
    workspaces: { remove: async () => {}, reopen: async () => {} },
    assistant: { queue: () => {} },
    knowledge: { heard: () => {}, preferencesFor: async () => ({ text: '', domains: [], dropped: 0 }) },
    attachmentsDir: home,
  } as never);
  const asked: PlaceGuessInput[] = [];
  const assistant = { guessPlace: async (input: PlaceGuessInput) => (asked.push(input), guess) } as never;
  const routing = new Routing(rt, assistant);
  const placements = new Placements(rt, sessions, journal, (x) => routing.learn(x), 500);
  const add = (name: string, repo = true) => core.addProject(name, folder(name, repo));
  const said = (id: string) => store.readTranscript(id).filter((t: { role: string }) => t.role === 'system').map((t: { text: string }) => t.text).join('\n');
  return { home, core, store, rt, sessions, routing, placements, started, asked, log, add, said, again: () => new Placements(rt, sessions, journal, (x) => routing.learn(x)), done: () => { store.close(); rmSync(home, { recursive: true, force: true }); } };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

test('a named request has its place; anything else gets workspaces to pick from, by what past requests were like', async (t) => {
  const w = setup(); t.after(w.done);
  const orrery = w.add('Orrery');
  const komeshi = w.add('Komeshi');
  const school = w.add('授業課題');
  for (const [p, text] of [[orrery, '受信箱の設定画面の文字を減らして'], [orrery, '設定画面にトグルを足して'], [komeshi, '料金ページの見出しを変えて'], [school, '世界史のレポートの考察を書いて']] as const) await w.placements.start({ projectId: p, provider: 'claude', prompt: text });
  await settle();
  assert.deepEqual(w.routing.route({ text: 'Komeshiで設定画面を直して' }), { kind: 'named', projectId: komeshi, heard: 'Komeshi', alias: false, candidates: [] });
  const r = w.routing.route({ text: '設定画面のトグルが効かない' });
  assert.equal(r.kind, 'unknown');
  assert.equal(r.candidates[0], orrery);
  assert.equal(r.candidates.length, 2);
  assert.equal(w.routing.route({ text: '世界史のグラフを描いて' }).candidates[0], school);
  assert.deepEqual(w.routing.route({ text: 'Kooshiの設定画面を直して' }).candidates[0], komeshi, 'what sounds like a name goes before what looks alike');
  assert.equal(await status(() => w.routing.route({ text: ' ' })), 400);
});

test('the helper fills the last place offered and never moves the first ones; without it, past requests do', async (t) => {
  const w = setup({ guess: { projectIds: ['x'], said: 'オーラリー' } }); t.after(w.done);
  const [a, b, c] = ['Orrery', 'Komeshi', 'Tsuzuri'].map((n) => w.add(n));
  const r = await w.routing.suggest({ text: '書き出しを直して', shown: [b, 'gone'] });
  assert.equal(r.candidates[0], b);
  assert.equal(r.candidates.length, 3);
  assert.equal(r.said, 'オーラリー');
  assert.deepEqual(w.asked[0]!.projects.map((p) => p.id), [a, b, c]);
  const none = setup(); t.after(none.done);
  none.add('Orrery'); none.add('Komeshi');
  assert.equal((await none.routing.suggest({ text: '書き出しを直して' })).candidates.length, 2);
});

test('the helper\'s answer is checked: only workspaces it was given, only words that are in the request', async () => {
  const input = { text: 'orallyの画面を直して', projects: [{ id: 'a', name: 'Orrery', path: 'C:', description: '', aliases: [], recent: [] }, { id: 'b', name: 'Tsuzuri', path: 'D:', description: '', aliases: [], recent: [] }] };
  const ask = (answer: string | null) => new PlaceGuesser(async () => answer).guess(input);
  assert.deepEqual(await ask('はい {"projects":["p2","p9","p2","p1"],"said":"orally"}'), { projectIds: ['b', 'a'], said: 'orally' });
  assert.deepEqual(await ask('{"projects":["p1"],"said":"Orrery"}'), { projectIds: ['a'], said: '' });
  for (const bad of [null, 'わかりません', '{"projects":3}', '{broken}']) assert.equal(await ask(bad), null);
});

test('putting a request right teaches the misheard name once; it can be taken back, and moves when it misled', async (t) => {
  const w = setup(); t.after(w.done);
  const orrery = w.add('Orrery');
  const komeshi = w.add('Komeshi');
  const kind = (text: string) => { const r = w.routing.route({ text }); return r.kind === 'named' ? r.projectId : r.kind; };
  assert.equal(kind('orallyの画面を直して'), 'unknown');
  assert.deepEqual(w.routing.learn({ text: 'orallyの画面を直して', projectId: orrery }), { alias: 'orally' });
  assert.equal(kind('orallyの画面を直して'), orrery);
  assert.deepEqual(w.routing.learn({ text: 'orallyの画面を直して', projectId: komeshi, wrong: { projectId: orrery, heard: 'orally' } }), { alias: 'orally' });
  assert.equal(kind('orallyの画面を直して'), komeshi);
  w.routing.forget(komeshi, 'orally');
  assert.equal(kind('orallyの画面を直して'), 'unknown');
  assert.deepEqual(w.routing.learn({ text: '設定の画面を直して', projectId: orrery }), { alias: null });
  assert.deepEqual(w.routing.learn({ text: 'Orreryの画面を直して', projectId: komeshi, wrong: { projectId: orrery, heard: 'Orrery' } }), { alias: null }, 'a workspace keeps its own name');
  assert.equal(await status(() => w.sessions.setProjectOptions(komeshi, { aliases: ['orrery'] })), 409, 'another workspace\'s name is refused in settings as well');
});

test('work started in the wrong workspace is stopped there before it is done over, and what changed is told, not undone', async (t) => {
  const w = setup(); t.after(w.done);
  const a = w.add('Orrery');
  const b = w.add('Komeshi');
  writeFileSync(join(w.home, 'Orrery', 'before.txt'), 'mine'); // the human's own unfinished change
  const id = await w.placements.start({ projectId: a, provider: 'claude', prompt: '見出しを直して' }, { by: 'named', named: a, offered: [] });
  await settle();
  assert.equal(w.placements.movable(id), true);
  writeFileSync(join(w.home, 'Orrery', 'README.md'), 'two!');
  writeFileSync(join(w.home, 'Orrery', '新しい.txt'), 'x');
  w.log.length = 0;
  const r = await w.placements.move(id, b);
  await settle();
  assert.deepEqual(w.log, ['interrupt', 'stop', `start ${join(w.home, 'Komeshi')}`]);
  assert.deepEqual(r.changed, { files: ['README.md', '新しい.txt'], committed: [] });
  assert.equal(readFileSync(join(w.home, 'Orrery', 'README.md'), 'utf8'), 'two!', 'nothing is put back');
  assert.equal(w.started.at(-1)!.prompt, '見出しを直して');
  assert.match(w.said(id), /Komeshi でやり直しました[\s\S]*README\.md/);
  assert.match(w.said(r.sessionId), /Orrery で始めた作業/);
  assert.equal(w.core.state.sessions.get(id)!.archived, false, 'it stays in sight with its list');
  assert.equal(w.placements.movable(id), false);
  assert.equal(await status(w.placements.move(id, b)), 409);
  assert.deepEqual(w.store.readPlacements<{ sessionId: string; movedTo?: string }>().find((p) => p.sessionId === id)!.movedTo, r.sessionId);
});

test('work an alias sent to the wrong place takes the alias along when it is moved', async (t) => {
  const w = setup(); t.after(w.done);
  const a = w.add('Orrery');
  const b = w.add('Komeshi');
  w.core.setProjectOptions(a, { aliases: ['タオシー'] });
  const id = await w.placements.start({ projectId: a, provider: 'claude', prompt: 'タオシーの見出しを直して' }, { by: 'named', named: a, heard: 'タオシー' });
  await settle();
  assert.equal((await w.placements.move(id, b)).alias, 'タオシー');
  assert.deepEqual([w.core.state.projects.get(a)!.aliases, w.core.state.projects.get(b)!.aliases], [[], ['タオシー']]);
});

test('nothing changed: the first work is put away; a folder git does not know is said to be unknown', async (t) => {
  const w = setup(); t.after(w.done);
  const a = w.add('Orrery');
  const b = w.add('Komeshi');
  const plain = w.add('plain', false);
  const id = await w.placements.start({ projectId: a, provider: 'claude', prompt: 'x', planMode: true }, { by: 'asked' });
  await settle();
  const r = await w.placements.move(id, b);
  await settle();
  assert.deepEqual(r.changed, { files: [], committed: [] });
  assert.equal(w.core.state.sessions.get(id)!.archived, true);
  assert.equal(w.started.at(-1)!.planMode, true, 'work that was only to plan still only plans');
  const p = await w.placements.start({ projectId: plain, provider: 'claude', prompt: 'x' }, { by: 'named' });
  await settle();
  const q = await w.placements.move(p, b);
  assert.equal(q.changed, null);
  assert.match(w.said(p), /分かりません/);
  assert.equal(w.core.state.sessions.get(p)!.archived, false);
});

test('chosen by hand is never offered to be moved; an agent that will not stop is not joined by a second one', async (t) => {
  const w = setup({ stuck: true }); t.after(w.done);
  const a = w.add('Orrery');
  const b = w.add('Komeshi');
  const manual = await w.placements.start({ projectId: a, provider: 'claude', prompt: 'x' }, { by: 'nonsense' });
  assert.equal(w.placements.movable(manual), false);
  assert.equal(await status(w.placements.move(manual, b)), 409);
  const id = await w.placements.start({ projectId: a, provider: 'claude', prompt: 'x' }, { by: 'named' });
  await settle();
  const n = w.started.length;
  assert.equal(await status(w.placements.move(id, a)), 400);
  assert.equal(await status(w.placements.move(id, b)), 409);
  assert.equal(w.started.length, n);
  assert.equal(w.again().movable(id), true, 'known after a restart, and can be tried again');
});

test('changes are told by content and by commit, also for repositories inside the folder', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'orrery-folder-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(await folderState(home), null);
  for (const n of ['web', 'app']) { mkdirSync(join(home, n)); git(join(home, n), 'init', '-q'); writeFileSync(join(home, n, 'a.txt'), '1'); git(join(home, n), 'add', '-A'); git(join(home, n), 'commit', '-qm', 'x'); }
  const before = (await folderState(home))!;
  assert.equal(before.length, 2);
  writeFileSync(join(home, 'web', 'a.txt'), '22');
  git(join(home, 'app'), 'commit', '-qm', 'more', '--allow-empty');
  const c = changesSince(before, (await folderState(home))!);
  assert.deepEqual(c, { files: [join(home, 'web', 'a.txt')], committed: [join(home, 'app')] });
});

test('past requests: the workspace used last counts for a little, less with every hour', () => {
  const h = new PlaceHistory();
  h.add('a', '設定画面を直して', 1000);
  h.add('b', '字幕を付けて', 2000);
  assert.deepEqual(h.rank('設定画面の色', ['a', 'b'], 2000)[0], 'a');
  assert.deepEqual(h.rank('zzz', ['a', 'b'], 2000)[0], 'b');
  assert.deepEqual(h.rank('字幕', ['a', 'b', 'c'], 2000, ['c'])[0], 'c', 'its name appears in the text');
});
