// What the human said to one piece of work, for "送ったメッセージ" in its panel. The record keeps everything the agent
// was told under one role; what Orrery sent by itself (a failed check handed back, a resume after a plan limit) is left out.
import type { SqliteStore, TranscriptEntry } from '../infrastructure/sqlite-store.ts';
import { isFixMessage } from './checker.ts';
import { USAGE_RESUME_MESSAGE } from './usage-resume.ts';

export type SentMessage = Pick<TranscriptEntry, 'seq' | 'at' | 'text'>;

const byOrrery = (text: string): boolean => text === USAGE_RESUME_MESSAGE || isFixMessage(text);

/** Oldest first, in full: however long the work is, these are only what a person typed. */
export const sentMessages = (store: Pick<SqliteStore, 'userEntries'>, sessionId: string): SentMessage[] =>
  store.userEntries(sessionId).filter((m) => !byOrrery(m.text));
