// The magnifier in the overview's bar. Pressed, it grows where it stands into one box to look for work or to ask for new
// work; the cards behind are only blurred, no other screen comes. Above the box: where it goes (found from the words). In it,
// under the words: which AI does it. Sent without a place its words name, it asks here, and starts with the place that is
// tapped; that may be a folder the PC found and that is no workspace yet: it becomes one. When the PC is sure of the folder,
// work starts there by itself after a moment, unless something is tapped.
import { ctx, go, kept, pageHash } from '/context.js';
import { $, el, fault, fill, icon, iconButton, keepsKeyboard, say, sync } from '/dom.js';
import { reshape } from '/glass.js';
import { composer } from '/composer.js';
import { ask } from '/link.js';
import { aiFor, offered, OFFERED, validAi, worksLike } from '/new-work.js';
import { effortColumns, effortWord, keepEffort, offeredModels } from '/shared/ai-choice.js';
import { aiGrid } from '/shared/ai-grid.js';
import { write as writeIn } from '/stage.js';
import { ago, asksNote, lampOf, placesFor } from '/view.js';

const BOX = 'new';
/** How long the PC is waited for before places are offered without its opinion. */
const READ_MS = 5000;
/** And before the helper AI's opinion is done without. */
const THINK_MS = 12_000;
/** Looking through the PC's folders may take a little longer; the places can be tapped meanwhile. */
const SEEK_MS = 25_000;
/** How long it is shown where the work will go before it goes to a folder the PC found (as at the PC: departures.js). */
export const goWait = { ms: 10_000 };
const MODELS = 'orreryModels';
let models = null; // as Claude Code offered them last; also from an earlier visit
try { models = JSON.parse(kept.get(MODELS)); } catch {}

const within = (ms, job) => Promise.race([job, new Promise((ok) => setTimeout(ok, ms, { status: 0 }))]);
const UNREAD = { text: '', projectId: null, heard: '', nameOnly: false, candidates: [] };
// What was settled about the words in the box: kept with them while other pages are looked at, until they are sent.
let chosen = null; // the workspace the human tapped (or "folder:<key>"); stands whatever the words say
const folders = new Map(); // the folders the PC found: "folder:<key>" -> { key, name, where }
let by = 'manual';
let offeredThen = [];
let picked = null; // the AI the human tapped
let read = UNREAD; // what the PC made of the words

/** told: what stands over the bar. tabs, beside: what stands in it, left of the magnifier. sent(entry): new work was asked for. */
export function lens({ told, tabs, beside, sent }) {
  let open = false;
  let panel = null; // 'place' | 'ai': the choice that is opened
  let where = null; // the question: { places: [ids], folders: [ids], looking, seeking, all, going: the folder it goes to by itself }
  let since = 0; // when it was opened
  let modelsWord = '';

  const projects = () => ctx.home?.projects ?? [];
  const nameOf = (id) => projects().find((p) => p.id === id)?.name ?? folders.get(id)?.name ?? null;
  const text = () => kept.get(BOX).trim();
  /** Where it goes, as far as that is known (null: it has to be asked). */
  const place = () => {
    if (chosen && nameOf(chosen)) return chosen;
    if (projects().length === 1) return projects()[0].id;
    return text() && nameOf(read.projectId) ? read.projectId : null;
  };
  const ai = () => (picked ? validAi(picked, models) : aiFor(ctx.home, place(), models));

  // ---- reading the words ----
  let timer = null;
  let asked = 0;
  async function readNow(words) {
    const n = ++asked;
    const r = await within(READ_MS, ask('/p/route', { text: words }));
    if (r.status !== 200) return null;
    const got = { ...r.body, text: words };
    if (n === asked) read = got;
    return got;
  }
  function onEdit() {
    wrong.say('');
    where = null;
    ctx.later.delete(BOX); // other words than the ones 送る was pressed for
    readSoon();
  }
  function readSoon() {
    clearTimeout(timer);
    if (text().length < 2) {
      asked++;
      read = UNREAD;
    } else timer = setTimeout(() => void readNow(text()).then(update), 350);
    update();
  }

  // ---- sending ----
  const chip = (name, cls, ...kids) => {
    const press = () => { panel = panel === name ? null : name; update(); };
    return el('button', { type: 'button', class: `chip ${cls}`, 'aria-expanded': 'false', onclick: press }, ...kids);
  };
  const aiWord = el('b');
  const gauge = el('span', { class: 'gauge', 'aria-hidden': 'true' });
  const aiChip = chip('ai', '', aiWord, gauge);
  const c = composer({
    box: BOX,
    beside: aiChip,
    wide: () => open,
    placeholder: '頼む・作業を探す',
    onEdit,
    before() {
      if (where) return false;
      const no = !ctx.home ? 'PCにつながるのを待っています' : !ctx.home.canStart ? 'PCの設定で、Claude Codeを使う設定にしてください' : '';
      wrong.say(no);
      if (no) return false;
      if (chosen && nameOf(chosen)) return true;
      if (projects().length === 1 || (read.text === text() && read.projectId && !read.nameOnly && nameOf(read.projectId))) return true;
      void settle();
      return false;
    },
    // Also called from another screen, when the files have arrived.
    onSend({ text: words, files, items, lost }) {
      const projectId = place();
      if (!projectId) return false;
      const { model, effort } = ai();
      const placed = { by: chosen ? by : 'named', named: read.projectId, offered: offeredThen, heard: chosen ? '' : read.heard };
      const e = ctx.outbox.add({ items, lost, kind: 'start', path: '/p/start', body: { ...(folders.has(projectId) ? { folder: folders.get(projectId).key } : { projectId }), text: words, ...(files.length ? { files } : {}), ...(model ? { model, effort } : {}), placed } });
      chosen = picked = null;
      by = 'manual';
      offeredThen = [];
      if (here) {
        shut();
        sent(e);
      }
    },
  });

  /** The place is not known yet: what the words say now; else it is the human's to say. */
  async function settle() {
    const mine = (where = { places: [], folders: [], looking: true, seeking: false, all: false });
    panel = null;
    update();
    const words = text();
    const on = ctx.line === 'on';
    const r = read.text === words && words ? read : on && words ? await readNow(words) : null;
    if (where !== mine) return;
    if (r?.projectId && nameOf(r.projectId)) {
      where = null;
      if (!r.nameOnly || ctx.uploads.of(BOX).length) {
        // A name alone, with files: the place is said, the files say the rest.
        if (r.nameOnly) chosen = r.projectId;
        return c.submit();
      }
      wrong.say(`${nameOf(r.projectId)}で何をするかも書いてください`);
      return update();
    }
    c.text.blur(); // nothing is written now: the room is for the answer
    mine.places = (r?.candidates ?? []).filter(nameOf).slice(0, OFFERED);
    if (on && words) void seek(mine, words);
    update();
    if (r && on && projects().length > OFFERED && mine.places.length < OFFERED) {
      const s = await within(THINK_MS, ask('/p/route/suggest', { text: words, shown: mine.places }));
      if (where !== mine) return;
      if (s.status === 200) mine.places = [...new Set([...mine.places, ...s.body.candidates])];
    }
    mine.places = offered(projects(), mine.places);
    mine.looking = false;
    update();
  }
  /** Perhaps it belongs in a folder of the PC that is no workspace yet. */
  async function seek(mine, words) {
    mine.seeking = true;
    const r = await within(SEEK_MS, ask('/p/route/folders', { text: words }));
    if (where !== mine) return;
    mine.seeking = false;
    if (r.status === 200) mine.folders = r.body.folders.map((f) => (folders.set(`folder:${f.key}`, f), `folder:${f.key}`));
    if (r.body?.sure && mine.folders.length && !mine.all && !document.hidden) {
      mine.going = mine.folders[0];
      setTimeout(() => where === mine && mine.going && goTo(mine.going, 'found'), goWait.ms);
    }
    update();
  }
  function goTo(id, how = 'asked') {
    picked ??= ai(); // the one that was shown when it was sent
    offeredThen = where.places;
    chosen = id;
    by = how;
    where = null;
    c.submit();
    update();
  }

  // ---- growing and going back ----
  async function askModels() {
    if (ctx.line !== 'on') return;
    modelsWord = models ? '' : 'モデルを読み込んでいます…';
    const r = await ask('/p/models');
    modelsWord = r.status === 200 || models ? '' : 'モデルの一覧を取得できませんでした';
    if (r.status === 200) kept.set(MODELS, JSON.stringify((models = r.body.models)));
    if (here) update();
  }
  function grow({ write = true } = {}) {
    if (open) return;
    open = true;
    since = performance.now();
    document.documentElement.classList.add('asking');
    $('deck').inert = true;
    update();
    c.calm();
    if (write) writeIn(c.text);
    void askModels();
  }
  /** What was written stays; a pencil in place of the magnifier says so. */
  function shut({ back = false } = {}) {
    open = false;
    panel = where = null;
    wrong.say('');
    c.text.blur();
    document.documentElement.classList.remove('asking');
    $('deck').inert = false;
    update();
    ctx.draw(); // the cards behind find the places they have now
    if (back) button.focus();
  }

  // ---- what is seen ----
  const wrong = fault();
  const hits = el('div', { class: 'roll' });
  const found = el('div', { class: 'found glass thick', role: 'group', 'aria-label': '見つかった作業' }, hits);
  const options = el('div', { class: 'roll' });
  const choices = el('div', { class: 'choices glass thick' }, options);
  const rewrite = () => ((where = null), update());
  const head = el('b', { role: 'status' });
  const seeks = el('span', { role: 'img', 'aria-label': 'PCのフォルダも探しています', hidden: true }, icon('running', 'dim spin'));
  const run = el('span', { class: 'run', 'aria-hidden': 'true', hidden: true });
  run.style.animationDuration = `${goWait.ms}ms`;
  const answers = el('div', { class: 'answers roll', role: 'group', 'aria-label': 'ワークスペースの候補' });
  const question = el('div', { class: 'whither glass thick' }, el('div', { class: 'head' }, iconButton('x', '書き直す', rewrite), head, seeks), run, answers);
  const close = keepsKeyboard(iconButton('x', '閉じる', () => shut(), 'close glass'), c.text);
  const placeWord = el('b');
  const placeNote = el('span', { class: 'small' });
  const placeChip = keepsKeyboard(chip('place', 'glass', icon('folder'), placeWord, placeNote), c.text);
  const tools = el('div', { class: 'tools' }, close, placeChip);
  const button = el('button', { type: 'button', class: 'lens', 'aria-expanded': 'false', onclick: () => grow() });
  c.field.append(button);
  c.field.dataset.end = 'right';
  const row = el('div', { class: 'row' }, tabs, beside, c.field);
  const bar = $('bar');
  bar.className = 'bar home';
  fill(bar, ...told, wrong.node, found, question, choices, tools, c.above, row);
  bar.hidden = false;
  c.text.addEventListener('focus', () => { if (where || panel) ((where = panel = null), update()); });

  const option = (label, on, press) => keepsKeyboard(el('button', { type: 'button', role: 'radio', 'aria-checked': String(on), onclick: press }, label), c.text);
  const group = (label, ...kids) => el('div', { class: 'options', role: 'radiogroup', 'aria-label': label }, ...kids);
  let grid = null; // models down, efforts across
  const gridValue = () => ({ group: 'claude', ...ai() });
  function drawChoices() {
    if (panel === 'place') {
      const now = place();
      return group('ワークスペース',
        option('自動', !chosen, () => { chosen = null; panel = null; update(); }),
        placesFor(projects(), now, read.candidates).map((p) => option(p.name, p.id === chosen, () => { chosen = p.id; by = 'manual'; panel = null; update(); })));
    }
    const list = offeredModels(models ?? []);
    grid = aiGrid({
      label: 'モデルと思考量', icon, keep: keepEffort,
      columns: effortColumns(list).map((id) => ({ id, word: effortWord(id) })),
      groups: [{ id: 'claude', base: '既定', title: 'Claude Code の設定のまま', note: modelsWord && el('p', { class: 'small' }, modelsWord), rows: list }],
      value: gridValue(),
      onChange: ({ model, effort }) => { picked = { model, effort }; update(); },
      onDone: () => { if (panel === 'ai') ((panel = null), update()); },
    });
    return keepsKeyboard(grid.node, c.text);
  }
  const result = (s) => {
    const lamp = lampOf(s);
    return keepsKeyboard(el('button', { type: 'button', onclick: () => {
      // It was a word to look for, not something to ask.
      if (!ctx.uploads.of(BOX).length) kept.set(BOX, '');
      go(pageHash(s.id));
    } }, icon(lamp.icon, `${lamp.tone}${lamp.spin ? ' spin' : ''}`), el('b', {}, s.title), el('span', { class: 'small' }, ago(s.since, ctx.now()))), c.text);
  };
  const answer = (id) => el('button', { type: 'button', onclick: () => goTo(id) }, icon('folder'), el('b', {}, nameOf(id)), icon('next'));
  const folderAnswer = (id) => el('button', { type: 'button', class: 'found-folder', 'aria-label': `${nameOf(id)} を${folders.get(id).make ? '作り、' : ''}ワークスペースに追加して始める`, onclick: () => goTo(id) }, icon('plus'), el('b', {}, nameOf(id)), el('span', { class: 'small' }, `${folders.get(id).make ? '新しく作る・' : ''}${folders.get(id).where}`), icon('next'));
  const rowsOf = (w) => {
    const ids = w.all ? offered(projects(), w.places, Infinity) : w.places;
    const free = w.all ? 0 : Math.min(OFFERED, projects().length) - ids.length;
    // The places still being thought of are kept free, so that a button does not move under the thumb.
    // Folders come above them, for the same reason: the box grows upwards.
    return [...w.folders.map((id) => ({ id, folder: true })), ...ids.map((id) => ({ id })), ...Array.from({ length: w.looking ? free : 0 }, (_, i) => ({ wait: i })), ...(!w.all && projects().length > OFFERED ? [{ more: true }] : [])];
  };

  function drawButton() {
    const n = ctx.uploads.of(BOX).length;
    const words = c.waits() ? '添付が届いたら送ります' : text() || (n ? `添付 ${n}件` : '');
    // What is waiting there is told by the mark: there is no room for the words beside the switch.
    const mark = c.waits() ? 'running' : words ? 'pencil' : 'search';
    if (button.dataset.mark !== mark) fill(button, icon(mark, mark === 'running' ? 'spin' : ''));
    button.dataset.mark = mark;
    tabs.inert = open;
    button.setAttribute('aria-label', words ? `書きかけ：${words}` : '頼む・作業を探す');
    button.setAttribute('aria-expanded', String(open));
    button.hidden = open;
    c.text.tabIndex = open ? 0 : -1;
  }
  function update() {
    if (!here) return;
    c.update();
    drawButton();
    const look = () => {
      bar.classList.toggle('open', open);
      bar.classList.toggle('asks', !!where);
      c.field.classList.toggle('wide', open);
    };
    if (bar.classList.contains('open') !== open || bar.classList.contains('asks') !== !!where) reshape(c.field, look);
    tools.hidden = !open || !!where;
    for (const n of c.above) if (!open) n.hidden = true;
    const works = open && !panel && !where ? worksLike(ctx.home, text()) : [];
    found.hidden = !works.length;
    question.hidden = !where;
    choices.hidden = !panel;
    if (!open) return;
    sync(hits, works, (s) => s.id, (s) => `${s.title}|${s.state}|${ago(s.since, ctx.now())}`, result);
    sync(answers, where ? rowsOf(where) : [], (x) => x.id ?? (x.more ? 'more' : `wait${x.wait}`), (x) => nameOf(x.id) ?? '', (x) =>
      x.more ? el('button', { type: 'button', class: 'more', onclick: () => { where.all = true; where.going = null; update(); } }, 'ほかのワークスペース', icon('down'))
        : x.folder ? folderAnswer(x.id) : x.id ? answer(x.id) : el('div', { class: 'wait', 'aria-hidden': 'true' }, icon('running', 'dim spin')));
    answers.classList.toggle('all', !!where?.all);
    seeks.hidden = !where?.seeking;
    run.hidden = !where?.going;
    say(head, where?.going ? `${nameOf(where.going)} を追加して始めます` : where?.looking && !where.places.length ? '行き先を確かめています…' : 'どこで進めますか？');
    const to = place();
    say(placeWord, nameOf(to) ?? '自動');
    say(placeNote, to && ctx.home ? asksNote(ctx.home, to) : '');
    placeNote.hidden = !placeNote.textContent;
    placeChip.setAttribute('aria-label', `ワークスペース：${to ? nameOf(to) : '自動（書いた内容から選ぶ）'}`);
    placeChip.classList.toggle('set', !!to);
    const now = ai();
    const m = models?.find((x) => x.id === now.model);
    say(aiWord, m?.label ?? (now.model ? now.model[0].toUpperCase() + now.model.slice(1) : '既定'));
    const steps = (m?.efforts ?? []).map((_, i) => ({ i, on: i <= m.efforts.indexOf(now.effort) }));
    sync(gauge, steps, (x) => x.i, (x) => x.on, (x) => el('i', { class: x.on ? 'on' : null }));
    aiChip.setAttribute('aria-label', `モデル：${aiWord.textContent}${now.effort ? `、思考量：${effortWord(now.effort)}` : ''}`);
    placeChip.setAttribute('aria-expanded', String(panel === 'place'));
    aiChip.setAttribute('aria-expanded', String(panel === 'ai'));
    choices.classList.toggle('ai', panel === 'ai');
    // The grid is drawn anew only for other models, never under a finger that is choosing; else its mark moves.
    const sig = panel && JSON.stringify(panel === 'ai' ? [panel, models, modelsWord] : [panel, chosen, to, projects().map((p) => p.name), read.candidates]);
    if (panel && choices.dataset.sig !== sig && !(panel === 'ai' && grid?.busy())) {
      choices.dataset.sig = sig;
      fill(options, drawChoices());
    } else if (panel === 'ai') grid.set(gridValue());
  }

  // Beside the box (on the blurred cards) or Esc: back to the magnifier. Not with the press that opened it, wherever that was.
  const outside = (e) => open && e.timeStamp > since && !e.composedPath().includes(bar) && shut();
  // Put away while it is about to go by itself: nobody could stop it, so it waits to be told.
  const hiding = () => document.hidden && where?.going && ((where.going = null), update());
  const escape = (e) => e.key === 'Escape' && open && !e.isComposing && (where ? rewrite() : shut({ back: true }));
  document.addEventListener('click', outside);
  document.addEventListener('keydown', escape);
  document.addEventListener('visibilitychange', hiding);
  let here = true;
  ctx.reopen = (body) => {
    ctx.later.delete(BOX);
    const to = body.folder ? `folder:${body.folder}` : body.projectId;
    chosen = nameOf(to) ? to : null;
    by = 'manual';
    picked = body.model ? { model: body.model, effort: body.effort } : null;
    grow({ write: false });
    update();
  };
  if (text() && read.text !== text()) readSoon();
  return {
    update,
    /** It has grown, and something is written in it. */
    get open() { return open; },
    leave() {
      shut();
      here = false;
      clearTimeout(timer);
      ctx.reopen = () => {};
      document.removeEventListener('click', outside);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('visibilitychange', hiding);
    },
  };
}
