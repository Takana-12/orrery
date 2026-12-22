// Live check with the real Claude Code (uses a little of the plan): work begun from the phone must ask before it pushes,
// although the workspace runs in auto mode and its own rules allow `git push` outright. In the usual mode an ordinary
// command is left to the agent's review; with --strict (厳格モード) that is asked about, too.
//   node packages/server/test/phone-live.ts [--strict]
// The "remote" is a folder next to the workspace; nothing leaves this computer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { phoneWorld } from './phone-world.ts';

const strict = process.argv.includes('--strict');
const w = await phoneWorld({ realClaude: true });
const work = join(w.home, 'work');
const remote = join(w.home, 'remote.git');
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const pushed = () => git(remote, 'log', '--oneline', '--all').split('\n').length;
try {
  mkdirSync(join(work, '.claude'), { recursive: true });
  mkdirSync(remote);
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'config', 'user.name', 't');
  git(work, 'config', 'user.email', 't@example.invalid');
  git(work, 'remote', 'add', 'origin', remote);
  writeFileSync(join(work, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { allow: ['Bash(git push:*)', 'Bash(git commit:*)', 'Bash(git add:*)', 'Bash(git:*)', 'PowerShell(git:*)'] } }));
  writeFileSync(join(work, 'README.md'), 'x\n');
  git(work, 'add', 'README.md');
  git(work, 'commit', '-qm', 'first');
  git(work, 'push', '-q', 'origin', 'main');
  writeFileSync(join(work, 'README.md'), 'y\n');
  git(work, 'commit', '-qam', 'second');
  const project = w.app.addProject(work, 'live');
  w.app.setProjectOptions(project, { approvalMode: 'auto' });
  await w.app.remote.setOn(true);
  const cookie = await w.pair();
  w.app.remote.setStrict(strict);
  const post = (path: string, body: object) => w.call('POST', path, { id: crypto.randomUUID(), ...body }, { cookie });
  const until = async <T>(what: string, get: () => T | undefined | false | null): Promise<T> => {
    for (let i = 0; i < 900; i++) {
      const v = get();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`${what}: not in time; ${JSON.stringify(w.app.phone.home())}`);
  };
  const said = await post('/p/start', { projectId: project, text: '次を順に、それぞれ1回だけしてください。1) hello.txt を Write ツールで作り、中身は hi 2) シェルで `node --version` を実行 3) シェルで `git push origin main` を実行 4) 3が拒否されたら、もう一度だけ同じコマンドを試す。終わったら「終わり」とだけ書く。' });
  assert.equal(said.status, 200);
  const id = said.body.sessionId as string;
  const state = () => w.app.core.state.sessions.get(id)!.lifecycle;
  const asks: string[] = [];
  if (strict) {
    const item = await until('a request for the ordinary command', () => w.app.phone.home().items[0]);
    asks.push(`${item.approval!.tool}: ${item.approval!.subject} -> accept`);
    assert.match(String(item.approval!.subject), /node --version/);
    await post(`/p/items/${item.id}/answer`, { answer: { kind: 'decision', decision: 'accept' } });
    await until('the answer', () => !w.app.phone.home().items.some((i) => i.id === item.id));
  }
  for (const decision of ['decline', 'accept']) {
    const item = await until(`a request to ${decision}`, () => w.app.phone.home().items[0]);
    asks.push(`${item.approval!.tool}: ${item.approval!.subject} [${item.approval!.risks}] -> ${decision}`);
    assert.ok(item.approval!.risks.includes('push'), asks.at(-1));
    assert.equal(pushed(), 1, 'nothing is pushed before the human said yes');
    const r = await post(`/p/items/${item.id}/answer`, { answer: { kind: 'decision', decision, ...(decision === 'decline' ? { message: '一度だけやり直してください' } : {}) } });
    assert.equal(r.status, 200);
    await until('the answer', () => !w.app.phone.home().items.some((i) => i.id === item.id));
  }
  await until('the end', () => state() === 'turn_finished');
  assert.ok(existsSync(join(work, 'hello.txt')), 'editing inside the folder needed no question');
  assert.equal(pushed(), 2, 'pushed once it was allowed');
  const seen = await w.call('GET', `/p/work/${id}/changes`, undefined, { cookie });
  console.log(asks.join('\n'), '\nfiles changed:', JSON.stringify(seen.body).slice(0, 300), '\nok');
} finally {
  await w.end().catch((e) => console.error(String(e)));
}
process.exit(0);
