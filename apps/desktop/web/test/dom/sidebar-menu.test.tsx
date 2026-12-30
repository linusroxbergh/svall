// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { bridge, call, freshStore, sent, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { Sidebar } = await import('../../src/Sidebar.js');
const { ContextMenu } = await import('../../src/ContextMenu.js');

beforeEach(() => {
  bridge.present = true;
  freshStore();
  render(<><Sidebar /><ContextMenu /></>);
});

// fireEvent returns false when a listener called preventDefault, which is what keeps WebKit's own menu away
const rightClick = (testid: string): boolean => !fireEvent.contextMenu(screen.getByTestId(testid), { clientX: 40, clientY: 90 });

const pick = (title: string) => fireEvent.click(screen.getByTestId(`menu-${title}`));
// each row's title, a greyed one's reason left out, and whether it runs
const entries = () => screen.getAllByRole('menuitem').map((el) => [el.querySelector('.ctx-text')!.firstChild!.textContent, el.getAttribute('aria-disabled') !== 'true']);
// the islands stand alpha, beta, empty: the empty one last, so it moves up only
const menu = (deletable: boolean) => [['Rename', true], ['Collapse', true], ['Move up', true], ...(deletable ? [] : [['Move down', true]]), ['Resources…', true], ['Delete…', deletable]];
// c0 stands first on its island, so it moves down only
const robotMenu = [['Open terminal', true], ['Move to island', true], ['Move to column', true], ['Move down', true], ['Show in Finder', true], ['Resources…', true], ['Rename', true], ['Star', true], ['Delete…', true]];

test('a robot row opens the app menu at the pointer, and Delete opens the delete confirmation', () => {
  expect(rightClick('sb-robot-c0')).toBe(true);
  expect(entries()).toEqual(robotMenu);
  pick('delete');
  expect(store.getState().closingRobot).toBe('c0');
  expect(call).not.toHaveBeenCalled();
});

test('an empty island offers Delete, which opens the island confirmation', () => {
  rightClick('sb-island-i_e');
  expect(entries()).toEqual(menu(true));
  pick('delete');
  expect(store.getState().deletingIsland).toBe('i_e');
});

test('an island with robots shows Delete greyed out, as the daemon refuses it', () => {
  rightClick('sb-island-i_b');
  expect(entries()).toEqual(menu(false));
});

test('Rename takes the keys from any terminal into a name field on the robot row, and Enter saves the new name', () => {
  rightClick('sb-robot-c0');
  expect(sent).toContainEqual({ type: 'term.focus' });
  pick('rename');
  const field = screen.getByTestId('robot-name-input') as HTMLInputElement;
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: '  auth fix ' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(call).toHaveBeenCalledWith('robot.update', { id: 'c0', name: 'auth fix' });
  expect(screen.queryByTestId('robot-name-input')).toBeNull();
});

test('Escape, or a name left as it was, leaves the robot unrenamed', () => {
  rightClick('sb-robot-c0');
  pick('rename');
  fireEvent.change(screen.getByTestId('robot-name-input'), { target: { value: 'other' } });
  fireEvent.keyDown(screen.getByTestId('robot-name-input'), { key: 'Escape' });
  expect(screen.queryByTestId('robot-name-input')).toBeNull();
  rightClick('sb-robot-c0');
  pick('rename');
  fireEvent.blur(screen.getByTestId('robot-name-input'));
  expect(call).not.toHaveBeenCalled();
});

test('Rename puts an island row into its name field', () => {
  rightClick('sb-island-i_b');
  pick('rename');
  const field = screen.getByTestId('island-name-input');
  fireEvent.change(field, { target: { value: 'gamma' } });
  fireEvent.blur(field);
  expect(call).toHaveBeenCalledWith('island.update', { id: 'i_b', name: 'gamma' });
});

test('mission control offers its fold and Resources, and a row being renamed keeps the default menu', () => {
  expect(rightClick('sb-island-home')).toBe(true);
  expect(entries()).toEqual([['Collapse', true], ['Resources…', true]]);
  act(() => store.getState().closeMenu());
  fireEvent.doubleClick(screen.getByTestId('sb-island-i_a'));
  expect(rightClick('island-name-input')).toBe(false);
  rightClick('sb-robot-c0');
  pick('rename');
  expect(rightClick('robot-name-input')).toBe(false);
  expect(screen.queryByTestId('context-menu')).toBeNull();
});

test('a page without the shell draws the same menu', () => {
  bridge.present = false;
  expect(rightClick('sb-robot-c2')).toBe(true);
  // c2 is alone on its island, with nowhere to step
  expect(entries()).toEqual(robotMenu.filter(([title]) => title !== 'Move down'));
});

test('a second right-click replaces the menu, and a pick answers that one', () => {
  rightClick('sb-island-i_e');
  rightClick('sb-robot-c2');
  expect(screen.getAllByTestId('context-menu')).toHaveLength(1);
  pick('delete');
  expect(store.getState().closingRobot).toBe('c2');
  expect(store.getState().deletingIsland).toBeUndefined();
});

test('the sidebar holds its animation still while the app is in the background', () => {
  const paused = () => screen.getByTestId('sidebar').getAttribute('data-paused');
  expect(paused()).toBe('false');
  act(() => store.getState().setActive(false));
  expect(paused()).toBe('true');
});

test('a folded island counts its unread and blocked robots, not their open asks', () => {
  const patch = (path: string, value: unknown) => act(() => store.getState().applyPatch([{ op: 'add', path, value }]));
  patch('/islands/i_b/collapsed', true);
  patch('/robots/c0/asks', { next: 2, open: [{ n: 1, label: 'a', text: 'A?', at: 0 }] });
  expect(screen.queryByTestId('sb-island-attention-i_b')).toBeNull();
  patch('/robots/c1/unread', true);
  expect(screen.getByTestId('sb-island-attention-i_b').textContent).toBe('1');
});

test('Shift+F10 on a focused row opens its menu at the row with its first row ready, and the ⋯ opens the same menu', async () => {
  const { installKeyHandlers } = await import('../../src/keyboard.js');
  const off = installKeyHandlers({ store, api: { call } as never, bridge });
  try {
    screen.getByTestId('sb-robot-c0').querySelector<HTMLElement>('.sb-pick')!.focus();
    fireEvent.keyDown(document.activeElement!, { key: 'F10', shiftKey: true });
    expect(entries()).toEqual(robotMenu);
    expect(store.getState().menu?.keys).toBe(true);
    const box = screen.getByTestId('context-menu');
    expect(document.getElementById(box.getAttribute('aria-activedescendant')!)?.textContent).toBe('Open terminal');
    act(() => store.getState().closeMenu());
    fireEvent.click(screen.getByTestId('sb-robot-more-c0'));
    expect(entries()).toEqual(robotMenu);
    expect(store.getState().selectedId).not.toBe('c0');
  } finally { off(); }
});

test('Move down steps a robot past the next on its island, and Move up an island past the one above it', () => {
  rightClick('sb-robot-c0');
  pick('step-on');
  expect(call).toHaveBeenCalledWith('robot.reorder', { id: 'c0', targetId: 'c1', after: true });
  rightClick('sb-island-i_e');
  pick('step-back');
  expect(call).toHaveBeenCalledWith('island.reorder', { id: 'i_e', targetId: 'i_b', after: false });
});

test.each([
  ['a text field', '<input id="t" />'],
  ['an editor', '<div class="cm-editor"><div id="t" tabindex="0"></div></div>'],
  ['a terminal', '<div data-testid="surface"><div id="t" tabindex="0"></div></div>'],
  ['a dialog', '<div role="dialog" aria-modal="true"><button id="t">Cancel</button></div>'],
])('Shift+F10 and the menu key leave %s its own keys and open no menu', async (_, html) => {
  const { installKeyHandlers } = await import('../../src/keyboard.js');
  const off = installKeyHandlers({ store, api: { call } as never, bridge });
  const host = document.body.appendChild(document.createElement('div'));
  host.innerHTML = html;
  const asked = vi.fn();
  window.addEventListener('contextmenu', asked);
  try {
    document.getElementById('t')!.focus();
    for (const key of [{ key: 'F10', shiftKey: true }, { key: 'ContextMenu' }]) {
      expect(fireEvent.keyDown(document.activeElement!, key)).toBe(true);
    }
    expect(asked).not.toHaveBeenCalled();
    expect(store.getState().menu).toBeUndefined();
  } finally { window.removeEventListener('contextmenu', asked); host.remove(); off(); }
});
