// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import { fleet } from '../fixtures.js';
import { call, freshStore, retryHome, sent, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());
vi.mock('../../src/TerminalArea.js', () => ({ TerminalArea: () => null }));
// each mount of the Files view, which watches the robot's folder where it runs
const mounts = vi.hoisted(() => [] as string[]);
vi.mock('../../src/ide/FilesArea.js', async () => {
  const { useEffect } = await import('react');
  return { FilesArea: ({ id }: { id: string }) => { useEffect(() => { mounts.push(id); }, [id]); return null; }, TreeGrip: () => null };
});

const { RobotPanes } = await import('../../src/RobotPanes.js');

const VAULT = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
// what stands in a pane: its line, then what it says under it and its button
const away = (el: Element) => [...el.querySelector('.away-says')!.children].map((e) => e.textContent);

beforeEach(() => {
  freshStore();
  const f = fleet();
  f.machines = { [VAULT]: { name: 'linus-vault', reachable: true, since: 0 } };
  store.getState().setFleet(f);
});

test('a robot on a worker offers Files and Changes, and while its machine is unreachable they say so, asking it nothing', () => {
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/machine', value: VAULT }]));
  const { unmount } = render(<RobotPanes id="c0" />);
  expect(screen.getByTestId('pane-left-files')).toBeTruthy();
  expect(screen.getByTestId('pane-left-changes')).toBeTruthy();
  unmount();

  act(() => store.getState().applyPatch([{ op: 'replace', path: `/machines/${VAULT}/reachable`, value: false }]));
  act(() => store.getState().setPanes('c0', { left: 'files', right: 'changes' }));
  render(<RobotPanes id="c0" />);
  expect(screen.getByTestId('pane-left-files')).toBeTruthy();
  const said = ['linus-vault is not reachable', 'Its terminal, files and changes show again when it answers.', 'Check linus-vault'];
  expect(screen.getAllByTestId('pane-elsewhere').map(away)).toEqual([said, said]);
  expect(call.mock.calls.map(([m]) => m).filter((m) => /^(fs|repo)\./.test(m))).toEqual([]);
  // the check is the card's: the Machines panel opens on a check of the machine
  fireEvent.click(screen.getAllByTestId('away-check')[0]);
  expect(sent.at(-1)).toEqual({ type: 'host.start', op: 'doctor', args: { name: 'linus-vault' } });
  expect([store.getState().hostOpen, store.getState().hostMachine]).toEqual([true, 'linus-vault']);
});

test('on this Mac\'s copy of the fleet, a far robot\'s Files say how old the copy is and try the home again', () => {
  const MAC = '11111111-1111-4111-8111-111111111111' as MachineId;
  const STUDIO = '22222222-2222-4222-8222-222222222222' as MachineId;
  const at = new Date(2026, 10, 10, 9, 30).getTime();
  act(() => {
    store.getState().applyPatch([{ op: 'add', path: `/machines/${STUDIO}`, value: { name: 'studio', reachable: true, since: 0, snapshot: { version: 1, at } } }]);
    store.getState().setVia({ machine: MAC, home: STUDIO, name: 'studio' });
    store.getState().setHome({ name: 'studio', state: 'unreachable' } as never);
    store.getState().setPanes('c0', { left: 'files' });
  });
  render(<RobotPanes id="c0" />);
  const time = new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  expect(away(screen.getByTestId('pane-elsewhere'))).toEqual(['studio is not reachable', `Showing the fleet as of ${time}.`, 'Try again']);
  expect(time).not.toMatch(/2026/);
  fireEvent.click(screen.getByTestId('away-retry'));
  expect(retryHome).toHaveBeenCalled();
});

test('a shell on a robot\'s machine waits while that machine is not reachable, saying why', () => {
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/machine', value: VAULT }]));
  act(() => store.getState().setPanes('c0', { left: 'terminal', right: 'files' }));
  const { rerender } = render(<RobotPanes id="c0" />);
  const shell = () => screen.getAllByTestId(/^pane-(left|right)-terminal-there$/).map((b) => [b.getAttribute('aria-disabled') === 'true', b.dataset.tip]);
  expect(shell()).toEqual([[false, "A terminal on linus-vault in /tmp"], [false, "A terminal on linus-vault in /tmp"]]);
  act(() => store.getState().applyPatch([{ op: 'replace', path: `/machines/${VAULT}/reachable`, value: false }]));
  rerender(<RobotPanes id="c0" />);
  expect(shell()).toEqual([[true, 'linus-vault is not reachable'], [true, 'linus-vault is not reachable']]);
});

test('while its machine runs a different build, Files and Changes say so as the terminal does', () => {
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/machine', value: VAULT }]));
  act(() => store.getState().applyPatch([{ op: 'replace', path: `/machines/${VAULT}`, value: { name: 'linus-vault', reachable: false, since: 0, mismatch: true } }]));
  act(() => store.getState().setPanes('c0', { left: 'files', right: 'changes' }));
  render(<RobotPanes id="c0" />);
  expect(screen.getAllByTestId('pane-elsewhere').map((e) => away(e)[0])).toEqual(['linus-vault runs a different build; upgrade it under Machines', 'linus-vault runs a different build; upgrade it under Machines']);
});

test('a robot on a worker says under each pane\'s head where it runs, and one here says nothing', () => {
  act(() => store.getState().setPanes('c0', { left: 'terminal', right: 'files' }));
  const { unmount } = render(<RobotPanes id="c0" />);
  expect(screen.queryAllByTestId(/^pane-(left|right)-machine$/)).toEqual([]);
  unmount();
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/machine', value: VAULT }]));
  render(<RobotPanes id="c0" />);
  expect(screen.getAllByTestId(/^pane-(left|right)-machine$/).map((e) => e.textContent)).toEqual(['Runs on linus-vault', 'Runs on linus-vault']);
});

test('a move mounts the Files view anew, to watch the folder on the machine the robot runs on now', () => {
  mounts.length = 0;
  act(() => store.getState().setPanes('c0', { left: 'files' }));
  render(<RobotPanes id="c0" />);
  expect(mounts).toEqual(['c0']);
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/machine', value: VAULT }]));
  expect(mounts).toEqual(['c0', 'c0']);
});

test('a robot on this Mac keeps its Files and Changes panes', () => {
  render(<RobotPanes id="c0" />);
  expect(screen.getByTestId('pane-left-files')).toBeTruthy();
  expect(screen.getByTestId('pane-left-changes')).toBeTruthy();
});

test('a robot elsewhere offers a terminal there from each pane\'s line, and one here offers none', async () => {
  const MAC = '11111111-1111-4111-8111-111111111111' as MachineId;
  const STUDIO = '22222222-2222-4222-8222-222222222222' as MachineId;
  act(() => { store.getState().setVia({ machine: MAC, home: STUDIO, name: 'studio', online: true }); store.getState().setPanes('c0', { left: 'terminal', right: 'files' }); });
  const { rerender } = render(<RobotPanes id="c0" />);
  expect(screen.getByTestId('pane-left-machine').textContent).toBe('Runs on studio');
  expect(screen.getByTestId('pane-right-terminal-there').textContent).toBe('Terminal on studio');
  fireEvent.click(screen.getByTestId('pane-right-terminal-there'));
  expect(store.getState().hostTerminal).toEqual({ run: "cd '/tmp'" });
  expect(store.getState().hostMachine).toBe('studio');
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/machine', value: MAC }]));
  rerender(<RobotPanes id="c0" />);
  expect(screen.queryByTestId('pane-left-machine')).toBeNull();
  expect(screen.queryByTestId('pane-left-terminal-there')).toBeNull();
});

test('a pane\'s tabs say which is open, Tab stops on that one, and the arrows open the next without walking the robots', () => {
  // on a machine that cannot be reached, so the panes say so rather than read it
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/machine', value: VAULT }]));
  act(() => store.getState().applyPatch([{ op: 'replace', path: `/machines/${VAULT}/reachable`, value: false }]));
  act(() => store.getState().setPanes('c0', { left: 'files' }));
  act(() => store.getState().select('c0'));
  render(<RobotPanes id="c0" />);
  const tab = (kind: string) => screen.getByTestId(`pane-left-${kind}`);
  expect([tab('files').getAttribute('aria-selected'), tab('files').tabIndex, tab('changes').tabIndex]).toEqual(['true', 0, -1]);
  tab('files').focus();
  const reached = vi.fn();
  window.addEventListener('keydown', reached);
  fireEvent.keyDown(tab('files'), { key: 'ArrowRight' });
  window.removeEventListener('keydown', reached);
  expect(store.getState().ide.c0?.panes.left).toBe('changes');
  expect(document.activeElement).toBe(tab('changes'));
  expect(reached).not.toHaveBeenCalled();
});

test('with both panes open each strip has a name of its own, and each open tab and its pane name each other', () => {
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/machine', value: VAULT }]));
  act(() => store.getState().applyPatch([{ op: 'replace', path: `/machines/${VAULT}/reachable`, value: false }]));
  act(() => store.getState().setPanes('c0', { left: 'files', right: 'changes' }));
  render(<RobotPanes id="c0" />);
  expect(screen.getAllByRole('tablist').map((l) => l.getAttribute('aria-label'))).toEqual(['Left pane', 'Right pane']);
  for (const side of ['left', 'right']) {
    const tab = screen.getAllByRole('tab', { selected: true }).find((t) => t.dataset.testid?.startsWith(`pane-${side}-`))!;
    const panel = document.getElementById(tab.getAttribute('aria-controls')!)!;
    expect([panel.getAttribute('role'), panel.getAttribute('aria-labelledby')]).toEqual(['tabpanel', tab.id]);
    expect(screen.getByTestId(`pane-${side}`).contains(panel)).toBe(true);
  }
});

test('a split in a card too narrow for two shows the pane last filled, with a way to close the one there is no room for', () => {
  act(() => store.getState().setPanes('c0', { left: 'terminal' }));
  const { container, unmount } = render(<RobotPanes id="c0" width={500} room={500} />);
  const q = within(container);
  // a card that could never hold two offers no split
  expect(q.queryByTestId('pane-split')).toBeNull();
  act(() => store.getState().setPanes('c0', { left: 'terminal', right: 'files' }));
  expect(q.queryByTestId('pane-left')).toBeNull();
  expect(q.getByTestId('pane-right-files').dataset.active).toBe('true');
  fireEvent.click(q.getByTestId('pane-hidden-close'));
  expect(store.getState().ide.c0?.panes ?? { left: 'terminal' }).toMatchObject({ left: 'files' });
  unmount();
});

test('the divider between two panes takes the arrows, a long step with Shift, and says the left pane\'s share', () => {
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/machine', value: VAULT }]));
  act(() => store.getState().applyPatch([{ op: 'replace', path: `/machines/${VAULT}/reachable`, value: false }]));
  act(() => store.getState().setPanes('c0', { left: 'files', right: 'changes' }));
  render(<RobotPanes id="c0" />);
  const divider = screen.getByRole('separator', { name: 'Resize the panes' });
  expect([divider.tabIndex, divider.getAttribute('aria-valuenow')]).toEqual([0, '50']);
  fireEvent.keyDown(divider, { key: 'ArrowRight' });
  expect(store.getState().ide.c0?.ratio).toBeCloseTo(0.55);
  fireEvent.keyDown(divider, { key: 'ArrowLeft', shiftKey: true });
  expect(store.getState().ide.c0?.ratio).toBeCloseTo(0.35);
  expect(divider.getAttribute('aria-valuenow')).toBe('35');
});
