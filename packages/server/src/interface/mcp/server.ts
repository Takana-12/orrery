// The agents' way in: MCP over HTTP (the "streamable HTTP" transport, without sessions or streams: each request is
// answered by itself). Only the protocol is here; what the tools do is in application/agent-tools.ts.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AgentTools } from '../../application/agent-tools.ts';
import { json, readBody } from '../http/io.ts';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];

export async function answerMcp(tools: AgentTools, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const work = tools.workOf(req.headers.authorization);
  if (!work) return json(res, 401, { error: 'unauthorized' });
  // No stream to listen to, no session to end.
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
  const m = await readBody(req).catch(() => null);
  const fail = (code: number, message: string) => json(res, 200, { jsonrpc: '2.0', id: m?.id ?? null, error: { code, message } });
  if (!m || typeof m !== 'object' || typeof m.method !== 'string') return fail(-32600, 'invalid request');
  // A notification is only taken note of.
  if (m.id === undefined) return void res.writeHead(202).end();
  const done = (result: unknown) => json(res, 200, { jsonrpc: '2.0', id: m.id, result });
  switch (m.method) {
    case 'initialize':
      return done({
        protocolVersion: VERSIONS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'orrery', version: '1' },
        instructions: 'Orrery（この作業を動かしているアプリ）の道具。ワークスペース（作業フォルダ）の一覧を見る、フォルダを新しく作る・今あるものを登録する。',
      });
    case 'ping':
      return done({});
    case 'tools/list':
      return done({ tools: tools.tools });
    case 'tools/call':
      try {
        return done({ content: [{ type: 'text', text: tools.call(work, String(m.params?.name), m.params?.arguments ?? {}) }] });
      } catch (e) {
        return done({ content: [{ type: 'text', text: String((e as Error)?.message ?? e) }], isError: true });
      }
    default:
      return fail(-32601, `unknown method: ${m.method}`);
  }
}
