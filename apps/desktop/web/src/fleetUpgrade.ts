import type { Bridge } from './bridge.js';
import { busyLine, outcomeOf, runHost, type HostRun } from './host.js';
import { fleetAdvice, fleetGaps, releaseOf } from './releases.js';
import type { App, AppStore } from './store/index.js';
import type { FleetUpgrade } from './store/host.js';

type Shell = { store: AppStore; bridge: Pick<Bridge, 'send'> };
type Read = Pick<App, 'release' | 'fleet' | 'via' | 'home' | 'machines'>;
type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The fleet's lock on its upgrade: the one window that holds it runs the upgrade, from its confirmation to its end, and loses
 *  it as that window goes. `claim` answers the release of the lock, or nothing while another window holds it. */
export type Locks = { claim(name: string): Promise<(() => void) | undefined>; held(name: string): Promise<boolean> };

/** The browser's Web Locks, which every window of an origin shares; none where the engine has none. */
export function webLocks(): Locks | undefined {
  const l = globalThis.navigator?.locks;
  if (!l) return undefined;
  return {
    claim: (name) => new Promise((resolve) => {
      l.request(name, { ifAvailable: true }, (lock) => (lock ? new Promise<void>((release) => resolve(release)) : (resolve(undefined), undefined))).catch(() => resolve(undefined));
    }),
    held: (name) => l.query().then((q) => !!q.held?.some((x) => x.name === name), () => false),
  };
}

const RECHECK_MS = 10_000;
// how long the machine just upgraded has to answer on the new release
const ANSWER_MS = 180_000;
const going = (u?: FleetUpgrade): boolean => u?.state === 'running' || u?.state === 'waiting';
const reached = (s: Read, id: string) => !!s.machines?.find((m) => m.id === id)?.ssh;
const online = (s: App) => s.status === 'online' && (!s.via || !!s.via.online);
const same = (a: FleetUpgrade['machines'], b: FleetUpgrade['machines']) => a.length === b.length && a.every((m, i) => m.id === b[i].id);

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

// an upgrade that went through says so: the new release answered there, nothing failed, nothing was put back, and Stop was not pressed
const through = (run: HostRun): boolean => !run.stopped && (run.code === 0 || run.code === 1)
  && run.steps.some((x) => x.step === 'probe' && x.status === 'ok') && !run.steps.some((x) => x.status === 'fail' || x.step === 'rollback');

// why a run that did not go through stopped the fleet's, with what its rollback left
function whyStopped(run: HostRun, fleet: App['fleet']): string {
  if (run.stopped) return outcomeOf(run, fleet).done ? 'Stop was pressed as its upgrade finished' : 'Stop was pressed';
  const failed = run.steps.filter((x) => x.status === 'fail').at(-1)?.detail ?? run.steps.find((x) => x.step === 'probe' && x.status !== 'ok')?.detail;
  const back = run.steps.find((x) => x.step === 'rollback')?.detail;
  const said = [failed, back].filter(Boolean).join('; ');
  return said || (run.steps.some((x) => x.step === 'probe') ? outcomeOf(run, fleet).text : 'its upgrade did not confirm the new release answers');
}

type Controller = {
  ask(): void; confirm(): Promise<void>; cancel(): void; dismiss(): Promise<void>; owns(u?: FleetUpgrade): boolean; stop(): void;
};
const controllers = new WeakMap<AppStore, Controller>();

/** Asks for an upgrade of every machine behind this Mac, one at a time; not while a window runs one. */
export const askFleetUpgrade = (store: AppStore): void => controllers.get(store)?.ask();
/** Starts the upgrade asked for, once the fleet still needs what was asked and this window holds the fleet's lock on it. */
export const confirmFleetUpgrade = (store: AppStore): Promise<void> => controllers.get(store)?.confirm() ?? Promise.resolve();
export const cancelFleetUpgrade = (store: AppStore): void => controllers.get(store)?.cancel();
/** Lets a stopped or cut-short run go, while no window runs it. */
export const dismissFleetUpgrade = (store: AppStore): Promise<void> => controllers.get(store)?.dismiss() ?? Promise.resolve();
/** Whether another window runs the upgrade this one shows. */
export const elsewhere = (store: AppStore, u?: FleetUpgrade): boolean => going(u) && !controllers.get(store)?.owns(u);

const windowId = (): string => {
  const fresh = Math.random().toString(36).slice(2);
  try { const id = globalThis.sessionStorage?.getItem('svall.window') ?? fresh; globalThis.sessionStorage?.setItem('svall.window', id); return id; } catch { return fresh; }
};

/**
 * Runs this window's upgrade of the fleet and shows any window's. A window that confirms takes the fleet's lock, or yields to
 * the window that holds it; it keeps the run's record under the fleet's home, which other windows and a reload read: a run whose
 * lock nobody holds was cut short. Before each machine the fleet's state is read again, and each machine that goes through is
 * waited on to answer on the new release before the next one goes; Stop, a failure or a rollback ends the run.
 */
export function followFleetUpgrade(o: Shell, opt: { storage?: Kept; locks?: Locks; me?: string } = {}): () => void {
  const storage = 'storage' in opt ? opt.storage : globalThis.localStorage;
  const locks = 'locks' in opt ? opt.locks : webLocks();
  const me = opt.me ?? windowId();
  let held: (() => void) | undefined;
  const st = () => o.store.getState();
  const key = (): string | undefined => { const h = st().shell?.home; return h ? `svall.fleetUpgrade@${h}` : undefined; };
  const read = (): FleetUpgrade | undefined => {
    const k = key();
    try { return k && storage ? JSON.parse(storage.getItem(k) ?? 'null') ?? undefined : undefined; } catch { return undefined; }
  };
  const write = (u?: FleetUpgrade) => {
    const k = key();
    try { if (k && storage) { if (u) storage.setItem(k, JSON.stringify(u)); else storage.removeItem(k); } } catch { /* the run goes on, unrecorded */ }
  };
  const owns = (u?: FleetUpgrade) => !!u && u.owner === me && !!held;
  // this window's own run, as it shows it and as it records it for the others
  const put = (u?: FleetUpgrade) => { st().setFleetUpgrade(u); write(u); };
  const letGo = () => { held?.(); held = undefined; };
  const stop = (u: FleetUpgrade, at: number, why: string) => { put({ ...u, at, state: 'stopped', why, since: undefined }); letGo(); };
  const finish = (u: FleetUpgrade) => { put(undefined); letGo(); st().showToast(`The fleet runs ${u.release}`, 'ok'); };

  // the first machine from `from` that still needs this upgrade goes, once the fleet's state as read now says so
  const launch = (u: FleetUpgrade, from: number) => {
    const s = st();
    const advice = fleetAdvice(s);
    const done = [...(u.done ?? [])];
    for (let at = from; at < u.machines.length; at++) {
      const m = u.machines[at];
      const a = advice.get(m.id);
      if (!a && releaseOf(s, m.id) === u.release) { done.push(m.name); continue; }
      const why = !online(s) ? 'this window does not follow the fleet' : a?.do === 'update-here' ? `it now runs ${a.release}, newer than this Mac`
        : a?.do === 'after-home' ? `it waits for ${a.home}` : a?.do === 'self' ? 'it dials in, and updates itself' : !a ? 'its release is not known'
          : a.target !== u.release ? `it now takes ${a.target}` : !reached(s, m.id) ? `this Mac has no ssh route to ${m.name}` : busyLine(s);
      if (why) { stop({ ...u, done }, at, why); return; }
      put({ ...u, at, done, state: 'running', since: undefined });
      s.toggleHost(true, m.name, undefined, m.id);
      runHost(o, 'upgrade', { name: m.name, id: m.id });
      return;
    }
    finish(u);
  };

  // the machine just upgraded answering on the new release lets the next one go
  const advance = (u: FleetUpgrade, now = Date.now()) => {
    const s = st();
    const m = u.machines[u.at];
    if (!online(s) || releaseOf(s, m.id) !== u.release) {
      if (now - (u.since ?? now) > ANSWER_MS) stop(u, u.at, `${m.name} has not answered on ${u.release} yet`);
      return;
    }
    const done = [...(u.done ?? []), m.name];
    if (u.at + 1 === u.machines.length) finish({ ...u, done });
    else launch({ ...u, done }, u.at + 1);
  };

  // what another window, or this one before a reload, left: shown, and read as cut short where no window holds the lock
  let reading = false;
  const sync = async () => {
    if (reading || owns(st().fleetUpgrade)) return;
    reading = true;
    try {
      const r = read();
      const shown = st().fleetUpgrade;
      if (shown?.state === 'asking') return;
      if (!r) { if (shown) st().setFleetUpgrade(undefined); return; }
      if (going(r)) {
        const live = locks ? await locks.held(key()!) : r.owner !== me;
        if (st().fleetUpgrade?.state === 'asking' || owns(st().fleetUpgrade)) return;
        if (live) { st().setFleetUpgrade(r); return; }
        const cut: FleetUpgrade = { ...r, state: 'interrupted', was: r.state as 'running' | 'waiting', since: undefined };
        write(cut);
        st().setFleetUpgrade(cut);
        return;
      }
      st().setFleetUpgrade(r);
    } finally { reading = false; }
  };

  const c: Controller = {
    owns,
    ask: () => {
      const s = st();
      if (going(s.fleetUpgrade)) { s.showToast('Another window is upgrading the fleet'); return; }
      const machines = upgradable(s);
      if (!s.release || !machines.length) return;
      s.setFleetUpgrade({ id: Math.random().toString(36).slice(2), release: s.release, machines, at: 0, state: 'asking' });
    },
    confirm: async () => {
      const u = st().fleetUpgrade;
      if (u?.state !== 'asking') return;
      const s = st();
      const machines = upgradable(s);
      // the ask shows what the fleet needed as it opened: one that has moved on since is asked again
      if (!machines.length) { s.setFleetUpgrade(undefined); s.showToast('No machine needs this upgrade any more'); return; }
      if (s.release !== u.release || !same(machines, u.machines)) { s.setFleetUpgrade({ ...u, release: s.release!, machines, changed: true }); return; }
      const busy = busyLine(s);
      if (busy) { s.showToast(busy); return; }
      const name = key();
      const r = read();
      // with no fleet home to keep the run under there is no other window to share it with
      const release = !name ? () => undefined : locks ? await locks.claim(name) : going(r) && r!.owner !== me ? undefined : () => undefined;
      if (!release) { st().setFleetUpgrade(undefined); st().showToast('Another window is upgrading the fleet'); await sync(); return; }
      if (st().fleetUpgrade !== u) { release(); return; }
      held = release;
      launch({ ...u, state: 'running', owner: me, changed: undefined }, 0);
    },
    cancel: () => { st().setFleetUpgrade(undefined); void sync(); },
    dismiss: async () => {
      const u = st().fleetUpgrade;
      if (!u || going(u)) return;
      if (!(locks && key() && await locks.held(key()!))) write(undefined);
      st().setFleetUpgrade(undefined);
    },
    stop: () => letGo(),
  };
  controllers.set(o.store, c);

  const off = o.store.subscribe((s, prev) => {
    if (s.shell?.home !== prev.shell?.home) void sync();
    const u = s.fleetUpgrade;
    if (!owns(u) || !u) return;
    const run = s.host;
    if (u.state === 'running' && prev.host?.running && run && !run.running && run.op === 'upgrade' && run.args.id === u.machines[u.at].id) {
      if (!through(run)) stop(u, u.at, whyStopped(run, s.fleet));
      else put({ ...u, state: 'waiting', since: Date.now() });
      return;
    }
    if (u.state === 'waiting' && (u !== prev.fleetUpgrade || s.fleet !== prev.fleet || s.home !== prev.home || s.via !== prev.via || s.status !== prev.status)) {
      queueMicrotask(() => { const now = st().fleetUpgrade; if (now?.state === 'waiting' && owns(now)) advance(now); });
    }
  });
  const onStorage = (e: StorageEvent) => { if (e.key === key()) void sync(); };
  globalThis.addEventListener?.('storage', onStorage);
  const tick = setInterval(() => {
    const u = st().fleetUpgrade;
    if (owns(u) && u!.state === 'waiting') advance(u!);
    else void sync();
  }, RECHECK_MS);
  void sync();
  return () => { clearInterval(tick); off(); globalThis.removeEventListener?.('storage', onStorage); letGo(); controllers.delete(o.store); };
}
