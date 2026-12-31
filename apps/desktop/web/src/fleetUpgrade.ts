import type { Bridge } from './bridge.js';
import { busyLine, outcomeOf, runHost, type HostRun } from './host.js';
import { fleetAdvice, fleetGaps, releaseOf } from './releases.js';
import type { App, AppStore } from './store/index.js';
import type { FleetUpgrade } from './store/host.js';

type Shell = { store: AppStore; bridge: Pick<Bridge, 'send'> };
type Read = Pick<App, 'release' | 'fleet' | 'via' | 'home' | 'machines'>;

// this window, which owns a run it starts, by an id its tab keeps through a reload; its beat says it still lives to another window
const ME = ((): string => {
  const fresh = Math.random().toString(36).slice(2);
  try { const id = globalThis.sessionStorage?.getItem('svall.window') ?? fresh; globalThis.sessionStorage?.setItem('svall.window', id); return id; } catch { return fresh; }
})();
const BEAT_MS = 10_000;
const STALE_MS = 30_000;
// how long the machine just upgraded has to answer on the new release before the next one goes
const ANSWER_MS = 180_000;
const keyOf = (home: string) => `svall.fleetUpgrade@${home}`;
const reached = (s: Read, id: string) => !!s.machines?.find((m) => m.id === id)?.ssh;

/** The machines one upgrade of the fleet takes to the release `releaseAdvice` gives each, home first: those it has upgraded
 *  from here, and the workers waiting on a home that goes first in the same run, each by an ssh route this Mac's list names;
 *  none while one runs a newer release, which this Mac is to update to first. */
export function upgradable(s: Read): FleetUpgrade['machines'] {
  const advice = fleetAdvice(s);
  if ([...advice.values()].some((a) => a.do === 'update-here')) return [];
  const taken = fleetGaps(s).filter((g) => advice.get(g.id)?.do === 'upgrade' && reached(s, g.id));
  const homeGoes = taken.some((g) => g.home);
  return fleetGaps(s).filter((g) => (advice.get(g.id)?.do === 'upgrade' || (homeGoes && advice.get(g.id)?.do === 'after-home')) && reached(s, g.id))
    .map(({ id, name, home }) => ({ id, name, home }));
}

/** A run of the fleet's upgrade another window holds and still marks as alive. */
export const elsewhere = (u?: FleetUpgrade): boolean => !!u && (u.state === 'running' || u.state === 'waiting') && u.owner !== ME;

/** Asks for an upgrade of every machine behind this Mac, one at a time; not while another window runs one. */
export function askFleetUpgrade(store: AppStore): void {
  const s = store.getState();
  const machines = upgradable(s);
  if (elsewhere(s.fleetUpgrade) || !s.release || !machines.length) return;
  s.setFleetUpgrade({ release: s.release, machines, at: 0, state: 'asking' });
}

/** Runs the upgrade of the machine `u` is at, in the panel that follows it. */
export function upgradeAt(o: Shell, u: FleetUpgrade): void {
  const s = o.store.getState();
  const m = u.machines[u.at];
  const busy = busyLine(s);
  if (busy) { s.setFleetUpgrade({ ...u, state: 'stopped', why: busy }); return; }
  s.setFleetUpgrade({ ...u, state: 'running', why: undefined, owner: ME, beat: Date.now(), since: undefined });
  s.toggleHost(true, m.name);
  runHost(o, 'upgrade', { name: m.name, id: m.id });
}

// an upgrade that went through says so: the new release answered there, nothing failed, nothing was put back, and Stop was not pressed
const through = (run: HostRun): boolean => !run.stopped && (run.code === 0 || run.code === 1)
  && run.steps.some((x) => x.step === 'probe' && x.status === 'ok') && !run.steps.some((x) => x.status === 'fail' || x.step === 'rollback');

// why a run that did not go through stopped the fleet's, with what its rollback left
function whyStopped(run: HostRun, fleet: App['fleet']): string {
  if (run.stopped) return outcomeOf(run, fleet).done ? 'Stop was pressed as its upgrade finished' : 'Stop was pressed';
  const failed = run.steps.filter((x) => x.status === 'fail').at(-1)?.detail ?? run.steps.find((x) => x.step === 'probe' && x.status !== 'ok')?.detail;
  const back = run.steps.find((x) => x.step === 'rollback')?.detail;
  const said = [failed ?? (back ? 'the new release did not answer' : undefined), back].filter(Boolean).join('; ');
  return said || (run.steps.some((x) => x.step === 'probe') ? outcomeOf(run, fleet).text : 'its upgrade did not confirm the new release answers');
}

/** The next machine to run, once the one before answers on the new release and the window follows the fleet again; machines
 *  already on it are passed, and one the fleet's state no longer has upgraded from here stops the run, saying why. */
function next(o: Shell, u: FleetUpgrade, now: number): void {
  const s = o.store.getState();
  if (busyLine(s)) return;
  const prev = u.machines[u.at - 1];
  const online = s.status === 'online' && (!s.via || !!s.via.online);
  const answered = !prev || (online && releaseOf(s, prev.id) === u.release);
  if (!answered) {
    if (now - (u.since ?? now) > ANSWER_MS) s.setFleetUpgrade({ ...u, state: 'stopped', why: `${prev!.name} has not answered on ${u.release} yet` });
    return;
  }
  const advice = fleetAdvice(s);
  const done = [...(u.done ?? [])];
  for (let at = u.at; at < u.machines.length; at++) {
    const m = u.machines[at];
    const a = advice.get(m.id);
    if (!a && releaseOf(s, m.id) === u.release) { done.push(m.name); continue; }
    const why = a?.do === 'update-here' ? `it now runs ${a.release}, newer than this Mac` : a?.do === 'after-home' ? `it waits for ${a.home}`
      : a?.do === 'self' ? 'it dials in, and updates itself' : !a ? 'its release is not known' : !reached(s, m.id) ? `this Mac has no ssh route to ${m.name}` : undefined;
    if (why) { s.setFleetUpgrade({ ...u, at, done, state: 'stopped', why }); return; }
    upgradeAt(o, { ...u, at, done });
    return;
  }
  s.setFleetUpgrade(undefined);
  s.showToast(`The fleet runs ${u.release}`, 'ok');
}

/** Follows this window's upgrade of the fleet: each machine's run that goes through waits for it to answer on the new release,
 *  then the next goes; Stop, a failure or a rollback ends it. The run's record outlives the window under the fleet's home, so a
 *  reload says it was cut short rather than losing it, and another window does not start one of its own meanwhile. */
export function followFleetUpgrade(o: Shell, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = globalThis.localStorage): () => void {
  let loaded: string | undefined;
  const save = (s: App) => {
    const home = s.shell?.home;
    if (!home || !storage) return;
    const u = s.fleetUpgrade;
    try {
      if (!u || u.state === 'asking') storage.removeItem(keyOf(home));
      else if (!elsewhere(u)) storage.setItem(keyOf(home), JSON.stringify(u));
    } catch { /* the run goes on, unrecorded */ }
  };
  // a record this window left as it ran, before a reload, is cut short, as is one a window gone left; one another window still
  // marks is that window's; one stopped stays to be read
  const load = (s: App) => {
    const home = s.shell?.home;
    if (!home || loaded === home) return;
    loaded = home;
    let u: FleetUpgrade | undefined;
    try { u = JSON.parse(storage?.getItem(keyOf(home)) ?? 'null') ?? undefined; } catch { /* none to read */ }
    if (!u) return;
    const live = (u.state === 'running' || u.state === 'waiting') && u.owner !== ME && Date.now() - (u.beat ?? 0) < STALE_MS;
    s.setFleetUpgrade(live || u.state === 'stopped' || u.state === 'interrupted' ? u : { ...u, state: 'interrupted' });
  };
  const tick = () => {
    const s = o.store.getState();
    const u = s.fleetUpgrade;
    if (!u) return;
    if (elsewhere(u)) {
      let held: FleetUpgrade | undefined;
      try { held = JSON.parse(storage?.getItem(keyOf(s.shell?.home ?? '')) ?? 'null') ?? undefined; } catch { /* as it was */ }
      if (!held) s.setFleetUpgrade(undefined);
      else if (Date.now() - (held.beat ?? 0) >= STALE_MS && (held.state === 'running' || held.state === 'waiting')) s.setFleetUpgrade({ ...held, state: 'interrupted' });
      else s.setFleetUpgrade(held);
      return;
    }
    if (u.state === 'running' || u.state === 'waiting') s.setFleetUpgrade({ ...u, beat: Date.now() });
    if (u.state === 'waiting') next(o, u, Date.now());
  };
  const beat = setInterval(tick, BEAT_MS);
  load(o.store.getState());
  const off = o.store.subscribe((s, prev) => {
    load(s);
    if (s.fleetUpgrade !== prev.fleetUpgrade) save(s);
    const u = s.fleetUpgrade;
    if (!u || elsewhere(u)) return;
    const run = s.host;
    if (u.state === 'running' && prev.host?.running && run && !run.running && run.op === 'upgrade' && run.args.id === u.machines[u.at].id) {
      if (!through(run)) { s.setFleetUpgrade({ ...u, state: 'stopped', why: whyStopped(run, s.fleet) }); return; }
      o.store.getState().setFleetUpgrade({ ...u, at: u.at + 1, state: 'waiting', done: [...(u.done ?? []), u.machines[u.at].name], since: Date.now() });
      return;
    }
    // the window following the fleet again, or the machine just upgraded answering, lets the next one go
    if (u.state === 'waiting' && (u !== prev.fleetUpgrade || s.fleet !== prev.fleet || s.home !== prev.home || s.via !== prev.via || s.status !== prev.status || s.host !== prev.host)) queueMicrotask(() => {
      const now = o.store.getState().fleetUpgrade;
      if (now?.state === 'waiting') next(o, now, Date.now());
    });
  });
  return () => { clearInterval(beat); off(); };
}
