// What a piece of work has changed, as git sees it: the files and their diffs. Reads only.
import { execFile } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ChangedFile {
  path: string;
  kind: 'add' | 'delete' | 'update';
  added: number;
  removed: number;
  /** Diff text (lines starting with + or -). Null: binary, or left out because there is too much. */
  diff: string | null;
}

export interface Changes {
  files: ChangedFile[];
  /** Files beyond the ones listed. */
  more: number;
}

const MAX_FILES = 60;
const MAX_DIFF = 30_000;
const MAX_TOTAL = 200_000;

const git = (cwd: string, args: string[]): Promise<string> =>
  new Promise((ok, fail) =>
    execFile('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (e, out) => (e ? fail(e) : ok(out))),
  );

/**
 * Changes in `cwd` since `base` (default: the last commit), uncommitted and new files included. Null: not a git folder.
 * `clean` takes secrets out, before anything is cut short (half a secret would no longer be recognised).
 */
export async function changesIn(cwd: string, base = 'HEAD', clean: (text: string) => string = (t) => t): Promise<Changes | null> {
  let patch: string;
  let fresh: string[];
  try {
    [patch, fresh] = await Promise.all([
      git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--relative', base, '--', '.']),
      git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']).then((o) => o.split('\0').filter(Boolean)),
    ]);
  } catch {
    return null;
  }
  const all = [...readPatch(patch), ...fresh.map((path) => newFile(cwd, path))].sort((a, b) => a.path.localeCompare(b.path));
  let total = 0;
  const files = all.slice(0, MAX_FILES).map((f) => {
    if (f.diff === null) return f;
    const text = clean(f.diff);
    const room = Math.min(MAX_DIFF, MAX_TOTAL - total);
    const diff = room <= 0 ? null : text.length > room ? `${text.slice(0, room)}\n…（長いため省略）` : text;
    total += diff?.length ?? 0;
    return { ...f, diff };
  });
  return { files, more: Math.max(0, all.length - MAX_FILES) };
}

export function readPatch(patch: string): ChangedFile[] {
  const out: ChangedFile[] = [];
  for (const part of patch.split(/^(?=diff --git )/m)) {
    if (!part.startsWith('diff --git ')) continue;
    const at = part.search(/^@@ /m);
    const head = at < 0 ? part : part.slice(0, at);
    const body = at < 0 ? '' : part.slice(at).replace(/\n$/, '');
    const named = (mark: string) => head.match(new RegExp(`^\\${mark}{3} "?[ab]/(.*?)"?\\t?$`, 'm'))?.[1];
    const path = named('+') ?? named('-') ?? head.match(/^diff --git "?a\/(.*?)"? "?b\//)?.[1] ?? '?';
    const lines = body.split('\n');
    out.push({
      path,
      kind: /^new file mode/m.test(head) ? 'add' : /^deleted file mode/m.test(head) ? 'delete' : 'update',
      added: lines.filter((l) => l.startsWith('+')).length,
      removed: lines.filter((l) => l.startsWith('-')).length,
      diff: at < 0 ? null : body,
    });
  }
  return out;
}

/** A file git does not know yet: all of it is new. */
function newFile(cwd: string, path: string): ChangedFile {
  const none = { path, kind: 'add' as const, added: 0, removed: 0, diff: null };
  try {
    const full = join(cwd, path);
    const st = lstatSync(full); // not followed: a link may lead anywhere
    if (!st.isFile() || st.size > 500_000) return none;
    const text = readFileSync(full);
    if (text.includes(0)) return none;
    const lines = text.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/);
    return { ...none, added: lines.length, diff: lines.map((l) => `+${l}`).join('\n') };
  } catch {
    return none;
  }
}
