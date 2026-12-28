import { DEFAULT_SIZE, byIslandOrder, landCells, type Cell, type ContextItem, type FleetState, type Island, type ParsedParams, type Size } from '@svall/protocol';
import { setContext, settleItems } from './context/items.js';
import { removeDocs } from './docs.js';
import { Invalid, NotFound } from './errors.js';
import { newId } from './ids.js';
import { arrangeFleet, defaultPosition, freePosition, placementOk, randomSeed, relocateDrowned, settleHome, unfold, uniqueName } from './layout.js';
import type { Logger } from './log.js';
import type { Paths } from './paths.js';
import type { Store } from './store.js';
import { islandFolder } from './workspace/island-folder.js';

type Deps = { store: Store; log: Logger; paths: Paths };
export type NewIsland = ParsedParams<'island.create'>;
export type IslandPatch = { name?: string; description?: string; instructions?: string; context?: ContextItem[]; removed?: string[]; position?: Cell; size?: Size; collapsed?: boolean; folder?: string };

// text a person writes stays theirs until they clear it; cleared, the scribe may write it again
function setDescription(i: Island, description: string): void {
  i.description = description;
  if (description) i.descriptionSource = 'manual'; else delete i.descriptionSource;
}

function setFolder(i: Island, folder: string): void {
  if (folder) Object.assign(i, { folder, folderSource: 'manual' });
  else { delete i.folder; delete i.folderSource; }
}

export function createIsland({ store }: Deps, p: NewIsland): Island {
  let island!: Island;
  store.update((d) => { island = addIsland(d, p); });
  return island;
}

/** Adds an island to the draft where it clears every other. */
export function addIsland(draft: FleetState, p: NewIsland, id = newId('i')): Island {
  const size = p.size ?? DEFAULT_SIZE;
  const wanted = p.position ?? defaultPosition(draft);
  const island: Island = {
    id, name: uniqueName(Object.values(draft.islands).map((i) => i.name), p.name), description: p.description ?? '', instructions: p.instructions ?? '', context: settleItems(p.context ?? [], []),
    position: wanted, size, seed: p.seed ?? randomSeed(),
  };
  setDescription(island, island.description);
  if (p.folder) setFolder(island, islandFolder(p.folder, draft));
  if (p.machine) island.machine = p.machine;
  island.position = freePosition(draft, island);
  if (!placementOk(draft, island)) throw new Invalid(`island ${p.name} would overlap another island`);
  // an island joining or leaving is where mission control takes its place again; between those it holds its row
  draft.islands[island.id] = island;
  settleHome(draft);
  return island;
}

export function updateIsland({ store, log }: Pick<Deps, 'store' | 'log'>, id: string, patch: IslandPatch): Island {
  const current = store.state.islands[id];
  if (!Object.hasOwn(store.state.islands, id)) throw new NotFound(`no island ${id}`);
  // home is drawn in screen space; only its text and its fold can change
  const p: typeof patch = current.kind === 'home'
    ? { name: patch.name, description: patch.description, instructions: patch.instructions, context: patch.context, removed: patch.removed, collapsed: patch.collapsed }
    : patch;
  const next: Island = { ...current, position: p.position ?? current.position, size: p.size ?? current.size, collapsed: p.collapsed ?? current.collapsed };
  // names resolve without regard to case, so a twin would leave both islands unreachable by name
  const clash = p.name !== undefined && Object.values(store.state.islands)
    .find((i) => i.id !== id && i.name.toLowerCase() === p.name!.toLowerCase());
  if (clash) throw new Invalid(`another island is already called ${clash.name}`);
  if ((p.position || p.size) && !placementOk(store.state, next)) throw new Invalid(`island ${current.name} would overlap another island`);
  const members = Object.values(store.state.robots).filter((c) => c.islandId === id);
  if (p.size && landCells(next.size).length < members.length) throw new Invalid(`island ${current.name} would have fewer cells than robots`);
  const context = p.context && settleItems(p.context, current.context);
  const folder = p.folder ? islandFolder(p.folder, store.state) : p.folder;
  store.update((d) => {
    const i = d.islands[id];
    // an island without a number sorts by name, so numbering the list first keeps a renamed island in its place
    if (p.name !== undefined && p.name !== i.name && i.order === undefined && i.kind !== 'home') {
      Object.values(d.islands).filter((x) => x.kind !== 'home').sort(byIslandOrder).forEach((x, n) => { x.order = n; });
    }
    if (p.name !== undefined) i.name = p.name;
    if (p.description !== undefined) setDescription(i, p.description);
    if (p.instructions !== undefined) i.instructions = p.instructions;
    if (folder !== undefined) setFolder(i, folder);
    if (context) setContext(i, context, p.removed);
    if (p.position) i.position = p.position;
    if (p.size) {
      i.size = p.size;
      relocateDrowned(d, id);
    }
    if (p.collapsed) i.collapsed = true;
    else if (p.collapsed === false) unfold(d, id, log);
  });
  return store.state.islands[id];
}

// one update for the whole fleet: islands moved one at a time would collide with the ones still to move
export function arrangeIslands({ store }: Deps, aspect?: number, homeRoom?: number): void {
  store.update((d) => arrangeFleet(d, aspect, homeRoom));
}

// a sidebar drop numbers every island in the new order, so islands made later follow them
export function reorderIsland({ store }: Deps, id: string, targetId: string, after: boolean): Island {
  for (const x of [id, targetId]) if (!Object.hasOwn(store.state.islands, x)) throw new NotFound(`no island ${x}`);
  if (store.state.islands[id].kind === 'home' || store.state.islands[targetId].kind === 'home') throw new Invalid('mission control stays last');
  if (id === targetId) return store.state.islands[id];
  const order = Object.values(store.state.islands).filter((i) => i.kind !== 'home').sort(byIslandOrder)
    .map((i) => i.id).filter((x) => x !== id);
  order.splice(order.indexOf(targetId) + Number(after), 0, id);
  store.update((d) => { order.forEach((x, n) => { d.islands[x].order = n; }); });
  return store.state.islands[id];
}

export function deleteIsland({ store, log, paths }: Deps, id: string): void {
  dropIsland(store, id);
  removeDocs(paths.docs, 'island', id, log);
}

/** Takes an empty island off the fleet, leaving its docs. */
export function dropIsland(store: Store, id: string): void {
  if (!Object.hasOwn(store.state.islands, id)) throw new NotFound(`no island ${id}`);
  if (store.state.islands[id].kind === 'home') throw new Invalid('mission control cannot be deleted');
  if (Object.values(store.state.robots).some((c) => c.islandId === id)) throw new Invalid(`island ${store.state.islands[id].name} is not empty`);
  store.update((d) => { delete d.islands[id]; settleHome(d); });
}
