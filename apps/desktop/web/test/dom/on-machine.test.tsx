// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { MachineId, SetupRow } from '@svall/protocol';
import { fleet } from '../fixtures.js';
import { call, freshStore, sent, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { SetupLink } = await import('../../src/OnMachine.js');

const VAULT = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
const linear: SetupRow = {
  key: 'claude:mcp:linear', status: 'warn', detail: 'd', action: "copy linear's keys to vault",
  tick: { item: 'claude:mcp:linear', fields: ['env.LINEAR_API_KEY'], on: false, preview: ['env.LINEAR_API_KEY lin…90'], ticked: [] }, gap: { name: 'linear', what: 'keys not copied (env.LINEAR_API_KEY)' },
};
const notion: SetupRow = {
  key: 'oauth:claude:mcp:notion', status: 'warn', detail: 'then /mcp and sign in to notion', action: 'log in once on vault', run: 'MCP_OAUTH_CALLBACK_PORT=3118 claude', forward: 3118,
  gap: { name: 'notion', what: 'not logged in' },
};
const chrome: SetupRow = { key: 'maconly:claude:chrome', status: 'skip', detail: 'chrome only runs on a Mac; not mirrored', gap: { name: 'chrome', what: 'runs only on a Mac' } };
let rows: SetupRow[] = [];

beforeEach(() => {
  freshStore();
  const f = fleet();
  f.machines = { [VAULT]: { name: 'vault', reachable: true, since: 0 } };
  f.robots.c1.machine = VAULT;
  store.getState().setFleet(f);
  rows = [linear, notion, { key: 'var:X', status: 'ok', detail: 'X is set on vault' }, chrome];
  call.mockImplementation((method: string) => Promise.resolve(method === 'machines.setup' ? { rows } : {}));
});

test('a placed robot\'s card counts what of its agent setup is not on its machine, and the count opens the Machines panel on it', async () => {
  await act(async () => { render(<SetupLink id="c1" machine={VAULT} name="vault" />); });
  expect(call).toHaveBeenCalledWith('machines.setup', { machine: VAULT, robot: 'c1' });
  // what runs only on a Mac is not counted
  expect(screen.getByTestId('side-setup').textContent).toBe('Agent setup · 2 missing');
  expect(screen.getByTestId('side-setup').dataset.tip).toBe("Opens Machines on what of this robot's agent setup is missing on vault");

  sent.length = 0;
  fireEvent.click(screen.getByTestId('side-setup'));
  expect(sent).toEqual([{ type: 'host.start', op: 'doctor', args: { name: 'vault' } }]);
  expect([store.getState().hostOpen, store.getState().hostMachine, store.getState().hostRobot]).toEqual([true, 'vault', 'c1']);
  // what was set up in the panel shows once it closes
  rows = [notion, chrome];
  await act(async () => store.getState().toggleHost(false));
  expect(call.mock.calls.filter(([m]) => m === 'machines.setup')).toHaveLength(2);
  expect(screen.getByTestId('side-setup').textContent).toBe('Agent setup · 1 missing');
});

test('a robot whose agent setup all works there, or whose rest has no way on, shows no count', async () => {
  rows = [{ key: 'var:X', status: 'ok', detail: 'X is set on vault' }, chrome];
  const all = await act(async () => render(<SetupLink id="c1" machine={VAULT} name="vault" />));
  expect(all.container.innerHTML).toBe('');
  rows = [{ key: 'unreadable:/Users/ada/x.json', status: 'warn', detail: 'd', gap: { name: 'x.json', what: 'not copied: this Mac cannot read it' } }];
  const none = await act(async () => render(<SetupLink id="c1" machine={VAULT} name="vault" />));
  expect(none.container.innerHTML).toBe('');
});
