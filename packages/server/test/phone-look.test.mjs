// How the phone's page looks, as far as numbers can say it: few kinds of round corners, glass only on what is pressed, and
// words that can be read on whatever lies behind the glass, by day and by night.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../phone/', import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), 'utf8');
const css = ['phone.css', 'glass.css', 'deck.css'].map(read).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

// ---- the values, as the browser would find them ----

/** What stands in the braces that open at `from`. */
function block(text, from) {
  let deep = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '{') deep++;
    if (text[i] === '}' && --deep === 0) return text.slice(from + 1, i);
  }
  return '';
}
const LIGHT = /@media \(prefers-color-scheme: light\) \{/g;
const light = [...css.matchAll(LIGHT)].map((m) => block(css, m.index + m[0].length - 1)).join('\n');
const night = (() => {
  let rest = css;
  for (let at; (at = rest.search(/@media|@supports/)) >= 0;) rest = rest.slice(0, at) + rest.slice(at + rest.slice(at).indexOf('{') + block(rest, at + rest.slice(at).indexOf('{')).length + 2);
  return rest;
})();
/** The custom properties said in `:root` blocks of `text`. */
const props = (text) => Object.fromEntries([...text.matchAll(/(?:^|[\s}]):root \{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/(--[\w-]+):\s*([^;]+)/g)].map((x) => [x[1], x[2].trim()])));
const themes = { night: props(night), day: { ...props(night), ...props(light) } };
/** The colours of the sky, with how far down they stand (0-1). */
const skyOf = (text) => {
  const stops = text.match(/#sky \{[^}]*linear-gradient\(([^;}]*)\)/)[1].split(/,\s*/);
  return stops.map((s, i) => { const [c, at] = s.split(' '); return [c, at ? parseFloat(at) / 100 : i / (stops.length - 1)]; });
};
const skies = { night: skyOf(night), day: skyOf(light) };

const split = (text) => { const out = ['']; let deep = 0; for (const c of text) { if (c === '(') deep++; if (c === ')') deep--; if (c === ',' && !deep) out.push(''); else out[out.length - 1] += c; } return out.map((x) => x.trim()); };
/** [r, g, b, a] of what the stylesheet says. */
function colour(says, vars) {
  const s = says.trim();
  if (s.startsWith('var(')) return colour(vars[s.slice(4, -1).split(',')[0].trim()], vars);
  if (s.startsWith('#')) {
    const h = s.length === 4 ? [...s.slice(1)].map((c) => c + c).join('') : s.slice(1);
    return [...[0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)), 1];
  }
  if (s.startsWith('rgb(')) {
    const [rgb, a = '1'] = s.slice(4, -1).split('/');
    return [...rgb.trim().split(/\s+/).map(Number), Number(a)];
  }
  const mix = s.match(/^color-mix\(in srgb, (.*)\)$/);
  assert.ok(mix, `a colour that can be read: ${s}`);
  const [one, two] = split(mix[1]);
  const [, name, part] = one.match(/^(.*?)\s+([\d.]+)%$/);
  const [a, b] = [colour(name, vars), colour(two, vars)];
  return a.map((v, i) => (v * part + b[i] * (100 - part)) / 100);
}
/** Laid on each other, the lowest first. */
const laid = (...layers) => layers.reduce((under, top) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])));
const light_ = (c) => { const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** The sky begins in the colour of the page: how much of that lies over it, so many px below the top. */
const haze = (() => {
  const [, height, stops] = css.match(/#sky::before \{[^}]*height: min\((\d+)px, \d+%\); background: linear-gradient\((.*)\); \}/);
  const parts = split(stops).map((s) => (s === 'var(--bg)' ? 1 : s === 'transparent' ? 0 : Number(s.match(/^color-mix\(in srgb, var\(--bg\) (\d+)%, transparent\)$/)[1]) / 100));
  return (y) => { const at = Math.min(1, y / height) * (parts.length - 1); const i = Math.min(parts.length - 2, Math.floor(at)); return parts[i] + (parts[i + 1] - parts[i]) * (at - i); };
})();
const contrast = (a, b) => { const [x, y] = [light_(a), light_(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const skyAt = (stops, y, vars) => { const i = Math.max(1, stops.findIndex(([, at]) => at >= y)); const [[a, from], [b, to]] = [stops[i - 1], stops[i]]; const [p, q] = [colour(a, vars), colour(b, vars)]; return [...[0, 1, 2].map((k) => p[k] + ((q[k] - p[k]) * (y - from)) / (to - from)), 1]; };

test('words can be read, and marks be made out, on the page, on glass, on a pane and on the sky', () => {
  for (const [theme, vars] of Object.entries(themes)) {
    const c = (name) => colour(`var(--${name})`, vars);
    const need = (least, name, ...under) => {
      const ground = laid(...under);
      const has = contrast(laid([...ground, 1], c(name)), ground);
      assert.ok(has >= least, `${theme}: --${name} on ${ground.map(Math.round)} is ${has.toFixed(2)}, not ${least}`);
    };
    const sky = (y) => skyAt(skies[theme], y, vars);
    const page = c('bg');
    for (const name of ['ink', 'ink-2', 'acc-text', 'red-text', 'green-text']) need(4.5, name, page);
    for (const name of ['acc', 'red', 'green']) need(3, name, page);
    // Glass over the page, and over the brightest of the sky the bar can stand on.
    for (const under of [page, sky(0.9), sky(0.96)]) {
      need(4.5, 'ink', under, c('glass'));
      need(3, 'acc', under, c('glass'));
      // The dots at the marks, also at the one the lens lies on.
      for (const name of ['acc', 'red', 'green']) for (const on of [[], [c('lens')]]) need(3, name, under, c('glass'), ...on, c('ring'));
      need(4.5, 'on-lens', under, c('glass'), c('lens'));
    }
    need(4.5, 'ink-2', page, c('glass'));
    // A pane over a card, and over the sky beside it.
    for (const under of [page, sky(0.7), sky(0.88)]) {
      for (const name of ['ink', 'ink-2', 'red-text']) need(4.5, name, under, c('thick'));
      for (const name of ['ink', 'red-text']) need(4.5, name, under, c('thick'), c('on-glass'));
    }
    // The names over the cards, with the marks before them, where the sky begins in the colour of the page.
    for (const y of [20, 32, 44, 62]) {
      const under = [sky(y / 740), [...page.slice(0, 3), haze(y)]];
      for (const name of ['ink', 'on-sky']) need(4.5, name, ...under);
      if (y < 46) for (const name of ['acc', 'red', 'green', 'ink-2']) need(3, name, ...under);
    }
    // What is said between the cards and the bar, and where there is no card at all.
    for (const y of [0.1, 0.16, 0.5, 0.88]) for (const name of ['ink', 'on-sky']) need(4.5, name, sky(y));
    for (const y of [0.8, 0.88]) (need(4.5, 'ink', sky(y), c('glass')), need(3, 'red-text', sky(y), c('glass')), need(3, 'red', sky(y)));
    // That the PC is not heard is said at the very top.
    for (const under of [page, sky(0.07), sky(0.13)]) for (const name of ['acc-text', 'red-text']) need(4.5, name, under, c('thick'));
    need(4.5, 'on-acc', c('acc'));
    need(4.5, 'on-red', c('red'));
  }
});

test('every screen begins in the colour the phone keeps behind its clock, and the sky leaves it softly', () => {
  const said = [...read('index.html').matchAll(/<meta name="theme-color" content="(#\w+)" media="\(prefers-color-scheme: (\w+)\)">/g)].map((m) => [m[2], m[1]]);
  assert.deepEqual(Object.fromEntries(said), { dark: themes.night['--bg'], light: themes.day['--bg'] });
  assert.doesNotMatch(['phone.js', 'deck.js', 'stage.js'].map(read).join('\n'), /theme-color/, 'it is not changed later: an iPhone would not follow');
  const down = Array.from({ length: 200 }, (_, y) => haze(y));
  assert.deepEqual([down[0], down.at(-1)], [1, 0]);
  const steps = down.slice(1).map((v, i) => down[i] - v);
  assert.ok(steps.every((d) => d >= 0) && Math.max(...steps) < 0.012, 'less and less, a little at a time');
  assert.ok(steps[0] < 0.004 && steps[158] < 0.004, 'and neither its beginning nor its end can be seen');
});

test('what is pressed is a capsule, a pane has one round corner, a card has that of the phone, and there is no fourth', () => {
  const said = [...css.matchAll(/(?<![\w-])border(?:-(?:top|bottom)-(?:left|right))?-radius:\s*([^;}]+)/g)].map((m) => m[1].trim());
  const known = ['var(--r-cap)', 'var(--r-pane)', 'var(--r-in)', 'var(--r-card)', 'inherit', '50%', '0', '27px'];
  assert.deepEqual([...new Set(said)].filter((r) => !known.includes(r)), []);
  assert.ok(said.length > 10);
  // 27px: the box to write in. It is a capsule while it has one line (54px), and keeps that corner with more. What is pressed in it
  // has the middle of its own corner in the same place.
  assert.match(css, /\.field \{[^}]*min-height: 54px[^}]*border-radius: 27px/);
  const [, high, off] = css.match(/\.field > :is\(\.ib, \.chip\) \{[^}]*min-height: (\d+)px; margin: (\d+)px/).map(Number);
  assert.deepEqual([high + 2 * off, high / 2 + off], [54, 27]);
  assert.deepEqual([...new Set([...css.matchAll(/(--r-[\w]+):/g)].map((m) => m[1]))].sort(), ['--r-cap', '--r-card', '--r-in', '--r-pane']);
  assert.match(css, /--r-in: calc\(var\(--r-pane\) - \d+px\)/, 'what stands in a corner follows it');
});

test('a page goes on above the screen as far as its corners are round, so that they are out of sight when it is read', () => {
  const rounds = [...css.matchAll(/--r-card: (\d+)px/g)].map((m) => Number(m[1]));
  const [, over] = css.match(/--over: (\d+)px/);
  assert.ok(rounds.length === 2 && rounds.every((r) => r <= Number(over)), `${rounds} round, ${over} above`);
});

test('glass is what is pressed, never what is read, and can be done without', () => {
  const page = ['sheet.js', 'story.js', 'asks.js'].map(read).join('\n');
  assert.doesNotMatch(page, /\bglass\b/, 'nothing on a page is of glass');
  for (const m of css.matchAll(/([^{}]+)\{[^{}]*backdrop-filter:[^{}]*\}/g)) assert.match(m[1].trim(), /^(\.glass(\.thick)?|\.edge\.low)(, |$)/, `${m[1].trim()} looks through`);
  const less = css.slice(css.indexOf('@media (prefers-reduced-transparency: reduce)'));
  assert.match(block(less, less.indexOf('{')), /backdrop-filter: none/);
  assert.match(css, /@media \(prefers-contrast: more\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  for (const theme of ['night', 'day']) for (const name of ['glass', 'thick']) assert.ok(colour(`var(--${name})`, themes[theme])[3] < 1, `${theme}: --${name} lets something through`);
});

test('nothing is loaded from elsewhere, and every colour of the page has a name', () => {
  for (const name of readdirSync(dir).filter((n) => /\.(js|css|html)$/.test(n))) {
    assert.doesNotMatch(read(name), /https?:\/\/(?!www\.w3\.org)/, name);
  }
  assert.deepEqual([...read('phone.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/:root \{[^}]*\}/g, '').matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0]), [], 'phone.css');
});
