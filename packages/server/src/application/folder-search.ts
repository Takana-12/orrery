// Finding the folder a request belongs in when it fits no workspace: first by the request's own words (a folder named
// outright, or a path written in it), then by the helper model, which is shown what folders there are. Nothing is
// registered here: that happens when work starts there (or the human says so), so looking leaves no trace. Only folders
// that are on this computer are ever answered, never something a model made up. The one exception says so: a new folder,
// for what is begun from nothing, inside one that is there.
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { readFolder } from '#core';
import { shortPath, type WorkFolder, type WorkFolders } from '../infrastructure/work-folders.ts';
import type { Assistant } from './assistant.ts';
import { HttpError } from './errors.ts';
import type { Routing } from './routing.ts';
import type { Runtime } from './runtime.ts';
import { goodFolderName, holdsAll, liesIn } from './workspace-entry.ts';

export interface FoundFolder {
  /** Stands for the folder where a path must not be taken from outside (the phone). Known only once it was offered. */
  key: string;
  path: string;
  name: string;
  /** The folder it lies in, as short as it can be said. */
  where: string;
  /** It is not there yet: it is made when work starts in it. */
  make?: true;
}

/** How many folders the helper is shown: projects first, then the others, those nearest the top first. */
const SHOWN = { projects: 200, others: 150 };
/** Folders a new one could be made in. */
const PARENTS = 10;
const OFFERED = 2;
const TEXT_MAX = 8000;
/** A path as it is written in a sentence; Japanese may follow it without a space. */
const PATH = /(?<![\w.~:/\\-])(?:[A-Za-z]:[\\/]|~[\\/]|\/(?=\w))[^\s"'`「」『』（）()、。,<>|?*]+/g;

const isFolder = (path: string): Promise<boolean> => stat(path).then((s) => s.isDirectory(), () => false);
const depth = (path: string): number => path.split(sep).length;

export class FolderSearch {
  private readonly rt: Runtime;
  private readonly d: { folders: Pick<WorkFolders, 'list'>; assistant: Pick<Assistant, 'findFolder'>; routing: Pick<Routing, 'places' | 'briefs'> };
  /** What was offered: key -> the folder. */
  private readonly offered = new Map<string, FoundFolder>();

  constructor(rt: Runtime, d: FolderSearch['d']) {
    this.rt = rt;
    this.d = d;
  }

  private known(): string[] {
    return [...this.rt.core.state.projects.values()].map((p) => p.rootPath);
  }

  /** As it is offered; null when it is gone, is a workspace by now, or holds everything the human has. */
  private async offer(path: string): Promise<FoundFolder | null> {
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (holdsAll(path) || this.known().some((k) => same(k, path)) || !(await isFolder(path))) return null;
    return this.keep(path);
  }
  private keep(path: string, make = false): FoundFolder {
    const key = createHash('sha256').update(path).digest('hex').slice(0, 24);
    const f: FoundFolder = { key, path, name: basename(path), where: shortPath(dirname(path), homedir()), ...(make ? { make } : {}) };
    this.offered.set(key, f);
    return f;
  }
  /** A folder that is to be made. One of that name may be there already: then that one is offered. */
  private async offerNew({ parent, name }: { parent: string; name: string }): Promise<FoundFolder | null> {
    if (!goodFolderName(name) || !(await isFolder(parent))) return null;
    const path = join(parent, name);
    return (await stat(path).then(() => true, () => false)) ? this.offer(path) : this.keep(path, true);
  }

  /** Where the human's work lies, most of it first: the folders around the workspaces, then around the projects found. */
  private parents(all: WorkFolder[]): string[] {
    const known = this.known();
    const count = new Map<string, number>();
    const add = (path: string, n: number) => {
      const beside = dirname(path);
      if (dirname(beside) !== beside && !known.some((k) => liesIn(beside, k))) count.set(beside, (count.get(beside) ?? 0) + n);
    };
    for (const k of known) add(k, 3);
    for (const f of all) if (f.project) add(f.path, 1);
    return [...count].sort((a, b) => b[1] - a[1]).slice(0, PARENTS).map(([path]) => path);
  }
  private async offers(paths: string[]): Promise<FoundFolder[]> {
    return (await Promise.all([...new Set(paths)].map((p) => this.offer(p)))).filter((f) => f !== null).slice(0, OFFERED);
  }

  /** The folder an offer stood for. */
  folderOf(key: unknown): FoundFolder {
    const f = this.offered.get(String(key ?? ''));
    if (!f) throw new HttpError(409, 'フォルダの候補が古くなりました。もう一度送って選び直してください');
    return f;
  }

  /** The folders whose paths stand in the text. */
  private async written(text: string): Promise<string[]> {
    const out: string[] = [];
    for (const [raw] of [...text.matchAll(PATH)].slice(0, 5)) {
      const full = raw.startsWith('~') ? join(homedir(), raw.slice(1)) : raw;
      if (!isAbsolute(full)) continue;
      // "C:\dev\fooで直して": what is not a folder's name is taken off the end, but never a whole part of the path.
      const least = Math.max(full.lastIndexOf('/'), full.lastIndexOf('\\')) + 1;
      for (let end = full.length; end > least; end--) {
        if (!(await isFolder(full.slice(0, end)))) continue;
        out.push(resolve(full.slice(0, end)));
        break;
      }
    }
    return out;
  }

  /**
   * By the request's words alone, without an AI. `folder`: named outright, work may start there after the usual moment.
   * `near`: named, but the human should say. `only`: the text is nothing but the name.
   */
  async named(input: { text?: unknown }): Promise<{ folder: FoundFolder | null; near: FoundFolder[]; only: boolean }> {
    const text = String(input.text ?? '').trim().slice(0, TEXT_MAX);
    if (!text) throw new HttpError(400, '依頼が空です');
    const written = await this.offers(await this.written(text));
    if (written.length) return { folder: null, near: written, only: false };
    const r = readFolder(text, this.d.routing.places(), await this.d.folders.list(this.known()));
    return { folder: r.sure ? await this.offer(r.sure) : null, near: r.sure ? [] : await this.offers(r.near), only: r.only };
  }

  /**
   * The helper model's search. Never fails: without an answer there is nothing to offer. `sure`: the first is plainly
   * the one, and work may start there after a moment in which it can be stopped. A new folder is only ever offered.
   */
  async search(input: { text?: unknown }): Promise<{ folders: FoundFolder[]; sure: boolean }> {
    const text = String(input.text ?? '').trim().slice(0, TEXT_MAX);
    if (!text) throw new HttpError(400, '依頼が空です');
    const all = await this.d.folders.list(this.known());
    const top = (list: WorkFolder[], max: number) => list.sort((a, b) => depth(a.path) - depth(b.path) || b.at - a.at).slice(0, max);
    const shown = [...top(all.filter((f) => f.project), SHOWN.projects), ...top(all.filter((f) => !f.project), SHOWN.others)];
    const parents = this.parents(all);
    if (!shown.length && !parents.length) return { folders: [], sure: false };
    const guess = await this.d.assistant.findFolder({ text, projects: this.d.routing.briefs(), folders: shown, parents }, { ...this.rt.core.state.settings.voice.plannerAi }).catch(() => null);
    if (guess?.make) {
      const made = await this.offerNew(guess.make);
      return { folders: made ? [made] : [], sure: false };
    }
    const folders = await this.offers(guess?.folders ?? []);
    return { folders, sure: !!guess?.sure && !!folders.length && folders[0]!.path === guess.folders[0] };
  }
}
