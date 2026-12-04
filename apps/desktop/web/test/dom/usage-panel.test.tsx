// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { SpendSnapshot, UsageSnapshot, UsageWindow } from '@svall/protocol';
import { call, freshStore } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());
const { UsagePanel } = await import('../../src/Usage.js');

let snap: UsageSnapshot;
let spend: SpendSnapshot | Error;
const period = (costUsd: number, output: number, unpriced: string[] = []) => ({ tokens: { input: 10_239, output, cacheRead: 788_568_398, cacheWrite: 24_914_694 }, costUsd, unpriced });
beforeEach(() => {
  freshStore();
  spend = { today: period(407.985, 2_831_434), week: period(2951.15, 25_985_536), priced: true };
  call.mockImplementation((method: string) => {
    if (method === 'usage.get') return Promise.resolve(snap);
    if (method === 'spend.get') return spend instanceof Error ? Promise.reject(spend) : Promise.resolve(spend);
    return Promise.resolve({});
  });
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

// each row's label and its today and seven-day figures
const spendRows = async () => {
  const { container, unmount } = render(<UsagePanel />);
  await screen.findByTestId('spend');
  const rows = [...container.querySelectorAll('.use-spend-row:not(.use-spend-head)')].map((r) => [...r.children].map((c) => c.textContent));
  const note = screen.getByTestId('spend-note').textContent;
  unmount();
  return { rows, note };
};

test('the panel shows today\'s and the week\'s cost and tokens under the limits, on a login with none', async () => {
  snap = { available: false, windows: [] };
  const { rows, note } = await spendRows();
  expect(rows).toEqual([
    ['Cost', '$407.99', '$2,951.15'], ['Tokens', '816M', '839M'],
    ['Input', '10.2k', '10.2k'], ['Output', '2.83M', '26M'], ['Cache read', '789M', '789M'], ['Cache write', '24.9M', '24.9M'],
  ]);
  expect(note).toBe('Claude Code billed per token on every machine, at API list prices');
});

test('a model without a price is named, and without a price list cost is left out', async () => {
  snap = { available: true, windows: [win('week', 'Week')] };
  spend = { today: period(1, 1), week: period(2, 2, ['claude-fable-9']), priced: true };
  expect((await spendRows()).note).toBe('Claude Code billed per token on every machine, at API list prices. No price yet for claude-fable-9, so its tokens add no cost');
  spend = { today: period(0, 1, ['claude-opus-5-5']), week: period(0, 2, ['claude-opus-5-5']), priced: false };
  const { rows, note } = await spendRows();
  expect(rows[0]).toEqual(['Cost', '–', '–']);
  expect(note).toBe('Claude Code billed per token on every machine; the price list could not be read');
});

test('a worker that gave no reading is named', async () => {
  snap = { available: true, windows: [win('week', 'Week')] };
  spend = { today: period(1, 1), week: period(2, 2), priced: true, unread: ['m_far'] as SpendSnapshot['unread'] };
  expect((await spendRows()).note).toBe('Claude Code billed per token on every machine but m_far, at API list prices');
});

test('a login on a plan shows its limits and no spend', async () => {
  snap = { available: true, windows: [win('week', 'Week')] };
  spend = { today: period(0, 0), week: period(0, 0), priced: true, plan: true };
  render(<UsagePanel />);
  await screen.findByTestId('usage-windows');
  await vi.waitFor(() => expect(screen.queryByTestId('spend-loading')).toBeNull());
  expect(screen.queryByTestId('spend')).toBeNull();
});

test('spend that cannot be read says why, and the limits still show', async () => {
  snap = { available: true, windows: [win('week', 'Week')] };
  spend = new Error('this daemon reads no spend');
  render(<UsagePanel />);
  expect((await screen.findByTestId('spend-error')).textContent).toBe('this daemon reads no spend');
  await screen.findByTestId('usage-windows');
});
