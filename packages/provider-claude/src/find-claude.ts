// Which Claude Code to start: the newest official copy on this machine. The Agent SDK ships with one, but that one is
// as old as this build of Orrery; the terminal's and the Claude desktop app's keep themselves up to date.
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { executableName, host, npmTag } from '#host';
import { NewestProgram, parseVersion } from '../../provider-shared/src/newest-program.ts';

/** The binary that ships with the Agent SDK, and its version: the one the SDK was made for. */
function shipped(): { path: string; version: string | null } | null {
  try {
    const { resolve } = createRequire(import.meta.url);
    const path = join(dirname(resolve(`@anthropic-ai/claude-agent-sdk-${npmTag}/package.json`)), executableName('claude'));
    return { path, version: JSON.parse(readFileSync(join(dirname(resolve('@anthropic-ai/claude-agent-sdk')), 'package.json'), 'utf8')).claudeCodeVersion ?? null };
  } catch {
    return null;
  }
}

const own = shipped();

/** The SDK speaks to newer Claude Codes of the same major version; across a major one it may not, so that is not tried. */
export const sameMajor = (version: string, than: string): boolean => parseVersion(version)?.release[0] === parseVersion(than)?.release[0];

const newest = new NewestProgram({ candidates: async () => [own?.path ?? null, host.findExecutable('claude'), ...(await host.agentAppPrograms('claude'))], accepts: (v) => sameMajor(v, own?.version ?? '2.0.0') });

const chosenByHand = (): string | null => (process.env.CLAUDE_BIN && existsSync(process.env.CLAUDE_BIN) ? process.env.CLAUDE_BIN : null);

/**
 * The copy to start now, without waiting: until the first look is over, the one we ship with.
 * CLAUDE_BIN decides when it is set (a way out should a newer copy ever misbehave).
 */
export const currentClaude = (): string => chosenByHand() ?? newest.current ?? own?.path ?? 'claude';

/** The same, waiting for the first look. fresh: look at the machine again now. */
export async function findClaude(opts: { fresh?: boolean } = {}): Promise<string> {
  if (!chosenByHand()) await (opts.fresh ? newest.look() : newest.find());
  return currentClaude();
}
