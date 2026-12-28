// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Archived, MachineId } from '@svall/protocol';
import { call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());
const { Sidebar } = await import('../../src/Sidebar.js');
const { Archive } = await import('../../src/Archive.js');
const { ConfirmArchive } = await import('../../src/Confirm.js');
const { robotMenu } = await import('../../src/menus.js');

const ref = { id: 'c_old', key: '11111111-1111-4111-8111-111111111111' };

function open(extra: Partial<Archived> = {}) {
  const s = freshStore().getState();
  const a: Archived = {
    ...ref, name: 'Booking', at: 1234, origin: { id: 'i_b', name: 'Earlier' }, kind: 'codex', portrait: 'fox',
    files: 1, source: 'scribe', summary: 'A booking flow.', ...extra,
  };
  s.setFleet({ ...s.fleet, archived: { [a.id]: a } });
  s.select('c1');
  s.toggleArchive(true);
  call.mockImplementation(async (method, params) => {
    if (method === 'robot.archiveSearch') return [a.id];
    if (method === 'robot.archiveRead') return {
      matching: (params as { query?: string }).query === 'trip',
      files: ['design/flow.svg'], before: null, partial: false,
      messages: ['Plan the trip', 'Which ferry?', 'The early one'].map(text => ({ text, role: 'USER', at: 'unknown' })),
    };
    if (method === 'robot.restore') return { id: a.id, islandId: 'i_b' };
    return {};
  });
  return render(<Archive />);
}

it('keeps the sidebar heading and offers just the other view alongside New island', () => {
  freshStore();
  render(<Sidebar />);
  expect(screen.getByRole('heading', { name: 'Islands' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  expect(screen.getByRole('heading', { name: 'Archive' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'New island' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Islands' }));
  expect(store.getState().archiveOpen).toBe(false);
});

it('reads the last exchange, searches older messages, edits the summary and returns to the previous selection', async () => {
  open();
  await screen.findByText('The early one');
  expect(screen.queryByText('Plan the trip')).toBeNull();
  expect(screen.getByText('design/flow.svg')).toBeTruthy();
  fireEvent.click(screen.getByText('Full conversation'));
  expect(screen.getByText('Plan the trip')).toBeTruthy();
  fireEvent.click(screen.getByText('Edit'));
  fireEvent.change(screen.getByLabelText('Archive summary'), { target: { value: ' A draft ' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(call).toHaveBeenCalledWith('robot.archiveEdit', { ...ref, summary: 'A draft' }));
  fireEvent.change(screen.getByLabelText('Search archive'), { target: { value: 'trip' } });
  await waitFor(() => expect(call).toHaveBeenCalledWith('robot.archiveSearch', { query: 'trip' }));
  await screen.findByText('Matching messages');
  expect(screen.getByText('Plan the trip')).toBeTruthy();
  fireEvent.click(screen.getByText('Islands'));
  expect(store.getState()).toMatchObject({ archiveOpen: false, selectedId: 'c1' });
});

it('restores to a renamed island by ID and selects the robot without opening a terminal', async () => {
  open();
  fireEvent.click(await screen.findByText('Restore to beta'));
  await waitFor(() => expect(store.getState()).toMatchObject({ archiveOpen: false, selectedId: ref.id }));
  expect(call).toHaveBeenCalledWith('robot.restore', { ...ref, islandId: 'i_b' });
  expect(store.getState().card).toBeUndefined();
});

it('offers to recreate a missing island only on confirmation', async () => {
  open({ origin: { id: 'i_gone', name: 'Former' } });
  fireEvent.click(await screen.findByText('Restore…'));
  expect(screen.getByText('Create “Former”')).toBeTruthy();
  expect(call).not.toHaveBeenCalledWith('robot.restore', expect.anything());
  fireEvent.click(screen.getByText('Create and restore'));
  await waitFor(() => expect(call).toHaveBeenCalledWith('robot.restore', { ...ref, recreate: true }));
});

it('keeps an offline conversation readable and disables restore', async () => {
  open({ machine: '22222222-2222-4222-8222-222222222222' as MachineId });
  expect(await screen.findByText('The early one')).toBeTruthy();
  expect((screen.getByTestId('archive-restore') as HTMLButtonElement).disabled).toBe(true);
});

it('offers Archive only after work settles and asks before ending the session', () => {
  const s = freshStore().getState();
  const menu = (status: 'idle' | 'working') => {
    const { fleet } = store.getState();
    const c = { ...fleet.robots.c1, agent: { status, sessionId: 's', kind: 'codex' as const, transcriptPath: '/log', lastActivityAt: 1 } };
    s.setFleet({ ...fleet, robots: { ...fleet.robots, c1: c } });
    robotMenu({ clientX: 0, clientY: 0, preventDefault: vi.fn() }, 'c1');
    return store.getState().menu!.items.find(i => i.title === 'Archive')!;
  };
  expect(menu('working').run).toBeUndefined();
  menu('idle').run!();
  render(<ConfirmArchive />);
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('confirm-archive-archive'));
  expect(call).toHaveBeenCalledWith('robot.archive', { id: 'c1' });
});
