// The control room core, in a process of its own (started by core-process.mjs). It holds everything that can take a
// moment — the database, the agents, git, the local server — so none of it can keep the window from answering.
// What only the app shell can do (the folder dialog, opening a page in the browser, updating the app) is asked of it.
// Messages, core → shell: ready | failed | state | call | remote-set | shutdown-request | stopped
//           shell → core: start | reply | updater | remote | shutdown
import { launch, PortInUseError } from '../../packages/server/src/launch.ts';

const port = process.parentPort;
const send = (m) => port.postMessage(m);
/** @type {Awaited<ReturnType<typeof launch>> | null} */
let running = null;

// ---- asking the shell ----
let asked = 0;
const waiting = new Map();
const ask = (name, ...args) =>
  new Promise((resolve, reject) => {
    const id = ++asked;
    waiting.set(id, { resolve, reject });
    send({ t: 'call', id, name, args });
  });

/** The newer version waiting on GitHub, as last told by the shell: the state stream needs it at once, not after a round trip. */
let newVersion = null;
const appUpdate = {
  status: () => ask('update.status'),
  update: () => ask('update.update'),
  restart: () => ask('update.restart'),
  check: () => ask('update.check'),
  newVersion: () => newVersion,
};

// ---- telling the shell what its tray and its notifications show ----
const TELL_MS = 400;
let timer = null;
let told = '';
function tell() {
  timer = null;
  if (!running) return;
  const { counts, items, remote } = running.app.snapshot({ history: false });
  const m = {
    t: 'state',
    counts,
    // スマホから操作: what the tray's switch shows, and whether this PC is to stay awake.
    remote: { on: remote.on, available: remote.available, open: remote.open, keepAwake: remote.keepAwake },
    pending: items.filter((i) => i.status === 'pending').map((i) => ({ id: i.id, type: i.type, taskTitle: i.taskTitle, summary: String(i.summary).slice(0, 160), sessionId: i.sessionId })),
  };
  const sig = JSON.stringify(m);
  if (sig === told) return;
  told = sig;
  send(m);
}

async function start() {
  try {
    running = await launch({
      onShutdownRequest: () => send({ t: 'shutdown-request' }),
      pickFolder: () => ask('pickFolder'),
      clearShellCache: () => ask('clearShellCache'),
      openExternal: (url) => void ask('openExternal', url).catch(() => {}),
      appUpdate,
    });
  } catch (e) {
    send({ t: 'failed', portInUse: e instanceof PortInUseError ? e.port : null, message: e instanceof PortInUseError ? e.message : String(e?.stack ?? e) });
    return;
  }
  process.on('unhandledRejection', (e) => running.logProblem('unhandledRejection', e));
  process.on('uncaughtException', (e) => running.logProblem('uncaughtException', e));
  running.app.on('change', () => (timer ??= setTimeout(tell, TELL_MS)));
  send({ t: 'ready', url: running.url, home: running.home });
  tell();
}

port.on('message', ({ data: m }) => {
  if (m.t === 'start') void start();
  else if (m.t === 'reply') {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.ok) w?.resolve(m.value);
    else w?.reject(new Error(m.error));
  } else if (m.t === 'updater') {
    newVersion = m.newVersion;
    running?.app.emit('change');
  } else if (m.t === 'remote') {
    // From the tray. Turning it on may be refused (Tailscale is not connected): the reason goes back.
    void Promise.resolve().then(() => running.app.remote.setOn(m.on)).then(() => send({ t: 'remote-set', id: m.id, error: null }), (e) => send({ t: 'remote-set', id: m.id, error: String(e?.message ?? e) }));
  } else if (m.t === 'shutdown') {
    void Promise.resolve(running?.shutdown()).catch(() => {}).then(() => { send({ t: 'stopped' }); });
  }
});
