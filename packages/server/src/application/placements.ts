// How each piece of work came to its workspace, and moving one that was started in the wrong place. Work that was
// placed by itself remembers what its folder looked like before it began, so that when it is moved the human can be
// told exactly what was changed there. Nothing is put back by itself: that folder may hold other work.
import { changesSince, folderState, type RepoState } from '../infrastructure/folder-state.ts';
import { HttpError } from './errors.ts';
import type { Journal } from './journal.ts';
import { mustProject, mustSession } from './runtime.ts';
import type { Runtime } from './runtime.ts';
import type { Sessions, StartSessionInput } from './sessions.ts';

/** named: the request said so. found: a folder that was no workspace, which the helper AI was sure of. asked: the human picked when asked. split: one part of a request for several places. manual: chosen beforehand. */
export const PLACED_BY = ['named', 'found', 'asked', 'split', 'manual'] as const;
export type PlacedBy = (typeof PLACED_BY)[number];

export interface Placement {
  sessionId: string;
  at: number;
  by: PlacedBy;
  /** The workspace the request's own words led to, and those that were offered: what the next evaluation compares. */
  named: string | null;
  offered: string[];
  /** The alias that led there, if one did: putting the work right moves it. */
  heard?: string;
  projectId: string;
  /** The work was to plan before it changes anything: doing it over must not start by changing things. */
  planMode?: boolean;
  /** What the folder looked like before the work began. Null: git cannot tell there. Absent: not looked at. */
  before?: RepoState[] | null;
  movedTo?: string;
}

/** What may be said with a request about how it was placed (from the page; checked here). */
export interface PlacedInput {
  by?: unknown;
  named?: unknown;
  offered?: unknown;
  heard?: unknown;
}

export interface MoveResult {
  sessionId: string;
  /** What changed in the first workspace while the work ran there. Null: git cannot tell. */
  changed: { files: string[]; committed: string[] } | null;
  /** A misheard name now remembered for the right workspace. */
  alias: string | null;
}

/** Told where a request really belonged; answers with the name learnt from it (routing.ts). */
export type Learn = (input: { text: string; projectId: string; wrong?: { projectId: string; heard: string } }) => { alias: string | null };

export class Placements {
  private readonly rt: Runtime;
  private readonly sessions: Sessions;
  private readonly journal: Journal;
  private readonly all = new Map<string, Placement>();
  /** The request exactly as it was sent (the record keeps it with secrets hidden). In memory only. */
  private readonly inputs = new Map<string, StartSessionInput>();
  private readonly learn: Learn;
  private readonly stopWaitMs: number;
  private readonly moving = new Set<string>();

  /** `stopWaitMs`: how long an agent is given to stop before the move is given up. */
  constructor(rt: Runtime, sessions: Sessions, journal: Journal, learn: Learn, stopWaitMs = 10_000) {
    this.learn = learn;
    this.stopWaitMs = stopWaitMs;
    this.rt = rt;
    this.sessions = sessions;
    this.journal = journal;
    for (const p of rt.store.readPlacements<Placement>()) this.all.set(p.sessionId, p);
  }

  /** Start work, remembering how it was placed. Placed by itself, its folder is looked at first. */
  async start(input: StartSessionInput, placed?: PlacedInput): Promise<string> {
    const by: PlacedBy = PLACED_BY.includes(placed?.by as PlacedBy) ? (placed!.by as PlacedBy) : 'manual';
    const known = (id: unknown): id is string => typeof id === 'string' && this.rt.core.state.projects.has(id);
    const root = known(input.projectId) ? this.rt.core.state.projects.get(input.projectId)!.rootPath : null;
    const before = by !== 'manual' && root ? await folderState(root) : undefined;
    const sessionId = await this.sessions.start(input);
    const p: Placement = { sessionId, at: Date.now(), by, named: known(placed?.named) ? placed.named : null, offered: (Array.isArray(placed?.offered) ? placed.offered : []).filter(known).slice(0, 5), ...(typeof placed?.heard === 'string' && placed.heard ? { heard: placed.heard.slice(0, 40) } : {}), projectId: input.projectId, ...(input.planMode ? { planMode: true } : {}), ...(before === undefined ? {} : { before }) };
    this.all.set(sessionId, p);
    this.rt.store.savePlacement(p);
    if (by !== 'manual') this.inputs.set(sessionId, input);
    return sessionId;
  }

  /** Whether the page offers to do this work over in another workspace. */
  movable(sessionId: string): boolean {
    const p = this.all.get(sessionId);
    return !!p && p.by !== 'manual' && !p.movedTo;
  }

  /** The work was started in the wrong workspace: stop it, say what it changed there, and start the same request in the right one. */
  async move(sessionId: string, projectId: string): Promise<MoveResult> {
    const { rt } = this;
    const s = mustSession(rt, sessionId);
    mustProject(rt, projectId);
    const p = this.all.get(sessionId);
    if (!p || !this.movable(sessionId)) throw new HttpError(409, 'この作業は、別のワークスペースでやり直せません');
    if (projectId === s.projectId) throw new HttpError(400, 'いまと同じワークスペースです');
    if (this.moving.has(sessionId)) throw new HttpError(409, 'やり直しの準備をしています');
    const input = this.inputs.get(sessionId);
    const prompt = input?.prompt ?? rt.store.firstRequest(sessionId);
    if (!prompt?.trim()) throw new HttpError(409, '元の依頼の記録が残っていないため、やり直せません');
    this.moving.add(sessionId);
    try {
      const active = () => ['running', 'waiting_for_user', 'queued'].includes(rt.core.state.sessions.get(sessionId)?.lifecycle ?? '');
      if (active()) {
        await this.sessions.interrupt(sessionId).catch(() => {});
        for (const until = Date.now() + this.stopWaitMs; active() && Date.now() < until; ) await new Promise((r) => setTimeout(r, 100));
        // Two agents on the same request, one of them in the wrong repository, is what must not happen.
        if (active()) throw new HttpError(409, '元の作業を止められませんでした。元の作業を中断してから、もう一度試してください');
      }
      this.sessions.cancelDeferred(sessionId); // words held for the work that is being left
      if (rt.adapters[s.provider].isLive(sessionId)) await this.sessions.stop(sessionId);
      const from = rt.core.state.projects.get(s.projectId)!;
      const to = rt.core.state.projects.get(projectId)!;
      // A worktree of its own: the first workspace's own files were never touched.
      const own = s.cwd !== from.rootPath && p.before != null && !s.cwd.toLowerCase().startsWith(from.rootPath.toLowerCase());
      const now = own || !p.before ? null : await folderState(from.rootPath);
      const changed = own ? { files: [], committed: [] } : p.before && now ? changesSince(p.before, now) : null;
      // How freely the agent may act: the right workspace's own setting, unless this work had been given another than its workspace's.
      const approvalMode = s.approvalMode !== (from.approvalMode ?? 'auto') ? s.approvalMode : undefined;
      // Work steered from the phone is held to the same there (guard.ts).
      const next = await this.start({ projectId, provider: s.provider, prompt, model: s.requestedModel, effort: s.effort, approvalMode, planMode: p.planMode, guarded: this.sessions.guardOf(sessionId) ?? undefined, codex: input?.codex, claude: input?.claude }, { by: 'asked', named: p.named, offered: p.offered });
      p.movedTo = next;
      rt.store.savePlacement(p);
      const note = changed === null ? `${from.name} で変わったファイルは分かりません（git で管理されていないか、確かめられませんでした）。`
        : !changed.files.length && !changed.committed.length ? `${from.name} のファイルは変わっていません。`
          : [`この間に ${from.name} で変わったファイル（元には戻していません。同じ時間に動いていたほかの作業による変更も含みます）:`, ...changed.files.slice(0, 50).map((f) => `- ${f}`), changed.files.length > 50 ? `- ほか ${changed.files.length - 50}件` : '', ...changed.committed.map((r) => `コミットも増えています: ${r}`)].filter(Boolean).join('\n');
      this.journal.write(sessionId, 'system', `ワークスペースが違ったため、${to.name} でやり直しました。追加で送った指示は引き継いでいません。\n${note}`);
      this.journal.write(next, 'system', `${from.name} で始めた作業を、ここでやり直しています。\n${note}`);
      // Nothing left behind: put away (it can be brought back). Otherwise it stays in sight, with the list of what changed.
      if (changed && !changed.files.length && !changed.committed.length) await this.sessions.setArchived(sessionId, true);
      const { alias } = this.learn({ text: prompt, projectId, ...(p.heard ? { wrong: { projectId: s.projectId, heard: p.heard } } : {}) });
      return { sessionId: next, changed, alias };
    } finally {
      this.moving.delete(sessionId);
      rt.notify();
    }
  }
}
