import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GuardLevel } from '#core';
import { guardHook } from '../src/index.ts';
import { insideFolders } from '../src/inside.ts';

const decision = async (hook: ReturnType<typeof guardHook>, tool_name: string, tool_input: unknown, cwd?: string) =>
  ((await hook({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd })) as { hookSpecificOutput?: { permissionDecision: string } }).hookSpecificOutput?.permissionDecision ?? null;

test('the hook asks only while the work is guarded, and is asked again at every call', async () => {
  let on: GuardLevel | null = null;
  const hook = guardHook(() => on, [process.cwd()]);
  assert.equal(await decision(hook, 'Bash', { command: 'rm x' }), null);
  on = 'strict'; // turned on while the work runs
  assert.equal(await decision(hook, 'Bash', { command: 'rm x' }), 'ask');
  assert.equal(await decision(hook, 'Bash', { command: 'git status' }), null, 'reading is left to the usual rules');
  assert.equal(await decision(hook, 'Write', { file_path: 'new/deep/file.ts' }, process.cwd()), null);
  assert.equal(await decision(hook, 'Write', { file_path: join(tmpdir(), 'x.ts') }), 'ask');
  assert.equal(await decision(hook, 'Bash', null), 'ask');
});

test('a call that cannot be judged is asked about', async () => {
  const hook = guardHook(() => 'strict', [process.cwd()]);
  assert.equal(await decision(hook, 'Write', { file_path: 'a\0b' }), 'ask');
  assert.equal(await decision(guardHook(() => 'risky', [process.cwd()]), 'Bash', null), 'ask');
});

test('the lighter level leaves everything but deletions, pushes, deploys and sending to the usual rules', async () => {
  const hook = guardHook(() => 'risky', [process.cwd()]);
  assert.equal(await decision(hook, 'Bash', { command: 'npm test' }), null);
  assert.equal(await decision(hook, 'Write', { file_path: join(tmpdir(), 'x.ts') }), null);
  assert.equal(await decision(hook, 'Bash', { command: 'npm test && git push' }), 'ask');
  assert.equal(await decision(hook, 'mcp__gmail__send_message', {}), 'ask');
});

test('inside means really inside: links, .. and folders that only start the same are followed out', () => {
  const top = mkdtempSync(join(tmpdir(), 'orrery-guard-'));
  try {
    const [work, other] = [join(top, 'work'), join(top, 'work-other')];
    mkdirSync(join(work, '.git'), { recursive: true });
    mkdirSync(other);
    writeFileSync(join(work, 'a.txt'), '');
    symlinkSync(other, join(work, 'out'), 'junction');
    symlinkSync(join(work, '.git'), join(work, 'notgit'), 'junction');
    assert.equal(insideFolders(join(work, 'a.txt'), [work]), true);
    assert.equal(insideFolders('sub/new.txt', [work], work), true);
    assert.equal(insideFolders(join(work, '..', 'x.txt'), [work]), false);
    assert.equal(insideFolders(join(other, 'x.txt'), [work]), false);
    assert.equal(insideFolders(join(work, 'out', 'x.txt'), [work]), false, 'through a link out');
    assert.equal(insideFolders(join(work, 'notgit', 'config'), [work]), false, 'through a link into .git');
    assert.equal(insideFolders(join(work, '.git', 'config'), [work]), false);
    assert.equal(insideFolders(join(other, 'x.txt'), [work, other]), true, 'another folder the work may edit');
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
