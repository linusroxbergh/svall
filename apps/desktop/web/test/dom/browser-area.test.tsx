// @vitest-environment jsdom
import './setup.js';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { setAppStore } from '../../src/hooks.js';
import { createAppStore, type AppStore } from '../../src/store/index.js';
import { chr, fleet } from '../fixtures.js';

const browser = { start: vi.fn(), show: vi.fn(), move: vi.fn(), hide: vi.fn(), load: vi.fn(), go: vi.fn() };
const send = vi.fn();
const fire = vi.fn();
let store: AppStore;
vi.mock('../../src/boot.js', () => ({
  app: { get store() { return store; }, bridge: { present: true, send, onMessage: () => () => {} }, browser: () => browser },
  deps: () => ({ store, api: { fire } }),
}));

const { BrowserArea } = await import('../../src/BrowserArea.js');

test('the reload button stops a page while it loads', () => {
  store = createAppStore();
  setAppStore(store);
  const f = fleet();
  f.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { browser: { tabs: [{ id: 't_1', url: 'https://a.test/', title: '' }], active: 't_1' } });
  store.getState().setFleet(f);
  store.getState().webviewOpened('t_1', { x: 0, y: 0, width: 0, height: 0 });
  render(<BrowserArea id="c0" />);
  act(() => store.getState().webviewState('t_1', { loading: true }));
  fireEvent.click(screen.getByTestId('browser-reload'));
  expect(browser.go).toHaveBeenLastCalledWith('t_1', 'stop');
  act(() => store.getState().webviewState('t_1', { loading: false }));
  fireEvent.click(screen.getByTestId('browser-reload'));
  expect(browser.go).toHaveBeenLastCalledWith('t_1', 'reload');
});

test('import cookies, in the strip\'s menu, names the active tab, so the shell reloads it once they are in', () => {
  store = createAppStore();
  setAppStore(store);
  const f = fleet();
  f.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { browser: { tabs: [{ id: 't_1', url: 'https://a.test/', title: '' }], active: 't_1' } });
  store.getState().setFleet(f);
  render(<BrowserArea id="c0" />);
  fireEvent.click(screen.getByTestId('browser-more'));
  act(() => store.getState().menu!.items.find((it) => it.title === 'Import cookies from Chrome')!.run!());
  expect(send).toHaveBeenLastCalledWith({ type: 'browser.importCookies', tab: 't_1' });
});

test('the address bar holds the whole of a failure, for a selection to copy; the sheet only clips it', () => {
  store = createAppStore();
  setAppStore(store);
  const f = fleet();
  f.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { browser: { tabs: [{ id: 't_1', url: 'https://a.test/', title: '' }], active: 't_1' } });
  store.getState().setFleet(f);
  store.getState().webviewOpened('t_1', { x: 0, y: 0, width: 0, height: 0 });
  render(<BrowserArea id="c0" />);
  const failure = 'A server with the specified hostname could not be found, and that is all it says about it';
  act(() => store.getState().webviewState('t_1', { error: failure }));
  expect(screen.getByTestId('browser-error').textContent).toBe(failure);
});

test('the arrows walk the page tabs and open the one they land on', () => {
  store = createAppStore();
  setAppStore(store);
  const f = fleet();
  const tabs = [{ id: 't_1', url: 'https://a.test/', title: 'A' }, { id: 't_2', url: 'https://b.test/', title: 'B' }];
  f.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { browser: { tabs, active: 't_1' } });
  store.getState().setFleet(f);
  render(<BrowserArea id="c0" />);
  const [a, b] = screen.getAllByRole('tab');
  expect([a!.getAttribute('aria-selected'), a!.tabIndex, b!.tabIndex]).toEqual(['true', 0, -1]);
  a!.focus();
  fireEvent.keyDown(a!, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(b);
  expect(fire).toHaveBeenCalledWith('browser.activate', { id: 'c0', tab: 't_2' });
});

test('the page tabs alone make the tablist, the open one names its panel both ways, and Delete closes the tab the keys are on', () => {
  store = createAppStore();
  setAppStore(store);
  const f = fleet();
  const tabs = [{ id: 't_1', url: 'https://a.test/', title: 'A' }, { id: 't_2', url: 'https://b.test/', title: 'B' }];
  f.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { browser: { tabs, active: 't_1' } });
  store.getState().setFleet(f);
  render(<BrowserArea id="c0" />);
  const list = screen.getByRole('tablist', { name: 'Pages' });
  expect(list.contains(screen.getByTestId('browser-new'))).toBe(false);
  expect(list.contains(screen.getByTestId('browser-more'))).toBe(false);
  expect(screen.getByTestId('btab-close-t_1').tabIndex).toBe(-1);
  const [a] = screen.getAllByRole('tab');
  const panel = document.getElementById(a!.getAttribute('aria-controls')!)!;
  expect([panel.getAttribute('role'), panel.getAttribute('aria-labelledby'), panel.dataset.testid]).toEqual(['tabpanel', a!.id, 'browser-surface']);
  fireEvent.keyDown(a!, { key: 'Delete' });
  expect(fire).toHaveBeenCalledWith('browser.close', { id: 'c0', tab: 't_1' });
});
