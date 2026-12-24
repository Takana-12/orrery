// スマホから操作: whether it is on, which account and which devices may use it, and how a device is let in.
// The door itself (the port) is opened and closed by whoever gives us `gate` (interface/phone). Off is the default.
//
// Being on the tailnet is not enough. A request is let in only when all of these hold:
//   1. it came through Tailscale Serve, addressed to this PC's own tailnet name, and not through Funnel
//   2. the account Serve names is the account this PC is signed in with, and Tailscale itself says the address it came
//      from is a device of that account (a program on this PC can write any header, so this alone proves nothing to us)
//   3. it carries the credential of a device the human let in at this PC, from that same device
// To let a device in, the human reads a short-lived code off this PC's screen into the phone and then says yes here.
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { GuardLevel } from '#core';
import type { SqliteStore } from '../infrastructure/sqlite-store.ts';
import type { ServedPort, Tailscale, TailnetPeer, TailnetSelf } from '../infrastructure/tailscale.ts';
import { HttpError } from './errors.ts';
import { message } from './runtime.ts';

export interface Device {
  id: string;
  name: string;
  login: string;
  nodeId: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
}

/** What a request says about where it came from. */
export interface Caller {
  host: string | undefined;
  login: string | undefined;
  /** The address Serve saw the request come from. */
  ip: string | undefined;
  funnel: boolean;
}

export interface Gate {
  readonly port: number;
  open(): Promise<void>;
  /** Stops listening and ends every connection there is, at once. */
  close(): void;
}

interface Config {
  on: boolean;
  keepAwake: boolean;
  /** Work steered from a phone gets 厳格モード. Otherwise its own approval setting, and only what is hard to take back is asked about. */
  strict: boolean;
}

interface Pairing {
  code: string;
  expiresAt: number;
  wrong: number;
  /** The phone that gave the right code, waiting for the human's yes. */
  asked: { ticket: string; peer: TailnetPeer; allowed: boolean } | null;
}

const CODE_MS = 3 * 60_000;
const MAX_WRONG = 5;
/** A device not used for this long has to be let in again. */
const IDLE_MS = 30 * 24 * 3600_000;
const WHOIS_MS = 60_000;
const WATCH_MS = 20_000;

const hash = (s: string): string => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string): boolean => timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));

export interface RemoteAccessDeps {
  store: Pick<SqliteStore, 'readRemote' | 'writeRemote' | 'recentRequests'>;
  tailscale: Tailscale;
  notify: () => void;
  now?: () => number;
}

export class RemoteAccess {
  private config: Config;
  private devices: Device[];
  private pairing: Pairing | null = null;
  private gate: Gate | null = null;
  private isOpen = false;
  private self: TailnetSelf | null = null;
  private servedAs: ServedPort | null = null;
  private error: string | null = null;
  private watch: NodeJS.Timeout | null = null;
  private readonly peers = new Map<string, { at: number; peer: TailnetPeer | null }>();
  /** Called when a device is removed, so its open connections end too. */
  onRevoked: (deviceId: string) => void = () => {};
  private readonly d: RemoteAccessDeps;
  private readonly now: () => number;

  constructor(d: RemoteAccessDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
    this.config = { on: false, keepAwake: true, strict: false, ...d.store.readRemote<Partial<Config>>('config') };
    this.devices = d.store.readRemote<Device[]>('devices') ?? [];
  }

  // ---- on and off -------------------------------------------------------------------------------

  /** Give it the door. When it was left on, it opens as soon as Tailscale is there. */
  attach(gate: Gate): void {
    this.gate = gate;
    if (!this.config.on) return;
    this.startWatch();
    void this.check();
  }

  async setOn(on: boolean): Promise<void> {
    if (!on) {
      // Closed first, written down second: nothing that can fail stands between the human and "off".
      this.config.on = false;
      this.shut();
      this.pairing = null;
      this.error = null;
      this.saveConfig();
      return this.d.notify();
    }
    if (!this.gate) throw new HttpError(409, 'この起動方法では、スマホからの操作を使えません');
    this.config.on = true;
    this.error = null;
    await this.check();
    if (!this.isOpen) {
      const why = this.error ?? '開けませんでした';
      this.config.on = false;
      this.stopWatch();
      this.d.notify();
      throw new HttpError(409, why);
    }
    this.saveConfig();
    this.startWatch();
    this.d.notify();
  }

  setKeepAwake(on: boolean): void {
    this.config.keepAwake = on;
    this.saveConfig();
    this.d.notify();
  }

  /** For instructions from now on; work already steered keeps what it has. */
  setStrict(on: boolean): void {
    this.config.strict = on;
    this.saveConfig();
    this.d.notify();
  }

  /** What work steered from a phone is held to. */
  get level(): GuardLevel | null {
    return this.config.strict ? 'strict' : null;
  }

  get keepsAwake(): boolean {
    return this.isOpen && this.config.keepAwake;
  }

  get open(): boolean {
    return this.isOpen;
  }

  /** Orrery is ending. What was chosen stays chosen. */
  end(): void {
    this.shut();
  }

  private startWatch(): void {
    this.stopWatch();
    // Tailscale may start after Orrery, change account, or have Funnel turned on while we are open.
    this.watch = setInterval(() => void this.check(), WATCH_MS);
    this.watch.unref();
  }

  private stopWatch(): void {
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
  }

  private shut(): void {
    this.stopWatch();
    this.isOpen = false;
    this.peers.clear();
    this.gate?.close();
  }

  /** Open the door if it may be open, close it if it may not. */
  async check(): Promise<void> {
    if (!this.config.on || !this.gate) return;
    const before = this.condition();
    try {
      const self = await this.d.tailscale.self();
      const served = await this.d.tailscale.served(this.gate.port);
      if (!this.config.on) return; // turned off while we asked
      // Signed in as someone else now: whoever was let in before is not to stay connected.
      if (this.isOpen && (this.self?.login !== self.login || this.self.dnsName !== self.dnsName)) {
        this.isOpen = false;
        this.gate.close();
        this.peers.clear();
      }
      this.self = self;
      this.servedAs = served;
      if (served.funnel) throw new Error('Tailscale Funnel でインターネットに公開されています。Funnel を切るまで開きません');
      if (!this.isOpen) {
        await this.gate.open();
        if (!this.config.on) return this.gate.close();
        this.isOpen = true;
      }
      this.error = null;
    } catch (e) {
      if (!this.config.on) return;
      this.error = message(e);
      if (this.isOpen) {
        this.isOpen = false;
        this.gate.close();
      }
    }
    if (this.condition() !== before) this.d.notify();
  }

  private condition(): string {
    return JSON.stringify([this.isOpen, this.error, this.servedAs, this.self]);
  }

  // ---- who is asking ------------------------------------------------------------------------------

  /** Conditions 1 and 2. Throws with the reason, or says which device it is. */
  async identify(c: Caller): Promise<TailnetPeer> {
    const self = this.self;
    if (!this.isOpen || !self) throw new HttpError(403, 'スマホからの操作はオフです');
    if (c.funnel) throw new HttpError(403, 'インターネットからの接続は受け付けません');
    if (!this.isOurHost(c.host)) throw new HttpError(403, '宛先が違います');
    if (!c.login || !c.ip) throw new HttpError(403, 'Tailscale Serve を通っていない接続です');
    if (c.login !== self.login) throw new HttpError(403, '許可していないアカウントです');
    let peer: TailnetPeer | null;
    try {
      peer = await this.peerAt(c.ip);
    } catch {
      throw new HttpError(503, 'Tailscaleに端末を確かめられませんでした');
    }
    if (!peer || peer.tagged || peer.login !== self.login) throw new HttpError(403, '許可していない端末です');
    return peer;
  }

  /** The tailnet name of this PC, on whichever port it is served. */
  isOurHost(hostHeader: string | undefined): boolean {
    return !!this.self && String(hostHeader ?? '').toLowerCase().replace(/:\d+$/, '') === this.self.dnsName;
  }

  private async peerAt(ip: string): Promise<TailnetPeer | null> {
    const known = this.peers.get(ip);
    if (known && this.now() - known.at < WHOIS_MS) return known.peer;
    const peer = await this.d.tailscale.whois(ip);
    if (this.peers.size > 200) this.peers.clear();
    this.peers.set(ip, { at: this.now(), peer });
    return peer;
  }

  /** Condition 3: the device this credential belongs to, if it comes from that device. */
  device(token: string | undefined, peer: TailnetPeer): Device | null {
    if (!token) return null;
    const h = hash(token);
    const now = this.now();
    const d = this.devices.find((x) => same(x.tokenHash, h));
    if (!d || d.nodeId !== peer.nodeId || d.login !== peer.login || now - d.lastSeenAt > IDLE_MS) return null;
    if (now - d.lastSeenAt > 10 * 60_000) {
      d.lastSeenAt = now;
      this.saveDevices();
      this.d.notify();
    }
    return d;
  }

  isPaired(deviceId: string): boolean {
    return this.isOpen && this.devices.some((d) => d.id === deviceId);
  }

  // ---- letting a device in ------------------------------------------------------------------------

  startPairing(): void {
    if (!this.isOpen) throw new HttpError(409, '先に「スマホから操作」をオンにしてください');
    this.pairing = { code: String(randomInt(0, 100_000_000)).padStart(8, '0'), expiresAt: this.now() + CODE_MS, wrong: 0, asked: null };
    // Gone from the screen when it stops working.
    setTimeout(() => this.d.notify(), CODE_MS + 50).unref();
    this.d.notify();
  }

  cancelPairing(): void {
    this.pairing = null;
    this.d.notify();
  }

  private livePairing(): Pairing | null {
    if (this.pairing && this.now() > this.pairing.expiresAt) this.pairing = null;
    return this.pairing;
  }

  /** The phone gives the code. Answers a ticket to come back with once the human has said yes. */
  offerCode(code: string, peer: TailnetPeer): string {
    const p = this.livePairing();
    if (!p || p.asked) throw new HttpError(409, '使えるコードがありません。PCで「端末を追加」を押してください');
    if (!same(p.code, code.replace(/\D/g, ''))) {
      p.wrong++;
      if (p.wrong < MAX_WRONG) throw new HttpError(403, 'コードが違います');
      this.cancelPairing();
      throw new HttpError(403, '続けて間違えたため、このコードは使えなくなりました。PCで出し直してください');
    }
    p.asked = { ticket: randomBytes(24).toString('base64url'), peer, allowed: false };
    this.d.notify();
    return p.asked.ticket;
  }

  /** The human's answer at the PC. */
  decidePairing(allow: boolean): void {
    const p = this.livePairing();
    if (!p?.asked) throw new HttpError(409, '確認を待っている端末がありません');
    if (!allow) return this.cancelPairing();
    p.asked.allowed = true;
    p.expiresAt = this.now() + 60_000;
    this.d.notify();
  }

  /** The phone comes back: null while the human has not answered, its credential once they said yes. */
  collect(ticket: string, peer: TailnetPeer): string | null {
    const p = this.livePairing();
    if (!p?.asked || !same(p.asked.ticket, ticket) || p.asked.peer.nodeId !== peer.nodeId) throw new HttpError(403, '許可されませんでした。PCで「端末を追加」を押し直してください');
    if (!p.asked.allowed) return null;
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    // One credential per device: letting it in again replaces the old one.
    const old = this.devices.filter((d) => d.nodeId === peer.nodeId);
    this.devices = [...this.devices.filter((d) => d.nodeId !== peer.nodeId), { id: randomUUID(), name: peer.name, login: peer.login, nodeId: peer.nodeId, tokenHash: hash(token), createdAt: now, lastSeenAt: now }];
    for (const d of old) this.onRevoked(d.id);
    this.pairing = null;
    this.saveDevices();
    this.d.notify();
    return token;
  }

  removeDevice(id: string): void {
    this.devices = this.devices.filter((d) => d.id !== id);
    this.onRevoked(id);
    this.saveDevices();
    this.d.notify();
  }

  // ---- what the PC's screen shows -------------------------------------------------------------------

  view() {
    const p = this.livePairing();
    return {
      available: !!this.gate,
      on: this.config.on,
      open: this.isOpen,
      keepAwake: this.config.keepAwake,
      strict: this.config.strict,
      error: this.error,
      port: this.gate?.port ?? null,
      account: this.self?.login ?? null,
      /** Where the phone reaches it, once Serve is set up. */
      url: this.servedAs?.url ?? null,
      devices: this.devices.map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt })),
      pairing: p ? { code: p.asked ? null : p.code, expiresAt: p.expiresAt, asked: p.asked ? { name: p.asked.peer.name, login: p.asked.peer.login, allowed: p.asked.allowed } : null } : null,
    };
  }

  /** What was asked for from phones lately. */
  recent(limit = 30) {
    const names = new Map(this.devices.map((d) => [d.id, d.name]));
    return this.d.store.recentRequests(limit).map(({ deviceId, ...r }) => ({ ...r, device: names.get(deviceId) ?? '解除した端末' }));
  }

  private saveConfig(): void {
    this.d.store.writeRemote('config', this.config);
  }

  private saveDevices(): void {
    this.d.store.writeRemote('devices', this.devices);
  }
}
