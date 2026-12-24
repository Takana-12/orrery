// What an agent may do by itself in work that was steered from the phone while 厳格モード is on (chosen at the PC), whatever a
// saved allow rule or the agent's own reviewer says: reading, and editing the work's own files. An allow list, so a deletion
// hidden in a script is asked about without having to be recognised as one. Without 厳格モード the work's own approval setting
// stands, normally the agent's review, for everything: pushing, deleting and sending too.
// Pure: it decides, the provider adapter enforces (provider-claude: a PreToolUse hook), the phone words it.
export type GuardLevel = 'strict';

/** What makes a request one the human must look at twice: allowing it takes a second tap on the phone. */
export type RiskKind = 'delete' | 'push' | 'deploy' | 'send';

/**
 * Tools that change nothing outside the conversation. Subagents are here because each of their own calls is judged too.
 * Not here on purpose: WebFetch (an address can carry anything out: that is sending) and Skill (one may run commands of
 * its own while it is being loaded).
 */
const READING = new Set([
  'Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'WebSearch', 'ToolSearch',
  'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList', 'TaskOutput', 'BashOutput', 'TaskStop', 'KillShell',
  'Task', 'Agent', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode',
]);
const EDITING = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** Folders and files that make something run later (hooks, agent settings): writing them is not "just an edit". */
const RUNS_LATER = new Set(['.git', '.claude', '.codex', '.husky', '.vscode', '.idea', '.mcp.json', '.envrc', '.gitmodules', '.gitattributes']);

/** True when writing this path could make something run by itself later. Segments are compared the way Windows opens them. */
export function runsLater(path: string): boolean {
  const drive = /^[A-Za-z]:[\\/]/.test(path) ? path.slice(2) : path;
  if (drive.includes(':')) return true; // an alternate data stream, or nothing we understand
  return drive.split(/[\\/]+/).some((s) => RUNS_LATER.has(s.replace(/[. ]+$/, '').toLowerCase()) || /~\d/.test(s));
}

/**
 * 厳格モード: must the human decide on this call? `inWorkspace` says whether a path (as the tool names it) is an ordinary file
 * inside the folders the work may edit: links resolved, and nothing that runs later (runsLater, below the folder).
 */
export function guardedCallNeedsHuman(tool: string, input: Record<string, unknown>, inWorkspace: (path: string) => boolean): boolean {
  // A path on another machine (two slashes, a server's name): merely reading it signs in to that server.
  if (READING.has(tool)) return [input.file_path, input.path, tool === 'Glob' ? input.pattern : null].some((p) => typeof p === 'string' && /^[\\/]{2}/.test(p));
  if (EDITING.has(tool)) {
    const path = input.file_path ?? input.notebook_path;
    return typeof path !== 'string' || !path || !inWorkspace(path);
  }
  if (tool === 'Bash') return typeof input.command !== 'string' || !onlyReads(input.command, 'sh');
  if (tool === 'PowerShell') return typeof input.command !== 'string' || !onlyReads(input.command, 'ps');
  return true; // MCP tools, and any tool this version does not know
}

const SH_READS = new Set(['ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'stat', 'which', 'whoami', 'du', 'df', 'echo', 'grep', 'basename', 'dirname', 'realpath', 'cd', 'true']);
const PS_READS = new Set(['get-childitem', 'get-content', 'get-item', 'get-location', 'select-string', 'test-path', 'resolve-path', 'measure-object', 'set-location', 'write-output', 'ls', 'dir', 'cat', 'type', 'gc', 'gci', 'pwd', 'echo', 'cd']);
const GIT_READS = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'blame', 'describe', 'shortlog']);

/** A command line made only of commands that read. Anything it cannot take apart with certainty is "no". */
export function onlyReads(line: string, shell: 'sh' | 'ps'): boolean {
  const parts = takeApart(line, shell);
  if (!parts) return false;
  return parts.every((words) => {
    const [name, ...args] = words;
    if (!name || words.some((w) => /^[\\/]{2}/.test(w))) return false;
    if (name === 'git') {
      // `git branch` and `git remote` only as they list; options before the subcommand (-c, --exec-path) can run things.
      if (args[0] === 'branch') return args.slice(1).every((a) => ['-a', '-r', '-v', '-vv', '--list', '--show-current'].includes(a));
      if (args[0] === 'remote') return args.length === 1 || (args.length === 2 && args[1] === '-v');
      // git accepts shortened options: --outp=file writes a file, too.
      return GIT_READS.has(args[0] ?? '') && !args.some((a) => /^--(?!oneline$)(o|e|textc|cont|show-s)/.test(a));
    }
    return shell === 'sh' ? SH_READS.has(name) : PS_READS.has(name.toLowerCase());
  });
}

/**
 * Split a command line at | && || ; into words, understanding plain quotes only. Null for anything else that a shell
 * gives a meaning to: substitution, variables, redirection to a file, escapes, blocks, background, several lines.
 */
function takeApart(line: string, shell: 'sh' | 'ps'): string[][] | null {
  // The one redirection that writes nowhere, so commands that quieten their errors are not asked about.
  const src = line.trim().replace(/(^|\s)2>(&1|\/dev\/null|\$null)(?=\s|$)/g, ' ');
  if (!src || /[\r\n\0]/.test(src) || /[\u2018-\u201f]/.test(src)) return null; // PowerShell reads curly quotes as quotes
  const parts: string[][] = [[]];
  let word: string | null = null;
  const endWord = () => {
    if (word !== null) parts.at(-1)!.push(word);
    word = null;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "'" || c === '"') {
      const end = src.indexOf(c, i + 1);
      if (end < 0) return null;
      const inside = src.slice(i + 1, end);
      if (c === '"' && /[$`]/.test(inside)) return null;
      if (c === '"' && shell === 'sh' && inside.includes('\\')) return null;
      word = (word ?? '') + inside;
      i = end;
    } else if (c === ' ' || c === '\t') endWord();
    else if (c === '|' || c === '&' || c === ';') {
      const double = src[i + 1] === c;
      if (c === '&' && !double) return null; // background, or PowerShell's call operator
      endWord();
      if (double) i++;
      if (!parts.at(-1)!.length) return null;
      parts.push([]);
    } else if (/[$`(){}<>!#@%^=]/.test(c) && !((c === '=' || c === '@' || c === '^') && word !== null)) return null;
    else if (c === '\\' && shell === 'sh') return null;
    else word = (word ?? '') + c;
  }
  endWord();
  return parts.at(-1)!.length ? parts : null;
}

const RISKS: [RiskKind, RegExp][] = [
  ['push', /\bgit\b[^|;&\n]*\bpush\b|\bgh\b[^|;&\n]*\s(pr|repo|release|api|workflow)\b/i],
  ['deploy', /\bdeploy|\b(vercel|netlify|wrangler|firebase|terraform|kubectl|helm|flyctl|fly|serverless|pulumi)\b|\b(npm|pnpm|yarn|cargo|twine)\s+(\w+\s+)?(publish|upload)\b|\b(npm|pnpm|yarn|bun)\s+(run\s+)?[\w:-]*(release|publish)|\bdocker\s+push\b/i],
  ['delete', /\b(rm|rmdir|unlink|shred|del|erase|rd|Remove-Item|Clear-Content|rimraf)\b|\bgit\s+(clean|rm|worktree\s+remove|stash\s+(drop|clear))\b|\b(rmtree|rmSync|unlinkSync|os\.remove)\b|\bDelete\(|\bgit\s+reset\s+--hard|\bgit\s+(branch|tag)\s+(-d|-D|--delete)\b|\bgit\s+(checkout|restore)\s+(--\s|\.)|\bfind\b.*\s-delete\b|\b(DROP|TRUNCATE)\s+(TABLE|DATABASE|SCHEMA)\b|\bDELETE\s+FROM\b/i],
  ['send', /\bgh\b[^|;&\n]*\s(issue|gist|secret|variable)\b|\bsend-email\b|\b(curl|wget|scp|sftp|rsync|ssh|sendmail|mailx?|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|Send-MailMessage)\b/i],
];

/** What a request would do that is hard to take back, as far as its words show. Empty does not mean harmless. */
export function risksOf(tool: string, subject: string | null, changes?: { kind: string }[] | null): RiskKind[] {
  const out = new Set<RiskKind>();
  if (changes?.some((c) => c.kind === 'delete')) out.add('delete');
  if (tool.startsWith('mcp')) {
    const does = tool.split('__').at(-1)!; // not the server's own name: "postgres" posts nothing
    if (/delete|remove|trash|purge|archive/i.test(does)) out.add('delete');
    if (/send|post|reply|forward|publish|create|comment|invite|share/i.test(does)) out.add('send');
    if (/deploy/i.test(does)) out.add('deploy');
  } else if (!changes?.length && tool !== 'ExitPlanMode') for (const [kind, re] of RISKS) if (subject && re.test(subject)) out.add(kind);
  return [...out];
}
