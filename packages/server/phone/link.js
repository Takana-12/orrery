// Talking to the PC: requests, and the state it pushes. No DOM.
// iOS stops a page that is not on screen and drops its connections without telling it, so the connection is taken as
// dead when nothing (not even the PC's regular sign of life) has come for a while, and made again when the page is back.

const HEADERS = { 'content-type': 'application/json', 'x-orrery-phone': '1' };
const SILENCE_MS = 45_000;

/** Status 0: no answer from Orrery itself (no connection, or Tailscale answered in its place). */
export async function ask(path, body) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 30_000);
  try {
    // A piece of a file goes as it is, anything else as JSON.
    const piece = body instanceof Blob;
    const r = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers: piece ? { ...HEADERS, 'content-type': 'application/octet-stream' } : HEADERS, body: body === undefined ? undefined : piece ? body : JSON.stringify(body), signal: stop.signal, cache: 'no-store' });
    if (!/json/.test(r.headers.get('content-type') ?? '')) return { status: 0, body: {} };
    return { status: r.status, body: await r.json() };
  } catch {
    return { status: 0, body: {} };
  } finally {
    clearTimeout(timer);
  }
}

/** onState(push); onLine('on' | 'off' | 'unpaired' | 'refused', why). Returns wake(): try now instead of waiting. */
export function follow(onState, onLine) {
  let current = null;
  let last = 0;
  let nudge = () => {};
  const run = async () => {
    for (let wait = 1000; ; wait = Math.min(wait * 1.7, 15_000)) {
      const stop = (current = new AbortController());
      const watch = setInterval(() => Date.now() - last > SILENCE_MS && stop.abort(), 5000);
      last = Date.now();
      let ended = ['off', null];
      try {
        const r = await fetch('/p/stream', { headers: HEADERS, signal: stop.signal, cache: 'no-store' });
        if (!r.ok) {
          const why = /json/.test(r.headers.get('content-type') ?? '') ? (await r.json()).error : null;
          ended = r.status === 401 ? ['unpaired', why] : why && r.status === 403 ? ['refused', why] : ['off', why];
        } else {
          onLine('on');
          wait = 1000;
          const reader = r.body.getReader();
          const text = new TextDecoder();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            last = Date.now();
            buf += text.decode(value, { stream: true });
            for (let at; (at = buf.indexOf('\n\n')) >= 0; buf = buf.slice(at + 2)) if (buf.startsWith('data: ')) onState(JSON.parse(buf.slice(6, at)));
          }
        }
      } catch {}
      clearInterval(watch);
      stop.abort(); // the old connection is let go, whatever ended it
      onLine(...ended);
      await new Promise((ok) => {
        const t = setTimeout(ok, wait);
        nudge = () => (clearTimeout(t), ok());
      });
    }
  };
  void run();
  return () => {
    // Back on screen: an old connection may look open and be dead.
    if (Date.now() - last > 25_000) current?.abort();
    nudge();
  };
}
