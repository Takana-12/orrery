// Locate an official Codex CLI binary without touching credentials.
// CODEX_BIN decides when it is set. Otherwise the newest of: codex on PATH, the binary bundled with the official
// VS Code extension, the one the Codex desktop app carries.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { host } from '#host';
import { NewestProgram } from '../../provider-shared/src/newest-program.ts';

function fromVsCode(): string[] {
  const extRoot = join(homedir(), '.vscode', 'extensions');
  if (!existsSync(extRoot)) return [];
  return readdirSync(extRoot).filter((x) => x.startsWith('openai.chatgpt-')).map((d) => join(extRoot, d, 'bin', host.archTag, host.executableName('codex')));
}

const newest = new NewestProgram({ candidates: async () => [host.findExecutable('codex'), ...fromVsCode(), ...(await host.agentAppPrograms('codex'))] });

const chosenByHand = (): string | null => (process.env.CODEX_BIN && existsSync(process.env.CODEX_BIN) ? process.env.CODEX_BIN : null);

/** The copy that would be started now, without waiting (null: not known yet). */
export const currentCodex = (): string | null => chosenByHand() ?? newest.current;

/** fresh: look at the machine again now. */
export async function findCodex(opts: { fresh?: boolean } = {}): Promise<string> {
  const found = chosenByHand() ?? (await (opts.fresh ? newest.look() : newest.find()));
  if (found) return found;
  throw new Error('Codexのバイナリが見つかりません。`npm i -g @openai/codex` で導入するか、環境変数 CODEX_BIN を設定してください。');
}
