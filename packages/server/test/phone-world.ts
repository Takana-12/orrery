// An Orrery with a stand-in agent and a stand-in Tailscale, for the phone's tests: the real app, database, rules and
// phone server; no agent is started and nothing leaves this computer.
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProviderSink, StartSessionRequest } from '#core';
import { ClaudeAdapter } from '#provider-claude';
import { App } from '../src/app.ts';
import { PhoneServer } from '../src/interface/phone/server.ts';
import type { Tailscale } from '../src/infrastructure/tailscale.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const HOST = 'my-pc.tail1234.ts.net';
export const ME = 'me@example.com';
export const PHONE_IP = '100.64.0.2';

export const freePort = (): Promise<number> =>
  new Promise((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => ok(port));
    });
  });

export function fakeTailscale() {
  const net = {
    up: true,
    login: ME,
    funnel: false,
    url: `https://${HOST}` as string | null,
    peers: new Map([
      [PHONE_IP, { nodeId: 'nPhone', name: 'iPhone', login: ME, tagged: false }],
      ['100.64.0.3', { nodeId: 'nOther', name: 'other-phone', login: ME, tagged: false }],
      ['100.64.0.9', { nodeId: 'nFriend', name: 'friend', login: 'friend@example.com', tagged: false }],
      ['100.64.0.10', { nodeId: 'nServer', name: 'server', login: ME, tagged: true }],
    ]),
  };
  const api: Tailscale = {
    self: async () => {
      if (!net.up) throw new Error('Tailscaleがつながっていません');
      return { dnsName: HOST, login: net.login };
    },
    whois: async (ip) => net.peers.get(ip) ?? null,
    served: async () => ({ url: net.url, funnel: net.funnel }),
  };
  return { net, api };
}

export interface Reply {
  status: number;
  body: any;
  headers: IncomingMessage['headers'];
}

export async function phoneWorld({ home = mkdtempSync(join(tmpdir(), 'orrery-phone-')), port, realClaude = false }: { home?: string; port?: number; realClaude?: boolean } = {}) {
  const phonePort = port ?? (await freePort());
  const started: StartSessionRequest[] = [];
  const sent: { id: string; text: string }[] = [];
  const stopped: string[] = [];
  const live = new Set<string>();
  let sink!: ProviderSink;
  /** Set to make handing over an instruction take until it is resolved. */
  const gate = { wait: null as Promise<void> | null };
  const agent = (provider: 'claude' | 'codex') =>
    new Proxy({
      provider,
      capabilities: () => ({}),
      listModels: async () => provider === 'claude' ? [['default', 'Default'], ['opus', 'Opus 5.6'], ['fable', 'Fable 5.2'], ['sonnet', 'Sonnet 5.6'], ['haiku', 'Haiku 5.5'], ['claude-opus-4-8', 'Opus 4.8']].map(([id, label]) => ({ id, label, efforts: id === 'haiku' ? [] : ['low', 'medium', 'high', 'xhigh', 'max'] })) : [],
      authStatus: async () => ({ loggedIn: true }),
      limits: async () => [],
      isLive: (id: string) => live.has(id),
      startSession: async (r: StartSessionRequest) => {
        await gate.wait;
        started.push(r);
        live.add(r.sessionId);
        sink.transcript(r.sessionId, { role: 'user', text: r.prompt });
        sink.sessionUpdate(r.sessionId, { lifecycle: 'running', process: 'alive', providerSessionId: `p-${r.sessionId}`, model: 'opus' });
      },
      sendMessage: async (id: string, text: string) => {
        await gate.wait;
        sent.push({ id, text });
        sink.transcript(id, { role: 'user', text });
        sink.sessionUpdate(id, { lifecycle: 'running' });
      },
      interrupt: async (id: string) => {
        stopped.push(id);
        sink.sessionUpdate(id, { lifecycle: 'interrupted', lastTurnOutcome: 'interrupted' });
      },
      stop: async (id: string) => void live.delete(id),
      shutdown: async () => {},
    } as Record<string | symbol, unknown>, { get: (t, k) => (k in t ? t[k] : async () => { throw new Error('not in this test'); }) });
  const { net, api } = fakeTailscale();
  const app = new App({
    dbPath: join(home, 'db.sqlite'),
    workRoots: () => [{ path: join(home, 'disk'), skip: [] }], // never this computer's own folders
    tailscale: api,
    speech: { close() {}, status: () => ({ state: 'ready' }) } as never,
    adapters: (s) => {
      sink = s;
      return { claude: realClaude ? new ClaudeAdapter(s) : agent('claude'), codex: agent('codex') } as never;
    },
  });
  app.setSettings({ minFreeMemoryMB: 0, organizeReplies: false, maxConcurrent: 5 });
  const phone = new PhoneServer({ app, port: phonePort, uiDir: resolve(here, '../phone'), sharedDir: resolve(here, '../public/js/logic') });
  app.remote.attach(phone);

  const PASSED = { host: HOST, 'tailscale-user-login': ME, 'x-forwarded-for': PHONE_IP };
  /** A request the way Serve would pass it on; `headers` change or (undefined) take away what it carries. */
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string | undefined> = {}): Promise<Reply> =>
    new Promise((ok, fail) => {
      const all = { ...PASSED, ...(path.startsWith('/p/') ? { 'x-orrery-phone': '1', origin: `https://${HOST}`, 'content-type': 'application/json' } : {}), ...headers };
      const req = request({ host: '127.0.0.1', port: phonePort, method, path, headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Record<string, string> }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => ok({ status: res.statusCode!, headers: res.headers, body: /json/.test(res.headers['content-type'] ?? '') ? JSON.parse(text) : text }));
      });
      req.on('error', fail);
      req.end(body === undefined ? undefined : /octet-stream/.test(headers['content-type'] ?? '') ? (body as string | Buffer) : JSON.stringify(body));
    });
  /** Let a phone in, as the human would. Answers the cookie it was given. */
  const pair = async (headers: Record<string, string> = {}): Promise<string> => {
    app.remote.startPairing();
    const { ticket } = (await call('POST', '/p/pair', { code: app.remote.view().pairing!.code }, headers)).body;
    app.remote.decidePairing(true);
    const r = await call('POST', '/p/pair/collect', { ticket }, headers);
    return r.headers['set-cookie']![0]!.split(';')[0]!;
  };
  return {
    app, net, phone, home, port: phonePort, call, pair, started, sent, stopped, live, gate,
    get sink() { return sink; },
    end: async (keep = false) => {
      await app.shutdown();
      if (!keep) rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
export type PhoneWorld = Awaited<ReturnType<typeof phoneWorld>>;
