// A step's command run from Orrery: its output is read, and the human's list says what is left.
import { resolve } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ControlCore, MemoryEventStore } from '#core';
import { Assistant } from '../src/application/assistant.ts';
import type { CommandReading } from '../src/application/assistant.ts';
import type { Runtime } from '../src/application/runtime.ts';
import { Sessions } from '../src/application/sessions.ts';

function setup(reading: CommandReading | null) {
  const core = new ControlCore({ store: new MemoryEventStore() } as never);
  core.start();
  const rt = { core, closing: false, notify: () => {}, store: { agentWrote: () => false }, adapters: {} } as unknown as Runtime;
  const seen: { output: string; laterSteps: string[] }[] = [];
  const assistant = new Assistant(rt, {
    generateTitle: async () => null,
    readFinalReply: async () => null,
    clarifyChecks: async () => null,
    extractPreferences: async () => null,
    routeKnowledge: async () => null,
    tunePreferences: async () => null,
    readCommandResult: async (x) => (seen.push({ output: x.output, laterSteps: x.laterSteps }), reading),
  });
  const accepted: string[] = [];
  const sessions = new Sessions(rt, { secrets: { redact: (x: string) => x, envFor: () => ({}) }, journal: { write: () => {} }, assistant } as never);
  (sessions as unknown as { setAccepted: (id: string) => Promise<void> }).setAccepted = async (id) => void accepted.push(id);
  const projectId = core.addProject('p', process.cwd());
  const s = core.createSession({ projectId, provider: 'claude', title: 't' });
  core.sessionUpdate(s.id, { process: 'alive', lifecycle: 'running' });
  core.sessionUpdate(s.id, { lifecycle: 'turn_finished', lastText: 'x' });
  const steps = () => core.state.tasks.get(s.taskId)!.humanSteps!;
  return { core, sessions, id: s.id, steps, seen, accepted };
}

test('a command that ran but left work: the step is replaced by what is left, and nothing is put away', async () => {
  const t = setup({ done: false, note: '承認が必要', steps: [{ title: 'ターミナルで承認する', detail: null, command: null, after: null }] });
  t.core.setHumanSteps(t.id, [{ title: '本番へ出す', detail: null, command: 'node -e "console.log(42)"' }, { title: '確認する', detail: null, command: null }]);
  const r = await t.sessions.runForHuman(t.id, 'node -e "console.log(42)"', 'run-abc123');
  assert.equal(r.ok, true);
  assert.match(t.seen[0]!.output, /42/, 'the model read the real output');
  assert.deepEqual(t.seen[0]!.laterSteps, ['確認する']);
  assert.deepEqual(r.step, { done: false, note: '承認が必要', completed: false });
  assert.deepEqual(t.steps().map((x) => x.title), ['ターミナルで承認する', '確認する']);
  assert.equal(t.steps()[0]!.run!.phase, 'settled');
  assert.deepEqual(t.accepted, []);
});

test('what replaces the action the checks need first is still needed first', async () => {
  const t = setup({ done: false, note: 'ポートが使用中', steps: [{ title: '使用中のサーバーを止める', detail: null, command: null, after: null }] });
  const check = { update: 'rebuild' as const, how: null, command: 'node -e "1"' };
  t.core.setHumanSteps(t.id, [{ title: 'アプリを更新する', detail: null, command: 'node -e "1"', prep: true }, { title: '見る', detail: null, command: null, check }]);
  await t.sessions.runForHuman(t.id, 'node -e "1"', 'run-prep01');
  assert.deepEqual(t.steps().map((x) => [x.title, !!x.prep]), [['使用中のサーバーを止める', true], ['見る', false]]);
});

test('the last step done by its command finishes the work; without the model, the exit code decides', async () => {
  const t = setup(null);
  t.core.setHumanSteps(t.id, [{ title: 'run', detail: null, command: 'node -e "0"' }]);
  const r = await t.sessions.runForHuman(t.id, 'node -e "0"');
  assert.equal(r.step!.done, true);
  assert.equal(r.step!.completed, true);
  assert.deepEqual(t.accepted, [t.id]);
});

test('two steps with the same command each run in their own folder: the one clicked, not the first', async () => {
  const t = setup({ done: true, note: null, steps: [] });
  const cmd = 'node -e "console.log(process.cwd())"';
  t.core.setHumanSteps(t.id, [{ title: 'core', detail: null, command: cmd, dir: 'packages/core' }, { title: 'server', detail: null, command: cmd, dir: 'packages/server' }]);
  const r = await t.sessions.runForHuman(t.id, cmd, 'run-second', undefined, { index: 1 });
  assert.match(r.output, /packages[\\/]server\s*$/);
  assert.equal(t.steps()[1]!.done, true);
  assert.equal(t.steps()[0]!.done, false);
  assert.match(t.steps()[1]!.run!.dir!, /packages[\\/]server$/);
  // A folder outside the work's folders cannot be picked.
  await assert.rejects(t.sessions.runForHuman(t.id, cmd, 'run-out', resolve(process.cwd(), '..'), { index: 0 }), /作業のフォルダの中/);
});
