import { describe, expect, it, vi } from 'vitest';
import type { FleetState, MachineId, SetupRow } from '@svall/protocol';
import { followLandings, logToasts } from '../src/landings.js';
import { createAppStore } from '../src/store/index.js';
import { fleet } from './fixtures.js';

const VAULT = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
const linear: SetupRow = { key: 'claude:mcp:linear', status: 'warn', detail: 'd', action: "copy linear's keys to vault", gap: { name: 'linear', what: 'keys not copied (env.LINEAR_API_KEY)' } };
const notion: SetupRow = { key: 'oauth:claude:mcp:notion', status: 'warn', detail: 'd', run: 'claude', gap: { name: 'notion', what: 'not logged in' } };

describe('a robot landing on a worker', () => {
  const at = (edit: (f: FleetState) => void): FleetState => {
    const f = fleet();
    f.machines = { [VAULT]: { name: 'vault', reachable: true, since: 0 } };
    edit(f);
    return f;
  };
  const moving = at((f) => { f.robots.c1.moving = { id: 'mv_0123456789', to: VAULT, phase: 'activate' }; });
  const landed = at((f) => { f.robots.c1.machine = VAULT; });
  const setup = (rows: SetupRow[]) => {
    const store = createAppStore();
    const call = vi.fn((_method: string, _params: unknown) => Promise.resolve({ rows }));
    const send = vi.fn();
    followLandings({ store, api: () => ({ call }) as never, bridge: { send } });
    store.getState().setFleet(moving);
    return { store, call, send };
  };

  it('says how many parts of its agent setup are not there yet, and Show opens the Machines panel on them', async () => {
    const chrome: SetupRow = { key: 'maconly:claude:chrome', status: 'skip', detail: 'd', gap: { name: 'chrome', what: 'runs only on a Mac' } };
    const { store, call, send } = setup([linear, notion, { key: 'var:X', status: 'ok', detail: 'X is set on vault' }, chrome]);
    store.getState().setFleet(landed);
    await vi.waitFor(() => expect(store.getState().toast).toBeDefined());
    expect(call).toHaveBeenCalledWith('machines.setup', { machine: VAULT, robot: 'c1' });
    expect(store.getState().toast).toMatchObject({ text: 'c1 is on vault. 2 parts of its agent setup are not there yet.', tone: 'ok', action: { label: 'Show' } });
    // the agent setup as svalld holds it, with no check of the machine
    store.getState().toast!.action!.run();
    expect(send.mock.calls).toEqual([[{ type: 'host.list' }]]);
    expect(store.getState().host).toEqual({ op: 'doctor', args: { name: 'vault' }, steps: [], running: false, setup: VAULT });
    expect([store.getState().hostOpen, store.getState().hostMachine, store.getState().hostRobot]).toEqual([true, 'vault', 'c1']);
    // with the robot that landed selected under it
    expect(store.getState().selectedId).toBe('c1');
  });

  it('Show opens nothing while another machine run holds the panel, and says which', async () => {
    const { store, send } = setup([linear]);
    store.getState().setFleet(landed);
    await vi.waitFor(() => expect(store.getState().toast).toBeDefined());
    store.getState().hostStarted('upgrade', { name: 'studio' });
    store.getState().toast!.action!.run();
    expect(send).not.toHaveBeenCalled();
    expect(store.getState().hostOpen).toBe(false);
    expect(store.getState().toast?.text).toContain('wait for it to end');
  });

  it('says this Mac for one landing on the worker the window is on', async () => {
    const { store } = setup([linear]);
    store.getState().setVia({ machine: VAULT, home: 'a1b2c3d4-0000-4000-8000-000000000002' as MachineId, name: 'studio' });
    store.getState().setFleet(landed);
    await vi.waitFor(() => expect(store.getState().toast).toBeDefined());
    expect(store.getState().toast?.text).toBe('c1 is on this Mac. 1 part of its agent setup is not there yet.');
    // which has no panel of its own to show
    expect(store.getState().toast?.action).toBeUndefined();
  });

  it('Show leaves a terminal open in the Machines panel alone, and says to close it', async () => {
    const { store } = setup([linear]);
    store.getState().setFleet(landed);
    await vi.waitFor(() => expect(store.getState().toast).toBeDefined());
    store.getState().openHostTerminal('studio', 'claude');
    store.getState().toast!.action!.run();
    expect([store.getState().hostMachine, store.getState().hostTerminal, store.getState().hostRobot]).toEqual(['studio', { run: 'claude' }, undefined]);
    expect(store.getState().toast?.text).toBe('Close the terminal on studio first');
  });

  it("says nothing while that robot's move sheet is open, whose done line says it", async () => {
    const { store, call } = setup([linear]);
    store.getState().setMoveSheet({ id: 'c1', to: VAULT });
    store.getState().setFleet(landed);
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(store.getState().toast).toBeUndefined();
  });

  it('says nothing when nothing of what will not work there has a way on', async () => {
    const { store, call } = setup([{ key: 'unreadable:/Users/ada/x.json', status: 'warn', detail: 'd', gap: { name: 'x.json', what: 'not copied: this Mac cannot read it' } }]);
    store.getState().setFleet(landed);
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(store.getState().toast).toBeUndefined();
  });

  it('says nothing for one whose agent setup all works there, for a move back to this Mac, or for a robot that did not move', async () => {
    const quiet = setup([{ key: 'var:X', status: 'ok', detail: 'X is set on vault' }]);
    quiet.store.getState().setFleet(landed);
    await vi.waitFor(() => expect(quiet.call).toHaveBeenCalledTimes(1));
    expect(quiet.store.getState().toast).toBeUndefined();

    const back = setup([linear]);
    back.store.getState().setFleet(at((f) => { f.robots.c1.machine = VAULT; f.robots.c1.moving = { id: 'mv_0123456789', to: 'aaaaaaaa-0000-4000-8000-000000000000' as MachineId, phase: 'activate' }; }));
    back.store.getState().setFleet(fleet());
    back.store.getState().setFleet(landed);
    expect(back.call).not.toHaveBeenCalled();
  });
});

describe('the app log', () => {
  it('takes each toast\'s tone and words, a toast shown again too, so one too brief to read can be read back', () => {
    const store = createAppStore();
    const sent: unknown[] = [];
    logToasts({ store, bridge: { send: (m) => { sent.push(m); } } });
    store.getState().showToast('svalld connection closed');
    store.getState().showToast('studio is on studio', 'ok');
    store.getState().showToast('svalld connection closed');
    expect(sent).toEqual([
      { type: 'log', text: 'toast error: svalld connection closed' },
      { type: 'log', text: 'toast ok: studio is on studio' },
      { type: 'log', text: 'toast error: svalld connection closed' },
    ]);
  });

  it('takes the same toast shown twice in a row twice', () => {
    const store = createAppStore();
    const sent: unknown[] = [];
    logToasts({ store, bridge: { send: (m) => { sent.push(m); } } });
    store.getState().showToast('svalld connection closed');
    store.getState().showToast('svalld connection closed');
    expect(sent).toHaveLength(2);
  });
});
