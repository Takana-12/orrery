import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ControlCore, MemoryEventStore } from '#core';
import { Sessions } from '../src/application/sessions.ts';
import type { Runtime } from '../src/application/runtime.ts';
import type { AssistantModel } from '../src/application/assistant.ts';

function world() {
  const events = new MemoryEventStore();
  const core = new ControlCore({ store: events });
  core.start();
  const rt = { core, closing: false, notify: () => {} } as unknown as Runtime;
  const titles: ((title: string | null) => void)[] = [];
  const sessions = new Sessions(rt, {
    scheduler: { enqueue: () => {} }, attachmentsDir: 'attachments',
    secrets: { redact: (s: string) => s }, workspaces: {}, journal: {},
    knowledge: { heard: () => {}, preferencesFor: async () => ({ text: '', domains: [], dropped: 0 }) },
    assistant: { queue: (_job: (m: AssistantModel) => unknown, apply: (title: string | null) => void) => titles.push(apply) },
  } as never);
  const projectId = core.addProject('workspace', process.cwd());
  const start = (title?: string) => sessions.start({ projectId, provider: 'claude', prompt: 'セッション名を編集できるようにして', worktree: false, title });
  const name = (id: string) => core.state.tasks.get(core.state.sessions.get(id)!.taskId)!.title;
  return { core, events, rt, titles, sessions, start, name };
}

test('an automatic title is applied, but a human edit while generating takes priority and survives restart', async () => {
  const w = world();
  const auto = await w.start();
  w.titles[0]!('セッション名の編集');
  assert.equal(w.name(auto), 'セッション名の編集');
  const manual = await w.start();
  w.sessions.rename(manual, '  好きな  名前  ');
  w.titles[1]!('後から来た自動見出し');
  assert.equal(w.name(manual), '好きな 名前');
  const restored = new ControlCore({ store: w.events });
  assert.equal(restored.state.tasks.get(w.core.state.sessions.get(manual)!.taskId)!.title, '好きな 名前');
});

test('failed naming keeps the provisional name, explicit names skip generation, and empty edits are refused', async () => {
  const w = world();
  const id = await w.start();
  const provisional = w.name(id);
  w.titles[0]!(null);
  assert.equal(w.name(id), provisional);
  assert.throws(() => w.sessions.rename(id, '   '), { status: 400 });
  assert.equal(w.name(id), provisional);
  const explicit = await w.start('自分で指定');
  assert.equal(w.name(explicit), '自分で指定');
  assert.equal(w.titles.length, 1);
});
