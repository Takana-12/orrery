// Where a request belongs, as far as its own words say it: "Orreryで、設定画面を直して" names its workspace, and that is the
// only thing that starts work by itself. A name that is merely mentioned ("Tsuzuriみたいに") names nothing. No I/O, no AI:
// the same words always give the same answer.

/** A workspace that can be named. */
export interface Place {
  id: string;
  name: string;
  rootPath: string;
  /** Other ways the human (or a speech recogniser) writes its name. */
  aliases: string[];
  /** Repositories directly inside the folder: naming one names the workspace. */
  inside?: string[];
}

/** One piece of a request that speaks of several workspaces. `projectId` '' = its words do not say where. */
export interface PlacePart {
  projectId: string;
  text: string;
}

export type PlaceReading =
  /** The request begins by naming one workspace. `heard`: the name as written; `alias`: it was matched by an alias. */
  | { kind: 'named'; projectId: string; heard: string; alias: boolean }
  /** Nothing but a workspace's name: an answer to "where?", not a request. */
  | { kind: 'name'; projectId: string; heard: string }
  /** Several workspaces are named, each for its own part. */
  | { kind: 'split'; parts: PlacePart[] }
  /**
   * The words do not say. `near`: workspaces to offer first (one whose name sounds like `heard`, the unknown word that
   * stands where a name would; or the one named in passing while another is mentioned too).
   */
  | { kind: 'unknown'; heard: string; near: string[] };

export const ALIAS_LIMITS = { count: 40, length: 40, min: 2 } as const;

/** One spelling for comparing: full/half width, case and katakana/hiragana do not matter. Length is kept after NFKC. */
const fold = (t: string): string => t.normalize('NFKC').replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
/** A name with nothing but its letters: "Task Manager" and "task-manager" are the same name. */
export const foldName = (t: string): string => fold(t).replace(/[\s\-_・.]+/g, '');

/** Folder names that say nothing about which workspace is meant. */
const PLAIN_FOLDERS = new Set(['web', 'app', 'apps', 'src', 'api', 'docs', 'doc', 'site', 'test', 'tests', 'code', 'work', 'repo', 'project', 'projects', 'school', 'desktop', 'documents', 'workspace', 'claudeworkspace', 'frontend', 'backend', 'server', 'client', 'mobile', 'infra', 'main', 'master', 'packages', 'appdevelopment']);

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? '';

/** Every way to name a place: its own names first, then the aliases. */
export function namesOf(p: Place): { text: string; alias: boolean }[] {
  const own = new Set<string>([p.name]);
  const short = p.name.replace(/[（(].*?[）)]\s*$/, '').trim();
  own.add(short);
  own.add(short.replace(/^(?:株式会社|\(株\)|（株）)\s*/, ''));
  for (const f of [baseName(p.rootPath), ...(p.inside ?? [])]) if (!PLAIN_FOLDERS.has(foldName(f))) own.add(f);
  const out = [...own].map((text) => ({ text, alias: false })).concat((p.aliases ?? []).map((text) => ({ text, alias: true })));
  const seen = new Set<string>();
  return out.filter(({ text }) => {
    const k = foldName(text);
    if (k.length < ALIAS_LIMITS.min || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const esc = (c: string): string => c.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
/** What may stand before a name at the start: hesitation and pointing words. */
const LEAD = '(?:(?:えーっ?と|えっと|えと|あのー?|うーんと?|じゃあ|では|まず|この|今の|いまの|今|いま|#+|「|『|・|-)[、,\\s]*)*';
/** Words that begin another request in the same breath. */
const ALSO = '(?:あとは?|それと|それから|そして|ついでに|次に|つぎに|さらに|また|もう(?:1|一|ひと)つは?)[、,\\s]*';
/** "Orreryの〇〇フォルダ内で": what may stand between the name and what follows it. */
const TAIL = '[」』]?(?:\\s*(?:の)?(?:フォルダー?|りぽじとり|ぷろじぇくと|わーくすぺーす|あぷり|えでぃた)(?:の)?(?:中|なか|内|側|方|ほう)?|内|側)?'.replace('フォルダー?', 'ふぉるだー?');
/** The name is where the work is ("で", "、", ":" ...), said outright. */
const AT = '(?:で(?!き|す|も|や[っろる]|使|つか|見(?!た目)|み[たて])|、|,|:|にて|について(?!は)|において|に関して|にかんして|なんだけど|なんですけど|なんだが)';
/** The name is what the work is about, at the very start of the request. Never a comparison or a source. */
const ABOUT = '(?:については|の(?!よう|みたい|ほうが|ように)|に(?!なら|似|に[たて])|は|って|が|を(?!使|つか|参考|さんこう|真似|まね|見|み[てた]|もと|元)|\\s+(?!and\\b|or\\b|like\\b|みたい|風|と))';

/** `outright`: the place was said as a place (AT), not only as what the sentence is about. */
interface Hit { id: string; at: number; end: number; heard: string; alias: boolean; outright: boolean }

/** The names of all places as one pattern, longest first, and whose each is ('' = two places share it). */
function table(places: Place[]): { pattern: string; owner: Map<string, { id: string; alias: boolean }> } {
  const owner = new Map<string, { id: string; alias: boolean }>();
  for (const p of places) for (const n of namesOf(p)) {
    const k = foldName(n.text);
    const had = owner.get(k);
    // Its own name wins over an alias somebody else was given; the same own name twice says nothing.
    if (!had || (had.alias && !n.alias)) owner.set(k, { id: p.id, alias: n.alias });
    else if (had.id !== p.id && had.alias === n.alias) had.id = '';
  }
  const pattern = [...owner.keys()].sort((a, b) => b.length - a.length).map((k) => [...k].map(esc).join('[\\s\\-_・.]*')).join('|');
  return { pattern, owner };
}

function hitsIn(text: string, places: Place[]): Hit[] {
  const { pattern, owner } = table(places);
  if (!pattern) return [];
  const t = fold(text);
  const found: Hit[] = [];
  const take = (re: RegExp) => {
    for (const m of t.matchAll(re)) {
      const name = m.groups!.name!;
      const who = owner.get(foldName(name));
      if (!who?.id) continue;
      const nameAt = m.index + m[0].indexOf(name, (m.groups!.lead ?? '').length);
      found.push({ id: who.id, at: m.index + (m.groups!.gap ?? '').length, end: nameAt + name.length, heard: text.slice(nameAt, nameAt + name.length), alias: who.alias, outright: m.groups!.at !== undefined });
    }
  };
  const lead = fold(LEAD);
  take(new RegExp(`^(?<lead>\\s*${lead})(?<name>${pattern})${TAIL}(?:(?<at>${AT})|${ABOUT})`, 'gu'));
  // Further on, only a place said outright counts, at the start of a sentence or after "あと" and the like.
  take(new RegExp(`(?<lead>(?<gap>(?<=[。．.!?\\n])\\s*)${lead}(?:${fold(ALSO)})?)(?<name>${pattern})${TAIL}(?<at>${AT})`, 'gu'));
  take(new RegExp(`(?<lead>(?<gap>(?<=\\S)[、,。\\s]*)${fold(ALSO)}${lead})(?<name>${pattern})${TAIL}(?:(?<at>${AT})|の(?!よう|みたい|こと))`, 'gu'));
  // "…を直して、Komeshiのトップも…": the next request, with nothing said between. Proposed as a part of its own.
  take(new RegExp(`(?<lead>(?<gap>(?<=て)[、,\\s]+)${lead})(?<name>${pattern})${TAIL}(?:(?<at>${AT})|の(?!よう|みたい|こと)|は|も)`, 'gu'));
  const at = new Map<number, Hit>();
  for (const h of found) if (!at.has(h.end)) at.set(h.end, h);
  return [...at.values()].sort((a, b) => a.end - b.end);
}

/** Every place whose name appears anywhere in the text (short ordinary words aside). */
export function mentionedPlaces(text: string, places: Place[]): string[] {
  const t = foldName(text);
  return places.filter((p) => namesOf(p).some((n) => foldName(n.text).length >= 4 && t.includes(foldName(n.text)))).map((p) => p.id);
}

/** What stands where a name would, when it is written like a name (Latin letters or katakana). */
function strangerAtHead(text: string): string {
  const t = text.trimStart().replace(new RegExp(`^${LEAD}`, 'u'), '');
  const m = t.match(/^((?:[A-Za-z][A-Za-z0-9.\-_]*(?: [A-Za-z][A-Za-z0-9.\-_]*){0,2})|[ァ-ヶー・]{3,16}|[ぁ-んー]{4,12}?)\s*(?:で(?!き|す)|の|に|は|って|を|、|,|:|について|なんだけど)/u);
  return m ? m[1]!.trim() : '';
}

/** Read where a request belongs from its own words. */
export function readPlace(raw: string, places: Place[]): PlaceReading {
  const text = String(raw ?? '').normalize('NFKC');
  // Only a name, perhaps with "で" or "です" after it.
  const bare = foldName(text.replace(/(?:のほう|の方)?(?:で(?:す|お願い(?:します)?)?|に(?:して)?|だよ?)?[。.!、,\s]*$/u, ''));
  const { owner } = table(places);
  const only = owner.get(bare) ?? owner.get(foldName(text.replace(/[。.!、,\s]+$/u, '')));
  if (only?.id) return { kind: 'name', projectId: only.id, heard: text.trim() };

  const hits = hitsIn(text, places);
  if (!hits.length) {
    // The name nobody knows may also be all that was said (an answer to "where?").
    const heard = strangerAtHead(text) || (/^[A-Za-zァ-ヶーぁ-ん .\-]{3,20}$/u.test(text.trim().replace(/[。.!、,\s]+$/u, '')) ? text.trim().replace(/[。.!、,\s]+$/u, '') : '');
    const near = heard ? places.map((p) => ({ id: p.id, like: Math.max(0, ...namesOf({ ...p, inside: [] }).map((n) => soundsLike(heard, n.text))) })).filter((x) => x.like > SAME_SOUND).sort((a, b) => b.like - a.like).map((x) => x.id) : [];
    return { kind: 'unknown', heard: near.length ? heard : '', near };
  }
  const starts: Hit[] = [];
  for (const h of hits) if (starts.at(-1)?.id !== h.id) starts.push(h);
  const before = text.slice(0, starts[0]!.at).trim();
  // "tsuzuriのギャラリーにHankoの…": only what it is about, and another workspace is spoken of as well. Not sure enough.
  if (starts.length === 1 && !before && !starts[0]!.outright) {
    const others = mentionedPlaces(text.slice(starts[0]!.end), places).filter((id) => id !== starts[0]!.id);
    if (others.length) return { kind: 'unknown', heard: '', near: [starts[0]!.id, ...others] };
  }
  if (starts.length === 1 && !before) return { kind: 'named', projectId: starts[0]!.id, heard: starts[0]!.heard, alias: starts[0]!.alias };
  const parts: PlacePart[] = before ? [{ projectId: '', text: before }] : [];
  starts.forEach((h, i) => parts.push({ projectId: h.id, text: text.slice(h.at, starts[i + 1]?.at ?? text.length).replace(/^[\s、,]+|[\s、,]+$/gu, '') }));
  return { kind: 'split', parts: parts.filter((p) => p.text) };
}

/** A folder on this computer that is no workspace yet. */
export interface UnlistedFolder {
  path: string;
  name: string;
  /** It is a project, not a folder that merely holds files. */
  project: boolean;
}

/**
 * Does a request that names no workspace name one of these folders? `sure`: it is said outright to be the place
 * ("diaryboxで、…"), is a project, and no other folder or workspace has that name. `near`: named, but not that surely.
 * `only`: the name is all there is (an answer to "where?").
 */
export function readFolder(raw: string, places: Place[], folders: UnlistedFolder[]): { sure: string | null; near: string[]; only: boolean } {
  const text = String(raw ?? '').normalize('NFKC');
  const none = { sure: null, near: [], only: false };
  const byName = new Map<string, UnlistedFolder[]>();
  for (const f of folders) {
    const k = foldName(f.name);
    if (k.length >= 3 && !PLAIN_FOLDERS.has(k)) byName.set(k, [...(byName.get(k) ?? []), f]);
  }
  // Projects first: of two folders with one name, the other is mostly a copy or what came out of it.
  const pathsOf = (k: string): string[] => [...(byName.get(k) ?? [])].sort((a, b) => Number(b.project) - Number(a.project)).map((f) => f.path);
  const bare = foldName(text.replace(/(?:で(?:す)?)?[。.!、,\s]*$/u, ''));
  if (byName.has(bare)) return { sure: null, near: pathsOf(bare), only: true };
  // Only names that are there at all: a computer has thousands of folders, a request a few words.
  const said = foldName(text);
  const asPlaces = [...byName.keys()].filter((k) => said.includes(k)).map((k) => ({ id: `folder:${k}`, name: byName.get(k)![0]!.name, rootPath: '', aliases: [] }));
  if (!asPlaces.length) return none;
  const hits = hitsIn(text, [...places, ...asPlaces]);
  const [first] = hits;
  if (!first?.id.startsWith('folder:')) return none;
  const k = first.id.slice(7);
  // "Notionの…": a folder of files with an ordinary name is no sign of the place, unless it is said to be the place.
  const near = first.outright ? pathsOf(k) : pathsOf(k).filter((p) => byName.get(k)!.some((f) => f.project && f.path === p));
  const alone = hits.every((h) => h.id === first.id) && !text.slice(0, first.at).trim() && !mentionedPlaces(text.slice(first.end), places).length;
  return { sure: alone && first.outright && near.length === 1 && byName.get(k)![0]!.project ? near[0]! : null, near, only: false };
}

const ROMAJI: Record<string, string> = Object.fromEntries((
  'きゃ kya きゅ kyu きょ kyo しゃ sha しゅ shu しょ sho ちゃ tya ちゅ tyu ちょ tyo にゃ nya にゅ nyu にょ nyo ひゃ hya ひゅ hyu ひょ hyo みゃ mya みゅ myu みょ myo りゃ rya りゅ ryu りょ ryo ぎゃ gya ぎゅ gyu ぎょ gyo じゃ zya じゅ zyu じょ zyo びゃ bya びゅ byu びょ byo ぴゃ pya ぴゅ pyu ぴょ pyo ふぁ ha ふぃ hi ふぇ he ふぉ ho てぃ ti でぃ di ゔ bu '
  + 'あ a い i う u え e お o か ka き ki く ku け ke こ ko さ sa し shi す su せ se そ so た ta ち ti つ tu て te と to な na に ni ぬ nu ね ne の no は ha ひ hi ふ hu へ he ほ ho ま ma み mi む mu め me も mo や ya ゆ yu よ yo ら ra り ri る ru れ re ろ ro わ wa を o ん n が ga ぎ gi ぐ gu げ ge ご go ざ za じ zi ず zu ぜ ze ぞ zo だ da ぢ zi づ zu で de ど do ば ba び bi ぶ bu べ be ぼ bo ぱ pa ぴ pi ぷ pu ぺ pe ぽ po ぁ a ぃ i ぅ u ぇ e ぉ o ゃ ya ゅ yu ょ yo'
).split(' ').filter(Boolean).reduce<[string, string][]>((all, x, i, list) => (i % 2 ? all : [...all, [x, list[i + 1]!]]), []));

/** Roughly how a name sounds, whichever letters it is written in ("オーラリー" and "orally" come out alike). */
function sound(name: string): string {
  let s = foldName(name).replace(/[ーっ]/g, '');
  s = s.replace(/[ぁ-ゖゔ]{2}/g, (x) => ROMAJI[x] ?? x).replace(/[ぁ-ゖゔ]/g, (x) => ROMAJI[x] ?? x);
  return s.replace(/l/g, 'r').replace(/ph/g, 'h').replace(/f/g, 'h').replace(/ck|c(?!h)|q/g, 'k').replace(/v/g, 'b').replace(/j/g, 'z').replace(/y(?![aiueo])/g, 'i').replace(/(.)\1+/g, '$1');
}

/** How alike two names sound, 0..1. */
export function soundsLike(a: string, b: string): number {
  const [x, y] = [sound(a), sound(b)];
  if (!x || !y) return 0;
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[y.length]! / Math.max(x.length, y.length);
}

/** Above this, a name nobody knows is taken for a misheard one of the workspace the human then picked. */
const SAME_SOUND = 0.6;

/**
 * The human said where a request goes: is there a spelling in it worth remembering as that workspace's name? Only
 * something that stands where a name would and sounds like the workspace; or that the helper model took for the name
 * (`said`), if it is written like one. Never a word that is already some workspace's name, nor an ordinary word
 * ("設定の…"): a wrong alias would later start work in the wrong place.
 */
export function aliasToLearn(text: string, projectId: string, places: Place[], said = ''): string | null {
  const place = places.find((p) => p.id === projectId);
  if (!place) return null;
  const known = new Set(places.flatMap((p) => namesOf(p).map((n) => foldName(n.text))));
  const fits = (w: string): boolean => {
    const k = foldName(w);
    return k.length >= 3 && w.length <= ALIAS_LIMITS.length && !known.has(k) && !PLAIN_FOLDERS.has(k);
  };
  const alike = (w: string): boolean => namesOf(place).some((n) => !n.alias && soundsLike(w, n.text) > SAME_SOUND);
  const t = String(text ?? '').normalize('NFKC');
  const head = strangerAtHead(t);
  if (head && fits(head) && alike(head)) return head;
  const w = said.normalize('NFKC').trim();
  if (w && t.includes(w) && fits(w) && alike(w)) return w;
  return null;
}

/** Aliases as kept: tidy, each once, not the workspace's own name. */
export function cleanAliases(raw: unknown): string[] {
  const seen = new Set<string>();
  return (Array.isArray(raw) ? raw : []).map((a) => String(a ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, ALIAS_LIMITS.length)).filter((a) => {
    const k = foldName(a);
    if (k.length < ALIAS_LIMITS.min || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, ALIAS_LIMITS.count);
}
