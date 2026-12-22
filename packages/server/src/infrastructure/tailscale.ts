// What this machine's own Tailscale says: who we are on the tailnet, which device an address belongs to, and what is
// served. Only asks (status, whois, serve status); it never changes Tailscale's settings.
import { execFile } from 'node:child_process';
import { host } from '#host';

export interface TailnetSelf {
  /** This machine's full name on the tailnet: pc.tail1234.ts.net */
  dnsName: string;
  /** The account this machine is signed in with. */
  login: string;
}

export interface TailnetPeer {
  /** Stays the same for as long as the device is on the tailnet. */
  nodeId: string;
  name: string;
  login: string;
  tagged: boolean;
}

export interface ServedPort {
  /** Something serves our port to the tailnet. The address it is reached at, or null. */
  url: string | null;
  /** That address is open to the whole internet (Funnel). */
  funnel: boolean;
}

export interface Tailscale {
  self(): Promise<TailnetSelf>;
  /** Null: no such device on the tailnet. Throws when Tailscale could not be asked. */
  whois(ip: string): Promise<TailnetPeer | null>;
  served(port: number): Promise<ServedPort>;
}

const ask = (args: string[]): Promise<string> =>
  new Promise((ok, fail) => {
    const bin = host.tailscaleBin();
    if (!bin) return fail(new Error('Tailscaleが見つかりません。インストールしてログインしてください'));
    execFile(bin, args, { encoding: 'utf8', timeout: 10_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out, stderr) => (err ? fail(new Error(String(stderr || err.message).trim().split(/\r?\n/)[0])) : ok(out)));
  });

export function readSelf(status: any): TailnetSelf {
  if (status?.BackendState !== 'Running') throw new Error('Tailscaleがつながっていません。Tailscaleを開いて接続してください');
  const dnsName = String(status.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase();
  const login = String(status.User?.[String(status.Self?.UserID)]?.LoginName ?? '');
  if (!dnsName || !login) throw new Error('Tailscaleから、このPCの名前とアカウントを読めませんでした（MagicDNSがオフかもしれません）');
  return { dnsName, login };
}

export function readServed(config: any, port: number): ServedPort {
  const ours = (target: unknown) => new RegExp(`^(https?://)?(127\\.0\\.0\\.1|localhost):${port}/?$`).test(String(target ?? ''));
  // `serve --bg` is at the top; a `serve` left open in a terminal is under Foreground.
  const layers = [config, ...Object.values(config?.Foreground ?? {})] as any[];
  let url: string | null = null;
  let funnel = false;
  for (const c of layers) {
    for (const [at, web] of Object.entries((c?.Web ?? {}) as Record<string, any>)) {
      if (!Object.values(web?.Handlers ?? {}).some((h: any) => ours(h?.Proxy))) continue;
      url ??= `https://${at.replace(/:443$/, '')}`;
      if (layers.some((l) => l?.AllowFunnel?.[at])) funnel = true;
    }
  }
  return { url, funnel };
}

export const tailscale: Tailscale = {
  async self() {
    return readSelf(JSON.parse(await ask(['status', '--json'])));
  },
  async whois(ip) {
    let out: string;
    try {
      out = await ask(['whois', '--json', ip]);
    } catch (e) {
      if (/not found/i.test((e as Error).message)) return null;
      throw e;
    }
    const j = JSON.parse(out);
    if (!j?.Node?.StableID) return null;
    return { nodeId: String(j.Node.StableID), name: String(j.Node.ComputedName || j.Node.Name || '端末'), login: String(j.UserProfile?.LoginName ?? ''), tagged: !!j.Node.Tags?.length };
  },
  async served(port) {
    return readServed(JSON.parse((await ask(['serve', 'status', '--json'])) || '{}'), port);
  },
};
