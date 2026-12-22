// How well requests find their workspace, measured on the human's own past requests with the very code the app runs
// (Routing, readPlace, PlaceHistory and, with --ai, the real helper model: costs a little plan usage).
//   node packages/server/test/place-live.ts <copy of control-room.sqlite> [--from 230] [--ai] [--out result.json]
// Give it a COPY: opening a database writes to it, and the app's own is refused.
// Each request is judged as on the day it was made: only workspaces, requests and titles from before it are known, so
// no request is ever judged with its own help. What is not measured: aliases (none existed), and the descriptions of
// workspaces are today's. The workspace the work was started in is taken as right, unless the human moved it since;
// a request asked word for word before is left out, and so is what a schedule started.
//   --from N   judge from the Nth piece of work on (earlier ones are only known, not judged)
//   --ai       also ask the helper for those that would be asked about, two at a time (about 3 s each)
import { writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { ControlCore } from '#core';
import type { ProviderSink } from '#core';
import { ClaudeAdapter } from '#provider-claude';
import { Assistant } from '../src/application/assistant.ts';
import type { Placement } from '../src/application/placements.ts';
import { Routing } from '../src/application/routing.ts';
import type { Runtime } from '../src/application/runtime.ts';
import { SqliteStore } from '../src/infrastructure/sqlite-store.ts';

const args = process.argv.slice(2);
const valueOf = (flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const file = resolve(args[0] ?? '');
if (!args[0] || file.toLowerCase().includes(`${sep}agentcontrolroom${sep}`)) {
  console.error('履歴DBのコピーを渡してください（アプリが使っているDBは開きません）');
  process.exit(1);
}
const from = Number(valueOf('--from') ?? 0);
const store = new SqliteStore(file);
const { state } = new ControlCore({ store, onEvent: () => {} });
const firsts = store.firstRequests();
const textOf = new Map(firsts.map((r) => [r.sessionId, r.text]));
const moved = new Map(store.readPlacements<Placement>().flatMap((p) => (p.movedTo ? [[p.sessionId, p.movedTo] as const] : [])));

const adapter = args.includes('--ai') ? new ClaudeAdapter(new Proxy({}, { get: () => () => '' }) as unknown as ProviderSink) : null;
const none = { extractPreferences: async () => null, tunePreferences: async () => null };
const real = Date.now;

/** The app as it was just before `at`: what Routing sees of it. */
function asOf(at: number): Routing {
  const projects = new Map([...state.projects].filter(([, p]) => p.createdAt <= at));
  const sessions = new Map([...state.sessions].filter(([, s]) => s.createdAt < at && !moved.has(s.id)));
  const rt = {
    core: { state: { projects, sessions, tasks: state.tasks, settings: state.settings } },
    store: { firstRequests: (after = 0) => firsts.filter((r) => r.seq > after && sessions.has(r.sessionId)) },
  } as unknown as Runtime;
  const helper = adapter ? { guessPlace: (...a: Parameters<ClaudeAdapter['guessPlace']>) => adapter.guessPlace(...a) } : {};
  return new Routing(rt, new Assistant(rt, none as never, { claude: { ...none, ...helper } }));
}

interface Case { n: number; at: number; text: string; right: string; kind: string; went: string; offered: string[]; ms: number; helped: boolean }
const seen = new Set<string>();
const cases: Case[] = [];
const work = [...state.sessions.values()].sort((a, b) => a.createdAt - b.createdAt);
for (const [n, s] of work.entries()) {
  const text = (textOf.get(s.id) ?? '').trim();
  const again = seen.has(text);
  seen.add(text);
  if (n < from || !text || again || s.scheduleId || moved.has(s.id) || !state.projects.has(s.projectId)) continue;
  Date.now = () => s.createdAt;
  const r = asOf(s.createdAt).route({ text });
  Date.now = real;
  const went = r.kind === 'named' ? r.projectId : '';
  cases.push({ n, at: s.createdAt, text, right: s.projectId, kind: r.kind, went, offered: r.candidates, ms: 0, helped: false });
}

const asked = cases.filter((c) => !c.went);
if (adapter) {
  const queue = [...asked];
  const start = real();
  await Promise.all([0, 1].map(async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const t = real();
      // (Its own clock only orders by "last used" when the helper gives no answer: a rare fallback.)
      const r = await asOf(c.at).suggest({ text: c.text, shown: c.offered });
      c.ms = real() - t;
      c.helped = c.ms < 19_500;
      c.offered = r.candidates;
      if (queue.length % 20 === 0) console.log(`残り${queue.length}件 (${Math.round((real() - start) / 1000)}秒)`);
    }
  }));
  await (adapter as { shutdown?: () => Promise<void> }).shutdown?.();
}

const name = (id: string): string => state.projects.get(id)?.name ?? '?';
const share = (a: number, b: number): string => `${a}/${b}${b ? ` (${Math.round((100 * a) / b)}%)` : ''}`;
function report(title: string, list: Case[]): void {
  const went = list.filter((c) => c.went);
  const ask = list.filter((c) => !c.went);
  const wrong = went.filter((c) => c.went !== c.right);
  console.log(`\n${title}: ${list.length}件`);
  console.log(`  そのまま始まる ${share(went.length, list.length)}、うち間違い ${wrong.length}件`);
  console.log(`  聞く ${share(ask.length, list.length)}（分割案 ${ask.filter((c) => c.kind === 'split').length}件）`);
  for (const k of [1, 2, 3]) console.log(`  聞いたとき、正解が候補${k}つ目までにある ${share(ask.filter((c) => c.offered.slice(0, k).includes(c.right)).length, ask.length)}`);
  const ms = ask.map((c) => c.ms).filter(Boolean).sort((a, b) => a - b);
  if (ms.length) console.log(`  候補がそろうまで 中央値 ${(ms[ms.length >> 1]! / 1000).toFixed(1)}秒、9割が ${(ms[Math.floor(ms.length * 0.9)]! / 1000).toFixed(1)}秒以内、時間切れ ${ask.filter((c) => !c.helped).length}件`);
  for (const c of wrong) console.log(`  間違い #${c.n}: ${name(c.went)} へ。正解 ${name(c.right)}「${c.text.replace(/\s+/g, ' ').slice(0, 80)}」`);
}
report('全部', cases);
const since = valueOf('--since');
if (since) report(`${since} 以降`, cases.filter((c) => c.at >= Date.parse(since)));
if (valueOf('--out')) writeFileSync(valueOf('--out')!, JSON.stringify(cases, null, 1));
process.exit(0);
