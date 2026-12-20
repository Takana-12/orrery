// The microphone chip of a text box: press it (or Ctrl+Shift+Space in the box) and what is said is written into the
// box while it is said (logic/dictation.js). Pressed again, or Esc in the box, or the box left or typed into, it stops.
import { dictationKey, dictationLevel, endDictation, toggleDictation } from '../logic/dictation.js';
import { el } from './dom.js';
import { icon } from './icons.js';

/**
 * The chip for text box `box`. `key` names the box among all boxes ('new', 's:<id>'); `label` is what speaking into
 * it does ("音声で入力").
 */
export function dictateChip(key, box, label = 'この欄に音声で入力 (Ctrl+Shift+Space)') {
  const chip = el('button', { type: 'button', class: 'quiet ib dictate', 'aria-pressed': 'false' }, icon('mic'));
  let frame = 0;
  /** Where this left the cursor: it follows the words only while the human has not put it elsewhere. */
  let caretAt = -1;
  const name = (on) => {
    const text = on ? '音声入力を終える (Esc)' : label;
    chip.title = text;
    chip.setAttribute('aria-label', text);
  };
  name(false);
  // The ring around the chip follows the voice, so it is plain that the microphone hears.
  const follow = () => {
    if (!chip.isConnected || dictationKey() !== key) return void (frame = 0);
    chip.style.setProperty('--lv', dictationLevel().toFixed(2));
    frame = requestAnimationFrame(follow);
  };
  const sink = {
    read: () => ({ value: box.value, start: box.selectionStart ?? box.value.length, end: box.selectionEnd ?? box.value.length }),
    write(value, caret) {
      const [start, end] = [box.selectionStart, box.selectionEnd];
      // The cursor follows the words, unless the human has put it (or a selection) somewhere of their own.
      const follows = caretAt < 0 || (start === caretAt && end === caretAt);
      box.value = value;
      // Only where the box has the keyboard: a cursor set elsewhere would pull the focus along in some browsers.
      if (document.activeElement === box) {
        if (follows) box.setSelectionRange(caret, caret);
        else box.setSelectionRange(Math.min(start, value.length), Math.min(end, value.length));
      }
      if (follows) caretAt = caret;
      // The page keeps what is written in a box by its `input` (drafts, the box's height): told as typing is.
      box.dispatchEvent(new Event('input', { bubbles: true }));
      // Words added at the end of a long text stay in view.
      if (follows && caret === value.length) box.scrollTop = box.scrollHeight;
    },
    alive: () => box.isConnected,
    state(on, live, settling) {
      chip.setAttribute('aria-pressed', String(on));
      chip.classList.toggle('live', on && live);
      // What was said is being written out once more by the recogniser chosen in settings: the chip breathes until it is in.
      chip.classList.toggle('settling', !on && !!settling);
      if (on && !live) caretAt = -1;
      name(on);
      if (on && !frame) frame = requestAnimationFrame(follow);
      if (!on) chip.style.removeProperty('--lv');
    },
  };
  chip.addEventListener('click', () => {
    // The cursor shows where the words will go, and the send key works while speaking.
    if (dictationKey() !== key) box.focus({ preventScroll: true });
    toggleDictation(key, sink);
  });
  const mine = () => dictationKey() === key;
  // Typing by hand takes the box back (what dictation writes is not `isTrusted`).
  box.addEventListener('input', (e) => { if (e.isTrusted && mine()) endDictation(); });
  box.addEventListener('keydown', (e) => {
    // From the keyboard, without leaving the box: Ctrl+Shift+Space starts and stops it.
    if (e.code === 'Space' && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) toggleDictation(key, sink);
      return;
    }
    if (e.key !== 'Escape' || !mine()) return;
    e.preventDefault();
    e.stopPropagation();
    endDictation();
  });
  // Leaving the box ends it, as leaving ends typing. (Another window coming forward is not leaving the box.)
  box.addEventListener('focusout', () => {
    setTimeout(() => {
      const a = document.activeElement;
      if (mine() && document.hasFocus() && a !== box && a !== chip) endDictation();
    });
  });
  return chip;
}
