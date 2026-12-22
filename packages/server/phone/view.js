// What the phone's screens say, worked out from the state the PC sent. No DOM, so it can be tested as it is.

export const RISK = { delete: '削除', push: 'push', deploy: 'デプロイ', send: '外部への送信' };
/** What an instruction from here does to work that was begun at the PC. */
export const GUARD_NOTE = {
  risky: 'ここから指示すると、この作業の削除・push・デプロイ・送信は毎回確認します',
  strict: 'ここから指示すると、この作業は厳格モードになります',
};
const APPROVAL = {
  auto: '確認はエージェントの審査に任せます。',
  edits: 'ファイル編集は自動で許可し、ほかは確認します。',
  ask: '確認は、このワークスペースの設定どおり毎回あなたに出します。',
};
/** Under the box for a new instruction: how much will be asked. */
export function startNote(home, projectId) {
  if (home.strict) return 'Claudeが厳格モードで始めます。読み取りと作業フォルダ内のファイル編集のほかは、毎回あなたに確認します。';
  const p = home.projects.find((x) => x.id === projectId);
  return `Claudeが始めます。${APPROVAL[p?.approval] ?? APPROVAL.auto}${p?.approval === 'ask' ? '' : '削除・push・デプロイ・送信だけは、必ずあなたに確認します。'}`;
}
export const PROVIDER = { claude: 'Claude', codex: 'Codex' };

/** The whole situation in a few words, most pressing first: one entry per thing, so a line never breaks inside one. */
export function headline(home) {
  const parts = [];
  if (home.items.length) parts.push(`判断待ち ${home.items.length}件`);
  if (home.running.length) parts.push(`実行中 ${home.running.length}件`);
  const unread = home.done.filter((s) => s.unread).length;
  if (unread) parts.push(`新しい結果 ${unread}件`);
  return parts.length ? parts : ['動いている作業はありません'];
}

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

export function stateWord(s) {
  if (s.state === 'queued') return '順番待ち';
  if (s.state === 'waiting_for_user') return '判断待ち';
  if (s.state === 'running') return '実行中';
  if (s.state === 'stopped') return '止まっています';
  return s.steps ? `あなたの作業 ${s.steps}件` : '返答が完了';
}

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
