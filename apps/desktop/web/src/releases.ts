import { releaseAdvice, releaseGaps, type ReleaseAdvice, type ReleaseGap } from '@svall/protocol';
import { homeName } from './placement.js';
import { directoryName } from './selectors.js';
import type { App } from './store/index.js';

type Read = Pick<App, 'release' | 'fleet' | 'via' | 'home' | 'machines'>;

// the fleet's machines but this Mac, the home first: a home on another machine as this window last heard it, and a machine
// this Mac lists with no ssh route as one that dials in
function fleetRows(s: Read) {
  const { via } = s;
  const dials = (id: string) => { const row = s.machines?.find((m) => m.id === id); return !!row && !row.ssh; };
  const home = via ? [{ id: via.home as string, name: homeName(s.fleet, via), role: 'home', release: s.home?.release ?? s.fleet.machines?.[via.home]?.release, answers: true, dialsIn: false }] : [];
  const workers = Object.entries(s.fleet.machines ?? {}).filter(([id]) => id !== via?.home && id !== via?.machine)
    .map(([id, m]) => ({ id, name: m.name, role: 'worker', release: m.release, answers: m.reachable || !!m.mismatch, dialsIn: dials(id) }));
  return [...home, ...workers];
}

/** The fleet's machines on another release than this Mac's, the home first: those that answer, or answer on another protocol. */
export const fleetGaps = (s: Read): ReleaseGap[] => releaseGaps(fleetRows(s).filter((m) => m.answers), s.release);

/** What each machine of the fleet is to do about its release, by the one rule `releaseAdvice` keeps. */
export const fleetAdvice = (s: Read): Map<string, ReleaseAdvice> => releaseAdvice(fleetRows(s), s.release);

/** The release a machine of the fleet runs as this window last heard it. */
export const releaseOf = (s: Read, id: string): string | undefined => fleetRows(s).find((m) => m.id === id)?.release;

/** What a person does to upgrade a machine `advice` upgrades from here, where this Mac's list, once read, gives no ssh route there:
 *  by its id, which every Mac's list knows it by, and in this fleet, which `-p` names where it is not the private one. */
export function noRoute(s: Pick<App, 'via' | 'machines' | 'machinesError' | 'shell'>, advice: ReleaseAdvice | undefined, id: string): string | undefined {
  if (advice?.do !== 'upgrade' || !s.machines || s.machinesError || s.machines.some((m) => m.id === id && m.ssh)) return undefined;
  if (!s.via) return 'add it again with Add machine…';
  const fleet = s.shell?.home ? directoryName(s.shell.home) : 'private';
  return fleet === 'private' ? `run svall host upgrade ${id} on a Mac with an ssh route to it`
    : `run svall -p ${fleet} host upgrade ${id} on a Mac with an ssh route to it, with -p naming this fleet there`;
}
