// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { leaderLines, leadershipOf } from '@svall/protocol';
import { ApiError } from '../../src/api.js';
import { call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { CreationDialog } = await import('../../src/CreationDialog.js');
const { SettingsCard } = await import('../../src/SettingsCard.js');
const { LeaderPick } = await import('../../src/Leadership.js');

beforeEach(() => {
  freshStore();
  store.getState().selectIsland('i_b');
  call.mockImplementation(async (m, p) => m === 'robot.create' ? { id: 'c_new', ...p as object } : p);
});

const click = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element); }); };

test('Leader is off by default and clearing it creates an ordinary robot', async () => {
  store.getState().setNamingRobot(true);
  render(<CreationDialog />);
  const leader = screen.getByRole('checkbox', { name: 'Leader' });
  expect((leader as HTMLInputElement).checked).toBe(false);
  await click(leader);
  await click(leader);
  expect(screen.queryByText('Preview leader instructions')).toBeNull();
  fireEvent.change(screen.getByTestId('new-robot-name'), { target: { value: 'Leader' } });
  await click(screen.getByTestId('new-robot-create'));
  expect(call.mock.calls).toEqual([['robot.create', expect.objectContaining({ name: 'Leader' })]]);
  expect(call.mock.calls[0][1]).not.toHaveProperty('leader');
});

test.each(['Enter', 'Create'])('one checkbox is enough to create a leader with %s', async (submit) => {
  store.getState().setNamingRobot(true);
  render(<CreationDialog />);
  await click(screen.getByRole('checkbox', { name: 'Leader' }));
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  expect(screen.getByText(/agent quota/)).toBeTruthy();
  expect(screen.queryByText('Preview leader instructions')).toBeNull();
  if (submit === 'Enter') {
    await act(async () => { fireEvent.keyDown(screen.getByTestId('new-robot-name'), { key: 'Enter' }); });
  } else await click(screen.getByTestId('new-robot-create'));
  expect(call.mock.calls).toEqual([['robot.create', expect.objectContaining({ leader: true, islandId: 'i_b' })]]);
});

test('the sidebar switch shows the role and changes only this robot', async () => {
  const robot = store.getState().fleet.robots.c1;
  const { rerender } = render(<LeaderPick robot={robot} />);
  const toggle = screen.getByRole('switch', { name: 'Leader', checked: false });
  expect(toggle.textContent).toBe('off');
  expect(screen.queryByText('Leader settings')).toBeNull();
  await click(toggle);
  rerender(<LeaderPick robot={{ ...robot, leader: true }} />);
  expect(screen.getByRole('switch', { name: 'Leader', checked: true }).textContent).toBe('on');
  await click(toggle);
  expect(call.mock.calls).toEqual([
    ['robot.update', { id: 'c1', leader: true }],
    ['robot.update', { id: 'c1', leader: false }],
  ]);
});

test('a frozen robot explains why the Leader switch cannot change', async () => {
  const refuse = vi.fn();
  render(<LeaderPick robot={store.getState().fleet.robots.c1} refuse={refuse} />);
  await click(screen.getByRole('switch', { name: 'Leader' }));
  expect(refuse).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
});

test('Settings → Leaders previews edits and saves each fleet setting independently', async () => {
  render(<SettingsCard />);
  await click(screen.getByRole('tab', { name: 'Leaders' }));
  expect(screen.getByRole('tabpanel', { name: 'Leaders' })).toBeTruthy();
  await click(screen.getByRole('switch', { name: 'Use built-in instructions', checked: true }));
  await click(screen.getByRole('switch', { name: 'Let leaders start other leaders', checked: false }));
  const cap = screen.getByLabelText('Delegated robots per island');
  fireEvent.change(cap, { target: { value: '3' } });
  await click(screen.getByText('Preview leader instructions'));
  const text = screen.getByLabelText('Personal instructions');
  fireEvent.focus(text);
  fireEvent.input(text, { target: { value: 'Custom rules' } });
  expect(document.querySelector('pre')?.textContent).toBe(leaderLines({ ...leadershipOf({}), personal: 'Custom rules' }).join('\n'));
  await act(async () => { fireEvent.blur(text); });
  expect(call.mock.calls).toEqual([
    ['robot.leadership.set', { builtin: false }],
    ['robot.leadership.set', { subleaders: true }],
    ['robot.leadership.set', { cap: 3 }],
    ['robot.leadership.set', { personal: 'Custom rules' }],
  ]);
});

test('a failed personal instruction save offers a retry with the edited text', async () => {
  call.mockRejectedValueOnce(new Error('offline'));
  render(<SettingsCard />);
  await click(screen.getByRole('tab', { name: 'Leaders' }));
  const field = screen.getByLabelText('Personal instructions') as HTMLTextAreaElement;
  fireEvent.focus(field);
  fireEvent.input(field, { target: { value: 'Keep this edit' } });
  await act(async () => { fireEvent.blur(field); });
  expect(field.value).toBe('Keep this edit');
  expect(document.querySelector('pre')?.textContent).toContain('Keep this edit');
  const toast = store.getState().toast;
  expect(toast).toMatchObject({ text: 'offline', action: { label: 'Retry' } });
  await act(async () => { toast!.action!.run(); });
  expect(call.mock.calls).toEqual([
    ['robot.leadership.set', { personal: 'Keep this edit' }],
    ['robot.leadership.set', { personal: 'Keep this edit' }],
  ]);
});

test('an offline edit survives dismissing Retry and saves on the next blur', async () => {
  call.mockRejectedValueOnce(new Error('offline'));
  store.getState().toggleSettings(true, 'leaders');
  render(<SettingsCard />);
  const field = screen.getByLabelText('Personal instructions') as HTMLTextAreaElement;
  fireEvent.focus(field);
  fireEvent.input(field, { target: { value: 'Keep this edit' } });
  await act(async () => { fireEvent.blur(field); });
  store.getState().clearToast();
  fireEvent.focus(field);
  await act(async () => { fireEvent.blur(field); });
  expect(call).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenLastCalledWith('robot.leadership.set', { personal: 'Keep this edit' });
});

test('a refused edit restores the saved instructions and preview without a retry', async () => {
  call.mockRejectedValueOnce(new ApiError('invalid', 'invalid instructions'));
  store.getState().toggleSettings(true, 'leaders');
  render(<SettingsCard />);
  const field = screen.getByLabelText('Personal instructions') as HTMLTextAreaElement;
  fireEvent.focus(field);
  fireEvent.input(field, { target: { value: 'Refused edit' } });
  await act(async () => { fireEvent.blur(field); });
  expect(field.value).toBe('');
  expect(document.querySelector('pre')?.textContent).not.toContain('Refused edit');
  expect(store.getState().toast?.action).toBeUndefined();
});
