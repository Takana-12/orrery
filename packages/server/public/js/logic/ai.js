// Which AI answers: the agents, the models each offers and how hard they think. A choice is
// { provider, model, effort }; an empty model or effort means "the agent's own default".
// Model lists come from the providers themselves, are shared by every picker, and are renewed when a picker opens.
import { AGENTS } from './agents.js';
import { keepEffort, midEffort } from './ai-choice.js';
import { api } from './api.js';
import { store } from './store.js';

export { AGENTS };

/**
 * The agents the human has a subscription for (設定 → 使うAI). Only these are offered in AI pickers and shown in
 * usage. Settings from before the choice existed: all of them. Never empty.
 */
export function usableAgents(settings = store.state?.settings) {
  const on = AGENTS.filter((p) => settings?.providers?.includes(p) ?? true);
  return on.length ? on : [...AGENTS];
}

/** `choice` if its agent is one the human uses, otherwise what picking the first agent they use would choose. */
export const usableChoice = (choice, recall = defaultChoice) => {
  const usable = usableAgents();
  if (usable.includes(choice?.provider)) return choice;
  return stillValid(recall(usable[0]), usable[0]);
};

/** provider -> { models, status: 'loading' | 'ready' | 'failed', promise } */
const lists = new Map();

/** What is known of a provider's models right now (null: never asked). */
export const modelsOf = (provider) => lists.get(provider) ?? null;

/** Ask a provider for its models once; later calls share the answer. A failed answer is asked again next time. */
export function ensureModels(provider) {
  const have = lists.get(provider);
  if (have && have.status !== 'failed') return have.promise;
  return askModels(provider, api(`/api/models/${provider}`));
}

/** A list older than this is asked for again when a picker is opened: agents get new models while Orrery is running. */
const OLD_MS = 10 * 60_000;

/** Ask again if the list is old, showing the old one meanwhile. Resolves true when the list came back different. */
export async function renewModels(provider) {
  const old = lists.get(provider);
  if (old?.status !== 'ready' || old.asking || Date.now() - old.at < OLD_MS) return false;
  const before = JSON.stringify(old.models);
  const now = await askModels(provider, api(`/api/models/${provider}`), old);
  return JSON.stringify(now) !== before;
}

/** Ask the provider again, skipping every cache (a model released since startup appears). Resolves true on success. */
export async function refreshModels(provider) {
  const old = lists.get(provider);
  await askModels(provider, api(`/api/models/${provider}/refresh`, {}), old);
  return lists.get(provider)?.ok === true;
}

/** keep: the list shown while asking, so pickers don't go blank mid-refresh (and stay if the refresh fails). */
function askModels(provider, request, keep = null) {
  const entry = { models: keep?.status === 'ready' ? keep.models : [], status: keep?.status === 'ready' ? 'ready' : 'loading', promise: null, at: Date.now(), asking: true };
  lists.set(provider, entry);
  entry.promise = request.then((r) => {
    // "default" is the agent's own default, which every picker offers as 既定 anyway.
    entry.asking = false;
    entry.ok = r.status === 200;
    if (entry.ok) entry.models = r.body.models.filter((m) => m.id !== 'default');
    // A failed refresh keeps the list it already had.
    entry.status = entry.ok || entry.status === 'ready' ? 'ready' : 'failed';
    store.changed();
    return entry.models;
  });
  return entry.promise;
}

export const findModel = (provider, id) => modelsOf(provider)?.models.find((m) => m.id === id) ?? null;

/** A work's actual model comes first; providers may list the requested alias instead of the resolved id. */
export const sessionModel = (s) => {
  const family = s.provider === 'claude' ? /^claude-(opus|sonnet|haiku)(?:-|$)/.exec(s.model ?? '')?.[1] : null;
  return (findModel(s.provider, s.model) ?? findModel(s.provider, s.requestedModel) ?? findModel(s.provider, family)) ?? null;
};
export const sessionEfforts = (s) => sessionModel(s)?.efforts ?? [];

/** An unsent choice is local to this work; opening its screen never changes its saved effort. */
export const composerChoice = (s) => ({ ...s, effort: store.composerEfforts.get(s.id) ?? s.effort });

/** A provider's recommended model at a middle effort (or its own default while the list is not known). */
export function defaultChoice(provider) {
  const list = modelsOf(provider)?.models ?? [];
  const own = list.find((m) => m.isDefault) ?? list[0];
  const first = findModel(provider, own?.newer) ?? own;
  return first ? { provider, model: first.id, effort: midEffort(first) } : { provider, model: '', effort: '' };
}

/** Switch to model `m` of `provider`: the effort is kept when the new model has it, else the middle one. */
export const withModel = (choice, provider, m) => ({ provider, model: m.id, effort: keepEffort(m, choice.effort) });

/** A remembered choice, checked against what the provider offers now: an older model gives its successor, one that is gone the default. */
export function stillValid(choice, provider) {
  if (!choice || choice.provider !== provider) return defaultChoice(provider);
  const entry = modelsOf(provider);
  if (choice.model === '' || entry?.status !== 'ready') return choice;
  const had = findModel(provider, choice.model);
  const newer = findModel(provider, had?.newer);
  if (had) return newer ? withModel(choice, provider, newer) : choice;
  return defaultChoice(provider);
}
