// The AI chip: one control for who answers. Its menu lists the agents the human uses (設定 → 使うAI); pointing at one opens its
// models right beside it, and pointing at a model offers its effort beside that. The effort at the foot of the
// agents' column remains available too. Used by new work, the side chats and the settings.
import { defaultChoice, ensureModels, findModel, modelsOf, renewModels, stillValid, usableAgents, withModel } from '../logic/ai.js';
import { el, put } from './dom.js';
import { effortGauge, effortWord } from './effort-gauge.js';
import { icon } from './icons.js';
import { menuItem, openMenu } from './menu.js';
import { PROVIDER } from './vocabulary.js';

/** The widest a panel beside the menu gets (.ai-flyout in app.css). */
const FLYOUT_W = 300;
const same = (a, b) => a.provider === b.provider && a.model === b.model && a.effort === b.effort;

/**
 * value: { provider, model, effort }. recall(provider): what picking an agent itself (not one of its models) chooses,
 * e.g. the model last used with it. onChange(choice) after every change made here.
 * Returns { node, get(), set(choice) } (set does not call onChange).
 */
export function aiPicker({ value, onChange, recall = (p) => defaultChoice(p), label = 'AIとモデル' }) {
  let choice = { ...value };
  const slot = el('span', { class: 'ic' });
  const name = el('span', { class: 'v' });
  const gauge = el('span', { class: 'fx-mini' });
  const node = el('button', { type: 'button', class: 'chip ai-chip', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, slot, name, gauge, icon('down', 'caret'));
  const modelWord = (c) => (c.model ? findModel(c.provider, c.model)?.label ?? c.model : '既定');

  const paint = () => {
    const levels = findModel(choice.provider, choice.model)?.efforts ?? [];
    const at = levels.indexOf(choice.effort);
    put(slot, icon(choice.provider, 's'));
    name.textContent = modelWord(choice);
    put(gauge, levels.map((_, i) => el('i', { class: i <= at ? 'on' : '' })));
    gauge.hidden = !levels.length;
    node.title = `${label}: ${PROVIDER[choice.provider]}・${modelWord(choice)}${at >= 0 ? `・思考量 ${effortWord(choice.effort)}` : ''}`;
    node.setAttribute('aria-label', node.title);
  };
  const commit = (next) => {
    const changed = !same(next, choice);
    choice = { ...next };
    paint();
    if (changed) onChange?.({ ...choice });
  };

  // ---- the menu: agents on the left, the pointed agent's models beside it ----
  let menu = null;
  let subFor = null;
  let effortFor = null;
  const dismiss = (panel) => {
    if (!panel) return;
    panel.classList.add('leaving');
    panel.inert = true;
    panel.setAttribute('aria-hidden', 'true');
    setTimeout(() => panel.remove(), 200);
  };
  const closeEffort = () => {
    dismiss(menu?.querySelector('.ai-efforts:not(.leaving)'));
    for (const r of menu?.querySelectorAll('.ai-model') ?? []) r.setAttribute('aria-expanded', 'false');
    effortFor = null;
  };
  const closeSub = () => {
    closeEffort();
    dismiss(menu?.querySelector('.ai-sub:not(.leaving)'));
    for (const r of menu?.querySelectorAll('.ai-agent') ?? []) r.setAttribute('aria-expanded', 'false');
    subFor = null;
  };
  /** Flyouts are siblings: scrolling the models must not clip the effort gauge. */
  const beside = (panel, parent, row, preferLeft = false) => {
    const mb = menu.getBoundingClientRect();
    const pb = parent.getBoundingClientRect();
    const rb = row.getBoundingClientRect();
    const width = panel.offsetWidth;
    const right = pb.right + 4;
    const left = pb.left - width - 4;
    const toLeft = preferLeft ? left >= 8 || right + width > innerWidth - 8 : right + width > innerWidth - 8 && left >= 8;
    panel.classList.toggle('left', toLeft);
    panel.style.left = `${Math.max(8, Math.min(toLeft ? left : right, innerWidth - width - 8)) - mb.left}px`;
    panel.style.top = `${Math.max(8, Math.min(rb.top - 6, innerHeight - panel.offsetHeight - 8)) - mb.top}px`;
  };
  const openEffort = (p, model, row, close, focus = false) => {
    if (!menu || !model.efforts?.length) return;
    if (effortFor !== model.id) {
      closeEffort();
      effortFor = model.id;
      row.setAttribute('aria-expanded', 'true');
      const next = withModel(choice, p, model);
      const panel = el('div', { class: 'ai-flyout ai-efforts', role: 'group', 'aria-label': `${model.label} の思考量` },
        effortGauge({ levels: model.efforts, value: next.effort, title: `思考量（${model.label}）`,
          onChange: (effort) => { commit({ ...next, effort }); close(); } }));
      panel.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft') return;
        // Left from the first bar returns to the model; other bars keep the shared arrow-key behavior.
        if (document.activeElement !== panel.querySelector('.fx-bar')) return;
        e.preventDefault();
        e.stopPropagation();
        row.focus();
        closeEffort();
      });
      menu.append(panel);
      const sub = row.closest('.ai-sub');
      beside(panel, sub, row, sub.classList.contains('left'));
    }
    if (focus) menu.querySelector('.ai-efforts:not(.leaving) .fx-bar[tabindex="0"]')?.focus();
  };
  /** Show `p`'s models beside its row. focus: put the keyboard in the list. */
  const openSub = (p, close, focus = false) => {
    if (!menu) return;
    const row = menu.querySelector(`.ai-agent[data-agent="${p}"]`);
    if (!row) return;
    closeSub();
    subFor = p;
    for (const r of menu.querySelectorAll('.ai-agent')) r.setAttribute('aria-expanded', String(r === row));
    const entry = modelsOf(p);
    const pick = (next) => { commit(next); close(); };
    const sub = el('div', { class: 'ai-flyout ai-sub', role: 'menu', 'aria-label': `${PROVIDER[p]} のモデル` },
      !entry || entry.status === 'loading'
        ? el('div', { class: 'ai-note' }, icon('running', 's spin'), '読み込んでいます…')
        : entry.status === 'failed'
          ? el('div', { class: 'ai-note' }, icon('error', 's'), 'モデルの一覧を取得できませんでした')
          : entry.models.map((m) => {
            const item = menuItem({ label: m.label, title: m.description ?? null, checked: choice.provider === p && choice.model === m.id, onpick: () => pick(withModel(choice, p, m)) });
            item.classList.add('ai-model');
            item.dataset.model = m.id;
            if (m.efforts?.length) {
              item.setAttribute('aria-haspopup', 'menu');
              item.setAttribute('aria-expanded', 'false');
              item.append(icon('next', 's dim'));
              item.addEventListener('mouseenter', () => openEffort(p, m, item, close));
              item.addEventListener('keydown', (e) => {
                if (e.key !== 'ArrowRight') return;
                e.preventDefault();
                e.stopPropagation();
                openEffort(p, m, item, close, true);
              });
            } else item.addEventListener('mouseenter', closeEffort);
            item.addEventListener('focus', () => { if (effortFor !== m.id) closeEffort(); });
            return item;
          }),
      el('hr', {}),
      menuItem({ ic: 'sliders', label: '既定', title: `${PROVIDER[p]} 側の設定のモデルと思考量を使う`, checked: choice.provider === p && choice.model === '', onpick: () => pick({ provider: p, model: '', effort: '' }) }));
    sub.addEventListener('keydown', (e) => {
      const items = [...sub.querySelectorAll('.menu-item')];
      const at = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      } else if (e.key === 'ArrowLeft') {
        row.focus();
        closeSub();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
    sub.addEventListener('scroll', closeEffort);
    sub.lastChild.addEventListener('mouseenter', closeEffort);
    sub.lastChild.addEventListener('focus', closeEffort);
    menu.append(sub);
    // The effort opens on the far side of the models: both go where there is room for the two of them, so that it never
    // comes to lie over the agents.
    const mb = menu.getBoundingClientRect();
    const both = sub.offsetWidth + FLYOUT_W + 8;
    beside(sub, menu, row, mb.right + both > innerWidth - 8 && mb.left - both >= 8);
    if (focus) (sub.querySelector('.menu-item[aria-checked=true]') ?? sub.querySelector('.menu-item'))?.focus();
  };

  const fill = ({ close, repaint, menu: m }) => {
    menu = m;
    subFor = null;
    effortFor = null;
    const levels = findModel(choice.provider, choice.model)?.efforts ?? [];
    // Only the subscriptions the human uses (設定 → 使うAI).
    const agents = usableAgents().map((p) => {
      const row = el('button', { type: 'button', class: 'menu-item ai-agent', role: 'menuitemradio', 'aria-checked': String(choice.provider === p), 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-agent': p,
        title: `${PROVIDER[p]}（右のメニューでモデルを選ぶ）`,
        // The agent itself: the model last used with it.
        onclick: () => { commit(stillValid(recall(p), p)); close(); } },
        icon(p, 's dim'),
        el('span', { class: 'tx' }, el('span', {}, PROVIDER[p]), choice.provider === p && el('span', { class: 'sub plain' }, modelWord(choice))),
        icon('next', 's dim'));
      row.addEventListener('mouseenter', () => { if (subFor !== p) openSub(p, close); });
      row.addEventListener('focus', () => { if (subFor && subFor !== p) closeSub(); });
      row.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight') return;
        e.preventDefault();
        e.stopPropagation();
        openSub(p, close, true);
      });
      return row;
    });
    return [
      el('div', { class: 'ai-col' }, agents),
      levels.length > 0 && [
        el('hr', {}),
        effortGauge({ levels, value: choice.effort, title: `思考量（${modelWord(choice)}）`, onFocus: closeSub,
          onChange: (effort) => { commit({ ...choice, effort }); repaint('.fx-bar[aria-checked=true]'); } }),
      ],
    ];
  };

  node.addEventListener('click', () => {
    // Every listed agent's models are asked for now, so whichever is pointed at next is (usually) already there.
    for (const p of usableAgents()) {
      const asked = modelsOf(p)?.status === 'ready' ? renewModels(p) : ensureModels(p);
      asked.then((news) => {
        if (news === false) return; // the list on screen still stands
        paint();
        if (menu?.isConnected && subFor === p) {
          const focused = menu.querySelector('.ai-sub:not(.leaving)')?.contains(document.activeElement);
          openSub(p, () => menu?.hidePopover(), focused);
        }
      });
    }
    openMenu(node, fill, label, 'ai-menu');
  });
  ensureModels(choice.provider).then(paint);
  paint();
  return {
    node,
    get: () => ({ ...choice }),
    set: (next) => {
      if (same(next, choice)) return;
      choice = { ...next };
      paint();
    },
  };
}
