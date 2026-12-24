// The folders on this computer that work could be done in, for a request that fits no workspace yet. Only names are
// listed, and of a project its own one line about itself; nothing is written, and no link is followed. Kept only
// for the few seconds one request needs it: a folder made just now is found too.
import type { Dirent } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';

/** Where to begin, and the names directly inside it that are the system's, not the human's. */
export interface FolderRoot {
  path: string;
  skip: string[];
}

export interface WorkFolder {
  path: string;
  name: string;
  /** It has what a project has at its top (.git, package.json ...). Otherwise a folder that merely holds files. */
  project: boolean;
  /** What it says it is, in a line ('' = nothing). */
  about: string;
  at: number;
}

const DEPTH = 5;
const KEEP_MS = 15_000;
/** A disk that answers slowly must not hold a request back: what was found by then is what there is. */
const LOOK_MS = 6000;
const MAX_DIRS = 12_000;
const AT_ONCE = 24;
const MARKS = new Set(['.git', 'package.json', 'pyproject.toml', 'requirements.txt', 'cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'cmakelists.txt', 'makefile', 'gemfile', 'composer.json', 'pubspec.yaml', 'deno.json', 'projectsettings', 'claude.md', 'agents.md', '.claude', 'platformio.ini']);
const MARK_ENDS = /\.(sln|slnx|csproj|xcodeproj|xcworkspace|uproject|ino|code-workspace)$/;
/** Made by tools, never where work is asked for. */
const NOT_WORK = new Set(['node_modules', 'bower_components', 'vendor', 'venv', 'env', 'site-packages', '__pycache__', 'dist', 'build', 'out', 'target', 'bin', 'obj', 'temp', 'tmp', 'cache', 'caches', 'logs', 'worktrees']);

const key = (path: string): string => path.replace(/[\\/]+$/, '').toLowerCase();
const within = (path: string, root: string): boolean => key(path) === key(root) || key(path).startsWith(key(root) + sep);

/** The first line that says something in the folder's README, or its package.json's description. */
async function aboutOf(dir: string, entries: Dirent[]): Promise<string> {
  const find = (re: RegExp) => entries.find((e) => e.isFile() && re.test(e.name))?.name;
  const head = async (name: string): Promise<string> => {
    const path = join(dir, name);
    const s = await stat(path);
    // Kept in the cloud only: reading it would fetch it.
    if (s.size > 1024 && s.blocks === 0) return '';
    const f = await open(path);
    try {
      const { buffer, bytesRead } = await f.read(Buffer.alloc(3000), 0, 3000, 0);
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await f.close();
    }
  };
  const said: string[] = [];
  try {
    const pack = find(/^package\.json$/i);
    const d = pack && /"description"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(await head(pack))?.[1];
    if (d) said.push(d);
  } catch {}
  try {
    const readme = find(/^readme(\.\w+)?$/i);
    if (readme) said.push(...(await head(readme)).split(/\r?\n/).map((l) => l.replace(/^[#>\s*-]+|[*`]/g, '').trim()).filter((l) => l && !/^[<![|=-]|="/.test(l)).slice(0, 2));
  } catch {}
  return said.join(' ／ ').replace(/\s+/g, ' ').slice(0, 160);
}

export class WorkFolders {
  private readonly roots: () => FolderRoot[];
  private last: { at: number; sig: string; list: Promise<WorkFolder[]> } | null = null;

  constructor(roots: () => FolderRoot[]) {
    this.roots = roots;
  }

  /** `known`: the workspaces there are (neither they nor what is in them is listed). Those around them are looked at too. */
  list(known: string[]): Promise<WorkFolder[]> {
    const sig = known.map(key).sort().join('|');
    if (this.last?.sig !== sig || Date.now() - this.last.at > KEEP_MS) this.last = { at: Date.now(), sig, list: this.look(known) };
    return this.last.list;
  }

  private async look(known: string[]): Promise<WorkFolder[]> {
    const until = Date.now() + LOOK_MS;
    const roots = this.roots();
    // Where the human keeps one workspace, others lie beside it. A disk's own top is no such place.
    for (const k of known) {
      const beside = dirname(k);
      if (dirname(beside) !== beside && !roots.some((r) => within(beside, r.path))) roots.push({ path: beside, skip: [] });
    }
    const isRoot = new Set(roots.map((r) => key(r.path)));
    const isKnown = new Set(known.map(key));
    const seen = new Set<string>();
    const found: { folder: WorkFolder; entries: Dirent[] }[] = [];
    let line: { path: string; depth: number; skip: Set<string> | null }[] = roots.map((r) => ({ path: r.path, depth: 0, skip: new Set(r.skip.map((s) => s.toLowerCase())) }));
    const visit = async ({ path, depth, skip }: { path: string; depth: number; skip: Set<string> | null }) => {
      const entries = await readdir(path, { withFileTypes: true }).catch(() => null);
      if (!entries) return [];
      const root = isRoot.has(key(path));
      const names = entries.map((e) => e.name.toLowerCase());
      const project = !root && names.some((n) => MARKS.has(n) || MARK_ENDS.test(n));
      // A worktree or submodule belongs to another folder: its .git is a file.
      if (!root && entries.some((e) => e.name === '.git' && !e.isDirectory())) return [];
      // Near the top a folder may hold nothing but folders and still be where one thing is worked on.
      if (!root && (project || (depth <= 2 && entries.length > 0) || entries.some((e) => e.isFile() && !/^(\.|desktop\.ini$|thumbs\.db$)/i.test(e.name)))) {
        const at = await stat(path).then((s) => s.mtimeMs, () => 0);
        found.push({ folder: { path, name: basename(path), project, about: '', at }, entries });
      }
      if (project || depth >= DEPTH) return [];
      return entries.filter((e) => e.isDirectory() && !/^[.$~]/.test(e.name) && !NOT_WORK.has(e.name.toLowerCase()) && !skip?.has(e.name.toLowerCase())).map((e) => ({ path: join(path, e.name), depth: depth + 1, skip: null }));
    };
    while (line.length && seen.size < MAX_DIRS && Date.now() < until) {
      const now = line.splice(0, AT_ONCE).filter((x) => !seen.has(key(x.path)) && (isRoot.has(key(x.path)) || !isKnown.has(key(x.path))));
      for (const x of now) seen.add(key(x.path));
      let slow: NodeJS.Timeout | undefined;
      const next = await Promise.race([Promise.all(now.map(visit)), new Promise<never[]>((ok) => { slow = setTimeout(ok, Math.max(0, until - Date.now()), []); })]);
      clearTimeout(slow);
      line = line.concat(next.flat());
    }
    const projects = found.filter((f) => f.folder.project).sort((a, b) => b.folder.at - a.folder.at).slice(0, 200);
    await Promise.race([Promise.all(projects.map(async (f) => { f.folder.about = await aboutOf(f.folder.path, f.entries); })), new Promise((ok) => setTimeout(ok, 1500).unref())]);
    return found.map((f) => f.folder);
  }
}

/** `path` as it is written from the nearest of `roots` (shorter, and says where it lies). */
export const shortPath = (path: string, home: string): string => (within(path, home) ? join('~', relative(home, path)) : path);
