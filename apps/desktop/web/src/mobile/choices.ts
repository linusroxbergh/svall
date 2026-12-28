import type { FleetState, MachineId, Robot } from '@svall/protocol';
import { shortPath } from '../paths.js';
import { robotsOf, startCwd } from '../selectors.js';

export type CwdChoice = { path: string; label: string };

/** Only suggest paths on the chosen machine, with the island's own folder and crew first; on a worker its crew leads. */
export function cwdChoices(f: FleetState, islandId: string | undefined, worker?: MachineId): CwdChoice[] {
  const island = islandId ? f.islands[islandId] : undefined;
  const there = (c: Robot) => c.machine === worker;
  const folder = island?.kind === 'home' ? f.home.cwd : island?.folder;
  const first = folder && !worker ? [folder] : [];
  // a folder under ~ is read under the worker's own home, and may not be there
  const shared = worker && island?.kind !== 'home' && folder?.startsWith('~/') ? [folder] : [];
  const own = island ? robotsOf(f, island.id).filter(there).map(startCwd) : [];
  const rest = Object.values(f.robots).filter((c) => c.islandId !== islandId && there(c)).map(startCwd).sort();
  const fallback = worker ? [] : [f.defaultCwd, f.home.cwd];
  return [...new Set([...first, ...own, ...shared, ...rest, ...fallback])].map((path) => ({ path, label: shortPath(path) }));
}
