// Is a path really inside one of these folders? Links are followed first, so a link (or a junction) inside the work's
// folder that leads out of it does not count as inside. A path that does not exist yet is judged by its nearest folder.
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { runsLater } from '#core';

function real(path: string): string {
  const missing: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync.native(at), ...missing);
    } catch {
      // A link to something that does not exist: writing would follow it to a place we cannot name.
      if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('dangling link');
      if (dirname(at) === at) return path;
      missing.unshift(basename(at));
    }
  }
}

export function insideFolders(path: string, roots: string[], cwd?: string): boolean {
  const target = real(isAbsolute(path) ? resolve(path) : resolve(cwd ?? roots[0] ?? '.', path));
  return roots.some((root) => {
    const rel = relative(real(resolve(root)), target);
    // The real path may name what the written one hid (a link to .git): judged again, below the root only.
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !runsLater(rel);
  });
}
