// Where a command the agent asked the human to run has to run. Agents write "`apps/web` で `npm run dev` を実行" or
// "cd backend && pytest", and a command run in the wrong folder fails (or, worse, does something else). The folder is
// decided here, before anything runs, from (strongest first):
//   1. the command itself: a leading `cd <dir> &&` (the rest then runs in that folder; if that folder is not there,
//      the command runs exactly as written, so its cd fails and nothing after it runs)
//   2. the folder the reading of the reply attached to the step (the agent said where)
//   3. what the agent wrote just before the command, said as where to run: a `cd <dir>` line (of the same code block,
//      not one joined to another command), "<dir> で実行 / で次を", "run it in <dir>", "at the repo root"
//   4. the work's folder, unless the command clearly does not belong there (no package.json for npm, no script of
//      that name, a file it names is not there, ...)
//   5. a guess, never for a command that deletes or moves things, and asked about even when the question is turned
//      off: a folder the agent named nearby that the command fits, another workspace of the work, the one sub-folder
//      (a few levels down) a project tool (npm, cargo, make, ...) says it fits
// Only folders inside the work's folders are taken from what the agent wrote.
// Nothing here runs anything: it only looks at what is on disk.
import { readdirSync, readFileSync, statSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';

export interface DirOption {
  /** Absolute path. */
  dir: string;
  /** How it is shown: relative to the work's folder when inside it. */
  label: string;
}

export interface DirChoice extends DirOption {
  /** Why this folder, in a few words for the human. */
  why: string;
  /** What actually runs there: the command without a leading `cd <dir> &&` that was used to choose the folder. */
  run: string;
  /** Folders that could be chosen instead (the chosen one first). */
  options: DirOption[];
  /**
   * The folder is a guess (the command does not fit the work's folder and nothing said where): the human is asked
   * before it runs even when the question is turned off.
   */
  ask: boolean;
}

export interface DirInput {
  command: string;
  /** The work's folder first, then the other workspaces it also works in. */
  roots: string[];
  /** The folder the reading of the reply named for this command, as written there. */
  hint?: string | null;
  /** What the agent wrote before the command (the end of it is nearest the command). */
  before?: string | null;
}

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
/** For telling two folders apart: a drive-letter path (C:\...) is the same folder whatever its letter case. */
const key = (p: string) => (/^[A-Za-z]:/.test(p) ? p.toLowerCase() : p);
const unquote = (s: string) => s.replace(/^(["'])(.*)\1$/, '$2');

/**
 * A path as written (relative to one of `roots`, or absolute, or ~) to an existing folder, or null. `within`: the
 * folder must be inside one of these (null: anywhere, for a cd the command itself starts with).
 */
function folderOf(written: string, roots: string[], within: string[] | null): string | null {
  const p = folderAnywhere(written, roots);
  return p && (!within || insideRoots(p, within)) ? p : null;
}
function folderAnywhere(written: string, roots: string[]): string | null {
  // The end of a sentence is not part of the path ("in apps/web." / 「apps/web」); `.` and `..` themselves are.
  const raw = unquote(written.trim()).replace(/[、。,:;)）」』]+$/, '').replace(/(?<=[^.\\/])\.+$/, '');
  if (!raw || raw.length > 400 || /[\0\r\n*?<>|]/.test(raw) || /^(?:\\\\|\/\/)/.test(raw) || /^[a-z]+:\/\//i.test(raw)) return null;
  if (raw === '~' || /^~[\\/]/.test(raw)) {
    const home = homedir();
    const p = resolve(home, raw.slice(2));
    return isDir(p) ? p : null;
  }
  if (isAbsolute(raw)) return isDir(raw) ? resolve(raw) : null;
  // Written relative: it must stay inside the work's folders (a stray `cd ..` does not lead out of them).
  const inside = (p: string) => roots.some((r) => {
    const rel = relative(r, p);
    return !rel.startsWith('..') && !isAbsolute(rel);
  });
  for (const r of roots) {
    const p = resolve(r, raw);
    if (inside(p) && isDir(p)) return p;
  }
  return null;
}

const LEAD_CD = /^\s*cd\s+(?:\/d\s+)?("[^"]+"|'[^']+'|[^\s&;|]+)\s*(?:&&|;)\s*(\S[\s\S]*)$/i;

/** `cd <dir> && rest` → the folder as written and the rest; null when the command does not start that way. */
export function leadingCd(command: string): { dir: string; rest: string } | null {
  const m = command.match(LEAD_CD);
  return m ? { dir: unquote(m[1]!), rest: m[2]!.trim() } : null;
}

// ---- does the command belong in a folder? ------------------------------------------------------------------------

const words = (command: string) => (command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(unquote);

function packageJson(dir: string): { scripts: Record<string, unknown> } | null {
  try {
    const j = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'));
    return { scripts: j && typeof j.scripts === 'object' && j.scripts ? j.scripts : {} };
  } catch {
    return null;
  }
}

/** Not about the package here: global installs, scaffolding, account and tool commands. */
const NODE_ELSEWHERE = /^(?:create|init|dlx|exec|x|help|login|logout|whoami|config|cache|setup|env)$/;
/** Says itself which package it works on (pnpm --filter web dev, npm --prefix app run x, yarn workspace web dev). */
const NODE_TARGETED = /^(?:-g|--global|--filter|-F|-C|--dir|--prefix|--cwd|-w|--workspace|--workspace-root|-r|--recursive|--version|-v)$/;
const NPM_BUILTIN = new Set(['install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'un', 'update', 'up', 'upgrade', 'audit', 'outdated', 'ls', 'list', 'link', 'unlink', 'pack', 'publish', 'version', 'prune', 'dedupe', 'rebuild', 'why', 'info', 'view', 'import', 'patch', 'store', 'workspace', 'workspaces', 'fund', 'doctor', 'explain', 'query', 'pkg', 'set-script', 'shrinkwrap']);
const NPM_SCRIPT_ALIASES = new Set(['test', 't', 'start', 'stop', 'restart']);

/** npm, pnpm, yarn, bun: needs a package.json here, and the script it names. Null: says nothing about the folder. */
function nodeFit(tool: string, args: string[], dir: string): boolean | null {
  const flagless = args.filter((a) => !a.startsWith('-'));
  if (args.some((a) => NODE_TARGETED.test(a) || a.startsWith('--filter=') || a.startsWith('--prefix=')) || (flagless[0] && NODE_ELSEWHERE.test(flagless[0])) || flagless[0] === 'workspace') return null;
  const pkg = packageJson(dir);
  const first = flagless[0];
  let script: string | null = null;
  if (first === 'run' || first === 'run-script') script = flagless[1] ?? null;
  else if (first && NPM_SCRIPT_ALIASES.has(first)) script = first === 't' ? 'test' : first;
  else if (first && tool !== 'npm' && !NPM_BUILTIN.has(first)) script = first; // `pnpm dev`, `yarn build`, `bun dev`
  if (!pkg) return false;
  if (!script) return true;
  if (tool === 'bun' && first !== 'run' && /[\\/.]/.test(script)) return isFile(resolve(dir, script)); // `bun index.ts`
  return Object.hasOwn(pkg.scripts, script) || (script === 'start' && isFile(resolve(dir, 'server.js'))) || (tool !== 'npm' && first !== 'run' && !!binIn(dir, script));
}
/** `pnpm vitest`, `yarn tsc`: a package's own program, found in node_modules/.bin. */
const binIn = (dir: string, name: string) => isFile(resolve(dir, 'node_modules', '.bin', name)) || isFile(resolve(dir, 'node_modules', '.bin', `${name}.cmd`));

const anyFile = (dir: string, test: (name: string) => boolean): boolean => {
  try {
    return readdirSync(dir).some(test);
  } catch {
    return false;
  }
};
const has = (...names: string[]) => (dir: string) => names.some((n) => isFile(resolve(dir, n)));

/** What marks a folder as the place for a tool (when the tool works on "the project here"). */
const MARKERS: Record<string, (dir: string, args: string[]) => boolean | null> = {
  cargo: (d, a) => (a[0] === 'install' || a[0] === 'new' || a[0] === 'init' ? null : has('Cargo.toml')(d)),
  go: (d, a) => (a[0] === 'install' || a[0] === 'version' || a[0] === 'env' ? null : a[0] === 'mod' && a[1] === 'init' ? null : has('go.mod', 'go.work')(d)),
  dotnet: (d, a) => (a[0] === 'new' || a[0] === 'tool' || a[0] === '--info' || a[0] === '--version' ? null : anyFile(d, (n) => /\.(?:sln|slnx|csproj|fsproj|vbproj)$/i.test(n))),
  make: (d) => has('Makefile', 'makefile', 'GNUmakefile')(d),
  mvn: (d) => has('pom.xml')(d),
  gradle: (d) => has('build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts')(d),
  flutter: (d, a) => (a[0] === 'create' || a[0] === 'doctor' || a[0] === 'upgrade' ? null : has('pubspec.yaml')(d)),
  dart: (d, a) => (a[0] === 'create' ? null : has('pubspec.yaml')(d)),
  poetry: (d, a) => (a[0] === 'new' || a[0] === 'init' ? null : has('pyproject.toml')(d)),
  uv: (d, a) => (a[0] === 'run' || a[0] === 'sync' || a[0] === 'add' || a[0] === 'remove' || a[0] === 'lock' ? has('pyproject.toml')(d) || (a[0] === 'run' ? null : false) : null),
  terraform: (d, a) => (a[0] === 'version' ? null : anyFile(d, (n) => /\.tf$/i.test(n))),
  wrangler: (d, a) => (a[0] === 'login' || a[0] === 'whoami' || a[0] === 'init' ? null : has('wrangler.toml', 'wrangler.json', 'wrangler.jsonc')(d)),
  firebase: (d, a) => (a[0] === 'login' || a[0] === 'init' || a[0] === 'projects:list' ? null : has('firebase.json')(d)),
  supabase: (d, a) => (a[0] === 'login' || a[0] === 'init' ? null : isDir(resolve(d, 'supabase'))),
  'docker-compose': (d, a) => (a.includes('-f') || a.includes('--file') ? null : has('compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml')(d)),
  docker: (d, a) => {
    if (a[0] === 'compose') return MARKERS['docker-compose']!(d, a.slice(1));
    if ((a[0] === 'build' || (a[0] === 'buildx' && a[1] === 'build')) && !a.includes('-f') && !a.includes('--file')) return a.includes('.') ? has('Dockerfile', 'dockerfile', 'Containerfile')(d) : null;
    return null;
  },
};

const FILE_ARG = /\.(?:py|js|mjs|cjs|ts|mts|cts|tsx|jsx|sh|bash|ps1|psm1|bat|cmd|rb|php|pl|lua|go|rs|java|kts?|json|jsonc|ya?ml|toml|txt|cfg|ini|env|lock|sql|csproj|sln|tf)$/i;

/**
 * Files and folders the command names relative to where it runs (`python scripts/build.py`, `pip install -r
 * requirements.txt`, `./run.sh`). True when one is there, false when none is, null when it names none.
 */
function pathsFit(args: string[], dir: string): boolean | null {
  const rel = args.filter((a) => !a.startsWith('-') && !/^[a-z][\w+.-]*:\/\//i.test(a) && !isAbsolute(a) && !a.startsWith('~') && !a.includes('@') && !a.includes('=') && (FILE_ARG.test(a) || /^\.\.?[\\/]/.test(a) || (/[\\/]/.test(a) && /^[\w.\-\\/]+$/.test(a))));
  if (!rel.length) return null;
  return rel.some((a) => isFile(resolve(dir, a)) || isDir(resolve(dir, a)));
}


/** Commands that delete or overwrite: never moved somewhere else on a guess. */
const DESTRUCTIVE = /^(?:rm|rmdir|del|erase|rd|remove-item|ri|mv|move|move-item|shred|truncate)$/i;
const DESTRUCTIVE_GIT = /^git\s+(?:clean|reset|checkout\s+--|restore|rm)\b/i;

/**
 * Whether `command` looks like it belongs in `dir`, and whether that was told by a project tool (npm, cargo, make, ...)
 * or only by the files it names. fit: true (what it works on is here), false (it is not), null (the command says
 * nothing about where it runs: `git status`, `gh pr merge`, `curl ...`).
 */
function fitOf(command: string, dir: string): { fit: boolean | null; tool: boolean; destructive: boolean } {
  const w = words(command);
  while (w.length && /^[A-Za-z_]\w*=/.test(w[0]!)) w.shift(); // FOO=1 npm run x
  if (!w.length) return { fit: null, tool: false, destructive: false };
  const head = w[0]!;
  const tool = basename(head).toLowerCase().replace(/\.(?:cmd|exe|bat|ps1)$/, '');
  const args = w.slice(1);
  const destructive = DESTRUCTIVE.test(tool) || DESTRUCTIVE_GIT.test(w.join(' '));
  const out = (fit: boolean | null, byTool: boolean) => ({ fit, tool: byTool && fit !== null, destructive });
  if (/^[.~]?[\\/]/.test(head) || /^[.]{1,2}[\\/]/.test(head)) return out(isFile(resolve(dir, head)), true); // ./gradlew, .\build.ps1
  if (tool === 'npm' || tool === 'pnpm' || tool === 'yarn' || tool === 'bun') return out(nodeFit(tool, args, dir), true);
  if (tool === 'npx' || tool === 'bunx' || tool === 'pnpx') {
    const own = args.find((a) => !a.startsWith('-'));
    return own && binIn(dir, own) ? out(true, true) : out(pathsFit(args, dir), false);
  }
  if ((tool === 'python' || tool === 'python3' || tool === 'py') && args[0] === '-m') return out(pathsFit(args.slice(2), dir), false);
  const marker = MARKERS[tool]?.(dir, args.filter((a) => !a.startsWith('-') || a === '-f' || a === '--file'));
  if (marker !== undefined && marker !== null) return out(marker && pathsFit(args, dir) !== false, true);
  return out(pathsFit(args, dir), false);
}

export const fitsIn = (command: string, dir: string): boolean | null => fitOf(command, dir).fit;

// ---- what the agent wrote about the folder ------------------------------------------------------------------------

interface Mention {
  dir: string;
  /** Said as the place to run ("apps/web で実行", "run it in apps/web", a cd line), not merely named. */
  strong: boolean;
  /** Where it ended in the text: the later, the nearer the command. */
  at: number;
}

const PATH_TOKEN = String.raw`(?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|[\\/])?[\w.\-@+]+(?:[\\/][\w.\-@+]+)*[\\/]?`;
/** After the folder: "で実行", "で次を", "で以下", "に移動して", "フォルダで" ... (not "で定義されている"). */
const STRONG_AFTER = /^\s*(?:の中|内|直下|配下)?\s*(?:(?:フォルダ|ディレクトリ)\s*)?(?:で\s*(?:実行|次|以下|下記|これ|この|こちら|コマンド|[:：]|$|\n)|から\s*(?:実行|次|以下)|に\s*(?:移動|cd|入って|入り)|へ\s*移動|に\s*いる\s*状態)/i;
/** Before the folder: "run ... in", "from", "cd into", "inside". */
const STRONG_BEFORE = /(?:\b(?:run|execute|type)\b[^.。\n`]{0,40}\b(?:in|inside|from|within|under)|(?:^|[.。\n]\s*)(?:from|in|inside)|\bcd\s+(?:in)?to|\bswitch\s+to|\bmove\s+(?:in)?to|\bgo\s+to)\s*(?:the\s+)?$/i;
/** "at the repository root", "ルートで": the work's folder itself. */
const ROOT_WORDS = /(?:(?:リポジトリ|プロジェクト|ワークスペース)の?\s*(?:ルート|直下|トップ)|ルート(?:フォルダ|ディレクトリ)?\s*(?:で|に戻|へ戻)|\b(?:repo(?:sitory)?|project|workspace)\s+root\b|\broot\s+(?:folder|directory)\b|\bback\s+(?:in|at|to)\s+the\s+root\b)/gi;

/** The start of a command a person would run (the same tools the page makes clickable), optionally after a cd. */
const COMMANDISH = /^(?:cd\s+\S+\s*(?:&&|;)\s*)?(?:gh|git|npm|pnpm|yarn|npx|node|python|python3|py|pip|uv|docker|docker-compose|vercel|netlify|cargo|make|dotnet|az|aws|gcloud|kubectl|terraform|supabase|firebase|wrangler|flyctl|heroku|deno|bun|go|pytest|ruff|curl|pwsh|powershell|winget|scoop|choco|code)\s+\S/;
/** Does `text` contain a command: a code span, or a line of a code block? */
function commandIn(text: string): boolean {
  for (const m of text.matchAll(/`([^`\n]+)`/g)) if (COMMANDISH.test(m[1]!.trim())) return true;
  for (const [a, b] of fences(text)) for (const l of text.slice(a, b).split('\n').slice(1)) if (COMMANDISH.test(l.trim())) return true;
  return false;
}

/** Where each fenced code block of `text` starts and ends (an unclosed one runs to the end). */
function fences(text: string): [number, number][] {
  const out: [number, number][] = [];
  let open = -1;
  for (const m of text.matchAll(/^ {0,3}(?:`{3,}|~{3,})/gm)) {
    if (open < 0) open = m.index!;
    else {
      out.push([open, m.index! + m[0].length]);
      open = -1;
    }
  }
  if (open >= 0) out.push([open, Infinity]);
  return out;
}

/**
 * Folders the agent named in `text` (what it wrote before the command), each with whether it was said as the place to
 * run. Only folders inside the work's folders count. A cd inside a code block that ends before the command was for
 * that block's lines only; a cd joined to another command (`cd x && y`) was for that command only.
 */
export function mentionsIn(text: string, roots: string[]): Mention[] {
  const out: Mention[] = [];
  const blocks = fences(text);
  const blockOf = (i: number) => blocks.find(([a, b]) => i > a && i < b) ?? null;
  const endedBlock = (i: number) => {
    const b = blockOf(i);
    return !!b && b[1] !== Infinity;
  };
  const add = (written: string, start: number, end: number, cd: boolean, from = roots) => {
    const dir = folderOf(written, from, roots);
    if (!dir) return null;
    // Said in prose, it is for the command that comes next: once another command was written after it, it is spent.
    const said = STRONG_AFTER.test(text.slice(end, end + 24)) || STRONG_BEFORE.test(text.slice(Math.max(0, start - 60), start).replace(/`$/, ''));
    const strong = cd || (said && !commandIn(text.slice(end).replace(/`[^`\n]*$/, '')));
    out.push({ dir, strong, at: end });
    return dir;
  };
  // A cd goes on from where the one before it in the same block went (cd apps/web, then cd ../api).
  let here: string | null = null;
  let hereBlock: [number, number] | null = null;
  for (const m of text.matchAll(/(?:^|[\s`>(（「])cd\s+(?:\/d\s+)?("[^"\n]+"|'[^'\n]+'|[^\s`&;|]+)([ \t]*(?:&&|;|\|\|))?/gim)) {
    const end = m.index! + m[0].length - (m[2]?.length ?? 0);
    if (m[2] || endedBlock(m.index!)) continue; // for another command, or for the lines of a block already over
    const block = blockOf(m.index!);
    if (block !== hereBlock) here = null;
    hereBlock = block;
    here = add(m[1]!, end - m[1]!.length, end, true, here ? [here, ...roots] : roots) ?? here;
  }
  for (const m of text.matchAll(/`([^`\n]{1,300})`/g)) {
    if (/^\s*cd\s/i.test(m[1]!) || endedBlock(m.index!)) continue;
    add(m[1]!, m.index!, m.index! + m[0].length, false);
  }
  // Written without backticks: only a path with a separator, so ordinary words are not taken for folders.
  for (const m of text.matchAll(new RegExp(`(?<![\\w\`/\\\\.])(${PATH_TOKEN})(?![\\w\`])`, 'g'))) {
    if (!/[\\/]/.test(m[1]!) || /cd\s+(?:\/d\s+)?$/i.test(text.slice(Math.max(0, m.index! - 6), m.index!)) || endedBlock(m.index!)) continue;
    add(m[1]!, m.index!, m.index! + m[0].length, false);
  }
  if (roots[0]) for (const m of text.matchAll(ROOT_WORDS)) out.push({ dir: roots[0], strong: true, at: m.index! + m[0].length });
  return out.sort((a, b) => a.at - b.at);
}

/**
 * What the agent wrote before the `nth` (0-based) time it wrote the command in `text`, up to a few paragraphs back
 * (a heading ends it). Without `nth`, before the last time.
 */
export function lead(text: string, command: string, nth: number | null = null): string | null {
  let i = -1;
  if (nth === null) i = text.lastIndexOf(command);
  else for (let k = 0, from = 0; k <= nth; k++, from = i + command.length) if ((i = text.indexOf(command, from)) < 0) break;
  if (i < 0) i = text.lastIndexOf(command);
  if (i < 0) return null;
  return trimLead(text.slice(0, i));
}

/** The part of what was written before a command that is about it: a few paragraphs back, from the last heading. */
export function trimLead(before: string): string {
  let t = before.slice(-700);
  const h = t.search(/\n#{1,6} [^\n]*\n(?![\s\S]*\n#{1,6} )/);
  if (h >= 0) t = t.slice(h + 1);
  return t;
}

// ---- the choice ------------------------------------------------------------------------------------------------------

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'venv', 'env', '__pycache__', 'coverage', 'bin', 'obj', 'release', 'tmp', 'temp', 'library', 'pods', 'site-packages', 'deriveddata', 'logs', 'packages-cache']);
const SCAN = { depth: 3, limit: 400, ms: 120 };
const scanned = new Map<string, { at: number; dirs: string[] }>();

/**
 * Sub-folders of `root`, nearest first, a few levels down (not hidden, not build output or dependencies). Bounded in
 * count and time, and remembered for a few seconds (the question and the run ask for the same thing).
 */
function subfolders(root: string): string[] {
  const hit = scanned.get(key(root));
  if (hit && Date.now() - hit.at < 5000) return hit.dirs;
  const out: string[] = [];
  const t0 = Date.now();
  let level = [root];
  scan: for (let d = 0; d < SCAN.depth && level.length; d++) {
    const next: string[] = [];
    for (const dir of level) {
      if (out.length >= SCAN.limit || Date.now() - t0 > SCAN.ms) break scan;
      let names: Dirent[];
      try {
        names = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const n of names) {
        if (!n.isDirectory() || n.name.startsWith('.') || SKIP.has(n.name.toLowerCase())) continue;
        const p = resolve(dir, n.name);
        out.push(p);
        next.push(p);
        if (out.length >= SCAN.limit) break scan;
      }
    }
    level = next;
  }
  scanned.set(key(root), { at: Date.now(), dirs: out });
  if (scanned.size > 20) scanned.delete(scanned.keys().next().value!);
  return out;
}

export function labelOf(dir: string, roots: string[]): string {
  const root = roots[0];
  if (root && key(resolve(dir)) === key(resolve(root))) return '作業フォルダ';
  for (const r of roots) {
    const rel = relative(r, dir);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return (r === root ? rel : `${basename(r)}${sep}${rel}`).split(sep).join('/');
    if (!rel) return basename(r);
  }
  return dir;
}

/** Is `dir` one of the work's folders or inside one? */
export function insideRoots(dir: string, roots: string[]): boolean {
  return roots.some((r) => {
    const rel = relative(r, dir);
    return !rel.startsWith('..') && !isAbsolute(rel);
  });
}

/** The folder `command` runs in, and why. Never throws: when nothing tells, it is the work's folder. */
export function chooseCommandDir(input: DirInput): DirChoice {
  const roots = input.roots.filter(isDir).map((r) => resolve(r));
  const root = roots[0] ?? resolve(input.roots[0] ?? '.');
  const scope = roots.length ? roots : [root];
  const options: DirOption[] = [];
  const offer = (dir: string) => {
    if (!options.some((o) => key(o.dir) === key(dir))) options.push({ dir, label: labelOf(dir, scope) });
  };
  const command = input.command.trim();

  // 1. `cd x && rest`: the agent said where, in the command itself. When that folder is not there, the command runs
  //    as written (its cd fails, and nothing after it runs), never the rest somewhere else.
  const cd = leadingCd(command);
  if (cd) {
    const dir = folderOf(cd.dir, scope, null);
    if (dir) {
      offer(root);
      return finish(dir, `コマンドの先頭の cd ${cd.dir} で指定されたフォルダ`, cd.rest, false);
    }
    return finish(root, `cd ${cd.dir} の行き先が見つからないため、書かれたとおりに作業フォルダから実行します（cd に失敗すると、その後は実行されません）`, command, false);
  }

  const run = command;
  const what = fitOf(run, root);
  const mentions = input.before ? mentionsIn(input.before, scope) : [];
  for (const m of [...mentions].reverse()) offer(m.dir);
  offer(root);
  for (const r of scope.slice(1)) offer(r);

  // 2. The reading of the reply attached a folder to the step.
  const hinted = input.hint ? folderOf(input.hint, scope, scope) : null;
  if (hinted) return finish(hinted, `エージェントの返答で「${input.hint}」で実行するよう書かれていたため`, run, false);

  // 3. The agent wrote where, just before the command (the nearest such words win), unless the command cannot run there.
  const strong = [...mentions].reverse().find((m) => m.strong);
  if (strong && fitsIn(run, strong.dir) !== false) {
    return finish(strong.dir, key(strong.dir) === key(root) ? 'エージェントが直前に、ルート（作業フォルダ）で実行するよう書いていたため' : `エージェントが直前に、${labelOf(strong.dir, scope)} で実行するよう書いていたため`, run, false);
  }

  // 4. The work's folder, unless the command clearly does not belong there.
  if (what.fit !== false) return finish(root, '作業フォルダ（ほかのフォルダで実行する指定がないため）', run, false);

  // 5. Somewhere the command does belong — a guess, so never for a command that deletes or moves things, and the
  //    question is asked even when it is turned off: a folder named nearby, another workspace, a sub-folder.
  if (!what.destructive) {
    const named = [...mentions].reverse().find((m) => fitsIn(run, m.dir) === true);
    if (named) return finish(named.dir, `作業フォルダでは実行できない内容で、エージェントが直前に ${labelOf(named.dir, scope)} を挙げていたため（推測）`, run, true);
    const other = scope.slice(1).find((r) => fitOf(run, r).fit === true && fitOf(run, r).tool);
    if (other) return finish(other, `作業フォルダでは実行できない内容で、一緒に作業しているワークスペース ${basename(other)} に合うため（推測）`, run, true);
    if (what.tool) {
      const fits: string[] = [];
      for (const r of scope) for (const d of subfolders(r)) if (fitOf(run, d).fit === true) fits.push(d);
      for (const f of fits) offer(f);
      if (fits.length) {
        const depth = (d: string) => labelOf(d, scope).split('/').length;
        const shallowest = Math.min(...fits.map(depth));
        const near = fits.filter((d) => depth(d) === shallowest);
        if (near.length === 1) return finish(near[0]!, `作業フォルダでは実行できない内容で、合うフォルダが ${labelOf(near[0]!, scope)} だけだったため（推測）`, run, true);
        return finish(root, `作業フォルダでは実行できないかもしれません。合いそうなフォルダが複数あります（${near.map((d) => labelOf(d, scope)).join('、')}）`, run, true);
      }
    }
  }
  return finish(root, '作業フォルダ（ほかに合うフォルダが見つからなかったため）', run, false);

  function finish(dir: string, why: string, runs: string, ask: boolean): DirChoice {
    options.unshift({ dir, label: labelOf(dir, scope) });
    const seen = new Set<string>();
    const opts = options.filter((o) => !seen.has(key(o.dir)) && (seen.add(key(o.dir)), true)).slice(0, 8);
    return { dir, label: opts[0]!.label, why, run: runs, ask, options: opts };
  }
}
