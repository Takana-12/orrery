// How well the folder for a request is found on this very computer, with the code the app runs and the real helper model
// (costs a little plan usage). Nothing is registered or started.
//   node packages/server/test/folder-live.ts <copy of control-room.sqlite> <cases.json>
// cases.json: [{ "text": "...", "right": "<end of the folder's path>" }], "right": "" where no folder should be offered,
// "right": "new" where a new one should be. Also counted: how many would have started by themselves, and in the wrong place.
// Give it a COPY of the database: opening one writes to it.
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { ControlCore } from '#core';
import type { ProviderSink } from '#core';
import { workRoots } from '#host';
import { ClaudeAdapter } from '#provider-claude';
import { Assistant } from '../src/application/assistant.ts';
import { FolderSearch } from '../src/application/folder-search.ts';
import { Routing } from '../src/application/routing.ts';
import type { Runtime } from '../src/application/runtime.ts';
import { SqliteStore } from '../src/infrastructure/sqlite-store.ts';
import { WorkFolders } from '../src/infrastructure/work-folders.ts';

const [db, file] = process.argv.slice(2).map((a) => resolve(a));
if (!db || !file || db.toLowerCase().includes(`${sep}agentcontrolroom${sep}`)) {
  console.error('履歴DBのコピーと、確かめる依頼のJSONを渡してください（アプリが使っているDBは開きません）');
  process.exit(1);
}
const store = new SqliteStore(db);
const core = new ControlCore({ store, onEvent: () => {} });
const claude = new ClaudeAdapter(new Proxy({}, { get: () => () => '' }) as unknown as ProviderSink);
const none = { extractPreferences: async () => null, tunePreferences: async () => null };
const rt = { core, store } as unknown as Runtime;
const assistant = new Assistant(rt, none as never, { claude: { ...none, findFolder: (...a: Parameters<ClaudeAdapter['findFolder']>) => claude.findFolder(...a) } });
const routing = new Routing(rt, assistant);
const search = new FolderSearch(rt, { folders: new WorkFolders(workRoots), assistant, routing });
let good = 0;
let alone = 0;
let wrong = 0;
const cases = JSON.parse(readFileSync(file, 'utf8')) as { text: string; right: string }[];
for (const c of cases) {
  const at = Date.now();
  const place = routing.route({ text: c.text }).kind;
  const n = await search.named({ text: c.text });
  const quick = Date.now() - at;
  const said = n.folder ? [n.folder] : n.near;
  const asked = n.folder ? { folders: said, sure: true } : await search.search({ text: c.text });
  const agreed = !said.length || said.some((f) => f.path === asked.folders[0]?.path);
  const found = { folders: said.length ? said : asked.folders, sure: asked.sure && agreed };
  const got = found.folders.map((f) => `${f.path}${f.make ? '（新しく作る）' : ''}`);
  const goes = place === 'unknown' && found.sure;
  const off = goes && !(c.right && got[0]!.toLowerCase().endsWith(c.right.toLowerCase()));
  alone += Number(goes);
  wrong += Number(off);
  const ok = c.right === 'new' ? found.folders.some((f) => f.make) : c.right ? got.some((p) => p.toLowerCase().endsWith(c.right.toLowerCase())) : !got.length;
  good += Number(ok);
  console.log(`${ok ? 'ok ' : 'NG '} ${c.text}\n     ${place} / ${n.folder ? '名指し' : said.length ? '名前あり' : 'AI'} ${quick}ms + ${Date.now() - at - quick}ms → ${got.join(' , ') || 'なし'}${goes ? ` ★自動で開始${off ? '（場所が違う）' : ''}` : ''}`);
}
console.log(`${good}/${cases.length}　自動で開始 ${alone}件（うち場所が違う ${wrong}件）`);
store.close();
process.exit(0);
