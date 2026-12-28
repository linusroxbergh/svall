import type { FleetState, MachineId, Robot } from '@svall/protocol';
import { shortPath } from '../paths.js';
import { robotsOf, startCwd, startCwds } from '../selectors.js';

/** Where a new robot on an island starts unasked, the first that is there: on its preferred worker, never a folder of a robot elsewhere. */
export function islandStarts(f: FleetState, islandId: string): string[] {
  const { machine, folder } = f.islands[islandId];
  if (!machine) return startCwds(f, islandId);
  const beside = robotsOf(f, islandId).find((c) => c.machine === machine);
  return [...new Set([folder, beside && startCwd(beside), f.defaultCwd].filter((p): p is string => !!p))];
}

export type CwdChoice = { path: string; label: string };

/** Only suggest paths on the chosen machine, with the island's own folder and crew first. */
export function cwdChoices(f: FleetState, islandId: string | undefined, worker?: MachineId): CwdChoice[] {
  const island = islandId ? f.islands[islandId] : undefined;
  const there = (c: Robot) => c.machine === worker;
  const folder = island?.kind === 'home' ? f.home.cwd : island?.folder;
  const first = folder && island?.machine === worker ? [folder] : [];
  const own = island ? robotsOf(f, island.id).filter(there).map(startCwd) : [];
  const rest = Object.values(f.robots).filter((c) => c.islandId !== islandId && there(c)).map(startCwd).sort();
  const fallback = worker ? [] : [f.defaultCwd, f.home.cwd];
  return [...new Set([...first, ...own, ...rest, ...fallback])].map((path) => ({ path, label: shortPath(path) }));
}
