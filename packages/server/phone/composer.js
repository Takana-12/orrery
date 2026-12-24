// The box to write in, the same on every screen, and as wide as that. While nothing is written it is one line: files at its left
// end, one button at its right, the words between. Taken up (`wide`), it gives the words its whole width, over a line with all
// that is pressed; that stays where it was. With something to send the button sends; with nothing it is what the screen gives
// (stop, done). Files still on their way do not hold the human up: sending is remembered and happens when they have arrived.
import { ctx, kept } from '/context.js';
import { el, fill, icon, iconButton, keepsKeyboard, sync } from '/dom.js';
import { reshape } from '/glass.js';
import { afterPress, cursorSeen, write } from '/stage.js';

/** After the button turned into another one, a tap meant for the one before does nothing. */
const SETTLE_MS = 500;

/** Files arrived (or one of them cannot): send what was waiting for them, on whatever screen the human is now. */
export function sendWaiting() {
  for (const [box, deliver] of [...ctx.later]) {
    if (ctx.uploads.going(box)) continue;
    ctx.later.delete(box);
    deliver(ctx.uploads.of(box).find((f) => f.state === 'failed'));
  }
}

/**
 * box: what the words and files are kept under. onSend({ text, files, items, lost }): answers false when it cannot go yet.
 * (items: the files with their names. lost: it is to wait for the human instead, and why: outbox.js)
 * idle(): { icon, label, act, busy?, cls? } or null, for the button while there is nothing to send.
 * onEdit(text): the words changed.
 * before(): asked when 送る is pressed; false: something has to be settled first, then submit() is called again.
 * left, beside: what else is pressed in it, at its left end and beside the files.
 * wide(): whether the words have a line of their own; else that is when they are written, and as long as there are any.
 */
export function composer({ box, placeholder, onSend, idle = () => null, onEdit = () => {}, before = () => true, left = null, beside = null, wide = null }) {
  const text = el('textarea', { rows: 1, placeholder, 'aria-label': placeholder, value: kept.get(box), enterkeyhint: 'enter' });
  const input = el('input', { type: 'file', multiple: true, hidden: true });
  const add = iconButton('plus', '写真やファイルを添付', () => input.click(), 'add');
  const right = el('button', { type: 'button', class: 'ib act' });
  const tray = el('div', { class: 'tray', hidden: true });
  const said = el('div', { class: 'note glass still', role: 'status', hidden: true }, '添付が届いたら送ります');
  const waits = () => ctx.later.has(box);
  let role = null;
  let roleAt = 0;

  const files = () => ctx.uploads.of(box);
  const filled = () => !!text.value.trim() || files().some((f) => f.state !== 'failed');
  const take = (list) => {
    for (const f of list) ctx.uploads.add(box, f, f.type.startsWith('image/') ? URL.createObjectURL(f) : null);
  };
  const submit = () => {
    if (waits()) return void (ctx.later.delete(box), update());
    if (!filled() || !before()) return void update();
    if (ctx.uploads.going(box)) return void (ctx.later.set(box, deliver), update());
    deliver();
    text.blur();
  };
  // Also called when this box is no longer on the screen: it goes by what is kept, not by what is shown.
  const deliver = (failed = null) => {
    // A file that cannot go is not left out silently: it is seen at the box, or else the whole message is told not to have gone.
    if (failed && tray.offsetParent) return update();
    const items = files().filter((f) => f.state === 'ready').map(({ id, name, file }) => ({ id, name, file }));
    if (onSend({ text: kept.get(box).trim(), files: items.map((f) => f.file), items, lost: failed && `${failed.name}：${failed.error}` }) === false) return update();
    for (const f of files()) if (f.thumb) URL.revokeObjectURL(f.thumb);
    kept.set(box, '');
    ctx.uploads.take(box);
    onEdit('');
    update();
  };
  input.addEventListener('change', () => { take([...input.files]); input.value = ''; });
  text.addEventListener('input', () => { kept.set(box, text.value); onEdit(text.value); update(); });
  // Given room when it is taken up, not with the first letter: that would move everything once more. Put down, it is a line again
  // once the press that did it has done its work.
  text.addEventListener('focus', () => shape());
  text.addEventListener('blur', () => afterPress(shape));
  text.addEventListener('paste', (e) => {
    const got = [...(e.clipboardData?.files ?? [])];
    if (!got.length || e.clipboardData.getData('text/plain')) return;
    e.preventDefault();
    take(got);
  });
  text.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
    e.preventDefault();
    submit();
  });
  for (const b of [right, add]) keepsKeyboard(b, text);
  let act = () => {};
  right.addEventListener('click', () => performance.now() - roleAt > SETTLE_MS && act());

  const chip = (f) => el('span', { class: `file glass still ${f.state}`, title: f.error ?? f.name },
    f.thumb ? el('img', { src: f.thumb, alt: '' }) : icon('file'),
    el('span', { class: 'name-of' }, f.state === 'failed' ? `${f.name}：${f.error}` : f.name),
    f.state === 'going' && el('progress', { max: 1, value: f.share, 'aria-label': `${f.name} を送っています` }),
    keepsKeyboard(el('button', { type: 'button', class: 'ib', 'aria-label': `${f.name} を外す`, onclick: () => { if (f.thumb) URL.revokeObjectURL(f.thumb); ctx.uploads.drop(box, f.id); } }, icon('x')), text));

  /** More is written than is seen: only then a finger scrolls in it (phone.css). */
  const long = () => text.classList.toggle('long', text.scrollHeight > text.clientHeight + 1);
  new ResizeObserver(() => (long(), cursorSeen(text))).observe(text);
  text.addEventListener('input', long); // once it is as high as it gets, more words do not make it larger

  const field = el('div', { class: 'field glass' }, left, add, input, text, beside, right);
  // Between what is pressed, the box itself takes the words, too.
  keepsKeyboard(field, text).addEventListener('click', (e) => e.target === field && !text.hidden && document.activeElement !== text && write(text));
  const taken = wide ?? (() => document.activeElement === text || !!text.value);
  function shape() {
    if (field.classList.contains('wide') !== taken()) reshape(field, () => { field.classList.toggle('wide'); long(); });
  }

  function update() {
    // Sent or put back while another screen was shown.
    if (text.value !== kept.get(box)) (text.value = kept.get(box)), long();
    tray.hidden = !files().length;
    sync(tray, files(), (f) => f.id, (f) => `${f.state}|${f.name}|${Math.round(f.share * 20)}`, chip);
    const armed = waits();
    said.hidden = !armed;
    const has = filled();
    const b = has ? { icon: armed ? 'running' : 'send', label: armed ? '送るのをやめる' : '送る', act: submit, cls: `go${armed ? ' spin' : ''}` } : idle();
    const next = b ? `${b.icon}|${b.label}|${!!b.busy}|${b.cls ?? ''}` : '';
    if (role !== next) {
      if (role !== null && role.split('|')[0] !== next.split('|')[0] && !has) roleAt = performance.now();
      if (has) roleAt = 0;
      role = next;
      right.hidden = !b;
      if (b) {
        right.className = `ib act ${b.cls ?? ''}`;
        right.setAttribute('aria-label', b.label);
        right.title = b.label;
        right.disabled = !!b.busy;
        fill(right, icon(b.icon));
      }
    }
    act = b?.act ?? (() => {});
    if (!wide) shape();
  }
  update();
  /** What was pressed to get here does not press the button that comes to the same place. */
  const calm = () => { roleAt = performance.now(); };
  return { above: [said, tray], field, add, text, update, filled, submit, waits, calm };
}
