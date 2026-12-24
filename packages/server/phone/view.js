// What the phone's screens say, worked out from the state the PC sent. No DOM, so it can be tested as it is.

export const RISK = { delete: '削除', push: 'push', deploy: 'デプロイ', send: '外部への送信' };
/** What an instruction from here does to work, while 厳格モード is on. */
export const STRICT_NOTE = 'ここから指示すると、この作業は厳格モードになります';
/** Beside where new work goes: only what differs from the usual (the agent's review). */
export function asksNote(home, projectId) {
  if (home.strict) return '厳格モード';
  return { ask: '毎回確認', edits: '編集のほかは確認' }[home.projects.find((x) => x.id === projectId)?.approval] ?? '';
}
/** The workspaces to choose from: the one it goes to now, the ones the words suggest, then the most recently used. */
export function placesFor(projects, target, near) {
  const first = [target, ...near];
  const rank = (p) => (first.includes(p.id) ? first.indexOf(p.id) : first.length);
  return [...projects].sort((a, b) => rank(a) - rank(b));
}
export const PROVIDER = { claude: 'Claude', codex: 'Codex' };

export function ago(at, now) {
  const m = Math.max(0, Math.floor((now - at) / 60000));
  if (m < 1) return 'たった今';
  if (m < 60) return `${m}分前`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}時間前`;
  return `${Math.floor(m / 1440)}日前`;
}
export function lasting(since, now) {
  const m = Math.max(0, Math.floor((now - since) / 60000));
  return m < 1 ? '1分未満' : m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`;
}

/** The time something was written, with its day when that was not today. */
export function clock(at, now) {
  const [d, n] = [new Date(at), new Date(now)];
  const days = Math.round((new Date(n).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? '' : days === 1 ? '昨日 ' : `${d.getFullYear() === n.getFullYear() ? '' : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()} `;
  return `${day}${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Going on: not to be called done as it is. */
export const busy = (s) => ['running', 'queued', 'waiting_for_user', 'sending'].includes(s.state);

/** One shape and one word per state (`short`: where there is little room; empty where the shape says it). */
export function lampOf(s) {
  switch (s.state) {
    case 'waiting_for_user': return { icon: 'attention', tone: 'acc', word: '判断待ち', short: '判断待ち' };
    case 'running': return { icon: 'running', tone: 'acc', spin: true, word: '実行中', short: '' };
    case 'queued': return { icon: 'clock', tone: 'dim', word: '順番待ち', short: '順番待ち' };
    case 'stopped': return { icon: 'pause', tone: 'red', word: '止まっています', short: '停止' };
    case 'sending': return { icon: 'clock', tone: 'dim', word: '送っています', short: '送信中' };
    case 'unsent': return { icon: 'error', tone: 'red', word: '届いていません', short: '未送信' };
    default: return s.steps ? { icon: 'user', tone: 'acc', word: `あなたの作業 ${s.steps}件`, short: `作業 ${s.steps}` } : { icon: 'done', tone: s.unread ? 'green' : 'dim', word: '返答が完了', short: s.unread ? '新着' : '' };
  }
}

/** The dot at a mark, in words (pages.js: dueOf). */
export const DUE = { acc: '判断待ちあり', red: '新着あり', green: '新着あり' };

/** The story as it is now: `got` comes after what was `had`, or stands for all of it. */
export function joined(had, got) {
  if (!had || got.fresh || had.turn !== got.turn) return got;
  const last = had.entries.at(-1)?.seq ?? 0;
  return { ...got, earlier: had.earlier, entries: [...had.entries, ...got.entries.filter((e) => e.seq > last)] };
}
/** What came before it, put in front (the same story only). */
export function preceded(story, got) {
  if (story.turn !== got.turn) return story;
  const first = story.entries[0]?.seq ?? Infinity;
  return { ...story, earlier: got.earlier, entries: [...got.entries.filter((e) => e.seq < first), ...story.entries] };
}
/** Read as a conversation: each thing said, and what was done between two of them as one. `reply` is shown elsewhere. */
export function scenes(entries, reply = null) {
  const out = [];
  for (const e of entries) {
    if (e.seq === reply) continue;
    if (e.said !== undefined) out.push({ seq: e.seq, at: e.at, said: e.said });
    else if (out.at(-1)?.did) out.at(-1).did.push(e);
    else out.push({ seq: e.seq, did: [e] });
  }
  return out;
}
/** How many things were done: what came of one is not another. */
export const calls = (entries) => entries.filter((e) => e.kind === 'call').length;

/** What a request asks, in words a person can decide on. */
export function askOf(item) {
  const a = item.approval;
  if (!a) return item.questions?.length > 1 ? `質問が${item.questions.length}件あります` : null;
  if (a.tool === 'ExitPlanMode') return 'この計画で進めてよいですか？';
  if (a.changes?.length) {
    const VERB = { add: 'を新しく作る', delete: 'を削除する', update: 'を書き換える' };
    return a.changes.map((c) => `${c.path.split(/[\\/]/).pop()} ${VERB[c.kind] ?? ''}`).join('、');
  }
  if (a.risks.length) return `${a.risks.map((r) => RISK[r]).join('・')}を含む操作`;
  if (['Bash', 'PowerShell', 'shell'].includes(a.tool)) return 'コマンドの実行';
  if (a.tool === 'WebFetch') return 'Webページを開く';
  if (a.tool.startsWith('mcp')) return `外部ツール ${a.tool.split('__').slice(1).join(' / ') || a.tool}`;
  return `${a.tool} の実行`;
}

/** Collect a question form. `draft`: question id -> { picked: Set, free: string }. */
export function collect(questions, draft) {
  const answers = {};
  for (const q of questions) {
    const d = draft[q.id] ?? { picked: new Set(), free: '' };
    const free = d.free.trim();
    // A written answer stands for the choice when only one may be given.
    const v = free ? (q.multiSelect ? [...d.picked, free] : [free]) : [...d.picked];
    if (v.length) answers[q.id] = v;
    else if (!q.optional) return { missing: q.text };
  }
  return { answers };
}

export const lineClass = (l) => (l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : '');
export const KINDWORD = { add: '新規', delete: '削除', update: '変更' };
