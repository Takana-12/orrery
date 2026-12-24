// Where a request belongs, read from its own words. What must never happen: a workspace that is only mentioned, or
// guessed, taken for the one the work goes to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ControlCore, MemoryEventStore, aliasToLearn, cleanAliases, readFolder, readPlace, soundsLike } from '#core';
import type { Place } from '#core';

const P = (id: string, name: string, rootPath: string, aliases: string[] = [], inside: string[] = []): Place => ({ id, name, rootPath, aliases, inside });
const PLACES = [
  P('orrery', 'Orrery（エディタ）', 'C:\\dev\\takanaEditor'),
  P('komeshi', '株式会社Komeshi', 'C:\\dev\\komeshi'),
  P('tsuzuri', 'Tsuzuri（動画）', 'C:\\dev\\myVideoEditor'),
  P('hanavi', 'hanavi', 'C:\\dev\\hanavi'),
  P('report', 'レポート', 'C:\\school\\workspace'),
  P('aoba', '青葉IT局', 'C:\\dev\\aobaFes', [], ['aobafes_web', 'web']),
  P('school', '授業課題', 'C:\\school'),
];
const read = (t: string, places = PLACES) => readPlace(t, places);
const named = (t: string) => { const r = read(t); return r.kind === 'named' ? r.projectId : r.kind; };

test('a request that begins by naming a workspace belongs there, however the name is written', () => {
  for (const [t, id] of [
    ['Orreryで、設定画面の文字を減らして', 'orrery'], ['orreryの音声認識が遅い', 'orrery'], ['ＯＲＲＥＲＹについて調べて', 'orrery'],
    ['えーと、Komeshiの料金ページを直して', 'komeshi'], ['Komeshi: ロゴを差し替え', 'komeshi'], ['株式会社Komeshiで請求書を作って', 'komeshi'],
    ['hanavi 経歴を更新', 'hanavi'], ['今のhanaviには、コア体験がない', 'hanavi'], ['my video editorで書き出しを直して', 'tsuzuri'],
    ['aobafes_webのリポジトリに追加して', 'aoba'], ['レポートのA-3について直して', 'report'], ['「Tsuzuri」で字幕を付けて', 'tsuzuri'],
    ['Orreryでは送信ボタンが消える', 'orrery'], ['Orreryフォルダ内のREADMEを直して', 'orrery'],
  ] as const) assert.equal(named(t), id, t);
});

test('a workspace only mentioned, compared with, or used as a source is not where the work goes', () => {
  for (const t of [
    'こだわりを保存できるようにして。tsuzuriなどを参考にして', 'Tsuzuriみたいにこだわりを保存して', 'Tsuzuriのようにして', 'Tsuzuriと同じ見た目にして',
    'Tsuzuriでやってるみたいに、書き出しを一か所にまとめて', 'Orreryを参考にして設定を作って', '過去の作業を開けない。Tsuzuri風にして',
    '設定のアイコンを歯車にして', '最新版を公開して', 'webのホスティングを移したい', '読書レポート3を書いて', '',
  ]) assert.equal(named(t), 'unknown', t);
});

test('about one workspace while speaking of another as well: asked, with both offered first; said outright, it is sure', () => {
  const r = read('Tsuzuriのギャラリーの一部に、hanaviの動画を埋め込んで');
  assert.deepEqual(r, { kind: 'unknown', heard: '', near: ['tsuzuri', 'hanavi'] });
  assert.equal(named('hanaviで、Tsuzuriのギャラリーに動画を埋め込んで'), 'hanavi');
});

test('several workspaces in one breath: a part for each, and what comes before any name has no place', () => {
  assert.deepEqual(read('Orreryで設定画面を直して。あとKomeshiのトップの見出しも変えて'), { kind: 'split', parts: [
    { projectId: 'orrery', text: 'Orreryで設定画面を直して。' }, { projectId: 'komeshi', text: 'あとKomeshiのトップの見出しも変えて' },
  ] });
  assert.deepEqual(read('アイコンを歯車にして。それとKomeshiで料金表を直して'), { kind: 'split', parts: [
    { projectId: '', text: 'アイコンを歯車にして。' }, { projectId: 'komeshi', text: 'それとKomeshiで料金表を直して' },
  ] });
  for (const t of ['Orreryで設定を直して、Komeshiのトップも直して', 'Orreryの設定を直してそれとKomeshiのトップも直して', 'Orreryで設定を直して\nKomeshi: トップを直して']) {
    const r = read(t);
    assert.deepEqual(r.kind === 'split' && r.parts.map((p) => p.projectId), ['orrery', 'komeshi'], t);
  }
  assert.equal(named('Orreryで設定を直して。あとOrreryのロゴも変えて'), 'orrery', 'the same workspace twice is one request');
});

test('a name alone answers "where?"', () => {
  for (const t of ['Orrery', 'orreryで', 'オレリー', 'Orreryです。', 'Orreryでお願いします']) {
    const r = readPlace(t, [{ ...PLACES[0]!, aliases: ['オレリー'] }, ...PLACES.slice(1)]);
    assert.deepEqual([r.kind, 'projectId' in r && r.projectId], ['name', 'orrery'], t);
  }
});

test('a misheard name starts nothing: it is offered, and once put right it is known', () => {
  assert.deepEqual(read('orallyの設定画面を直して'), { kind: 'unknown', heard: 'orally', near: ['orrery'] });
  assert.deepEqual(read('Kooshiで料金ページを直して'), { kind: 'unknown', heard: 'Kooshi', near: ['komeshi'] });
  assert.deepEqual(read('オーラリー。'), { kind: 'unknown', heard: 'オーラリー', near: ['orrery'] }, 'also when it is all that is said');
  assert.equal(aliasToLearn('オーラリー', 'orrery', PLACES, 'オーラリー'), 'オーラリー');
  assert.equal(aliasToLearn('orallyの設定画面を直して', 'orrery', PLACES), 'orally');
  assert.equal(aliasToLearn('Kooshiで料金ページを直して', 'komeshi', PLACES), 'Kooshi');
  assert.equal(aliasToLearn('オーラリーの音声が遅い', 'orrery', PLACES), 'オーラリー');
  const taught = PLACES.map((p) => (p.id === 'orrery' ? { ...p, aliases: ['orally'] } : p));
  assert.deepEqual(read('orallyの設定画面を直して', taught), { kind: 'named', projectId: 'orrery', heard: 'orally', alias: true });
});

test('ordinary words never become a name', () => {
  for (const [t, id] of [['設定のアイコンを直して', 'orrery'], ['デザインの案を出して', 'komeshi'], ['トップページの文字を大きく', 'hanavi'], ['タスクの一覧を直して', 'komeshi'], ['turn scaleでスマホから繋いで', 'orrery'], ['Tsuzuriの書き出しを直して', 'orrery']] as const) assert.equal(aliasToLearn(t, id, PLACES), null, t);
  assert.equal(aliasToLearn('えっと織りの画面を直して', 'orrery', PLACES, '画面'), null, 'what the model took for a name must still sound like it');
  assert.ok(soundsLike('turn scale', 'Tailscale') > 0 && soundsLike('orally', 'Orrery') > 0.6);
});

test('a name two workspaces share names neither; an alias never takes a name from its owner', () => {
  assert.equal(readPlace('appで直して', [P('a', 'app one', 'C:\\x\\same'), P('b', 'app two', 'C:\\y\\same')]).kind, 'unknown');
  assert.equal(readPlace('sameで直して', [P('a', 'one', 'C:\\x\\same'), P('b', 'two', 'C:\\y\\same')]).kind, 'unknown');
  const r = readPlace('Tsuzuriで直して', [{ ...PLACES[0]!, aliases: ['tsuzuri'] }, PLACES[2]!]);
  assert.equal(r.kind === 'named' && r.projectId, 'tsuzuri');
});

test('aliases are kept tidy, survive a restart, and older projects simply have none', () => {
  assert.deepEqual(cleanAliases([' orally ', 'Orally', 'x', '', 'オーラリー']), ['orally', 'オーラリー']);
  const events = new MemoryEventStore();
  const core = new ControlCore({ store: events } as never);
  core.start();
  const id = core.addProject('Orrery', 'C:\\dev\\o');
  assert.deepEqual(core.state.projects.get(id)!.aliases, []);
  core.setProjectOptions(id, { aliases: ['orally', 'orally'] });
  const again = new ControlCore({ store: events } as never);
  again.start();
  assert.deepEqual(again.state.projects.get(id)!.aliases, ['orally']);
});

test('a folder that is no workspace is taken for the place only when it is said outright, is a project, and is the only one of its name', () => {
  const F = (path: string, project = true) => ({ path, name: path.split('\\').pop()!, project });
  const folders = [F('C:\\y\\diarybox'), F('C:\\a\\家計簿アプリ'), F('C:\\a\\site2025'), F('C:\\b\\site2025', false), F('C:\\写真', false), F('C:\\x\\web'), F('C:\\x\\Orrery'), F('C:\\x\\素材集', false)];
  const at = (t: string) => readFolder(t, PLACES, folders);
  for (const t of ['diaryboxで、記録の画面を直して', 'えーと、DiaryBox: 文字を大きく', 'diary-boxフォルダ内で、READMEを書いて']) assert.equal(at(t).sure, 'C:\\y\\diarybox', t);
  assert.equal(at('家計簿アプリで、合計を直して').sure, 'C:\\a\\家計簿アプリ');
  // Named, but the human says.
  assert.deepEqual(at('diaryboxの記録を直して'), { sure: null, near: ['C:\\y\\diarybox'], only: false }, 'only what it is about');
  assert.deepEqual(at('site2025で、見出しを直して'), { sure: null, near: ['C:\\a\\site2025', 'C:\\b\\site2025'], only: false }, 'two of one name, the project first');
  assert.deepEqual(at('素材集で、使えるものを選んで'), { sure: null, near: ['C:\\x\\素材集'], only: false }, 'no project');
  assert.equal(at('diaryboxで記録を直して。あとKomeshiで見出しも変えて').sure, null, 'another place is named too');
  assert.deepEqual(at('diarybox'), { sure: null, near: ['C:\\y\\diarybox'], only: true });
  // Not named at all.
  for (const t of ['diaryboxみたいに記録を直して', '設定画面を直して', 'webで、色を直して', '写真で、確かめて', '素材集の並びを直して', 'Orreryで、設定を直して', '新しい画面をdiaryboxを参考に作って']) assert.deepEqual(at(t), { sure: null, near: [], only: false }, t);
});
