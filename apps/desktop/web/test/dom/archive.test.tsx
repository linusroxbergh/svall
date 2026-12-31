// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Archived, MachineId } from '@svall/protocol';
import { bridge, call, freshStore, shell, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());
const { ContextMenu } = await import('../../src/ContextMenu.js');
const { Sidebar } = await import('../../src/Sidebar.js');
const { Archive } = await import('../../src/Archive.js');
const { ConfirmArchive } = await import('../../src/Confirm.js');
const { HostSetup } = await import('../../src/HostSetup.js');
const { installKeyHandlers } = await import('../../src/keyboard.js');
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
  fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
  expect(screen.getByRole('heading', { name: 'Archived' })).toBeTruthy();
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
    return store.getState().menu!.items.find(i => i.key === 'archive')!;
  };
  expect(menu('working').run).toBeUndefined();
  menu('idle').run!();
  render(<ConfirmArchive />);
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('confirm-archive-archive'));
  expect(call).toHaveBeenCalledWith('robot.archive', { id: 'c1' });
});

it('keeps unsaved files by refusing to archive over them', () => {
  const s = freshStore().getState();
  s.setArchivingRobot('c1');
  store.setState({ ide: { c1: { dirty: ['a.ts'] } } } as never);
  call.mockClear();
  render(<ConfirmArchive />);
  fireEvent.click(screen.getByTestId('confirm-archive-archive'));
  expect(call).not.toHaveBeenCalled();
  expect(store.getState().toast).toMatchObject({ text: '1 unsaved file. Save or discard it, then archive.', action: { label: 'Show files' } });
  act(() => store.getState().runToastAction());
  expect([store.getState().card, store.getState().ide.c1.panes.left]).toEqual(['c1', 'files']);
});

it('keeps a summary being edited while the list changes around it', async () => {
  open();
  await screen.findByText('The early one');
  fireEvent.click(screen.getByText('Edit'));
  fireEvent.change(screen.getByLabelText('Archive summary'), { target: { value: 'Half written' } });
  addNewer();
  fireEvent.change(screen.getByLabelText('Search archive'), { target: { value: 'nothing like it' } });
  expect((screen.getByLabelText('Archive summary') as HTMLTextAreaElement).value).toBe('Half written');
});

it('drops earlier messages that arrive after the search was cleared', async () => {
  open();
  let late!: (page: unknown) => void;
  const text = (...all: string[]) => all.map(t => ({ text: t, role: 'USER', at: 'unknown' }));
  call.mockImplementation(async (method, params) => {
    const p = params as { query?: string; before?: number };
    if (method === 'robot.archiveSearch') return ['c_old'];
    if (p.before) return new Promise(r => { late = r; });
    return { files: [], partial: false, before: p.query ? 5 : null, ...(p.query && { matching: true }), messages: text(p.query ? 'a match' : 'whole') };
  });
  fireEvent.change(screen.getByLabelText('Search archive'), { target: { value: 'trip' } });
  await screen.findByText('a match');
  fireEvent.click(screen.getByText('Earlier messages'));
  fireEvent.change(screen.getByLabelText('Search archive'), { target: { value: '' } });
  await screen.findByText('whole');
  await act(async () => late({ files: [], partial: false, before: null, messages: text('too late') }));
  expect(screen.queryByText('too late')).toBeNull();
  expect(screen.getByText('whole')).toBeTruthy();
});

it('deletes from the archive only once confirmed', async () => {
  open({ machine: '22222222-2222-4222-8222-222222222222' as MachineId });
  const button = await screen.findByTestId('archive-delete');
  expect(button.closest('header')).toBeTruthy();
  expect(button.dataset.tip).toContain('⌘W');
  fireEvent.click(button);
  expect(screen.getByTestId('confirm-archive-delete-note').textContent).toContain('permanently');
  expect(document.activeElement?.textContent).toBe('Cancel');
  expect(call).not.toHaveBeenCalledWith('robot.archiveDelete', expect.anything());
  fireEvent.click(screen.getByTestId('confirm-archive-delete-delete'));
  expect(call).toHaveBeenCalledWith('robot.archiveDelete', ref);
});

function addNewer() {
  const { fleet, setFleet } = store.getState();
  const newer = { ...fleet.archived!.c_old, id: 'c_new', key: '44444444-4444-4444-8444-444444444444', name: 'Newer', at: 9999 };
  act(() => setFleet({ ...fleet, archived: { ...fleet.archived, c_new: newer } }));
}

it('right-click deletes the clicked archive entry without changing the reader or touching the live robot', async () => {
  open();
  render(<ContextMenu />);
  addNewer();
  expect(await screen.findByRole('heading', { name: 'Newer' })).toBeTruthy();
  fireEvent.contextMenu(screen.getByTestId('archive-row-c_old'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
  expect(screen.getByTestId('confirm-archive-delete').textContent).toContain('Booking');
  expect(document.activeElement).toBe(screen.getByTestId('confirm-archive-delete-delete'));
  expect(call).not.toHaveBeenCalledWith('robot.archiveDelete', expect.anything());
  fireEvent.click(screen.getByTestId('confirm-archive-delete-delete'));
  expect(call).toHaveBeenCalledWith('robot.archiveDelete', ref);
  expect(call).not.toHaveBeenCalledWith('robot.close', expect.anything());
  expect(store.getState()).toMatchObject({ archiveOpen: true, selectedId: 'c1' });
});

it('Close prompts for the highlighted row, Escape cancels, and a second Close confirms', async () => {
  open();
  addNewer();
  const off = installKeyHandlers({ store, api: { call } as never, bridge });
  const close = () => fireEvent.keyDown(document.body, { key: 'w', metaKey: true });
  try {
    fireEvent.keyDown(await screen.findByTestId('archive-row-c_new'), { key: 'ArrowDown' });
    close();
    expect(document.activeElement).toBe(screen.getByTestId('confirm-archive-delete-delete'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByTestId('confirm-archive-delete')).toBeNull();
    expect(store.getState().archiveOpen).toBe(true);
    close();
    expect(call).not.toHaveBeenCalledWith('robot.archiveDelete', expect.anything());
    close();
    expect(call).toHaveBeenCalledWith('robot.archiveDelete', ref);
    expect(call).not.toHaveBeenCalledWith('robot.close', expect.anything());
    expect(store.getState()).toMatchObject({ archiveOpen: true, selectedId: 'c1' });
  } finally { off(); }
});

it('keeps an emptied island filter and never redirects Close to a different island', async () => {
  open();
  const { fleet, setFleet } = store.getState();
  const other = { ...fleet.archived!.c_old, id: 'c_other', key: '77777777-7777-4777-8777-777777777777', origin: { id: 'i_other', name: 'Other' } };
  act(() => setFleet({ ...fleet, archived: { ...fleet.archived, c_other: other } }));
  const filter = screen.getByLabelText('Original island') as HTMLSelectElement;
  fireEvent.change(filter, { target: { value: 'Earlier' } });
  act(() => setFleet({ ...fleet, archived: { c_other: other } }));
  expect(await screen.findByText('No matching robots.')).toBeTruthy();
  expect(filter.value).toBe('Earlier');
  expect(store.getState().archiveTarget).toBeUndefined();
  fireEvent.change(filter, { target: { value: '' } });
  expect(store.getState().archiveTarget?.id).toBe('c_other');
});

it('respects remapped native Close and discards a stale confirmation when the archive entry changes', async () => {
  open();
  await screen.findByText('The early one');
  const { fleet, setFleet, setSettings } = store.getState();
  act(() => setSettings({ bindings: { closeRobot: 'cmd+shift+w' } }));
  const off = installKeyHandlers({ store, api: { call } as never, bridge: { ...bridge, present: true } });
  const close = () => act(() => shell({ type: 'key', chord: 'cmd+shift+w' }));
  try {
    act(() => shell({ type: 'key', chord: 'cmd+w' }));
    expect(screen.queryByTestId('confirm-archive-delete')).toBeNull();
    close();
    expect(screen.getByTestId('confirm-archive-delete')).toBeTruthy();
    act(() => setFleet({ ...fleet, archived: { c_old: { ...fleet.archived!.c_old, key: '44444444-4444-4444-8444-444444444444' } } }));
    expect(screen.queryByTestId('confirm-archive-delete')).toBeNull();
    act(() => setFleet({ ...fleet, archived: {} }));
    close();
    close();
    expect(call).not.toHaveBeenCalledWith('robot.archiveDelete', expect.anything());
    expect(call).not.toHaveBeenCalledWith('robot.close', expect.anything());
  } finally { off(); }
});

it('leaves the archive on Escape and keeps the selection; the restore dialog keeps the focus Escape needs', async () => {
  open({ origin: { id: 'i_gone', name: 'Former' } });
  const off = installKeyHandlers({ store, api: { call } as never, bridge });
  try {
    fireEvent.click(await screen.findByText('Restore…'));
    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'w', metaKey: true });
    expect(screen.queryByTestId('confirm-archive-delete')).toBeNull();
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(store.getState().archiveOpen).toBe(true);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(store.getState()).toMatchObject({ archiveOpen: false, selectedId: 'c1' });
  } finally { off(); }
});

it('says before a machine goes which archived robots cannot be restored without it', () => {
  const machine = '22222222-2222-4222-8222-222222222222' as MachineId;
  open({ machine });
  render(<HostSetup />);
  act(() => {
    store.getState().setMachines([{ name: 'trift', id: machine, ssh: 'ada@trift', platform: 'linux-x64' }]);
    store.getState().toggleHost(true, 'trift');
    store.getState().confirmHost({ name: 'trift', forget: false });
  });
  expect(screen.getByTestId('host-confirm').textContent).toContain('1 archived robot there cannot be restored');
});
