// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Agent, UsageSnapshot, UsageWindow } from '@svall/protocol';
import { fleet } from '../fixtures.js';
import { call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());
const { UsagePanel } = await import('../../src/Usage.js');

let snap: UsageSnapshot;
beforeEach(() => {
  freshStore();
  call.mockImplementation((method: string) => Promise.resolve(method === 'usage.get' ? snap : {}));
});

const win = (key: string, label: string, account?: string): UsageWindow => ({ key, label, pct: 10, ...(account && { account }) });
// each login's group: its name, then the windows under it
const shown = async () => {
  const { container, unmount } = render(<UsagePanel />);
  await screen.findByTestId('usage-windows');
  const read = [...container.querySelectorAll('.use-login')].map((group) =>
    [...group.querySelectorAll('[data-testid=usage-account], [data-testid=usage-window]')].map((el) => el.textContent?.replace(/\d+%.*$/, '')));
  unmount();
  return read;
};

test('one login is named once above every window', async () => {
  snap = { available: true, windows: [win('week', 'Week', 'r@x.io'), win('codex:primary', 'Codex 5 hours', 'r@x.io')] };
  expect(await shown()).toEqual([['r@x.io', 'Week', 'Codex 5 hours']]);
});

test('each login heads its own windows, in the order the fleet read them', async () => {
  snap = { available: true, windows: [win('week', 'Week', 'd@x.io'), win('week', 'Week', 'r@x.io'), win('codex:primary', 'Codex 5 hours', 'r@x.io'), win('model:0:Fable', 'Fable', 'd@x.io')] };
  expect(await shown()).toEqual([['d@x.io', 'Week', 'Fable'], ['r@x.io', 'Week', 'Codex 5 hours']]);
});

test('windows whose login is unknown come first, under no name', async () => {
  snap = { available: true, windows: [win('week', 'Week', 'r@x.io'), win('session', 'Session')] };
  expect(await shown()).toEqual([['Session'], ['r@x.io', 'Week']]);
  snap = { available: true, windows: [win('session', 'Session')] };
  expect(await shown()).toEqual([['Session']]);
});

const agent = (costUsd?: number): Agent => ({ kind: 'claude', sessionId: 's', status: 'idle', lastActivityAt: 0, ...(costUsd !== undefined && { costUsd }) });

test("each robot's session cost shows under the limits, dearest first, with both terminals counted", async () => {
  snap = { available: false, windows: [] };
  const f = fleet();
  f.robots.c0.agent = agent(0.4);
  f.robots.c1.agent = agent(1234.5);
  f.robots.c2.agent = agent(1);
  f.robots.c2.second = { cwd: '/tmp', unread: false, agent: agent(2.25) };
  store.getState().setFleet(f);
  render(<UsagePanel />);
  await screen.findByTestId('usage-none');
  expect(screen.getAllByTestId('usage-cost-row').map((r) => r.textContent)).toEqual(['c1$1,234.50', 'c2$3.25', 'c0$0.40']);
  expect(screen.getByTestId('usage-cost-total').textContent).toBe('$1,238.15');
});

test('no cost shows while no session reports one', async () => {
  snap = { available: true, windows: [win('week', 'Week')] };
  const f = fleet();
  f.robots.c0.agent = agent();
  store.getState().setFleet(f);
  render(<UsagePanel />);
  await screen.findByTestId('usage-windows');
  expect(screen.queryByTestId('usage-cost')).toBeNull();
});
