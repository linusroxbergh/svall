// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import { fitWithHome } from '../../src/map/home.js';
import { crewOf } from '../../src/map/layout.js';
import { mapIslands } from '../../src/selectors.js';
import { theme } from '../../src/theme.js';
import { fleet, isl } from '../fixtures.js';
import { call, freshStore, store } from './harness.js';

// reduced motion: a refit lands at once, so nothing waits on animation frames
window.matchMedia ??= ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as never;
Element.prototype.setPointerCapture ??= function () {};
Element.prototype.hasPointerCapture ??= function () { return true; };

call.mockImplementation((method: string) => Promise.resolve(method === 'island.create' ? { id: 'i_new' } : {}));
vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());
vi.mock('../../src/resources/Shelf.js', () => ({ ResourcesLayer: () => null }));

const { Map } = await import('../../src/map/Map.js');
const { DBL_CLICK_MS } = await import('../../src/map/interactions.js');

beforeEach(() => {
  freshStore();
  const f = fleet();
  // mission control well below the islands, so a drag to the right is always legal
  f.islands.home.position = { x: 0, y: 20 };
  store.getState().setFleet(f);
});

const methods = () => call.mock.calls.map((c) => c[0]);
const press = (el: Element) => {
  fireEvent.pointerDown(el, { pointerId: 1 });
  fireEvent.pointerUp(screen.getByTestId('map'), { pointerId: 1 });
  fireEvent.click(el);
};

test('a double click on a map button makes no island, even right after a press on the water', async () => {
  render(<Map />);
  await act(async () => {});
  press(document.querySelector('.map-sea')!);
  const crew = screen.getByTestId('home-new');
  press(crew);
  press(crew);
  fireEvent.doubleClick(crew);
  expect(store.getState().namingIsland).toBeUndefined();
  expect(methods()).not.toContain('island.create');
});

test('a drag whose release the map never heard ends when the map loses the pointer', async () => {
  render(<Map />);
  await act(async () => {});
  const map = screen.getByTestId('map');
  act(() => {
    fireEvent.pointerDown(screen.getByTestId('token-c0'), { pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(map, { pointerId: 1, clientX: 400, clientY: 400 });
  });
  await act(async () => { await new Promise((r) => requestAnimationFrame(r)); });
  expect(map.getAttribute('data-dragging')).toBe('true');
  act(() => { fireEvent.lostPointerCapture(map, { pointerId: 1 }); });
  expect(map.getAttribute('data-dragging')).toBe('false');
  press(document.querySelector('.map-sea')!);
  expect(methods()).toEqual([]);
});

test('on the Mac\'s copy a far robot\'s figure stays put and says why, and a robot on this Mac moves', async () => {
  const MAC = 'a1b2c3d4-0000-4000-8000-000000000001' as MachineId;
  const f = store.getState().fleet;
  store.getState().setFleet({ ...f, robots: { ...f.robots, c1: { ...f.robots.c1, machine: MAC } } });
  store.getState().setVia({ machine: MAC, home: 'a1b2c3d4-0000-4000-8000-000000000002' as MachineId, name: 'linus-vault' });
  render(<Map />);
  await act(async () => {});
  const map = screen.getByTestId('map');
  const drag = (id: string) => act(() => {
    fireEvent.pointerDown(screen.getByTestId(`token-${id}`), { pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(map, { pointerId: 1, clientX: 400, clientY: 400 });
    fireEvent.pointerUp(map, { pointerId: 1, clientX: 400, clientY: 400 });
  });
  const moves = () => methods().filter((m) => m === 'robot.move' || m === 'island.create');
  drag('c0');
  expect(store.getState().toast?.text).toBe('c0 runs on linus-vault, which is not reachable; you can change it once it answers.');
  expect(moves()).toEqual([]);
  act(() => store.getState().clearToast());
  drag('c1');
  await act(async () => {});
  expect(moves().length).toBeGreaterThan(0);
  expect(store.getState().toast).toBeUndefined();
});

test('a press on an island whose release the map never heard lets the camera go when the map loses the pointer', async () => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  try {
    render(<Map />);
    await act(async () => {});
    const map = screen.getByTestId('map');
    act(() => { fireEvent.pointerDown(screen.getByTestId('island-label-i_e'), { pointerId: 1, clientX: 100, clientY: 100 }); });
    act(() => { fireEvent.lostPointerCapture(map, { pointerId: 1 }); });
    const refits = window.__map!.refits();
    act(() => { store.getState().applyPatch([{ op: 'add', path: '/islands/i_far', value: isl('i_far', 'far', 60) }]); });
    expect(window.__map!.refits()).toBeGreaterThan(refits);
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('a crew member moved where its card changes what the map must show refits the map, though no island moved', async () => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  try {
    render(<Map />);
    await act(async () => {});
    const refits = window.__map!.refits();
    // a card on the island's bottom row hangs below its ground
    await act(async () => { store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/cell', value: { x: 1, y: 3 } }]); });
    expect(window.__map!.refits()).toBeGreaterThan(refits);
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('a card fills its top edge with the context used, and leaves it empty without an agent', () => {
  const f = store.getState().fleet;
  store.getState().setFleet({ ...f, robots: { ...f.robots,
    c0: { ...f.robots.c0, agent: { kind: 'claude', sessionId: 's', status: 'working', contextPct: 70, lastActivityAt: 0 } } } });
  render(<Map />);
  const fill = (id: string) => screen.getByTestId(`token-${id}`).querySelector<HTMLElement>('.edge i');
  expect(fill('c0')?.style.width).toBe('70%');
  expect(fill('c1')).toBeNull();
});

test('a card names the worker its robot runs on', () => {
  const f = fleet();
  const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
  store.getState().setFleet({ ...f, machines: { [vault]: { name: 'linus-vault', reachable: true, since: 0 } },
    robots: { ...f.robots, c0: { ...f.robots.c0, machine: vault } } });
  render(<Map />);
  expect(screen.getByTestId('token-machine-c0').textContent).toBe('on linus-vault');
});

test('a double click on open water opens New island at the chosen position', async () => {
  render(<Map />);
  await act(async () => {});
  const sea = document.querySelector('.map-sea')!;
  press(sea);
  press(sea);
  fireEvent.doubleClick(sea);
  expect(store.getState().namingIsland?.position).toBeDefined();
  expect(methods()).not.toContain('island.create');
});

test('a folded island is off the map, label, crew and all, and the map can only hide one', async () => {
  store.getState().applyPatch([{ op: 'add', path: '/islands/i_b/collapsed', value: true }]);
  render(<Map />);
  await act(async () => {});
  for (const id of ['island-i_b', 'island-label-i_b', 'token-c0', 'token-c1']) expect(screen.queryByTestId(id)).toBeNull();
  expect(screen.getByTestId('island-toggle-i_a').getAttribute('aria-label')).toBe('Collapse alpha');
  fireEvent.click(screen.getByTestId('island-toggle-i_a'));
  expect(call).toHaveBeenCalledWith('island.update', { id: 'i_a', collapsed: true });
});

test('mission control keeps its quiet prompts beside its name and saves the sand for New robot; Arrange stands with the view switch', async () => {
  render(<Map />);
  await act(async () => {});
  const row = [...screen.getByTestId('home-row').children].map((el) => el.getAttribute('data-testid'));
  expect(row.slice(0, 4)).toEqual(['home-toggle', 'island-label-home', 'home-action-update info', 'home-action-status']);
  expect(screen.getByTestId('map-arrange').closest('.map-view')).toBeTruthy();
  expect(screen.getByTestId('home-action-status').className).toBe('hact dim');
  expect(screen.getByTestId('home-new').className).toBe('hact');
});

test('the arrange key arranges the fleet once, to the shape of the map', async () => {
  // jsdom lays nothing out; arrange measures the map
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  try {
    render(<Map />);
    await act(async () => {});
    call.mockClear();
    await act(async () => { store.getState().askArrange(); });
    const arranged = call.mock.calls.filter((c) => c[0] === 'island.arrange');
    expect(arranged).toHaveLength(1);
    expect((arranged[0][1] as { aspect: number }).aspect).toBeGreaterThan(1);
    expect(store.getState().arrangeAsk).toBe(false);
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('the fleet arranges round an island back from hidden, whichever client showed it', async () => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  const arranges = () => methods().filter((m) => m === 'island.arrange').length;
  const fold = (id: string, on: boolean) => act(async () => {
    store.getState().applyPatch([on ? { op: 'add', path: `/islands/${id}/collapsed`, value: true } : { op: 'remove', path: `/islands/${id}/collapsed` }]);
  });
  store.getState().setStatus('online');
  try {
    render(<Map />);
    await act(async () => {});
    // hiding and a hidden mission control's return move nothing
    await fold('i_a', true);
    await fold('home', true);
    await fold('home', false);
    expect(arranges()).toBe(0);
    await fold('i_a', false);
    expect(arranges()).toBe(1);

    store.getState().setSettings({ autoArrange: false });
    await fold('i_a', true);
    await fold('i_a', false);
    expect(arranges()).toBe(1);
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('an arrange the map makes on its own says nothing when a home frozen for a move refuses it; one a person asks for says why', async () => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  const { ApiError } = await import('../../src/api.js');
  call.mockImplementation((method: string) => (method === 'island.arrange' ? Promise.reject(new ApiError('frozen', 'the fleet is moving to studio; try again once it has')) : Promise.resolve({})));
  store.getState().setStatus('online');
  try {
    render(<Map />);
    await act(async () => {});
    await act(async () => { store.getState().focus('c0'); });
    await act(async () => { store.getState().closeCard(); });
    expect(methods()).toContain('island.arrange');
    expect(store.getState().toast).toBeUndefined();
    await act(async () => { store.getState().askArrange(); });
    expect(store.getState().toast?.text).toBe('the fleet is moving to studio; try again once it has');
  } finally {
    call.mockImplementation((method: string) => Promise.resolve(method === 'island.create' ? { id: 'i_new' } : {}));
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('the fleet arranges each time the map gets room back from its card, and on a return from the board', async () => {
  let width = 1200;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  const arranges = () => methods().filter((m) => m === 'island.arrange').length;
  store.getState().setStatus('online');
  try {
    const { unmount } = render(<Map />);
    await act(async () => {});
    expect(arranges()).toBe(0);
    await act(async () => { store.getState().focus('c0'); });
    await act(async () => { store.getState().toggleCardSize(); });
    expect(arranges()).toBe(0);
    await act(async () => { store.getState().toggleCardSize(); });
    expect(arranges()).toBe(1);
    await act(async () => { store.getState().closeCard(); });
    expect(arranges()).toBe(2);

    unmount();
    await act(async () => { store.getState().setView('board'); store.getState().setView('map'); });
    render(<Map />);
    await act(async () => {});
    expect(arranges()).toBe(3);
    expect(store.getState().arrangeAsk).toBe(false);

    // a map squeezed too narrow keeps the fleet where it stands
    width = 300;
    await act(async () => { store.getState().focus('c0'); });
    await act(async () => { store.getState().closeCard(); });
    expect(arranges()).toBe(3);
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('a click on the sea that closes the card arranges once the click sequence is over, and never while svalld is offline', async () => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  const arranges = () => methods().filter((m) => m === 'island.arrange').length;
  store.getState().setStatus('online');
  try {
    render(<Map />);
    await act(async () => {});
    await act(async () => { store.getState().focus('c0'); });
    press(document.querySelector('.map-sea')!);
    expect(store.getState().card).toBeUndefined();
    // the fleet stands still under a press that may yet become a double click
    expect(arranges()).toBe(0);
    await act(async () => { await new Promise((r) => setTimeout(r, DBL_CLICK_MS + 50)); });
    expect(arranges()).toBe(1);

    act(() => store.getState().setStatus('offline'));
    await act(async () => { store.getState().focus('c0'); });
    await act(async () => { store.getState().closeCard(); });
    expect(arranges()).toBe(1);
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('a side panel opened inside a click sequence refits the map once the sequence is over', async () => {
  let width = 1200;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  try {
    render(<Map />);
    await act(async () => {});
    const world = () => document.querySelector<HTMLElement>('.map-world')!.getAttribute('style');
    const before = world();
    press(document.querySelector('.map-sea')!);
    width = 700;
    act(() => store.getState().toggleSideCard(true));
    // the world stands still under a press that may yet become a double click
    expect(world()).toBe(before);
    await act(async () => { await new Promise((r) => setTimeout(r, DBL_CLICK_MS + 50)); });
    expect(world()).not.toBe(before);
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('mission control unfolds at the size its fit kept room for, though the map stands still', async () => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1280 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  // two islands far apart and clear of mission control, folded or not: the map fits their width and rests the same either way
  const f = { ...fleet(), robots: {} };
  f.islands = { i_w: isl('i_w', 'w', 0, { size: { w: 7, h: 5 } }), i_e: isl('i_e', 'e', 46, { position: { x: 46, y: 10 }, size: { w: 7, h: 5 } }),
    home: { ...f.islands.home, position: { x: 0, y: 20 }, collapsed: true } };
  store.getState().setFleet(f);
  try {
    render(<Map />);
    await act(async () => {});
    const world = () => document.querySelector<HTMLElement>('.map-world')!.getAttribute('style');
    const before = world();
    const open = { ...f, islands: { ...f.islands, home: { ...f.islands.home, collapsed: false } } };
    await act(async () => { store.getState().setFleet(open); });
    expect(world()).toBe(before);
    const { most } = fitWithHome(mapIslands(open), crewOf(open), { w: 1280, h: 800 }, open.islands.home, { w: 0, h: theme.home.row });
    expect(most).toBeLessThan(1);
    expect(document.querySelector<HTMLElement>('.home .island')!.style.transform).toBe(`scale(${most})`);
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('the map opens on a fit that knows how tall mission control\'s row has wrapped', () => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1280 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  const row = { w: 520, h: theme.home.row * 4 };
  const own = { w: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!, h: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')! };
  const hrow = (el: HTMLElement, v: number) => (el.classList.contains('hrow') ? v : 0);
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return hrow(this, row.w); } });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return hrow(this, row.h); } });
  // motion on, so only a fit that lands at once is there right after the render
  const media = window.matchMedia;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
  // one tall island, so the room mission control's row takes decides the zoom
  const f = { ...fleet(), robots: {} };
  f.islands = { i_t: isl('i_t', 't', 0, { size: { w: 7, h: 14 } }), home: { ...f.islands.home, position: { x: 0, y: 18 } } };
  store.getState().setFleet(f);
  try {
    render(<Map />);
    const scale = (r: { w: number; h: number }) => fitWithHome(mapIslands(f), crewOf(f), { w: 1280, h: 800 }, f.islands.home, r).fit.scale;
    expect(scale(row)).not.toBe(scale({ w: 0, h: theme.home.row }));
    expect(document.querySelector<HTMLElement>('.map-world')!.style.getPropertyValue('--ms')).toBe(String(scale(row)));
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', own.w);
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', own.h);
    window.matchMedia = media;
  }
});

const dragRight = (islandId: string) => {
  const map = screen.getByTestId('map');
  fireEvent.pointerDown(screen.getByTestId(`island-label-${islandId}`), { pointerId: 1, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(map, { pointerId: 1, clientX: 400, clientY: 100 });
  fireEvent.pointerUp(map, { pointerId: 1, clientX: 400, clientY: 100 });
  return call.mock.calls.at(-1)![1] as { id: string; position: { x: number; y: number } };
};
const land = (p: { id: string; position: { x: number; y: number } }) =>
  act(() => { store.getState().applyPatch([{ op: 'replace', path: `/islands/${p.id}/position`, value: p.position }]); });
const settled = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 400)); }); };
// an island is held where it was dropped until the fleet's answer settles
const held = (id: string) => document.querySelector(`[data-drop="island:${id}"]`)?.getAttribute('data-dragging');

test('an island dropped while the last one is still settling settles, and so does every drop after it', async () => {
  render(<Map />);
  await act(async () => {});
  land(dragRight('i_e'));
  // the second drop lands inside the first one's settle window
  land(dragRight('i_b'));
  await settled();
  expect(held('i_b')).toBe('false');
  land(dragRight('i_a'));
  await settled();
  expect(held('i_a')).toBe('false');
});

test('an island made elsewhere while a drop settles is fitted once it has', async () => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  try {
    render(<Map />);
    await act(async () => {});
    land(dragRight('i_e'));
    const refits = window.__map!.refits();
    act(() => { store.getState().applyPatch([{ op: 'add', path: '/islands/i_far', value: isl('i_far', 'far', 60) }]); });
    expect(window.__map!.refits()).toBe(refits);
    await settled();
    expect(window.__map!.refits()).toBeGreaterThan(refits);
  } finally {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});

test('the map holds its animation still while the app is in the background or a full card covers it', async () => {
  render(<Map />);
  await act(async () => {});
  const paused = () => screen.getByTestId('map').getAttribute('data-paused');
  expect(paused()).toBe('false');
  act(() => store.getState().setActive(false));
  expect(paused()).toBe('true');
  act(() => store.getState().setActive(true));
  await act(async () => { store.getState().focus('c0'); });
  expect(paused()).toBe('false');
  await act(async () => { store.getState().toggleCardSize(); });
  expect(paused()).toBe('true');
  await act(async () => { store.getState().closeCard(); });
  expect(paused()).toBe('false');
});
