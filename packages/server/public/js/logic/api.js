// Talking to the Orrery server: JSON calls, file upload, and the state stream. Every answer is { status, body };
// status 0 means the server could not be reached (nothing was sent).
import { store } from './store.js';

/** A read that takes longer than this is given up. */
const READ_MS = 60_000;
/** Everything asked and not yet answered: the browser lets only six of these (the state stream included) through at once. */
const asked = new Set();

/** ms: how long to wait for the answer. Reads have a limit by themselves; what changes something waits until it is told. */
export async function api(path, body, { ms = body === undefined ? READ_MS : 0 } = {}) {
  const stop = new AbortController();
  asked.add(stop);
  const timer = ms ? setTimeout(() => stop.abort(), ms) : null;
  timer?.unref?.(); // (in the tests, which run in Node)
  try {
    const r = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'x-control-room-token': store.token },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: stop.signal,
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: { error: stop.signal.aborted ? 'Orreryから返事がありません。' : 'Orreryに接続できません。何も送信されていません。' } };
  } finally {
    clearTimeout(timer);
    asked.delete(stop);
  }
}

/** Stop waiting for everything asked so far, so that what is asked next gets through at once. */
export function dropAsked() {
  for (const stop of [...asked]) stop.abort();
}

/** Send a file as the request body (no JSON, no base64). */
export async function upload(path, file) {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-control-room-token': store.token }, body: file });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: { error: 'Orreryに接続できません。添付されていません。' } };
  }
}

/**
 * Follow the server's state stream for as long as the page lives, reconnecting when it drops.
 * onState(snapshot) for every push; onStatus('connected' | 'lost' | 'refused') when the connection changes, and
 * 'undrawn' when onState failed: a fault of the page, not of the connection, which is kept ('connected' once it works again).
 */
export async function followState(onState, onStatus) {
  let drawn = true;
  const show = (snapshot) => {
    try {
      onState(snapshot);
      if (!drawn) onStatus('connected');
      drawn = true;
    } catch (e) {
      console.error(e);
      drawn = false;
      onStatus('undrawn');
    }
  };
  for (;;) {
    const stop = new AbortController();
    try {
      const r = await fetch('/api/stream', { headers: { 'x-control-room-token': store.token }, signal: stop.signal });
      if (r.status === 401) return onStatus('refused');
      if (!r.ok) throw new Error(String(r.status));
      onStatus('connected');
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (chunk.startsWith('data: ')) show(JSON.parse(chunk.slice(6)));
        }
      }
    } catch {}
    // Whatever ended it, the old connection is let go: left open, a few of them would take every one the browser allows,
    // and nothing asked afterwards would get through.
    stop.abort();
    onStatus('lost');
    await new Promise((res) => setTimeout(res, 2000));
  }
}
