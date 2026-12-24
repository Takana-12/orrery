// New work whose workspace was not chosen, on its way to starting. Its own words decide: they begin by naming a
// workspace (or a folder that is none yet: folders.js), and it starts there after a moment in which it can be stopped or
// sent elsewhere. So does work for which the helper AI is sure of a folder that is no workspace yet, after a longer
// moment. Anything less sure is a question, and nothing starts until the human has answered it. (The server reads the words: application/routing.ts.)
//
// store.departures: [{ id, state, ... }], oldest first. `state`:
//   reading  the words are being read (a moment)
//   leaving  `projectId` was named or found (`by`); it starts at `leaveAt`, `wait` after that was known (0: held, it
//            waits for a press)
//   asking   where? `candidates` (workspaces) and `folders` (found on this computer) are offered; `looking` while more
//            are being thought of
//   going    it starts now (the AI it goes to is being looked up)
//   split    several workspaces were named: `parts` [{ projectId, text, asked }] start together, on the human's go
// Kept in this browser until they start, so that nothing written is lost with the page; what comes back after a
// reload is always a question, never something that starts by itself.
import { api } from './api.js';
import { startWork } from './actions.js';
import { joined, namedFolder, placeOf, sayAdded, searchFolders, spot } from './folders.js';
import { store } from './store.js';
import { approvalFor, choiceFor, keep, keepWorkspaces, recall } from './usual.js';

/** How long work waits before it starts: where it was named, and where the folder was the helper AI's find. */
export const departWait = { ms: 5000, found: 10_000 };
const KEPT = 'crDepartures';
let made = 0;
const timers = new Map();

const find = (id) => store.departures.find((d) => d.id === id);
const project = (id) => store.state?.projects.find((p) => p.id === id && !p.pending);
const nameOf = (id) => spot(id)?.name ?? '';

function changed() {
  keep(KEPT, JSON.stringify(store.departures));
  store.changed();
}
function remove(d) {
  clearTimeout(timers.get(d.id));
  timers.delete(d.id);
  store.departures = store.departures.filter((x) => x !== d);
}

/**
 * Work was asked for without a workspace. `draft`: { text, suffix, ai, approvalMode, worktree, codexPolicy }, where
 * `ai` is the one the box showed, and `approvalMode` and `worktree` are given only if the human set them for this work:
 * left out, they follow the workspace it goes to.
 */
export async function depart(draft) {
  const d = { id: `d${Date.now()}-${++made}`, state: 'reading', text: draft.text, suffix: draft.suffix ?? '', ai: draft.ai ?? null, approvalMode: draft.approvalMode ?? null, worktree: draft.worktree ?? null, codexPolicy: draft.codexPolicy ?? '', projectId: '', named: null, heard: '', answer: '', candidates: [], folders: [], said: '', looking: false, by: 'named', wait: 0, leaveAt: 0, held: false, parts: [] };
  store.departures = [...store.departures, d];
  store.newDraft.prompt = '';
  changed();
  const r = await api('/api/route', { text: d.text });
  if (!find(d.id)) return;
  // The words could not be read: still only a question, with the workspaces used most recently.
  if (r.status !== 200) return ask(d, recent());
  const a = r.body;
  if (a.kind === 'name') {
    const waiting = store.departures.findLast((x) => x.state === 'asking');
    if (waiting) { remove(d); return void place(waiting.id, a.projectId); }
    giveBack(d);
    store.newDraft.error = `${nameOf(a.projectId)}で何をするかも書いてください`;
    return changed();
  }
  if (a.kind === 'named') {
    d.named = a.projectId;
    d.heard = a.alias ? a.heard : '';
    return leave(d, a.projectId);
  }
  if (a.kind === 'split') {
    Object.assign(d, { state: 'split', candidates: a.candidates, parts: a.parts.map((p) => ({ ...p, asked: false })) });
    return changed();
  }
  // No workspace is named. A folder that is none yet may be: "diaryboxで、…" goes there and makes it one.
  const f = await namedFolder(d.text);
  if (!find(d.id)) return;
  if (f.folder) {
    d.folders = [f.folder];
    return leave(d, placeOf(f.folder));
  }
  const open = store.departures.findLast((x) => x.state === 'asking');
  if (f.only && open && !d.suffix) {
    remove(d);
    open.folders = joined(f.near, open.folders);
    return changed();
  }
  d.folders = f.near;
  // Nothing but a word that sounds like a workspace, while a question is open: most likely its answer, misheard.
  const waiting = store.departures.findLast((x) => x.state === 'asking');
  if (waiting && a.heard && a.near.length && !d.suffix && d.text.trim().replace(/[。.!、,\s]+$/u, '') === a.heard) {
    remove(d);
    waiting.candidates = [...new Set([...a.near, ...waiting.candidates])].slice(0, 3);
    waiting.answer = a.heard;
    return changed();
  }
  ask(d, a.candidates);
}

/** It is known where: off in a moment. */
function leave(d, to, by = 'named', wait = departWait.ms) {
  Object.assign(d, { state: 'leaving', projectId: to, by, wait, looking: false, leaveAt: Date.now() + wait });
  timers.set(d.id, setTimeout(() => void start(d, by), wait));
  timers.get(d.id).unref?.();
  changed();
}

/** The workspaces worked in most recently. */
function recent() {
  const ids = [...(store.state?.sessions ?? [])].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).map((s) => s.projectId);
  return [...new Set([...ids, ...(store.state?.projects ?? []).map((p) => p.id)])].filter((id) => project(id)).slice(0, 3);
}

/**
 * Ask where it belongs: the first ones at once; the helper model's opinion fills the rest when it comes. Meanwhile it is
 * also looked for among the folders that are no workspace yet. When that finds it for sure it goes there by itself, unless
 * the human is choosing already or the words brought up another folder.
 */
async function ask(d, candidates) {
  Object.assign(d, { state: 'asking', projectId: '', leaveAt: 0, parts: [], candidates: candidates.filter((id) => project(id)), looking: true });
  changed();
  const still = () => find(d.id) === d && d.state === 'asking';
  const near = d.folders ?? [];
  const folders = searchFolders(d.text).then(({ folders: found, sure }) => {
    if (!still()) return;
    const agreed = !near.length || near.some((f) => f.path === found[0]?.path);
    if (!near.length) d.folders = joined([], found);
    if (sure && agreed && !d.held) return leave(d, placeOf(found[0]), 'found', departWait.found);
    changed();
  });
  const r = await api('/api/route/suggest', { text: d.text, shown: d.candidates });
  if (!still()) return;
  if (r.status === 200) {
    // What is already on screen keeps its place: a button must not move under the hand.
    d.candidates = [...new Set([...d.candidates, ...r.body.candidates])].slice(0, 3);
    d.said = r.body.said ?? '';
    changed();
  }
  await folders;
  if (!still()) return;
  d.looking = false;
  changed();
}

/** Do not start by itself any more: it waits for a press (the human is looking at where else it could go). */
export function holdDeparture(id) {
  const d = find(id);
  if (d) d.held = true;
  if (d?.state !== 'leaving' || !d.leaveAt) return;
  clearTimeout(timers.get(id));
  d.leaveAt = 0;
  changed();
}

/** Start now, where its words say. */
export function goDeparture(id) {
  const d = find(id);
  if (d?.state === 'leaving') void start(d, d.leaveAt ? d.by : 'asked');
}

/** The human says where it goes (a workspace, or a folder: folders.js): it starts there at once. */
export function place(id, projectId) {
  const d = find(id);
  if (!d || !spot(projectId) || (d.state !== 'asking' && d.state !== 'leaving')) return;
  const was = d.projectId;
  d.projectId = projectId;
  // (A folder has no names of its own to learn before it is a workspace.)
  if (spot(projectId).fresh) d.named = null;
  else if (d.state === 'asking') learn({ text: d.answer || d.text, said: d.answer || d.said, projectId });
  else if (d.heard && was !== projectId) learn({ text: d.text, projectId, wrong: { projectId: was, heard: d.heard } });
  if (was !== projectId) d.heard = '';
  void start(d, 'asked');
}

/** Take it back: the words return to the new-work box, before anything written there meanwhile. */
export function cancelDeparture(id) {
  const d = find(id);
  if (!d) return;
  giveBack(d);
  changed();
}
function giveBack(d) {
  remove(d);
  const had = store.newDraft.prompt.trim();
  store.newDraft.prompt = store.newDraft.back = [d.text + d.suffix, had].filter(Boolean).join('\n\n');
}

// ---- several workspaces in one request ------------------------------------------------------------------------

export function setPart(id, at, projectId) {
  const p = find(id)?.parts[at];
  if (!p || p.projectId === projectId) return;
  Object.assign(p, { projectId, asked: true });
  changed();
}
export function dropPart(id, at) {
  const d = find(id);
  if (!d) return;
  d.parts = d.parts.filter((_, i) => i !== at);
  if (!d.parts.length) remove(d);
  changed();
}
/** It is one request after all: where? */
export function keepWhole(id) {
  const d = find(id);
  if (d?.state === 'split') void ask(d, [...new Set([...d.parts.map((p) => p.projectId).filter(Boolean), ...d.candidates])].slice(0, 3));
}
export function goParts(id) {
  const d = find(id);
  if (d?.state !== 'split' || d.parts.some((p) => !project(p.projectId))) return;
  remove(d);
  const each = d.parts.map((p) => put({ ...d, id: `d${Date.now()}-${++made}`, text: p.text, projectId: p.projectId, heard: '', parts: [] }));
  for (const p of d.parts) if (p.asked) void learn({ text: p.text, projectId: p.projectId });
  for (const x of each) void start(x, 'split');
}

// ---- starting ---------------------------------------------------------------------------------------------------

async function start(d, by) {
  clearTimeout(timers.get(d.id));
  const to = spot(d.projectId);
  if (!to) return void ask(d, recent()); // the workspace is gone
  d.state = 'going';
  changed();
  const c = d.ai ?? await choiceFor(d.projectId);
  remove(d);
  void startWork({
    text: d.text, suffix: d.suffix, provider: c.provider, model: c.model, effort: c.effort,
    approvalMode: d.approvalMode ?? approvalFor(to, c.provider), worktree: d.worktree ?? undefined, codexPolicy: d.codexPolicy,
    workspaces: [to.id], projectName: to.name,
    placed: { by, named: d.named, offered: d.candidates, heard: d.heard },
  }, {
    keepDraft: true,
    onProject: (id, extra) => { sayAdded(to); keepWorkspaces(id, extra); },
    onFail: (message) => {
      store.notice(`「${d.text.trim().replace(/\s+/g, ' ').slice(0, 40)}」を始められませんでした: ${message}（入力欄に戻してあります）`);
      giveBack(d);
      changed();
    },
  });
  changed();
}
function put(d) {
  store.departures = [...store.departures, d];
  return d;
}

/** The human put a request right: a misheard name in it is remembered, and said, with a way to take that back. */
export async function learn(input) {
  const r = await api('/api/route/learn', input);
  if (r.status === 200 && r.body.alias) learnt(input.projectId, r.body.alias);
}
export function learnt(projectId, alias) {
  store.notice(`「${alias}」を ${nameOf(projectId)} の別名として覚えました`, 'good', { label: '取り消す', run: () => forget(projectId, alias) });
}
async function forget(projectId, alias) {
  const r = await api(`/api/projects/${projectId}/forget-alias`, { alias });
  if (r.status !== 200) store.notice(`別名を取り消せませんでした: ${r.body.error || r.status}`);
}

/** Which workspace the words being written name so far ('' = none, or not surely one): shown on the box while typing. */
export async function namedIn(text) {
  if (!text.trim()) return '';
  const r = await api('/api/route', { text });
  return r.status === 200 && r.body.kind === 'named' ? r.body.projectId : '';
}

/** After the page is loaded again: what had not started yet comes back, as a question. */
export function restoreDepartures() {
  let was = [];
  try { was = JSON.parse(recall(KEPT) ?? '[]'); } catch {}
  for (const d of Array.isArray(was) ? was : []) {
    if (!d?.id || typeof d.text !== 'string' || find(d.id)) continue;
    d.held = true;
    store.departures = [...store.departures, d];
    if (d.state !== 'split') void ask(d, [...new Set([d.projectId, ...(d.candidates ?? [])])].filter(Boolean));
  }
}
