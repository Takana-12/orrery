// Where a command the agent asked for runs: the folder it was written for, not merely the work's folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseCommandDir, fitsIn, leadingCd, lead, mentionsIn } from '../src/application/command-dir.ts';

/** root/ (no package.json), apps/web (dev script), apps/api (test script), scripts/build.py, backend/ (pyproject). */
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'cmd-dir-'));
  const pkg = (dir: string, scripts: Record<string, string>) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ scripts }));
  };
  pkg('apps/web', { dev: 'vite', build: 'vite build' });
  pkg('apps/api', { test: 'node --test' });
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'scripts', 'build.py'), '');
  mkdirSync(join(root, 'backend'));
  writeFileSync(join(root, 'backend', 'pyproject.toml'), '');
  mkdirSync(join(root, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'x', 'package.json'), JSON.stringify({ scripts: { dev: 'x' } }));
  return { root, at: (p: string) => join(root, p), done: () => rmSync(root, { recursive: true, force: true }) };
}

test('a leading cd decides the folder, and the rest is what runs', () => {
  const r = repo();
  try {
    assert.deepEqual(leadingCd('cd apps/web && npm run dev'), { dir: 'apps/web', rest: 'npm run dev' });
    assert.deepEqual(leadingCd('cd "my app"; npm i'), { dir: 'my app', rest: 'npm i' });
    assert.equal(leadingCd('npm run dev'), null);
    const c = chooseCommandDir({ command: 'cd apps/web && npm run dev', roots: [r.root] });
    assert.equal(c.dir, r.at('apps/web'));
    assert.equal(c.run, 'npm run dev');
    assert.equal(c.label, 'apps/web');
  } finally {
    r.done();
  }
});

test('what the agent wrote before the command says where: "`apps/web` で" and a cd line', () => {
  const r = repo();
  try {
    const a = chooseCommandDir({ command: 'npm run build', roots: [r.root], before: '最後に、`apps/web` で次を実行してください。\n\n' });
    assert.equal(a.dir, r.at('apps/web'));
    assert.match(a.why, /直前/);
    const b = chooseCommandDir({ command: 'pytest', roots: [r.root], before: '```\ncd backend\n' });
    assert.equal(b.dir, r.at('backend'));
    const c = chooseCommandDir({ command: 'npm test', roots: [r.root], before: 'Run this in apps/api:\n' });
    assert.equal(c.dir, r.at('apps/api'));
  } finally {
    r.done();
  }
});

test('the folder the reading of the reply attached wins over the work folder', () => {
  const r = repo();
  try {
    const c = chooseCommandDir({ command: 'git status', roots: [r.root], hint: 'backend' });
    assert.equal(c.dir, r.at('backend'));
    // A hint that is not a folder here is ignored.
    assert.equal(chooseCommandDir({ command: 'git status', roots: [r.root], hint: 'nowhere/at/all' }).dir, r.root);
  } finally {
    r.done();
  }
});

test('without a word on it, a command that does not belong in the work folder goes where it fits', () => {
  const r = repo();
  try {
    // Only apps/web has a dev script (node_modules is never searched).
    const a = chooseCommandDir({ command: 'npm run dev', roots: [r.root] });
    assert.equal(a.dir, r.at('apps/web'));
    assert.match(a.why, /合うフォルダ/);
    assert.equal(a.ask, true, 'a guess is asked about even when the question is turned off');
    // A file the command names is not enough to move it somewhere else on a guess.
    assert.equal(chooseCommandDir({ command: 'python scripts/build.py', roots: [r.root] }).dir, r.root);
    assert.equal(chooseCommandDir({ command: 'python build.py', roots: [r.root] }).dir, r.root);
    // A folder merely named (not "で") is used only when the command fits there.
    const b = chooseCommandDir({ command: 'npm test', roots: [r.root], before: '`apps/web` と `apps/api` を直しました。' });
    assert.equal(b.dir, r.at('apps/api'));
  } finally {
    r.done();
  }
});

test('a command that says nothing about where stays in the work folder; several equal fits are offered, not guessed', () => {
  const r = repo();
  try {
    assert.equal(chooseCommandDir({ command: 'gh pr merge 12 --squash', roots: [r.root] }).dir, r.root);
    assert.equal(chooseCommandDir({ command: 'git push', roots: [r.root], before: '`apps/web` を直しました。' }).dir, r.root);
    const c = chooseCommandDir({ command: 'npm install', roots: [r.root] });
    assert.equal(c.dir, r.root);
    assert.match(c.why, /複数/);
    assert.deepEqual(c.options.map((o) => o.label).sort(), ['apps/api', 'apps/web', '作業フォルダ']);
  } finally {
    r.done();
  }
});

test('another workspace of the work is where a command goes when it fits there and not here', () => {
  const r = repo();
  const other = repo();
  try {
    writeFileSync(other.at('package.json'), JSON.stringify({ scripts: { lint: 'eslint' } }));
    const c = chooseCommandDir({ command: 'npm run lint', roots: [r.root, other.root] });
    assert.equal(c.dir, other.root);
  } finally {
    r.done();
    other.done();
  }
});

test('fitsIn reads npm, pnpm and folder markers', () => {
  const r = repo();
  try {
    assert.equal(fitsIn('npm run dev', r.at('apps/web')), true);
    assert.equal(fitsIn('npm run dev', r.at('apps/api')), false);
    assert.equal(fitsIn('pnpm dev', r.at('apps/web')), true);
    assert.equal(fitsIn('pnpm --filter web dev', r.root), null);
    assert.equal(fitsIn('npm i -g typescript', r.root), null);
    assert.equal(fitsIn('npx create-vite@latest', r.root), null);
    assert.equal(fitsIn('uv sync', r.at('backend')), true);
    assert.equal(fitsIn('cargo build', r.root), false);
    assert.equal(fitsIn('git status', r.root), null);
    assert.equal(fitsIn('NODE_ENV=production npm run build', r.at('apps/web')), true);
  } finally {
    r.done();
  }
});

test('mentions and the lead before a command', () => {
  const r = repo();
  try {
    const m = mentionsIn('`apps/web` で実行し、次に cd backend してから', [r.root]);
    assert.deepEqual(m.map((x) => [x.dir, x.strong]), [[r.at('apps/web'), true], [r.at('backend'), true]]);
    assert.equal(lead('# A\ncd x\n# B\n`apps/web` で `npm run dev`', 'npm run dev'), '# B\n`apps/web` で `');
  } finally {
    r.done();
  }
});

test('a cd goes on from the cd before it, and never leads out of the work folders', () => {
  const r = repo();
  try {
    const c = chooseCommandDir({ command: 'npm test', roots: [r.root], before: '```\ncd apps/web\nnpm run build\ncd ../api\n' });
    assert.equal(c.dir, r.at('apps/api'));
    // A leading cd whose folder is not there: the command runs as written (its cd fails), never the rest elsewhere.
    for (const command of ['cd .. && npm run dev', 'cd build && rm -rf *', 'cd app/web && npm test']) {
      const d = chooseCommandDir({ command, roots: [r.root] });
      assert.equal(d.dir, r.root, command);
      assert.equal(d.run, command, command);
    }
  } finally {
    r.done();
  }
});

const FENCE = '```';

test('a folder merely named is not where to run; a cd for another command or an earlier block does not carry over', () => {
  const r = repo();
  try {
    mkdirSync(r.at('src/lib'), { recursive: true });
    writeFileSync(r.at('package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    const at = (command: string, before: string) => chooseCommandDir({ command, roots: [r.root], before }).dir;
    assert.equal(at('npm test', 'I fixed the bug in `src/lib`. Run the tests: `'), r.root);
    assert.equal(at('npm test', '`src/lib` で定義されている関数を直しました。確認は `'), r.root);
    assert.equal(at('npm test', 'Updated the handler under src/lib. Then run `'), r.root);
    assert.equal(at('git add apps/web/package.json', 'Changes are in `apps/web`. Commit with `'), r.root);
    assert.equal(at('npm test', 'まず `cd apps/web && npm run build` を実行。次にリポジトリのルートで `'), r.root);
    assert.equal(at('npm test', `${FENCE}\ncd apps/web\nnpm run dev\n${FENCE}\nThen, back in the repo root, run \``), r.root);
    assert.equal(at('npm test', `${FENCE}\ncd apps/api\nnpm i\n${FENCE}\nそのあと \``), r.root);
    // Said as where to run, it still wins.
    assert.equal(at('npm run dev', 'Run this in `apps/web`: `'), r.at('apps/web'));
    assert.equal(at('npm run dev', '`apps/web` で次を実行してください。\n\n`'), r.at('apps/web'));
    // ... unless the command cannot run there at all.
    assert.equal(at('npm run dev', '`apps/api` で次を実行してください。\n\n`'), r.at('apps/web'));
  } finally {
    r.done();
  }
});

test('a command that deletes is never moved on a guess, and folders outside the work are not taken from the text', () => {
  const r = repo();
  try {
    mkdirSync(r.at('apps/web/dist'));
    assert.equal(chooseCommandDir({ command: 'rm -rf dist/', roots: [r.root] }).dir, r.root);
    assert.equal(chooseCommandDir({ command: 'rm -rf dist/', roots: [r.root], before: '`apps/web` を直しました。' }).dir, r.root);
    assert.equal(chooseCommandDir({ command: 'git status', roots: [r.root], before: `${FENCE}\ncd ~\n` }).dir, r.root);
  } finally {
    r.done();
  }
});

test('the same command twice in a reply: each runs where it was written', () => {
  const r = repo();
  try {
    const text = `${FENCE}\ncd apps/web\nnpm install\ncd ../api\nnpm install\n${FENCE}`;
    assert.equal(chooseCommandDir({ command: 'npm install', roots: [r.root], before: lead(text, 'npm install', 0) }).dir, r.at('apps/web'));
    assert.equal(chooseCommandDir({ command: 'npm install', roots: [r.root], before: lead(text, 'npm install', 1) }).dir, r.at('apps/api'));
  } finally {
    r.done();
  }
});
