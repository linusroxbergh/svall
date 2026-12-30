// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { FleetEntry } from '@svall/protocol';
import { bridge, call, freshStore, sent, store } from './harness.js';

const FLEETS: FleetEntry[] = [
  { home: '/u/.svall', name: 'home', current: true, windowOpen: true },
  { home: '/u/.svall-work', name: 'work', current: false, windowOpen: true },
  { home: '/u/.svall-side', name: 'side', current: false, windowOpen: false },
];
let startFails: string | undefined;
call.mockImplementation(async (method: string, p?: unknown) => {
  const params = p as { home?: string; name?: string } | undefined;
  if (method === 'fleets.list') return { fleets: FLEETS };
  if (method === 'fleets.start') { if (startFails) throw new Error(startFails); return { home: params?.home }; }
  if (method === 'fleets.create') return { home: `/u/.svall-${params?.name}` };
  return {};
});
bridge.present = true;
vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { FleetPicker } = await import('../../src/FleetPicker.js');

beforeEach(() => {
  startFails = undefined;
  freshStore();
  store.getState().setStatus('online');
});

const rows = () => screen.findAllByTestId(/^fleet-row-/);

test('lists each fleet, tags this window\'s and the ones open elsewhere, and says how to open one from a terminal', async () => {
  store.getState().setFleetPicker('menu');
  render(<FleetPicker />);
  expect((await rows()).map((r) => r.textContent)).toEqual(['homethis window', 'workopen', 'side']);
  expect(screen.getByTestId('fleet-picker').textContent).toContain('svall-dev <name>');
});

test('from the menu, a fleet is started and opened and this window stays', async () => {
  store.getState().setFleetPicker('menu');
  render(<FleetPicker />);
  await rows();
  fireEvent.click(screen.getByTestId('fleet-row-side'));
  await waitFor(() => expect(sent).toContainEqual({ type: 'openFleet', home: '/u/.svall-side', quit: false }));
  expect(call).toHaveBeenCalledWith('fleets.start', { home: '/u/.svall-side' });
  expect(store.getState().fleetPicker).toBeUndefined();
});

test('on a bare launch, another fleet takes this window\'s place, and this fleet or Esc keeps it', async () => {
  store.getState().setFleetPicker('bare');
  const { unmount } = render(<FleetPicker />);
  await rows();
  fireEvent.click(screen.getByTestId('fleet-row-work'));
  await waitFor(() => expect(sent).toContainEqual({ type: 'openFleet', home: '/u/.svall-work', quit: true }));
  unmount();
  act(() => store.getState().setFleetPicker('bare'));
  render(<FleetPicker />);
  fireEvent.click((await rows())[0]);
  expect(store.getState().fleetPicker).toBeUndefined();
  act(() => store.getState().setFleetPicker('bare'));
  fireEvent.keyDown((await rows())[0], { key: 'Escape' });
  expect(store.getState().fleetPicker).toBeUndefined();
});

test('a fleet that will not start says why and where its log is, nothing opens, and the rows are listed again', async () => {
  startFails = 'svalld did not start; see /u/.svall-side/svalld.log (no answer on 127.0.0.1:47811)';
  store.getState().setFleetPicker('menu');
  render(<FleetPicker />);
  await rows();
  fireEvent.click(screen.getByTestId('fleet-row-side'));
  expect((await screen.findByTestId('fleet-error-side')).textContent).toBe(startFails);
  expect(sent).toEqual([]);
  expect(store.getState().fleetPicker).toBe('menu');
  await waitFor(() => expect(call.mock.calls.filter(([m]) => m === 'fleets.list')).toHaveLength(2));
});

test('a pick still starting when the picker is dismissed opens nothing, and the picker opens fresh', async () => {
  let started!: () => void;
  call.mockImplementationOnce(async () => ({ fleets: FLEETS }));
  call.mockImplementationOnce(async (_m, p) => { await new Promise<void>((r) => { started = r; }); return { home: (p as { home?: string } | undefined)?.home }; });
  store.getState().setFleetPicker('bare');
  render(<FleetPicker />);
  await rows();
  fireEvent.change(screen.getByTestId('fleet-new-name'), { target: { value: 'half' } });
  fireEvent.click(screen.getByTestId('fleet-row-side'));
  fireEvent.keyDown(screen.getByTestId('fleet-row-side'), { key: 'Escape' });
  expect(store.getState().fleetPicker).toBeUndefined();
  await act(async () => { started(); });
  expect(sent).toEqual([]);
  act(() => store.getState().setFleetPicker('bare'));
  await rows();
  expect((screen.getByTestId('fleet-new-name') as HTMLInputElement).value).toBe('');
});

test('creating the second fleet updates the private window as soon as it opens the new one', async () => {
  call.mockImplementationOnce(async () => ({ fleets: [FLEETS[0]] }));
  store.getState().setFleetPicker('menu');
  render(<FleetPicker />);
  await rows();
  expect(store.getState().multipleFleets).toBe(false);
  fireEvent.change(screen.getByTestId('fleet-new-name'), { target: { value: 'lab' } });
  fireEvent.click(screen.getByTestId('fleet-new-create'));
  await waitFor(() => expect(store.getState().multipleFleets).toBe(true));
});

test('a new fleet\'s name is checked as it is typed, then the fleet is made and opened', async () => {
  store.getState().setFleetPicker('menu');
  render(<FleetPicker />);
  await rows();
  const input = screen.getByTestId('fleet-new-name');
  expect(['autocapitalize', 'autocorrect', 'spellcheck', 'autocomplete'].map((a) => input.getAttribute(a))).toEqual(['off', 'off', 'false', 'off']);
  fireEvent.change(input, { target: { value: 'work' } });
  expect(screen.getByTestId('fleet-new-problem').textContent).toBe('another fleet is called work');
  expect((screen.getByTestId('fleet-new-create') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(input, { target: { value: 'Lab' } });
  expect(screen.getByTestId('fleet-new-problem').textContent).toMatch(/lowercase/);
  fireEvent.change(input, { target: { value: 'lab' } });
  expect(screen.queryByTestId('fleet-new-problem')).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(sent).toContainEqual({ type: 'openFleet', home: '/u/.svall-lab', quit: false }));
  expect(call).toHaveBeenCalledWith('fleets.create', { name: 'lab' });
});

test('File\'s New Fleet… asks only for a name, still checked against the fleets there are, and closes once the fleet opens', async () => {
  store.getState().setFleetPicker('new');
  render(<FleetPicker />);
  const input = screen.getByTestId('fleet-new-name');
  expect(document.activeElement).toBe(input);
  expect(screen.getByTestId('fleet-picker').textContent).toContain('New fleet');
  await waitFor(() => expect(call).toHaveBeenCalledWith('fleets.list', {}));
  expect(screen.queryAllByTestId(/^fleet-row-/)).toEqual([]);
  fireEvent.change(input, { target: { value: 'work' } });
  expect(screen.getByTestId('fleet-new-problem').textContent).toBe('another fleet is called work');
  fireEvent.change(input, { target: { value: 'lab' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(sent).toContainEqual({ type: 'openFleet', home: '/u/.svall-lab', quit: false }));
  expect(store.getState().fleetPicker).toBeUndefined();
});

test('a fleet New Fleet… made but slow to answer is then a row to start from', async () => {
  const lab = { home: '/u/.svall-lab', name: 'lab', current: false, windowOpen: false };
  call.mockImplementationOnce(async () => ({ fleets: FLEETS }))
    .mockImplementationOnce(async () => { throw new Error('svalld did not start'); })
    .mockImplementationOnce(async () => ({ fleets: [...FLEETS, lab] }));
  store.getState().setFleetPicker('new');
  render(<FleetPicker />);
  const input = screen.getByTestId('fleet-new-name');
  await waitFor(() => expect(call).toHaveBeenCalledWith('fleets.list', {}));
  fireEvent.change(input, { target: { value: 'lab' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.click(await screen.findByTestId('fleet-row-lab'));
  await waitFor(() => expect(sent).toContainEqual({ type: 'openFleet', home: '/u/.svall-lab', quit: false }));
});

// with no row or field to hold it, the dialog itself takes the keys
const escapeCloses = () => {
  expect(screen.getByTestId('fleet-picker').contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(store.getState().fleetPicker).toBeUndefined();
};

test('with svalld offline, the fleets cannot be listed or made, the picker says why, and Esc closes it', () => {
  store.getState().setStatus('offline');
  store.getState().setFleetPicker('menu');
  render(<FleetPicker />);
  expect(screen.getByTestId('fleet-picker-offline').textContent).toBe("Svall's background service is not connected, so fleets can't be listed or made. Quit and reopen Svall, or run svall doctor.");
  expect((screen.getByTestId('fleet-new-name') as HTMLInputElement).disabled).toBe(true);
  expect(call).not.toHaveBeenCalled();
  escapeCloses();
});
