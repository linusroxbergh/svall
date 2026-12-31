import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import { askFleetUpgrade, followFleetUpgrade, upgradable, upgradeAt } from '../src/fleetUpgrade.js';
import type { HostStep } from '../src/bridge.js';
import { createAppStore, type AppStore } from '../src/store/index.js';
import { fleet } from './fixtures.js';

const ME = 'aaaaaaaa-0000-4000-8000-000000000000' as MachineId;
const HOME = 'bbbbbbbb-0000-4000-8000-000000000000' as MachineId;
const BOX = 'cccccccc-0000-4000-8000-000000000000' as MachineId;
const VAULT = 'dddddddd-0000-4000-8000-000000000000' as MachineId;
const KEY = 'svall.fleetUpgrade@/tmp/fleet-x';

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m }; };
const stops: (() => void)[] = [];
afterEach(() => { for (const s of stops.splice(0)) s(); });

// a window on a far home on v1.5.0, with two workers behind this Mac's v1.8.0 and this Mac itself
const world = (o: { newer?: boolean; storage?: ReturnType<typeof memory> } = {}) => {
  const store = createAppStore();
  const send = vi.fn();
  const storage = o.storage ?? memory();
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
  stops.push(followFleetUpgrade({ store, bridge: { send } }, storage));
  const starts = () => send.mock.calls.map(([m]) => m).filter((m) => m.type === 'host.start').map((m) => m.args.name);
  return { store, send, storage, starts };
};
const settle = () => new Promise<void>((r) => setTimeout(r, 0));
const begin = (w: { store: AppStore; send: (m: never) => void }) => { askFleetUpgrade(w.store); upgradeAt({ store: w.store, bridge: { send: w.send } }, w.store.getState().fleetUpgrade!); };
// a run's end as the shell reports it: the new release answered there, unless `steps` say otherwise
const ends = async (store: AppStore, code = 0, steps: HostStep[] = [{ step: 'probe', status: 'ok', detail: 'answers' }]) => {
  for (const e of steps) store.getState().hostStep('upgrade', e);
  store.getState().hostDone('upgrade', code);
  await settle();
};
const answers = (store: AppStore, id: MachineId, release: string) => {
  if (id === HOME) store.getState().setHome({ ...store.getState().home!, release });
  else store.getState().setFleet({ ...store.getState().fleet, machines: { ...store.getState().fleet.machines, [id]: { ...store.getState().fleet.machines![id], release } } });
};

describe('an upgrade of the fleet', () => {
  it('takes the home first, then each worker behind this Mac, and none while one is ahead of it', () => {
    expect(upgradable(world().store.getState()).map((m) => m.name)).toEqual(['studio', 'box', 'vault']);
    expect(upgradable(world({ newer: true }).store.getState())).toEqual([]);
    const { store } = world();
    store.getState().setMachines([{ name: 'studio', id: HOME, ssh: 'ada@studio', platform: 'linux-x64' }, { name: 'vault', id: VAULT, platform: 'darwin-arm64' }]);
    expect(upgradable(store.getState()).map((m) => m.name)).toEqual(['studio']);
  });

  it('goes to the next machine only once the one before answers on the new release, and ends once the last has', async () => {
    const w = world();
    const { store, starts } = w;
    begin(w);
    expect(store.getState().fleetUpgrade).toMatchObject({ at: 0, state: 'running' });
    // a run that leaves something to fix there went through, once the new release answered
    await ends(store, 1, [{ step: 'probe', status: 'ok', detail: 'answers' }, { step: 'claude', status: 'warn', detail: 'not logged in', action: 'ssh studio, then claude auth login' } as never]);
    expect(store.getState().fleetUpgrade).toMatchObject({ at: 1, state: 'waiting', done: ['studio'] });
    expect(starts()).toEqual([HOME]);
    answers(store, HOME, 'v1.8.0');
    await settle();
    expect(starts()).toEqual([HOME, BOX]);
    await ends(store);
    answers(store, BOX, 'v1.8.0');
    await settle();
    await ends(store);
    answers(store, VAULT, 'v1.8.0');
    await settle();
    expect(store.getState().fleetUpgrade).toBeUndefined();
    expect(store.getState().toast).toMatchObject({ text: 'The fleet runs v1.8.0' });
  });

  it('waits while the home is away after its own upgrade, and says what it saw once back', async () => {
    const w = world();
    const { store, starts } = w;
    begin(w);
    store.getState().setVia({ machine: ME, home: HOME, name: 'studio' });
    await ends(store);
    answers(store, HOME, 'v1.8.0');
    await settle();
    expect(starts()).toEqual([HOME]);
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'waiting' });
    store.getState().setVia({ machine: ME, home: HOME, name: 'studio', online: true });
    await settle();
    expect(starts()).toEqual([HOME, BOX]);
  });

  it('passes a machine already on the new release, and stops at one now ahead of this Mac', async () => {
    const w = world();
    const { store, starts } = w;
    begin(w);
    await ends(store);
    answers(store, BOX, 'v1.8.0');
    answers(store, VAULT, 'v1.9.0');
    answers(store, HOME, 'v1.8.0');
    await settle();
    expect(starts()).toEqual([HOME]);
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', at: 2, done: ['studio', 'box'], why: 'it now runs v1.9.0, newer than this Mac' });
  });

  it('ends at Stop, whatever the run then reports', async () => {
    const w = world();
    const { store, starts } = w;
    begin(w);
    store.getState().hostStopping();
    await ends(store, 0);
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', at: 0, why: 'Stop was pressed as its upgrade finished' });
    answers(store, HOME, 'v1.8.0');
    await settle();
    expect(starts()).toEqual([HOME]);
  });

  it('stops where a run did not show the new release answering, and says what its rollback left', async () => {
    const w = world();
    const { store } = w;
    begin(w);
    await ends(store, 1, [{ step: 'claude', status: 'warn', detail: 'not logged in', action: 'ssh studio, then claude auth login' } as never]);
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', why: 'its upgrade did not confirm the new release answers' });
    const b = world();
    begin(b);
    await ends(b.store, 1, [{ step: 'probe', status: 'warn', detail: 'does not answer' }, { step: 'rollback', status: 'warn', detail: 'on v1.8.0; v1.5.0 could not be put back' }]);
    expect(b.store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', why: 'does not answer; on v1.8.0; v1.5.0 could not be put back' });
  });

  it('stops before it starts while another run holds the panel', () => {
    const { store, starts } = world();
    store.getState().hostStarted('doctor', { name: 'box' });
    begin({ store, send: vi.fn() });
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', why: expect.stringContaining('box') });
    expect(starts()).toEqual([]);
  });

  it('keeps its record under the fleet, so a reload reads it as cut short where it was, and starts nothing', async () => {
    const storage = memory();
    const a = world({ storage });
    begin(a);
    expect(JSON.parse(storage.m.get(KEY)!)).toMatchObject({ state: 'running', at: 0 });
    const mine = JSON.parse(storage.m.get(KEY)!).owner as string;
    // the window that ran it is gone: its beat is old
    storage.setItem(KEY, JSON.stringify({ ...JSON.parse(storage.m.get(KEY)!), owner: 'gone', beat: Date.now() - 60_000 }));
    const b = world({ storage });
    expect(b.store.getState().fleetUpgrade).toMatchObject({ state: 'interrupted', at: 0, machines: [{ name: 'studio' }, { name: 'box' }, { name: 'vault' }] });
    expect(b.starts()).toEqual([]);
    // this window's own record, its beat still fresh, as after a reload of it
    storage.setItem(KEY, JSON.stringify({ ...JSON.parse(storage.m.get(KEY)!), state: 'running', owner: mine, beat: Date.now() }));
    const c = world({ storage });
    expect(c.store.getState().fleetUpgrade).toMatchObject({ state: 'interrupted' });
  });

  it('is run by one window at a time: another shows it and starts none of its own', () => {
    const storage = memory();
    const a = world({ storage });
    begin(a);
    // as another window reads it: owned elsewhere, and still marked as alive
    storage.setItem(KEY, JSON.stringify({ ...JSON.parse(storage.m.get(KEY)!), owner: 'other', beat: Date.now() }));
    const b = world({ storage });
    expect(b.store.getState().fleetUpgrade).toMatchObject({ state: 'running', owner: 'other' });
    askFleetUpgrade(b.store);
    expect(b.store.getState().fleetUpgrade?.state).toBe('running');
    expect(b.starts()).toEqual([]);
  });
});
