// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { chr, fleet } from '../fixtures.js';
import { bridge, call, freshStore, store } from './harness.js';

window.matchMedia ??= ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as never;
Element.prototype.setPointerCapture ??= function () {};
Element.prototype.hasPointerCapture ??= function () { return true; };

bridge.present = true;
vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());
vi.mock('../../src/resources/Shelf.js', () => ({ ResourcesLayer: () => null }));

const { Map } = await import('../../src/map/Map.js');
const { ContextMenu } = await import('../../src/ContextMenu.js');

beforeEach(async () => {
  freshStore();
  const f = fleet();
  f.islands.home.position = { x: 0, y: 20 };
  f.robots.h0 = chr('h0', 'home', { x: 0, y: 0 });
  store.getState().setFleet(f);
  render(<><Map /><ContextMenu /></>);
  await act(async () => {});
});

// fireEvent returns false when a listener called preventDefault, which is what keeps WebKit's own menu away
const rightClick = (testid: string): boolean => !fireEvent.contextMenu(screen.getByTestId(testid), { clientX: 40, clientY: 90 });
const pick = () => fireEvent.click(screen.getByTestId('menu-delete'));
// each row's title, a greyed one's reason left out, and whether it runs
const entries = () => screen.getAllByRole('menuitem').map((el) => [el.querySelector('.ctx-text')!.firstChild!.textContent, el.getAttribute('aria-disabled') !== 'true']);
// the islands stand alpha, beta, empty: the empty one last, so it moves up only
const menu = (deletable: boolean) => [['Rename', true], ['Collapse', true], ['Move up', true], ...(deletable ? [] : [['Move down', true]]), ['Resources…', true], ['Delete…', deletable]];

test('a robot on the map offers the same menu as the sidebar, and Delete opens the delete confirmation', () => {
  expect(rightClick('token-c0')).toBe(true);
  expect(entries()).toEqual([['Open terminal', true], ['Move to island', true], ['Move to column', true], ['Move down', true], ['Show in Finder', true], ['Resources…', true], ['Rename', true], ['Star', true], ['Delete…', true]]);
  pick();
  expect(store.getState().closingRobot).toBe('c0');
  expect(call).not.toHaveBeenCalled();
});

test('Rename on the map selects the robot and opens its card for the name', () => {
  rightClick('token-c0');
  fireEvent.click(screen.getByTestId('menu-rename'));
  expect(store.getState().selectedId).toBe('c0');
  expect(store.getState().sideCardOpen).toBe(true);
});

test('a crew member on mission control offers Delete too', () => {
  rightClick('token-h0');
  pick();
  expect(store.getState().closingRobot).toBe('h0');
});

test('an empty island offers Delete from its land and its label, which opens the island confirmation', () => {
  rightClick('island-i_e');
  expect(entries()).toEqual(menu(true));
  pick();
  expect(store.getState().deletingIsland).toBe('i_e');
  rightClick('island-label-i_e');
  expect(entries()).toEqual(menu(true));
});

test('an island with robots shows Delete greyed out, as the daemon refuses it', () => {
  rightClick('island-label-i_b');
  expect(entries()).toEqual(menu(false));
});

test('mission control offers its fold and Resources, and neither Rename nor Delete', () => {
  expect(rightClick('island-label-home')).toBe(true);
  expect(entries()).toEqual([['Collapse', true], ['Resources…', true]]);
});

test('a right press or a control press on a card selects nothing', () => {
  for (const press of [{ button: 2 }, { button: 0, ctrlKey: true }]) {
    fireEvent.pointerDown(screen.getByTestId('token-c0'), { pointerId: 1, ...press });
    fireEvent.pointerUp(screen.getByTestId('map'), { pointerId: 1, ...press });
  }
  expect(store.getState().selectedId).toBeUndefined();
  fireEvent.pointerDown(screen.getByTestId('token-c0'), { pointerId: 1 });
  fireEvent.pointerUp(screen.getByTestId('map'), { pointerId: 1 });
  expect(store.getState().selectedId).toBe('c0');
});

test('a right press puts away the hover card, so it stands under neither the menu nor the confirmation', async () => {
  vi.useFakeTimers();
  try {
    fireEvent.pointerEnter(screen.getByTestId('token-c0'));
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(screen.queryByTestId('hover-card')).not.toBeNull();
    fireEvent.pointerDown(screen.getByTestId('token-c0'), { pointerId: 1, button: 2 });
    expect(screen.queryByTestId('hover-card')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('mission control\'s name takes the keys: Enter selects it and Shift+F10 opens its menu', async () => {
  const { installKeyHandlers } = await import('../../src/keyboard.js');
  const off = installKeyHandlers({ store, api: { call } as never, bridge });
  try {
    const name = screen.getByTestId('island-pick-home');
    name.focus();
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(store.getState().selectedIslandId).toBe('home');
    fireEvent.keyDown(name, { key: 'F10', shiftKey: true });
    expect(entries().map(([title]) => title)).toEqual(['Collapse', 'Resources…']);
  } finally { off(); }
});
