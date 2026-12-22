// Which copy of an agent's program to start. A computer often has several official copies of the same program (the one
// Orrery ships with, one on PATH, one its desktop app or editor extension keeps up to date), and a program only knows
// the models that existed when it was made. Orrery used to hold on to one copy, so a new model showed up here days
// after it was in the official apps. Now the newest copy on the machine is used, whichever that is.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';

/** Numbers of a version, and whether it is a preview: "codex-cli 0.179.0-alpha.5.1" -> [0,179,0], [5,1]. Null: not a version. */
export function parseVersion(text: string): { release: number[]; pre: number[] | null } | null {
  const m = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(text);
  if (!m) return null;
  return { release: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? (m[4].match(/\d+/g) ?? []).map(Number) : null };
}

const compareNumbers = (a: number[], b: number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

/** > 0 when `a` is newer. A preview comes before the release it leads up to; what is not a version is oldest. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return Number(!!x) - Number(!!y);
  const d = compareNumbers(x.release, y.release);
  if (d) return d;
  if (!x.pre || !y.pre) return Number(!x.pre) - Number(!y.pre);
  return compareNumbers(x.pre, y.pre);
}

const askVersion = (path: string): Promise<string> =>
  new Promise((ok, no) => {
    execFile(path, ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true }, (e, out) => (e ? no(e) : ok(out)));
  });

export interface NewestProgramOptions {
  /** Every copy worth considering, asked again each time the choice is made (apps update themselves while we run). */
  candidates: () => Promise<(string | null)[]>;
  /** May this version be used at all? Default: any. */
  accepts?: (version: string) => boolean;
  version?: (path: string) => Promise<string>;
  /** How long a choice is kept before looking again. */
  keepMs?: number;
}

/** Looking takes a second or so (each copy is asked for its version), so it always happens beside other work. */
export class NewestProgram {
  private readonly o: NewestProgramOptions;
  private chosen: string | null = null;
  private lookedAt = 0;
  private looking: Promise<string | null> | null = null;
  /** What each file answered to --version. Keyed by the file's date and size, too: an update replaces it in place. */
  private readonly versions = new Map<string, string | null>();

  constructor(o: NewestProgramOptions) {
    this.o = o;
  }

  /** The newest copy as of the last look, without waiting. Null: none, or not looked yet. An old look is renewed behind. */
  get current(): string | null {
    if (Date.now() - this.lookedAt >= (this.o.keepMs ?? 10 * 60_000)) void this.look();
    // The app a copy belongs to may have removed it since (it keeps one version at a time).
    if (this.chosen && !existsSync(this.chosen)) {
      this.chosen = null;
      void this.look();
    }
    return this.chosen;
  }

  /** The newest usable copy, waiting for the first look (or the one replacing a copy that is gone). */
  async find(): Promise<string | null> {
    return this.current ?? (await (this.looking ?? this.look()));
  }

  /** Look now. Path of the newest usable copy, or null when there is none. */
  look(): Promise<string | null> {
    this.looking ??= this.choose().finally(() => (this.looking = null));
    return this.looking;
  }

  private async choose(): Promise<string | null> {
    this.lookedAt = Date.now();
    const paths = [...new Set(await this.o.candidates().catch(() => []))].filter((p) => p !== null);
    const versions = await Promise.all(paths.map((p) => this.versionOf(p)));
    let best: { path: string; version: string } | null = null;
    paths.forEach((path, i) => {
      const version = versions[i];
      if (!version || (this.o.accepts && !this.o.accepts(version))) return;
      if (!best || compareVersions(version, best.version) > 0) best = { path, version };
    });
    return (this.chosen = (best as { path: string } | null)?.path ?? null);
  }

  /** Null: it is not there, or does not run. */
  private async versionOf(path: string): Promise<string | null> {
    try {
      const { mtimeMs, size } = await stat(path);
      const key = `${path}|${mtimeMs}|${size}`;
      if (!this.versions.has(key)) {
        const said = await (this.o.version ?? askVersion)(path).then((v) => v.trim(), () => null);
        this.versions.set(key, said && parseVersion(said) ? said : null);
      }
      return this.versions.get(key)!;
    } catch {
      return null;
    }
  }
}
