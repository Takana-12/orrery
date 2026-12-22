// Look at the phone's screens (and the PC's settings for them) in a browser, with a stand-in agent and sample work:
//   node packages/server/test/phone-preview.ts [--paired]   -> prints the two addresses
// The first one stands in for Tailscale Serve: it adds the headers Serve adds, and hands the cookie through without
// TLS. It exists only here; nothing in the app can do this.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHttp } from '../src/interface/http/server.ts';
import { HOST, ME, PHONE_IP, phoneWorld } from './phone-world.ts';

const [SERVE, PC] = [4793, 4790];
const w = await phoneWorld();
const { app, sink } = w;
await app.remote.setOn(true);

const folder = join(w.home, 'shop-site');
mkdirSync(folder);
const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: folder });
writeFileSync(join(folder, 'cart.ts'), 'export function total(items) {\n  let sum = 0;\n  for (const i of items) sum += i.price;\n  return sum;\n}\n');
git('init', '-q');
git('add', '-A');
git('commit', '-qm', 'first');
writeFileSync(join(folder, 'cart.ts'), 'export function total(items) {\n  let sum = 0;\n  for (const i of items) sum += i.price * i.count;\n  return Math.round(sum);\n}\n');
writeFileSync(join(folder, 'cart.test.ts'), "test('個数を掛ける', () => {});\n");
const shop = app.addProject(folder, 'ショップサイト');
for (const n of ['ゲーム', 'レポート', 'ブログ', '研究ノート', '家計簿', '実験用']) {
  mkdirSync(join(w.home, n));
  app.addProject(join(w.home, n), n);
}
const make = (title: string, lastText: string | null, provider: 'claude' | 'codex' = 'claude', projectId = shop) => {
  const s = app.core.createSession({ projectId, provider, title, approvalMode: 'auto' });
  w.live.add(s.id);
  app.core.sessionUpdate(s.id, { lifecycle: 'running', process: 'alive', providerSessionId: `p-${s.id}` });
  sink.transcript(s.id, { role: 'user', text: `${title}をお願いします。` });
  if (lastText) app.core.sessionUpdate(s.id, { lifecycle: 'turn_finished', lastTurnOutcome: 'completed', lastText });
  return s.id;
};
const REPLY = 'カートの合計が個数を掛けていなかったのを直しました。\n\n## 変えたこと\n- `cart.ts` で **個数を掛ける** ようにした\n- テストを1つ足した\n\n| 項目 | 前 | 後 |\n|---|---|---|\n| 2個入り | 100円 | 200円 |\n\n```\nnpm test\n12 passed\n```\n\n詳しくは https://example.com を見てください。';
make('カートの合計金額のずれを直す', REPLY);
make('READMEの英訳', '英訳しました。');
const run = make('商品一覧の表示を速くする', null);
sink.transcript(run, { role: 'tool', text: '▶ Bash {"command":"npm run build -- --profile"}' });
make('在庫の集計', null, 'codex');
const ask1 = make('古い画像の掃除', null);
const approval = (id: string, a: object, context?: string) => sink.attentionOpen({ sessionId: id, requestId: crypto.randomUUID(), type: 'permission_approval', summary: '承認', context, approval: { tool: 'Bash', subject: null, cwd: folder, reason: null, decisions: ['accept', 'acceptForSession', 'decline'], ...a }, reply: () => app.core.sessionUpdate(id, { lifecycle: 'running' }) } as never);
approval(ask1, { subject: 'rm -rf public/images/old && git push origin main' });
const ask2 = make('決済画面の文言を直す', null);
sink.attentionOpen({ sessionId: ask2, requestId: 'q', type: 'user_question', summary: 'どちらの文言にしますか？', context: '決済ボタンの文言を2案考えました。**短い案**のほうが画面に収まります。', questions: [{ id: 'q', header: null, text: 'どちらの文言にしますか？', multiSelect: false, allowFreeText: true, isSecret: false, options: [{ label: '支払う', description: '短い' }, { label: 'お支払いを確定する', description: '丁寧' }] }], reply: () => app.core.sessionUpdate(ask2, { lifecycle: 'running' }) } as never);
const ask3 = make('テストを通す', null);
approval(ask3, { subject: 'npm test' });

// --paired: the phone is let in already.
let jar = process.argv.includes('--paired') ? await w.pair() : '';
createServer((req, res) => {
  const headers: Record<string, any> = { ...req.headers, host: HOST, 'tailscale-user-login': ME, 'x-forwarded-for': PHONE_IP, cookie: jar };
  if (req.headers.origin) headers.origin = `https://${HOST}`;
  const up = request({ host: '127.0.0.1', port: w.port, method: req.method, path: req.url, headers }, (r) => {
    if (r.headers['set-cookie']) jar = r.headers['set-cookie'][0]!.split(';')[0]!;
    res.writeHead(r.statusCode!, r.headers);
    r.pipe(res);
    r.on('error', () => res.destroy());
    r.on('close', () => res.end());
  });
  up.on('error', () => (res.writeHead(502), res.end()));
  res.on('close', () => up.destroy());
  req.pipe(up);
}).listen(SERVE, '127.0.0.1');
await startHttp({ app, port: PC, token: 'preview', uiDir: resolve(dirname(fileURLToPath(import.meta.url)), '../public') });
console.log(`phone  http://127.0.0.1:${SERVE}/\nPC     http://127.0.0.1:${PC}/#token=preview`);
