// New work: the box at the foot of the home screen. What to ask and who answers (the agent, its model, how hard it thinks),
// and, once something is written, a bar of chips under it (where, how much say you keep).
import { namedIn, depart } from '../../logic/departures.js';
import { pickFolder, registerFolder, startWork } from '../../logic/actions.js';
import { isSendKey, sendKeys } from '../../logic/send-key.js';
import { defaultChoice, ensureModels, modelsOf, stillValid, usableAgents, usableChoice } from '../../logic/ai.js';
import { store } from '../../logic/store.js';
import { approvalFor as approvalOf, keep, keepChoice, keepWorkspaceChoice, keepWorkspaces, recall, savedChoice, workspaceChoice as wsChoice } from '../../logic/usual.js';
import { departuresBox } from '../departures.js';
import { dictateChip } from '../dictate.js';
import { quietBox } from '../quiet-box.js';
import { aiPicker } from '../ai-picker.js';
import { attachments } from '../attachments.js';
import { autoGrow, el, put } from '../dom.js';
import { icon } from '../icons.js';
import { loginNotice } from '../login-notice.js';
import { multiPicker, picker } from '../menu.js';
import { go, route, ui } from '../shell.js';
import { APPROVAL_OPTS } from '../vocabulary.js';

/** The entry of the workspace chip that chooses none: the request's own words decide (logic/departures.js). */
const AUTO = 'auto';
/** The words are read for a workspace's name this long after the last key. */
const READ_MS = 150;

/** One card: what to ask, and under it a bar of chips (where, which AI, how much say you keep). Start is at the right. */
export function newWorkForm() {
  const projects = store.state.projects;
  const prompt = el('textarea', { rows: '1', 'aria-label': '頼むこと' });
  prompt.value = store.newDraft.prompt;
  prompt.addEventListener('input', () => { store.newDraft.prompt = prompt.value; readSoon(); });
  const err = el('div', { class: 'err', role: 'alert' }, store.newDraft.error);
  store.newDraft.error = '';
  const sentNote = el('div', { class: 'sent-note' });
  const authSlot = el('div', {});
  const start = el('button', { class: 'primary ib', type: 'submit', title: `始める (${sendKeys()})`, 'aria-label': '始める' }, icon('send'));

  // Where: any number of workspaces, ticked in the chip's menu — ticking another adds it, ticking one again takes it
  // off. The first ticked is the main one: the agent starts in its folder and its settings (approvals, worktree, the
  // AI last used there) apply; the others are handed to the agent as folders it also works in.
  // A folder picked in Explorer is ticked at once as "path:<folder>", and becomes its project's own entry as soon as
  // the server's project list includes it.
  let picked = []; // [{ path, projectId? }]
  const baseName = (path) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const folderOf = (v) => (v.startsWith('path:') ? v.slice(5) : '');
  const nameOf = (v) => store.state.projects.find((p) => p.id === v)?.name ?? (folderOf(v) ? baseName(folderOf(v)) : '');
  const projectOptions = () => [
    ...(several() ? [{ value: AUTO, label: detected ? `自動: ${nameOf(detected)}` : '自動', sub: '依頼文の先頭に書いた名前の場所で始めます' }] : []),
    ...store.state.projects.map((p) => ({ value: p.id, label: p.name, sub: p.rootPath })),
    ...picked.map((x) => ({ value: `path:${x.path}`, label: baseName(x.path), sub: x.path })),
  ];
  /** With one workspace there is nothing to decide. */
  const several = () => store.state.projects.length > 1;
  /** The workspace the words name so far, while none is chosen. */
  let detected = '';
  const listed = (v) => store.state.projects.some((p) => p.id === v) || picked.some((x) => `path:${x.path}` === v);
  // None chosen is "自動". A choice made here is for the request being written: once it is sent, the next begins at
  // "自動" again, so that a choice left over from before never decides where new words go.
  let chosen = (store.newDraft.workspaces ?? []).filter((v) => typeof v === 'string' && listed(v));
  if (!chosen.length && !several() && projects[0]) chosen = [projects[0].id];
  const main = () => chosen[0] ?? detected;
  const shown = () => (chosen.length || !several() ? chosen : [AUTO]);
  const choose = (list) => {
    const was = main();
    // Ticking "自動" lets go of the others; ticking another lets go of it.
    chosen = list.at(-1) === AUTO ? [] : [...new Set(list)].filter((v) => v !== AUTO);
    store.newDraft.workspaces = chosen.length ? [...chosen] : null;
    if (!chosen.length) readSoon(0);
    project.set(shown(), projectOptions());
    if (main() !== was && main()) useWorkspaceChoice(main());
    syncForm();
  };
  // "別のフォルダを開く" goes straight to Explorer; a folder chosen there becomes the one workspace, or is ticked alongside
  // the others when Ctrl or Shift was held, as with the items above it.
  const project = multiPicker({
    ic: 'folder', label: 'ワークスペース', value: shown(), options: projectOptions(), menuClass: 'workspace-menu',
    onChange: (list) => choose(list),
    actions: [{ label: '別のフォルダを開く', icon: 'plus', onpick: (adding) => openFolder(adding) }],
  });
  let reading = null;
  let readings = 0;
  /** Read the words for a workspace's name, and show what follows from it (its AI, its approvals) while they are written. */
  function readSoon(after = READ_MS) {
    clearTimeout(reading);
    const mine = ++readings;
    if (chosen.length || !several()) return;
    reading = setTimeout(async () => {
      const id = await namedIn(prompt.value);
      if (mine !== readings || id === detected || chosen.length) return;
      detected = id;
      project.set(shown(), projectOptions());
      if (id && !touched.ai) useWorkspaceChoice(id);
      syncForm();
    }, after);
  }
  /** What the human set by hand for this request: where it goes does not change it. */
  const touched = { ai: false, approval: false, worktree: false };
  /** Sent: the box begins afresh. */
  const afresh = () => {
    clearTimeout(reading);
    readings++;
    detected = '';
    chosen = !several() && store.state.projects[0] ? [store.state.projects[0].id] : [];
    store.newDraft.workspaces = null;
    Object.assign(touched, { ai: false, approval: false, worktree: false });
    apFor = wtFor = '';
    project.set(shown(), projectOptions());
    syncForm();
  };
  let picking = false;
  async function openFolder(adding = false) {
    if (picking) return;
    picking = true;
    err.textContent = '';
    const r = await pickFolder();
    picking = false;
    if (r.status !== 200) return void (err.textContent = r.body.error || 'フォルダ選択を開けませんでした');
    const path = r.body.path;
    if (!path) return; // cancelled
    const known = store.state.projects.find((p) => p.rootPath.toLowerCase() === path.toLowerCase());
    const keep = adding ? chosen : [];
    if (known) return choose([...keep, known.id]);
    const again = picked.find((x) => x.path.toLowerCase() === path.toLowerCase());
    if (again) return choose([...keep, `path:${again.path}`]);
    const mine = { path };
    const v = `path:${path}`;
    picked.push(mine);
    choose([...keep, v]);
    const reg = await registerFolder(path);
    if (!picked.includes(mine)) return;
    if (reg.status !== 200) {
      picked = picked.filter((x) => x !== mine);
      err.textContent = reg.body.error || 'フォルダを登録できませんでした';
      return choose(chosen.filter((x) => x !== v));
    }
    mine.projectId = reg.body.projectId;
    refreshProjects();
  }
  /**
   * The server's project list may have changed: list it, swap a picked folder for its project once it is there, and
   * untick a workspace that is gone.
   */
  const refreshProjects = () => {
    for (const x of picked.filter((y) => y.projectId && store.state.projects.some((p) => p.id === y.projectId))) {
      picked = picked.filter((y) => y !== x);
      chosen = chosen.map((v) => (v === `path:${x.path}` ? x.projectId : v));
    }
    const was = main();
    chosen = [...new Set(chosen)].filter(listed);
    if (store.newDraft.workspaces) store.newDraft.workspaces = chosen.length ? [...chosen] : null;
    if (!chosen.length && !several() && store.state.projects[0]) chosen = [store.state.projects[0].id];
    if (detected && !listed(detected)) detected = '';
    project.set(shown(), projectOptions());
    if (main() !== was && main()) useWorkspaceChoice(main());
  };
  const envCount = el('span', { class: 'v' });
  const envLink = el('button', { type: 'button', class: 'chip', title: 'このプロジェクトの環境変数', 'aria-label': '環境変数' }, icon('key', 's'), envCount);
  envLink.addEventListener('click', () => main() && go(`#/env/${main()}`));

  // Who answers: one chip for the agent, its model and how hard it thinks (ai-picker.js). Each agent remembers the
  // model last used with it; the first time, it is the agent's recommended model at a middle effort.
  // Each workspace (project) also remembers the agent, model and effort last used in it; choosing it again restores them.
  const fromWs = wsChoice(main());
  const firstProv = fromWs?.provider ?? (usableAgents().includes(recall('crProvider')) ? recall('crProvider') : usableAgents()[0]);
  const initial = fromWs ?? savedChoice(firstProv) ?? { provider: firstProv, model: '', effort: '' };
  let shownProv = firstProv;
  const ai = aiPicker({
    value: initial,
    recall: (prov) => stillValid(savedChoice(prov) ?? defaultChoice(prov), prov),
    onChange: (c) => {
      touched.ai = true;
      keepChoice(c);
      if (main()) keepWorkspaceChoice(main(), c);
      if (c.provider === shownProv) return;
      shownProv = c.provider;
      keep('crProvider', c.provider);
      syncForm();
    },
  });
  // Once the agent's models are known: a remembered model it no longer offers (or none yet) becomes its default.
  ensureModels(firstProv).then(() => {
    const now = ai.get();
    if (now.provider !== initial.provider || now.model !== initial.model || now.effort !== initial.effort) return; // changed meanwhile
    ai.set(fromWs || savedChoice(firstProv) ? stillValid(initial, firstProv) : defaultChoice(firstProv));
  });
  /** Switching workspace: bring back the AI last used there (nothing changes for a workspace with none saved). */
  function useWorkspaceChoice(v) {
    const c = wsChoice(v);
    if (!c) return;
    const apply = () => {
      ai.set(stillValid(c, c.provider));
      if (c.provider !== shownProv) {
        shownProv = c.provider;
        keep('crProvider', c.provider);
      }
      syncForm();
    };
    apply(); // at once, then again once the agent's model list is known (stillValid may then correct it)
    ensureModels(c.provider).then(() => { if (main() === v) apply(); });
  }
  const provider = { get: () => ai.get().provider };

  const approvalFor = (prov) => APPROVAL_OPTS.filter((o) => o.value !== 'edits' || prov === 'claude');
  // Approvals: start as the project's own setting (settings screen; a folder not yet a project: the agent's review),
  // can be switched for this one piece of work. A mode this agent does not offer becomes "ask every time".
  const approvalDefault = (prov) => approvalOf(store.state.projects.find((x) => x.id === main()), prov);
  let apFor = '';
  const approval = picker({
    ic: 'shield', label: '承認', value: approvalDefault(provider.get()), options: approvalFor(provider.get()), iconOnly: true,
    onChange: () => { touched.approval = true; syncForm(); },
  });
  const policy = picker({
    ic: 'eye', label: '確認するタイミング（Codex）', value: '',
    options: [{ value: '', label: 'Codexの設定どおり', short: '既定' }, { value: 'untrusted', label: 'コマンドを毎回確認する', short: '毎回' }, { value: 'on-request', label: '必要なときだけ確認する', short: '必要時' }],
  });
  // Worktree: starts as the project's own setting (settings screen), can be switched for this one piece of work.
  const wt = el('button', { type: 'button', class: 'chip', 'aria-pressed': 'true' }, icon('branch', 's'));
  let wtFor = '';
  const paintWt = () => {
    const on = wt.getAttribute('aria-pressed') === 'true';
    wt.title = on ? '専用の git worktree で作業する' : 'プロジェクトのフォルダで直接作業する';
    wt.setAttribute('aria-label', wt.title);
  };
  wt.addEventListener('click', () => { touched.worktree = true; wt.setAttribute('aria-pressed', String(wt.getAttribute('aria-pressed') !== 'true')); paintWt(); });

  const syncForm = () => {
    const prov = provider.get();
    const apDefault = approvalDefault(prov);
    // Until it is known where the request goes, so is how its agent may act: these follow the workspace.
    approval.node.hidden = wt.hidden = !main();
    if (apFor !== `${main()}|${prov}|${apDefault}`) { apFor = `${main()}|${prov}|${apDefault}`; approval.set(apDefault, approvalFor(prov)); }
    policy.node.hidden = !main() || prov !== 'codex' || approval.get() === 'auto';
    const p = store.state.projects.find((x) => x.id === main());
    // Name the workspaces in the box itself, so a request is not typed into the wrong one by mistake.
    const where = chosen.map(nameOf).filter(Boolean).join('・');
    prompt.placeholder = where ? `${where}で何をしますか？` : several() ? '何をしますか？' : 'ワークスペースを選びましょう';
    paintBox?.();
    envLink.hidden = !p;
    envCount.textContent = p?.envCount ? String(p.envCount) : '';
    const wtDefault = p?.useWorktree === true;
    if (wtFor !== `${main()}|${wtDefault}`) { wtFor = `${main()}|${wtDefault}`; wt.setAttribute('aria-pressed', String(wtDefault)); paintWt(); }
    const out = store.state.auth[prov].loggedIn === false;
    start.disabled = out;
    const sig = `${prov}|${JSON.stringify(store.state.auth[prov])}`;
    if (authSlot.dataset.sig !== sig) { authSlot.dataset.sig = sig; put(authSlot, out && loginNotice(prov)); }
  };
  // Voice for the hand on the mouse: what is said is written into this box while it is said (ui/dictate.js). (Holding
  // Space, or the home screen's sphere, is the other way to speak: there the workspace and the AI are chosen too.)
  const speak = dictateChip('new', prompt);
  const card = el('div', { class: 'composer' });
  let paintBox = null;
  const att = attachments('new', prompt, card, (m) => { err.textContent = m; });
  // Without words the choices but the AI are away, unless one was made by hand, or there is no workspace yet to choose from.
  paintBox = quietBox(card, { add: att.button, text: prompt, pinned: ai.node, mic: speak, send: start, bar: [project.node, envLink, approval.node, policy.node, wt],
    wanted: () => att.count() > 0 || !store.state.projects.length || (several() && chosen.length > 0) });
  new MutationObserver(() => paintBox()).observe(att.tray, { childList: true });
  // What floats just above the box: work on its way to starting, and what was just started.
  const deps = departuresBox();
  const form = el('form', { class: 'new' }, authSlot, err, el('div', { class: 'over-box' }, deps.node, sentNote), el('div', { class: 'above-box' }, att.tray), el('div', { class: 'dock' }, card));
  prompt.addEventListener('keydown', (e) => { if (isSendKey(e)) { e.preventDefault(); form.requestSubmit(); } });
  // Sending shows at once: the box empties, the work rises to its orbit, and this screen stays ready for
  // the next request. If it cannot be sent, the text comes back into the box.
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (start.disabled) return;
    if (!att.ready()) return void (err.textContent = '添付の保存が終わるまでお待ちください');
    if (!prompt.value.trim()) return void (err.textContent = '頼むことを書いてください');
    if (!chosen.length && !several()) return void (err.textContent = 'ワークスペースを選んでください');
    err.textContent = '';
    if (!chosen.length) {
      // The AI in view is the one it starts with, wherever it goes. (Until its models are known, none is really in view.)
      const draft = { text: prompt.value, suffix: att.suffix(), codexPolicy: policy.get(), ...(touched.ai || modelsOf(provider.get())?.status === 'ready' ? { ai: ai.get() } : {}), ...(touched.approval ? { approvalMode: approval.get() } : {}), ...(touched.worktree ? { worktree: wt.getAttribute('aria-pressed') === 'true' } : {}) };
      prompt.value = ''; autoGrow(prompt); att.clear();
      afresh();
      void depart(draft);
      return void prompt.focus();
    }
    startWork({
      text: prompt.value,
      suffix: att.suffix(),
      provider: provider.get(),
      model: ai.get().model,
      effort: ai.get().effort,
      approvalMode: approval.get(),
      worktree: wt.getAttribute('aria-pressed') === 'true',
      codexPolicy: policy.get(),
      workspaces: [...chosen],
      projectName: chosen.map(nameOf).filter(Boolean).join('・'),
    }, {
      // On screen from this instant: empty the box and stay ready for the next request.
      onQueued: () => { prompt.value = ''; autoGrow(prompt); att.clear(); afresh(); },
      afterQueued: () => prompt.focus(),
      onProject: (projectId, extra) => keepWorkspaces(projectId, extra),
      onFail: (message, text) => {
        // The screen may have been rebuilt since (another screen was opened and closed): use whatever box is there now.
        const box = route().view === 'inbox' ? document.querySelector('form.new textarea') : null;
        if (box) {
          if (!box.value.trim()) { box.value = text; autoGrow(box); }
          const line = document.querySelector('form.new .err');
          if (line) line.textContent = message;
        } else store.newDraft.error = message;
      },
    });
  });
  // Shown for SENT_MS. The title is cut to whatever fits on one line at the current width (CSS ellipsis), so the
  // note never wraps; "を始めました" and "開く" always stay whole.
  const SENT_MS = 3000;
  const paintSent = () => {
    const x = store.newDraft.sent && Date.now() - store.newDraft.sent.at < SENT_MS - 100 ? store.newDraft.sent : null;
    if (sentNote.dataset.id === (x?.id ?? '')) return;
    sentNote.dataset.id = x?.id ?? '';
    clearTimeout(sentNote.leave);
    sentNote.classList.remove('leaving');
    // Going away plays the coming-in backwards, then the note is emptied.
    if (!x) {
      if (!sentNote.firstChild) return;
      sentNote.classList.add('leaving');
      sentNote.leave = setTimeout(() => { sentNote.classList.remove('leaving'); put(sentNote, null); }, 180);
      return;
    }
    if (sentNote.firstChild) { sentNote.style.animation = 'none'; void sentNote.offsetWidth; sentNote.style.animation = ''; } // a newer one comes in afresh
    put(sentNote, [
      icon('check', 's green'),
      el('span', { class: 'what' }, x.where && el('b', {}, x.where), x.where ? 'で「' : '「', el('span', { class: 'cut', title: x.title }, x.title), '」を始めました'),
      el('button', { type: 'button', class: 'quiet', onclick: () => go(`#/s/${x.id}`) }, '開く'),
      el('button', { type: 'button', class: 'quiet ib', title: '閉じる', 'aria-label': '閉じる', onclick: () => {
        if (store.newDraft.sent === x) store.newDraft.sent = null;
        paintSent();
      } }, icon('x', 's')),
    ]);
    setTimeout(() => { if (ui.view?.key === 'inbox') ui.view.update(route()); }, Math.max(0, SENT_MS - (Date.now() - x.at)));
  };

  syncForm();
  autoGrow(prompt);
  paintSent();
  readSoon(0);
  return {
    node: form,
    focus() { prompt.focus(); autoGrow(prompt); },
    update() {
      deps.update();
      // Words of work that did not start come back to the box, with what is in it.
      if (store.newDraft.back !== null) {
        prompt.value = store.newDraft.prompt = store.newDraft.back;
        store.newDraft.back = null;
        autoGrow(prompt);
        readSoon(0);
      }
      if (store.newDraft.error) { err.textContent = store.newDraft.error; store.newDraft.error = ''; }
      // Words handed over from voice input, to be corrected by hand: they never replace something already written.
      if (store.newDraft.fill !== null) {
        if (!prompt.value.trim()) { prompt.value = store.newDraft.prompt = store.newDraft.fill; autoGrow(prompt); readSoon(0); }
        store.newDraft.fill = null;
      }
      // An agent just turned off in 設定 → 使うAI is not left chosen.
      const now = ai.get();
      const ok = usableChoice(now, (prov) => savedChoice(prov) ?? defaultChoice(prov));
      if (ok !== now) { ai.set(ok); shownProv = ok.provider; }
      refreshProjects(); syncForm(); paintSent();
    },
  };
}
