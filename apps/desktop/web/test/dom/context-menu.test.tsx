// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { bridge, freshStore, sent, shell, store } from './harness.js';

bridge.present = true;
vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { ContextMenu } = await import('../../src/ContextMenu.js');
const { theme } = await import('../../src/theme.js');

const rename = vi.fn();
const remove = vi.fn();

beforeEach(() => {
  freshStore();
  rename.mockClear();
  remove.mockClear();
  render(<ContextMenu />);
  // jsdom lays nothing out, and a hole that measures as nothing is left out
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 40, top: 90, width: 150, height: 90 } as DOMRect);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(150);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(90);
});
afterEach(() => { vi.restoreAllMocks(); });

const open = (x = 40, y = 90, deletable = true) =>
  act(() => store.getState().openMenu({ x, y, items: [{ title: 'Rename', run: rename }, { title: 'Delete', danger: true, sep: true, run: deletable ? remove : undefined }] }));
const key = (k: string) => act(() => { fireEvent.keyDown(window, { key: k }); });
const shown = () => screen.queryByTestId('context-menu');
const cutouts = () => sent.filter((m) => m.type === 'shell.cutout');

test('the menu lists the entries with Delete under a separator, and a pick closes it before it runs', () => {
  open();
  expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Rename', 'Delete']);
  expect(screen.getByRole('separator').nextElementSibling).toBe(screen.getByTestId('menu-delete'));
  expect(screen.getByTestId('menu-delete').classList.contains('dan')).toBe(true);
  remove.mockImplementation(() => expect(store.getState().menu).toBeUndefined());
  fireEvent.click(screen.getByTestId('menu-delete'));
  expect(remove).toHaveBeenCalledOnce();
  expect(shown()).toBeNull();
});

test('a greyed entry stays put when pressed, and the menu stays open', () => {
  open(40, 90, false);
  expect(screen.getByTestId('menu-delete').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('menu-delete'));
  expect(remove).not.toHaveBeenCalled();
  expect(shown()).not.toBeNull();
});

test('the menu takes the keys from a terminal and holds a hole in the surfaces until it closes', () => {
  open();
  expect(sent).toContainEqual({ type: 'term.focus' });
  expect(cutouts().at(-1)).toEqual({ type: 'shell.cutout', rects: [{ x: 40, y: 90, width: 150, height: 90 }], passive: [] });
  fireEvent.pointerDown(document.body);
  expect(shown()).toBeNull();
  expect(cutouts().at(-1)).toEqual({ type: 'shell.cutout', rects: [], passive: [] });
});

test('the arrows stop on a greyed entry too, which Enter leaves be, and Enter picks a live one, while the keys reach nothing behind the menu', () => {
  const behind = vi.fn();
  window.addEventListener('keydown', behind);
  try {
    open(40, 90, false);
    key('ArrowUp');
    expect(screen.getByTestId('menu-delete').dataset.active).toBe('true');
    key('Enter');
    expect(remove).not.toHaveBeenCalled();
    expect(shown()).not.toBeNull();
    key('ArrowUp');
    expect(screen.getByTestId('menu-rename').dataset.active).toBe('true');
    key('Enter');
    expect(rename).toHaveBeenCalledOnce();
    expect(shown()).toBeNull();
    expect(behind).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('keydown', behind);
  }
});

test('a greyed entry says why in its row, for the eye and a screen reader alike, and a live one keeps its reason as a tip', () => {
  act(() => store.getState().openMenu({ x: 40, y: 90, items: [{ title: 'Archive…', key: 'archive', tip: 'Waits for its report' }, { title: 'Delete…', key: 'delete', tip: 'Ends its terminal', run: remove }] }));
  const archive = screen.getByTestId('menu-archive');
  expect([archive.getAttribute('aria-disabled'), archive.textContent, archive.dataset.tip]).toEqual(['true', 'Archive…Waits for its report', undefined]);
  expect(screen.getByRole('menuitem', { name: 'Archive…Waits for its report' })).toBe(archive);
  expect([screen.getByTestId('menu-delete').textContent, screen.getByTestId('menu-delete').dataset.tip]).toEqual(['Delete…', 'Ends its terminal']);
});

test('a ⋯ button\'s menu too tall for the room below rises from the button\'s top, held to the room above, and scrolls the keys\' row into sight', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(2000);
  const into = vi.fn();
  Element.prototype.scrollIntoView = into;
  const items = Array.from({ length: 30 }, (_, i) => ({ title: `Move to worker ${i}…`, key: `move-${i}`, run: vi.fn() }));
  act(() => store.getState().openMenu({ x: 40, y: 500, up: 480, items: [...items, { title: 'Delete…', key: 'delete', run: remove }] }));
  const m = theme.menu.margin;
  expect([screen.getByTestId('context-menu').style.maxHeight, screen.getByTestId('context-menu').style.top]).toEqual([`${480 - m}px`, `${m}px`]);
  key('ArrowUp');
  expect(screen.getByTestId('menu-delete').dataset.active).toBe('true');
  expect(into.mock.contexts.at(-1)).toBe(screen.getByTestId('menu-delete'));
});

test('Escape closes the menu unpicked and hands the keys back to the terminal on show', () => {
  act(() => { store.getState().setView('board'); store.getState().focus('c0'); });
  open();
  sent.length = 0;
  key('Escape');
  expect(shown()).toBeNull();
  expect(rename).not.toHaveBeenCalled();
  expect(sent).toContainEqual({ type: 'term.focus', id: 'c0' });
});

test('a press on a surface, a scroll and a press elsewhere on the page each close it unpicked', () => {
  for (const away of [() => shell({ type: 'shell.pressedAway' }), () => fireEvent.wheel(document.body), () => fireEvent.pointerDown(document.body)]) {
    open();
    act(away);
    expect(shown()).toBeNull();
  }
  open();
  fireEvent.pointerDown(screen.getByTestId('menu-rename'));
  fireEvent.wheel(screen.getByTestId('context-menu'));
  expect(shown()).not.toBeNull();
  expect(rename).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

test('the menu opens down and right of the pointer, and flips where the window has no room', () => {
  open(40, 90);
  const box = screen.getByTestId('context-menu');
  expect([box.style.left, box.style.top]).toEqual(['40px', '90px']);
  open(window.innerWidth - 20, window.innerHeight - 20);
  expect(box.style.left).toBe(`${window.innerWidth - 150 - 8}px`);
  expect(box.style.top).toBe(`${window.innerHeight - 20 - 90}px`);
});

test('a menu taller than the room on either side but not the window slides up to show every row', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(window.innerHeight - 100);
  open(40, window.innerHeight / 2);
  const box = screen.getByTestId('context-menu');
  expect(box.style.top).toBe(`${100 - theme.menu.margin}px`);
  expect(box.style.maxHeight).toBe(`${window.innerHeight - 100}px`);
});

test('a submenu taller than the window is held inside it, keeps the keys\' row in sight, and Left goes back to its row', () => {
  const into = vi.fn();
  Element.prototype.scrollIntoView = into;
  const islands = Array.from({ length: 25 }, (_, i) => ({ title: `island ${i}`, key: `island-${i}`, run: vi.fn() }));
  act(() => store.getState().openMenu({ x: 40, y: 90, items: [{ title: 'Rename', run: rename }, { title: 'Move to island', key: 'island', items: islands }] }));
  key('ArrowDown');
  key('ArrowDown');
  key('ArrowRight');
  const submenu = screen.getByTestId('context-submenu');
  expect(submenu.style.maxHeight).toBe(`${window.innerHeight - 2 * theme.menu.margin}px`);
  for (let i = 0; i < 24; i++) key('ArrowDown');
  expect(screen.getByTestId('menu-island-24').dataset.active).toBe('true');
  expect(into.mock.contexts.at(-1)).toBe(screen.getByTestId('menu-island-24'));
  key('ArrowLeft');
  expect(screen.queryByTestId('context-submenu')).toBeNull();
  expect(screen.getByTestId('menu-island').dataset.active).toBe('true');
  key('Enter');
  expect(screen.getByTestId('context-submenu')).toBeTruthy();
});

test('the menu holds the focus while it stands, names the keys\' row, a greyed one too, as the active one, and hands the focus back', () => {
  const before = document.body.appendChild(document.createElement('button'));
  before.focus();
  open(40, 90, false);
  const menu = screen.getByTestId('context-menu');
  expect(document.activeElement).toBe(menu);
  key('ArrowUp');
  expect(menu.getAttribute('aria-activedescendant')).toBe(screen.getByTestId('menu-delete').id);
  key('ArrowUp');
  expect(menu.getAttribute('aria-activedescendant')).toBe(screen.getByTestId('menu-rename').id);
  act(() => store.getState().closeMenu());
  expect(document.activeElement).toBe(before);
  before.remove();
});

test('a menu taller than the window takes the larger side of the pointer and scrolls, keeping the keys\' row in view', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(2000);
  const into = vi.fn();
  HTMLElement.prototype.scrollIntoView = into;
  const items = Array.from({ length: 40 }, (_, i) => ({ title: `island ${i}`, run: rename }));
  act(() => store.getState().openMenu({ x: 40, y: 44, items }));
  const box = shown()!;
  expect(parseFloat(box.style.maxHeight)).toBeLessThan(window.innerHeight - 44);
  expect(parseFloat(box.style.top)).toBe(44);
  key('ArrowDown');
  key('ArrowDown');
  expect(into).toHaveBeenLastCalledWith({ block: 'nearest' });
  expect(into.mock.contexts.at(-1)).toBe(screen.getByTestId('menu-island 1'));
});

test('a window that changes size closes the menu, whose place and height were measured for the old one', () => {
  open();
  expect(shown()).not.toBeNull();
  act(() => { window.dispatchEvent(new Event('resize')); });
  expect(shown()).toBeNull();
});

test('Tab closes the menu and hands the focus back where it was, as a dismissal does', () => {
  const before = document.body.appendChild(document.createElement('button'));
  before.focus();
  open();
  expect(document.activeElement).toBe(screen.getByTestId('context-menu'));
  const tab = fireEvent.keyDown(window, { key: 'Tab' });
  expect(tab).toBe(false);
  expect(shown()).toBeNull();
  expect(document.activeElement).toBe(before);
  expect(rename).not.toHaveBeenCalled();
  before.remove();
});

test('a choice among choices is a radio that says whether it is the one picked, its check in the gutter; a command stays an item', () => {
  act(() => store.getState().openMenu({ x: 10, y: 10, items: [
    { title: 'Place now', run: () => {} },
    { title: 'Off', checked: true, sep: true, run: () => {} },
    { title: 'Scribe', checked: false, run: () => {} },
  ] }));
  expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Place now']);
  expect(screen.getAllByRole('menuitemradio').map((el) => [el.textContent, el.getAttribute('aria-checked')])).toEqual([['Off', 'true'], ['Scribe', 'false']]);
  expect(screen.getByTestId('menu-checked').closest('.ctx-gutter')).toBeTruthy();
});
