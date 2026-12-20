// The one copy button: every screen that lets something be copied uses this, so it looks and answers the same everywhere.
import { copyText } from '../logic/actions.js';
import { el } from './dom.js';
import { icon } from './icons.js';

let audio = null;
/** A short, soft tick: the press is heard as well as seen. Silent where the page may not make sound yet. */
function tick() {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1320, t);
    osc.frequency.exponentialRampToValueAtTime(880, t + 0.06);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.05, t + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.1);
  } catch { /* no sound: the bounce and the check still answer */ }
}

/**
 * A button that copies what `text()` gives. It answers at the press: a bounce, a tick, and its icon turns to a check;
 * the check goes back to the copy icon after a moment, or at once with a notice if the clipboard refused.
 */
export function copyButton(text, label, cls = '') {
  const b = el('button', { type: 'button', class: `quiet ib copy ${cls}`.trim(), title: label, 'aria-label': label }, icon('copy', 's'));
  let timer = null;
  const reset = () => { b.replaceChildren(icon('copy', 's')); b.classList.remove('done'); };
  b.addEventListener('click', () => {
    b.replaceChildren(icon('check', 's'));
    b.classList.add('done');
    b.classList.remove('bounce');
    void b.offsetWidth; // restart the bounce on a second press
    b.classList.add('bounce');
    tick();
    clearTimeout(timer);
    timer = setTimeout(reset, 1200);
    copyText(text()).then((ok) => { if (!ok) { clearTimeout(timer); reset(); } });
  });
  b.addEventListener('animationend', () => b.classList.remove('bounce'));
  return b;
}
