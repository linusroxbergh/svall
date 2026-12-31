import type { Bridge } from './bridge.js';
import { busyLine, outcomeOf, runHost } from './host.js';
import { fleetAdvice, fleetGaps } from './releases.js';
import type { App, AppStore } from './store/index.js';
import type { FleetUpgrade } from './store/host.js';

type Shell = { store: AppStore; bridge: Pick<Bridge, 'send'> };

/** The machines one upgrade of the fleet takes to the release `releaseAdvice` gives each, home first: those it has upgraded
 *  from here, and the workers waiting on a home that goes first in the same run, each by an ssh route this Mac's list names;
 *  none while one runs a newer release, which this Mac is to update to first. */
export function upgradable(s: Pick<App, 'release' | 'fleet' | 'via' | 'home' | 'machines'>): FleetUpgrade['machines'] {
  const advice = fleetAdvice(s);
  if ([...advice.values()].some((a) => a.do === 'update-here')) return [];
  const reached = (id: string) => !!s.machines?.find((m) => m.id === id)?.ssh;
  const taken = fleetGaps(s).filter((g) => advice.get(g.id)?.do === 'upgrade' && reached(g.id));
  const homeGoes = taken.some((g) => g.home);
  return fleetGaps(s).filter((g) => (advice.get(g.id)?.do === 'upgrade' || (homeGoes && advice.get(g.id)?.do === 'after-home')) && reached(g.id))
    .map(({ id, name, home }) => ({ id, name, home }));
}

/** Asks for an upgrade of every machine behind this Mac, one at a time. */
export function askFleetUpgrade(store: AppStore): void {
  const s = store.getState();
  const machines = upgradable(s);
  if (s.release && machines.length) s.setFleetUpgrade({ release: s.release, machines, at: 0, state: 'asking' });
}

/** Runs the upgrade of the machine `u` is at, in the panel that follows it. */
export function upgradeAt(o: Shell, u: FleetUpgrade): void {
  const s = o.store.getState();
  const m = u.machines[u.at];
  const busy = busyLine(s);
  if (busy) { s.setFleetUpgrade({ ...u, state: 'stopped', why: busy }); return; }
  s.setFleetUpgrade({ ...u, state: 'running', why: undefined });
  s.toggleHost(true, m.name);
  runHost(o, 'upgrade', { name: m.name, id: m.id });
}

/** Each upgrade of the fleet's that ends goes on to the next machine, or stops at one that did not go through, leaving the rest. */
export function followFleetUpgrade(o: Shell): () => void {
  return o.store.subscribe((s, prev) => {
    const u = s.fleetUpgrade;
    const run = s.host;
    if (u?.state !== 'running' || !prev.host?.running || !run || run.running || run.op !== 'upgrade' || run.args.id !== u.machines[u.at].id) return;
    const out = outcomeOf(run, s.fleet);
    if (out.failed) { s.setFleetUpgrade({ ...u, state: 'stopped', why: run.steps.filter((x) => x.status === 'fail').at(-1)?.detail ?? out.text }); return; }
    if (u.at + 1 === u.machines.length) { s.setFleetUpgrade(undefined); return; }
    queueMicrotask(() => upgradeAt(o, { ...u, at: u.at + 1 }));
  });
}
