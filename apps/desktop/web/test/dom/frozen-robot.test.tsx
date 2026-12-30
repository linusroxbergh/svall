// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { contextKind, type MachineId } from '@svall/protocol';
import { fleet } from '../fixtures.js';
import { bridge, call, freshStore, retryHome, store } from './harness.js';

window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
document.elementFromPoint ??= () => null;
vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { SideCard } = await import('../../src/SideCard.js');
const { Sidebar } = await import('../../src/Sidebar.js');
const { Board } = await import('../../src/Board.js');
const { EditorPane } = await import('../../src/resources/EditorPane.js');
const { robotActions, robotMenu } = await import('../../src/menus.js');
const { dispatchKey } = await import('../../src/keyboard.js');
const { ContextMenu } = await import('../../src/ContextMenu.js');
const { TerminalArea } = await import('../../src/TerminalArea.js');
const { HoverCard } = await import('../../src/map/HoverCard.js');
const { Tips } = await import('../../src/Tips.js');
const { IslandCard } = await import('../../src/IslandCard.js');

const MAC = 'a1b2c3d4-0000-4000-8000-000000000001' as MachineId;
const HOME = 'a1b2c3d4-0000-4000-8000-000000000002' as MachineId;
const COPY = { machine: MAC, home: HOME, name: 'linus-vault' };
const FOLLOWING = { ...COPY, online: true as const };

// c0 runs on the home and c1 on this Mac; both starred, with a link to remove
beforeEach(() => {
  call.mockReset();
  retryHome.mockReset();
  call.mockImplementation((method: string) => Promise.resolve(method === 'robot.prompts' ? { prompts: [] } : method === 'resources.get' ? { sources: [] } : {}));
  freshStore();
  const f = fleet();
  f.robots.c1.machine = MAC;
  for (const c of [f.robots.c0, f.robots.c1]) {
    c.star = 0;
    c.context = [{ kind: contextKind('https://example.com'), ref: 'https://example.com', label: '', source: 'manual' }];
  }
  store.getState().setFleet(f);
});

const box = (testid: string) => screen.getByTestId(testid) as HTMLTextAreaElement;
const WHY = 'c0 runs on linus-vault, which is not reachable; you can change it once it answers.';
const told = () => { const text = store.getState().toast?.text; act(() => store.getState().clearToast()); return text; };
const press = { clientX: 0, clientY: 0, preventDefault() {} };
const BUTTONS = ['side-star', 'portrait-prev', 'portrait-next'];
const entry = (id: string, key: string) => robotActions(id, { card: true }).find((i) => i.key === key);
const writes = () => call.mock.calls.filter(([m]) => /^robot\.(update|star|close|move|place|reorder)/.test(m));

test('the card of a far robot on the Mac\'s copy is read-only, says so, its fields saying why in their tip and its buttons at each press', async () => {
  act(() => store.getState().setVia(COPY));
  render(<SideCard id="c0" />);
  await act(async () => {});
  expect(screen.getByTestId('side-away-read-only').textContent).toBe('Read-only until it answers.');
  expect(screen.getByTestId('side-away').textContent).toContain('linus-vault is not reachable');
  for (const t of ['side-name', 'side-note']) {
    expect([box(t).readOnly, box(t).dataset.tip]).toEqual([true, WHY]);
    fireEvent.click(box(t));
    fireEvent.keyDown(box(t), { key: 'a' });
    expect(told()).toBeUndefined();
  }
  for (const t of BUTTONS) {
    expect(screen.getByTestId(t).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByTestId(t));
    expect(told()).toBe(WHY);
  }
  expect([entry('c0', 'delete')!.run, entry('c0', 'delete')!.tip]).toEqual([undefined, WHY]);
  expect(store.getState().closingRobot).toBeUndefined();
  expect(screen.queryByTestId('context-add')).toBeNull();
  expect(screen.queryByTestId('context-remove')).toBeNull();
  expect(writes()).toEqual([]);
});

test.each([
  ['a far robot while the window follows the home', 'c0', FOLLOWING],
  ['a robot on this Mac on the Mac\'s copy', 'c1', COPY],
  ['a robot on a Mac that is its own home', 'c0', undefined],
] as const)('the card of %s takes changes and says nothing', async (_name, id, via) => {
  act(() => store.getState().setVia(via));
  render(<SideCard id={id} />);
  await act(async () => {});
  expect(screen.queryByTestId('side-away-read-only')).toBeNull();
  for (const t of ['side-name', 'side-note']) {
    expect(box(t).readOnly).toBe(false);
    fireEvent.click(box(t));
    fireEvent.keyDown(box(t), { key: 'a' });
  }
  for (const t of BUTTONS) expect(screen.getByTestId(t).getAttribute('aria-disabled')).toBeNull();
  expect(screen.getByTestId('context-add')).toBeTruthy();
  expect(screen.getByTestId('context-remove')).toBeTruthy();
  fireEvent.click(screen.getByTestId('side-star'));
  expect(call).toHaveBeenCalledWith(expect.stringMatching(/^robot\./), expect.objectContaining({ id }));
  expect(store.getState().toast).toBeUndefined();
  entry(id, 'delete')!.run!();
  expect(store.getState().closingRobot).toBe(id);
});

// what the home answered; the words of the card, pane, toast and tip; the card's read-only line; its state under its name
const STATES: [Record<string, string>, string, string, string, string][] = [
  [{ state: 'unreachable' }, 'linus-vault is not reachable', 'is not reachable; you can change it once it answers.', 'Read-only until it answers.', 'Not reachable'],
  [{ state: 'version', release: '0.27.0' }, 'linus-vault runs another version of Svall', 'runs another version of Svall; you can change it once both run the same.', 'Read-only until both run the same.', 'Read-only'],
  [{ state: 'version', detail: 'linus-vault answered with protocol 7, not 8' }, 'linus-vault cannot run this Mac\'s Svall', 'cannot run this Mac\'s Svall; you can change it once it runs this Mac\'s Svall.', 'Read-only until it runs this Mac\'s Svall.', 'Read-only'],
  [{ state: 'version' }, 'linus-vault runs another version of Svall', 'runs another version of Svall; you can change it once both run the same.', 'Read-only until both run the same.', 'Read-only'],
  [{ state: 'auth' }, 'this Mac cannot log in to linus-vault', 'this Mac cannot log in to; you can change it once this Mac can log in.', 'Read-only until this Mac can log in.', 'Read-only'],
  [{ state: 'mismatch' }, 'linus-vault holds a different fleet', 'holds a different fleet; you can change it once it holds the fleet this Mac expects.', 'Read-only until it holds the fleet this Mac expects.', 'Read-only'],
  [{ state: 'machine' }, 'linus-vault is a different machine than this Mac expects', 'is a different machine than this Mac expects; you can change it once it is the machine this Mac expects.', 'Read-only until it is the machine this Mac expects.', 'Read-only'],
];
const GPU = 'a1b2c3d4-0000-4000-8000-000000000003' as MachineId;

// c0 runs on the home; c2 on a third machine, which this Mac reaches through the home and so waits on it
test.each(STATES.flatMap((row) => [['c0', 'linus-vault', 'linus-vault', ...row], ['c2', 'gpu-box, reached through linus-vault', 'gpu-box', ...row]]))(
  'on the Mac\'s copy %s, on %s, which is %s, says why with the home %o on the card, the pane, the toast and the tip', async (id, on, _machine, home, line, which, readOnly, kicker) => {
    const f = store.getState().fleet;
    act(() => {
      store.getState().setFleet({ ...f, machines: { ...f.machines, [GPU]: { name: 'gpu-box', reachable: true, since: 0 } }, robots: { ...f.robots, c2: { ...f.robots.c2, machine: GPU } } });
      store.getState().setVia(COPY);
      store.getState().setHome({ name: 'linus-vault', ...(home as { state: 'unreachable' }) });
    });
    const answers: Record<string, unknown> = { 'term.lastScreen': { text: '$ ls' }, 'robot.prompts': { prompts: [] }, 'resources.get': { sources: [] }, 'machines.setup': { rows: [] } };
    call.mockImplementation((method: string) => Promise.resolve(answers[method] ?? {}));
    render(<><SideCard id={id} /><TerminalArea id={id} /></>);
    await act(async () => {});
    // the home is what does not answer, so it is the home that is tried again, not the robot's machine checked
    expect(screen.getByTestId('side-away').textContent).toBe(`${line}${readOnly}`);
    expect(screen.queryByTestId('side-away-run')).toBeNull();
    fireEvent.click(screen.getByTestId('side-away-retry'));
    expect(retryHome).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.side-state')!.textContent).toBe(kicker);
    expect(screen.getByTestId('terminal-unreachable').textContent).toBe(line);
    fireEvent.click(screen.getByTestId('side-star'));
    expect(told()).toBe(`${id} runs on ${on}, which ${which}`);
    robotMenu(press, id, () => {});
    expect(store.getState().menu!.items.find((i) => i.key === 'delete')!.tip).toBe(`${id} runs on ${on}, which ${which}`);
  });

test('a far robot\'s island and held message take no change on the Mac\'s copy and say why, and a Mac robot\'s do', async () => {
  const f = store.getState().fleet;
  const held = { n: 3, held: 'p_1' };
  act(() => {
    store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0, relayed: held }, c1: { ...f.robots.c1, relayed: held } } });
    store.getState().setVia(COPY);
  });
  const { unmount } = render(<SideCard id="c0" />);
  await act(async () => {});
  const island = screen.getByTestId('side-island');
  expect(island.getAttribute('aria-disabled')).toBe('true');
  fireEvent.mouseDown(island);
  expect(told()).toBe(WHY);
  fireEvent.change(island, { target: { value: 'i_a' } });
  expect(told()).toBe(WHY);
  for (const t of ['side-held-let', 'side-held-drop']) {
    expect(screen.getByTestId(t).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByTestId(t));
    expect(told()).toBe(WHY);
  }
  expect(call.mock.calls.filter(([m]) => m === 'robot.update' || m === 'robot.answer')).toEqual([]);
  unmount();
  render(<SideCard id="c1" />);
  await act(async () => {});
  expect(screen.getByTestId('side-island').getAttribute('aria-disabled')).toBeNull();
  fireEvent.change(screen.getByTestId('side-island'), { target: { value: 'i_a' } });
  fireEvent.click(screen.getByTestId('side-held-let'));
  expect(call).toHaveBeenCalledWith('robot.update', { id: 'c1', islandId: 'i_a' });
  expect(call).toHaveBeenCalledWith('robot.answer', { id: 'c1', answer: 'approve', promptId: 'p_1' });
  expect(told()).toBeUndefined();
});

test('while a move of the home stands, a robot\'s card takes no change, its fields saying why in their tip and its buttons at each press, and one that did not take hold holds nothing', async () => {
  const f = store.getState().fleet;
  act(() => {
    store.getState().setFleet({ ...f, machines: { ...f.machines, [GPU]: { name: 'gpu-box', reachable: true, since: 0 } } });
    store.getState().setHomeMove({ id: 'hm_0123456789', to: GPU, name: 'gpu-box', asks: true } as never);
  });
  const { unmount } = render(<SideCard id="c0" />);
  await act(async () => {});
  const why = 'c0 takes no changes until the move to gpu-box ends.';
  expect(screen.getByTestId('side-read-only').textContent).toBe('Read-only while the fleet moves to gpu-box.');
  // its fields read-only, saying why in their tip, with no toast at a try
  for (const t of ['side-note']) expect([box(t).readOnly, box(t).dataset.tip]).toEqual([true, why]);
  fireEvent.keyDown(box('side-note'), { key: 'a' });
  expect(told()).toBeUndefined();
  expect(screen.queryByTestId('context-ref')).toBeNull();
  for (const k of ['delete', `move-${GPU}`]) expect([entry('c0', k)!.run, entry('c0', k)!.tip]).toEqual([undefined, why]);
  expect([store.getState().closingRobot, store.getState().moveSheet]).toEqual([undefined, undefined]);
  unmount();
  act(() => store.getState().setHomeMove({ id: 'hm_0123456789', to: GPU, name: 'gpu-box', asks: false, unmarked: true } as never));
  render(<SideCard id="c0" />);
  await act(async () => {});
  expect(box('side-note').readOnly).toBe(false);
});

test('a read-only field Tab lands on takes the focus, and says why to a screen reader and in its tip', async () => {
  act(() => store.getState().setVia(COPY));
  render(<><SideCard id="c0" /><Tips /></>);
  await act(async () => {});
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => box('side-note').focus());
  expect(document.activeElement).toBe(box('side-note'));
  expect(document.getElementById(box('side-note').getAttribute('aria-describedby')!)?.textContent).toBe(WHY);
  expect(screen.getByTestId('tip').textContent).toBe(WHY);
});

test('a far robot with no context on the Mac\'s copy says so in its open section, where one this Mac can change offers the field', async () => {
  const f = store.getState().fleet;
  act(() => { store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0, context: [] }, c1: { ...f.robots.c1, context: [] } } }); store.getState().setVia(COPY); });
  const { unmount } = render(<SideCard id="c0" />);
  await act(async () => {});
  // the one line stands where the pills would, at the gap content keeps under every head
  expect(screen.getByTestId('side-context-empty').textContent).toBe('No links or files yet.');
  expect(screen.getByTestId('side-context-empty').parentElement!.children).toHaveLength(1);
  expect(screen.queryByTestId('context-ref')).toBeNull();
  unmount();
  render(<SideCard id="c1" />);
  await act(async () => {});
  expect(screen.queryByTestId('side-context-empty')).toBeNull();
  expect(screen.getByTestId('context-ref')).toBeTruthy();
});

test('the far robot\'s own field on the shelf is read-only and says why, and a Mac robot\'s is not', () => {
  act(() => store.getState().setVia(COPY));
  act(() => store.getState().showResourceField({ tier: 'robot', id: 'c0', field: 'note' }));
  const { unmount } = render(<EditorPane onClose={() => {}} />);
  expect([box('resources-field').readOnly, box('resources-field').dataset.tip]).toEqual([true, WHY]);
  unmount();
  act(() => store.getState().showResourceField({ tier: 'robot', id: 'c1', field: 'note' }));
  render(<EditorPane onClose={() => {}} />);
  expect([box('resources-field').readOnly, box('resources-field').dataset.tip]).toEqual([false, undefined]);
});

const drag = (testid: string): boolean => fireEvent.dragStart(screen.getByTestId(testid), { dataTransfer: { setData() {}, effectAllowed: '' } });

test('the sidebar refuses a far robot\'s drag and star in words, and lets a Mac robot\'s go', () => {
  act(() => store.getState().setVia(COPY));
  render(<Sidebar />);
  for (const t of ['sb-robot-c0', 'sb-star-c0']) {
    expect(drag(t)).toBe(false);
    expect(told()).toBe(WHY);
  }
  for (const t of ['sb-robot-c1', 'sb-star-c1']) {
    expect(drag(t)).toBe(true);
    expect(told()).toBeUndefined();
  }
  expect(screen.getByTestId('sb-robot-star-c0').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId('sb-robot-star-c0'));
  expect(told()).toBe(WHY);
  expect(store.getState().selectedId).toBeUndefined();
  expect(screen.getByTestId('sb-robot-star-c1').getAttribute('aria-disabled')).toBeNull();
});

const items = () => store.getState().menu!.items.map((i) => [i.title, Boolean(i.run || i.items), i.tip]);
const AWAY = 'linus-vault is not reachable';

test('a far robot\'s menu rows stand disabled and say why as a tip', () => {
  act(() => store.getState().setVia(COPY));
  robotMenu(press, 'c0', () => {});
  expect(items()).toEqual([['Open terminal', false, AWAY], ['Move to island', false, WHY], ['Move to column', false, WHY], ['Move down', false, WHY], ['Terminal on linus-vault', false, AWAY],
    ['Resources…', true, undefined], ['Rename', false, WHY], ['Unstar', false, WHY], ['Delete…', false, WHY]]);
  render(<ContextMenu />);
  expect(screen.getByTestId('menu-delete').querySelector('.ctx-why')!.textContent).toBe(WHY);
  expect(screen.getByTestId('menu-delete').getAttribute('aria-disabled')).toBe('true');
  // a robot on this Mac takes every change but a move, which only the home runs; while the window follows the home, it takes them all
  const open = (id: string) => { robotMenu(press, id, () => {}); return items().filter(([, live]) => !live); };
  expect(open('c1')).toEqual([['Move to linus-vault…', false, AWAY]]);
  act(() => store.getState().setVia(FOLLOWING));
  expect(open('c0')).toEqual([]);
});

test('a robot whose machine does not answer reads not reachable on its board card and its hover card, as the machine does', () => {
  act(() => store.setState({ view: 'board' }));
  act(() => store.getState().setVia(COPY));
  render(<><Board /><HoverCard c={store.getState().fleet.robots.c0} x={0} y={0} flip={false} /></>);
  expect(screen.getByTestId('kc-c0').querySelector('.kc-st')!.textContent).toBe('not reachable');
  expect(screen.getByTestId('hover-card').querySelector('.hst')!.textContent).toBe('not reachable');
  // one on this Mac says its own status
  expect(screen.getByTestId('kc-c1').querySelector('.kc-st')!.textContent).not.toBe('not reachable');
});

const pointer = (type: string, x: number) => new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: x });
test('a board card lifts only where the fleet can take the move, and says why once where not', () => {
  act(() => store.setState({ view: 'board' }));
  act(() => store.getState().setVia(COPY));
  render(<Board />);
  const tried = (id: string) => {
    act(() => { screen.getByTestId(`kc-${id}`).dispatchEvent(pointer('pointerdown', 10)); });
    act(() => { window.dispatchEvent(pointer('pointermove', 200)); });
    const lifted = screen.getByTestId(`kc-${id}`).dataset.dragging;
    const first = told();
    act(() => { window.dispatchEvent(pointer('pointermove', 210)); });
    const second = told();
    act(() => { window.dispatchEvent(pointer('pointerup', 210)); });
    return [lifted, first, second];
  };
  expect(tried('c1')).toEqual(['true', undefined, undefined]);
  expect(tried('c0')).toEqual(['false', WHY, undefined]);
});

test('the close key says why for a far robot on the Mac\'s copy, and asks for one on this Mac', async () => {
  const ctx = { store, api: { call } as never, bridge };
  act(() => store.getState().setVia(COPY));
  act(() => store.getState().select('c0'));
  await act(() => dispatchKey({ type: 'closeRobot' }, ctx));
  expect(store.getState().closingRobot).toBeUndefined();
  expect(told()).toBe(WHY);
  act(() => store.getState().select('c1'));
  await act(() => dispatchKey({ type: 'closeRobot' }, ctx));
  expect(store.getState().closingRobot).toBe('c1');
});

test('while a move of the home stands, an island\'s card says it is read-only, its fields say why and New robot says it again at a press', async () => {
  act(() => store.getState().setHomeMove({ id: 'hm_0123456789', to: GPU, name: 'gpu-box', asks: true } as never));
  render(<IslandCard id="i_a" />);
  await act(async () => {});
  const line = 'Read-only while the fleet moves to gpu-box.';
  expect(screen.getByTestId('side-read-only').textContent).toBe(line);
  for (const t of ['side-island-name', 'side-island-description', 'side-island-instructions']) expect([box(t).readOnly, box(t).dataset.tip]).toEqual([true, line]);
  expect(screen.queryByTestId('island-context-ref')).toBeNull();
  fireEvent.click(screen.getByTestId('side-island-new'));
  expect(store.getState().toast).toEqual({ text: line, tone: 'info' });
  expect(call.mock.calls.filter(([m]) => m === 'robot.create')).toEqual([]);
});
