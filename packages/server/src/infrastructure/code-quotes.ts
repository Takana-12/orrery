// Is a quotation really in the code? Used to check the facts a council's change of mind rests on.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { plain, type FindInCode } from '../../../provider-shared/src/council.ts';

const SKIP = new Set(['.git', 'node_modules', 'dist', 'release', '.control-room']);
const MAX_FILE = 1024 * 1024;

/** The folder is read once, on the first question. A quote counts only when one file holds all of it. */
export function findInCode(root: string | null): FindInCode {
  let texts: string[] | null = null;
  const load = (dir: string, out: string[]): string[] => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() ? SKIP.has(e.name) : !e.isFile()) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) load(p, out);
      else if (statSync(p).size <= MAX_FILE) {
        const t = readFileSync(p, 'utf8');
        if (!t.includes('\0')) out.push(plain(t));
      }
    }
    return out;
  };
  return async (quote) => {
    if (!root) return false;
    texts ??= load(root, []);
    return texts.some((t) => t.includes(quote));
  };
}
