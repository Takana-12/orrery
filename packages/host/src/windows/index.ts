// Windows: Job Objects for process ownership, DPAPI for secrets, PowerShell / cmd for the few things Node cannot do.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, globSync, lstatSync } from 'node:fs';
import { freemem, homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { Host } from '../types.ts';
import { WinJob } from './winjob.ts';
import { fixedDisks } from './disks.ts';
import { protect, unprotect } from './dpapi.ts';

/** `start` treats & as a command separator, so it is escaped. */
const start = (...args: string[]) => spawn('cmd', ['/c', 'start', '', ...args], { stdio: 'ignore', detached: true, windowsHide: true });

const find = (cwd: string, pattern: string): string[] => {
  try {
    return globSync(pattern, { cwd }).map((p) => join(cwd, p));
  } catch {
    return [];
  }
};

export const host: Host = {
  os: 'windows',
  archTag: `windows-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`,
  createJob: () => new WinJob(),
  ownedSpawn: {},
  protect,
  unprotect,
  executableName: (base) => `${base}.exe`,
  findExecutable(base) {
    for (const dir of (process.env.PATH ?? '').split(';')) {
      const file = join(dir.replaceAll('"', '').trim(), `${base}.exe`);
      // lstat: what the Store puts on PATH are links that cannot be followed, only started.
      try {
        if (dir.trim() && isAbsolute(file) && !lstatSync(file).isDirectory()) return file;
      } catch {}
    }
    return null;
  },
  async agentAppPrograms(agent) {
    if (agent === 'claude') {
      // The Store app keeps it in its own data folder, the classic installer under Roaming. One folder per version.
      const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
      const roaming = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
      return [...find(join(local, 'Claude-Data'), '*/claude-code/*/*/claude.exe'), ...find(join(roaming, 'Claude', 'claude-code'), '*/claude.exe')];
    }
    // A Store app: its folder has the version in its name and cannot be listed, so Windows is asked where it is.
    const packages = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages';
    const out = await new Promise<string>((ok) => {
      execFile('reg.exe', ['query', packages, '/s', '/f', 'OpenAI.Codex_', '/d', '/v', 'PackageRootFolder'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 }, (_e, stdout) => ok(stdout));
    });
    return [...out.matchAll(/PackageRootFolder\s+REG_SZ\s+(.+)/g)].map((m) => join(m[1].trim(), 'app', 'resources', 'codex.exe')).filter((p) => existsSync(p));
  },
  tailscaleBin() {
    const usual = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
    return existsSync(usual) ? usual : host.findExecutable('tailscale');
  },
  freeMemoryBytes: () => freemem(),
  defaultDataDir: () => join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'AgentControlRoom'),
  workRoots() {
    const system = ['Windows', 'Users', 'Program Files', 'Program Files (x86)', 'ProgramData', 'PerfLogs', 'Recovery', 'System Volume Information', 'Drivers', 'Intel', 'AMD', 'NVIDIA', 'adobeTemp', 'msys64', 'msys32', 'cygwin64', 'MinGW', 'XboxGames'];
    return [
      { path: homedir(), skip: ['AppData', 'Favorites', 'Links', 'Searches', 'Contacts', 'Saved Games', '3D Objects', 'Music', 'scoop'] },
      ...fixedDisks().map((path) => ({ path, skip: system })),
    ];
  },
  openExternal: (url) => void start(url.replace(/&/g, '^&')).unref(),
  // Explorer, not `start`: no cmd in between to read & or ^ in the path. A path cannot hold ", so quoting it is enough.
  openPath(path, reveal) {
    const child = spawn('explorer.exe', [reveal ? `/select,"${path}"` : `"${path}"`], { stdio: 'ignore', detached: true, windowsVerbatimArguments: true });
    child.on('error', () => {});
    child.unref();
  },
  openAppWindow(url, onFail) {
    const child = start('msedge', `--app=${url}`);
    child.on('error', onFail);
    child.unref();
  },
  pickFolder() {
    const script =
      "Add-Type -AssemblyName System.Windows.Forms; $o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true; ShowInTaskbar=$false; Opacity=0}; $o.Show(); $o.Activate(); " +
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'プロジェクトのフォルダを選択'; $d.ShowNewFolderButton = $false; " +
      "if ($d.ShowDialog($o) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $d.SelectedPath }; $o.Close()";
    return new Promise((resolvePick, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8', timeout: 300_000, windowsHide: true }, (err, stdout) => {
        if (err) return reject(err);
        resolvePick(stdout.trim() || null);
      });
    });
  },
  childImages(pid) {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${Number(pid)}" | ForEach-Object { $_.Name }`], { encoding: 'utf8', windowsHide: true });
    return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  },
  adoptShellPath() {},
};
