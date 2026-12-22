import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CouncilStopped, DECISION_CHARS, decideAlone, decisionProblem, evidenceHolds, handedTo, holdCouncil, plain } from '../src/council.ts';
import type { Answer, Ask, CouncilMaterial, Decision, Runner } from '../src/council.ts';

const shot = (id: string, words: string) => ({ id, title: id, path: `${id}.png`, words });
const M: CouncilMaterial = {
  request: '設定画面をわかりやすくして',
  attached: [shot('attached-1', '')],
  premise: [{ id: 'design', title: 'デザイン', text: '認知負荷を下げることをあらゆる判断より優先する。' }],
  flow: [{ id: 'flow', title: '操作', text: 'FLOW-ONLY 設定は歯車から開く。' }],
  screens: [shot('home', '残り1件。すべて済ませる')],
  history: [{ id: 'log', title: '履歴', text: 'HISTORY-ONLY トグルを追加' }],
  codeRoot: 'C:/code',
};
const D: Decision = { decision: '1画面にまとめる。', points: [{ title: '目次', what: '左に出す' }], notDoing: [], reasons: ['迷わない'], objections: [], wrongIf: [], questions: [] };
const Q = { question: '色は？', options: [{ label: '青', effect: '静か' }, { label: '赤', effect: '目立つ' }], recommended: '青' };

type Reply = (name: string, a: Ask, n: number) => unknown;
function fake(reply: Reply, cost = 1) {
  const log: { name: string; codeRoot: string | null; system: string; schema: any; asks: Ask[]; closed: boolean }[] = [];
  const runner: Runner = {
    open: ({ name, system, codeRoot, schema }) => {
      const t = { name, system, codeRoot, schema, asks: [] as Ask[], closed: false };
      log.push(t);
      return {
        ask: async (a): Promise<Answer> => {
          t.asks.push(a);
          const value = reply(name, a, t.asks.length);
          const cut = value === 'cut';
          return { value: cut ? null : value, cut, spent: { costUsd: cost, inputTokens: 10, cachedTokens: 0, outputTokens: 1, calls: 1 } };
        },
        close: async () => void (t.closed = true),
      };
    },
  };
  return { runner, log, of: (name: string) => log.find((t) => t.name === name)! };
}
const change = (quote: string, to: string) => ({ from: '前', to, evidence: [{ source: 'x', quote }] });
/** Seats propose, criticise, reply; the chair decides. */
const script = (over: { changes?: Record<string, unknown[]>; chair?: (n: number) => unknown } = {}): Reply => (name, _a, n) => {
  if (name === 'chair') return over.chair ? over.chair(n) : { ...D, splits: [] };
  if (n === 1) return { proposal: { summary: `SUMMARY-${name}`, points: [], reasons: [], risks: [], taste: [] } };
  if (n === 2) return { critique: { reviews: ['案1', '案2', '案3'].map((target) => ({ target, problem: `${name} finds fault`, evidence: [] })), blindSpot: { what: `BLIND-${name}`, why: 'w' } } };
  return { reply: { answers: [], changes: over.changes?.[name] ?? [] } };
};
const run = (f: ReturnType<typeof fake>, maxUsd = 100, find = async (_: string) => false) => holdCouncil(f.runner, M, { limits: { maxUsd }, findInCode: find });

test('each seat is handed its own material, and what it is not handed is out of its reach', async () => {
  assert.equal(handedTo('experience', M).codeRoot, null);
  assert.equal(handedTo('purpose', M).codeRoot, null);
  assert.deepEqual(handedTo('build', M).screens.map((x) => x.id), ['attached-1']);
  const f = fake(script());
  await run(f);
  const first = (n: string) => f.of(n).asks[0]!;
  assert.match(first('experience').text, /FLOW-ONLY/);
  assert.doesNotMatch(first('experience').text, /HISTORY-ONLY/);
  assert.match(first('build').text, /HISTORY-ONLY/);
  assert.doesNotMatch(first('build').text, /FLOW-ONLY/);
  assert.doesNotMatch(first('purpose').text, /FLOW-ONLY|HISTORY-ONLY/);
  assert.deepEqual(f.log.map((t) => [t.name, t.codeRoot]), [['experience', null], ['build', 'C:/code'], ['purpose', null], ['chair', 'C:/code']]);
  for (const n of ['experience', 'build', 'purpose']) assert.match(first(n).text, /認知負荷を下げる/); // the premise is everybody's
});

test('the first proposals are made without the others; the chair is told neither who nor how many', async () => {
  const f = fake(script());
  const r = await run(f);
  assert.doesNotMatch(f.of('build').asks[0]!.text, /SUMMARY-/);
  assert.match(f.of('build').asks[1]!.text, /SUMMARY-experience[\s\S]*SUMMARY-purpose/);
  assert.doesNotMatch(f.of('build').asks[1]!.text, /体験役|目的役/);
  assert.equal(f.of('build').asks.length, 3); // propose, criticise, reply: one round
  assert.equal(r.spent.calls, 10);
  assert.ok(f.log.every((t) => t.closed));
});

test('a change of mind counts only when its quotation is really in the material', async () => {
  const f = fake(script({ changes: { build: [change('あらゆる判断より優先', 'REAL-CHANGE'), change('そんな文はどこにもない資料', 'MADE-UP')], purpose: [change('const codeOnly = 1;', 'FROM-CODE')] } }));
  const r = await run(f, 100, async (q) => q === plain('const codeOnly = 1;'));
  const seen = f.of('chair').asks[0]!.text;
  assert.match(seen, /REAL-CHANGE/);
  assert.match(seen, /FROM-CODE/);
  assert.doesNotMatch(seen, /MADE-UP/);
  assert.match(r.notes.join(), /MADE-UP/);
});

test('quotations: re-wrapped is the same, too short proves nothing, every part of a joined one must be there', async () => {
  const texts = [plain('認知負荷を\n  下げること を「優先」する。別の文がここにある。')];
  const none = async () => false;
  assert.equal(await evidenceHolds({ source: 'd', quote: '認知負荷を下げることを優先' }, texts, none), true);
  assert.equal(await evidenceHolds({ source: 'd', quote: '優先' }, texts, none), false);
  assert.equal(await evidenceHolds({ source: 'd', quote: '認知負荷を下げること…別の文がここに' }, texts, none), true);
  assert.equal(await evidenceHolds({ source: 'd', quote: '認知負荷を下げること…書かれていない文' }, texts, none), false);
});

test('a split over taste becomes a question for the human; one the chair settled itself is asked for again', async () => {
  const f = fake(script({ chair: (n) => ({ ...D, splits: [{ about: '色', kind: 'taste', positions: [], question: n === 1 ? null : Q }, { about: '速さ', kind: 'fact', positions: [], question: null }] }) }));
  const r = await run(f);
  assert.equal(f.of('chair').asks.length, 2);
  assert.deepEqual(r.decision.questions, [Q]);
});

test('the limit stops the council with what was spent, and closes every conversation', async () => {
  const f = fake(script());
  await assert.rejects(run(f, 4), (e: unknown) => e instanceof CouncilStopped && e.spent.costUsd >= 4 && e.steps.length >= 4);
  assert.ok(f.log.every((t) => t.closed));
  assert.ok(f.of('build').asks[0]!.maxUsd! <= 4 / 3); // side by side, they share what is left
});

test('alone: given everything the council has between them; cut off while looking, it writes down what it has', async () => {
  const f = fake((_n, _a, n) => (n === 1 ? 'cut' : D), 9);
  const r = await decideAlone(f.runner, M, 'selfcheck', { maxUsd: 10 });
  const t = f.of('selfcheck');
  assert.match(t.asks[0]!.text, /FLOW-ONLY[\s\S]*HISTORY-ONLY/);
  assert.equal(t.codeRoot, 'C:/code');
  assert.deepEqual(t.asks[0]!.screens!.map((x) => x.id), ['attached-1', 'home']);
  assert.equal(t.asks[0]!.maxUsd, 9);
  assert.equal(t.asks[1]!.maxUsd, 1);
  assert.equal(r.decision.decision, D.decision);
  const p = fake(() => D);
  await decideAlone(p.runner, M, 'plain', { maxUsd: 10 });
  assert.doesNotMatch(p.of('plain').asks[0]!.text, /3つの視点/);
});

test('length and tell-tale words are put right by the same rule for every way', async () => {
  assert.equal(decisionProblem(D), null);
  assert.match(decisionProblem({ ...D, decision: 'あ'.repeat(DECISION_CHARS + 1) })!, /字以内/);
  for (const tell of ['体験役の意見では', '3つの視点から', '会議の結果', '案2を採る', '自己批判の結果']) assert.match(decisionProblem({ ...D, reasons: [tell] })!, /書き方/);
  assert.equal(decisionProblem({ ...D, reasons: ['提案を3つ出す画面', '案内を出す'] }), null);
  const f = fake((_n, _a, n) => (n === 1 ? { ...D, reasons: ['3つの視点から見て良い'] } : D));
  assert.deepEqual((await decideAlone(f.runner, M, 'plain', { maxUsd: 10 })).decision, D);
});

test('a seat is told which part to fill in, and an answer in another part is asked for again', async () => {
  const good = script();
  let slips = 0;
  const f = fake((name, a, n) => {
    if (name === 'purpose' && n === 2) { slips++; return { proposal: { summary: 'again', points: [], reasons: [], risks: [], taste: [] } }; }
    return good(name, a, name === 'purpose' && n > 2 ? n - 1 : n);
  });
  const r = await run(f);
  assert.equal(slips, 1);
  assert.equal(r.spent.calls, 11);
  assert.deepEqual(['proposal に', 'critique に', 'reply に'].map((w, i) => f.of('build').asks[i]!.text.includes(w)), [true, true, true]);
  assert.deepEqual(Object.keys(f.of('build').schema.properties), ['proposal', 'critique', 'reply']);
});

test('the questions for the human survive a rewriting, whichever place the chair puts them in', async () => {
  const taste = [{ about: '色', kind: 'taste', positions: [], question: Q }];
  const long = { ...D, notDoing: ['あ'.repeat(DECISION_CHARS)] };
  for (const second of [{ ...D, splits: taste }, { ...D, questions: [Q], splits: [] }]) {
    const f = fake(script({ chair: (n) => (n === 1 ? { ...long, splits: taste } : second) }));
    const r = await run(f);
    assert.deepEqual(r.decision.questions, [Q]);
    assert.match(f.of('chair').asks[1]!.text, /色は？/); // it is shown the question it must keep
  }
  assert.match(decisionProblem({ ...D, questions: [Q, Q, Q, Q] })!, /3つ以内/);
});
