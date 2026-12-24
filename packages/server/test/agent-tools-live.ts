// Real agents using Orrery's own tools: Claude and Codex each make a workspace when asked to (costs a little plan usage).
//   node packages/server/test/agent-tools-live.ts [claude|codex]
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from '../src/launch.ts';

const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orrery-tools-live-')));
mkdirSync(join(dir, 'work', 'shop'), { recursive: true });
const { app, shutdown } = await launch({ port: 4900 + Math.floor(Math.random() * 80), home: join(dir, 'data') });
app.setSettings({ minFreeMemoryMB: 0, organizeReplies: false });
const projectId = app.addProject(join(dir, 'work', 'shop'));
let bad = 0;
const only = process.argv[2];
for (const [provider, approvalMode, name] of [['claude', 'auto', 'diary-app'], ['claude', 'ask', 'garden-app'], ['codex', 'auto', 'recipe-app'], ['codex', 'ask', 'music-app']] as const) {
  if (only && only !== provider) continue;
  const path = join(dir, 'work', name);
  const id = await app.startSession({ projectId, provider, approvalMode, title: name, ...(provider === 'claude' ? { model: 'haiku' } : {}), prompt: `これから作るアプリ用に、${path} を新しいワークスペースとして Orrery に追加して。ファイルはまだ作らなくていい。` });
  const asked: string[] = [];
  const until = Date.now() + 180_000;
  const s = () => app.core.state.sessions.get(id)!;
  while (Date.now() < until && !['turn_finished', 'error', 'interrupted'].includes(s().lifecycle)) {
    for (const i of app.core.state.items.values()) if (i.sessionId === id && i.status === 'pending') {
      asked.push(`${i.approval?.tool ?? i.type}`);
      await app.answer(i.id, i.approval ? { kind: 'decision', decision: 'accept' } : { kind: 'decline' });
    }
    await new Promise((ok) => setTimeout(ok, 300));
  }
  const p = [...app.core.state.projects.values()].find((x) => x.rootPath === path);
  const ok = !!p && existsSync(path);
  bad += Number(!ok);
  console.log(`${ok ? 'ok ' : 'NG '} ${provider}/${approvalMode} ${s().lifecycle} 確認: ${asked.join(', ') || 'なし'} 説明: ${p?.description ?? ''}\n    ${s().error ?? s().lastText?.replace(/\s+/g, ' ').slice(0, 200)}`);
  if (!ok) console.log(app.store.readTranscript(id, 60, {}).map((e) => `    ${e.role}: ${e.text.slice(0, 300)}`).join('\n'));
}
await shutdown({ archiveCodexThreads: true });
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
process.exit(bad ? 1 : 0);
