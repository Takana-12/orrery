// The box one writes in, at rest: a + , the line to write on, and a microphone. The send button and the choices that go
// with a request (where, which AI, how hard it thinks ...) come up under it once there is something to send.
import { el } from './dom.js';

/**
 * Lay out `card`. `pinned`: the one choice that is always there, beside the microphone. `bar`: the others, in order. `wanted()`: also keep them up without words (a file attached, a choice
 * made by hand). Returns paint(), to be called when what `wanted` looks at may have changed.
 */
export function quietBox(card, { add, text, pinned = null, mic, send, bar, wanted = () => false }) {
  card.classList.add('quiet-box');
  text.rows = 1;
  card.append(add, text, ...(pinned ? [pinned] : []), mic, send, el('div', { class: 'bar one-line' }, bar));
  const paint = () => card.classList.toggle('writing', !!text.value.trim() || wanted());
  text.addEventListener('input', paint);
  paint();
  return paint;
}
