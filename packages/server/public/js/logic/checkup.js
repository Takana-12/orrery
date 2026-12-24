// こだわり診断 as the screens see it: how far it is, what it proposes, and what was decided on each. No DOM.

const SONNET = { provider: 'claude', model: 'sonnet', effort: 'medium' };
/** The steps in order, with what each one does. */
export const STEPS = [
  { id: 'models', word: '最新のモデルを確認' },
  { id: 'guide', word: '公式の案内を調べる' },
  { id: 'read', word: 'こだわりと照らし合わせる' },
];

const of = (state) => state?.knowledge?.checkup ?? { running: null, error: null, due: false, ai: SONNET, result: null };

export function checkupModel(state) {
  const c = of(state);
  const findings = c.result?.findings ?? [];
  const at = c.running ? STEPS.findIndex((s) => s.id === c.running.step) : -1;
  return {
    ...c,
    ai: c.ai ?? SONNET,
    steps: STEPS.map((s, i) => ({ ...s, state: i < at ? 'done' : i === at ? 'now' : 'later' })),
    findings,
    /** Not decided yet. */
    open: findings.filter((f) => f.state === 'open').map((f) => f.id),
    applied: findings.filter((f) => f.state === 'applied').length,
  };
}

const day = (at) => new Date(at).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' });

/** One line for the settings: where things stand. */
export function checkupLine(state) {
  const c = checkupModel(state);
  if (c.running) return `診断中：${STEPS.find((s) => s.id === c.running.step)?.word ?? ''}`;
  if (c.due) return '新しいモデルが出ています。こだわりが合っているかを確かめられます';
  if (!c.result) return 'いまの最新モデルに合っているかを調べ、直す所を提案します';
  return c.open.length ? `まだ決めていない提案が${c.open.length}件あります（${day(c.result.at)}）` : `${day(c.result.at)}に診断済み`;
}

/** What it was read against, in a few words. */
export function checkupBasis(result) {
  const models = result.models.filter((m) => !/^default\b/i.test(m)).join('、');
  return `${day(result.at)}・${models}${result.online ? '' : `・公式ページを読めなかったため、${result.guideFor?.models ?? ''}（${result.guideFor?.at ?? ''}）の案内で診断`}`;
}

// ---- expected effects ----

const change = (f) => (state) => {
  if (state.knowledge) state.knowledge.checkup = f({ ...of(state) });
};
export const checkupStartEffect = (ai) => change((c) => ({ ...c, ai, error: null, running: c.running ?? { step: 'models', startedAt: Date.now() } }));
export const checkupCancelEffect = () => change((c) => ({ ...c, running: null }));
export const checkupDecideEffect = (ids, to) => change((c) => (c.result ? { ...c, result: { ...c.result, findings: c.result.findings.map((f) => (ids.includes(f.id) ? { ...f, state: to } : f)) } } : c));
