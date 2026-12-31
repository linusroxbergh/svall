import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import type { HostStep } from '../src/bridge.js';
import { askFleetUpgrade, confirmFleetUpgrade, dismissFleetUpgrade, followFleetUpgrade, upgradable, type Locks } from '../src/fleetUpgrade.js';
import { noRoute } from '../src/releases.js';
import { createAppStore, type AppStore } from '../src/store/index.js';
import { fleet } from './fixtures.js';

const ME = 'aaaaaaaa-0000-4000-8000-000000000000' as MachineId;
const HOME = 'bbbbbbbb-0000-4000-8000-000000000000' as MachineId;
const BOX = 'cccccccc-0000-4000-8000-000000000000' as MachineId;
const VAULT = 'dddddddd-0000-4000-8000-000000000000' as MachineId;
const KEY = 'svall.fleetUpgrade@/tmp/fleet-x';

// what every window of one browser shares: its storage and its locks
const browser = () => {
  const m = new Map<string, string>();
  const holders = new Set<string>();
  const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
  const locks: Locks = {
    claim: (name) => Promise.resolve(holders.has(name) ? undefined : (holders.add(name), () => { holders.delete(name); })),
    held: (name) => Promise.resolve(holders.has(name)),
  };
  return { m, storage, locks, holders, record: () => JSON.parse(m.get(KEY) ?? 'null') };
};
const stops: (() => void)[] = [];
afterEach(() => { for (const s of stops.splice(0)) s(); });
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise<void>((r) => setTimeout(r, 0)); };

// a window on a far home on v1.5.0, with two workers behind this Mac's v1.8.0 and this Mac itself
const world = (o: { newer?: boolean; on?: ReturnType<typeof browser>; me?: string } = {}) => {
  const store = createAppStore();
  const send = vi.fn();
  const on = o.on ?? browser();
  const f = fleet();
  f.machines = {
    [ME]: { name: 'mac', reachable: true, since: 0, release: 'v1.8.0' },
    [BOX]: { name: 'box', reachable: true, since: 0, release: 'v1.7.0' },
    [VAULT]: { name: 'vault', reachable: true, since: 0, release: o.newer ? 'v1.9.0' : 'v1.6.0' },
  };
  store.getState().setFleet(f);
  store.getState().setStatus('online');
  store.getState().setVia({ machine: ME, home: HOME, name: 'studio', online: true });
  store.getState().setHome({ name: 'studio', state: 'connected', release: 'v1.5.0' });
  store.getState().setRelease('v1.8.0');
  store.getState().setShell({ type: 'shell.info', home: '/tmp/fleet-x', log: [], op: false } as never);
  store.getState().setMachines([HOME, BOX, VAULT].map((id, i) => ({ name: ['studio', 'box', 'vault'][i], id, ssh: `ada@${i}`, platform: 'linux-x64' })));
  stops.push(followFleetUpgrade({ store, bridge: { send } }, { storage: on.storage, locks: on.locks, me: o.me ?? Math.random().toString(36) }));
  const starts = () => send.mock.calls.map(([m]) => m).filter((m) => m.type === 'host.start').map((m) => m.args.name);
  return { store, send, on, starts };
};
const begin = async (store: AppStore) => { askFleetUpgrade(store); await confirmFleetUpgrade(store); };
// a run's end as the shell reports it: the new release answered there, unless `steps` say otherwise
const ends = async (store: AppStore, code = 0, steps: HostStep[] = [{ step: 'probe', status: 'ok', detail: 'answers' }]) => {
  for (const e of steps) store.getState().hostStep('upgrade', e);
  store.getState().hostDone('upgrade', code);
  await settle();
};
const answers = async (store: AppStore, id: MachineId, release: string) => {
  if (id === HOME) store.getState().setHome({ ...store.getState().home!, release });
  else store.getState().setFleet({ ...store.getState().fleet, machines: { ...store.getState().fleet.machines, [id]: { ...store.getState().fleet.machines![id], release } } });
  await settle();
};

describe('an upgrade of the fleet', () => {
  it('takes the home first, then each worker behind this Mac, and none while one is ahead of it', () => {
    expect(upgradable(world().store.getState()).map((m) => m.name)).toEqual(['studio', 'box', 'vault']);
    expect(upgradable(world({ newer: true }).store.getState())).toEqual([]);
    const { store } = world();
    store.getState().setMachines([{ name: 'studio', id: HOME, ssh: 'ada@studio', platform: 'linux-x64' }, { name: 'vault', id: VAULT, platform: 'darwin-arm64' }]);
    expect(upgradable(store.getState()).map((m) => m.name)).toEqual(['studio']);
  });

  it('says how to upgrade a machine this Mac has no ssh route to, by its id and in this fleet, once its list is read, and nothing where it has one', () => {
    const up = { do: 'upgrade', target: 'v1.8.0' } as const;
    const listed = [{ name: 'box', id: BOX, ssh: 'ada@box', platform: 'linux-x64' }];
    const via = { machine: ME, home: HOME, online: true as const };
    const shell = (home: string) => ({ type: 'shell.info', home, log: [], op: false }) as never;
    expect(noRoute({ via, machines: listed }, up, BOX)).toBeUndefined();
    expect(noRoute({ via, machines: undefined }, up, HOME)).toBeUndefined();
    expect(noRoute({ via, machines: listed, machinesError: 'unread' }, up, HOME)).toBeUndefined();
    expect(noRoute({ via, machines: listed }, { do: 'after-home', home: 'studio' }, VAULT)).toBeUndefined();
    expect(noRoute({ via, machines: listed, shell: shell('/Users/ada/.svall') }, up, HOME)).toBe(`run svall host upgrade ${HOME} on a Mac with an ssh route to it`);
    expect(noRoute({ via, machines: listed, shell: shell('/Users/ada/.svall-work') }, up, HOME))
      .toBe(`run svall -p work host upgrade ${HOME} on a Mac with an ssh route to it, with -p naming this fleet there`);
    expect(noRoute({ machines: listed }, up, VAULT)).toBe('add it again with Add machine…');
  });

  it('goes to the next machine once the one before answers, waits on the last too, and ends once it has', async () => {
    const { store, starts, on } = world();
    await begin(store);
    expect(store.getState().fleetUpgrade).toMatchObject({ at: 0, state: 'running' });
    expect(on.holders.size).toBe(1);
    // a run that leaves something to fix there went through, once the new release answered
    await ends(store, 1, [{ step: 'probe', status: 'ok', detail: 'answers' }, { step: 'claude', status: 'warn', detail: 'not logged in', action: 'ssh studio, then claude auth login' }]);
    expect(store.getState().fleetUpgrade).toMatchObject({ at: 0, state: 'waiting' });
    expect(starts()).toEqual([HOME]);
    await answers(store, HOME, 'v1.8.0');
    expect(starts()).toEqual([HOME, BOX]);
    await ends(store);
    await answers(store, BOX, 'v1.8.0');
    await ends(store);
    // the last machine is waited on as each before it was, and names itself meanwhile
    expect(store.getState().fleetUpgrade).toMatchObject({ at: 2, state: 'waiting', done: ['studio', 'box'] });
    await answers(store, VAULT, 'v1.8.0');
    expect(store.getState().fleetUpgrade).toBeUndefined();
    expect(store.getState().toast).toMatchObject({ text: 'The fleet runs v1.8.0' });
    expect([on.holders.size, on.record()]).toEqual([0, null]);
  });

  it('names the machine it waited on when that one does not answer in time', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
    try {
      const { store } = world();
      await begin(store);
      await ends(store);
      vi.setSystemTime(Date.now() + 200_000);
      vi.advanceTimersByTime(10_000);
      expect(store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', at: 0, why: 'studio has not answered on v1.8.0 yet' });
    } finally { vi.useRealTimers(); }
  });

  it('waits while the home is away after its own upgrade', async () => {
    const { store, starts } = world();
    await begin(store);
    store.getState().setVia({ machine: ME, home: HOME, name: 'studio' });
    await ends(store);
    await answers(store, HOME, 'v1.8.0');
    expect(starts()).toEqual([HOME]);
    store.getState().setVia({ machine: ME, home: HOME, name: 'studio', online: true });
    await settle();
    expect(starts()).toEqual([HOME, BOX]);
  });

  it('reads the fleet again before each machine: passes one already upgraded, stops at one now ahead of this Mac', async () => {
    const { store, starts } = world();
    await begin(store);
    await ends(store);
    await answers(store, BOX, 'v1.8.0');
    await answers(store, VAULT, 'v1.9.0');
    await answers(store, HOME, 'v1.8.0');
    expect(starts()).toEqual([HOME]);
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', at: 2, done: ['studio', 'box'], why: 'it now runs v1.9.0, newer than this Mac' });
  });

  it('asks again where the fleet moved on while the ask was open, and starts nothing it no longer needs', async () => {
    const { store, starts } = world();
    askFleetUpgrade(store);
    await answers(store, HOME, 'v1.8.0');
    await confirmFleetUpgrade(store);
    expect(starts()).toEqual([]);
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'asking', changed: true, machines: [{ name: 'box' }, { name: 'vault' }] });
    await confirmFleetUpgrade(store);
    expect(starts()).toEqual([BOX]);
  });

  it('ends at Stop, whatever the run then reports, and lets the lock go', async () => {
    const { store, starts, on } = world();
    await begin(store);
    store.getState().hostStopping();
    await ends(store, 0);
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', at: 0, why: 'Stop was pressed as its upgrade finished' });
    await answers(store, HOME, 'v1.8.0');
    expect([starts(), on.holders.size]).toEqual([[HOME], 0]);
  });

  it('stops where a run did not show the new release answering, and says what its rollback left', async () => {
    const { store } = world();
    await begin(store);
    await ends(store, 1, [{ step: 'claude', status: 'warn', detail: 'not logged in', action: 'ssh studio, then claude auth login' }]);
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', why: 'its upgrade did not confirm the new release answers' });
    const b = world();
    await begin(b.store);
    await ends(b.store, 1, [{ step: 'probe', status: 'warn', detail: 'does not answer' }, { step: 'rollback', status: 'warn', detail: 'on v1.8.0; v1.5.0 could not be put back' }]);
    expect(b.store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', why: 'does not answer; on v1.8.0; v1.5.0 could not be put back' });
  });

  it('is run by one window of the fleet: two already open cannot both start it, and the other shows it', async () => {
    const on = browser();
    const a = world({ on });
    const b = world({ on });
    askFleetUpgrade(a.store);
    askFleetUpgrade(b.store);
    await confirmFleetUpgrade(a.store);
    await confirmFleetUpgrade(b.store);
    expect([a.starts(), b.starts()]).toEqual([[HOME], []]);
    expect(b.store.getState().toast).toMatchObject({ text: 'Another window is upgrading the fleet' });
    expect(b.store.getState().fleetUpgrade).toMatchObject({ state: 'running', at: 0 });
    // an ask in the other window leaves the record of the run as it is
    expect(on.record()).toMatchObject({ state: 'running' });
    // nor can the other dismiss it
    await dismissFleetUpgrade(b.store);
    expect(on.record()).toMatchObject({ state: 'running' });
  });

  it('reads a run no window holds as cut short where it was, waiting or upgrading, and starts nothing', async () => {
    const on = browser();
    const a = world({ on });
    await begin(a.store);
    await ends(a.store);
    // the window running it goes, its lock with it
    on.holders.clear();
    const b = world({ on });
    await settle();
    expect(b.store.getState().fleetUpgrade).toMatchObject({ state: 'interrupted', was: 'waiting', at: 0 });
    expect(b.starts()).toEqual([]);
    await dismissFleetUpgrade(b.store);
    expect([b.store.getState().fleetUpgrade, on.record()]).toEqual([undefined, null]);
  });
});
