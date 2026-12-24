// Finding a folder for a request that fits no workspace: which folders are looked at, what is offered, and that looking
// changes nothing. Real folders in a temporary place; the helper model is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { ControlCore, MemoryEventStore } from '#core';
import { FolderSearch } from '../src/application/folder-search.ts';
import type { Runtime } from '../src/application/runtime.ts';
import { WorkFolders } from '../src/infrastructure/work-folders.ts';
import { PlaceGuesser, type FolderGuess, type FolderGuessInput } from '../../provider-shared/src/place-plan.ts';

function setup(t: { after(f: () => void): void }) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'orrery-find-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const put = (file: string, text = 'x') => { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), text); };
  put('apps/diarybox/package.json', '{"name":"x","description":"制作の記録を残すアプリ"}');
  put('apps/diarybox/README.md', '<p align="center">\n![logo](x)\n# DiaryBox\n\nあなたの制作の軌跡。\n');
  put('apps/diarybox/src/deep/package.json', '{}');
  put('apps/diarybox/node_modules/lib/package.json', '{}');
  put('school/世界史レポート/考察.txt');
  put('school/.hidden/package.json', '{}');
  put('System/driver/package.json', '{}');
  put('copy/.git', 'gitdir: elsewhere'); // a worktree of another folder
  put('mine/package.json', '{}');
  put('mine/inner/package.json', '{}');
  const core = new ControlCore({ store: new MemoryEventStore() });
  const mine = core.addProject('mine', join(home, 'mine'));
  const walker = new WorkFolders(() => [{ path: home, skip: ['system'] }]);
  let answer: ((input: FolderGuessInput) => Partial<FolderGuess> | null) | null = null;
  const asked: FolderGuessInput[] = [];
  const search = new FolderSearch({ core } as unknown as Runtime, {
    folders: walker,
    assistant: { findFolder: async (input) => { asked.push(input); if (!answer) throw new Error('not signed in'); const a = answer(input); return a && { folders: [], sure: false, make: null, ...a }; } },
    routing: { places: () => [...core.state.projects.values()].map((p) => ({ id: p.id, name: p.name, rootPath: p.rootPath, aliases: [] })), briefs: () => [] },
  });
  return { home, put, core, mine, walker, search, asked, says: (f: typeof answer) => (answer = f) };
}

test('projects and folders with files are listed, with what they say they are; not what is inside them, hidden, the system\'s or a workspace already', async (t) => {
  const w = setup(t);
  try { symlinkSync(join(w.home, 'apps'), join(w.home, 'link'), 'junction'); } catch {}
  const list = await w.walker.list([join(w.home, 'mine')]);
  assert.deepEqual(list.map((f) => [relative(w.home, f.path).replaceAll('\\', '/'), f.project]).sort(), [['apps', false], ['apps/diarybox', true], ['school', false], ['school/世界史レポート', false]]);
  const about = list.find((f) => f.project)!.about;
  assert.match(about, /制作の記録を残すアプリ.*DiaryBox.*あなたの制作の軌跡/);
  assert.deepEqual(await new WorkFolders(() => [{ path: join(w.home, 'gone'), skip: [] }]).list([]), []);
});

test('a folder named outright is found without an AI; a path is offered; neither adds anything', async (t) => {
  const w = setup(t);
  const diary = join(w.home, 'apps', 'diarybox');
  const r = await w.search.named({ text: 'diaryboxで、記録を直して' });
  assert.deepEqual([r.folder?.path, r.folder?.name, r.near], [diary, 'diarybox', []]);
  assert.equal(w.search.folderOf(r.folder!.key).path, diary);
  assert.throws(() => w.search.folderOf(diary), /古く/);
  for (const text of [`${diary}で記録を直して`, `「${diary}」の記録を直して`, `次を直して: ${diary}`]) {
    const p = await w.search.named({ text });
    assert.deepEqual([p.folder, p.near.map((f) => f.path)], [null, [diary]], text);
  }
  for (const text of [`${join(w.home, 'nothing')}で直して`, `${homedir()}で直して`, `${join(w.home, 'mine')}で直して`, '設定画面を直して']) assert.deepEqual(await w.search.named({ text }), { folder: null, near: [], only: false }, text);
  await assert.rejects(w.search.named({ text: ' ' }), /空/);
  assert.equal(w.core.state.projects.size, 1);
  assert.equal(w.asked.length, 0);
});

test('the helper picks among the folders there are; what is gone, a workspace, or no answer offers nothing', async (t) => {
  const w = setup(t);
  const diary = join(w.home, 'apps', 'diarybox');
  assert.deepEqual(await w.search.search({ text: '日記を直して' }), { folders: [], sure: false }, 'no helper');
  w.says(() => ({ folders: [join(w.home, 'gone'), join(w.home, 'mine'), diary, diary], sure: true }));
  const r = await w.search.search({ text: '日記を直して' });
  assert.deepEqual([r.folders.map((f) => f.path), r.sure], [[diary], false], 'sure of one that is gone is not sure of the next');
  w.says(() => ({ folders: [diary], sure: true }));
  assert.equal((await w.search.search({ text: '日記を直して' })).sure, true);
  assert.equal(w.asked.at(-1)!.folders[0]!.path, diary, 'projects come first');
  // Made a moment ago, and the list is kept only while the workspaces are the same.
  w.core.addProject('diarybox', diary);
  assert.deepEqual((await w.search.search({ text: '日記を直して' })).folders, []);
  assert.ok(!w.asked.at(-1)!.folders.some((f) => f.path === diary));
});

test('something new is offered as a folder to be made, where the work lies; nothing is made by looking', async (t) => {
  const w = setup(t);
  const at = join(w.home, 'apps', '読書記録');
  w.says(() => ({ sure: true, make: { parent: join(w.home, 'apps'), name: '読書記録' } }));
  const r = await w.search.search({ text: '読書記録のアプリを新しく作って' });
  assert.deepEqual([r.folders.map((f) => [f.path, f.make]), r.sure], [[[at, true]], false], 'never by itself');
  assert.deepEqual([...w.asked.at(-1)!.parents].sort(), [w.home, join(w.home, 'apps')].sort());
  assert.equal(existsSync(at), false);
  assert.equal(w.search.folderOf(r.folders[0]!.key).make, true);
  // One of that name is there: that one, as it is.
  mkdirSync(at);
  assert.deepEqual((await w.search.search({ text: '読書記録のアプリを新しく作って' })).folders.map((f) => [f.path, f.make]), [[at, undefined]]);
  for (const name of ['../x', 'a/b', 'a:b', '.git', 'con', 'x.', '']) {
    w.says(() => ({ make: { parent: join(w.home, 'apps'), name } }));
    assert.deepEqual((await w.search.search({ text: '作って' })).folders, [], name);
  }
});

test('the helper\'s answer is checked: only folders it was shown', async () => {
  const input: FolderGuessInput = { text: '日記', projects: [], folders: ['a', 'b', 'c'].map((name) => ({ path: `/x/${name}`, name, project: true, about: '' })), parents: ['/x'] };
  const ask = (answer: string | null) => new PlaceGuesser(async () => answer).findFolder(input);
  assert.deepEqual(await ask('はい\n{"folders":["f2","f9","f2","f0","/etc","f1","f3"]}\n以上 {}'), { folders: ['/x/b', '/x/a'], sure: false, make: null });
  assert.deepEqual(await ask('{"folders":["f1"],"match":"X/A","sure":true,"new":null}'), { folders: ['/x/a'], sure: true, make: null });
  for (const match of ['', '日記', 3]) assert.equal((await ask(JSON.stringify({ folders: ['f1'], match, sure: true })))!.sure, false, 'words that do not stand there');
  assert.deepEqual(await ask('{"folders":["f9","f1"],"sure":true}'), { folders: ['/x/a'], sure: false, make: null }, 'sure of what is not there');
  assert.deepEqual(await ask('{"folders":[],"sure":false,"new":{"in":"b1","name":" 新作 "}}'), { folders: [], sure: false, make: { parent: '/x', name: '新作' } });
  assert.deepEqual(await ask('{"folders":[],"new":{"in":"b7","name":"x"}}'), { folders: [], sure: false, make: null });
  for (const bad of [null, 'なし', '{"folders":3}', '{broken}']) assert.equal(await ask(bad), null);
});
