// A file on its way from the phone, in pieces: a mobile line drops, iOS stops a page that is not on screen, and what
// had arrived must not be lost. The phone chooses an id and says where each piece begins; the answer always says how far
// the file has come, so a piece that is repeated, or comes after a gap, puts itself right.
//  drop()   the phone does not want it after all.
//  piece()  take one piece. `done` with the attachment's id once all of it is here.
// Kept in memory until whole (bounded, and let go when nothing comes for a while), then handed to AttachmentFiles.
import { HttpError } from './errors.ts';

export const MAX_FILE_BYTES = 30 * 1024 * 1024;
export const MAX_PIECE_BYTES = 1024 * 1024;
const MAX_ALL_BYTES = 90 * 1024 * 1024;
const MAX_OPEN = 20;
const IDLE_MS = 15 * 60_000;
/** With no room left, a device's own file that has not moved for this long gives way: its page was closed. */
const STALLED_MS = 30_000;

interface Coming {
  deviceId: string;
  name: string;
  total: number;
  pieces: Buffer[];
  size: number;
  touched: number;
  /** The attachment it became. Remembered for a while: the last answer may have been lost on the way. */
  file: string | null;
}

export class Uploads {
  private readonly coming = new Map<string, Coming>();
  private readonly save: (name: string, data: Buffer) => string;
  private readonly now: () => number;

  /** `save` answers the id the stored file is found by. */
  constructor(save: (name: string, data: Buffer) => string, now: () => number = Date.now) {
    this.save = save;
    this.now = now;
  }

  private sweep(): void {
    for (const [key, c] of this.coming) if (this.now() - c.touched > IDLE_MS) this.coming.delete(key);
  }

  drop(deviceId: string, id: string): void {
    if (this.coming.get(id)?.deviceId === deviceId) this.coming.delete(id);
  }

  private full(total: number): boolean {
    const open = [...this.coming.values()].filter((x) => !x.file);
    return open.length >= MAX_OPEN || open.reduce((n, x) => n + x.total, 0) + total > MAX_ALL_BYTES;
  }

  piece(deviceId: string, id: string, at: number, total: number, name: string, data: Buffer): { at: number; file: string | null } {
    if (!/^[\w-]{16,64}$/.test(id)) throw new HttpError(400, '添付の番号がありません');
    if (!Number.isInteger(total) || total <= 0) throw new HttpError(400, '空のファイルは添付できません');
    if (total > MAX_FILE_BYTES) throw new HttpError(413, `ファイルが大きすぎます（${MAX_FILE_BYTES / 1048576} MBまで）`);
    this.sweep();
    let c = this.coming.get(id);
    if (c && (c.deviceId !== deviceId || c.total !== total)) throw new HttpError(409, '同じ番号で別のファイルが届いています');
    if (!c) {
      for (const [key, x] of [...this.coming].sort((a, b) => a[1].touched - b[1].touched)) {
        if (!this.full(total)) break;
        if (!x.file && x.deviceId === deviceId && this.now() - x.touched > STALLED_MS) this.coming.delete(key);
      }
      if (this.full(total)) throw new HttpError(429, '一度に添付できる量を超えています。少し待ってからやり直してください');
      this.coming.set(id, (c = { deviceId, name, total, pieces: [], size: 0, touched: 0, file: null }));
    }
    c.touched = this.now();
    // What never gets finished does not stay in memory, even if nothing else ever comes.
    setTimeout(() => this.sweep(), IDLE_MS + 1000).unref();
    if (c.file || at !== c.size) return { at: c.size, file: c.file };
    if (c.size + data.length > total) throw new HttpError(400, 'ファイルの大きさが合いません');
    c.pieces.push(data);
    c.size += data.length;
    if (c.size === total) {
      c.file = this.save(c.name, Buffer.concat(c.pieces));
      c.pieces = [];
    }
    return { at: c.size, file: c.file };
  }
}
