// A request that waits for the human: what is asked, the exact thing, and the answer, all in one place. And what was asked of
// the PC here, and has not reached it.
import { sureDrop } from '/confirm.js';
import { ctx, go, kept, newId, pageHash } from '/context.js';
import { diffLines, el, icon, markdown, sync } from '/dom.js';
import { KINDWORD, RISK, askOf, collect } from '/view.js';

// What was begun as an answer, kept while other pages are looked at: request id -> { question id -> { picked, free } }, or { why }.
const drafts = new Map();
const draftOf = (item) => drafts.get(item.id) ?? drafts.set(item.id, {}).get(item.id);
let made = 0; // the same request can stand on its page and over the cards: its boxes must not know of each other
const lineWord = () => (ctx.line === 'on' ? '送っています…' : '電波が戻ったら送ります');

function sendAnswer(item, answer) {
  for (const e of ctx.outbox.of(item.id)) ctx.outbox.drop(e.id); // an earlier try that was refused
  ctx.outbox.add({ kind: 'answer', path: `/p/items/${item.id}/answer`, body: { answer }, about: item.id });
}

function approvalParts(item, locked) {
  const a = item.approval;
  const risky = a.risks.length > 0;
  const allow = el('button', { class: 'go', disabled: locked }, icon('check'), a.tool === 'ExitPlanMode' ? 'この計画で進める' : '許可');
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
  const draft = draftOf(item);
  const why = el('input', { type: 'text', value: draft.why ?? '', placeholder: '却下の理由（任意）', autocomplete: 'off', disabled: locked, 'aria-label': '却下の理由' });
  why.addEventListener('input', () => { draft.why = why.value; });
  const refuse = el('button', { class: 'no', disabled: locked });
  /** Asked for the reason (draft.why: what there is of it), or not yet. */
  const refusing = () => {
    why.hidden = draft.why === undefined;
    refuse.replaceChildren(...(why.hidden ? [icon('x'), '却下'] : ['却下する']));
  };
  refusing();
  refuse.addEventListener('click', () => {
    if (item.provider === 'claude' && why.hidden) {
      draft.why = '';
      return refusing();
    }
    sendAnswer(item, { kind: 'decision', decision: a.refuse, message: why.value });
  });
  const can = a.canAccept && !a.partial;
  return [
    a.tool === 'ExitPlanMode' ? el('div', { class: 'lead' }, markdown(a.subject ?? ''))
      : a.changes?.length ? a.changes.map((c) => [el('div', { class: 'small' }, `${KINDWORD[c.kind] ?? ''} ${c.path}`), diffLines(c.diff)])
        : el('pre', {}, a.subject ?? '（内容を表示できません）'),
    a.cwd && el('div', { class: 'small path' }, a.cwd),
    a.partial && el('div', { class: 'err' }, 'スマホでは全体を表示できないため、許可はPCで行ってください'),
    why,
    el('div', { class: `two${can && a.refuse ? '' : ' one'}` }, a.refuse && refuse, can && allow),
  ];
}

function questionParts(item, locked) {
  const draft = draftOf(item);
  const own = ++made;
  const err = el('div', { class: 'err' });
  return [
    item.questions.map((q, i) => {
      const d = (draft[q.id] ??= { picked: new Set(), free: '' });
      const free = q.allowFreeText && el('input', { type: q.isSecret ? 'password' : 'text', value: d.free, placeholder: q.options.length ? 'ほかの答え' : '答え', autocomplete: 'off', disabled: locked, 'aria-label': `${q.text} の答え` });
      const boxes = q.options.map((o) => {
        const box = el('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: `${own}-${i}`, checked: d.picked.has(o.label), disabled: locked });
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
      } }, icon('send'), '回答を送る')),
  ];
}

function askCard(item) {
  const tries = ctx.outbox.of(item.id);
  const sending = tries.some((e) => e.state === 'sending');
  const failed = tries.find((e) => e.state !== 'sending');
  const risky = !!item.approval?.risks.length;
  const what = askOf(item);
  return el('section', { class: `ask${risky ? ' risk' : ''}` },
    what && el('div', { class: `what${risky ? ' risk' : ''}` }, what),
    item.context && el('div', { class: 'lead' }, markdown(item.context)),
    item.approval ? approvalParts(item, sending) : questionParts(item, sending),
    sending && el('div', { class: 'small' }, lineWord()),
    failed && el('div', { class: 'err' }, failed.error ?? '送れませんでした'));
}
/** Drawn anew only when that says something else: what is being written in it goes on. */
const askSig = (i) => ctx.outbox.of(i.id).map((e) => (e.state === 'sending' ? lineWord() : e.state + e.error)).join();

/** Refused: back into the box it was written in, words and files, to be put right there. */
function rewrite(e) {
  const start = e.kind === 'start';
  const box = start ? 'new' : `say:${e.about}`;
  kept.set(box, [e.body.text, kept.get(box)].filter((x) => x?.trim()).join('\n\n'));
  ctx.uploads.restore(box, e.items ?? []);
  ctx.outbox.drop(e.id);
  // To where that box is.
  if (!start && location.hash !== pageHash(e.about)) go(pageHash(e.about));
  if (start && location.hash.startsWith(pageHash(''))) go('#/');
  if (start) ctx.reopen(e.body);
}
function again(e) {
  const was = newId(e);
  ctx.outbox.again(e.id);
  if (e.kind === 'start') ctx.renamed(was, newId(e));
}

/** It is not on its way: that is told over the cards, too. */
export const stands = (e) => e.state !== 'sending' || ctx.line !== 'on';
/** An instruction that has not been accepted yet, wherever it was given. */
function pendingBox(e) {
  const text = e.body.text ?? '';
  const files = e.body.files?.length ?? 0;
  const word = { sending: lineWord(), unsent: 'PCに届いたか確認できていません', refused: '送れませんでした', unknown: '届いたか分かりません' }[e.state];
  return el('div', { class: `box${e.state === 'sending' ? '' : ' lost'}${stands(e) ? ' stands' : ''}`, role: e.state === 'sending' ? null : 'alert' },
    el('p', { class: e.state === 'sending' ? 'small' : 'err' }, word, e.error ? `：${e.error}` : ''),
    text && el('p', {}, text.length > 300 ? `${text.slice(0, 300)}…` : text),
    files > 0 && el('p', { class: 'small' }, `添付 ${files}件`),
    el('div', { class: 'acts' },
      stands(e) && el('button', { onclick: async () => (await sureDrop(text)) && ctx.outbox.drop(e.id) }, 'やめる'),
      e.state === 'refused' && el('button', { onclick: () => rewrite(e) }, '書き直す'),
      e.state !== 'sending' && !e.lost && el('button', { class: 'go', onclick: () => again(e) }, 'もう一度送る')));
}
const pendingSig = (e) => `${e.state}|${e.error}|${ctx.line === 'on'}`;

/**
 * What waits for the human, one under the other in `box`: requests, and what has not reached the PC. Answers what is to be called
 * with all of them. When one goes or comes, others take its place: what is pressed in that moment was meant for the one before.
 */
export function waitList(box) {
  let had = '';
  let until = 0;
  box.addEventListener('click', (e) => performance.now() < until && (e.stopPropagation(), e.preventDefault()), true);
  return (list) => {
    const has = list.map((x) => x.id).join();
    if (has !== had) until = performance.now() + 450;
    had = has;
    sync(box, list, (x) => x.id, (x) => (x.kind ? pendingSig(x) : askSig(x)), (x) => (x.kind ? pendingBox(x) : askCard(x)));
  };
}
