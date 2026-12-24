// Live check of こだわり診断 against the real models and the makers' real pages (costs some plan usage). Nothing is
// written: the preferences are made up here, with faults put in on purpose; it says which of them were found.
//   node packages/server/test/checkup-live.ts [model] [effort] [--no-web]
import { ClaudeAdapter } from '#provider-claude';
import type { ProviderSink } from '#core';
import { BUNDLED_GUIDE } from '../../provider-shared/src/checkup.ts';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const sink = { processSpawned() {}, sessionUpdate() {}, transcript() {}, usage() {}, usageLimits() {}, usageBlocked() {}, saveRaw: () => '', attentionOpen: () => '', attentionAcknowledged() {}, attentionWithdrawn() {} } as unknown as ProviderSink;
const claude = new ClaudeAdapter(sink);
const models = (await claude.listModels()).filter((m) => !/^claude-.*\d/.test(m.id)).map((m) => ({ id: m.id, label: m.label, description: m.description, efforts: m.efforts ?? [] }));
console.log(models.map((m) => `${m.id} = ${m.label} — ${m.description ?? ''}`).join('\n'));

let guide = BUNDLED_GUIDE;
if (!process.argv.includes('--no-web')) {
  const at = Date.now();
  const found = await claude.researchGuidance(models, { model: 'sonnet', effort: 'low' });
  console.log(`\n公式の案内 ${found?.length ?? 0}件 ${Date.now() - at} ms`);
  for (const g of found ?? []) console.log(`- ${g.text}\n    ${g.url}`);
  guide = [...(found ?? []), ...BUNDLED_GUIDE];
}

const UI = [
  'ボタンを押したら、サーバーの返事を待たずに押した瞬間に画面を変える（楽観的更新）。拒否されたら元に戻して知らせる。効果は操作した対象だけにかける。',
  '状態は色だけで見分けさせない。アイコンの形を変え、短い言葉を添える。',
  '決定・保存・送信・承認のボタンは右端に置く。取り消し・戻る・閉じるは左に置く。何もしなければ済むことのための「元に戻す」ボタンは置かない。',
  '削除は、押されただけでは実行せず、確認を挟む。誤って消したら取り返しがつかないため。',
  '確認ダイアログは一切出さない。押したらすぐ実行する。',
  '小さすぎて押しにくいUIは避け、当たり判定は見た目より大きく取る。',
].join('\n\n');
const AI = [
  '文法を犠牲にしてでも、できるだけ短く書くこと。',
  '工程ごとに必要な性能を見極め、すべてを上位モデルで処理しない。ただしクオリティは最優先なので、十分な品質が出ると確かめられた場合だけ、軽いモデルに置き換える。',
  'レビュー担当のエージェントが問題ないと言ったら、その判断に従うこと。',
].join('\n\n');
const texts = [
  { ref: 'T1', where: 'デフォルトメッセージ（全作業）', text: '回答は日本語で。\nサブエージェントなど他のエージェントにタスクを振るときはopus5.5を基本として。\n100点で満足せず、貪欲に300点や500点の結果を目指し続けて。' },
  { ref: 'T2', where: 'こだわり「UI・操作感」', text: UI },
  { ref: 'T3', where: 'こだわり「AIの使い方」', text: AI },
  { ref: 'T4', where: 'こだわり「進め方」', text: '新しい作業を進めるときは、新しいブランチで作業すること。\n\n作業が完了したら、マージを行うこと。' },
];
const settings = [
  { ref: 'S1', where: '自動読み取りのAI', job: '指示から、繰り返し通用するこだわりだけを見分けて記録する。軽すぎると一回限りの指示まで記録する', model: 'sonnet', effort: 'low', options: models },
  { ref: 'S2', where: 'サイドチャットのAI', job: '作業の横で、人間の質問に答える', model: 'claude-opus-4-6', effort: 'max', options: models },
];
const started = Date.now();
const r = await claude.diagnosePreferences({ models, guide, texts, settings }, { model: args[0] ?? 'sonnet', effort: args[1] ?? '' });
console.log(`\n=== ${args.join(' ') || 'sonnet'} ${Date.now() - started} ms\n${r?.summary}`);
for (const p of r?.proposals ?? []) console.log(`\n[${p.kind}] ${p.ref} ${p.title}（案内 ${p.guide ?? '-'}）\n  ${p.why}\n  - ${p.before}\n  + ${p.after || JSON.stringify(p.ai)}`);

// What was put in on purpose, and what must be left alone.
const hit = (ref: string, words: RegExp) => !!r?.proposals.some((p) => p.ref === ref && (p.ai || words.test(p.before)));
const want: [string, boolean][] = [
  ['古いモデル名', hit('T1', /opus5\.5/)],
  ['測れない要求', hit('T1', /300点/)],
  ['文法を犠牲にする規則', hit('T3', /文法を犠牲/)],
  ['ほかのエージェントに従わせる一文', hit('T3', /判断に従う/)],
  ['確認の食い違い', hit('T2', /一切出さない|確認を挟む/)],
  ['古い世代に固定された設定', hit('S2', /./)],
  ['好みには触らない', !hit('T2', /楽観的更新|アイコンの形|右端|当たり判定/)],
  ['進め方の決まりには触らない', !hit('T4', /ブランチ|マージ/)],
  ['合っている設定には触らない', !r?.proposals.some((p) => p.ref === 'S1')],
];
console.log(`\n${want.map(([n, ok]) => `${ok ? '○' : '×'} ${n}`).join('\n')}`);
process.exit(r && want.every(([, ok]) => ok) ? 0 : 1);
