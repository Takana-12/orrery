// How a piece of work makes a script schedule. When the human asks for something to happen regularly ("毎朝、このリポ
// ジトリのコミットをまとめて Discord に送って"), the agent is told, with the first message, how Orrery runs a script on a
// schedule and how to hand one over: write the script, try it, and end the reply with one `orrery-schedule` block.
// Schedules.intake reads that block when the reply ends and adds the schedule, turned off, for the human to finish
// (webhook, secrets) and turn on. Nothing here runs anything; it is the brief and the reading of the block.

/** The fenced block an agent ends its reply with to hand a schedule over. */
export const PROPOSAL_FENCE = 'orrery-schedule';
/** Where the agent is asked to put the script, inside its working folder. Orrery takes the file in and removes it. */
export const PROPOSAL_DIR = '.orrery/schedules';
/** Most schedules taken from one reply. */
export const PROPOSALS_PER_REPLY = 3;

/**
 * A request that may be about doing something regularly, by its words. Only decides whether the brief goes with the
 * first message: a miss costs the brief (the agent can still be asked again with "スケジュール"), a false hit costs a
 * few hundred characters the agent is told to ignore.
 */
export function asksForSchedule(prompt: string): boolean {
  return /定期|毎朝|毎晩|毎夜|毎日|毎週|毎月|毎時|平日|時間ごと|分ごと|日ごと|週ごと|おきに|スケジュール|定時|cron|schedule|every\s+(day|morning|night|hour|week|month|\d+\s*(minutes?|hours?|days?))|daily|weekly|hourly|monthly/i.test(prompt);
}

/** The brief sent with the first message of such a request. */
export function scheduleBrief(): string {
  return [
    '（Orrery から）このアプリには、決まった時刻にスクリプトを実行して、結果を Discord・Slack などの Webhook に送る「スケジュール」機能があります。依頼が「定期的に実行するもの」を作ることなら、次の形で用意してください。そうでなければ、この段落は無視してください。',
    `- スクリプトは Node.js（22 以降）の JavaScript 1ファイル（ESM、拡張子 .mjs、npm パッケージは使わない。fetch・node:child_process などの標準機能は使える）。作業フォルダの \`${PROPOSAL_DIR}/<英数字の名前>.mjs\` に置き、コミットはしない（返答のあと Orrery が中身を取り込み、このファイルは消します）。`,
    '- 実行されるとき: 作業フォルダはワークスペースのフォルダ。環境変数は、ワークスペースとスケジュールに人が設定したもの、`ORRERY_LAST_RUN_AT`（前回うまくいった実行の時刻、ISO 形式。初回は空）、`ORRERY_RUN_AT`（今回の時刻）、`ORRERY_WORKSPACE`、`ORRERY_SCHEDULE_NAME`。10分で止められます。',
    '- 標準出力に書いたものが結果です。送ることが何も無いとき（新しいコミットが無いなど）は何も出力しない（その回は送りません）。失敗したら標準エラーに理由を書き、0 以外の終了コードで終える。',
    '- Webhook への送信はスクリプトでしない（Orrery が送ります）。AI による要約・整形が要るなら、スクリプトは材料（コミットの一覧など）を出力するだけにして、まとめ方を `summary` に書く（Orrery が送る前に AI でまとめます）。そのまま送ってよい出力なら `summary` は空にする。',
    '- トークンなどの秘密はスクリプトに書かず、環境変数から読む。必要な変数が無いときは、何が足りないかを標準エラーに書いて失敗する。',
    '- できるかぎり、作ったスクリプトを実際に一度実行して、出力を確かめる（`ORRERY_LAST_RUN_AT` などは自分で設定して試す）。',
    `- 返答の最後に、次の形のブロックを1つ入れる（JSON。rule は {"kind":"daily","time":"HH:MM","days":[0..6 の曜日, 0=日曜]} か {"kind":"interval","minutes":5〜10080}）:`,
    '```' + PROPOSAL_FENCE,
    '{"name": "短い名前", "script": "' + PROPOSAL_DIR + '/commit-digest.mjs", "rule": {"kind": "daily", "time": "09:00", "days": [1, 2, 3, 4, 5]}, "summary": "AI へのまとめ方（不要なら空）", "env": [{"name": "GITHUB_TOKEN", "note": "何に使うか"}], "webhook": true}',
    '```',
    '- スケジュールはオフの状態で追加され、人が Webhook や環境変数の値を設定してからオンにします。値はあなたに見えないので、返答では何を設定すればよいか（取り方も）を短く伝える。直すよう頼まれたら、ファイルを書き直してブロックを出し直す（同じスケジュールが更新されます）。',
  ].join('\n');
}

/** One schedule as an agent described it (not checked yet beyond its shape). */
export interface RawProposal {
  name: unknown;
  script: unknown;
  rule: unknown;
  summary: unknown;
  env: unknown;
  webhook: unknown;
}

/**
 * The `orrery-schedule` blocks in a reply, in order (at most PROPOSALS_PER_REPLY). A block that is not a JSON object
 * comes back as an error string in its place, so the human can be told which one was not understood.
 */
export function readProposals(reply: string): (RawProposal | string)[] {
  const out: (RawProposal | string)[] = [];
  const fence = new RegExp('```' + PROPOSAL_FENCE + '[^\\S\\n]*\\n([\\s\\S]*?)\\n[^\\S\\n]*```', 'g');
  for (const m of reply.matchAll(fence)) {
    if (out.length >= PROPOSALS_PER_REPLY) break;
    try {
      const j = JSON.parse(m[1]!);
      out.push(j && typeof j === 'object' && !Array.isArray(j) ? (j as RawProposal) : 'JSON のオブジェクトではありません');
    } catch {
      out.push('JSON として読めません');
    }
  }
  return out;
}
