// Look at the phone's screens (and the PC's settings for them) in a browser, with a stand-in agent and sample work:
//   node packages/server/test/phone-preview.ts [--paired]   -> prints the two addresses
// --paired: the phone is let in already.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHttp } from '../src/interface/http/server.ts';
import { phoneSample } from './phone-sample.ts';

const PC = 4790;
const { w, url } = await phoneSample({ paired: process.argv.includes('--paired') });
await startHttp({ app: w.app, port: PC, token: 'preview', uiDir: resolve(dirname(fileURLToPath(import.meta.url)), '../public') });
console.log(`phone  ${url}\nPC     http://127.0.0.1:${PC}/#token=preview`);
