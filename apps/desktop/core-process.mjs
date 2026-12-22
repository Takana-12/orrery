// The app shell's side of the core's process (core-host.mjs): start it, answer what it asks, hear what it tells.
import { utilityProcess } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The core could not start because something else holds its port. */
export class CorePortInUse extends Error {
  constructor(port, message) {
    super(message);
    this.port = port;
  }
}

/**
 * Start the core. Resolves once its server answers, with { url, home, pid, updated(newVersion), setRemote(on), shutdown() }.
 * @param {{
 *   calls: Record<string, (...args: any[]) => unknown>,   what the core may ask of the shell, by name
 *   onState: (s: { counts: Record<string, number>, pending: any[], remote: { on: boolean, available: boolean, open: boolean, keepAwake: boolean } }) => void,
 *   onShutdownRequest: () => void,
 *   onGone: (code: number) => void,                       it ended without being asked to
 * }} o
 */
export function startCore({ calls, onState, onShutdownRequest, onGone }) {
  const child = utilityProcess.fork(join(dirname(fileURLToPath(import.meta.url)), 'core-host.mjs'), [], { serviceName: 'Orrery core', stdio: 'inherit', cwd: process.cwd() });
  let stopping = false;
  let up = false;
  let stopped = () => {};
  let asked = 0;
  const switching = new Map();
  const gone = new Promise((r) => child.once('exit', r));
  return new Promise((resolve, reject) => {
    child.on('message', async (m) => {
      if (m.t === 'call') {
        try {
          const value = await calls[m.name](...m.args);
          child.postMessage({ t: 'reply', id: m.id, ok: true, value: value ?? null });
        } catch (e) {
          child.postMessage({ t: 'reply', id: m.id, ok: false, error: String(e?.message ?? e) });
        }
      } else if (m.t === 'state') onState(m);
      else if (m.t === 'shutdown-request') onShutdownRequest();
      else if (m.t === 'remote-set') {
        switching.get(m.id)?.(m.error);
        switching.delete(m.id);
      } else if (m.t === 'stopped') stopped();
      else if (m.t === 'failed') {
        stopping = true;
        child.kill();
        reject(m.portInUse ? new CorePortInUse(m.portInUse, m.message) : new Error(m.message));
      } else if (m.t === 'ready') {
        up = true;
        resolve({
          url: m.url,
          home: m.home,
          pid: child.pid,
          updated: (newVersion) => child.postMessage({ t: 'updater', newVersion }),
          /** スマホから操作 on or off. Rejects with the reason when it was refused. */
          setRemote: (on) =>
            new Promise((done, refused) => {
              const id = ++asked;
              switching.set(id, (error) => (error === null ? done() : refused(new Error(error))));
              child.postMessage({ t: 'remote', id, on });
            }),
          /** Stop the agents and close the database, then end the process. */
          shutdown: async () => {
            stopping = true;
            const done = new Promise((r) => (stopped = r));
            child.postMessage({ t: 'shutdown' });
            await Promise.race([done, gone]);
            child.kill();
          },
        });
      }
    });
    void gone.then((code) => {
      for (const answer of switching.values()) answer('裏で動くプロセスが終了しました');
      if (stopping) return;
      if (up) onGone(code);
      else reject(new Error(`裏で動くプロセスを始められませんでした（終了コード ${code}）`));
    });
    child.once('spawn', () => child.postMessage({ t: 'start' }));
  });
}
