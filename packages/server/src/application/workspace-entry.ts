// How a folder becomes a workspace: the one way in for the page, the phone and the agents. It may be made on the way.
// Folders the human opens are taken as they are; one that an agent or a helper model came up with is checked first.
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, parse, resolve, sep } from 'node:path';
import { HttpError } from './errors.ts';
import { message } from './runtime.ts';
import type { Runtime } from './runtime.ts';

export interface EntryInput {
  path: string;
  name?: string;
  /** What is done there: decides which requests go there later. Kept as it is when the workspace had one. */
  description?: string;
  /** Make the folder when it is not there. */
  create?: boolean;
}

export interface Entered {
  projectId: string;
  name: string;
  path: string;
  /** The folder was made just now. */
  made: boolean;
  /** It was a workspace before. */
  known: boolean;
}

const low = (path: string): string => path.toLowerCase();
/** `path` is `root` or lies in it. */
export const liesIn = (path: string, root: string): boolean => low(path) === low(root) || low(path).startsWith(low(root.endsWith(sep) ? root : root + sep));
/** A disk's top, or a folder that holds everything the human has: no place for one thing. */
export const holdsAll = (path: string): boolean => dirname(path) === path || liesIn(homedir(), path);

/** Can a folder be called this, on Windows and macOS alike? */
export const goodFolderName = (name: string): boolean =>
  name.length > 0 && name.length <= 60 && !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && !/^[.\s]|[.\s]$/.test(name) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);

export class WorkspaceEntry {
  private readonly rt: Runtime;
  /** Orrery's own data, with the worktrees that come and go. */
  private readonly home: string;

  constructor(rt: Runtime, home: string) {
    this.rt = rt;
    this.home = home;
  }

  list(): { id: string; name: string; path: string; description: string }[] {
    return [...this.rt.core.state.projects.values()].map((p) => ({ id: p.id, name: p.name, path: p.rootPath, description: p.description ?? '' }));
  }

  add({ path, name, description, create }: EntryInput): Entered {
    const { core } = this.rt;
    const root = resolve(path);
    let made = false;
    if (!existsSync(root) && create) {
      if (!goodFolderName(basename(root))) throw new HttpError(400, `フォルダの名前に使えません: ${basename(root)}`);
      try {
        mkdirSync(root, { recursive: true });
      } catch (e) {
        throw new HttpError(400, `フォルダを作れませんでした: ${message(e)}`);
      }
      made = true;
    }
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new HttpError(400, `フォルダが見つかりません: ${root}`);
    const before = core.state.projects.size;
    const projectId = core.addProject(name?.trim() || basename(root), root);
    const p = core.state.projects.get(projectId)!;
    if (description?.trim() && !p.description) core.setProjectOptions(projectId, { description: description.trim() });
    return { projectId, name: p.name, path: p.rootPath, made, known: core.state.projects.size === before };
  }

  /** The same for a path an agent gave. */
  addForAgent(input: EntryInput): Entered {
    // "/c/dev" is absolute to Windows, too, but means C:\c\dev there.
    if (!isAbsolute(input.path) || (sep === '\\' && parse(input.path).root.length < 2)) throw new HttpError(400, `フォルダは、${sep === '\\' ? 'ドライブ名から始まる' : ''}絶対パスで渡してください: ${input.path}`);
    const root = resolve(input.path);
    if (holdsAll(root)) throw new HttpError(400, `範囲が広すぎるため、ワークスペースにできません: ${root}`);
    if (liesIn(root, this.home)) throw new HttpError(400, `Orrery が管理するフォルダ（作業ごとの worktree など、あとで消えるもの）は、ワークスペースにできません: ${root}`);
    return this.add(input);
  }
}
