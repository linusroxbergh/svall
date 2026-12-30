// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { theme } from '../../src/theme.js';
import { bridge, call, freshStore, store } from './harness.js';

window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
document.elementFromPoint ??= () => null;
vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { Board } = await import('../../src/Board.js');
const { ContextMenu } = await import('../../src/ContextMenu.js');

beforeEach(() => {
  // jsdom lays nothing out; the hover card wants room beside the card, which a wide board gives
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this.classList.contains('kb-ground') ? { left: 0, top: 0, right: 2000, bottom: 1000, width: 2000, height: 1000 }
      : { left: 100, top: 300, right: 300, bottom: 400, width: 200, height: 100 }) as DOMRect;
  });
  vi.useFakeTimers();
  freshStore();
  act(() => store.setState({ view: 'board' }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const past = () => act(() => { vi.advanceTimersByTime(theme.boardHoverDelayMs + 50); });

test('a card hovered while a menu stands shows no hover card until the menu goes', () => {
  render(<><Board /><ContextMenu /></>);
  fireEvent.pointerEnter(screen.getByTestId('kc-c1'));
  past();
  expect(screen.getByTestId('hover-card')).toBeTruthy();
  fireEvent.contextMenu(screen.getByTestId('kc-c0'), { clientX: 10, clientY: 10 });
  expect(screen.getByTestId('context-menu')).toBeTruthy();
  expect(screen.queryByTestId('hover-card')).toBeNull();
  fireEvent.pointerEnter(screen.getByTestId('kc-c1'));
  past();
  expect(screen.queryByTestId('hover-card')).toBeNull();
  act(() => store.getState().closeMenu());
  expect(screen.getByTestId('hover-card')).toBeTruthy();
});

test('a press on a card sends its hover card away', () => {
  render(<Board />);
  fireEvent.pointerEnter(screen.getByTestId('kc-c1'));
  past();
  expect(screen.getByTestId('hover-card')).toBeTruthy();
  fireEvent.pointerDown(screen.getByTestId('kc-c1'), { button: 0, pointerId: 1 });
  expect(screen.queryByTestId('hover-card')).toBeNull();
});

test('a card\'s ⋯ opens its menu at the button without picking the card, and the card takes the focus while picked', () => {
  render(<><Board /><ContextMenu /></>);
  fireEvent.click(screen.getByTestId('kc-more-c1'));
  expect(screen.getAllByRole('menuitem').map((el) => el.getAttribute('data-testid'))).toContain('menu-delete');
  expect(store.getState().selectedId).toBeUndefined();
  act(() => store.getState().closeMenu());
  expect(screen.getByTestId('kc-c1').tabIndex).toBe(-1);
  act(() => store.getState().select('c1'));
  expect(screen.getByTestId('kc-c1').tabIndex).toBe(0);
});

test('a column rename keeps its draft and its focus through Shift+F10, the menu key and a right-click', async () => {
  const { installKeyHandlers } = await import('../../src/keyboard.js');
  const off = installKeyHandlers({ store, api: { call } as never, bridge });
  try {
    render(<><Board /><ContextMenu /></>);
    const id = store.getState().fleet.columns[0]!.id;
    fireEvent.doubleClick(screen.getByTestId(`col-name-${id}`));
    const field = screen.getByTestId('col-name-input') as HTMLInputElement;
    field.focus();
    fireEvent.change(field, { target: { value: 'Draft' } });
    fireEvent.keyDown(field, { key: 'F10', shiftKey: true });
    fireEvent.keyDown(field, { key: 'ContextMenu' });
    fireEvent.contextMenu(field);
    expect([document.activeElement, field.value, store.getState().menu]).toEqual([field, 'Draft', undefined]);
    expect(call).not.toHaveBeenCalledWith('column.rename', expect.anything());
  } finally { off(); }
});

test('a column says how many need you, one in the singular', () => {
  render(<Board />);
  const tips = () => [...document.querySelectorAll('.kb-col .count')].map((el) => el.getAttribute('data-tip'));
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/unread', value: true }]));
  expect(tips()).toEqual(['1 needs you']);
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c1/unread', value: true }]));
  expect(tips()).toEqual(['2 need you']);
});
