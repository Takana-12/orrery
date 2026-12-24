// Where the pages stand: laid on each other like the apps of an iPhone (p = 0), or one of them over the whole screen with
// the others beside it (p = 1). No DOM; all in px of the screen, from its top left corner.

/** A page in the overview is this much of its size; less where there is no room for it. */
const SMALL = 0.7;
/** Between two pages that are turned. */
export const GAP = 24;
/** How much of the next page's edge is seen at the right, of the width of the screen. */
const PEEK = 0.065;
/** Behind the one in front they lie closer and closer to the left edge. */
const FAR = 0.06;
const EDGE = 0.001;
const PULL = 1.2;
/** Each one further back is this much smaller, down to the third. */
const LESS = 0.0234;

/**
 * W, H: the screen, as far as it is ours: it begins below the clock of the phone. top, bottom: between these the cards may stand.
 * over: so far a page goes on above that, behind the clock. A card is the whole of the phone, and grows to the whole of it: its
 * upper edge, with the round corners, goes out of sight there, and does not come to stand where our part of the screen begins.
 */
export function roomOf({ W, H, top, bottom, over = 0 }) {
  const tall = H + over;
  const k = Math.max(0.3, Math.min(SMALL, (bottom - top) / tall));
  const [w, h] = [W * k, tall * k];
  const x = (W - w) / 2;
  const step = W * (1 - PEEK) - x;
  const far = FAR * W;
  const near = x - far - EDGE * W;
  // As fast on the left of the middle as on the right of it: a card that is drawn through does not stumble.
  const bend = (step - PULL * far) / near;
  return { W, H, over, tall, k, w, h, x, y: top + (bottom - top - h) / 2, step, left: (d) => near * Math.exp(bend * d) + far * Math.exp(PULL * d) + EDGE * W };
}

const mix = (a, b, p) => a + (b - a) * p;
const part = (x) => Math.min(1, Math.max(0, x));

/**
 * The page that lies `d` places right of the one in front (below 0: behind it), as a card and as a page and between.
 *   x, y, k    its top left corner and its size
 *   shade      how dark it lies under the others
 *   lamp, name how much is seen of its mark and of its name above it
 */
export function seat(room, d, p) {
  const q = Math.min(1, p); // pulled further than a card it goes on getting smaller; never larger than the screen
  const back = Math.max(0, -d);
  const k = room.k * (1 - LESS * Math.min(3, back));
  const x = d > 0 ? room.x + room.step * d : room.left(d);
  const y = room.y + (room.h - room.tall * k) / 2;
  const there = part(1 - q * 3);
  return {
    x: mix(x, d * (room.W + GAP), q),
    y: mix(y, -room.over, q),
    k: mix(k, 1, q),
    shade: 0.42 * (1 - Math.exp(-0.74 * back)) * part(1 - q),
    lamp: part(back < 1 ? 1 - 0.4 * back : 0.6 - 0.8 * (back - 1)) * there,
    name: part(1 - back * 2.2) * there,
  };
}

/**
 * Whether anything of it can be seen there, or will be as soon as a finger moves them: the pages beside the one that is read lie
 * ready. Further back than the third, a card is covered by those before it.
 */
export function seen(room, d, p) {
  if (d <= -3.5 || d > 1.3) return false;
  const { x, k } = seat(room, d, p);
  const near = GAP + 6;
  return x < room.W + near && x + room.W * k > -near;
}

/** How far the finger goes for one page: over the cards, or over the whole width where they are pages. */
export const stepAt = (room, p) => mix(room.step, room.W + GAP, part(p));
/** How far the lower edge of the page goes up while it becomes a card: the finger that pushes it stays on it. */
export const reachOf = (room) => room.H - (room.y + room.h);
