// New work from the phone: which work the words may be looking for, where they may go, and which AI does it. No DOM.
import { keepEffort } from '/shared/ai-choice.js';

export const OFFERED = 3;
const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase();

/** Work whose name, workspace or last words hold every word that was written; names first. */
export function worksLike(home, text, max = OFFERED) {
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (!home || !words.length) return [];
  const waiting = [...new Map(home.items.map((i) => [i.sessionId, { id: i.sessionId, title: i.title, project: i.project, state: 'waiting_for_user', since: i.at }])).values()];
  const has = (...where) => words.every((w) => fold(where.join('\n')).includes(w));
  const all = [...waiting, ...home.running, ...home.done];
  const named = all.filter((s) => has(s.title));
  return [...named, ...all.filter((s) => !named.includes(s) && has(s.title, s.project, s.snippet ?? ''))].slice(0, max);
}

/**
 * What is offered when the words name no workspace: `first` in the order given, the rest most recently used. A place that
 * is taken stays taken, so that nothing moves under the thumb when the helper's opinion comes.
 */
export function offered(projects, first, max = OFFERED) {
  const there = new Set(projects.map((p) => p.id));
  return [...new Set([...first.filter((id) => there.has(id)), ...projects.map((p) => p.id)])].slice(0, max);
}

/**
 * `choice` ({ model, effort }) as the list of models allows it now. A fixed older version becomes the newest of its family;
 * an empty model is Claude Code's own setting, and what stands where nothing was chosen or it is not offered any more.
 */
export function validAi(choice, models) {
  if (!choice?.model) return { model: '', effort: '' };
  const family = /^claude-([a-z]+)-/.exec(choice.model)?.[1];
  if (!models?.length) return { model: family ?? choice.model, effort: choice.effort };
  const m = models.find((x) => x.id === choice.model) ?? models.find((x) => x.id === family);
  return m ? { model: m.id, effort: keepEffort(m, choice.effort) } : { model: '', effort: '' };
}

/** What new work in a workspace begins with: the AI used there last, else the one used last at all. */
export const aiFor = (home, projectId, models) => validAi(home?.projects.find((p) => p.id === projectId)?.ai ?? home?.ai ?? null, models);
