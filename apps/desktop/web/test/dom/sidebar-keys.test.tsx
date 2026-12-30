// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { Sidebar } = await import('../../src/Sidebar.js');

beforeEach(() => {
  freshStore();
  render(<Sidebar />);
});

const picks = () => [...document.querySelectorAll<HTMLElement>('.sb-pick')];
const stops = () => picks().filter((p) => p.tabIndex === 0).map((p) => p.dataset.pick);
const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });

test('Tab reaches the islands once, at the row picked, else the first', () => {
  expect(stops()).toEqual(['island:i_a']);
  act(() => store.getState().select('c0'));
  expect(stops()).toEqual(['robot:c0']);
  act(() => store.getState().selectIsland('i_e'));
  expect(stops()).toEqual(['island:i_e']);
});

test('the arrows pick the row above or below without opening a terminal, and Left and Right fold an island', () => {
  picks()[0]!.focus();
  key('ArrowDown');
  expect(document.activeElement?.getAttribute('data-pick')).toBe('robot:c2');
  expect([store.getState().selectedId, store.getState().card]).toEqual(['c2', undefined]);
  key('ArrowDown');
  key('ArrowDown');
  expect([store.getState().selectedId, store.getState().card]).toEqual(['c0', undefined]);
  key('ArrowUp');
  expect(store.getState().selectedIslandId).toBe('i_b');
  key('ArrowLeft');
  expect(call).toHaveBeenCalledWith('island.update', { id: 'i_b', collapsed: true });
  key('End');
  expect(document.activeElement?.getAttribute('data-pick')).toBe('island:home');
});

test('a click on a robot picks it, Enter opens its terminal, and F2 renames it', () => {
  const name = screen.getByTestId('sb-robot-c0').querySelector<HTMLElement>('.sb-pick')!;
  name.focus();
  fireEvent.click(name);
  expect([store.getState().selectedId, store.getState().card]).toEqual(['c0', undefined]);
  fireEvent.keyDown(name, { key: 'Enter' });
  expect(store.getState().card).toBe('c0');
  fireEvent.keyDown(name, { key: 'F2' });
  expect(screen.getByTestId('robot-name-input')).toBeTruthy();
});

test('a focused width grip takes the arrows, a long step with Shift, and the card\'s grows away from its edge', async () => {
  const { SideGrip } = await import('../../src/SideGrip.js');
  render(<><SideGrip side="sidebar" /><SideGrip side="card" /></>);
  const { sidebar, card } = store.getState().sideWidths;
  const grip = screen.getByTestId('side-drag-sidebar');
  expect(grip.tabIndex).toBe(0);
  expect([grip.getAttribute('aria-valuenow'), grip.getAttribute('aria-valuemin'), grip.getAttribute('aria-valuemax')]).toEqual([String(sidebar), '180', '480']);
  fireEvent.keyDown(grip, { key: 'ArrowRight' });
  expect(store.getState().sideWidths.sidebar).toBe(sidebar + 16);
  expect(grip.getAttribute('aria-valuenow')).toBe(String(sidebar + 16));
  fireEvent.keyDown(grip, { key: 'ArrowLeft', shiftKey: true });
  expect(store.getState().sideWidths.sidebar).toBe(sidebar + 16 - 64);
  fireEvent.keyDown(screen.getByTestId('side-drag-card'), { key: 'ArrowLeft' });
  expect(store.getState().sideWidths.card).toBe(card + 16);
});

test('a pick by a chord while a row holds the focus takes the focus to the row picked, so Enter opens that one', () => {
  const rowOf = (id: string) => screen.getByTestId(`sb-robot-${id}`).querySelector<HTMLElement>('.sb-pick')!;
  rowOf('c2').focus();
  act(() => store.getState().select('c0'));
  expect(document.activeElement).toBe(rowOf('c0'));
});

test('a section\'s grip says the height it is drawn at and how far it can go', async () => {
  const { Section } = await import('../../src/Section.js');
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('sec') ? 120 : 20; });
  render(<div><Section name="robot.note" title="Note"><p>hi</p></Section></div>);
  const grip = screen.getByTestId('sec-grip-robot.note');
  expect(grip.getAttribute('aria-valuenow')).toBe('120');
  expect(Number(grip.getAttribute('aria-valuemax'))).toBeGreaterThanOrEqual(120);
  vi.restoreAllMocks();
});

test('a chord with Enter on a robot row is left to the page', () => {
  const name = screen.getByTestId('sb-robot-c0').querySelector<HTMLElement>('.sb-pick')!;
  name.focus();
  expect(fireEvent.keyDown(name, { key: 'Enter', metaKey: true })).toBe(true);
  expect(store.getState().card).toBeUndefined();
});
