// Each request from the phone is done at most once. The phone chooses an id for what the human asked and sends it again,
// with the same id, until it hears an answer; here the id is written down BEFORE anything is done, so a repeat finds it:
//   still being done      the repeat waits for the same answer
//   done (or refused)     the repeat gets the recorded answer
//   begun, never ended    Orrery stopped in between. Nobody knows whether it took effect: said so, never done again.
import { createHash } from 'node:crypto';
import type { SqliteStore } from '../infrastructure/sqlite-store.ts';
import { HttpError } from './errors.ts';
import { message } from './runtime.ts';

export interface OnceRequest {
  id: string;
  deviceId: string;
  kind: string;
  /** What it was about, for the record the human can read at the PC (a work's name). Never the words themselves. */
  about: string | null;
  body: unknown;
}

export interface OnceAnswer {
  status: number;
  body: unknown;
}

export class Once {
  private readonly going = new Map<string, Promise<OnceAnswer>>();
  private readonly store: Pick<SqliteStore, 'beginRequest' | 'endRequest' | 'readRequest'>;

  constructor(store: Pick<SqliteStore, 'beginRequest' | 'endRequest' | 'readRequest'>) {
    this.store = store;
  }

  async run(r: OnceRequest, act: () => unknown | Promise<unknown>): Promise<OnceAnswer> {
    if (typeof r.id !== 'string' || !/^[\w-]{16,64}$/.test(r.id)) throw new HttpError(400, '要求の番号がありません');
    const fingerprint = createHash('sha256').update(JSON.stringify([r.deviceId, r.kind, r.body])).digest('hex');
    if (!this.store.beginRequest({ id: r.id, deviceId: r.deviceId, kind: r.kind, about: r.about, fingerprint })) {
      const was = this.store.readRequest(r.id);
      if (!was || was.fingerprint !== fingerprint) throw new HttpError(409, '同じ番号で別の要求が届いています');
      const going = this.going.get(r.id);
      if (going) return going;
      if (was.status !== null) return { status: was.status, body: was.result };
      return { status: 409, body: { code: 'unknown', error: 'Orreryが途中で終了したため、届いたか分かりません。作業の状態を確かめてから、必要ならもう一度送ってください。' } };
    }
    const job = (async (): Promise<OnceAnswer> => {
      let out: OnceAnswer;
      try {
        out = { status: 200, body: (await act()) ?? { ok: true } };
      } catch (e) {
        out = { status: e instanceof HttpError ? e.status : 500, body: { error: message(e) } };
      }
      this.store.endRequest(r.id, out.status, out.body);
      return out;
    })();
    this.going.set(r.id, job);
    try {
      return await job;
    } finally {
      this.going.delete(r.id);
    }
  }
}
