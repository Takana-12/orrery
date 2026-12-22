// Work that was put away. The server's pushes leave it out (it is nearly all of the work there is, and it hardly ever
// changes), so a screen that shows it asks for it here: the list as rows (the archive, a schedule's past runs), or one
// piece of work in full (its own screen). Once read, it is part of store.state.sessions like any other work
// (`archived: true`), kept in step through the revision every push carries (state.archiveRev).
import { api } from './api.js';
import { store } from './store.js';

/** The revision the list was last read at (null: never), and the one being read now. */
let listed = null;
let reading = null;
/** session id -> the revision its full view was last asked for at (also when it is not there: it is not asked again). */
const asked = new Map();

const rev = () => store.server?.archiveRev;

/** The list of put-away work is wanted on screen: read it unless what is here is current. Called on every redraw. */
export async function wantArchive() {
  const now = rev();
  if (now === undefined || listed === now || reading === now) return;
  reading = now;
  const r = await api('/api/archive');
  reading = null;
  if (r.status !== 200) return;
  listed = r.body.rev;
  // A piece of work already here in full keeps its fuller form while it is the same one.
  const full = new Map(store.archived.filter((s) => !isRow(s)).map((s) => [s.id, s]));
  store.keepArchived(r.body.sessions.map((s) => (full.get(s.id)?.updatedAt === s.updatedAt ? { ...full.get(s.id), ...s } : s)));
}

/** True until the list has been read once. */
export const archiveUnread = () => listed === null && rev() !== undefined;

/** A row of the list: enough to name the work, not to show its screen. */
export const isRow = (s) => s.archived && s.approvalMode === undefined;

/**
 * One piece of work is wanted on screen and is not among the work at hand. Answers what is known of it: 'here', 'reading'
 * or 'missing'. Called on every redraw; asks again only when something put away has changed.
 */
export function wantSession(id) {
  const s = store.state.sessions.find((x) => x.id === id);
  if (s && !s.archived) return 'here';
  const now = rev();
  if (now === undefined) return s ? 'here' : 'missing';
  const got = asked.get(id);
  if (got?.rev !== now) {
    const mine = { rev: now, done: false };
    asked.set(id, mine);
    void api(`/api/sessions/${id}`).then((r) => {
      mine.done = true;
      if (r.status === 200 && r.body.archived) store.keepArchived([r.body, ...store.archived.filter((x) => x.id !== id)]);
      else if (r.status === 404) store.keepArchived(store.archived.filter((x) => x.id !== id));
      else { if (r.status === 0) asked.delete(id); store.changed(); }
    });
  }
  if (s && !isRow(s)) return 'here';
  return asked.get(id)?.done ? 'missing' : 'reading';
}
