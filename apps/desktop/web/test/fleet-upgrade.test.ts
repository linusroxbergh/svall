import { describe, expect, it, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import { askFleetUpgrade, followFleetUpgrade, upgradable, upgradeAt } from '../src/fleetUpgrade.js';
import { createAppStore } from '../src/store/index.js';
import { fleet } from './fixtures.js';

const ME = 'aaaaaaaa-0000-4000-8000-000000000000' as MachineId;
const HOME = 'bbbbbbbb-0000-4000-8000-000000000000' as MachineId;
const BOX = 'cccccccc-0000-4000-8000-000000000000' as MachineId;
const VAULT = 'dddddddd-0000-4000-8000-000000000000' as MachineId;

// a window on a far home on v1.5.0, with two workers behind this Mac's v1.8.0 and this Mac itself
const world = (o: { newer?: boolean } = {}) => {
  const store = createAppStore();
  const send = vi.fn();
  const f = fleet();
  f.machines = {
    [ME]: { name: 'mac', reachable: true, since: 0, release: 'v1.8.0' },
    [BOX]: { name: 'box', reachable: true, since: 0, release: 'v1.7.0' },
    [VAULT]: { name: 'vault', reachable: true, since: 0, release: o.newer ? 'v1.9.0' : 'v1.6.0' },
  };
  store.getState().setFleet(f);
  store.getState().setVia({ machine: ME, home: HOME, name: 'studio', online: true });
  store.getState().setHome({ name: 'studio', state: 'connected', release: 'v1.5.0' });
  store.getState().setRelease('v1.8.0');
  store.getState().setMachines([HOME, BOX, VAULT].map((id, i) => ({ name: ['studio', 'box', 'vault'][i], id, ssh: `ada@${i}`, platform: 'linux-x64' })));
  followFleetUpgrade({ store, bridge: { send } });
  return { store, send, starts: () => send.mock.calls.map(([m]) => m).filter((m) => m.type === 'host.start').map((m) => m.args.name) };
};
const settle = () => new Promise<void>((r) => queueMicrotask(r));

describe('an upgrade of the fleet', () => {
  it('takes the home first, then each worker behind this Mac, and none while one is ahead of it', () => {
    expect(upgradable(world().store.getState()).map((m) => m.name)).toEqual(['studio', 'box', 'vault']);
    expect(upgradable(world({ newer: true }).store.getState())).toEqual([]);
    // a worker that dials in updates itself, and one this Mac's list does not name a route to is not reached
    const { store } = world();
    store.getState().setMachines([{ name: 'studio', id: HOME, ssh: 'ada@studio', platform: 'linux-x64' }, { name: 'vault', id: VAULT, platform: 'darwin-arm64' }]);
    expect(upgradable(store.getState()).map((m) => m.name)).toEqual(['studio']);
  });

  it('asks first, then upgrades one machine at a time, going on as each goes through, and ends once the last has', async () => {
    const { store, starts } = world();
    askFleetUpgrade(store);
    expect(store.getState().fleetUpgrade).toMatchObject({ release: 'v1.8.0', at: 0, state: 'asking' });
    expect(starts()).toEqual([]);
    upgradeAt({ store, bridge: { send: vi.fn() } }, store.getState().fleetUpgrade!);
    expect(store.getState().fleetUpgrade).toMatchObject({ at: 0, state: 'running' });
    expect([store.getState().hostOpen, store.getState().hostMachine]).toEqual([true, 'studio']);
    // a run that leaves something to fix there went through, and the next goes
    store.getState().hostStep('upgrade', { step: 'claude', status: 'warn', detail: '1.2.3, not logged in', action: 'ssh studio, then claude auth login' });
    store.getState().hostDone('upgrade', 1);
    await settle();
    expect(store.getState().fleetUpgrade).toMatchObject({ at: 1, state: 'running' });
    expect(store.getState().host?.args).toEqual({ name: 'box', id: BOX });
    store.getState().hostDone('upgrade', 0);
    await settle();
    expect(store.getState().host?.args).toEqual({ name: 'vault', id: VAULT });
    store.getState().hostDone('upgrade', 0);
    await settle();
    expect(store.getState().fleetUpgrade).toBeUndefined();
  });

  it('stops at the first machine whose upgrade went back, saying why, and leaves the rest', async () => {
    const { store, send, starts } = world();
    askFleetUpgrade(store);
    upgradeAt({ store, bridge: { send } }, store.getState().fleetUpgrade!);
    store.getState().hostDone('upgrade', 0);
    await settle();
    store.getState().hostStep('upgrade', { step: 'probe', status: 'fail', detail: 'does not answer' });
    store.getState().hostStep('upgrade', { step: 'rollback', status: 'ok', detail: 'back on v1.7.0' });
    store.getState().hostDone('upgrade', 1);
    await settle();
    expect(store.getState().fleetUpgrade).toMatchObject({ at: 1, state: 'stopped', why: 'does not answer' });
    expect(starts()).toEqual([HOME, BOX]);
  });

  it('stops before it starts while another run holds the panel', () => {
    const { store, starts } = world();
    store.getState().hostStarted('doctor', { name: 'box' });
    askFleetUpgrade(store);
    upgradeAt({ store, bridge: { send: vi.fn() } }, store.getState().fleetUpgrade!);
    expect(store.getState().fleetUpgrade).toMatchObject({ state: 'stopped', why: expect.stringContaining('box') });
    expect(starts()).toEqual([]);
  });
});
