// The phone's entrance: a server of its own on its own port, with the few requests a phone may make. The main API
// (interface/http) is a different server on a different port and cannot be reached through this one.
//
// It listens on 127.0.0.1 only; Tailscale Serve passes the tailnet's requests on to it. Every request, for a page or
// for data, is first asked who it is from (RemoteAccess.identify). Data then needs the credential of a device that was
// let in, and anything that changes something also has to come from our own page:
//   Origin   exactly this PC's tailnet address (no other site, no other port)
//   header   x-orrery-phone, which a page of another site cannot add without being asked first, and we never agree
//   cookie   SameSite=Strict, HttpOnly, Secure
// There is no WebSocket. The state is pushed over an ordinary answer that stays open.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { extname, join } from 'node:path';
import type { App } from '../../app.ts';
import { HttpError } from '../../application/errors.ts';
import type { OnceAnswer } from '../../application/once.ts';
import type { Device, Gate } from '../../application/remote-access.ts';
import type { TailnetPeer } from '../../infrastructure/tailscale.ts';
import { MAX_PIECE_BYTES } from '../../application/uploads.ts';
import { json, readBody, readBytes } from '../http/io.ts';

export interface PhoneServerOptions {
  app: App;
  port: number;
  /** The phone's own pages. */
  uiDir: string;
  /** Where the logic it shares with the PC's screen lives; only the files named in SHARED are served from it. */
  sharedDir: string;
}

const COOKIE = '__Host-orrery-phone';
/** At most one push a second: enough to follow, and little on a mobile line. */
const PUSH_MS = 1000;
const PING_MS = 20_000;
const MAX_STREAMS = 8;

const FILES: Record<string, string> = {
  '/': 'index.html',
  ...Object.fromEntries(['phone', 'glass', 'deck'].map((n) => [`/${n}.css`, `${n}.css`])),
  ...Object.fromEntries(['phone', 'context', 'dom', 'link', 'outbox', 'finished', 'uploads', 'view', 'pages', 'motion', 'seats', 'card', 'deck', 'sheet', 'glass', 'stage', 'composer', 'asks', 'confirm', 'new-work', 'lens', 'tabs', 'overview', 'work', 'story', 'pair'].map((n) => [`/${n}.js`, `${n}.js`])),
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/icon-180.png': 'icon-180.png',
  '/icon-512.png': 'icon-512.png',
};
const SHARED: Record<string, string> = { '/shared/markdown.js': 'markdown.js', '/shared/text.js': 'text.js', '/shared/icons.js': '../ui/icons.js', '/shared/ai-choice.js': 'ai-choice.js', '/shared/ai-grid.js': '../ui/ai-grid.js', '/shared/ai-grid.css': '../../ai-grid.css' };
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

interface Ask {
  device: Device;
  params: string[];
  query: URLSearchParams;
  /** Parsed JSON, or the bytes themselves for a `raw` route. */
  body: any;
}
interface PhoneRoute {
  method: 'GET' | 'POST';
  path: RegExp;
  /** The body is a piece of a file, not JSON. */
  raw?: boolean;
  handle(a: Ask): unknown;
}

const ID = '([\\w-]+)';

export class PhoneServer implements Gate {
  readonly port: number;
  private readonly o: PhoneServerOptions;
  private server: Server | null = null;
  /** Each open connection: whose it is, and the state it was sent last. */
  private readonly streams = new Map<ServerResponse, { deviceId: string; sent: string }>();
  private pushing: NodeJS.Timeout | null = null;
  private ping: NodeJS.Timeout | null = null;
  private readonly routes: PhoneRoute[];

  constructor(o: PhoneServerOptions) {
    this.o = o;
    this.port = o.port;
    const { phone } = o.app;
    const get = (path: string, handle: PhoneRoute['handle']): PhoneRoute => ({ method: 'GET', path: new RegExp(`^${path}$`), handle });
    const post = (path: string, handle: PhoneRoute['handle']): PhoneRoute => ({ method: 'POST', path: new RegExp(`^${path}$`), handle });
    // Everything a phone can ask for. Adding a line here is opening the PC a little further: think twice.
    this.routes = [
      get(`/p/work/${ID}`, (a) => phone.work(a.params[0]!, seqOf(a.query.get('after')))),
      get(`/p/work/${ID}/story`, (a) => phone.storyBefore(a.params[0]!, seqOf(a.query.get('before')))),
      get(`/p/work/${ID}/story/(\\d{1,15})`, (a) => phone.storyEntry(a.params[0]!, Number(a.params[1]))),
      post(`/p/work/${ID}/seen`, (a) => (phone.markSeen(a.params[0]!), { ok: true })),
      get('/p/models', async () => ({ models: await phone.models() })),
      post('/p/route', (a) => phone.route(a.body.text)),
      post('/p/route/suggest', (a) => phone.suggest(a.body.text, a.body.shown)),
      post('/p/route/folders', (a) => phone.findFolders(a.body.text)),
      post(`/p/attachments/${ID}/drop`, (a) => (phone.dropUpload(a.device.id, a.params[0]!), {})),
      { ...post(`/p/attachments/${ID}`, (a) => phone.upload(a.device.id, a.params[0]!, { name: a.query.get('name') ?? '', at: Number(a.query.get('at')), total: Number(a.query.get('total')), data: a.body })), raw: true },
      post('/p/start', (a) => phone.start(a.device.id, a.body.id, { projectId: a.body.projectId, folder: a.body.folder, text: a.body.text, files: a.body.files, model: a.body.model, effort: a.body.effort, placed: a.body.placed })),
      post(`/p/work/${ID}/send`, (a) => phone.send(a.device.id, a.body.id, a.params[0]!, { text: a.body.text, files: a.body.files })),
      post(`/p/work/${ID}/stop`, (a) => phone.stop(a.device.id, a.body.id, a.params[0]!)),
      post(`/p/work/${ID}/unsend`, (a) => phone.unsend(a.device.id, a.body.id, a.params[0]!)),
      post(`/p/work/${ID}/accept`, (a) => phone.setDone(a.device.id, a.body.id, a.params[0]!, true)),
      post(`/p/work/${ID}/reopen`, (a) => phone.setDone(a.device.id, a.body.id, a.params[0]!, false)),
      post(`/p/items/${ID}/answer`, (a) => phone.answer(a.device.id, a.body.id, a.params[0]!, a.body.answer)),
    ];
    o.app.on('change', () => this.push());
    o.app.remote.onRevoked = (deviceId) => {
      for (const [res, s] of this.streams) if (s.deviceId === deviceId) res.destroy();
    };
  }

  open(): Promise<void> {
    if (this.server) return Promise.resolve();
    const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (req, res) => void this.receive(req, res));
    return new Promise((ok, fail) => {
      server.once('error', (e: NodeJS.ErrnoException) => fail(e.code === 'EADDRINUSE' ? new Error(`ポート ${this.port} は使用中のため開けません`) : e));
      server.listen(this.port, '127.0.0.1', () => {
        this.server = server;
        this.ping = setInterval(() => this.eachStream((res) => res.write(': ping\n\n')), PING_MS);
        this.ping.unref();
        ok();
      });
    });
  }

  close(): void {
    if (this.ping) clearInterval(this.ping);
    if (this.pushing) clearTimeout(this.pushing);
    this.ping = this.pushing = null;
    const server = this.server;
    this.server = null;
    for (const res of this.streams.keys()) res.destroy();
    this.streams.clear();
    server?.close();
    server?.closeAllConnections();
  }

  private async receive(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const { pathname: path, searchParams: query } = new URL(req.url ?? '/', 'http://phone');
      const method = req.method ?? 'GET';
      if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'method not allowed');
      const peer = await this.o.app.remote.identify({
        host: one(req.headers.host),
        login: one(req.headers['tailscale-user-login']),
        // Serve adds the address it saw as the last one, after whatever the sender claimed.
        ip: one(req.headers['x-forwarded-for'])?.split(',').at(-1)?.trim() || undefined,
        funnel: req.headers['tailscale-funnel-request'] !== undefined,
      });
      if (method === 'GET' && !path.startsWith('/p/')) return this.file(res, path);
      this.fromOurPage(req, method);
      await this.api(req, res, method, path, query, peer);
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known) console.error(`[control-room] phone: ${(e as Error)?.message ?? e}`);
      if (res.headersSent) return void res.destroy();
      json(res, known ? e.status : 500, { error: known ? e.message : '処理できませんでした' });
    }
  }

  /** Condition for every /p/ request: it was made by a page this server gave out. */
  private fromOurPage(req: IncomingMessage, method: string): void {
    const own = `https://${String(req.headers.host).toLowerCase()}`;
    const origin = req.headers.origin;
    if (origin !== undefined ? origin.toLowerCase() !== own : method === 'POST') throw new HttpError(403, '別のサイトからの操作は受け付けません');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') throw new HttpError(403, '別のサイトからの操作は受け付けません');
    if (req.headers['x-orrery-phone'] !== '1') throw new HttpError(403, '別のサイトからの操作は受け付けません');
    // Neither kind can be sent by a plain form of another site.
    if (method === 'POST' && !/^application\/(json|octet-stream)\b/.test(String(req.headers['content-type']))) throw new HttpError(415, 'JSONで送ってください');
  }

  private async api(req: IncomingMessage, res: ServerResponse, method: string, path: string, query: URLSearchParams, peer: TailnetPeer): Promise<void> {
    const { remote } = this.o.app;
    if (method === 'POST' && path === '/p/pair') {
      const body = await readBody(req);
      return json(res, 200, { ticket: remote.offerCode(String(body.code ?? ''), peer), device: peer.name });
    }
    if (method === 'POST' && path === '/p/pair/collect') {
      const body = await readBody(req);
      const token = remote.collect(String(body.ticket ?? ''), peer);
      if (token) res.setHeader('set-cookie', `${COOKIE}=${token}; Path=/; Max-Age=${400 * 24 * 3600}; Secure; HttpOnly; SameSite=Strict`);
      return json(res, 200, { paired: !!token });
    }
    const device = remote.device(cookieOf(req), peer);
    if (!device) return json(res, 401, { error: 'この端末は、まだ許可されていません', device: peer.name });
    if (method === 'GET' && path === '/p/stream') return this.stream(req, res, device);
    for (const r of this.routes) {
      const m = r.method === method ? path.match(r.path) : null;
      if (!m) continue;
      if (method === 'POST' && !!r.raw !== /octet-stream/.test(String(req.headers['content-type']))) throw new HttpError(415, '送り方が違います');
      const body = method !== 'POST' ? undefined : r.raw ? await readBytes(req, MAX_PIECE_BYTES) : ((await readBody(req)) ?? {});
      // The body may have taken its time: still on, still let in?
      if (!remote.isPaired(device.id)) throw new HttpError(403, 'スマホからの操作はオフです');
      const out = await r.handle({ device, params: m.slice(1), query, body });
      if (method === 'POST' && isOnce(out)) return json(res, out.status, out.body);
      return json(res, 200, out);
    }
    throw new HttpError(404, 'not found');
  }

  private file(res: ServerResponse, path: string): void {
    const full = Object.hasOwn(FILES, path) ? join(this.o.uiDir, FILES[path]!) : Object.hasOwn(SHARED, path) ? join(this.o.sharedDir, SHARED[path]!) : null;
    if (!full || !existsSync(full)) throw new HttpError(404, 'not found');
    res.writeHead(200, {
      'content-type': TYPES[extname(full)]!,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'same-origin',
      'cross-origin-opener-policy': 'same-origin',
      'content-security-policy': CSP,
    });
    res.end(readFileSync(full));
  }

  // ---- the state, pushed --------------------------------------------------------------------------------

  private stream(req: IncomingMessage, res: ServerResponse, device: Device): void {
    // A phone that was put to sleep leaves its old connection behind: the oldest makes room.
    while (this.streams.size >= MAX_STREAMS) {
      const oldest = this.streams.keys().next().value!;
      this.streams.delete(oldest);
      oldest.destroy();
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    const home = JSON.stringify(this.o.app.phone.home());
    res.write(frame(home));
    this.streams.set(res, { deviceId: device.id, sent: home });
    req.on('close', () => this.streams.delete(res));
  }

  private push(): void {
    if (!this.streams.size || this.pushing) return;
    this.pushing = setTimeout(() => {
      this.pushing = null;
      if (!this.streams.size) return;
      const home = JSON.stringify(this.o.app.phone.home());
      this.eachStream((res, s) => {
        if (s.sent === home) return;
        s.sent = home;
        res.write(frame(home));
      });
    }, PUSH_MS);
    this.pushing.unref();
  }

  private eachStream(give: (res: ServerResponse, s: { deviceId: string; sent: string }) => void): void {
    for (const [res, s] of this.streams) {
      if (this.o.app.remote.isPaired(s.deviceId)) give(res, s);
      else res.destroy();
    }
  }
}

/** One push: the state, with this PC's name and clock (the phone's own may be off). */
const frame = (home: string): string => `data: ${JSON.stringify({ pc: hostname(), now: Date.now(), home: JSON.parse(home) })}\n\n`;
/** A place in the record, as the phone names it (anything else: its beginning). */
const seqOf = (v: string | null): number => (/^\d{1,15}$/.test(v ?? '') ? Number(v) : 0);
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? undefined : v);
const isOnce = (v: unknown): v is OnceAnswer => !!v && typeof (v as OnceAnswer).status === 'number' && 'body' in (v as object);

function cookieOf(req: IncomingMessage): string | undefined {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return undefined;
}
