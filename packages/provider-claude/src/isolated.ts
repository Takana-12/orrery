// A conversation that sees only what it is handed: no project or user settings, no memory, no MCP servers, no web, and
// either no tools at all or reading inside one folder. Used by the council (provider-shared/src/council.ts), whose
// readers must differ by what they can see: "not told" is not enough, it has to be out of reach.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { deleteSession, query } from '@anthropic-ai/claude-agent-sdk';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { ownedSpawn } from '#host';
import type { Answer, Ask, Opening, Runner, Screen, Talk } from '../../provider-shared/src/council.ts';
import { cleanChildEnv } from './clean-env.ts';

const READING = ['Read', 'Glob', 'Grep'];
/** How the CLI hands back an answer in a given shape. */
const ANSWERING = 'StructuredOutput';

const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** Why this tool call may not run, or null when it may. `root` is the one folder that may be read (null: nothing). */
export function refusal(root: string | null, tool: string, input: Record<string, unknown>): string | null {
  if (tool === ANSWERING) return null;
  if (!root || !READING.includes(tool)) return 'この道具は使えません。渡された資料だけで判断してください。';
  const outside = '作業フォルダの外は読めません。';
  const real = realpathSync(root);
  for (const key of ['file_path', 'path']) {
    const v = input[key];
    if (typeof v !== 'string' || !v) continue;
    const full = resolve(real, v);
    let target = full;
    // Follow links, so that one inside the folder cannot lead out of it. A path that is not there is judged as written.
    try { target = realpathSync(full); } catch {}
    if (!inside(real, target)) return outside;
  }
  // A pattern can name a place as well as a path can.
  for (const key of tool === 'Glob' ? ['pattern'] : ['glob']) {
    const v = input[key];
    if (typeof v === 'string' && (isAbsolute(v) || /^[a-z]:/i.test(v) || v.split(/[\\/]/).includes('..'))) return outside;
  }
  return null;
}

const MEDIA: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const picture = (x: Screen): unknown => {
  const type = MEDIA[extname(x.path).toLowerCase()];
  if (!type) throw new Error(`画像として送れない形式です: ${x.path}`);
  return { type: 'image', source: { type: 'base64', media_type: type, data: readFileSync(x.path).toString('base64') } };
};

export interface IsolatedOptions {
  model: string;
  effort: string;
  /** One call that takes longer than this is given up. */
  timeoutMs?: number;
  /** Everything the process reports, for the record of what a conversation could see and what it did. */
  onMessage?: (name: string, message: any) => void;
  onSpawn?: (pid: number) => void;
}

export class IsolatedRunner implements Runner {
  private readonly o: IsolatedOptions;
  constructor(o: IsolatedOptions) {
    this.o = o;
  }

  open({ name, system, codeRoot, schema }: Opening): Talk {
    const o = this.o;
    // Without code there is still a working folder: an empty one, belonging to nothing.
    const empty = codeRoot ? null : mkdtempSync(join(tmpdir(), 'orrery-council-'));
    const cwd = realpathSync(codeRoot ?? empty!);
    let sessionId: string | null = null;

    const ask = async (a: Ask): Promise<Answer> => {
      async function* input(): AsyncGenerator<SDKUserMessage> {
        yield { type: 'user', message: { role: 'user', content: [...(a.screens ?? []).map(picture), { type: 'text', text: a.text }] }, parent_tool_use_id: null } as SDKUserMessage;
      }
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 15 * 60_000);
      try {
        const q = query({
          prompt: input(),
          options: {
            cwd,
            model: o.model,
            effort: o.effort as any,
            systemPrompt: system,
            settingSources: [],
            strictMcpConfig: true,
            tools: codeRoot ? READING : [],
            hooks: { PreToolUse: [{ hooks: [async (i: any) => {
              const why = refusal(codeRoot ? cwd : null, i.tool_name, i.tool_input ?? {});
              return why ? { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: why } } : {};
            }] }] },
            canUseTool: async (tool, toolInput) => {
              const why = refusal(codeRoot ? cwd : null, tool, toolInput);
              return why ? { behavior: 'deny', message: why } : { behavior: 'allow', updatedInput: toolInput };
            },
            outputFormat: { type: 'json_schema', schema },
            ...(a.maxUsd !== undefined ? { maxBudgetUsd: a.maxUsd } : {}),
            ...(sessionId ? { resume: sessionId } : {}),
            env: { ...cleanChildEnv(), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
            abortController: ac,
            spawnClaudeCodeProcess: (p) => {
              const child = spawn(p.command, p.args, { cwd: p.cwd, env: p.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, signal: p.signal, ...ownedSpawn });
              if (child.pid) o.onSpawn?.(child.pid);
              return child;
            },
          },
        });
        for await (const m of q as AsyncIterable<any>) {
          o.onMessage?.(name, m);
          if (typeof m.session_id === 'string' && m.session_id) sessionId = m.session_id;
          if (m.type !== 'result') continue;
          const spent = { costUsd: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, calls: 1 };
          for (const u of Object.values(m.modelUsage ?? {}) as any[]) {
            spent.inputTokens += (u.inputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0);
            spent.cachedTokens += u.cacheReadInputTokens ?? 0;
            spent.outputTokens += u.outputTokens ?? 0;
          }
          spent.costUsd = m.total_cost_usd ?? 0;
          // A resumed conversation reports its whole cost so far: only what this call added is new.
          const added = { ...spent, costUsd: spent.costUsd - before.costUsd, inputTokens: spent.inputTokens - before.inputTokens, cachedTokens: spent.cachedTokens - before.cachedTokens, outputTokens: spent.outputTokens - before.outputTokens };
          const cumulative = added.costUsd >= 0 && spent.inputTokens + spent.cachedTokens >= before.inputTokens + before.cachedTokens;
          if (cumulative) before = spent;
          if (m.subtype === 'error_max_budget_usd') return { value: null, spent: cumulative ? added : spent, cut: true };
          if (m.subtype !== 'success' || m.is_error) throw new Error(`${name}: ${m.subtype} ${String(m.result ?? m.errors ?? '').slice(0, 300)}`);
          return { value: m.structured_output ?? null, spent: cumulative ? added : spent };
        }
        throw new Error(`${name}: 答えが返る前に終わりました`);
      } finally {
        clearTimeout(timer);
      }
    };
    let before = { costUsd: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0 };

    return {
      ask,
      close: async () => {
        // Nothing of it stays among the human's own conversations.
        if (sessionId) await deleteSession(sessionId).catch(() => {});
        if (empty) try { rmSync(empty, { recursive: true, force: true }); } catch {}
      },
    };
  }
}
