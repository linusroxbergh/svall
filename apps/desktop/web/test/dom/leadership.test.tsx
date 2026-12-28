// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { leaderLines, leadershipOf } from '@svall/protocol';
import { call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { CreationDialog } = await import('../../src/CreationDialog.js');
const { LeaderPick, LeaderOptions } = await import('../../src/Leadership.js');

beforeEach(() => {
  freshStore();
  store.getState().selectIsland('i_b');
  call.mockImplementation(async (m, p) => m === 'robot.create' ? { id: 'c_new', ...p as object } : p);
});

const click = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element); }); };

test('first Leader creation requires agreement even from the name field, then saves it before starting', async () => {
  store.getState().setNamingRobot(true);
  render(<CreationDialog />);
  await click(screen.getByRole('checkbox', { name: 'Leader' }));
  expect(screen.getByText(/limit of 8/)).toBeTruthy();
  expect(screen.getByText(/authorize merges/)).toBeTruthy();
  expect(screen.getByTestId('new-robot-create').hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(screen.getByTestId('new-robot-name'), { key: 'Enter' });
  expect(call).not.toHaveBeenCalled();
  await click(screen.getByLabelText('Allow leaders in this fleet'));
  await click(screen.getByTestId('new-robot-create'));
  expect(call.mock.calls.slice(0, 2)).toEqual([
    ['robot.leadership.set', { agreed: true }],
    ['robot.create', expect.objectContaining({ leader: true, islandId: 'i_b' })],
  ]);
});

test('an agreed fleet can create a leader without asking again', async () => {
  store.getState().setFleet({ ...store.getState().fleet, leadership: { agreed: true } });
  store.getState().setNamingRobot(true);
  render(<CreationDialog />);
  await click(screen.getByRole('checkbox', { name: 'Leader' }));
  expect(screen.queryByLabelText('Allow leaders in this fleet')).toBeNull();
  await click(screen.getByTestId('new-robot-create'));
  expect(call.mock.calls).toEqual([['robot.create', expect.objectContaining({ leader: true })]]);
});

test('a failed agreement never starts or promotes an ordinary robot', async () => {
  render(<LeaderPick robot={store.getState().fleet.robots.c1} />);
  await click(screen.getByRole('button', { name: 'Leader' }));
  expect(call).not.toHaveBeenCalled();
  call.mockRejectedValueOnce(new Error('offline'));
  await click(screen.getByText('Agree and enable Leader'));
  expect(call.mock.calls).toEqual([['robot.leadership.set', { agreed: true }]]);
  await click(screen.getByText('Agree and enable Leader'));
  expect(call).toHaveBeenLastCalledWith('robot.update', { id: 'c1', leader: true });
});

test('previews unsaved instructions and saves settings separately from agreement', async () => {
  render(<LeaderOptions />);
  await click(screen.getByText('Leader settings'));
  await click(screen.getByLabelText('Use built-in instructions'));
  await click(screen.getByLabelText('Let leaders start other leaders'));
  fireEvent.change(screen.getByLabelText('Personal instructions'), { target: { value: 'Custom rules' } });
  const cap = screen.getByLabelText('Delegated robots per island');
  fireEvent.change(cap, { target: { value: '0' } });
  expect(screen.getByText('Save changes').hasAttribute('disabled')).toBe(true);
  fireEvent.change(cap, { target: { value: '3' } });
  await click(screen.getByText('Preview leader instructions'));
  const changes = { builtin: false, personal: 'Custom rules', cap: 3, subleaders: true };
  expect(document.querySelector('pre')?.textContent).toBe(leaderLines({ ...leadershipOf({}), ...changes }).join('\n'));
  await click(screen.getByText('Save changes'));
  expect(call.mock.calls).toEqual([['robot.leadership.set', changes]]);
});
