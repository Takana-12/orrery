// The sun: one sphere for the whole app. On home it is the large one in the middle, on every other screen the small one
// in the corner. It is the same element (and the same drawing) in both places: the screens hold it in turn, so between
// them it only moves and changes size, its light with it, and nothing is ever swapped for a look-alike.
import { voiceOrb } from './voice-orb.js';

export const sun = voiceOrb({ orbits: false });

const TRAVEL_MS = 640;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let flight = null;

/** Put the sun into `place` (before `next`, or last). It is drawn there at once; sunTravels makes the way there visible. */
export function holdSun(place, next = null) {
  if (sun.node.parentNode === place) return;
  sun.hover(false); // the pointer was on the place it leaves
  place.insertBefore(sun.node, next);
}

/**
 * Note where the sun is before the screen changes (also half-way through an earlier trip). The function returned,
 * called once the new screen is laid out, lets it glide from there to its new place. Null when nothing is to move.
 */
export function sunTravels() {
  if (reduced.matches || !sun.node.isConnected) return null;
  const from = sun.node.getBoundingClientRect();
  if (!from.width) return null;
  return () => {
    flight?.cancel();
    const to = sun.node.getBoundingClientRect();
    if (!to.width) return;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    flight = sun.node.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width})` }, { transform: 'translate(0, 0) scale(1)' }],
      { duration: TRAVEL_MS, easing: 'cubic-bezier(.3, .1, .15, 1)' });
  };
}

// The theme changes its colours wherever it is, moving or still.
new MutationObserver(() => sun.recolour()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => sun.recolour());
