import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refusal } from '../src/isolated.ts';
import { findInCode } from '../../server/src/infrastructure/code-quotes.ts';
import { plain } from '../../provider-shared/src/council.ts';

test('only reading, only inside the one folder, also through links and patterns', () => {
  const base = mkdtempSync(join(tmpdir(), 'orrery-iso-'));
  try {
    const root = join(base, 'code');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(base, 'code-later'));
    writeFileSync(join(root, 'src/a.ts'), 'x');
    writeFileSync(join(base, 'secret.txt'), 's');
    symlinkSync(base, join(root, 'out'), 'junction');
    const ok = (tool: string, input: object) => assert.equal(refusal(root, tool, input as never), null, JSON.stringify(input));
    const no = (tool: string, input: object, r: string | null = root) => assert.ok(refusal(r, tool, input as never), JSON.stringify(input));
    ok('Read', { file_path: join(root, 'src/a.ts') });
    ok('Read', { file_path: 'src/a.ts' });
    ok('Grep', { pattern: '../x', glob: '*.ts' }); // a pattern to look for is not a place
    ok('Glob', { pattern: '**/*.ts' });
    ok('StructuredOutput', {});
    no('Read', { file_path: join(base, 'secret.txt') });
    no('Read', { file_path: '../secret.txt' });
    no('Read', { file_path: 'out/secret.txt' });
    no('Read', { file_path: join(base, 'code-later', 'x') });
    no('Grep', { pattern: 'x', path: '..' });
    no('Glob', { pattern: '../*' });
    no('Glob', { pattern: 'C:/Users/**' });
    for (const tool of ['Bash', 'Write', 'Edit', 'WebFetch', 'Agent']) no(tool, {});
    no('Read', { file_path: 'src/a.ts' }, null);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a quotation is looked for in the code, but not in what is not the code', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orrery-quote-'));
  try {
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'a.ts'), 'const answer =\n  42;');
    writeFileSync(join(root, 'node_modules/b.ts'), 'const other = 43;');
    const find = findInCode(root);
    assert.equal(await find(plain('const answer = 42;')), true);
    assert.equal(await find(plain('const other = 43;')), false);
    assert.equal(await findInCode(null)('x'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
