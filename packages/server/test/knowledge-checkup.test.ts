// こだわり診断: only sound proposals are shown, nothing changes until it is approved, what is approved goes in to the
// letter and comes out again, and what changed meanwhile is never overwritten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUNDLED_GUIDE, isOfficial } from '../../provider-shared/src/checkup.ts';
import { newestOfEach, withNewer } from '../src/application/newest-models.ts';
import { PAGE, checkupWorld } from './checkup-world.ts';

const text = (ref: string, before: string, after: string, more = {}) => ({ ref, kind: 'stale', title: '題', why: '理由', guide: 1, before, after, ai: null, ...more });
const PRE = '回答は日本語で。\nサブエージェントはopus5.5を基本として。\n300点を目指して。';

test('looking changes nothing; approving puts exactly that in, and it can be taken out again', async () => {
  const x = checkupWorld();
  x.app.setSettings({ preamble: PRE });
  x.app.addKnowledgeEntry({ domainId: 'ui', text: '- 一つ目\n- 消す行\n- 三つ目' });
  x.w.findings = [text('T1', 'opus5.5', '最新のOpus'), text('T2', '- 消す行', '', { kind: 'duplicate' }), text('T1', '', '終わりの基準を決める。', { kind: 'missing' })];
  const c = await x.look();
  assert.equal(c.error, null);
  assert.equal(c.result!.findings.length, 3);
  assert.deepEqual(c.result!.findings[0]!.source, { title: 'Opus 5.6', url: PAGE });
  assert.equal(c.result!.online, true);
  assert.equal(x.app.core.state.settings.preamble, PRE, 'nothing changed by looking');
  const ids = c.result!.findings.map((f) => f.id);
  assert.deepEqual(x.app.applyCheckup(ids), { refused: [] });
  const entry = () => [...x.app.core.state.knowledge.entries.values()][0]!.text;
  assert.equal(x.app.core.state.settings.preamble, `${PRE.replace('opus5.5', '最新のOpus')}\n\n終わりの基準を決める。`);
  assert.equal(entry(), '- 一つ目\n- 三つ目', 'no hole where the line was');
  assert.deepEqual(x.checkup().result!.findings.map((f) => f.state), ['applied', 'applied', 'applied']);
  for (const id of ids) x.app.undoCheckup(id);
  assert.equal(x.app.core.state.settings.preamble, PRE);
  assert.equal(entry(), '- 一つ目\n- 消す行\n- 三つ目');
  assert.deepEqual(x.app.applyCheckup([ids[2]]), { refused: [] });
  assert.equal(x.app.core.state.settings.preamble, `${PRE}\n\n終わりの基準を決める。`, 'and in again, the same way');
  await x.end();
});

test('a paragraph taken out at the start, in the middle or at the end leaves no hole, and comes back to the letter', async () => {
  for (const [before, left] of [['甲。', '乙。\n\n丙。'], ['乙。', '甲。\n\n丙。'], ['丙。', '甲。\n\n乙。'], ['甲。\n\n乙。\n\n丙。', '']]) {
    const x = checkupWorld();
    x.app.addKnowledgeEntry({ domainId: 'ui', text: '甲。\n\n乙。\n\n丙。' });
    x.w.findings = [text('T1', before!, '')];
    const id = (await x.look()).result!.findings[0]!.id;
    assert.deepEqual(x.app.applyCheckup([id]).refused, []);
    assert.equal([...x.app.core.state.knowledge.entries.values()][0]?.text ?? '', left);
    x.app.undoCheckup(id);
    assert.equal([...x.app.core.state.knowledge.entries.values()][0]?.text, '甲。\n\n乙。\n\n丙。');
    await x.end();
  }
});

test('blank edges of an excerpt never join two lines, and a removed area gets nothing', async () => {
  const x = checkupWorld();
  x.app.addKnowledgeEntry({ domainId: 'ui', text: '- A\n- C' });
  x.w.findings = [text('T1', '- A\n', '- B'), text('T1', '', '足す文')];
  const [a, b] = (await x.look()).result!.findings;
  x.app.applyCheckup([a!.id]);
  assert.equal([...x.app.core.state.knowledge.entries.values()][0]!.text, '- B\n- C');
  x.app.removeKnowledgeDomain('ui');
  const before = [...x.app.core.state.knowledge.entries.values()].map((e) => e.text);
  assert.match(x.app.applyCheckup([b!.id]).refused[0]!.error, /もうありません/);
  assert.deepEqual([...x.app.core.state.knowledge.entries.values()].map((e) => e.text), before);
  await x.end();
});

test('what cannot be carried out to the letter is not proposed', async () => {
  const x = checkupWorld();
  x.app.setSettings({ preamble: 'あれ。これ。あれ。それ。' });
  x.w.findings = [
    text('T1', 'どこにもない', '新'), text('T1', 'あれ。', '新'), text('T9', 'これ。', '新'), text('T1', 'これ。', 'これ。'),
    text('T1', 'これ。', '新', { kind: 'なにか' }), text('T1', '', 'それ。'),
    text('T1', 'これ。', '採用'), text('T1', 'これ。あれ', '重なる'),
    { ...text('S1', '', ''), ai: { model: 'claude-opus-4-6', effort: 'max' } }, { ...text('S1', '', ''), ai: { model: 'opus', effort: 'max' } }, { ...text('S1', '', ''), ai: { model: 'sonnet', effort: 'low' } },
  ];
  const c = await x.look();
  assert.deepEqual(c.result!.findings.map((f) => f.after), ['採用']);
  await x.end();
});

test('an AI setting is changed only to one of the newest, and not when it was changed meanwhile', async () => {
  const x = checkupWorld();
  x.app.setSettings({ preamble: 'a', sideChat: { provider: 'claude', model: 'claude-opus-4-6', effort: 'max' } });
  x.w.findings = [{ ...text('S3', '', ''), ai: { model: 'opus', effort: 'medium' } }];
  const f = (await x.look()).result!.findings[0]!;
  assert.deepEqual([f.where, f.ai!.toLabel], ['サイドチャットのAI', 'Opus 5.6 / medium']);
  assert.ok(!x.w.prompts[0]!.includes('claude-opus-4-6='), 'an old version is not offered');
  x.app.applyCheckup([f.id]);
  assert.deepEqual(x.app.core.state.settings.sideChat, { provider: 'claude', model: 'opus', effort: 'medium' });
  x.app.setSettings({ sideChat: { provider: 'claude', model: 'sonnet', effort: '' } });
  assert.throws(() => x.app.undoCheckup(f.id), /設定が変わっています/);
  assert.equal(x.app.core.state.settings.sideChat.model, 'sonnet');
  await x.end();
});

test('a text edited after the checkup is never overwritten', async () => {
  const x = checkupWorld();
  x.app.setSettings({ preamble: PRE });
  x.w.findings = [text('T1', 'opus5.5', '最新のOpus'), text('T1', '300点を目指して。', '基準を決めて300点を目指して。')];
  const [a, b] = (await x.look()).result!.findings;
  x.app.setSettings({ preamble: PRE.replace('opus5.5', 'sonnet') });
  const { refused } = x.app.applyCheckup([a!.id, b!.id]);
  assert.deepEqual(refused.map((r) => r.id), [a!.id]);
  assert.match(refused[0]!.error, /文章が変わっています/);
  assert.match(x.app.core.state.settings.preamble, /sonnetを基本[\s\S]*基準を決めて/);
  assert.deepEqual(x.checkup().result!.findings.map((f) => f.state), ['open', 'applied']);
  x.app.setSettings({ preamble: '全部書き直した' });
  assert.throws(() => x.app.undoCheckup(b!.id), /戻せません/);
  assert.equal(x.app.core.state.settings.preamble, '全部書き直した');
  await x.end();
});

test('the result and the decisions are there after a restart, and a new model makes it due', async () => {
  const x = checkupWorld();
  x.app.setSettings({ preamble: PRE });
  x.w.findings = [text('T1', 'opus5.5', '最新のOpus'), text('T1', '300点', '3点')];
  const ids = (await x.look()).result!.findings.map((f) => f.id);
  x.app.applyCheckup([ids[0]]);
  x.app.skipCheckup(ids[1], true);
  await x.app.lookCheckup();
  assert.equal(x.checkup().due, false);
  await x.end(true);
  const y = checkupWorld({ home: x.home });
  assert.deepEqual(y.checkup().result!.findings.map((f) => f.state), ['applied', 'skipped']);
  y.app.undoCheckup(ids[0]);
  assert.equal(y.app.core.state.settings.preamble, PRE, 'taken out after the restart');
  y.w.models = [{ ...y.w.models[0]!, label: 'Opus 6' }, ...y.w.models.slice(1)];
  await y.app.lookCheckup();
  assert.equal(y.checkup().due, true);
  await y.end();
});

test("the makers' pages: only names of models go out, and only pages that were really opened are quoted", async () => {
  const x = checkupWorld();
  x.app.setSettings({ preamble: '社外秘の合言葉は山と川。' });
  x.w.web.text = JSON.stringify({ points: [{ text: 'a', title: '開いた', url: `${PAGE}#x` }, { text: 'b', title: '開いていない', url: 'https://claude.dev/blog/other' }, { text: 'c', title: 'よそ', url: 'https://example.com/' }] });
  x.w.web.opened = [PAGE, 'https://example.com/'];
  const c = await x.look();
  assert.ok(!x.w.web.prompts[0]!.includes('山と川'));
  assert.ok(x.w.web.prompts[0]!.includes('Opus 5.6') && !x.w.web.prompts[0]!.includes('Opus 4.6'));
  assert.deepEqual(c.result!.sources.map((s) => s.title), ['開いた', BUNDLED_GUIDE[0]!.title]);
  await x.look();
  assert.equal(x.w.web.prompts.length, 1, 'kept while the models are the same');
  await x.end();
  assert.deepEqual(['https://claude.dev/a', 'https://code.claude.com/x', 'http://claude.dev', 'https://claude.dev.evil.com', 'https://evilclaude.com', 'https://claude.dev@evil.com', 'file:///c:/x'].map(isOfficial), [true, true, false, false, false, false, false]);
});

test('without the web it goes by the guidance that comes with Orrery, and says so', async () => {
  const x = checkupWorld();
  x.app.setSettings({ preamble: PRE });
  x.w.web.text = null;
  const c = await x.look();
  assert.equal(c.result!.online, false);
  assert.equal(c.result!.guideFor!.models, 'Claude Opus 5.6');
  assert.equal(c.result!.findings.length, 0);
  await x.end();
});

test('stopped, or failed: the last result stays', async () => {
  const x = checkupWorld();
  assert.throws(() => x.app.startCheckup({ provider: 'claude' }), /まだありません/);
  x.app.setSettings({ preamble: PRE });
  x.w.summary = '前の見立て';
  await x.look();
  let open!: () => void;
  x.w.gate = new Promise((r) => (open = r));
  x.w.summary = '止めた後';
  x.app.startCheckup({ provider: 'claude', model: 'opus', effort: '' });
  assert.ok(x.checkup().running);
  x.app.cancelCheckup();
  open();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(x.checkup().running, null);
  assert.equal(x.checkup().result!.summary, '前の見立て');
  x.w.findings = 'こわれた答え' as never;
  const c = await x.look();
  assert.match(c.error!, /もう一度/);
  assert.equal(c.result!.summary, '前の見立て');
  await x.end();
});

test('of each family of models only the newest counts', () => {
  const labels = ['GPT-6.3-Astra', 'GPT-6.2-Astra', 'GPT-6.2-Sol', 'GPT-6.1 Terra', 'GPT-6.1-Sol', 'GPT-6-Astra', 'GPT-6-Sol', 'GPT-6-Luna', 'GPT-6.10-Sol'];
  assert.deepEqual(newestOfEach(labels.map((label) => ({ id: label, label }))).map((m) => m.label), ['GPT-6.3-Astra', 'GPT-6.1 Terra', 'GPT-6-Luna', 'GPT-6.10-Sol']);
});

test('an older model names what replaced it; a name without a number, or of another kind, is not older', () => {
  const list = [['opus', 'Opus 5.5'], ['opus[1m]', 'Opus 5.5 (1M context)'], ['claude-opus-4-8', 'Opus 4.8'], ['claude-opus-5', 'Opus 5'], ['sonnet', 'Sonnet'], ['claude-sonnet-5', 'Sonnet 5'], ['review', 'Codex Auto Review']].map(([id, label]) => ({ id: id!, label: label! }));
  assert.deepEqual(withNewer(list).map((m) => [m.id, m.newer ?? '']), [['opus', ''], ['opus[1m]', ''], ['claude-opus-4-8', 'opus'], ['claude-opus-5', 'opus'], ['sonnet', ''], ['claude-sonnet-5', 'sonnet'], ['review', '']]);
});
