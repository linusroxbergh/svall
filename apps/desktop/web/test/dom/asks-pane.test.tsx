// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Asks } from '@svall/protocol';
import { clock } from '../../src/phoneText.js';
import { call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());
vi.mock('../../src/TerminalArea.js', () => ({ TerminalArea: () => null }));

const { RobotPanes } = await import('../../src/RobotPanes.js');

const AT = Date.now() - 24 * 60_000;
const open = [
  { n: 1, label: 'User-level install', text: 'Run `npx impeccable update --user`?', at: AT },
  { n: 2, label: 'Agent tool lists', text: 'Keep both lists?', at: AT },
];
const withAsks = (asks: Asks | undefined) => act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/asks', value: asks }]));
const box = () => screen.getByTestId('asks-box') as HTMLTextAreaElement;
const lines = (id: string) => screen.queryAllByTestId(id).map((e) => e.textContent);

beforeEach(() => {
  freshStore();
  store.getState().setPanes('c0', { left: 'asks' });
});

test('drafting: the asks by number in the robot\'s words under the time they were raised, and the box that sends them all', async () => {
  withAsks({ next: 3, open });
  render(<RobotPanes id="c0" />);
  expect(screen.getByTestId('pane-left-asks-count').textContent).toBe('2');
  expect(screen.getByTestId('pane-left-asks-count').classList.contains('quiet')).toBe(true);
  expect(screen.getByText(/^Raised /).textContent).toBe(`Raised ${clock(AT)}, 24 minutes ago`);
  expect(lines('ask-open')).toEqual(['1User-level install: Run npx impeccable update --user?', '2Agent tool lists: Keep both lists?']);
  expect(screen.getByText('npx impeccable update --user').tagName).toBe('CODE');
  expect(screen.getByText(/typed into its terminal/).textContent).toBe('To c0, typed into its terminal');
  expect(box().placeholder).toBe('Message c0');
  expect(document.activeElement).toBe(box());

  fireEvent.change(box(), { target: { value: '1 run it\n2 what breaks?' } });
  call.mockResolvedValueOnce({ delivery: 'queued' });
  await act(async () => { fireEvent.click(screen.getByTestId('asks-send')); });
  expect(call).toHaveBeenCalledWith('robot.asks.send', { id: 'c0', text: '1 run it\n2 what breaks?' });
  expect(box().value).toBe('');
});

test('dismiss one keeps the other number and the draft, and dismissing the last clears the badge', async () => {
  withAsks({ next: 3, open });
  render(<RobotPanes id="c0" />);
  fireEvent.change(box(), { target: { value: '2 merge' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dismiss ask 1' })); });
  expect(call).toHaveBeenCalledWith('robot.asks.dismiss', { id: 'c0', numbers: [1] });
  withAsks({ next: 3, open: [open[1]] });
  expect(screen.getByTestId('pane-left-asks-count').textContent).toBe('1');
  expect(screen.queryByText('Dismiss all')).toBeNull();
  expect(box().value).toBe('2 merge');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dismiss ask 2' })); });
  expect(call).toHaveBeenLastCalledWith('robot.asks.dismiss', { id: 'c0', numbers: [2] });
  withAsks({ next: 3, open: [] });
  expect(screen.queryByTestId('pane-left-asks-count')).toBeNull();
  expect(box().value).toBe('2 merge');
  expect((screen.getByTestId('asks-send') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { box().dispatchEvent(new Event('chordsend')); });
  expect(call).toHaveBeenCalledTimes(2);
  fireEvent.change(box(), { target: { value: '' } });
  expect(screen.getByTestId('asks-empty')).toBeTruthy();
});

test('dismiss all names only the open asks, leaving the queued message available to take back', async () => {
  const sent = { text: '1 yes', labels: open, at: AT, delivery: 'queued' as const };
  withAsks({ next: 4, open, sent, settled: [{ n: 3, label: 'Done', at: AT + 1 }] });
  render(<RobotPanes id="c0" />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dismiss all' })); });
  expect(call).toHaveBeenCalledWith('robot.asks.dismiss', { id: 'c0', numbers: [1, 2] });
  withAsks({ next: 4, open: [], sent });
  expect(screen.getByTestId('asks-take-back')).toBeTruthy();
  expect(screen.queryByTestId('asks-box')).toBeNull();
});

test('a failed dismissal leaves the asks and reports the error', async () => {
  withAsks({ next: 3, open });
  render(<RobotPanes id="c0" />);
  call.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { fireEvent.click(screen.getByText('Dismiss all')); });
  expect(store.getState().toast?.text).toBe('offline');
  expect(lines('ask-open')).toHaveLength(2);
});

test('the box sends on the chord the shell hands it', async () => {
  withAsks({ next: 3, open });
  render(<RobotPanes id="c0" />);
  expect(box().dataset.sendChord).toBe('cmd+enter');
  fireEvent.change(box(), { target: { value: '1 yes' } });
  call.mockResolvedValueOnce({ delivery: 'delivered' });
  await act(async () => { box().dispatchEvent(new Event('chordsend')); });
  expect(call).toHaveBeenCalledWith('robot.asks.send', { id: 'c0', text: '1 yes' });
});

test('what is typed while a send is on its way stays in the box', async () => {
  withAsks({ next: 3, open });
  render(<RobotPanes id="c0" />);
  fireEvent.change(box(), { target: { value: '1 yes' } });
  let answer!: (v: unknown) => void;
  call.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
  fireEvent.click(screen.getByTestId('asks-send'));
  fireEvent.change(box(), { target: { value: '1 yes\nand 2?' } });
  await act(async () => { answer({ delivery: 'delivered' }); });
  expect(box().value).toBe('and 2?');
});

test('a refused send keeps the draft in the box under the reason', async () => {
  withAsks({ next: 3, open });
  render(<RobotPanes id="c0" />);
  fireEvent.change(box(), { target: { value: '1 yes' } });
  call.mockRejectedValueOnce(new Error('c0 is waiting on an answer; answer it, then send again'));
  await act(async () => { fireEvent.click(screen.getByTestId('asks-send')); });
  expect(screen.getByTestId('asks-refused').textContent).toBe('Not sent: c0 is waiting on an answer; answer it, then send again');
  expect(box().value).toBe('1 yes');
});

test('sent: the message waits with a way to take it back, which puts its text back in the box', async () => {
  withAsks({ next: 3, open, sent: { text: '1 run it', labels: open, at: AT, delivery: 'queued' } });
  render(<RobotPanes id="c0" />);
  expect(screen.getByTestId('asks-sent').textContent).toBe(`You, ${clock(AT)} · queued, goes in when its prompt line frees · take back1 run it`);
  call.mockResolvedValueOnce({ text: '1 run it' });
  await act(async () => { fireEvent.click(screen.getByTestId('asks-take-back')); });
  expect(call).toHaveBeenCalledWith('robot.asks.unsend', { id: 'c0' });
  expect(box().value).toBe('1 run it');
});

test('replied: settled asks dim to a line, the message says when it went in, and the robot\'s reply follows', () => {
  const later = AT + 120_000;
  withAsks({
    next: 4, open: [open[1]], settled: [{ n: 1, label: 'User-level install', at: AT }, { n: 3, label: 'Live config', at: AT }],
    sent: { text: '1 run it', labels: open, at: AT, delivery: 'delivered', deliveredAt: later, reply: { text: '1 is done.', at: later } },
  });
  render(<RobotPanes id="c0" />);
  expect(lines('ask-settled')).toEqual(['1User-level install · settled', '3Live config · settled']);
  expect(screen.getByTestId('asks').querySelector('.asks-list')?.firstElementChild?.textContent).toMatch(/^Raised /);
  expect(screen.getByTestId('pane-left-asks-count').textContent).toBe('1');
  expect(screen.getByTestId('asks-sent').textContent).toBe(`You, ${clock(AT)} · delivered ${clock(later)}1 run it`);
  expect(screen.getByTestId('asks-reply').textContent).toBe(`c0, ${clock(later)}1 is done.`);
  expect(box()).toBeTruthy();
});

test('empty: asks work independently of the scribe', () => {
  render(<RobotPanes id="c0" />);
  expect(screen.getByTestId('asks-empty').textContent).toBe('Nothing waits on you here.Questions c0 saves for you will appear here.');
  expect(screen.queryByTestId('asks-box')).toBeNull();
  expect(screen.queryByTestId('pane-left-asks-count')).toBeNull();
  act(() => store.getState().applyPatch([{ op: 'add', path: '/scribeOff', value: true }]));
  expect(screen.getByTestId('asks-empty').textContent).toBe('Nothing waits on you here.Questions c0 saves for you will appear here.');
});

test('a message that could not go in says why and puts its text back in the box once', () => {
  withAsks({ next: 3, open, sent: { text: '1 run it', labels: open, at: AT, delivery: 'failed', error: "c0's terminal or agent went before it went in" } });
  render(<RobotPanes id="c0" />);
  expect(screen.getByTestId('asks-refused').textContent).toBe("Not sent: c0's terminal or agent went before it went in");
  expect(box().value).toBe('1 run it');
  fireEvent.change(box(), { target: { value: '' } });
  withAsks({ next: 3, open, sent: { text: '1 run it', labels: open, at: AT, delivery: 'failed', error: 'x' } });
  expect(box().value).toBe('');
});

test('a message that could not go in after every ask settled still says why, with its text in the box', () => {
  const settled = [{ n: 1, label: 'User-level install', at: AT }];
  withAsks({ next: 2, open: [], settled, sent: { text: '1 run it', labels: open, at: AT + 1, delivery: 'failed', error: 'gone' } });
  render(<RobotPanes id="c0" />);
  expect(screen.getByTestId('asks-refused').textContent).toBe('Not sent: gone');
  expect(box().value).toBe('1 run it');
});

test('the draft stays in view when the last open ask settles while the user types', () => {
  withAsks({ next: 3, open });
  render(<RobotPanes id="c0" />);
  fireEvent.change(box(), { target: { value: '1 yes' } });
  withAsks({ next: 3, open: [], settled: open.map(({ n, label, at }) => ({ n, label, at })) });
  expect(box().value).toBe('1 yes');
});

test('a first ask arriving leaves the keys where the user is typing, as under Settings', () => {
  render(<><input data-testid="elsewhere" /><RobotPanes id="c0" /></>);
  act(() => store.getState().toggleSettings(true));
  screen.getByTestId('elsewhere').focus();
  withAsks({ next: 3, open });
  expect(document.activeElement).toBe(screen.getByTestId('elsewhere'));
});

test('the Raised line counts on while nothing else changes', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'Date'] });
  try {
    withAsks({ next: 3, open });
    render(<RobotPanes id="c0" />);
    act(() => { vi.advanceTimersByTime(30 * 60_000); });
    expect(screen.getByText(/^Raised /).textContent).toBe(`Raised ${clock(AT)}, 54 minutes ago`);
  } finally {
    vi.useRealTimers();
  }
});

test('a failed message cleared from the box stays out of it when the pane opens again', () => {
  withAsks({ next: 3, open, sent: { text: '1 run it', labels: open, at: AT + 2, delivery: 'failed', error: 'gone' } });
  const first = render(<RobotPanes id="c0" />);
  expect(box().value).toBe('1 run it');
  fireEvent.change(box(), { target: { value: '' } });
  first.unmount();
  render(<RobotPanes id="c0" />);
  expect(box().value).toBe('');
});

test('new asks arriving while the user types append below, leaving the numbers and the draft as they were', () => {
  withAsks({ next: 3, open });
  render(<RobotPanes id="c0" />);
  fireEvent.change(box(), { target: { value: '1 yes' } });
  withAsks({ next: 4, open: [...open, { n: 3, label: 'Live config', text: 'Commit it?', at: AT + 60_000 }] });
  expect(lines('ask-open').map((l) => l!.slice(0, 1))).toEqual(['1', '2', '3']);
  expect(screen.getAllByText(/^Raised /)).toHaveLength(2);
  expect(box().value).toBe('1 yes');
});
