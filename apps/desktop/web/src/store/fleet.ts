import jsonpatch, { type Operation } from 'fast-json-patch';
import { emptyState, type FleetState, type HomeState, type ResourceSource } from '@svall/protocol';
import type { StateCreator } from 'zustand/vanilla';
import type { Api, Status } from '../api.js';
import type { Via } from '../placement.js';
import { whereTier } from '../resources/model.js';
import { pruneIde } from './ide.js';
import type { App, AppStore } from './index.js';
import { COLUMN_SECTION, type AppStorage } from './persist.js';

/** How a window on a worker stands with the fleet's home, which it reaches over `master`. Never its token. */
export type HomeLink = { name: string; state: HomeState; detail?: string; newer?: true; release?: string; master?: { ssh: string; controlSocket: string } };

// the fleet as the daemon last showed it, the listing that hangs off it, and the state of the link itself; `via` is the
// worker a page stands on while the home is elsewhere, and `home` how a window stands with that home; `release`, the one this Mac's daemon runs
export type FleetSliceState = { fleet: FleetState; loaded: boolean; status: Status; resources: ResourceSource[]; via?: Via; viaKnown?: true; home?: HomeLink; release?: string };

export type FleetActions = {
  setFleet(fleet: FleetState): void;
  applyPatch(ops: Operation[]): void;
  setStatus(status: Status): void;
  setVia(via: Via | undefined): void;
  setHome(home: HomeLink | undefined): void;
  setRelease(release: string): void;
  setResources(sources: ResourceSource[]): void;
};

// a robot that vanishes takes its card and focus with it, before any effect can run
const alive = (f: FleetState, id: string | undefined): string | undefined => (id && f.robots[id] ? id : undefined);
// an island's delete is asked only while the island is there and empty
const deletable = (f: FleetState, id: string | undefined): string | undefined =>
  (id && f.islands[id] && !Object.values(f.robots).some((c) => c.islandId === id) ? id : undefined);
// a column's delete is asked only while the column is there and is not the board's last
const columnDeletable = (f: FleetState, id: string | undefined): string | undefined =>
  (id && f.columns.length > 1 && f.columns.some((k) => k.id === id) ? id : undefined);
const pruned = (s: App, fleet: FleetState) => {
  // a selected island that goes, from here or elsewhere, takes its card with it
  const islandGone = s.selectedIslandId !== undefined && !fleet.islands[s.selectedIslandId];
  return {
    focusedId: alive(fleet, s.focusedId), selectedId: alive(fleet, s.selectedId), card: alive(fleet, s.card), closingRobot: alive(fleet, s.closingRobot),
    deletingArchive: s.deletingArchive && fleet.archived?.[s.deletingArchive.id]?.key === s.deletingArchive.key ? s.deletingArchive : undefined,
    archivingRobot: alive(fleet, s.archivingRobot), sleepingRobot: alive(fleet, s.sleepingRobot), moveSheet: alive(fleet, s.moveSheet?.id) ? s.moveSheet : undefined,
    selectedIslandId: islandGone ? undefined : s.selectedIslandId, sideCardOpen: s.sideCardOpen && !islandGone,
    deletingIsland: deletable(fleet, s.deletingIsland), deletingColumn: columnDeletable(fleet, s.deletingColumn), ide: pruneIde(s.ide, fleet, s.fleet),
  };
};

const only = <T,>(r: Record<string, T>, ok: (key: string) => boolean): Record<string, T> => {
  const kept = Object.entries(r).filter(([k]) => ok(k));
  return kept.length === Object.keys(r).length ? r : Object.fromEntries(kept);
};
// drafts and column folds outlive the page, so they go only on the word of a source known to be
// the home: a worker's copy can miss robots
const forgotten = (s: App, fleet: FleetState, storage?: AppStorage) => {
  if (!s.viaKnown || (s.via && (!s.via.online || s.via.served))) return {};
  const askDrafts = only(s.askDrafts, (id) => id in fleet.robots);
  const sections = only(s.sections, (k) => !k.startsWith(COLUMN_SECTION) || fleet.columns.some((c) => COLUMN_SECTION + c.id === k));
  if (askDrafts !== s.askDrafts) storage?.setAskDrafts(askDrafts);
  if (sections !== s.sections) storage?.setSections(sections);
  return { askDrafts, sections };
};

// a patch copies only the objects on its paths, so an island or a robot it leaves alone keeps its identity
function patched(fleet: FleetState, ops: Operation[]): FleetState {
  let doc: Record<string, unknown> = { ...fleet };
  const copied = new Set<unknown>([doc]);
  const own = (pointer: string) => {
    let node = doc;
    for (const key of pointer.split('/').slice(1, -1).map(jsonpatch.unescapePathComponent)) {
      const child = node[key];
      if (!child || typeof child !== 'object') return;
      if (!copied.has(child)) { node[key] = Array.isArray(child) ? [...child] : { ...child }; copied.add(node[key]); }
      node = node[key] as Record<string, unknown>;
    }
  };
  for (const op of ops) {
    // the whole fleet only ever comes as a snapshot
    if (!op.path) throw new Error('a patch on the whole fleet');
    own(op.path);
    if (op.op === 'move') own(op.from);
    doc = jsonpatch.applyOperation(doc, op, false, true).newDocument;
  }
  return doc as FleetState;
}

export const createFleetSlice = (storage?: AppStorage): StateCreator<App, [], [], FleetSliceState & FleetActions> => (set, get) => ({
  fleet: emptyState(),
  loaded: false,
  status: 'connecting',
  resources: [],
  // after a switch of source, patches land on the old one's fleet until this snapshot, so only it forgets
  setFleet: (fleet) => set((s) => ({ fleet, loaded: true, ...pruned(s, fleet), ...forgotten(s, fleet, storage) })),
  // patches sent before the snapshot arrives are already folded into it
  applyPatch: (ops) => {
    if (!get().loaded) return;
    const fleet = patched(get().fleet, ops);
    set((s) => ({ fleet, ...pruned(s, fleet) }));
  },
  setStatus: (status) => set({ status }),
  setVia: (via) => set({ via, viaKnown: true }),
  setHome: (home) => set({ home }),
  setRelease: (release) => set({ release }),
  // a listing without the chosen source has nothing to show under it: the rail falls back to its first; a chosen tier is always there
  setResources: (resources) => set((s) => ({ resources, resourcesWhere: whereTier(s.resourcesWhere) || resources.some((r) => r.rootId === s.resourcesWhere) ? s.resourcesWhere : undefined })),
});

// the mirror loads whole on every connect and then follows the patches; one that does not apply means it has
// drifted, and a fresh snapshot resets it
export function followFleet(api: Pick<Api, 'call'>, store: AppStore): { load(): void; patch(ops: Operation[]): void } {
  const load = () => { api.call('state.get', {}).then((f) => store.getState().setFleet(f)).catch(() => {}); };
  return { load, patch: (ops) => { try { store.getState().applyPatch(ops); } catch { load(); } } };
}
