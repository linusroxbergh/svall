// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@svall/protocol';

class Socket {
  static all: Socket[] = [];
  sent: { id?: number; method?: string }[] = [];
  onopen?: () => void; onmessage?: (ev: { data: string }) => void; onerror?: () => void; onclose?: (ev: { code: number }) => void;
  constructor(public url: string) { Socket.all.push(this); }
  send(json: string): void {
    const m = JSON.parse(json) as { id?: number; method?: string };
    this.sent.push(m);
    // a daemon that is the fleet's home, as every window on one asks first
    if (m.method === 'fleet.home') queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: m.id, result: { machine: '11111111-1111-4111-8111-111111111111', name: 'mac', mine: true, me: '11111111-1111-4111-8111-111111111111' } }) }));
  }
  close(): void { this.onclose?.({ code: 1000 }); }
  reply(msg: object): void { this.onmessage?.({ data: JSON.stringify(msg) }); }
  hello(): void { this.reply({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } }); }
  asked(method: string): number { return this.sent.find((m) => m.method === method)!.id!; }
}

const FLEET = { home: '/u/.svall', name: 'private', current: true, windowOpen: true };

// the shell answers each ask for the connection with this port, 0 while svalld has none
let port = 0;
const fromShell = (msg: object) => window.__svall!.receive(JSON.stringify(msg));
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  Socket.all = [];
  vi.stubGlobal('WebSocket', Socket);
  window.webkit = { messageHandlers: { svall: { postMessage(json: string) {
    if ((JSON.parse(json) as { type: string }).type !== 'connection') return;
    setTimeout(() => fromShell({ type: 'connection', host: '127.0.0.1', port, token: 't' }), 0);
  } } } };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete window.webkit; delete window.__svallBare; delete window.__svallHome; localStorage.clear(); });

test('a bare launch offers the fleets once there are two, and asks again after a list that failed or went unanswered', async () => {
  port = 47001;
  window.__svallBare = true;
  const { initApp } = await import('../../src/boot.js');
  const { store } = initApp();
  await vi.advanceTimersByTimeAsync(1);
  Socket.all[0].hello();
  await vi.advanceTimersByTimeAsync(0);
  Socket.all[0].reply({ id: Socket.all[0].asked('fleets.list'), error: { code: 'internal', message: 'busy' } });
  await vi.advanceTimersByTimeAsync(1);
  Socket.all[0].close();
  await vi.advanceTimersByTimeAsync(1000);
  const second = Socket.all.at(-1)!;
  second.hello();
  await vi.advanceTimersByTimeAsync(0);
  expect(second.sent.some((m) => m.method === 'fleets.list')).toBe(true);
  second.close();
  await vi.advanceTimersByTimeAsync(1);
  expect(store.getState().fleetPicker).toBeUndefined();

  await vi.advanceTimersByTimeAsync(1000);
  const next = Socket.all.at(-1)!;
  next.hello();
  await vi.advanceTimersByTimeAsync(0);
  next.reply({ id: next.asked('fleets.list'), result: { fleets: [FLEET, { ...FLEET, home: '/u/.svall-work', name: 'work', current: false }] } });
  await vi.advanceTimersByTimeAsync(1);
  expect(store.getState().fleetPicker).toBe('bare');

  // once offered, a reconnect does not offer again
  store.getState().setFleetPicker(undefined);
  next.close();
  await vi.advanceTimersByTimeAsync(1000);
  Socket.all.at(-1)!.hello();
  await vi.advanceTimersByTimeAsync(0);
  expect(Socket.all.at(-1)!.sent.some((m) => m.method === 'fleets.list')).toBe(false);
});

test('a bare launch refused the list, as off the Mac, never asks again, so the fleet coming home offers nothing', async () => {
  port = 47001;
  window.__svallBare = true;
  const { initApp } = await import('../../src/boot.js');
  const { store } = initApp();
  await vi.advanceTimersByTimeAsync(1);
  Socket.all[0].hello();
  await vi.advanceTimersByTimeAsync(0);
  Socket.all[0].reply({ id: Socket.all[0].asked('fleets.list'), error: { code: 'forbidden', message: 'fleets.list answers only on a Mac' } });
  await vi.advanceTimersByTimeAsync(1);
  Socket.all[0].close();
  await vi.advanceTimersByTimeAsync(1000);
  Socket.all.at(-1)!.hello();
  await vi.advanceTimersByTimeAsync(0);
  expect(Socket.all.at(-1)!.sent.some((m) => m.method === 'fleets.list')).toBe(false);
  expect(store.getState().fleetPicker).toBeUndefined();
});

test('a bare launch with one fleet offers nothing, and a launch that named one never asks', async () => {
  port = 47001;
  window.__svallBare = true;
  const bare = await import('../../src/boot.js');
  const { store } = bare.initApp();
  await vi.advanceTimersByTimeAsync(1);
  Socket.all[0].hello();
  await vi.advanceTimersByTimeAsync(0);
  Socket.all[0].reply({ id: Socket.all[0].asked('fleets.list'), result: { fleets: [FLEET] } });
  await vi.advanceTimersByTimeAsync(1);
  expect(store.getState().fleetPicker).toBeUndefined();

  vi.resetModules();
  delete window.__svallBare;
  const named = await import('../../src/boot.js');
  named.initApp();
  await vi.advanceTimersByTimeAsync(1);
  Socket.all.at(-1)!.hello();
  await vi.advanceTimersByTimeAsync(0);
  expect(Socket.all.at(-1)!.sent.some((m) => m.method === 'fleets.list')).toBe(false);
});

test('opening private explicitly counts even closed fleets for the Dock without offering the picker', async () => {
  port = 47001;
  window.__svallHome = FLEET.home;
  const handler = window.webkit!.messageHandlers!.svall!;
  const post = handler.postMessage;
  const flags: string[] = [];
  handler.postMessage = (json) => {
    const m = JSON.parse(json);
    if (m.type === 'dock.flag') flags.push(m.initials);
    post(json);
  };
  const { initApp } = await import('../../src/boot.js');
  const { store } = initApp();
  await vi.advanceTimersByTimeAsync(1);
  const socket = Socket.all[0];
  socket.hello();
  await vi.advanceTimersByTimeAsync(0);
  const work = { home: '/u/.svall-work', name: 'work', current: false, windowOpen: false };
  socket.reply({ id: socket.asked('fleets.list'), result: { fleets: [FLEET, work] } });
  await vi.advanceTimersByTimeAsync(1);
  expect(flags.at(-1)).toBe('P');
  expect(store.getState().fleetPicker).toBeUndefined();

  // The page can reload before the daemon is back.
  vi.resetModules();
  flags.length = 0;
  (await import('../../src/boot.js')).initApp();
  expect(flags).toEqual(['P']);
});

test('the menu bar offers its commands once the keys work, and a fleet the shell could not open closes the picker and says why', async () => {
  port = 0;
  const handler = window.webkit!.messageHandlers!.svall!;
  const post = handler.postMessage;
  const types: string[] = [];
  handler.postMessage = (json) => { types.push((JSON.parse(json) as { type: string }).type); post(json); };
  const { initApp } = await import('../../src/boot.js');
  const { store } = initApp();
  await vi.advanceTimersByTimeAsync(1);
  expect(types).not.toContain('menu.state');
  port = 47001;
  await vi.advanceTimersByTimeAsync(250);
  expect(types).toContain('menu.state');
  store.getState().setFleetPicker('menu');
  fromShell({ type: 'openFleet.failed', home: '/u/.svall-work', reason: 'The application could not be found.' });
  expect(store.getState().toast?.text).toBe('Could not open /u/.svall-work: The application could not be found.');
  expect(store.getState().fleetPicker).toBeUndefined();
});
