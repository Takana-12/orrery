// こだわり診断: does what every agent is told suit the newest models? Pressing 診断する looks (nothing changes); each
// proposal then shows the words before and after, and goes in only when the human says so. 見送る left, 入れる right.
import { applyCheckup, cancelCheckup, decideCheckup, lookCheckup, startCheckup } from '../../logic/actions.js';
import { checkupBasis, checkupModel } from '../../logic/checkup.js';
import { store } from '../../logic/store.js';
import { aiPicker } from '../ai-picker.js';
import { $, el, sync } from '../dom.js';
import { icon } from '../icons.js';
import { go } from '../shell.js';
import { CHECKUP_KIND } from '../vocabulary.js';

const link = (s) => el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', title: s.url }, s.title);
const line = (cls, mark, text) => el('div', { class: `ln ${cls}` }, el('i', { 'aria-label': cls === 'del' ? '前' : '後' }, mark), el('span', {}, text));

function changeOf(f) {
  const before = f.ai ? f.ai.fromLabel : f.before.trim();
  const after = f.ai ? f.ai.toLabel : f.after;
  return el('div', { class: 'diff ck-diff' }, before && line('del', '−', before), after && line('add', '＋', after));
}

function findingNode(f) {
  const kind = CHECKUP_KIND[f.kind];
  const error = store.errors.get(f.id);
  const err = error && el('div', { class: 'ck-err', role: 'alert' }, error);
  if (f.state !== 'open') {
    const done = f.state === 'applied';
    return el('div', { class: `ck-item decided ${f.state}` },
      icon(done ? 'done' : 'minus', done ? 's green' : 's'),
      el('span', { class: 't' }, f.title),
      el('span', {}, done ? '入れました' : '見送りました'),
      el('button', { type: 'button', class: 'quiet', onclick: () => decideCheckup(f.id, done ? 'undo' : 'offer') }, done ? (f.ai ? '元の設定に戻す' : '元の文に戻す') : 'もう一度見る'),
      err);
  }
  return el('article', { class: 'ck-item' },
    el('div', { class: 'ck-head' }, el('span', { class: 'ck-kind' }, icon(kind.icon, 's'), kind.word), el('b', {}, f.title), el('span', { class: 'where' }, f.where)),
    el('p', { class: 'ck-why' }, f.why),
    changeOf(f),
    err,
    el('div', { class: 'ck-acts' }, f.source && link(f.source), el('span', { class: 'grow' }),
      el('button', { type: 'button', class: 'quiet', onclick: () => decideCheckup(f.id, 'skip') }, '見送る'),
      el('button', { type: 'button', class: 'primary', onclick: () => applyCheckup([f.id]) }, icon('check', 's'), '入れる')));
}

export function knowledgeCheckupView() {
  let choice = checkupModel(store.state).ai;
  const ai = aiPicker({ value: choice, label: '診断するAI', onChange: (c) => { choice = c; } });
  const startWord = el('span', {});
  const startBtn = el('button', { type: 'button', onclick: () => startCheckup(choice) }, icon('gauge', 's'), startWord);
  const intro = el('p', { class: 'note' }, 'デフォルトメッセージ・こだわり・AIの設定を、いまの最新モデルと公式の案内に照らします。提案を見て決めるまで、何も変わりません。');
  const due = el('p', { class: 'note kn-due' }, '前の診断のあとに、新しいモデルが出ています。');
  const start = el('div', { class: 'ck-start' }, ai.node, el('span', { class: 'grow' }), startBtn);
  const error = el('p', { class: 'ck-err', role: 'alert' });
  const steps = el('ol', { class: 'ck-steps', 'aria-live': 'polite' });
  const going = el('div', {}, steps, el('p', { class: 'note' }, '1〜2分かかります。ほかの画面に移っても続きます。'), el('button', { type: 'button', class: 'quiet', onclick: () => cancelCheckup() }, icon('x', 's'), '中止'));
  const sum = el('p', { class: 'ck-sum' });
  const meta = el('p', { class: 'ck-meta' });
  const list = el('div', { class: 'ck-list' });
  const sources = el('ul', {});
  const src = el('details', { class: 'ck-src' }, el('summary', {}, '参照した公式の案内'), sources);
  const left = el('span', { class: 'grow' });
  const all = el('button', { type: 'button', class: 'primary', onclick: () => applyCheckup(checkupModel(store.state).open) }, icon('check', 's'), '残りをすべて入れる');
  const foot = el('div', { class: 'ck-foot' }, left, all);
  const result = el('div', {}, sum, meta, list, src, foot);

  $('main').replaceChildren(el('div', { class: 'pad settings checkup' },
    el('h1', {}, el('button', { class: 'quiet', onclick: () => go('#/knowledge') }, icon('back', 's'), 'こだわり'), icon('gauge', 'l'), 'こだわり診断'),
    intro, due, start, error, going, result));
  void lookCheckup();

  return {
    key: 'knowledge-checkup',
    update() {
      const c = checkupModel(store.state);
      const r = c.result;
      start.hidden = !!c.running;
      going.hidden = !c.running;
      due.hidden = !c.due || !!c.running;
      startBtn.className = r && !c.due ? '' : 'primary';
      startWord.textContent = r ? 'もう一度診断する' : '診断する';
      error.hidden = !c.error || !!c.running;
      error.textContent = c.error ?? '';
      sync(steps, c.steps, (s) => s.id, (s) => s.state, (s) => el('li', { class: s.state }, icon(s.state === 'done' ? 'check' : s.state === 'now' ? 'running' : 'clock', `s ${s.state === 'now' ? 'spin' : ''}`), s.word));
      result.hidden = !r || !!c.running;
      if (!r) return;
      sum.textContent = r.summary || (c.findings.length ? '' : 'いまのモデルに合っています。直す所はありません。');
      meta.textContent = checkupBasis(r);
      sync(list, c.findings, (f) => f.id, (f) => `${f.state}|${store.errors.get(f.id) ?? ''}`, findingNode);
      sync(sources, r.sources, (s) => s.url, (s) => s.title, (s) => el('li', {}, link(s)));
      foot.hidden = c.open.length < 2;
      left.textContent = `決めていない提案 ${c.open.length}件`;
    },
  };
}
