// Files on their way to the PC, for each box they were put in. No DOM.
// A file goes in pieces under one id of its own: after a lost connection (or iOS stopping the page) it goes on from where
// the PC says it is, never from the start. What has arrived is remembered with the box, like the words in it.
//
// state of an entry:  going  on its way, or waiting for the connection     ready  at the PC (`file`: its id there)
//                     failed the PC said no, with the reason

export const PIECE = 384 * 1024;
export const MAX_BYTES = 30 * 1024 * 1024;
/** As many as the PC takes with one message. */
export const MAX_FILES = 20;
const KEY = 'orreryFiles';

export class Uploads {
  /** post(path, blob) -> { status, body }; status 0: no answer. prepare(file) -> the blob to send (a photo made smaller). */
  constructor({ storage, post, newId, prepare = async (f) => ({ blob: f, name: f.name }), wait = (ms) => new Promise((r) => setTimeout(r, ms)), onChange = () => {} }) {
    Object.assign(this, { storage, post, newId, prepare, wait, onChange });
    this.boxes = new Map();
    try {
      for (const [k, list] of Object.entries(JSON.parse(storage.getItem(KEY) ?? '{}'))) this.boxes.set(k, list.map((e) => ({ ...e, state: 'ready', share: 1 })));
    } catch {}
  }

  of(box) {
    return this.boxes.get(box) ?? [];
  }

  /** `thumb`: a small picture of it, if it is one. */
  add(box, file, thumb = null) {
    const e = { id: this.newId(), name: file.name || '写真.jpg', state: 'going', share: 0, file: null, thumb, error: null };
    if (this.of(box).filter((x) => x.state !== 'failed').length >= MAX_FILES) Object.assign(e, { state: 'failed', error: `一度に${MAX_FILES}件までです` });
    this.boxes.set(box, [...this.of(box), e]);
    this.onChange();
    if (e.state === 'failed') return e;
    void this.send(box, e, file);
    return e;
  }

  async send(box, e, file) {
    const here = () => this.of(box).includes(e);
    const fail = (error) => { Object.assign(e, { state: 'failed', error }); this.onChange(); };
    const { blob, name } = await this.prepare(file);
    if (!here()) return;
    e.name = name || e.name;
    if (!blob.size) return fail('空のファイルです');
    if (blob.size > MAX_BYTES) return fail(`${MAX_BYTES / 1048576}MBまでです`);
    let at = 0;
    for (let tries = 0; ;) {
      const path = `/p/attachments/${e.id}?name=${encodeURIComponent(e.name)}&at=${at}&total=${blob.size}`;
      const r = await this.post(path, blob.slice(at, at + PIECE));
      if (!here()) return;
      if (r.status === 0 || r.status === 429 || r.status >= 500) {
        await this.wait(Math.min(1500 * 1.6 ** tries++, 10_000));
        if (!here()) return;
        continue;
      }
      if (r.status !== 200) return fail(r.body?.error ?? `送れませんでした (${r.status})`);
      tries = 0;
      at = r.body.at; // where the PC is: also back to 0, when it was restarted meanwhile
      e.share = at / blob.size;
      if (r.body.file) {
        Object.assign(e, { state: 'ready', file: r.body.file });
        this.save();
        return this.onChange();
      }
      if (at >= blob.size) return fail('PCで受け取れませんでした');
      this.onChange();
    }
  }

  /** A message that was refused is written again: its files are back in the box. */
  restore(box, items) {
    const have = new Set(this.of(box).map((e) => e.file));
    this.boxes.set(box, [...this.of(box), ...items.filter((i) => !have.has(i.file)).map((i) => ({ ...i, state: 'ready', share: 1, thumb: null, error: null }))]);
    this.save();
    this.onChange();
  }

  drop(box, id) {
    // The PC need not hold on to the part that has arrived.
    if (this.of(box).some((e) => e.id === id && e.state === 'going')) void this.post(`/p/attachments/${id}/drop`, {});
    this.boxes.set(box, this.of(box).filter((e) => e.id !== id));
    this.save();
    this.onChange();
  }

  going(box) {
    return this.of(box).some((e) => e.state === 'going');
  }

  /** The files that go with the message, and the box is empty again. */
  take(box) {
    const files = this.of(box).filter((e) => e.state === 'ready').map((e) => e.file);
    this.boxes.delete(box);
    this.save();
    this.onChange();
    return files;
  }

  save() {
    const out = {};
    for (const [k, list] of this.boxes) {
      const ready = list.filter((e) => e.state === 'ready').map(({ id, name, file }) => ({ id, name, file }));
      if (ready.length) out[k] = ready;
    }
    try {
      this.storage.setItem(KEY, JSON.stringify(out));
    } catch {}
  }
}

/** Longest side of a photo as it is sent: what a model looks at, and a tenth of the data. */
const SIDE = 2576;
const AS_IT_IS = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** A photo from the camera is large, and may be in a format (HEIC) agents cannot open: it goes as a JPEG of a sensible size. */
export async function smallerPhoto(file) {
  const asIs = { blob: file, name: file.name };
  if (!/^image\//.test(file.type) || file.type === 'image/svg+xml' || (AS_IT_IS.includes(file.type) && (file.size < 3 * 1024 * 1024 || file.type === 'image/gif'))) return asIs;
  try {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const scale = Math.min(1, SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.88));
      return blob && (blob.size < file.size || !AS_IT_IS.includes(file.type)) ? { blob, name: `${(file.name || '写真').replace(/\.\w+$/, '')}.jpg` } : asIs;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return asIs;
  }
}
