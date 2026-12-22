// The top left corner of every screen but home: the home screen's sun, drawn small (press it to go back), and beside it
// a light for each other thing that waits for the human. It is one element for all screens, so it stays still while the
// screen under it changes. The sun is home's own (ui/sun.js): leaving home it glides here, going back it grows again.
import { cornerEntries } from '../logic/orbits.js';
import { store } from '../logic/store.js';
import { $, el, put, sync } from './dom.js';
import { go, render, ui } from './shell.js';
import { holdSun, sun } from './sun.js';
import { FAULT, KIND_WORD, YOURS } from './vocabulary.js';

/** More than this many and the rest are only counted; fewer where the title beside them needs the room. */
const SHOWN = 6;
const SHOWN_NARROW = 2;
const narrow = matchMedia('(max-width: 700px)');
let parts = null;

function build() {
  const home = el('button', { type: 'button', class: 'c-home', title: 'ホーム (Space)', 'aria-label': 'ホーム', onclick: () => go('#/') });
  home.addEventListener('pointerenter', () => sun.hover(true));
  home.addEventListener('pointerleave', () => sun.hover(false));
  const lights = el('div', { class: 'c-lights' });
  const more = el('button', { type: 'button', class: 'quiet c-more', onclick: () => go('#/') });
  put($('corner'), home, lights, more);
  // The screens leave room for it in their first line (app.css).
  new ResizeObserver(() => document.documentElement.style.setProperty('--corner-w', `${Math.ceil($('corner').offsetWidth)}px`)).observe($('corner'));
  narrow.addEventListener('change', render);
  return { home, lights, more };
}

function open(e) {
  if (e.kind === 'departure' || e.kind === 'unsent') return go('#/new');
  if (e.sid) return go(`#/s/${e.sid}`);
  ui.openPoint = e.key; // a checklist of several works has no screen of its own: its panel is on home
  go('#/');
}

const tone = (e) => (e.kind === 'departure' ? (e.d.state === 'asking' || e.d.state === 'split' || (e.d.state === 'leaving' && !e.d.leaveAt) ? 'you' : 'ring') : FAULT.has(e.kind) ? 'bad' : YOURS.has(e.kind) ? 'you' : 'ring');
const word = (e) => (e.kind === 'departure' ? (tone(e) === 'you' ? '始める前の確認' : 'まもなく開始') : KIND_WORD[e.kind]);

/** Called on every redraw. */
export function drawCorner(r) {
  parts ??= build();
  $('corner').hidden = r.view === 'inbox';
  if (r.view === 'inbox') return;
  holdSun(parts.home);
  sun.set('small');
  const all = cornerEntries(store.state, { sending: store.sending, departures: store.departures, current: r.view === 'session' ? r.id : '' });
  const room = narrow.matches ? SHOWN_NARROW : SHOWN;
  sync(parts.lights, all.slice(0, room), (e) => e.key, (e) => `${tone(e)}|${e.title}`, (e) => {
    const label = `${word(e)}: ${e.title}`;
    return el('button', { type: 'button', class: `c-light ${tone(e)}`, 'aria-label': label, onclick: () => open(e) }, el('i', {}), el('span', { class: 'name', 'aria-hidden': 'true' }, label));
  });
  const rest = all.length - room;
  parts.more.hidden = rest <= 0;
  parts.more.textContent = `+${rest}`;
  parts.more.title = `ほか${rest}件（ホームで見る）`;
}
