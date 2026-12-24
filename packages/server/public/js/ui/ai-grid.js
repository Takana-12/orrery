// The grid that says which model answers and how hard it thinks in one go: models down, efforts across. A press on a point
// chooses both; so does drawing the mark to it and letting go. The same part on the PC and on the phone, so it imports
// nothing: whoever shows it hands in what is offered, the words and the icons.

/** Let go this far outside, a drag chooses nothing. */
const AWAY = 40;
/** The chosen point is seen for this long before the grid goes; the press's own click has come by then too. */
const SEEN_MS = 140;
const CLICK_MS = 400;

const make = (tag, props, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v);
  n.append(...kids.filter((x) => x !== null && x !== undefined && x !== false));
  return n;
};
const same = (a, b) => a.group === b.group && a.model === b.model && a.effort === b.effort;

/**
 * columns: [{ id, word }], weakest first. groups: one per agent, [{ id, base, icon, title, note, rows }]
 *   base: the word for the agent's own setting (no model, no effort), at the head of its rows; null: not offered
 *   note: a node shown instead of rows; rows: [{ id, label, title, efforts }]
 * value: { group, model, effort }. keep(row, effort): the effort when only the model's name is pressed; null: names are
 * not pressed. onChange(value) at the choice, onDone() once it has been seen.
 * Returns { node, set(value), busy() }.
 */
export function aiGrid({ columns, groups, value, label, icon, keep, onChange, onDone }) {
  let chosen = { ...value };
  let held = null; // a press that is not over: { id, on: a name | null, at: the item it would choose | null }
  let lit = null; // what the mouse or the keyboard is at
  let upAt = -Infinity;
  let leaving = null;

  // ---- the parts ----
  const items = []; // everything that can be chosen: { node, row, col (-1: a name), value }
  const rows = []; // { node, name: item | null, cells: [item | null] }
  const heads = columns.map((c) => make('span', { class: 'ag-col' }, c.word));
  const mark = make('i', { class: 'ag-mark' });
  const node = make('div', { class: 'ag', role: 'radiogroup', 'aria-label': label });
  node.style.setProperty('--ag-n', Math.max(1, columns.length)); // not as an attribute: the page's CSP refuses those
  const choice = (row, col, props, val, ...kids) => {
    const item = { node: make('button', { type: 'button', role: 'radio', tabindex: '-1', ...props }, ...kids), row, col, value: val };
    items.push(item);
    return item;
  };
  groups.forEach((g, gi) => {
    const lead = { node: make('div', { class: `ag-row ag-base${gi ? ' ag-next' : ''}` }), name: null, cells: [] };
    if (g.base) {
      lead.name = choice(lead, -1, { class: 'ag-name', title: g.title, 'aria-label': g.title, 'data-group': g.id }, { group: g.id, model: '', effort: '' }, g.icon, make('span', {}, g.base), icon('check', 'ag-check'));
      lead.node.append(lead.name.node);
    } else lead.node.append(make('span', {}));
    if (!gi) lead.node.append(...heads);
    if (g.base || !gi) rows.push(lead);
    node.append(...(g.base || !gi ? [lead.node] : []));
    if (g.note) node.append(make('div', { class: 'ag-note' }, g.note));
    for (const r of g.rows) {
      const row = { node: make('div', { class: 'ag-row', 'data-model': r.id }), name: null, cells: [] };
      const words = make('span', {}, r.label);
      if (keep) {
        row.name = choice(row, -1, { class: 'ag-name', title: r.title, 'aria-label': r.label }, { group: g.id, model: r.id, effort: '' }, words, icon('check', 'ag-check'));
        row.name.of = r;
      }
      row.node.append(row.name?.node ?? make('span', { class: 'ag-name', title: r.title }, words));
      row.cells = columns.map((c, col) => {
        const has = r.efforts.includes(c.id);
        const item = has ? choice(row, col, { class: 'ag-cell', title: c.word, 'aria-label': `${r.label}・思考量 ${c.word}`, 'data-effort': c.id }, { group: g.id, model: r.id, effort: c.id }) : null;
        row.node.append(item?.node ?? make('span', { class: 'ag-gap' }));
        return item;
      });
      rows.push(row);
      node.append(row.node);
    }
  });
  node.append(mark);

  // ---- what is seen ----
  /** The item standing for a value: its point, or the model's name where no effort is said (or it has none like it). */
  const itemOf = (v) => {
    const row = items.filter((i) => i.value.group === v.group && i.value.model === v.model);
    return row.find((i) => i.col >= 0 && i.value.effort === v.effort) ?? row.find((i) => i.col < 0) ?? null;
  };
  const shown = () => (held ? held.at ?? itemOf(chosen) : itemOf(chosen));
  function paint() {
    const at = shown();
    const look = (held ? null : lit) ?? at;
    for (const i of items) {
      i.node.setAttribute('aria-checked', String(i === at));
      i.node.classList.toggle('lit', i === lit && !held);
      i.node.classList.toggle('under', !!at && i.row === at.row && i.col >= 0 && i.col < at.col);
    }
    const stop = lit ?? at ?? items[0];
    for (const i of items) i.node.tabIndex = i === stop ? 0 : -1;
    for (const r of rows) r.node.classList.toggle('on', !!look && r === look.row);
    heads.forEach((h, col) => h.classList.toggle('on', look?.col === col));
    node.classList.toggle('held', !!held);
    place();
  }
  function place() {
    const at = shown();
    const n = at && at.col >= 0 ? at.node : null;
    mark.classList.toggle('off', !n);
    if (n) mark.style.translate = `${n.offsetLeft + n.offsetWidth / 2}px ${n.offsetTop + n.offsetHeight / 2}px`;
  }
  // Placed when the grid first gets its size (and when that changes) without gliding there.
  new ResizeObserver(() => {
    mark.style.transition = 'none';
    place();
    void mark.offsetWidth;
    mark.style.transition = '';
  }).observe(node);

  // ---- choosing ----
  function commit(item) {
    const v = item.of ? { ...item.value, effort: keep(item.of, chosen.effort) } : item.value;
    const changed = !same(v, chosen);
    chosen = { ...v };
    paint();
    if (changed) onChange?.({ ...chosen });
    clearTimeout(leaving);
    leaving = setTimeout(() => onDone?.(), SEEN_MS);
  }
  const itemAt = (e) => items.find((i) => i.node === e.target.closest?.('button')) ?? null;
  /** The point nearest to where the finger is; null: outside. Only models: the agents' own settings are pressed. */
  function nearest(x, y) {
    const box = node.getBoundingClientRect();
    if (x < box.left - AWAY || x > box.right + AWAY || y < box.top - AWAY || y > box.bottom + AWAY) return null;
    let best = null;
    let least = Infinity;
    for (const r of rows) {
      if (r.node.classList.contains('ag-base')) continue;
      const b = r.node.getBoundingClientRect();
      const d = Math.abs(y - (b.top + b.height / 2));
      if (d < least) [best, least] = [r, d];
    }
    if (!best) return null;
    least = Infinity;
    let cell = null;
    for (const c of best.cells) {
      if (!c) continue;
      const b = c.node.getBoundingClientRect();
      const d = Math.abs(x - (b.left + b.width / 2));
      if (d < least) [cell, least] = [c, d];
    }
    return cell ?? best.name; // a model without efforts is chosen by its row
  }
  /** Is this over the points (not over the names or the head)? */
  const overPoints = (e) => {
    const row = rows.find((r) => r.node.contains(e.target));
    return !!row && !row.node.classList.contains('ag-base') && !e.target.closest('.ag-name');
  };
  const drop = () => {
    held = null;
    paint();
  };
  const hold = (e, on) => {
    clearTimeout(leaving);
    held = { id: e.pointerId, on, at: on ?? nearest(e.clientX, e.clientY) };
    lit = null;
    if (!on) node.setPointerCapture(e.pointerId);
    paint();
  };
  node.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    const name = itemAt(e);
    if (name?.col === -1) hold(e, name);
    else if (overPoints(e)) hold(e, null);
  });
  node.addEventListener('pointermove', (e) => {
    if (!held) {
      if (e.pointerType !== 'mouse') return;
      const at = itemAt(e) ?? (overPoints(e) ? nearest(e.clientX, e.clientY) : null);
      if (at !== lit) ((lit = at), paint());
      return;
    }
    if (e.pointerId !== held.id) return;
    if (held.on) {
      // From a name into the points: from there on it is drawn.
      const over = document.elementFromPoint(e.clientX, e.clientY);
      if (held.on.node.contains(over)) return held.at === held.on ? undefined : ((held.at = held.on), paint());
      if (e.clientX > held.on.node.getBoundingClientRect().right) return hold(e, null);
      held.at = null;
      return paint();
    }
    const at = nearest(e.clientX, e.clientY);
    if (at !== held.at) ((held.at = at), paint());
  });
  node.addEventListener('pointerup', (e) => {
    if (e.pointerId !== held?.id) return;
    const { at } = held;
    held = null;
    upAt = performance.now();
    if (at) commit(at);
    else paint();
  });
  node.addEventListener('lostpointercapture', (e) => e.target === node && e.pointerId === held?.id && drop());
  node.addEventListener('pointercancel', (e) => e.pointerId === held?.id && drop());
  node.addEventListener('pointerleave', (e) => {
    if (held?.on && e.pointerId === held.id) return drop(); // a name that was pressed and left
    if (lit && !held) ((lit = null), paint());
  });
  // The keyboard and screen readers. A click that a press just answered is that press.
  node.addEventListener('click', (e) => {
    const item = itemAt(e);
    if (item && performance.now() - upAt > CLICK_MS) commit(item);
  });
  node.addEventListener('focusin', (e) => {
    if (held || !e.target.matches(':focus-visible')) return;
    lit = itemAt(e);
    paint();
  });
  node.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && held) {
      // Only the drag is called off, not the menu around it.
      drop();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const at = itemAt(e);
    if (!at) return;
    const line = [at.row.name, ...at.row.cells].filter(Boolean);
    let to;
    if (e.key === 'ArrowLeft') to = line[line.indexOf(at) - 1];
    else if (e.key === 'ArrowRight') to = line[line.indexOf(at) + 1];
    else if (e.key === 'Home') to = line[0];
    else if (e.key === 'End') to = line.at(-1);
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const step = e.key === 'ArrowUp' ? -1 : 1;
      let i = rows.indexOf(at.row) + step;
      while (rows[i] && !rows[i].name && !rows[i].cells.some(Boolean)) i += step;
      const next = rows[i];
      // The same effort in the next row; where there is none, the nearest.
      if (next) to = at.col < 0 && next.name ? next.name : next.cells.filter(Boolean).sort((a, b) => Math.abs(a.col - at.col) - Math.abs(b.col - at.col))[0] ?? next.name;
    } else return;
    e.preventDefault();
    e.stopPropagation();
    if (!to) return;
    lit = to;
    paint();
    to.node.focus({ focusVisible: true });
  });

  paint();
  return {
    node,
    busy: () => !!held,
    set(v) {
      if (held || same(v, chosen)) return;
      chosen = { ...v };
      paint();
    },
  };
}
