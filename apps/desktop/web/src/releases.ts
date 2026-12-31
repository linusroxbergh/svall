import { releaseGaps, type ReleaseGap } from '@svall/protocol';
import { homeName } from './placement.js';
import type { App } from './store/index.js';

/** The fleet's machines on another release than this Mac's, the home first: a worker while it answers, or answers on another
 *  protocol, and a home on another machine as this window last heard it. */
export function fleetGaps(s: Pick<App, 'release' | 'fleet' | 'via' | 'home'>): ReleaseGap[] {
  const { via } = s;
  const workers = Object.entries(s.fleet.machines ?? {}).filter(([id, m]) => id !== via?.home && id !== via?.machine && (m.reachable || m.mismatch))
    .map(([id, m]) => ({ id, name: m.name, role: 'worker', release: m.release }));
  const home = via ? [{ id: via.home, name: homeName(s.fleet, via), role: 'home', release: s.home?.release ?? s.fleet.machines?.[via.home]?.release }] : [];
  return releaseGaps([...home, ...workers], s.release);
}
