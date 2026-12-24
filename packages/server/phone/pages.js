// Every piece of work is a page, like the pages of a browser: this says which there are, in which order they lie, and
// which are put aside. No DOM. The overview lays them out in this order (deck.js); the bar goes through them in it.

/** Finished, looked at, and nothing has happened for this long: put aside, out of the way (still one tap from here). */
export const OLD_MS = 24 * 3600_000;

/**
 * asks     work that waits for an answer, longest waiting first (`items`: its requests)
 * running  going on, or waiting for its turn
 * stopped  ended without getting there
 * done     answered: new results first
 * old      answered, looked at, and quiet for a day
 * What has ended lies in the order in which it did. `fresh`: ids of what counts as new, although it has been looked at just now.
 */
export function pagesOf(home, now, fresh = new Set()) {
  const asks = [];
  for (const i of home.items) {
    const have = asks.find((p) => p.id === i.sessionId);
    if (have) have.items.push(i);
    else asks.push({ id: i.sessionId, title: i.title, project: i.project, provider: i.provider, state: 'waiting_for_user', since: i.at, items: [i] });
  }
  const isNew = (s) => s.unread || fresh.has(s.id);
  const isOld = (s) => !isNew(s) && !s.steps && now - s.since > OLD_MS;
  const last = [...home.done].sort((a, b) => isNew(b) - isNew(a) || b.since - a.since);
  const ended = last.filter((s) => s.state !== 'stopped');
  return {
    asks,
    running: home.running,
    stopped: last.filter((s) => s.state === 'stopped'),
    done: ended.filter((s) => !isOld(s)),
    old: ended.filter(isOld),
  };
}

/**
 * The rows the pages lie in, left to right: what matters most is at the right, in front. One for each position of the switch,
 * and those lie side by side just as the switch does.
 *   fresh  see above: a page that has been read goes back to where it was taken from
 *   sent   work this phone has only just asked for, as long as the PC does not list it. The PC may list it before it has
 *          answered the phone: it is still the page that was made for it here, and not a second one
 *   stuck  ids of the work an instruction did not reach: it lies with what waits for the human (`held`)
 *   known  what is known of work the PC does not list (put away meanwhile): told all the same that it was not reached
 */
export function rowsOf(home, now, { fresh, sent = [], stuck = [], known = () => null } = {}) {
  const p = pagesOf(home, now, fresh);
  const held = (s) => stuck.includes(s.id);
  const free = (list) => list.filter((s) => !held(s));
  const twin = (s) => sent.some((n) => n.state === 'sending' && s.since >= n.since - 5000 && s.title.startsWith(n.title));
  p.running = p.running.filter((s) => !twin(s));
  const all = [...p.running, ...p.stopped, ...p.done, ...p.old];
  const there = new Set([...p.asks, ...all].map((s) => s.id));
  const lost = [...new Set(stuck)].filter((id) => !there.has(id)).map((id) => ({ id, state: 'done', ...known(id), held: true }));
  return {
    halt: free(p.stopped).reverse(),
    done: [...free(p.done), ...free(p.old).map((s) => ({ ...s, old: true }))].reverse(),
    // Begun last lies in front: it does not change place with everything it does.
    run: [...p.asks, ...all.filter(held).map((s) => ({ ...s, held: true })), ...lost, ...sent.filter((s) => !there.has(s.id)), ...free(p.running).sort((a, b) => b.since - a.since)].reverse(),
  };
}
export const KINDS = ['halt', 'done', 'run'];
/** All of them in one row. */
export const inOrder = (rows) => KINDS.flatMap((k) => rows[k]);
export const kindOf = (rows, id) => KINDS.find((k) => rows[k].some((s) => s.id === id)) ?? null;

/**
 * What waits in each row for whoever does not see it, the most urgent first: an answer of the human ('acc'), what stopped ('red')
 * or was done ('green') and has not been looked at. but: the page that is looked at.
 */
export function dueOf(rows, but = null) {
  const some = (k, is) => rows[k].some((s) => s.id !== but && is(s));
  return {
    run: some('run', (s) => s.items || s.held || s.state === 'unsent') ? 'acc' : null,
    halt: some('halt', (s) => s.unread) ? 'red' : null,
    done: some('done', (s) => s.unread) ? 'green' : null,
  };
}

/** Where the overview opens: at what needs the human, else at what is going on, else at the results. */
export function firstTab(home) {
  if (home.items.length) return 'run';
  const fresh = home.done.filter((s) => s.unread);
  if (fresh.some((s) => s.state === 'stopped')) return 'halt';
  return fresh.length || !home.running.length ? 'done' : 'run';
}

/**
 * The order while going from page to page: what is read or answered on the way changes place in the overview, but a page
 * must not move under the thumb. Known pages keep their place, gone ones drop out, new ones come at the end: in front.
 */
export function steady(before, ids) {
  const there = new Set(ids);
  const kept = before.filter((id) => there.has(id));
  const had = new Set(kept);
  return [...kept, ...ids.filter((id) => !had.has(id))];
}
