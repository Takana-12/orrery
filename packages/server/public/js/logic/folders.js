// Folders of this computer that are no workspace yet, as places new work can go to. Everywhere a workspace's id stands,
// "path:<folder>" may stand for one of them: it becomes a workspace when work starts there (startWork registers it),
// not before. The server looks for them (application/folder-search.ts). A folder as found: { path, name, where, make }.
// "make:<folder>" (`make: true`) is one that is not there yet: it is made as the work starts.
import { api } from './api.js';
import { store } from './store.js';

const PLACE = /^(path|make):/;
export const placeOf = (folder) => (folder.make ? 'make:' : 'path:') + folder.path;
/** What the server registers for such a place; null: `v` is a workspace's id. */
export const folderIn = (v) => (PLACE.test(v ?? '') ? { path: v.slice(5), ...(v.startsWith('make:') ? { create: true } : {}) } : null);
const nameOfPath = (path) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The place `v` stands for: a workspace, or a folder on its way to being one ({ id, name, rootPath, fresh: true }). Null: gone. */
export function spot(v) {
  const projects = (store.state?.projects ?? []).filter((p) => !p.pending);
  const folder = folderIn(v);
  if (!folder) return projects.find((p) => p.id === v) ?? null;
  const { path } = folder;
  return projects.find((p) => p.rootPath.toLowerCase() === path.toLowerCase()) ?? { id: v, name: nameOfPath(path), rootPath: path, fresh: true, ...(folder.create ? { make: true } : {}) };
}

/** Is a folder named in the words themselves? { folder, near, only }: see readFolder in core/src/place.ts. */
export async function namedFolder(text) {
  const r = await api('/api/route/folder', { text });
  return { folder: r.body?.folder ?? null, near: r.body?.near ?? [], only: r.body?.only === true };
}

/** The helper AI looks through the folders: seconds. None when it cannot tell; `sure`: the first is plainly the one. */
export async function searchFolders(text) {
  const r = await api('/api/route/folder/search', { text });
  const folders = r.status === 200 ? r.body.folders ?? [] : [];
  return { folders, sure: folders.length > 0 && r.body.sure === true };
}

/** Both lists as one, each folder once; what is already offered keeps its place. */
export function joined(have, more, max = 2) {
  const all = [...have];
  for (const f of more) if (!all.some((x) => x.path.toLowerCase() === f.path.toLowerCase())) all.push(f);
  return all.slice(0, Math.max(max, have.length));
}

export const sayAdded = (place) => place.fresh && store.notice(`${place.make ? 'フォルダを作り、' : ''}${place.name} をワークスペースに追加しました（${place.rootPath}）`, 'good');
