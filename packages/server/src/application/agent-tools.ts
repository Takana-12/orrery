// What the agents Orrery starts can do in Orrery itself: see its workspaces and add one (interface/mcp speaks the
// protocol). Each piece of work gets its own key to them, so what an agent did stands in that work's record. The key
// opens these tools only, never the page's API, and none is any good after Orrery is started again.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ToolServer } from '#core';
import type { Journal } from './journal.ts';
import type { Runtime } from './runtime.ts';
import type { WorkspaceEntry } from './workspace-entry.ts';

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
}

const TOOLS: Tool[] = [
  {
    name: 'list_workspaces',
    description: 'Orrery に登録されているワークスペース（作業フォルダ）の一覧。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'ワークスペースの一覧', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'add_workspace',
    description: 'フォルダを Orrery のワークスペースとして登録する。登録したフォルダは、人が新しい作業の行き先に選べるようになり、依頼の自動の振り分け先にもなる。人に頼まれたときや、独立して続けていくもの（新しいアプリなど）の場所を用意したときに使う。一時的なフォルダや、今のワークスペースの一部は登録しない。登録済みなら何も変えない。今の作業の作業フォルダは変わらない。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'フォルダの絶対パス' },
        name: { type: 'string', description: '表示する名前（省略するとフォルダ名）' },
        description: { type: 'string', description: '何をする場所か。依頼を振り分ける手がかりになる（1〜2文）' },
        create: { type: 'boolean', description: 'フォルダが無ければ作る。省略すると、無いフォルダはエラーになる' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: { title: 'ワークスペースを追加', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

export class AgentTools {
  private readonly rt: Runtime;
  private readonly entry: WorkspaceEntry;
  private readonly journal: Pick<Journal, 'write'>;
  private readonly secret = randomBytes(32);
  private url: string | null = null;
  readonly tools = TOOLS;

  constructor(rt: Runtime, entry: WorkspaceEntry, journal: Pick<Journal, 'write'>) {
    this.rt = rt;
    this.entry = entry;
    this.journal = journal;
  }

  /** They are reachable at `url` from now on (null: no longer). */
  attach(url: string | null): void {
    this.url = url;
  }

  private sign(sessionId: string): string {
    return createHmac('sha256', this.secret).update(sessionId).digest('base64url');
  }

  /** What a piece of work's agent needs to reach them. Undefined while nothing listens. */
  serverFor(sessionId: string): ToolServer | undefined {
    return this.url ? { name: 'orrery', url: this.url, headers: { authorization: `Bearer ${sessionId}.${this.sign(sessionId)}` }, freely: ['list_workspaces'] } : undefined;
  }

  /** The work a key belongs to; null: not one of ours. */
  workOf(authorization: string | undefined): string | null {
    const m = /^Bearer ([\w-]+)\.([\w-]+)$/.exec(authorization ?? '');
    if (!m) return null;
    const [got, want] = [Buffer.from(m[2]!), Buffer.from(this.sign(m[1]!))];
    return got.length === want.length && timingSafeEqual(got, want) && this.rt.core.state.sessions.has(m[1]!) ? m[1]! : null;
  }

  /** Answers what the agent is told. Throws, with words for the agent, when it cannot be done. */
  call(sessionId: string, tool: string, args: Record<string, unknown>): string {
    if (tool === 'list_workspaces') {
      const here = this.rt.core.state.sessions.get(sessionId)?.projectId;
      return JSON.stringify(this.entry.list().map(({ id, name, path, description }) => ({ name, path, ...(description ? { description } : {}), ...(id === here ? { current: true } : {}) })));
    }
    if (tool !== 'add_workspace') throw new Error(`知らない道具です: ${tool}`);
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const path = text(args.path, 1000);
    if (!path) throw new Error('path（フォルダの絶対パス）を渡してください');
    const r = this.entry.addForAgent({ path, name: text(args.name, 80), description: text(args.description, 600), create: args.create === true });
    if (r.known) return `すでにワークスペースです（変更なし）: ${r.name}（${r.path}）`;
    const said = `${r.made ? 'フォルダを作り、' : ''}ワークスペース「${r.name}」を追加しました（${r.path}）`;
    this.journal.write(sessionId, 'system', `エージェントが${said}`);
    return said;
  }
}
