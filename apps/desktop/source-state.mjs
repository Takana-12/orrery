// What the source in the repository looks like right now: the commit plus a fingerprint of uncommitted changes.
// Compared with the build-info.json of the running app to tell whether an update is available.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const options = (root) => ({ cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const git = (root, args) => execFileSync('git', args, { ...options(root), stdio: ['ignore', 'pipe', 'ignore'] });
const gitLater = (root, args) => new Promise((ok, fail) => execFile('git', args, options(root), (e, out) => (e ? fail(e) : ok(out))));

const NONE = { commit: null, subject: null, dirty: false, fingerprint: null };
const COMMIT = ['rev-parse', 'HEAD'];
const SUBJECT = ['log', '-1', '--format=%s'];
const STATUS = ['status', '--porcelain', '--untracked-files=all'];
const DIFF = ['diff', 'HEAD', '--binary'];
const stateFrom = (commit, subject, status, diff) => ({
  commit: commit.trim(), subject: subject.trim(), dirty: status.length > 0,
  fingerprint: createHash('sha1').update(commit.trim()).update('\0').update(status).update('\0').update(diff).digest('hex').slice(0, 16),
});

/** @returns {{ commit: string | null, subject: string | null, dirty: boolean, fingerprint: string | null }} */
export function sourceState(root) {
  try {
    const status = git(root, STATUS);
    return stateFrom(git(root, COMMIT), git(root, SUBJECT), status, status ? git(root, DIFF) : '');
  } catch {
    return NONE;
  }
}

/** The same without holding up the process that asks: git takes over half a second here, and the window must not wait for it. */
export async function sourceStateLater(root) {
  try {
    const [commit, subject, status] = await Promise.all([COMMIT, SUBJECT, STATUS].map((args) => gitLater(root, args)));
    return stateFrom(commit, subject, status, status ? await gitLater(root, DIFF) : '');
  } catch {
    return NONE;
  }
}
