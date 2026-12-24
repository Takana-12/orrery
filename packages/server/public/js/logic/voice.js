// Voice input: one layer above the screens. The human speaks; what they said becomes pieces of work, each with its
// workspace and AI decided for it, and each is started the same way typed work is (actions.startWork), so approvals
// and worktrees follow each workspace's own settings. Words that answer work already going on become a reply to it
// (actions.sendMessage), as if typed into its reply box:
//   - spoken on a piece of work's own screen (`replyTo`), all of it is a reply to that work; an AI only puts English
//     that came out as katakana back into English (and only when there is katakana or Latin in it)
//   - spoken anywhere else, the planner decides, for each part, whether it is new work or a reply to which work
//
// store.voice.phase:
//   off        the layer is closed
//   listening  the microphone is open (`live` once it really hears); ends when the key is released (mode 'hold') or
//              when the human says so (mode 'toggle', started from the button). The recording is sent on while the
//              human speaks and each piece is answered with the words so far (`feed`): `text` follows the voice
//   thinking   the words are planned (they are known already: what was said last may be read a moment more)
//   review     `tasks` are shown; the human may rewrite what each asks, and change where and who. One request that
//              named its workspace starts by itself at `leaveAt`, unless it is touched (or settings.voice.confirmNamed).
//              Where a workspace was not named, it is asked for: `candidates` are offered and nothing starts without it.
//              Several pieces of work always wait for the human's go; a reply does unless settings.voice.confirm is off
//   error      `error` says what went wrong; `text`, if any, can still be taken to the new-work box
// Every step shows at once; the server is asked afterwards. A newer start or a cancel makes older answers void (`run`).
import { api, upload } from './api.js';
import { sendMessage, startWork } from './actions.js';
import { joined, namedFolder, placeOf, sayAdded, searchFolders, spot } from './folders.js';
import { departWait, learn, place } from './departures.js';
import { store } from './store.js';
import { approvalFor, keepWorkspaces, recall as remembered } from './usual.js';
import { micGranted, micProblem, openMic } from './voice-capture.js';

/** A hold shorter than this, or a recording this quiet, is not a request: the layer just closes. */
const MIN_SECONDS = 0.4;
const MIN_PEAK = 0.02;
/** The server reads at most five minutes; stop a little before. */
const MAX_SECONDS = 290;
/**
 * What the microphone has heard is sent on at most this often while the human speaks. Each piece is answered with the
 * words so far, and the next piece goes only once that answer is in: the words keep up with the voice as closely as
 * the recogniser can read, and a slow one is never sent more than it can take.
 */
const FEED_MS = 100;
/**
 * When the human stops, the recogniser chosen in settings may still be reading what was said last (the quick one has
 * read it already). It is waited for this long; then the quick words are used.
 */
export const SETTLE_WAIT_MS = 400;

let run = 0;
let mic = null;
let limit = null;
let taskKey = 0;
/** The start of work that named its workspace, a moment from now. */
let leaving = null;
/**
 * The recording on its way to the server while it is being made: { id, mic, ok, sent, timer, busy, onLive }. `sent` is
 * the chain of pieces (each goes after the one before); `ok` turns false when a piece could not be sent, and the
 * whole recording is then sent at the end instead, as it always can be. `onLive(text)` is told the words so far.
 */
let feed = null;
/** Told when the layer is about to listen: words being dictated into a box (dictation.js) stop first. */
export const voiceHooks = { begin: null };
/** Swapped by tests: opens the microphone; says whether it opens without asking. */
export const voiceIo = { openMic, micGranted };
/** A microphone opened the moment Space went down, before it is known to be a hold: what is said from then on is kept. */
let early = null;
let earlyTimer = null;
/** An early microphone not taken by a start within this long is closed again. */
const EARLY_MS = 3000;

const closed = () => ({ phase: 'off', mode: 'hold', live: false, text: '', tasks: [], error: '', replyTo: '', leaveAt: 0, wait: 0, held: false, asked: null });
const set = (patch) => {
  store.voice = { ...store.voice, ...patch };
  store.changed();
};
const fail = (error) => set({ phase: 'error', live: false, error });

/** How loud the microphone is right now, 0..1. */
export const voiceLevel = () => mic?.level() ?? 0;

const sessionOf = (id) => (id && store.state?.sessions.find((s) => s.id === id)) || null;

/**
 * Work the words can be a reply to: what is still open (not put away, not accepted as done), most recent first, and
 * `keep` (the reply's present target) even when it is not.
 */
export function voiceReplyTargets(keep = '') {
  return (store.state?.sessions ?? []).filter((s) => s.id === keep || (!s.archived && s.completion !== 'accepted'))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/** A name for one recording, so the server can put its pieces together. */
export const newRecordingId = () => globalThis.crypto?.randomUUID?.() ?? `r${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * Send on what the microphone has heard since the last piece (`end`: this is the last one; answers with what was
 * said, waiting at most SETTLE_WAIT_MS for the chosen recogniser where a quick one has read the words already).
 */
export function pumpFeed(f, end = false) {
  const pcm = f.mic.take();
  if (!pcm.length && !end) return f.sent;
  f.sent = f.sent.then(async () => {
    if (!f.ok) return null;
    const r = await upload(`/api/voice/hear?id=${f.id}${end ? `&wait=${SETTLE_WAIT_MS}&end=1` : ''}`, pcm);
    if (r.status !== 200) f.ok = false;
    else if (!end && typeof r.body.live === 'string') f.onLive?.(r.body.live);
    return r;
  });
  return f.sent;
}

/** Start sending what microphone `m` hears, as recording `id`. Returns the feed (null: this microphone cannot hand over pieces). */
export function openFeed(id, m, onLive = null) {
  if (typeof m.take !== 'function') return null;
  const f = { id, mic: m, ok: true, sent: Promise.resolve(null), timer: null, busy: false, onLive };
  const tick = () => {
    if (f.busy) return;
    f.busy = true;
    void pumpFeed(f).finally(() => { f.busy = false; });
  };
  f.timer = setInterval(tick, FEED_MS);
  f.timer.unref?.();
  tick(); // what the early microphone kept before the layer opened
  return f;
}

/** Stop sending pieces of feed `f` (its last piece is still the caller's to send: pumpFeed(f, true)). */
export function closeFeed(f) {
  if (!f) return;
  clearInterval(f.timer);
  f.onLive = null;
}

function startFeed(id, m, mine) {
  // The words so far, while they are said. An answer that comes after the human has stopped is not shown.
  feed = openFeed(id, m, (text) => {
    if (run === mine && store.voice.phase === 'listening' && text !== store.voice.text) set({ text });
  });
}

/** Stop sending pieces. Returns the feed that was running, if any (its last piece is still the caller's to send). */
function stopFeed() {
  const f = feed;
  feed = null;
  closeFeed(f);
  return f;
}

const busy = () => store.voice.phase === 'listening' || store.voice.phase === 'thinking' || store.shuttingDown;
const shut = (opening) => void opening?.then((m) => m.cancel(), () => {});
const takeEarly = () => {
  clearTimeout(earlyTimer);
  const p = early;
  early = null;
  return p;
};

/**
 * Space went down and may be held: open the microphone now, so the first words are not lost to the wait for the hold
 * and to the microphone's own start. Only where it opens without asking (a short press must never bring up a prompt).
 * Taken by the next beginVoice; released sooner, coolVoice closes it.
 */
export function warmVoice() {
  if (early || busy() || !voiceIo.micGranted()) return;
  early = voiceIo.openMic();
  early.catch(() => {}); // the start that takes it says what went wrong
  earlyTimer = setTimeout(coolVoice, EARLY_MS);
  earlyTimer.unref?.();
}

/** The key went up before it was a hold: close the microphone opened for it. */
export function coolVoice() {
  shut(takeEarly());
}

/**
 * Start listening. `mode`: 'hold' (ends when the key is released) or 'toggle' (ends when the human says so).
 * `replyTo`: the work whose screen is open; what is said goes to it as a reply.
 */
export function beginVoice(mode = 'hold', { replyTo = '' } = {}) {
  const opening = takeEarly();
  if (busy()) return shut(opening);
  voiceHooks.begin?.();
  const mine = ++run;
  clearTimeout(leaving);
  // Spoken while "どこの作業？" is open: a workspace's name is the answer to it (see answered()).
  const v = store.voice;
  const asked = v.asked ?? (v.phase === 'review' && v.tasks.filter((t) => !t.sessionId && !t.projectId).length === 1 ? { tasks: v.tasks, text: v.text } : null);
  store.voice = { ...closed(), phase: 'listening', mode, asked, replyTo: sessionOf(replyTo) ? replyTo : '' };
  store.changed();
  // Wake the recogniser and the AI that reads the words while the human speaks (the recogniser's model is fetched the
  // first time; the layer shows how far along it is). What the plan will be asked with goes along, so the server can
  // plan ahead when the human falls silent.
  const id = newRecordingId();
  void api('/api/voice/prepare', { id, replyTo: store.voice.replyTo, lastProjectId: remembered('crProject'), usual: usualChoices() });
  (opening ?? voiceIo.openMic()).then((m) => {
    if (run !== mine || store.voice.phase !== 'listening') return void m.cancel();
    mic = m;
    startFeed(id, m, mine);
    limit = setTimeout(() => endVoice(), MAX_SECONDS * 1000);
    limit.unref?.();
    set({ live: true });
  }, (e) => {
    if (run === mine) fail(micProblem(e));
  });
}

/** The human has finished speaking: read the recording, then plan the work. */
export async function endVoice() {
  if (store.voice.phase !== 'listening') return;
  clearTimeout(limit);
  const m = mic;
  mic = null;
  if (!m) return cancelVoice(); // released before the microphone was open: nothing was heard
  const mine = run;
  const f = stopFeed();
  const rec = m.stop();
  if (rec.seconds < MIN_SECONDS || rec.peak < MIN_PEAK) return cancelVoice();
  set({ phase: 'thinking', live: false });
  // It was read while it was said, and the words are on screen: they stay there. Only what was said last may be
  // read a moment more. If the pieces did not get through, the whole recording is sent now.
  let heard = f?.ok ? await pumpFeed(f, true) : null;
  if (run !== mine) return;
  if (heard?.status !== 200) heard = await upload('/api/voice/transcribe', rec.pcm);
  if (run !== mine) return;
  if (heard.status !== 200) return fail(heard.status === 0 ? 'Orreryに接続できません' : heard.body.error || '聞き取れませんでした');
  const text = String(heard.body.text ?? '').trim();
  if (!text) return fail('聞き取れませんでした');
  set({ text });
  const target = sessionOf(store.voice.replyTo);
  if (target) return tidyReply(mine, target, text);
  if (await answered(mine, text)) return;
  await planVoice(mine, text);
}

/** What was said is a workspace's name and nothing else, and one was being asked for (here, or above the new-work box). */
async function answered(mine, text) {
  const { asked } = store.voice;
  const waiting = store.departures.findLast((d) => d.state === 'asking');
  if (!asked && !waiting) return false;
  const r = await api('/api/route', { text });
  if (run !== mine) return true;
  if (r.status !== 200 || r.body.kind !== 'name') return false;
  if (!asked) {
    cancelVoice();
    place(waiting.id, r.body.projectId);
    return true;
  }
  const tasks = asked.tasks.map((t) => (t.sessionId || t.projectId ? t : { ...t, projectId: r.body.projectId }));
  store.voice = { ...store.voice, tasks, text: asked.text, asked: null };
  // One request, and now its place: that was all it waited for.
  if (tasks.length === 1) confirmVoice();
  else set({ phase: 'review' });
  return true;
}

/**
 * A reply is sent as it was said, but recognisers write English inside Japanese badly ("プランビ"): it is put back
 * into English first. What was heard shows meanwhile; if that cannot be done, it is what is sent.
 */
async function tidyReply(mine, target, heard) {
  const r = await api('/api/voice/tidy', { text: heard, sessionId: target.id });
  if (run !== mine) return;
  const text = (r.status === 200 && String(r.body.text ?? '').trim()) || heard;
  if (text !== heard) set({ text });
  ready([replyTask(sessionOf(target.id) ?? target, text)]);
}

/** All that was said, as a reply to `s`; should it become new work instead, it starts where `s` is, with its AI. */
const replyTask = (s, prompt) => ({ key: `v${++taskKey}`, sessionId: s.id, projectId: s.projectId, extraProjectIds: [...(s.extraProjectIds ?? [])], provider: s.provider, model: s.model ?? '', effort: s.effort ?? '', prompt });

/** The plan is known: go at once, in a moment, or on the human's word (see `review` above). */
function ready(tasks) {
  store.voice = { ...store.voice, tasks, asked: null, leaveAt: 0, held: false };
  const { confirm, confirmNamed } = store.state?.settings?.voice ?? {};
  const [t] = tasks;
  const alone = tasks.length === 1;
  if (alone && t.sessionId && confirm === false) return confirmVoice();
  const goes = alone && !t.sessionId && t.sure && t.projectId && !confirmNamed;
  if (goes && confirm === false) return confirmVoice();
  set({ phase: 'review' });
  if (goes) goIn(departWait.ms);
}

/** It starts by itself in `wait` ms, unless it is touched. */
function goIn(wait) {
  const mine = run;
  clearTimeout(leaving);
  leaving = setTimeout(() => { if (run === mine && store.voice.leaveAt) confirmVoice(); }, wait);
  leaving.unref?.();
  set({ leaveAt: Date.now() + wait, wait });
}

/** The human is looking closer at the plan (or changing it): it no longer starts by itself. */
export function holdVoice() {
  store.voice.held = true;
  if (!store.voice.leaveAt) return;
  clearTimeout(leaving);
  set({ leaveAt: 0 });
}

/** Which AI the human last chose by hand in each workspace (kept by the new-work box): a hint for the planner. */
function usualChoices() {
  const out = {};
  for (const p of store.state?.projects ?? []) {
    try {
      const c = JSON.parse(remembered(`crChoiceWs:${p.id}`) ?? 'null');
      if (c && (c.provider === 'claude' || c.provider === 'codex')) out[p.id] = { provider: c.provider, model: c.model ?? '' };
    } catch {}
  }
  return out;
}

async function planVoice(mine, text) {
  const r = await api('/api/voice/plan', { text, lastProjectId: remembered('crProject'), usual: usualChoices() });
  if (run !== mine) return;
  if (r.status !== 200) return fail(r.body.error || '依頼を読み取れませんでした');
  const tasks = (r.body.tasks ?? []).map((t) => ({ key: `v${++taskKey}`, sessionId: sessionOf(t.sessionId) ? t.sessionId : '', projectId: t.projectId, extraProjectIds: [], provider: t.provider, model: t.model ?? '', effort: t.effort ?? '', prompt: t.prompt, sure: t.sure === true, candidates: t.candidates ?? [], heard: t.heard ?? '', planned: t.projectId }));
  if (!tasks.length) return fail('依頼が見つかりませんでした');
  ready(tasks);
  for (const t of tasks) if (!t.sessionId && !t.projectId) void lookForFolder(mine, t);
}

/**
 * It is not said where: perhaps in a folder that is no workspace yet. Offered with the others when it is found; the only
 * request, when the folder is sure, goes there by itself (unless new work is always to be confirmed).
 */
async function lookForFolder(mine, task) {
  const still = () => run === mine && store.voice.tasks.find((t) => t.key === task.key && !t.projectId);
  const { folder, near } = await namedFolder(task.prompt);
  if (near.length && still()) {
    still().folders = joined([], near);
    store.changed();
  }
  const { folders: found, sure } = folder ? { folders: [folder], sure: true } : still() ? await searchFolders(task.prompt) : { folders: [] };
  const t = still();
  if (!t || !found.length) return;
  if (!near.length) t.folders = joined([], found);
  const v = store.voice;
  if (sure && (!near.length || near.some((f) => f.path === found[0].path)) && v.phase === 'review' && v.tasks.length === 1 && !v.held && !store.state?.settings?.voice?.confirmNamed) {
    t.projectId = t.found = placeOf(found[0]);
    return goIn(departWait.found);
  }
  store.changed();
}

/**
 * Change where a planned piece of work goes or who does it (`patch`: { projectId, extraProjectIds } — the main
 * workspace and any others ticked with it, as in the new-work box — or { provider, model, effort }),
 * or which work it answers (`patch`: { sessionId }; '' = start it as new work).
 */
export function setVoiceTask(key, patch) {
  const t = store.voice.tasks.find((x) => x.key === key);
  if (!t) return;
  Object.assign(t, patch);
  clearTimeout(leaving);
  Object.assign(store.voice, { leaveAt: 0, held: true });
  store.changed();
}

/**
 * The human rewrote what a planned piece of work will ask, right where it is shown. Nothing on screen depends on the
 * words but the box they were typed into, so the page is not redrawn for each key.
 */
export function setVoicePrompt(key, prompt) {
  const t = store.voice.tasks.find((x) => x.key === key);
  if (t) t.prompt = prompt;
}

/** Take one planned piece of work out. The last one out closes the layer. */
export function dropVoiceTask(key) {
  const tasks = store.voice.tasks.filter((x) => x.key !== key);
  if (!tasks.length) return cancelVoice();
  set({ tasks });
}

/** Put `text` into the reply box of work `sessionId`, after what is already written there (store.composerFill). */
function fillReplyBox(sessionId, text) {
  const had = (store.composerDrafts.get(sessionId) ?? '').trim();
  store.composerDrafts.set(sessionId, had ? `${had}\n${text}` : text);
  store.composerFill.add(sessionId);
}

/** Send one reply. It shows in that work's conversation at once; refused, the words go back into its reply box. */
async function sendReply(t) {
  const r = await sendMessage(t.sessionId, t.prompt);
  if (r.status === 200) return;
  const title = sessionOf(t.sessionId)?.taskTitle ?? '作業';
  fillReplyBox(t.sessionId, t.prompt);
  store.notice(`「${title}」に送れませんでした: ${r.body.error || `送信できませんでした (${r.status})`}（話した内容は入力欄に戻してあります）`);
}

/** Work whose workspace is still to be said: nothing starts before it is. */
export const voiceAsks = () => store.voice.tasks.some((t) => !t.sessionId && !t.projectId);

/** Start every planned piece of work and send every reply. Each shows at once; the layer closes. */
export function confirmVoice() {
  if (!store.voice.tasks.length || voiceAsks()) return;
  clearTimeout(leaving);
  const heardAll = store.voice.text;
  // A request rubbed out by hand is one the human no longer wants; with none left, there is nothing to send.
  const tasks = store.voice.tasks.map((t) => ({ ...t, prompt: t.prompt.trim() })).filter((t) => t.prompt);
  if (!tasks.length) return cancelVoice();
  run++;
  store.voice = closed();
  store.changed();
  for (const t of tasks) {
    if (t.sessionId && sessionOf(t.sessionId)) {
      void sendReply(t);
      continue;
    }
    const project = spot(t.projectId);
    const title = t.prompt.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!project) { store.notice(`「${title}」はワークスペースが選ばれていないため、始めませんでした`); continue; }
    const others = (t.extraProjectIds ?? []).filter((id) => id !== t.projectId && store.state.projects.some((p) => p.id === id));
    const names = [project.name, ...others.map((id) => store.state.projects.find((p) => p.id === id).name)];
    // No `worktree`: left out, the workspace's own setting decides (Sessions.start).
    const by = t.planned === undefined ? 'manual' : t.sure && t.projectId === t.planned ? (tasks.length > 1 ? 'split' : 'named') : t.found && t.projectId === t.found ? 'found' : 'asked';
    if (by === 'asked' && !project.fresh) void learn(t.heard ? { text: heardAll, projectId: t.projectId, wrong: { projectId: t.planned, heard: t.heard } } : { text: heardAll, projectId: t.projectId });
    void startWork({ text: t.prompt, suffix: '', provider: t.provider, model: t.model, effort: t.effort, approvalMode: approvalFor(project, t.provider), codexPolicy: '', workspaces: [project.id, ...others], projectName: names.join('・'),
      ...(by === 'manual' ? {} : { placed: { by, named: t.sure ? t.planned : null, offered: t.candidates, heard: by === 'asked' ? '' : t.heard } }) }, {
      keepDraft: true,
      onProject: (id, extra) => { sayAdded(project); keepWorkspaces(id, extra); },
      onFail: (message) => store.notice(`「${title}」を始められませんでした: ${message}`),
    });
  }
}

/**
 * Hand what was heard to a box, to be corrected by hand: the reply box of the work it answers, or the new-work box.
 * Returns the address of the screen with that box (the screen opens it).
 */
export function voiceToBox() {
  const v = store.voice;
  const one = v.tasks.length === 1 ? v.tasks[0] : null;
  const text = one ? one.prompt : v.text;
  const target = sessionOf(one ? one.sessionId : v.tasks.length ? '' : v.replyTo);
  cancelVoice();
  if (target) {
    if (text) fillReplyBox(target.id, text);
    return `#/s/${target.id}`;
  }
  if (text) store.newDraft.fill = text;
  return '#/new';
}

/** Close the layer and forget what was being heard or read. */
export function cancelVoice() {
  coolVoice();
  run++;
  clearTimeout(limit);
  clearTimeout(leaving);
  stopFeed();
  mic?.cancel();
  mic = null;
  if (store.voice.phase === 'off') return;
  store.voice = closed();
  store.changed();
}
