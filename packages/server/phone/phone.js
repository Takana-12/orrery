// The phone's screens: the situation, one piece of work, a new instruction, and letting this phone in.
// Everything an agent wrote is put on the page as text (el); nothing is ever read as HTML.
import { parseMarkdown } from '/shared/markdown.js';
import { ask, follow } from '/link.js';
import { Finished, UNDO_MS } from '/finished.js';
import { Outbox } from '/outbox.js';
import { swipeable, swiping } from '/swipe.js';
import { GUARD_NOTE, KINDWORD, PROVIDER, RISK, ago, askOf, collect, headline, lasting, lineClass, startNote, stateWord } from '/view.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
  return n;
};
const fill = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));

/** Going on: not to be called done as it is. */
const BUSY = ['running', 'queued', 'waiting_for_user'];
/** The way back, at the bottom like everything else that is pressed. */
const toList = () => el('button', { class: 'back', onclick: () => go('#/') }, '‹ 一覧');

/** Rebuild only the entries that changed, so what is being typed or read stays where it is. */
function sync(box, list, key, sig, build) {
  const old = new Map([...box.children].map((n) => [n.dataset.key, n]));
  let at = null;
  for (const x of list) {
    const k = String(key(x));
    const s = String(sig(x));
    let n = old.get(k);
    if (!n || n.dataset.sig !== s) {
      const fresh = build(x);
      Object.assign(fresh.dataset, { key: k, sig: s });
      if (n) n.replaceWith(fresh);
      n = fresh;
    }
    old.delete(k);
    const want = at ? at.nextSibling : box.firstChild;
    if (n !== want) box.insertBefore(n, want);
    at = n;
  }
  for (const n of old.values()) n.remove();
}

// ---- what this page knows ---------------------------------------------------------------------------------

let fromPc = null; // the state the PC sent last
let home = null; // the same, with what was just done here laid over it
let pc = 'PC';
let skew = 0; // the PC's clock minus this phone's
let line = 'off';
let lineWhy = null;
let seenAt = null; // when the PC was last heard
let screen = null;
const drafts = new Map(); // request id -> { question id -> { picked, free } }
const now = () => Date.now() + skew;
const kept = {
  get: (k) => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } },
  set: (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch {} },
};

const outbox = new Outbox({
  storage: localStorage,
  post: ask,
  newId: () => crypto.randomUUID(),
  onDone(e, body) {
    // Answered: gone from the list now, not when the next push says so.
    if (e.kind === 'answer' && fromPc) fromPc = { ...fromPc, items: fromPc.items.filter((i) => i.id !== e.about) };
    finished.accepted(e);
    if (e.kind === 'start' && location.hash === '#/new' && body.sessionId) location.replace(`#/w/${body.sessionId}`);
    draw();
    screen?.reload?.();
  },
  onChange: () => draw(),
});
const finished = new Finished({ outbox });
/** Done with this work: off the list now, with a way back. */
function finish(s) {
  finished.finish(s);
  setTimeout(draw, UNDO_MS + 50); // the way back is offered for a while
}
setInterval(() => outbox.pump(), 4000);

const wake = follow(
  (push) => {
    ({ pc, home: fromPc } = push);
    finished.pushed(fromPc);
    skew = push.now - Date.now();
    seenAt = Date.now();
    draw();
  },
  (state, why = null) => {
    const back = state === 'on' && line !== 'on';
    line = state;
    lineWhy = why;
    if (state === 'unpaired' && !(screen?.name === 'pair')) show();
    if (back) {
      outbox.pump();
      if (screen?.name === 'pair') show();
      else screen?.reload?.();
    }
    draw();
  },
);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  wake();
  draw();
});
addEventListener('online', () => wake());
setInterval(() => !document.hidden && draw(), 30_000); // the "N分前"

// ---- pieces -----------------------------------------------------------------------------------------------

/** An instruction that has not been accepted yet, wherever it was given. */
function pendingBox(e) {
  const text = e.body.text ?? '';
  const word = { sending: line === 'on' ? '送っています…' : '電波が戻ったら送ります', unsent: 'PCに届いたか確認できていません', refused: '送れませんでした', unknown: '届いたか分かりません' }[e.state];
  return el('div', { class: 'box' },
    el('p', { class: e.state === 'sending' ? 'small' : 'err' }, word, e.error ? `：${e.error}` : ''),
    el('p', {}, text.length > 300 ? `${text.slice(0, 300)}…` : text),
    el('div', { class: 'acts' },
      e.state !== 'sending' && el('button', { class: 'go', onclick: () => outbox.again(e.id) }, 'もう一度送る'),
      (e.state !== 'sending' || line !== 'on') && el('button', { onclick: () => outbox.drop(e.id) }, 'やめる')));
}
const pendingSig = (e) => `${e.state}|${e.error}|${line === 'on'}`;

const sendAnswer = (item, answer) => {
  for (const e of outbox.of(item.id)) outbox.drop(e.id); // an earlier try that was refused
  outbox.add({ kind: 'answer', path: `/p/items/${item.id}/answer`, body: { answer }, about: item.id });
};

function diffLines(text) {
  return el('pre', { class: 'diff' }, text.split('\n').map((l) => el('span', { class: lineClass(l) }, l || ' ')));
}

function approvalParts(item, locked) {
  const a = item.approval;
  const risky = a.risks.length > 0;
  const allow = el('button', { class: 'go', disabled: locked }, a.tool === 'ExitPlanMode' ? 'この計画で進める' : '許可');
  let armed = false;
  allow.addEventListener('click', () => {
    if (risky && !armed) {
      // Something that cannot be taken back is allowed with a second, deliberate tap.
      armed = true;
      allow.className = 'sure';
      allow.textContent = `${a.risks.map((r) => RISK[r]).join('・')}を許可する`;
      allow.disabled = true;
      setTimeout(() => { allow.disabled = false; }, 700);
      return;
    }
    sendAnswer(item, { kind: 'decision', decision: 'accept' });
  });
  const why = el('input', { type: 'text', placeholder: '却下の理由（任意）', autocomplete: 'off', hidden: true, 'aria-label': '却下の理由' });
  const refuse = el('button', { class: 'no', disabled: locked }, '却下');
  refuse.addEventListener('click', () => {
    if (item.provider === 'claude' && why.hidden) {
      why.hidden = false;
      refuse.textContent = '却下する';
      return;
    }
    sendAnswer(item, { kind: 'decision', decision: a.refuse, message: why.value });
  });
  const asked = a.tool === 'ExitPlanMode' ? el('div', { class: 'lead' }, markdown(a.subject ?? ''))
    : a.changes?.length ? a.changes.map((c) => [el('div', { class: 'small' }, `${KINDWORD[c.kind] ?? ''} ${c.path}`), diffLines(c.diff)])
      : el('pre', {}, a.subject ?? '（内容を表示できません）');
  return [
    asked,
    a.cwd && el('div', { class: 'small' }, `場所: ${a.cwd}`),
    a.partial && el('div', { class: 'err' }, 'スマホでは全体を表示できないため、許可はPCで行ってください'),
    why,
    el('div', { class: `two${a.canAccept && !a.partial && a.refuse ? '' : ' one'}` }, a.refuse && refuse, a.canAccept && !a.partial && allow),
  ];
}

function questionParts(item, locked) {
  const draft = drafts.get(item.id) ?? drafts.set(item.id, {}).get(item.id);
  const err = el('div', { class: 'err' });
  return [
    item.questions.map((q, i) => {
      const d = (draft[q.id] ??= { picked: new Set(), free: '' });
      const free = q.allowFreeText && el('input', { type: q.isSecret ? 'password' : 'text', value: d.free, placeholder: q.options.length ? 'ほかの答え' : '答え', autocomplete: 'off', disabled: locked, 'aria-label': `${q.text} の答え` });
      const boxes = q.options.map((o) => {
        const box = el('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: `${item.id}-${i}`, checked: d.picked.has(o.label), disabled: locked });
        box.addEventListener('change', () => {
          if (!q.multiSelect) {
            d.picked.clear();
            d.free = '';
            if (free) free.value = '';
          }
          if (box.checked) d.picked.add(o.label);
          else d.picked.delete(o.label);
        });
        return el('label', { class: 'pick' }, box, el('span', {}, o.label, o.description && el('small', {}, o.description)));
      });
      free && free.addEventListener('input', () => {
        d.free = free.value;
        if (q.multiSelect || !d.free.trim()) return;
        d.picked.clear();
        for (const b of boxes) b.querySelector('input').checked = false;
      });
      return el('div', { class: 'q' }, el('b', {}, q.text, q.optional && el('span', { class: 'small' }, '（任意）')), q.multiSelect && el('span', { class: 'small' }, '複数選べます'), boxes, free);
    }),
    err,
    el('div', { class: `two${item.canDecline ? '' : ' one'}` },
      item.canDecline && el('button', { class: 'no', disabled: locked, onclick: () => sendAnswer(item, { kind: 'decline' }) }, '答えない'),
      el('button', { class: 'go', disabled: locked, onclick: () => {
        const r = collect(item.questions, draft);
        if (r.missing) return void (err.textContent = `まだ答えていません: ${r.missing}`);
        sendAnswer(item, { kind: 'answers', answers: r.answers });
      } }, '回答を送る')),
  ];
}

function askCard(item, { link = true } = {}) {
  const tries = outbox.of(item.id);
  const sending = tries.some((e) => e.state === 'sending');
  const failed = tries.find((e) => e.state !== 'sending');
  const risky = !!item.approval?.risks.length;
  const what = askOf(item);
  return el('section', { class: `ask${risky ? ' risk' : ''}` },
    link ? el('button', { class: 'text', onclick: () => go(`#/w/${item.sessionId}`) }, `${item.title} ›`) : null,
    what && el('div', { class: `what${risky ? ' risk' : ''}` }, what),
    item.context && el('div', { class: 'lead' }, markdown(item.context)),
    item.approval ? approvalParts(item, sending) : questionParts(item, sending),
    sending && el('div', { class: 'small' }, line === 'on' ? '送っています…' : '電波が戻ったら送ります'),
    failed && el('div', { class: 'err' }, failed.error ?? '送れませんでした'));
}
const askSig = (i) => `${line === 'on'}|${outbox.of(i.id).map((e) => e.state + e.error).join()}`;

function workRow(s) {
  const when = s.state === 'running' || s.state === 'queued' ? `${lasting(s.since, now())}` : ago(s.since, now());
  const row = el('button', { class: `row${s.unread ? ' new' : ''}`, onclick: () => go(`#/w/${s.id}`) },
    el('b', {}, s.title),
    s.activity && el('span', { class: 'doing' }, s.activity.text),
    el('span', { class: 'small' }, `${s.project}・${s.state === 'done' && !s.steps ? '' : `${stateWord(s)}・`}${when}`));
  // Work that is going on is not ended by a stroke of the thumb: it is stopped first, on its own screen.
  const busy = BUSY.includes(s.state);
  return swipeable(row, { word: busy ? '先に止める' : '完了', onDone: busy ? null : () => finish(s), onRest: draw });
}
const rowSig = (s) => JSON.stringify([s.title, s.state, s.unread, s.steps, s.activity?.text, lasting(s.since, now())]);

// ---- markdown, drawn --------------------------------------------------------------------------------------

function markdown(text) {
  return el('div', { class: 'md' }, parseMarkdown(text).map(mdBlock));
}
function mdBlock(b) {
  switch (b.type) {
    case 'heading': return el(`h${Math.min(b.level + 2, 6)}`, { class: `h${b.level}` }, mdInline(b.inline));
    case 'para': return el('p', {}, mdInline(b.inline));
    case 'code': return el('pre', {}, b.text);
    case 'hr': return el('hr');
    case 'quote': return el('blockquote', {}, b.blocks.map(mdBlock));
    case 'list': return el(b.ordered ? 'ol' : 'ul', { start: b.ordered && b.start !== 1 ? String(b.start) : null }, b.items.map((it) => el('li', {}, it.checked !== null && (it.checked ? '☑ ' : '☐ '), it.blocks.map(mdBlock))));
    case 'table': return el('div', { class: 'wide' }, el('table', {}, el('thead', {}, el('tr', {}, b.head.map((c) => el('th', {}, mdInline(c))))), el('tbody', {}, b.rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, mdInline(c))))))));
    default: return null;
  }
}
const mdInline = (nodes) => nodes.map((n) => {
  switch (n.t) {
    case 'text': return n.v;
    case 'path': return n.v;
    case 'br': return el('br');
    case 'code': return el('code', {}, n.v);
    case 'strong': case 'em': case 'del': return el(n.t, {}, mdInline(n.c));
    case 'link': return el('a', { href: n.href, target: '_blank', rel: 'noopener noreferrer' }, mdInline(n.c));
    default: return null;
  }
});

// ---- screens: each has update(), called whenever something changed ------------------------------------------

function homeScreen() {
  const head = el('h1');
  const where = el('div', { class: 'small' });
  const waiting = el('div');
  const [asks, runs, dones] = [el('div'), el('div'), el('div')];
  const [askHead, runHead, doneHead] = [el('h2', { class: 'yours' }, '判断待ち'), el('h2', {}, '実行中'), el('h2', {}, '終わったもの')];
  const more = el('p', { class: 'small' });
  fill($('main'), where, head, waiting, askHead, asks, runHead, runs, doneHead, dones, more);
  const told = el('div', { class: 'told', role: 'status', hidden: true });
  fill($('bar'), told, el('button', { onclick: () => go('#/new') }, '＋ 新しい指示'));
  $('bar').hidden = false;
  return {
    name: 'home',
    update() {
      if (!home) return;
      const n = finished.told;
      const sig = n ? `${n.s.id}${n.at}${n.error}` : '';
      if (told.dataset.sig !== sig) {
        told.dataset.sig = sig;
        told.hidden = !n;
        fill(told, n && el('span', { class: n.error ? 'err' : null }, el('b', {}, n.s.title), n.error ?? 'を完了にしました'), n && !n.error && el('button', { onclick: () => finished.reopen(n.s) }, '元に戻す'));
      }
      if (swiping()) return; // the row under the finger stays what it is
      const said = headline(home);
      if (head.dataset.said !== said.join()) {
        head.dataset.said = said.join();
        fill(head, said.map((x) => el('span', {}, x)));
      }
      where.textContent = pc;
      sync(waiting, outbox.entries.filter((e) => e.kind === 'start' || (e.kind === 'send' && e.state !== 'sending')), (e) => e.id, pendingSig, pendingBox);
      sync(asks, home.items, (i) => i.id, askSig, (i) => askCard(i));
      sync(runs, home.running, (s) => s.id, rowSig, workRow);
      sync(dones, home.done, (s) => s.id, rowSig, workRow);
      askHead.hidden = !home.items.length;
      runHead.hidden = !home.running.length;
      doneHead.hidden = !home.done.length;
      more.textContent = home.doneMore ? `ほか${home.doneMore}件はPCで見られます` : '';
    },
  };
}

function workScreen(id) {
  let work = null;
  let gone = null;
  let shownRev = null;
  let loading = false;
  let changesFor = null;
  let stopAskedAt = 0; // accepted, but the agent takes a moment to come to rest
  const title = el('h1');
  const state = el('div', { class: 'small' });
  const [notes, asks, pend, held, reply, steps, request, changes] = Array.from({ length: 8 }, () => el('div'));
  const say = el('textarea', { rows: 1, placeholder: '続きの指示', 'aria-label': '続きの指示', value: kept.get(`say:${id}`) });
  const hint = el('div', { class: 'small' });
  const send = el('button', { class: 'go' }, '送る');
  const stop = el('button', { class: 'no', hidden: true }, '止める');
  const done = el('button', { hidden: true }, '完了にする');
  const sayRow = el('div', { class: 'say' }, say, send);
  say.addEventListener('input', () => kept.set(`say:${id}`, say.value));
  send.addEventListener('click', () => {
    const text = say.value.trim();
    if (!text) return say.focus();
    outbox.add({ kind: 'send', path: `/p/work/${id}/send`, body: { text }, about: id });
    say.value = '';
    kept.set(`say:${id}`, '');
  });
  stop.addEventListener('click', () => {
    for (const e of outbox.of(id)) if (e.kind === 'stop') outbox.drop(e.id);
    stopAskedAt = Date.now();
    outbox.add({ kind: 'stop', path: `/p/work/${id}/stop`, body: {}, about: id });
  });
  done.addEventListener('click', () => {
    if (!work) return;
    (work.archived ? (s) => finished.reopen(s) : finish)({ ...work, unread: false });
    go('#/');
  });
  fill($('main'), title, state, notes, asks, pend, held, reply, steps, request, changes);
  sayRow.hidden = true; // until it is known whether it can be told anything
  hint.hidden = true;
  fill($('bar'), hint, sayRow, el('div', { class: 'nav' }, toList(), done, stop));
  $('bar').hidden = false;

  async function load() {
    if (loading) return;
    loading = true;
    const r = await ask(`/p/work/${id}`);
    loading = false;
    if (screen !== me) return;
    if (r.status === 200) {
      work = r.body;
      gone = null;
      shownRev = work.rev;
      if (work.unread && !document.hidden) void ask(`/p/work/${id}/seen`, {});
      paint();
    } else if (r.status === 404) gone = 'この作業は見つかりません';
    me.update();
  }

  async function loadChanges(box) {
    changesFor = work.rev;
    fill(box, el('p', { class: 'small' }, '調べています…'));
    const r = await ask(`/p/work/${id}/changes`);
    if (r.status !== 200) {
      changesFor = null;
      return fill(box, el('p', { class: 'err' }, '変更点を読めませんでした。もう一度開いてください'));
    }
    const c = r.body;
    if (c.scope === 'none') return fill(box, el('p', { class: 'small' }, 'gitで管理されていないフォルダか、片付け済みのため、変更点は出せません'));
    fill(box,
      el('p', { class: 'small' }, c.scope === 'own' ? 'この作業が始まってからの変更です' : 'フォルダにある未コミットの変更です。ほかの作業の変更が混ざることがあります。コミット済みのものは含みません'),
      !c.files.length && el('p', {}, '変更はありません'),
      c.files.map((f) => {
        const d = el('details', {}, el('summary', {}, `${KINDWORD[f.kind]} ${f.path} `, el('span', { class: 'add' }, `+${f.added}`), ' ', el('span', { class: 'del' }, `−${f.removed}`)));
        d.addEventListener('toggle', () => d.open && d.children.length === 1 && d.append(f.diff === null ? el('p', { class: 'small' }, '内容は表示できません（画像など、または大きすぎるもの）') : diffLines(f.diff)));
        return d;
      }),
      c.more > 0 && el('p', { class: 'small' }, `ほか${c.more}ファイル`));
  }

  function paint() {
    fill(notes, work.error && el('div', { class: 'box err' }, work.error), work.notes.map((n) => el('div', { class: 'box small' }, el('p', {}, n.text))));
    fill(reply, el('h2', {}, '最後の返答'), work.reply ? markdown(work.reply) : el('p', { class: 'calm' }, 'まだ返答はありません'));
    const left = work.steps.filter((x) => !x.done);
    fill(steps, left.length > 0 && [el('h2', { class: 'yours' }, 'あなたの作業（PCで行います）'), el('ul', {}, left.map((x) => el('li', {}, x.title, x.detail && el('div', { class: 'small' }, x.detail))))]);
    fill(request, work.request && el('details', {}, el('summary', {}, '最後に出した指示'), el('p', { class: 'box' }, work.request)));
    // Opened by hand, and read again only when the work moved on: it costs the PC a git run and the phone some data.
    if (!changes.firstChild) {
      const inside = el('div');
      const d = el('details', {}, el('summary', {}, '変更点を見る'), inside);
      d.addEventListener('toggle', () => d.open && changesFor !== work.rev && void loadChanges(inside));
      changes.append(d);
    } else {
      const d = changes.firstChild;
      if (d.open && changesFor !== work.rev && !work.canStop) void loadChanges(d.lastChild);
    }
  }

  const me = {
    name: 'work',
    reload: () => void load(),
    update() {
      const live = home && [...home.running, ...home.done].find((s) => s.id === id);
      const items = home?.items.filter((i) => i.sessionId === id) ?? [];
      if (gone) return void (fill($('main'), el('p', { class: 'calm' }, gone)), (sayRow.hidden = hint.hidden = stop.hidden = done.hidden = true));
      const s = live ?? work;
      if (live && shownRev !== null && live.rev !== shownRev) void load();
      if (!s) return void (title.textContent = '読み込んでいます…');
      title.textContent = s.title;
      const busy = items.length > 0 || BUSY.includes(s.state);
      state.textContent = [s.project, PROVIDER[s.provider], items.length ? '判断待ち' : stateWord(s), busy && !items.length ? lasting(s.since, now()) : null, s.guarded === 'strict' ? '厳格モード' : null, live?.activity?.text].filter(Boolean).join('・');
      sync(asks, items, (i) => i.id, askSig, (i) => askCard(i, { link: false }));
      const mine = outbox.of(id);
      sync(pend, mine.filter((e) => e.kind === 'send'), (e) => e.id, pendingSig, pendingBox);
      const stopping = mine.find((e) => e.kind === 'stop');
      stop.hidden = !busy;
      stop.disabled = stopping ? stopping.state === 'sending' : busy && Date.now() - stopAskedAt < 15_000;
      stop.textContent = stop.disabled ? '止めています…' : stopping ? `止められませんでした（再試行）` : '止める';
      if (!work) return;
      done.hidden = busy;
      done.textContent = work.archived ? '完了を取り消す' : '完了にする';
      sync(held, work.held ? [work.held] : [], () => 'held', (t) => `${t}|${mine.filter((e) => e.kind === 'unsend').map((e) => e.state)}`, (t) => el('div', { class: 'box' },
        el('p', { class: 'small' }, '今の作業が終わったら送ります'), el('p', {}, t),
        el('button', { disabled: mine.some((e) => e.kind === 'unsend' && e.state === 'sending'), onclick: () => outbox.add({ kind: 'unsend', path: `/p/work/${id}/unsend`, body: {}, about: id }) }, '取り消す')));
      sayRow.hidden = !work.canSend;
      hint.textContent = !work.canSend ? 'Codexの作業は、スマホからは確認・承認・停止だけできます' : busy ? '今の作業が終わってから届きます' : work.guarded === 'strict' || (work.guarded && !home?.strict) ? '' : GUARD_NOTE[home?.strict ? 'strict' : 'risky'];
      hint.hidden = !hint.textContent;
    },
  };
  void load();
  return me;
}

function newScreen() {
  const err = el('div', { class: 'err' });
  const list = el('div');
  const text = el('textarea', { rows: 5, placeholder: 'してほしいことを書く', 'aria-label': '指示', value: kept.get('new') });
  text.addEventListener('input', () => kept.set('new', text.value));
  let chosen = null;
  let sent = null;
  const others = el('select', { 'aria-label': 'ほかのワークスペース' });
  const send = el('button', { class: 'go' }, '始める');
  const how = el('p', { class: 'small' });
  fill($('main'), el('h1', {}, '新しい指示'), text, el('h2', {}, 'ワークスペース'), list, err,
    how);
  fill($('bar'), el('div', { class: 'nav' }, toList(), send));
  $('bar').hidden = false;
  const choose = (id) => {
    chosen = id;
    err.textContent = '';
    for (const i of list.querySelectorAll('input')) i.checked = i.value === id;
    if (![...others.options].some((o) => o.value === id)) others.value = '';
    how.textContent = startNote(home, id);
  };
  others.addEventListener('change', () => others.value && choose(others.value));
  send.addEventListener('click', () => {
    if (!text.value.trim()) return text.focus();
    if (!chosen) return void (err.textContent = 'ワークスペースを選んでください');
    sent = outbox.add({ kind: 'start', path: '/p/start', body: { projectId: chosen, text: text.value.trim() } });
    kept.set('new', '');
    kept.set('lastProject', chosen);
    text.value = '';
    me.update();
  });
  const me = {
    name: 'new',
    update() {
      if (!home) return;
      send.disabled = !home.canStart || sent?.state === 'sending';
      send.textContent = sent?.state === 'sending' ? '送っています…' : '始める';
      how.textContent = startNote(home, chosen);
      if (!home.canStart) err.textContent = 'PCの設定で、Claude Codeを使う設定にしてください';
      // Refused or no answer: it waits on the first screen, with its reason and its buttons.
      if (sent && sent.state !== 'sending') return go('#/');
      const sig = JSON.stringify(home.projects);
      if (list.dataset.sig === sig) return;
      list.dataset.sig = sig;
      const near = home.projects.slice(0, 5);
      const rest = home.projects.slice(5);
      fill(others, el('option', { value: '' }, 'ほかのワークスペース…'), rest.map((p) => el('option', { value: p.id }, p.name)));
      fill(list, near.map((p) => el('label', { class: 'pick' }, el('input', { type: 'radio', name: 'project', value: p.id, onchange: () => choose(p.id) }), p.name)), rest.length > 0 && others);
      const last = chosen ?? kept.get('lastProject');
      if (home.projects.some((p) => p.id === last)) {
        choose(last);
        if (rest.some((p) => p.id === last)) others.value = last;
      }
    },
  };
  return me;
}

function pairScreen() {
  const code = el('input', { type: 'tel', class: 'code', maxlength: 9, placeholder: '00000000', autocomplete: 'one-time-code', 'aria-label': 'PCに出ている8桁の番号' });
  const err = el('div', { class: 'err', role: 'alert' });
  const goOn = el('button', { class: 'go' }, '次へ');
  const body = el('div', {},
    el('p', {}, 'PCのOrreryで「設定 → スマホから操作 → 端末を追加」を押し、出てきた8桁の番号を入れてください。'), code, err);
  fill($('main'), el('h1', {}, 'この端末を許可する'), body,
    !matchMedia('(display-mode: standalone)').matches && el('p', { class: 'small' }, '先に、Safariの共有ボタンから「ホーム画面に追加」をして、そのアイコンから開いてください。許可は、開いた場所ごとに別になることがあります。'));
  fill($('bar'), goOn);
  $('bar').hidden = false;
  goOn.addEventListener('click', async () => {
    err.textContent = '';
    goOn.disabled = true;
    const r = await ask('/p/pair', { code: code.value });
    goOn.disabled = false;
    if (r.status !== 200) return void (err.textContent = r.body.error ?? 'PCにつながりません');
    $('bar').hidden = true;
    fill(body, el('p', {}, `PCの画面に「${r.body.device}」の確認が出ています。「許可する」を押してください。`), el('p', { class: 'calm' }, '待っています…'), err);
    while (screen === me) {
      await new Promise((ok) => setTimeout(ok, 1500));
      const c = await ask('/p/pair/collect', { ticket: r.body.ticket });
      if (c.status === 0) continue;
      if (c.status === 200 && !c.body.paired) continue;
      if (c.status === 200) return wake();
      fill(body, el('p', { class: 'err' }, c.body.error ?? '許可されませんでした'), el('button', { onclick: show }, 'もう一度'));
      return;
    }
  });
  const me = { name: 'pair', update() {} };
  return me;
}

// ---- which screen -------------------------------------------------------------------------------------------

function go(hash) {
  if (location.hash === hash) show();
  else location.hash = hash;
}
function show() {
  const work = location.hash.match(/^#\/w\/([\w-]+)$/);
  screen = line === 'unpaired' ? pairScreen() : work ? workScreen(work[1]) : location.hash === '#/new' ? newScreen() : homeScreen();
  scrollTo(0, 0);
  draw();
}
let drawing = false;
function draw() {
  // Bursts of changes are one drawing.
  if (drawing) return;
  drawing = true;
  queueMicrotask(() => {
    drawing = false;
    finished.check();
    home = finished.over(fromPc);
    const bar = $('line');
    bar.hidden = line === 'on' || line === 'unpaired';
    bar.className = `line${line === 'refused' ? ' bad' : ''}`;
    bar.textContent = line === 'refused' ? lineWhy : `PCとつなぎ直しています${seenAt ? `（${new Date(seenAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}時点の表示）` : '。Tailscaleがオンか確認してください'}`;
    screen?.update();
  });
}
const view = window.visualViewport;
const aboveKeyboard = () => {
  const covered = Math.max(0, innerHeight - view.height - view.offsetTop);
  document.documentElement.style.setProperty('--kb', `${covered > 80 ? covered : 0}px`);
  document.documentElement.classList.toggle('typing', covered > 80);
};
view?.addEventListener('resize', aboveKeyboard);
view?.addEventListener('scroll', aboveKeyboard);
addEventListener('hashchange', show);
show();
