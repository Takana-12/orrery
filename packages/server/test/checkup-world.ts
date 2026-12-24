// An Orrery whose helper answers こだわり診断 with what a test gives it: the real app, database, prompts and checks.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CheckupReader } from '../../provider-shared/src/checkup.ts';
import type { CheckupWebAsk } from '../../provider-shared/src/checkup.ts';
import { App } from '../src/app.ts';

export const MODELS = [
  { id: 'opus', label: 'Opus 5.6', description: 'For complex work', efforts: ['low', 'medium', 'high'] },
  { id: 'sonnet', label: 'Sonnet 5.6', description: 'Efficient', efforts: ['low', 'medium', 'high'] },
  { id: 'claude-opus-4-6', label: 'Opus 4.6', description: 'Old', efforts: ['low', 'max'] },
];
export const PAGE = 'https://claude.dev/blog/getting-the-most-out-of-opus-5-6/';

export function checkupWorld({ home = mkdtempSync(join(tmpdir(), 'orrery-checkup-')) }: { home?: string } = {}) {
  const w = {
    models: MODELS as typeof MODELS,
    findings: [] as unknown[],
    summary: '見立て',
    /** What the helper was given, last first. */
    prompts: [] as string[],
    web: { text: JSON.stringify({ points: [{ text: '基準を書く', title: 'Opus 5.6', url: PAGE }] }) as string | null, opened: [PAGE], prompts: [] as string[] },
    /** Set to make the reading wait. */
    gate: null as Promise<void> | null,
  };
  const askWeb: CheckupWebAsk = async (_c, prompt) => (w.web.prompts.push(prompt), { text: w.web.text, opened: w.web.opened });
  const reader = new CheckupReader(async (_c, prompt) => {
    w.prompts.unshift(prompt);
    await w.gate;
    return JSON.stringify({ summary: w.summary, findings: w.findings });
  }, askWeb);
  const agent = (provider: string) => new Proxy({
    provider, capabilities: () => ({}), listModels: async () => (provider === 'claude' ? w.models : []), authStatus: async () => ({ loggedIn: true }), limits: async () => [], isLive: () => false, shutdown: async () => {},
    researchGuidance: reader.research.bind(reader), diagnosePreferences: reader.diagnose.bind(reader),
  } as Record<string | symbol, unknown>, { get: (t, k) => (k in t ? t[k] : async () => null) });
  const app = new App({ dbPath: join(home, 'db.sqlite'), speech: { close() {}, status: () => ({ state: 'ready' }) } as never, adapters: () => ({ claude: agent('claude'), codex: agent('codex') }) as never });
  app.setSettings({ providers: ['claude'] });
  const checkup = () => app.snapshot().knowledge.checkup;
  return {
    w, app, home, checkup,
    /** Look, and wait for the end. */
    look: async (ai: unknown = { provider: 'claude', model: 'sonnet', effort: 'medium' }) => {
      app.startCheckup(ai);
      for (let i = 0; i < 400 && checkup().running; i++) await new Promise((r) => setTimeout(r, 5));
      return checkup();
    },
    end: async (keep = false) => {
      await app.shutdown();
      if (!keep) rmSync(home, { recursive: true, force: true });
    },
  };
}
