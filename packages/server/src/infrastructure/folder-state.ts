// What git says has changed in a folder, taken twice and compared: which files changed while work ran there.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** One repository at one moment: its commit, and each changed file with a mark that moves when the file is written. */
export interface RepoState {
  root: string;
  head: string;
  files: Record<string, string>;
}

const TIMEOUT_MS = 5000;
/** More changed files than this are not listed one by one. */
const FILES_MAX = 2000;

const git = (args: string[], cwd: string): Promise<string | null> =>
  new Promise((ok) => execFile('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8', windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, (e, out) => ok(e ? null : out)));

async function repoState(root: string): Promise<RepoState | null> {
  const [head, status] = await Promise.all([git(['rev-parse', 'HEAD'], root), git(['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', '.'], root)]);
  if (status === null) return null;
  const top = (await git(['rev-parse', '--show-toplevel'], root))?.trim() || root;
  const files: Record<string, string> = {};
  for (const line of status.split('\0').filter(Boolean).slice(0, FILES_MAX)) {
    const path = line.slice(3);
    let mark = '';
    try { const s = statSync(join(top, path)); mark = `${s.mtimeMs}:${s.size}`; } catch {}
    files[path] = `${line.slice(0, 2)}:${mark}`;
  }
  return { root, head: head?.trim() ?? '', files };
}

/** The folder's repository, or those directly inside it. Null: git does not know this folder, so nothing can be told. */
export async function folderState(root: string): Promise<RepoState[] | null> {
  const own = await repoState(root);
  if (own) return [own];
  let inside: string[] = [];
  try { inside = readdirSync(root, { withFileTypes: true }).filter((f) => f.isDirectory() && existsSync(join(root, f.name, '.git'))).map((f) => join(root, f.name)).slice(0, 20); } catch {}
  const all = (await Promise.all(inside.map(repoState))).filter((s) => s !== null);
  return all.length ? all : null;
}

/** What changed between two states of the same folder: files written, added or removed since, and whether commits were made. */
export function changesSince(before: RepoState[], after: RepoState[]): { files: string[]; committed: string[] } {
  const files: string[] = [];
  const committed: string[] = [];
  for (const b of before) {
    const a = after.find((x) => x.root === b.root);
    if (!a) continue;
    if (a.head !== b.head) committed.push(b.root);
    for (const path of new Set([...Object.keys(a.files), ...Object.keys(b.files)])) if (a.files[path] !== b.files[path]) files.push(before.length > 1 ? join(b.root, path) : path);
  }
  return { files: files.sort(), committed };
}
