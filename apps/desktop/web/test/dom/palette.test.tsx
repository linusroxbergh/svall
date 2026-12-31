// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { bridge, call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { CommandPalette } = await import('../../src/CommandPalette.js');
const { dispatchKey, installKeyHandlers } = await import('../../src/keyboard.js');

let off: () => void;
beforeEach(() => {
  freshStore();
  off = installKeyHandlers({ store, api: { call } as never, bridge });
});
afterEach(() => off());

const labels = () => screen.queryAllByTestId('palette-row').map((r) => r.textContent);
const query = () => screen.getByTestId('palette-query');

test('Cmd+Shift+P opens the palette and closes it again, closing any other dialog first', async () => {
  store.getState().setMissionPrompt(true);
  await dispatchKey({ type: 'palette' }, { store, api: { call } as never, bridge });
  expect(store.getState().palette).toBe(true);
  expect(store.getState().missionPrompt).toBe(false);
  fireEvent.keyDown(document.body, { key: 'p', metaKey: true, shiftKey: true });
  expect(store.getState().palette).toBe(false);
});

test('lists every command with the key it answers to now, and leaves out itself and Quit', () => {
  store.getState().setSettings({ bindings: { newRobot: 'cmd+shift+n', nextRobot: null } });
  store.getState().setPalette(true);
  render(<CommandPalette />);
  expect(labels()).toContain('New robot…⌘⇧N');
  expect(labels()).toContain('Next robot');
  expect(labels()).toContain('Keyboard shortcuts');
  expect(labels().some((l) => l?.startsWith('Commands') || l?.startsWith('Quit'))).toBe(false);
});

test('typed words narrow the list in any order, and the arrows and Enter run the one picked', () => {
  store.getState().setPalette(true);
  render(<CommandPalette />);
  fireEvent.change(query(), { target: { value: 'pane files' } });
  expect(labels()).toEqual(['Files pane⌘3']);
  fireEvent.change(query(), { target: { value: 'robot' } });
  expect(labels()).toEqual(['New robot…⌘T', 'Previous robot⌘K', 'Next robot⌘J']);
  fireEvent.keyDown(query(), { key: 'ArrowDown' });
  fireEvent.keyDown(query(), { key: 'ArrowDown' });
  fireEvent.keyDown(query(), { key: 'ArrowDown' });
  fireEvent.keyDown(query(), { key: 'Enter' });
  expect(store.getState().palette).toBe(false);
  expect(store.getState().namingRobot).toBe(true);
});

test('Esc closes the palette and leaves the card under it open; nothing matching says so', () => {
  store.getState().focus('c0');
  store.getState().setPalette(true);
  render(<CommandPalette />);
  fireEvent.change(query(), { target: { value: 'zzz' } });
  expect(screen.getByTestId('palette-none')).toBeTruthy();
  fireEvent.keyDown(query(), { key: 'Escape' });
  expect(store.getState().palette).toBe(false);
  expect(store.getState().card).toBe('c0');
});

test('a click runs the command', () => {
  store.getState().setPalette(true);
  render(<CommandPalette />);
  fireEvent.change(query(), { target: { value: 'settings' } });
  fireEvent.click(screen.getByText('Settings'));
  expect(store.getState().palette).toBe(false);
  expect(store.getState().settingsOpen).toBe(true);
});

test('Leader settings opens the Leaders tab directly', () => {
  store.getState().setPalette(true);
  render(<CommandPalette />);
  fireEvent.change(query(), { target: { value: 'leader' } });
  fireEvent.keyDown(query(), { key: 'Enter' });
  expect(store.getState().palette).toBe(false);
  expect(store.getState().settingsOpen).toBe(true);
  expect(store.getState().settingsAsk?.pane).toBe('leaders');
});

test('the selected robot\'s menu comes first under its kind, a submenu\'s rows under theirs, and runs from here', () => {
  store.getState().select('c0');
  store.getState().setPalette(true);
  render(<CommandPalette />);
  const robot = labels().filter((l) => l?.startsWith('Robot: '));
  expect(robot.slice(0, 3)).toEqual(['Robot: Open terminal', 'Robot: Move to island › alpha', 'Robot: Move to island › beta']);
  expect(robot.at(-1)).toBe('Robot: Delete…');
  expect(labels()[0]).toBe('Robot: Open terminal');
  fireEvent.change(query(), { target: { value: 'robot delete' } });
  fireEvent.keyDown(query(), { key: 'Enter' });
  expect(store.getState().closingRobot).toBe('c0');
});

test('a selected island offers its own rows, leaving out a Delete it cannot run yet', () => {
  store.getState().selectIsland('i_b');
  store.getState().setPalette(true);
  render(<CommandPalette />);
  expect(labels().filter((l) => l?.startsWith('Island: '))).toEqual(['Island: Rename', 'Island: Collapse', 'Island: Move up', 'Island: Move down', 'Island: Resources…']);
  expect(labels()).toContain('New island…');
});

test('the fleet\'s commands are listed once: the ones the keys reach under their key, the rest from the fleet menu', () => {
  store.getState().setPalette(true);
  render(<CommandPalette />);
  expect(labels()).toContain('Machines…');
  expect(labels()).toContain('Open archive');
  expect(labels().filter((l) => /^(Ask mission control…|Arrange islands|Open a fleet…)$/.test(l ?? ''))).toEqual([]);
  fireEvent.change(query(), { target: { value: 'machines' } });
  fireEvent.keyDown(query(), { key: 'Enter' });
  expect(store.getState().hostOpen).toBe(true);
});

test('a screen reader hears a modal dialog, and the field names the command the arrows are on', () => {
  store.getState().setPalette(true);
  render(<CommandPalette />);
  expect(screen.getByRole('dialog', { name: 'Command palette' }).getAttribute('aria-modal')).toBe('true');
  const field = screen.getByRole('combobox', { name: 'Command' });
  expect(document.getElementById(field.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('listbox');
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  expect(document.getElementById(field.getAttribute('aria-activedescendant')!)).toBe(screen.getAllByTestId('palette-row')[1]);
});

test.each([['a long list', ''], ['one result', 'pane files']])('Tab and Shift+Tab keep the keys in the field with %s, and closing gives the focus back', async (_, typed) => {
  const opener = document.body.appendChild(document.createElement('button'));
  opener.focus();
  store.getState().setPalette(true);
  const { unmount } = render(<CommandPalette />);
  fireEvent.change(query(), { target: { value: typed } });
  expect(screen.getByRole('listbox').tabIndex).toBe(-1);
  for (const shiftKey of [false, true]) {
    expect(fireEvent.keyDown(query(), { key: 'Tab', shiftKey })).toBe(false);
    expect(document.activeElement).toBe(query());
  }
  fireEvent.keyDown(query(), { key: 'ArrowDown' });
  expect(screen.getAllByTestId('palette-row')[typed ? 0 : 1]!.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(query(), { key: 'Escape' });
  unmount();
  await new Promise((r) => setTimeout(r));
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

test('a robot or an island typed by name is listed above the commands, with its status, and Enter goes to it', () => {
  store.getState().setPalette(true);
  render(<CommandPalette />);
  expect(screen.queryAllByTestId('palette-place')).toEqual([]);
  fireEvent.change(query(), { target: { value: 'c1' } });
  const [robot] = screen.getAllByTestId('palette-place');
  expect(robot!.textContent).toBe('c1beta');
  expect(robot!.querySelector('.sdot')).toBeTruthy();
  fireEvent.keyDown(query(), { key: 'Enter' });
  expect(store.getState().palette).toBe(false);
  expect(store.getState().selectedId).toBe('c1');

  act(() => store.getState().setPalette(true));
  fireEvent.change(query(), { target: { value: 'alpha' } });
  expect(screen.getAllByTestId('palette-place').map((r) => r.textContent)).toEqual(['alpha1']);
  expect(screen.getByText('Islands')).toBeTruthy();
  fireEvent.keyDown(query(), { key: 'Enter' });
  expect(store.getState().selectedIslandId).toBe('i_a');
});
