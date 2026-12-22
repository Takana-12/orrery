// What the human used last, kept in this browser: the AI in each workspace, the model of each agent, the workspaces.
// The new-work box, voice input and work waiting to start (departures.js) all begin from these.
import { defaultChoice, ensureModels, stillValid, usableAgents } from './ai.js';

export const recall = (key) => { try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; } };
export const keep = (key, value) => { try { globalThis.localStorage?.setItem(key, value); } catch {} };
const read = (key) => { try { return JSON.parse(recall(key) ?? 'null'); } catch { return null; } };

/** The model and effort last used with an agent, or null. */
export function savedChoice(provider) {
  const c = read(`crChoice:${provider}`);
  return c ? { provider, model: c.model ?? '', effort: c.effort ?? '' } : null;
}

/** `v`: a project id, or "path:<folder>" for a folder that is not a project yet. */
const wsKey = (v) => (v.startsWith('path:') ? `crChoiceWs:path:${v.slice(5).toLowerCase()}` : `crChoiceWs:${v}`);

/** The AI last used in a workspace, or null. An agent the human no longer uses (設定 → 使うAI) is not brought back. */
export function workspaceChoice(v) {
  const c = v ? read(wsKey(v)) : null;
  return c && usableAgents().includes(c.provider) ? { provider: c.provider, model: c.model ?? '', effort: c.effort ?? '' } : null;
}
export const keepWorkspaceChoice = (v, choice) => keep(wsKey(v), JSON.stringify(choice));
/** What each agent was last used with, whatever the workspace. */
export const keepChoice = (c) => keep(`crChoice:${c.provider}`, JSON.stringify({ model: c.model, effort: c.effort }));

/** The AI new work starts with where none was used yet: the agent used last. */
export function lastChoice() {
  const last = recall('crProvider');
  const provider = usableAgents().includes(last) ? last : usableAgents()[0];
  return savedChoice(provider) ?? { provider, model: '', effort: '' };
}

/** The AI for new work in a workspace, checked against what its agent offers now (waits for its list of models). */
export async function choiceFor(projectId) {
  const c = workspaceChoice(projectId) ?? lastChoice();
  await ensureModels(c.provider);
  return c.model || workspaceChoice(projectId) ? stillValid(c, c.provider) : defaultChoice(c.provider);
}

/** A workspace's own approval setting, as new work there starts from (a mode this agent lacks: ask every time). */
export function approvalFor(project, provider) {
  const mode = project?.approvalMode ?? 'auto';
  return mode === 'edits' && provider !== 'claude' ? 'ask' : mode;
}

/** Where work last went (main one first). */
export function keepWorkspaces(projectId, extra = []) {
  keep('crProject', projectId);
  keep('crProjects', JSON.stringify([projectId, ...extra]));
}
