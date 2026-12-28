// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import { app, deps, initApp } from '../../src/boot.js';

test('initApp builds the app once and the facade reads it', () => {
  const ctx = initApp();
  expect(initApp()).toBe(ctx);
  expect(app.store).toBe(ctx.store);
  expect(app.bridge).toBe(ctx.bridge);
  // no shell and no port in the url, so nothing connected and the socket is still out of reach
  expect(() => app.api()).toThrow("Svall's background service is not connected");
  expect(() => deps()).toThrow("Svall's background service is not connected");
  expect(ctx.store.getState().loaded).toBe(false);
});

test('the app keeps its settings under the fleet the shell names', async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
  vi.resetModules();
  window.__svallHome = '/Users/me/.svall-work';
  const fresh = await import('../../src/boot.js');
  fresh.initApp().store.getState().setView('board');
  expect(saved.get('svall.view@/Users/me/.svall-work')).toBe('board');
  delete window.__svallHome;
});

test('a renamed fleet has its Dock flag before connecting and reads saved edits on the next launch', async () => {
  const sent: string[] = [];
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
  vi.stubGlobal('webkit', { messageHandlers: { svall: { postMessage: (m: string) => sent.push(m) } } });
  window.__svallHome = '/Users/me/.svall-work';
  window.__svallFleetName = 'studio-east';
  const launch = async () => {
    vi.resetModules();
    sent.length = 0;
    return (await import('../../src/boot.js')).initApp().store;
  };
  const flags = () => sent.map((m) => JSON.parse(m)).filter((m) => m.type === 'dock.flag');
  try {
    const store = await launch();
    expect(flags()[0].initials).toBe('SE');
    store.getState().setSettings({ dockInitials: 'X1', dockColour: '#abcdef' });
    await launch();
    expect(flags()).toEqual([{ type: 'dock.flag', initials: 'X1', colour: '#abcdef' }]);
  } finally {
    delete window.__svallHome;
    delete window.__svallFleetName;
    vi.unstubAllGlobals();
  }
});

test('Send Feedback… opens the form from the menu although svalld never connected', async () => {
  const sent: string[] = [];
  (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { svall: { postMessage: (m: string) => sent.push(m) } } };
  vi.resetModules();
  const fresh = await import('../../src/boot.js');
  const { store } = fresh.initApp();
  window.__svall!.receive(JSON.stringify({ type: 'menu.run', action: 'feedback' }));
  expect(store.getState().feedbackOpen).toBe(true);
  expect(() => fresh.app.api()).toThrow("Svall's background service is not connected");
  delete (window as unknown as { webkit?: unknown }).webkit;
});

test('each toast reaches the app\'s log through the shell', async () => {
  const sent: string[] = [];
  (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { svall: { postMessage: (m: string) => sent.push(m) } } };
  vi.resetModules();
  const fresh = await import('../../src/boot.js');
  fresh.initApp().store.getState().showToast('svalld connection closed');
  expect(sent.map((m) => JSON.parse(m) as unknown)).toContainEqual({ type: 'log', text: 'toast error: svalld connection closed' });
  delete (window as unknown as { webkit?: unknown }).webkit;
});

test('the shell names this machine, and a local action it refuses is said on a toast', async () => {
  (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { svall: { postMessage: () => {} } } };
  vi.resetModules();
  const fresh = await import('../../src/boot.js');
  const { store } = fresh.initApp();
  const receive = (m: object) => window.__svall!.receive(JSON.stringify(m));
  receive({ type: 'shell.info', home: '/h', log: [], op: false, ghosttyKeys: {}, machine: 'mac-id' });
  expect(store.getState().shell?.machine).toBe('mac-id');
  receive({ type: 'shell.info', home: '/h', log: [], op: false, ghosttyKeys: {}, machine: '' });
  expect(store.getState().shell?.machine).toBeUndefined();
  const studio = '22222222-2222-4222-8222-222222222222';
  store.getState().setFleet({ ...store.getState().fleet, machines: { [studio as MachineId]: { name: 'studio', reachable: true, since: 0 } } });
  receive({ type: 'local.unavailable', machine: studio });
  expect(store.getState().toast).toEqual({ text: 'That file is on studio; this Mac cannot open it.', tone: 'info' });
  receive({ type: 'local.unavailable', machine: '' });
  expect(store.getState().toast).toEqual({ text: 'This Mac cannot open that yet; try again', tone: 'error' });
  // the home is no machine of its own fleet's list, and goes by the name the daemon gave it
  store.getState().setVia({ machine: 'mac-id' as MachineId, home: 'home-id' as MachineId, name: 'far-home' });
  receive({ type: 'local.unavailable', machine: 'home-id' });
  expect(store.getState().toast?.text).toBe('That file is on far-home; this Mac cannot open it.');
  store.getState().setVia(undefined);
  // the page's stale word for this machine is no other machine
  receive({ type: 'shell.info', home: '/h', log: [], op: false, ghosttyKeys: {}, machine: 'mac-id' });
  store.getState().showToast('other');
  receive({ type: 'local.unavailable', machine: 'mac-id' });
  expect(store.getState().toast?.text).toBe('This Mac cannot open that yet; try again');
  delete (window as unknown as { webkit?: unknown }).webkit;
});
