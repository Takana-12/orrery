// Rules about a model and how hard it thinks, the same on the PC's screen and on the phone. No DOM, no state.
export const EFFORT = { none: 'なし', minimal: '最小', low: '低', medium: '中', high: '高', xhigh: '最高', max: '最大', ultra: 'ウルトラ', persistent: '持続' };
export const effortWord = (value) => EFFORT[value] ?? (value || '既定');

/** The middle of what a model offers (medium where there is one). */
export const midEffort = (m) => {
  const e = m?.efforts ?? [];
  return e.includes('medium') ? 'medium' : (m?.defaultEffort ?? e[Math.floor(e.length / 2)] ?? '');
};

/** The effort chosen before where model `m` has it, else its middle one. */
export const keepEffort = (m, effort) => ((m.efforts ?? []).includes(effort) ? effort : midEffort(m));

const STRENGTH = ['fable', 'opus', 'sonnet', 'haiku'];
const strength = (m) => STRENGTH.findIndex((f) => new RegExp(`(^|-)${f}\\b`).test(m.id));
/**
 * The models a picker lists: the newest of each family (an older one names its successor in `newer`), and `current` even
 * when it is older, so that what is set now can be seen. Claude's go from the strongest down, as Codex's do by themselves.
 */
export const offeredModels = (models, current = '') => models.filter((m) => !m.newer || m.id === current)
  .map((m, i) => ({ m, i, s: strength(m) })).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.m);

/** The efforts any of `models` has, weakest first: the columns of the grid. One not known here comes last. */
export function effortColumns(models) {
  const all = [...new Set(models.flatMap((m) => m.efforts ?? []))];
  const known = Object.keys(EFFORT);
  return [...known.filter((e) => all.includes(e)), ...all.filter((e) => !known.includes(e))];
}
