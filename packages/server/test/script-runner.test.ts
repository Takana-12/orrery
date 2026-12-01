// The script runner: a real Node process, its stdout as the result, stderr and the exit code on failure, and a stop
// when it runs too long.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runScript } from '../src/infrastructure/script-runner.ts';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orrery-runner-')));
const file = (name: string, text: string) => {
  const f = join(dir, name);
  writeFileSync(f, text);
  return f;
};
const opts = { timeoutMs: 20_000, maxOutput: 1000 };

test('what a script prints is its result; it runs in the folder given, with the variables given', async () => {
  const f = file('ok.mjs', 'import { realpathSync } from "node:fs"; console.log(realpathSync(process.cwd())); console.log(process.env.MY_VAR); console.error("note");\n');
  const r = await runScript(f, dir, { MY_VAR: 'hello' }, opts);
  assert.equal(r.ok, true, r.stderr);
  assert.equal(r.exitCode, 0);
  const [cwd, v] = r.stdout.trim().split(/\r?\n/);
  assert.equal(cwd!.toLowerCase(), dir.toLowerCase());
  assert.equal(v, 'hello');
  assert.equal(r.stderr, 'note');
});

test('a failing script says why; a long output is cut; a script that runs too long is stopped', async () => {
  const bad = await runScript(file('bad.mjs', 'console.error("no token"); process.exit(3);\n'), dir, {}, opts);
  assert.deepEqual([bad.ok, bad.exitCode, bad.stderr], [false, 3, 'no token']);
  const long = await runScript(file('long.mjs', 'process.stdout.write("x".repeat(5000));\n'), dir, {}, opts);
  assert.ok(long.ok);
  assert.ok(long.stdout.startsWith('x'.repeat(1000)) && long.stdout.includes('長すぎる'));
  const slow = await runScript(file('slow.mjs', 'setTimeout(() => {}, 60_000);\n'), dir, {}, { ...opts, timeoutMs: 500 });
  assert.equal(slow.ok, false);
  assert.equal(slow.timedOut, true);
  assert.match(slow.stderr, /止めました/);
});
