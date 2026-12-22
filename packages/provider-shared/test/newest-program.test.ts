// 新しいモデルは、新しい版のプログラムしか知らない。PC にある公式の版のうち、いちばん新しいものを選ぶ。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NewestProgram, compareVersions } from '../src/newest-program.ts';

test('versions compare as numbers; a preview is older than its release', () => {
  const sorted = ['2.1.9', '2.1.99 (Claude Code)', '2.1.354 (Claude Code)', 'codex-cli 2.2.0-alpha.5', '2.2.0-alpha.5.1', '2.2.0-alpha.12', '2.2.0'];
  assert.deepEqual([...sorted].reverse().sort(compareVersions), sorted);
  assert.ok(compareVersions('not a version', '0.0.1') < 0);
});

test('the newest copy that runs is chosen, and an app updating itself is noticed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'newest-'));
  try {
    const at = (name: string, says?: string) => { const p = join(dir, name); if (says !== undefined) writeFileSync(p, says); return p; };
    const said: Record<string, string> = {};
    let ran = 0;
    const paths: (string | null)[] = [at('own', 'a'), null, at('gone'), at('broken', 'b'), at('app', 'c'), at('next-major', 'd')];
    said[paths[0]!] = '2.1.330 (Claude Code)';
    said[paths[4]!] = '2.1.354 (Claude Code)';
    said[paths[5]!] = '3.0.0 (Claude Code)';
    const finder = new NewestProgram({
      candidates: async () => paths,
      accepts: (v) => v.startsWith('2.'),
      version: async (p) => { ran++; if (!said[p]) throw new Error('does not run'); return said[p]!; },
    });
    assert.equal(finder.current, null, 'not looked yet: nobody waits');
    assert.equal(await finder.find(), paths[4]);
    assert.equal(finder.current, paths[4]);
    const first = ran;
    assert.equal(await finder.look(), paths[4]);
    assert.equal(ran, first, 'a file that did not change is not started again to ask');
    const newer = at('app-2', 'e');
    said[newer] = '2.1.360 (Claude Code)';
    paths.push(newer);
    assert.equal(await finder.find(), paths[4], 'kept for a while');
    assert.equal(await finder.look(), newer);
    rmSync(newer);
    assert.equal(await finder.find(), paths[4], 'the chosen copy was removed: another is chosen at once');
    assert.equal(await new NewestProgram({ candidates: async () => [null, at('gone')] }).find(), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
