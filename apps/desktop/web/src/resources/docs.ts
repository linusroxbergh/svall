import { editBuffer, getBuffer, isDirty, key, replaceText } from '../ide/buffers.js';
import { closeFile, lockFileMutation, onSaved, openFile, reloadFile } from '../ide/files.js';
import { homeName } from '../placement.js';
import { fileLocked } from '../store/ide.js';
import { flushDoc, watchDoc } from './autosave.js';
import { reloadResources, type ResourcesDeps } from './load.js';
import { docSlug } from './model.js';

const DESCRIPTION = 'description: ';

/** What a new doc holds: a doc is named for its file, so only the description is left to write. */
export const skeleton = (): string => `---\n${DESCRIPTION}\n---\n\n`;

const bare = (path: string): string => path.replace(/\.md$/, '');
const unsaved = (d: ResourcesDeps, rootId: string, path: string): boolean => {
  const b = getBuffer(rootId, path);
  return (b && isDirty(b)) || (d.store.getState().ide[rootId]?.dirty.includes(path) ?? false);
};
const refuse = (d: ResourcesDeps, text: string): false => { d.store.getState().showToast(text); return false; };

// the docs this session made, until the editor lets go of each; only such a doc left blank is thrown away
const fresh = new Set<string>();
export const isFresh = (rootId: string, path: string): boolean => fresh.has(key(rootId, path));

// the fleet.json last opened here, whose save says what nothing in the file can
let configFile: string | undefined;
onSaved((d, id, path) => {
  const { fleet, via } = d.store.getState();
  if (key(id, path) === configFile && via) d.store.getState().showToast(`Saved on ${homeName(fleet, via)}. Most of it takes effect when Svall's background service there next starts`, 'ok');
});

/** The home's fleet.json in the shelf's editor: the Mac's text editor cannot reach it. */
export async function openFleetConfig(d: ResourcesDeps): Promise<void> {
  try {
    const { rootId, path } = await d.api.call('fleet.config', {});
    configFile = key(rootId, path);
    if (d.store.getState().settingsOpen) d.store.getState().toggleSettings(false);
    d.store.getState().toggleResources(true);
    await openFile(d, rootId, path);
    // the list has no row for fleet.json, so none stays marked
    d.store.getState().chooseResourceRow(undefined);
  } catch (e) {
    d.store.getState().showToast(e as Error);
  }
}

/** Writes <slug>.md under the root and opens it. A taken or empty name is said, and nothing is written. */
export async function createDoc(d: ResourcesDeps, rootId: string, typed: string): Promise<boolean> {
  const slug = docSlug(typed);
  if (!slug) return refuse(d, 'It needs a name');
  const path = `${slug}.md`;
  try { await d.api.call('docs.create', { id: rootId, path, text: skeleton() }); }
  catch (e) { return refuse(d, (e as Error).message); }
  fresh.add(key(rootId, path));
  await reloadResources(d);
  await openFile(d, rootId, path);
  return true;
}

/** Renames the file; the editor follows a doc that was open. One with unsaved edits is left alone. */
export async function renameDoc(d: ResourcesDeps, rootId: string, path: string, typed: string): Promise<boolean> {
  const slug = docSlug(typed);
  if (!slug) return refuse(d, 'It needs a name');
  const to = `${slug}.md`;
  if (to === path) return true;
  const unlock = lockFileMutation(d, rootId, path);
  if (!unlock) return false;
  const unlockTo = lockFileMutation(d, rootId, to);
  if (!unlockTo) { unlock(); return false; }
  try {
    await flushDoc(rootId, path);
    if (unsaved(d, rootId, to)) return refuse(d, `Save ${bare(to)} before renaming it`);
    if (unsaved(d, rootId, path)) return refuse(d, `Save ${bare(path)} before renaming it`);
    try { await d.api.call('docs.rename', { id: rootId, path, to }); }
    catch (e) { return refuse(d, (e as Error).message); }
    const wasOpen = d.store.getState().ide[rootId]?.open.includes(path) ?? false;
    fresh.delete(key(rootId, path));
    if (wasOpen) {
      await openFile(d, rootId, to);
      const old = getBuffer(rootId, path);
      const next = getBuffer(rootId, to);
      if (old && isDirty(old)) {
        if (!next) return false;
        watchDoc(d, rootId, to);
        const dirty = editBuffer(rootId, to, { changes: { from: 0, to: next.state.doc.length, insert: old.state.doc.toString() } });
        d.store.getState().markFile(rootId, to, { dirty });
      }
      closeFile(d, rootId, path);
    }
    unlockTo();
    await reloadResources(d);
    return true;
  } finally { unlockTo(); unlock(); }
}

/** Unlinks the file and offers, for as long as the toast stands, to put its text back. One with unsaved edits is left alone. */
export async function deleteDoc(d: ResourcesDeps, rootId: string, path: string): Promise<void> {
  const unlock = lockFileMutation(d, rootId, path);
  if (!unlock) return;
  try {
    await flushDoc(rootId, path);
    if (unsaved(d, rootId, path)) { refuse(d, `Save ${bare(path)} before deleting it`); return; }
    // a doc svalld cannot read still goes; it is only the offer to put it back that needs the text
    let text: string | undefined;
    try { ({ text } = await d.api.call('fs.read', { id: rootId, path })); } catch { text = undefined; }
    try { await d.api.call('docs.delete', { id: rootId, path }); }
    catch (e) { refuse(d, (e as Error).message); return; }
    const b = getBuffer(rootId, path);
    const put = b && isDirty(b) ? b.state.doc.toString() : text;
    fresh.delete(key(rootId, path));
    closeFile(d, rootId, path);
    await reloadResources(d);
    const undo = put === undefined ? undefined : () => {
      void d.api.call('docs.create', { id: rootId, path, text: put }).then(() => reloadResources(d), (e: Error) => d.store.getState().showToast(e));
    };
    d.store.getState().showToast(`Deleted ${bare(path)}`, 'ok', undo && { label: 'Undo', run: undo });
  } finally { unlock(); }
}

/** Sets a skill's folder, an agent, a command or a memory file aside and offers, for as long as the toast stands, to put it back.
 *  One with unsaved edits is left alone. */
export async function deleteResource(d: ResourcesDeps, name: string, open: { rootId: string; path: string; folder?: string }): Promise<void> {
  const { rootId } = open;
  const target = open.folder ?? open.path;
  const under = (p: string): boolean => p === target || p.startsWith(`${target}/`);
  const unlock = lockFileMutation(d, rootId, target);
  if (!unlock) return;
  try {
    if (d.store.getState().ide[rootId]?.open.filter(under).some((p) => unsaved(d, rootId, p))) { refuse(d, `Save ${name} before deleting it`); return; }
    let token: string;
    try { ({ token } = await d.api.call('resources.delete', { id: rootId, path: target })); }
    catch (e) { refuse(d, (e as Error).message); return; }
    for (const p of d.store.getState().ide[rootId]?.open.filter(under) ?? []) {
      if (unsaved(d, rootId, p)) d.store.getState().markFile(rootId, p, { dirty: true });
      else closeFile(d, rootId, p);
    }
    await reloadResources(d);
    const undo = () => {
      void d.api.call('resources.restore', { token }).then(() => reloadResources(d), (e: Error) => d.store.getState().showToast(e));
    };
    d.store.getState().showToast(`Deleted ${name}`, 'ok', { label: 'Undo', run: undo });
  } finally { unlock(); }
}

/** As the editor lets go of a doc: one this session made and nobody wrote in is deleted, anything else waiting is saved. */
export async function letGo(d: ResourcesDeps, rootId: string, path: string): Promise<void> {
  if (fileLocked(d.store.getState(), rootId, path)) return;
  const made = fresh.delete(key(rootId, path));
  const b = getBuffer(rootId, path);
  // what waits is written first, so the disk holds no earlier save of this doc's own
  await flushDoc(rootId, path);
  const blank = () => b !== undefined && getBuffer(rootId, path) === b && b.state.doc.toString() === skeleton();
  if (!made || !blank()) return;
  const unlock = lockFileMutation(d, rootId, path);
  if (!unlock) return;
  try {
    let disk: { text: string; mtimeMs: number };
    try { disk = await d.api.call('fs.read', { id: rootId, path }); }
    catch (e) { if (blank() && (e as { code?: string }).code === 'not_found') closeFile(d, rootId, path); return; }
    if (!blank()) return;
    if (disk.text !== skeleton()) {
      replaceText(rootId, path, disk.text, disk.mtimeMs);
      d.store.getState().markFile(rootId, path, { dirty: false, conflict: false });
      return;
    }
    try { await d.api.call('docs.discard', { id: rootId, path, expectedText: skeleton() }); }
    catch (e) {
      if (blank()) await reloadFile(d, rootId, path);
      if ((e as { code?: string }).code === 'unknown_method') return;
      refuse(d, (e as Error).message);
      return;
    }
    if (!blank()) {
      const current = getBuffer(rootId, path);
      if (current && isDirty(current)) {
        current.mtimeMs = 0;
        d.store.getState().markFile(rootId, path, { dirty: true });
      }
      return;
    }
    closeFile(d, rootId, path);
    await reloadResources(d);
    d.store.getState().showToast(`Discarded empty ${bare(path)}`, 'ok');
  } finally { unlock(); }
}
