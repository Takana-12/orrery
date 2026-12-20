// The question asked before a command the agent asked for runs: exactly what will run, where, and what happens after.
// It can be turned off from here ("次からは表示しない"), and back on in the settings.
import { confirmsCommands, setSettings } from '../logic/actions.js';
import { el } from './dom.js';
import { icon, orrery } from './icons.js';

/** The same kind of question for anything else that cannot be taken back at once. Resolves true on `ok`. */
export function confirmAction({ heading, title, text, ok, okIcon = 'check' }) {
  return new Promise((done) => {
    const yes = el('button', { type: 'submit', class: 'primary', value: 'ok' }, icon(okIcon, 's'), ok);
    const d = el('dialog', { class: 'cmd-dialog', 'aria-labelledby': 'cmd-dialog-h' },
      el('form', { method: 'dialog' },
        el('div', { class: 'cd-head' }, orrery(3, 'cd-mark'),
          el('div', {}, el('h2', { id: 'cmd-dialog-h' }, heading), title && el('div', { class: 'note' }, title))),
        el('p', { class: 'note' }, text),
        el('div', { class: 'cd-foot' }, el('span'), el('span', { class: 'cd-acts' }, el('button', { type: 'submit', value: 'cancel' }, 'やめる'), yes))));
    d.addEventListener('keydown', (e) => e.stopPropagation());
    d.addEventListener('click', (e) => { if (e.target === d) d.close('cancel'); });
    d.addEventListener('close', () => { d.remove(); done(d.returnValue === 'ok'); });
    document.body.append(d);
    d.showModal();
    yes.focus();
  });
}

/**
 * Resolves false when the human backs out, else { dir }: the folder to run in (null: the one the server decides).
 * `where`: a promise of where the command would run (see commandDir). The question opens at once and shows it when it
 * arrives: what will run, after a cd into that folder, why that folder, and the others that can be picked.
 * Without the question (turned off), it resolves at once with the server's choice — unless that choice is a guess
 * (`ask`) or `ask` is passed here (the human asked to pick the folder): then the question is shown all the same.
 * `forStep`: the command is one of the human's own steps, so its output will be read to update their list.
 */
export async function confirmCommand({ command, cwd, title, forStep, where = null, ask = false }) {
  if (!confirmsCommands() && !ask) {
    const w = where ? await where : null;
    if (!w?.ask) return { dir: w?.dir ?? null };
    return question({ command, cwd, title, forStep, where: Promise.resolve(w), guessed: true });
  }
  return question({ command, cwd, title, forStep, where, guessed: false });
}

/** A folder as the cd line shows it: short (relative to the work's folder); the full path is in its title. */
const cdText = (o) => `cd ${o.label === '作業フォルダ' ? o.dir : o.label}\n`;

function question({ command, cwd, title, forStep, where, guessed }) {
  return new Promise((done) => {
    let chosen = null;
    const skip = el('input', { type: 'checkbox' });
    const run = el('button', { type: 'submit', class: 'primary', value: 'run' }, icon('terminal', 's'), '実行する');
    const cdLine = el('span', { class: 'cd-cd' }, '');
    const runs = el('span', { class: 'cd-run' }, command);
    const placeText = el('span', { class: 'cd-place' }, where ? '実行する場所を確かめています…' : cwd);
    const why = el('div', { class: 'cd-why note' });
    const place = el('div', { class: 'cd-where' }, icon('folder', 's'), placeText);
    const d = el('dialog', { class: 'cmd-dialog', 'aria-labelledby': 'cmd-dialog-h' },
      el('form', { method: 'dialog' },
        el('div', { class: 'cd-head' }, orrery(3, 'cd-mark'),
          el('div', {}, el('h2', { id: 'cmd-dialog-h' }, guessed ? '実行する場所を確かめてください' : 'このコマンドを実行します'), title && el('div', { class: 'note' }, title))),
        el('pre', { class: 'cd-line' }, el('span', { class: 'cd-prompt', 'aria-hidden': 'true' }, '›'), el('span', { class: 'cd-text' }, cdLine, runs)),
        place,
        why,
        el('p', { class: 'note' }, guessed
          ? 'このコマンドは作業フォルダでは動かない内容なので、合いそうなフォルダを推測しました。推測で場所を決めたときだけ、確認を切っていてもこの確認を出します。'
          : forStep
            ? '終わったら出力を読み、この作業が済んだか、ほかに必要なことがあるかを確かめて「あなたの作業」を更新します。入力を求めるコマンドには答えられません（10分で打ち切り）。'
            : '入力を求めるコマンドには答えられません（10分で打ち切り）。結果はこの下に表示され、エージェントに伝えることもできます。'),
        el('div', { class: 'cd-foot' },
          guessed ? el('span') : el('label', { class: 'cd-skip' }, skip, el('span', {}, '次からは表示しない')),
          el('span', { class: 'cd-acts' }, el('button', { type: 'submit', value: 'cancel' }, 'やめる'), run))));
    let whyFirst = '';
    /** Show the folder it will cd into, as part of the line that runs. */
    const showDir = (o) => {
      chosen = o.dir;
      cdLine.textContent = cdText(o);
      cdLine.title = o.dir;
    };
    const show = (w) => {
      const all = w.options.length ? w.options : [w];
      showDir(all[0]);
      runs.textContent = w.run || command; // a leading `cd <dir> &&` is the cd line now
      whyFirst = w.why;
      why.textContent = w.why;
      if (all.length < 2) return void (placeText.textContent = all[0].label === '作業フォルダ' ? `作業フォルダ（${all[0].dir}）` : all[0].label);
      const pick = el('select', { class: 'cd-pick', 'aria-label': '実行する場所' },
        all.map((o) => el('option', { value: o.dir, title: o.dir, selected: o.dir === all[0].dir }, o.label)));
      pick.addEventListener('change', () => {
        const o = all.find((x) => x.dir === pick.value);
        showDir(o);
        why.textContent = o.dir === all[0].dir ? whyFirst : '選んだフォルダで実行します。';
      });
      placeText.replaceChildren(el('span', { class: 'cd-label' }, '実行する場所'), pick);
    };
    if (where) where.then((w) => {
      if (!d.isConnected) return;
      if (!w) return void (placeText.textContent = cwd);
      show(w);
    });
    d.addEventListener('keydown', (e) => e.stopPropagation()); // the page's own shortcuts must not fire from inside
    d.addEventListener('click', (e) => { if (e.target === d) d.close('cancel'); }); // a click on the backdrop
    d.addEventListener('close', () => {
      const ok = d.returnValue === 'run';
      // Turned off only by a confirmed run: ticking the box and then backing out changes nothing.
      if (ok && skip.checked) setSettings({ confirmCommands: false });
      d.remove();
      done(ok ? { dir: chosen } : false);
    });
    document.body.append(d);
    d.showModal();
    run.focus();
  });
}
