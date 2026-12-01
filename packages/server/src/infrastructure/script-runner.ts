// Running a schedule's script: one JavaScript file, run by the Node.js that runs this app (in the packaged app the exe
// doubles as Node through ELECTRON_RUN_AS_NODE, so no separate Node installation is needed, on either OS). What it
// prints to stdout is its result; stderr and the exit code say why it failed. Everything it starts ends with it.
import { spawn } from 'node:child_process';
import { createJob, ownedSpawn } from '#host';

export interface ScriptResult {
  ok: boolean;
  exitCode: number | null;
  /** What it printed to stdout (cut at `maxOutput`). */
  stdout: string;
  /** The end of what it printed to stderr, with a note from here when it was stopped or could not start. */
  stderr: string;
  timedOut: boolean;
}

export interface ScriptRunOptions {
  timeoutMs: number;
  /** Longest stdout kept, in characters; the rest is dropped (and said so at the end). */
  maxOutput: number;
}

const ERR_TAIL = 4000;

export type RunScript = (file: string, cwd: string, env: Record<string, string>, opts: ScriptRunOptions) => Promise<ScriptResult>;

export const runScript: RunScript = (file, cwd, env, { timeoutMs, maxOutput }) =>
  new Promise((done) => {
    let stdout = '';
    let dropped = false;
    let stderr = '';
    let timedOut = false;
    const child = spawn(process.execPath, [file], {
      cwd,
      env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '1', NO_COLOR: '1' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...ownedSpawn,
    });
    const job = createJob();
    try {
      if (child.pid) job.assign(child.pid);
    } catch {}
    const timer = setTimeout(() => {
      timedOut = true;
      job.terminate();
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      if (stdout.length >= maxOutput) return void (dropped = true);
      stdout += d;
      if (stdout.length > maxOutput) {
        stdout = stdout.slice(0, maxOutput);
        dropped = true;
      }
    });
    child.stderr.on('data', (d: string) => {
      stderr = (stderr + d).slice(-ERR_TAIL * 2);
    });
    let finished = false;
    const finish = (code: number | null, note = '') => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      job.close();
      if (timedOut) note += `\n[Orrery] ${Math.round(timeoutMs / 60000)}分たっても終わらなかったため止めました`;
      done({ ok: code === 0 && !timedOut, exitCode: code, stdout: dropped ? `${stdout}\n…（出力が長すぎるため、ここまでにしました）` : stdout, stderr: (stderr + note).slice(-ERR_TAIL).trim(), timedOut });
    };
    child.once('error', (e) => finish(null, `\n[Orrery] 実行できませんでした: ${e.message}`));
    child.once('close', (code) => finish(code));
  });
