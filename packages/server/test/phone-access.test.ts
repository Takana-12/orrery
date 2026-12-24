// Who gets in from the phone's side, and who does not. Every test here is a request that must be refused, next to the
// one that differs from it only in being allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { request } from 'node:http';
import { HOST, ME, PHONE_IP, phoneWorld } from './phone-world.ts';
import type { PhoneWorld } from './phone-world.ts';

async function world(run: (w: PhoneWorld) => Promise<void>, on = true) {
  const w = await phoneWorld();
  try {
    if (on) await w.app.remote.setOn(true);
    await run(w);
  } finally {
    await w.end();
  }
}
const listening = (port: number): Promise<boolean> =>
  new Promise((ok) => {
    const s = connect(port, '127.0.0.1', () => (s.destroy(), ok(true)));
    s.on('error', () => ok(false));
  });

test('it is off to begin with; turning it off closes the port and every open connection at once', () => world(async (w) => {
  assert.equal(w.app.remote.view().on, false);
  assert.equal(await listening(w.port), false);
  await w.app.remote.setOn(true);
  assert.equal(await listening(w.port), true);
  const cookie = await w.pair();
  const ended = new Promise<string>((ok, fail) => {
    const req = request({ host: '127.0.0.1', port: w.port, path: '/p/stream', headers: { host: HOST, 'tailscale-user-login': ME, 'x-forwarded-for': PHONE_IP, 'x-orrery-phone': '1', cookie } }, (res) => {
      assert.equal(res.statusCode, 200);
      res.once('data', () => void w.app.remote.setOn(false));
      res.on('close', () => ok('closed'));
      res.on('error', () => {});
    });
    req.on('error', () => ok('closed'));
    req.end();
    setTimeout(() => fail(new Error('still open')), 3000).unref();
  });
  assert.equal(await ended, 'closed');
  assert.equal(await listening(w.port), false);
}, false));

test('a page needs the tailnet name, the right account and a device of that account', () => world(async (w) => {
  assert.equal((await w.call('GET', '/')).status, 200);
  const refused: [string, Record<string, string | undefined>][] = [
    ['asked for by address', { host: `127.0.0.1:${w.port}` }],
    ['another name (DNS rebinding)', { host: 'evil.example' }],
    ['not through Serve', { 'tailscale-user-login': undefined }],
    ['no address', { 'x-forwarded-for': undefined }],
    ['another account', { 'tailscale-user-login': 'friend@example.com', 'x-forwarded-for': '100.64.0.9' }],
    ['our account claimed from another account\'s device', { 'x-forwarded-for': '100.64.0.9' }],
    ['a claimed address before the real one', { 'x-forwarded-for': `${PHONE_IP}, 100.64.0.9` }],
    ['a tagged device', { 'x-forwarded-for': '100.64.0.10' }],
    ['an address nobody has', { 'x-forwarded-for': '203.0.113.5' }],
    ['through Funnel', { 'tailscale-funnel-request': '?1' }],
  ];
  for (const [why, headers] of refused) assert.equal((await w.call('GET', '/', undefined, headers)).status, 403, why);
}));

test('data needs a device that was let in, and its credential works from that device only', () => world(async (w) => {
  assert.equal((await w.call('GET', '/p/stream')).status, 401);
  const cookie = await w.pair();
  const project = w.app.addProject(w.home, 'x');
  const start = (headers: Record<string, string>, id = crypto.randomUUID()) => w.call('POST', '/p/start', { id, projectId: project, text: 'hello' }, headers);
  assert.equal((await start({})).status, 401);
  assert.equal((await start({ cookie: `${cookie}x` })).status, 401);
  assert.equal((await start({ cookie, 'x-forwarded-for': '100.64.0.3' })).status, 401, 'stolen, used from another device');
  assert.equal(w.started.length, 0);
  assert.equal((await start({ cookie })).status, 200);
  w.app.remote.removeDevice(w.app.remote.view().devices[0]!.id);
  assert.equal((await start({ cookie })).status, 401, 'taken out at the PC');
}));

test('another site cannot make the phone act: origin, header and content type are all needed', () => world(async (w) => {
  const cookie = await w.pair();
  const project = w.app.addProject(w.home, 'x');
  const body = () => ({ id: crypto.randomUUID(), projectId: project, text: 'hello' });
  for (const headers of [
    { origin: 'https://evil.example' }, { origin: 'null' }, { origin: undefined }, { origin: `http://${HOST}` }, { origin: `https://${HOST}:8443` },
    { origin: 'https://other.tail1234.ts.net' }, { 'x-orrery-phone': undefined }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' },
  ]) assert.equal((await w.call('POST', '/p/start', body(), { cookie, ...headers })).status, 403, JSON.stringify(headers));
  assert.equal((await w.call('POST', '/p/start', body(), { cookie, 'content-type': 'text/plain' })).status, 415);
  assert.equal(w.started.length, 0);
  const ok = await w.call('POST', '/p/start', body(), { cookie, 'sec-fetch-site': 'same-origin' });
  assert.equal(ok.status, 200);
  for (const h of Object.keys(ok.headers)) assert.ok(!h.startsWith('access-control'), 'no other site is ever given access');
}));

test('the credential is kept from scripts and other sites, and the PC keeps only its hash', () => world(async (w) => {
  w.app.remote.startPairing();
  const { ticket } = (await w.call('POST', '/p/pair', { code: w.app.remote.view().pairing!.code })).body;
  w.app.remote.decidePairing(true);
  const set = (await w.call('POST', '/p/pair/collect', { ticket })).headers['set-cookie']![0]!;
  for (const part of ['__Host-', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(set.includes(part), part);
  assert.ok(!/domain=/i.test(set));
  const token = set.split(';')[0]!.split('=')[1]!;
  assert.ok(!JSON.stringify(w.app.store.readRemote('devices')).includes(token));
  assert.ok(!JSON.stringify(w.app.snapshot()).includes(token));
}));

test('letting a device in takes the code from the PC and a yes at the PC', () => world(async (w) => {
  assert.equal((await w.call('POST', '/p/pair', { code: '00000000' })).status, 409, 'no code was asked for');
  w.app.remote.startPairing();
  const code = w.app.remote.view().pairing!.code!;
  const { status, body } = await w.call('POST', '/p/pair', { code: `${code.slice(0, 4)} ${code.slice(4)}` });
  assert.equal(status, 200);
  assert.equal(w.app.remote.view().pairing!.code, null, 'the code is used up');
  assert.equal((await w.call('POST', '/p/pair', { code })).status, 409);
  assert.deepEqual((await w.call('POST', '/p/pair/collect', { ticket: body.ticket })).body, { paired: false }, 'waiting for the human');
  assert.equal((await w.call('POST', '/p/pair/collect', { ticket: body.ticket }, { 'x-forwarded-for': '100.64.0.3' })).status, 403, 'another device with the ticket');
  w.app.remote.decidePairing(false);
  assert.equal((await w.call('POST', '/p/pair/collect', { ticket: body.ticket })).status, 403);
  assert.equal(w.app.remote.view().devices.length, 0);
}));

test('a wrong code can be tried a few times only', () => world(async (w) => {
  w.app.remote.startPairing();
  const code = w.app.remote.view().pairing!.code!;
  const wrong = String((Number(code) + 1) % 100_000_000).padStart(8, '0');
  for (let i = 0; i < 5; i++) assert.equal((await w.call('POST', '/p/pair', { code: wrong })).status, 403);
  assert.equal((await w.call('POST', '/p/pair', { code })).status, 409, 'the right one no longer works either');
}));

test('Funnel, another account or no Tailscale closes it; it opens again when that is over', () => world(async (w) => {
  w.net.funnel = true;
  await w.app.remote.check();
  assert.equal(await listening(w.port), false);
  assert.match(w.app.remote.view().error!, /Funnel/);
  assert.equal(w.app.remote.view().on, true, 'still what the human chose');
  w.net.funnel = false;
  await w.app.remote.check();
  assert.equal(await listening(w.port), true);
  w.net.up = false;
  await w.app.remote.check();
  assert.equal(await listening(w.port), false);
}));

test('turning it on without Tailscale says why and stays off', () => world(async (w) => {
  w.net.up = false;
  await assert.rejects(w.app.remote.setOn(true), /Tailscale/);
  assert.equal(w.app.remote.view().on, false);
  assert.equal(await listening(w.port), false);
}, false));

test('nothing of the PC\'s own API is there, and files are the named ones only', () => world(async (w) => {
  const cookie = await w.pair();
  for (const [method, path] of [
    ['GET', '/api/state'], ['GET', '/js/main.js'], ['GET', '/index.html'], ['GET', '/shared/store.js'], ['GET', '/%2e%2e/package.json'], ['GET', '/__proto__'], ['GET', '/shared/../../src/app.ts'],
    ['GET', '/p/settings'], ['POST', '/p/settings'], ['POST', '/p/remote'], ['POST', '/p/projects'], ['POST', '/p/work/x/run'], ['POST', '/p/work/x/archive'], ['GET', '/p/projects/x/env'], ['POST', '/p/open-path'], ['GET', '/p/attachments/x'], ['GET', '/js/ui/dom.js'],
  ] as const) {
    const r = await w.call(method, path, method === 'POST' ? {} : undefined, { cookie });
    assert.ok([403, 404].includes(r.status), `${method} ${path} -> ${r.status}`);
  }
  assert.ok([403, 405].includes((await w.call('PUT', '/p/start', {}, { cookie })).status));
  const page = await w.call('GET', '/');
  assert.match(String(page.headers['content-security-policy']), /default-src 'none'.*frame-ancestors 'none'/);
  // Named one by one at the server, so that nothing slips in; and none of the page's own is forgotten there.
  const own = readdirSync(new URL('../phone/', import.meta.url)).filter((n) => /\.(js|css)$/.test(n)).map((n) => `/${n}`);
  assert.ok(own.includes('/phone.js') && own.includes('/deck.css'));
  for (const f of [...own, '/shared/markdown.js', '/shared/text.js', '/shared/icons.js', '/shared/ai-choice.js', '/manifest.webmanifest', '/icon-180.png']) assert.equal((await w.call('GET', f)).status, 200, f);
}));

test('a file is taken only from a device that was let in, from our page, as a file', () => world(async (w) => {
  const path = `/p/attachments/${crypto.randomUUID()}?name=a.txt&at=0&total=3`;
  const raw = { 'content-type': 'application/octet-stream' };
  assert.equal((await w.call('POST', path, 'abc', raw)).status, 401);
  const cookie = await w.pair();
  assert.equal((await w.call('POST', path, 'abc', { cookie })).status, 415, 'as JSON');
  assert.equal((await w.call('POST', path, 'abc', { ...raw, cookie, origin: 'https://evil.example' })).status, 403);
  assert.equal((await w.call('POST', path, 'abc', { ...raw, cookie, 'x-orrery-phone': undefined })).status, 403);
  assert.equal((await w.call('POST', '/p/start', '{"id":"x"}', { ...raw, cookie })).status, 415, 'an instruction as a file');
  assert.equal((await w.call('POST', path, 'abc', { ...raw, cookie })).status, 200);
}));
