// Files that go along with a message. The message names their paths and the agent opens them there, so they travel through
// the queue, "send when finished" and resume like any other text. The PC's screen writes the same words
// (public/js/ui/attachments.js).
const NOTE = '添付ファイル（次のパスにあります。開いて確認してください）:';

export function withFiles(text: string, paths: string[]): string {
  if (!paths.length) return text;
  return `${text.trim() || '添付ファイルを確認してください。'}\n\n${NOTE}\n${paths.map((p) => `- ${p}`).join('\n')}`;
}

/** A message as the human wrote it, and the names of what went along. */
export function splitFiles(message: string): { text: string; files: string[] } {
  const at = message.lastIndexOf(`\n\n${NOTE}\n`);
  if (at < 0) return { text: message, files: [] };
  const lines = message.slice(at + NOTE.length + 3).split('\n').filter(Boolean);
  if (!lines.length || !lines.every((l) => l.startsWith('- '))) return { text: message, files: [] };
  return { text: message.slice(0, at), files: lines.map((l) => l.split(/[\\/]/).pop()!) };
}
