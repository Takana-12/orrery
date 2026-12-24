// Deciding where a request goes. Only the request's own words start work by themselves: it must begin by naming its
// workspace (core place.ts). Everything else is a question to the human, with the likeliest workspaces to pick from:
// first what past requests were like (at once), then the helper model's opinion (seconds later). When the human's pick
// shows that a misheard name was meant, the name is remembered for that workspace.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { aliasToLearn, foldName, mentionedPlaces, readPlace, type Place, type PlaceReading } from '#core';
import type { PlaceGuessInput } from '../../../provider-shared/src/place-plan.ts';
import type { Assistant } from './assistant.ts';
import { HttpError } from './errors.ts';
import { PlaceHistory } from './place-history.ts';
import { mustProject } from './runtime.ts';
import type { Runtime } from './runtime.ts';

/** How many workspaces are offered at most, and how many of them come from past requests (the rest is the helper's to fill). */
export const OFFERED = 3;
const FROM_HISTORY = 2;
/** The repositories inside a workspace's folder are looked up again after this long. */
const INSIDE_KEEP_MS = 10 * 60_000;
const TEXT_MAX = 8000;

export type RouteAnswer = PlaceReading & {
  /** Workspaces to offer, likeliest first (empty when the place is known). */
  candidates: string[];
};

/** Names of the git repositories directly inside a folder that is not one itself. */
function reposInside(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true }).filter((f) => f.isDirectory() && existsSync(join(root, f.name, '.git'))).map((f) => f.name).slice(0, 40);
  } catch {
    return [];
  }
}

export class Routing {
  private readonly rt: Runtime;
  private readonly assistant: Assistant;
  private readonly inside = new Map<string, { at: number; names: string[] }>();
  private history = new PlaceHistory();
  private historyUpTo = 0;

  constructor(rt: Runtime, assistant: Assistant) {
    this.rt = rt;
    this.assistant = assistant;
  }

  /** Every workspace with all it can be called. */
  places(): Place[] {
    const now = Date.now();
    return [...this.rt.core.state.projects.values()].map((p) => {
      let known = this.inside.get(p.id);
      if (!known || now - known.at > INSIDE_KEEP_MS) this.inside.set(p.id, (known = { at: now, names: reposInside(p.rootPath) }));
      return { id: p.id, name: p.name, rootPath: p.rootPath, aliases: p.aliases ?? [], inside: known.names };
    });
  }

  private rank(text: string, places: Place[]): string[] {
    const { state } = this.rt.core;
    for (const r of this.rt.store.firstRequests(this.historyUpTo)) {
      this.historyUpTo = r.seq;
      const s = state.sessions.get(r.sessionId);
      // A schedule's own instruction is not something the human asks here.
      if (s && !s.scheduleId && state.projects.has(s.projectId)) this.history.add(s.projectId, r.text, s.createdAt);
    }
    return this.history.rank(text, places.map((p) => p.id), Date.now(), mentionedPlaces(text, places));
  }

  /** Where a request goes, from its words alone. Quick: no AI is asked. */
  route(input: { text?: unknown }): RouteAnswer {
    const text = String(input.text ?? '').trim().slice(0, TEXT_MAX);
    if (!text) throw new HttpError(400, '依頼が空です');
    const places = this.places();
    const r = readPlace(text, places);
    if (r.kind === 'named' || r.kind === 'name') return { ...r, candidates: [] };
    const near = r.kind === 'unknown' ? r.near : [];
    const ids = [...new Set([...near, ...this.rank(text, places)])];
    return { ...r, candidates: ids.slice(0, FROM_HISTORY) };
  }

  /** Every workspace as the helper model is told of it. */
  briefs(): PlaceGuessInput['projects'] {
    const { state } = this.rt.core;
    const sessions = [...state.sessions.values()].sort((a, b) => b.createdAt - a.createdAt);
    return [...state.projects.values()].map((p) => ({
      id: p.id, name: p.name, path: p.rootPath, description: p.description ?? '', aliases: p.aliases ?? [],
      recent: sessions.filter((s) => s.projectId === p.id && !s.scheduleId).slice(0, 10).map((s) => state.tasks.get(s.taskId)?.title ?? '').filter(Boolean),
    }));
  }

  /**
   * The helper model's opinion on a request whose words do not say where it goes: workspaces to offer besides those
   * in `shown`, and the words it took for a name. Never fails: without an answer, past requests fill the rest.
   */
  async suggest(input: { text?: unknown; shown?: unknown }): Promise<{ candidates: string[]; said: string }> {
    const text = String(input.text ?? '').trim().slice(0, TEXT_MAX);
    if (!text) throw new HttpError(400, '依頼が空です');
    const { state } = this.rt.core;
    const shown = (Array.isArray(input.shown) ? input.shown.map(String) : []).filter((id) => state.projects.has(id)).slice(0, OFFERED);
    const guess = await this.assistant.guessPlace({ text, projects: this.briefs() }, { ...state.settings.voice.plannerAi }).catch(() => null);
    const more = [...(guess?.projectIds ?? []), ...this.rank(text, this.places())];
    return { candidates: [...new Set([...shown, ...more])].slice(0, OFFERED), said: guess?.said ?? '' };
  }

  /**
   * The human put request `text` in `projectId`: remember a misheard name in it (`said`: what the helper took for the
   * name). `wrong`: the workspace that name had led to, when an alias was what misled. Answers what was learnt.
   */
  learn(input: { text?: unknown; projectId?: unknown; said?: unknown; wrong?: { projectId?: unknown; heard?: unknown } }): { alias: string | null } {
    const projectId = String(input.projectId ?? '');
    mustProject(this.rt, projectId);
    const { state } = this.rt.core;
    const wrongId = String(input.wrong?.projectId ?? '');
    const heard = String(input.wrong?.heard ?? '').trim();
    const wrong = state.projects.get(wrongId);
    // An alias that led to the wrong place moves to the right one. A workspace's own name stays what it is.
    if (wrong && heard && wrongId !== projectId) {
      const k = foldName(heard);
      const kept = (wrong.aliases ?? []).filter((a) => foldName(a) !== k);
      if (kept.length === (wrong.aliases ?? []).length) return { alias: null };
      this.rt.core.setProjectOptions(wrongId, { aliases: kept });
      return { alias: this.remember(projectId, heard) };
    }
    const alias = aliasToLearn(String(input.text ?? '').slice(0, TEXT_MAX), projectId, this.places(), typeof input.said === 'string' ? input.said : '');
    return { alias: alias && this.remember(projectId, alias) };
  }

  private remember(projectId: string, alias: string): string {
    const p = this.rt.core.state.projects.get(projectId)!;
    this.rt.core.setProjectOptions(projectId, { aliases: [...(p.aliases ?? []), alias] });
    return alias;
  }

  /** Forget one alias (the human took back what was learnt). */
  forget(projectId: string, alias: unknown): void {
    mustProject(this.rt, projectId);
    const k = foldName(String(alias ?? ''));
    const p = this.rt.core.state.projects.get(projectId)!;
    this.rt.core.setProjectOptions(projectId, { aliases: (p.aliases ?? []).filter((a) => foldName(a) !== k) });
  }
}
