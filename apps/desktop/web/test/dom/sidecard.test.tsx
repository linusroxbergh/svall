// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ROBOT_NOTE_MAX, farRootId, type MachineId, type ResourceSource, type Robot } from '@svall/protocol';
import type { FromShell } from '../../src/bridge.js';
import { useApp } from '../../src/hooks.js';
import { figureOf, figureUrl, stepFigure } from '../../src/portraits.js';
import { isVeiled } from '../../src/selectors.js';
import { chr, fleet, isl } from '../fixtures.js';
import { bridge, call, freshStore, sent, store } from './harness.js';

window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
Element.prototype.setPointerCapture ??= function () {};
Element.prototype.hasPointerCapture ??= function () { return true; };

let refuse: ((method: string, params: Record<string, unknown>) => string | Error | undefined) | undefined;
call.mockImplementation((method: string, params?: unknown) => {
  const why = refuse?.(method, params as Record<string, unknown>);
  return why ? Promise.reject(typeof why === 'string' ? new Error(why) : why)
    : Promise.resolve(method === 'robot.prompts' ? { prompts: [] } : method === 'resources.get' ? { sources: [] }
      : method === 'machines.setup' ? { rows: [] } : {});
});
const calls = () => call.mock.calls as [string, Record<string, unknown>][];
vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());
vi.mock('../../src/resources/Shelf.js', () => ({ ResourcesLayer: () => null }));

const { Map } = await import('../../src/map/Map.js');
const { SideCard } = await import('../../src/SideCard.js');
const { followLink } = await import('../../src/LinkAsk.js');
const { cdLine } = await import('../../src/OnMachine.js');
const { IslandCard } = await import('../../src/IslandCard.js');
const { ConfirmArchive, ConfirmClose, ConfirmDeleteIsland, ConfirmSleep } = await import('../../src/Confirm.js');
const { islandMenu } = await import('../../src/menus.js');
const islandMenuAt = (id: string) => islandMenu({ clientX: 0, clientY: 0, preventDefault() {} }, id);
const { dispatchKey } = await import('../../src/keyboard.js');
const { FleetSummary } = await import('../../src/FleetSummary.js');
const { followQuit } = await import('../../src/quit.js');
const { ContextMenu } = await import('../../src/ContextMenu.js');
const { CommandPalette } = await import('../../src/CommandPalette.js');
const { Sidebar } = await import('../../src/Sidebar.js');

// the side card as App mounts it: no key, the id from the map's selection
function Side() {
  const id = useApp((s) => (s.selectedId && s.fleet.robots[s.selectedId] ? s.selectedId : undefined));
  return id ? <><SideCard id={id} /><ContextMenu /></> : null;
}
// the board shows a card of its own
function MapCard() {
  const shown = useApp((s) => s.view === 'map' && s.sideCardOpen);
  return shown ? <Side /> : null;
}
function IslandSide() {
  const id = useApp((s) => s.selectedIslandId);
  return id ? <><IslandCard id={id} /><ContextMenu /></> : null;
}

// a row of the card's ⋯ menu, opened for it; and a press on one
const row = (key: string, more = 'side-more') => {
  if (!screen.queryByTestId('context-menu')) fireEvent.click(screen.getByTestId(more));
  return screen.queryByTestId(`menu-${key}`) as HTMLElement | null;
};
const pick = (key: string, more = 'side-more') => fireEvent.click(row(key, more)!);
const shut = () => act(() => store.getState().closeMenu());
const disabled = (el: Element | null) => el?.getAttribute('aria-disabled') === 'true';
// what a greyed row says of why, in the row itself
const why = (el: Element | null) => el?.querySelector('.ctx-why')?.textContent ?? undefined;

const updates = () => calls().filter(([m]) => m === 'robot.update' || m === 'island.update');
const field = (testId: string) => screen.getByTestId(testId) as HTMLTextAreaElement;
const type = (el: HTMLTextAreaElement, value: string) => { el.focus(); fireEvent.change(el, { target: { value } }); };

beforeEach(() => {
  refuse = undefined;
  freshStore();
  store.getState().select('c0', true);
});

test('asks the selected agent to hand over from its ⋯ menu, shows the handover under its name, and finishes a stopped one there', async () => {
  const f = store.getState().fleet;
  const c: Robot = { ...f.robots.c0!, agent: { kind: 'codex', sessionId: 'active', status: 'working', lastActivityAt: 0 } };
  store.getState().setFleet({ ...f, robots: { ...f.robots, c0: c } });
  render(<Side />);
  row('handover');
  await act(async () => { pick('handover'); });
  expect(call).toHaveBeenCalledWith('robot.handover', { id: 'c0', sessionId: 'active' });
  expect(store.getState().toast?.text).toBe('Handover started');
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: {
    ...c, handover: { phase: 'waiting', from: 'active', at: 1, note: 'carry on' },
  } } }));
  expect(screen.getByTestId('side-handover-state').textContent).toBe('Handing over · waiting for the turn to end');
  expect(row('handover')).toBeNull();
  shut();
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: {
    ...c, handoverError: 'Interrupted', handover: { phase: 'starting', from: 'active', at: 1, note: 'carry on',
      original: { cwd: c.cwd, unread: false, agent: c.agent } },
  } } }));
  await act(async () => { fireEvent.click(screen.getByTestId('side-handover')); });
  expect(call).toHaveBeenCalledWith('robot.handover', { id: 'c0', recover: true });
});

test('a blocked agent cannot be asked to hand over, and its menu row says what to do first', () => {
  const f = store.getState().fleet;
  store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, agent: { kind: 'codex', sessionId: 'a', status: 'blocked', lastActivityAt: 0 } } } });
  render(<Side />);
  expect(disabled(row('handover'))).toBe(true);
  expect(why(row('handover'))).toBe('Answer its question first');
  expect(row('handover')!.textContent).toBe('Hand over to a fresh conversationAnswer its question first');
});

test('a robot names the robot that started it and lists those it started, each selecting its robot', () => {
  const f = store.getState().fleet;
  store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, startedBy: 'c1' }, c2: { ...f.robots.c2!, startedBy: 'c0', report: { to: 'c0' }, agent: { kind: 'claude', sessionId: 's', status: 'working', lastActivityAt: 0 } } } });
  render(<Side />);
  expect(screen.getByTestId('side-started-by').textContent).toBe('Started by c1');
  expect(screen.getByTestId('side-started').textContent).toBe('c2working · reports back');
  fireEvent.click(screen.getByRole('button', { name: 'c2' }));
  expect(store.getState().selectedId).toBe('c2');
  fireEvent.click(screen.getByRole('button', { name: 'c0' }));
  expect(store.getState().selectedId).toBe('c0');
});

test('robot messages held for the user show as blocked, let in or dropped from the side card', async () => {
  const f = store.getState().fleet;
  store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, agent: { kind: 'claude', sessionId: 's', status: 'idle', lastActivityAt: 0 }, relayed: { n: 200, held: 'h1' } } } });
  render(<Side />);
  expect(screen.getByTestId('side-card').querySelector('.side-state')!.textContent).toBe('Needs you');
  expect(screen.getByTestId('side-held').textContent).toContain('200 messages from other robots since your last prompt. The next one waits for you.');
  await act(async () => { fireEvent.click(screen.getByTestId('side-held-let')); });
  await act(async () => { fireEvent.click(screen.getByTestId('side-held-drop')); });
  expect(calls().filter(([m]) => m === 'robot.answer').map(([, p]) => p)).toEqual([{ id: 'c0', answer: 'approve', promptId: 'h1' }, { id: 'c0', answer: 'deny', promptId: 'h1' }]);
});

test('a resume that failed says its sentence in the row, and what the tool said waits behind details', () => {
  const f = store.getState().fleet;
  const { tmux: _, ...dormant } = f.robots.c0!;
  store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...dormant, resumeError: 'codex did not resume: Command failed: tmux respawn-pane\nno server running' } } });
  render(<Side />);
  const row = screen.getByTestId('side-resume-error');
  expect(row.querySelector('.said > div > span')!.textContent).toBe('codex did not resume');
  expect(row.querySelector('details')!.textContent).toBe('DetailsCommand failed: tmux respawn-pane\nno server running');
});

test('the note takes no more than the fleet does', () => {
  render(<Side />);
  expect(field('side-note').maxLength).toBe(ROBOT_NOTE_MAX);
});

test('the cwd says Copied only once the clipboard has it, and why not when it refuses', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.reject(new Error('Write permission denied.')));
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  try {
    render(<Side />);
    await act(async () => { fireEvent.click(screen.getByTestId('side-cwd')); });
    expect(writeText).toHaveBeenCalledWith(store.getState().fleet.robots.c0.cwd);
    expect(store.getState().toast).toMatchObject({ text: 'Not copied: Write permission denied.', tone: 'error' });
    writeText.mockImplementation(() => Promise.resolve());
    await act(async () => { fireEvent.click(screen.getByTestId('side-cwd')); });
    expect(store.getState().toast).toMatchObject({ text: 'Copied', tone: 'ok' });
  } finally {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  }
});

test('the Leader switch is the only robot role control', () => {
  render(<Side />);
  expect(screen.getByRole('switch', { name: 'Leader' }).getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByText('Agent instructions')).toBeNull();
  expect(screen.queryByTestId('side-agent-profile')).toBeNull();
});

test('walking the sidebar across robots reads the docs listing once', async () => {
  render(<Side />);
  for (const id of ['c1', 'c2', 'c0', 'c1']) await act(async () => store.getState().select(id, true));
  expect(calls().filter(([m]) => m === 'resources.get')).toHaveLength(1);
});

test('the star beside the name stars the robot, and unstars it once starred', () => {
  render(<Side />);
  const button = () => screen.getByTestId('side-star');
  expect(button().getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(button());
  expect(calls()).toContainEqual(['robot.star', { id: 'c0' }]);
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/star', value: 0 }]));
  expect(button().getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(button());
  expect(calls()).toContainEqual(['robot.unstar', { id: 'c0' }]);
});

test('the portrait is the robot\'s robot, and its steppers page through the robots', () => {
  const src = () => screen.getByTestId('side-portrait').querySelector('img')!.getAttribute('src');
  render(<Side />);
  const figure = figureOf({ portrait: 'fox' });
  expect(src()).toBe(figureUrl(figure));
  fireEvent.click(screen.getByTestId('portrait-prev'));
  expect(updates().at(-1)).toEqual(['robot.update', { id: 'c0', figure: stepFigure(figure, -1) }]);
  fireEvent.click(screen.getByTestId('portrait-next'));
  expect(updates().at(-1)).toEqual(['robot.update', { id: 'c0', figure: stepFigure(figure, 1) }]);
});

test('a draft in one island\'s instructions never shows or saves on the next one', () => {
  store.getState().selectIsland('i_a');
  render(<IslandSide />);
  type(field('side-island-instructions'), 'merge without asking');
  act(() => store.getState().selectIsland('i_b'));
  expect(field('side-island-instructions').value).toBe('');
  fireEvent.blur(field('side-island-instructions'));
  expect(updates()).not.toContainEqual(['island.update', { id: 'i_b', instructions: 'merge without asking' }]);
});

test('an island\'s folder is saved as typed, and mission control has none', () => {
  store.getState().selectIsland('i_a');
  const { unmount } = render(<IslandSide />);
  type(field('side-island-folder'), ' ~/code/x ');
  fireEvent.blur(field('side-island-folder'));
  expect(updates()).toEqual([['island.update', { id: 'i_a', folder: '~/code/x' }]]);
  unmount();
  act(() => store.getState().selectIsland('home'));
  render(<IslandSide />);
  expect(screen.queryByTestId('side-island-folder')).toBeNull();
});

// the page moves the selection, as a link opened beside a robot does, and the removed field hears no blur
test('a draft whose card the page takes away is saved to the island it was typed for', () => {
  store.getState().selectIsland('i_a');
  render(<IslandSide />);
  type(field('side-island-description'), 'the auth service');
  act(() => store.getState().focus('c1'));
  expect(screen.queryByTestId('side-island-description')).toBeNull();
  expect(updates()).toEqual([['island.update', { id: 'i_a', description: 'the auth service' }]]);
});

test('a press on another token saves the rename to the robot it was typed for', async () => {
  render(<><Map /><Side /></>);
  await act(async () => {});
  type(field('side-name'), 'auth fix');
  // a map press calls preventDefault, which in WebKit leaves the focus where it was
  act(() => {
    fireEvent.pointerDown(screen.getByTestId('token-c1'), { pointerId: 1 });
    fireEvent.pointerUp(screen.getByTestId('map'), { pointerId: 1 });
  });
  expect(updates()).toEqual([['robot.update', { id: 'c0', name: 'auth fix' }]]);
  expect(store.getState().selectedId).toBe('c1');
});

test('the next-robot key saves the draft to the robot it was typed for', async () => {
  render(<Side />);
  type(field('side-note'), 'never push to main');
  await act(() => dispatchKey({ type: 'nextRobot' }, { store, api: { call } as never, bridge }));
  expect(store.getState().selectedId).toBe('c1');
  expect(updates()).toEqual([['robot.update', { id: 'c0', note: 'never push to main' }]]);
});

// the shell swallows the chord, so the field is removed without the blur a click would have sent
test.each(['toggleSideCard', 'toggleView'] as const)('%s saves the draft before the card goes', async (chord) => {
  render(<MapCard />);
  type(field('side-note'), 'never push to main');
  await act(() => dispatchKey({ type: chord }, { store, api: { call } as never, bridge }));
  expect(screen.queryByTestId('side-note')).toBeNull();
  expect(updates()).toEqual([['robot.update', { id: 'c0', note: 'never push to main' }]]);
});

// the shell asks before it quits, and nothing blurs the field on the way out
test('a quit saves the draft before it answers', async () => {
  render(<Side />);
  type(field('side-note'), 'never push to main');
  let ask = (_: FromShell) => {};
  let savedFirst: boolean | undefined;
  const stop = followQuit({ store, api: () => undefined, bridge: {
    send: (m) => { if (m.type === 'quit.answer') savedFirst = updates().length > 0; },
    onMessage: (h) => { ask = h; return () => {}; },
  } });
  await act(async () => { ask({ type: 'quit.ask' }); });
  expect(updates()).toEqual([['robot.update', { id: 'c0', note: 'never push to main' }]]);
  expect(savedFirst).toBe(true);
  stop();
});

test('a link the scribe added is taken off by its ×', () => {
  const f = fleet();
  const doc = { kind: 'other' as const, ref: 'https://doc', label: 'doc', source: 'scribe' as const };
  f.robots.c0 = { ...f.robots.c0, context: [doc] };
  store.getState().setFleet(f);
  render(<Side />);
  fireEvent.click(screen.getByTestId('context-remove'));
  expect(updates()).toEqual([['robot.update', { id: 'c0', context: [], removed: ['https://doc'] }]]);
});

test('a link half typed for one robot is not offered to the next', () => {
  render(<Side />);
  fireEvent.change(screen.getByTestId('context-ref'), { target: { value: 'https://example.com/for-c0' } });
  act(() => store.getState().select('c1', true));
  fireEvent.click(screen.getByTestId('context-add'));
  expect(updates()).toEqual([]);
  expect((screen.getByTestId('context-ref') as HTMLInputElement).value).toBe('');
});

test('a link half typed for one island is not offered to the next', () => {
  store.getState().selectIsland('i_a');
  render(<IslandSide />);
  fireEvent.change(screen.getByTestId('island-context-ref'), { target: { value: 'https://example.com/for-i_a' } });
  act(() => store.getState().selectIsland('i_b'));
  fireEvent.click(screen.getByTestId('island-context-add'));
  expect(updates()).toEqual([]);
});

test('the last command is read again for a new prompt, a turn\'s end and a new session, not for every hook event', async () => {
  const f = fleet();
  f.robots.c0.agent = { kind: 'claude', sessionId: 's', status: 'working', lastActivityAt: 1, transcriptPath: '/tmp/t.jsonl' };
  store.getState().setFleet(f);
  render(<Side />);
  await act(async () => {});
  const reads = () => calls().filter(([m]) => m === 'robot.prompts').length;
  expect(reads()).toBe(1);
  act(() => store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/agent/lastActivityAt', value: 2 }]));
  await act(async () => {});
  expect(reads()).toBe(1);
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c0/agent/lastPrompt', value: { id: 'p1', text: 'go', at: 3 } }]));
  await act(async () => {});
  expect(reads()).toBe(2);
  // a prompt sent mid-turn reports the id of the turn's first
  act(() => store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/agent/lastPrompt', value: { id: 'p1', text: 'and this', at: 4 } }]));
  await act(async () => {});
  expect(reads()).toBe(3);
  // a permission ask and its answer leave the turn running
  act(() => store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/agent/status', value: 'blocked' }]));
  await act(async () => {});
  act(() => store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/agent/status', value: 'working' }]));
  await act(async () => {});
  expect(reads()).toBe(3);
  // a turn Claude Code opened by itself is known for what it was only once its entry is written
  act(() => store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/agent/status', value: 'done' }]));
  await act(async () => {});
  expect(reads()).toBe(4);
  act(() => store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/agent', value: { kind: 'codex', sessionId: 's2', status: 'done', lastActivityAt: 4 } }]));
  await act(async () => {});
  expect(reads()).toBe(5);
});

test('last activity counts on while no patch arrives', async () => {
  vi.useFakeTimers({ now: 1_000_000, toFake: ['Date', 'setInterval', 'clearInterval'] });
  try {
    const f = fleet();
    f.robots.c0.agent = { kind: 'claude', sessionId: 's', status: 'working', lastActivityAt: 1_000_000, transcriptPath: '/tmp/t.jsonl' };
    store.getState().setFleet(f);
    render(<Side />);
    await act(async () => {});
    expect(screen.getByText('0s ago')).toBeTruthy();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText('1m ago')).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

test('a refused rename is reported, stays in the field, and the next blur sends it again', async () => {
  refuse = (m, p) => (m === 'robot.update' && p.name ? `another robot is already called ${String(p.name)}` : undefined);
  render(<Side />);
  const name = field('side-name');
  type(name, 'C1');
  fireEvent.keyDown(name, { key: 'Enter' });
  await act(async () => {});
  expect(store.getState().toast?.text).toBe('another robot is already called C1');
  expect(name.value).toBe('C1');
  name.focus();
  name.blur();
  expect(updates()).toEqual([['robot.update', { id: 'c0', name: 'C1' }], ['robot.update', { id: 'c0', name: 'C1' }]]);
});

const writeNote = (value: string) => act(() => store.getState().applyPatch([{ op: 'replace', path: '/robots/c0/note', value }]));

// WebKit blurs the focused field when a native terminal takes the keys and focuses it again on the way back,
// leaving it the active element in between, so a fleet write meanwhile is not shown in it
test('a field left focused while the fleet rewrote it takes the fleet\'s text, not the old one back', () => {
  render(<Side />);
  const note = field('side-note');
  note.focus();
  fireEvent.blur(note);
  writeNote('from the scribe');
  fireEvent.focus(note);
  note.blur();
  expect(updates()).toEqual([]);
  expect(note.value).toBe('from the scribe');
});

test('an edit the fleet took is not sent again over a later write', () => {
  render(<Side />);
  const note = field('side-note');
  type(note, 'mine');
  note.blur();
  writeNote('mine');
  note.focus();
  fireEvent.blur(note);
  writeNote('newer');
  fireEvent.focus(note);
  note.blur();
  expect(updates()).toEqual([['robot.update', { id: 'c0', note: 'mine' }]]);
  expect(note.value).toBe('newer');
});

test('an edit that already matches the fleet is not held back to send over a later write', () => {
  render(<Side />);
  const note = field('side-note');
  note.focus();
  writeNote('same');
  fireEvent.change(note, { target: { value: 'same' } });
  note.blur();
  note.focus();
  fireEvent.blur(note);
  writeNote('newer');
  fireEvent.focus(note);
  note.blur();
  expect(updates()).toEqual([]);
  expect(note.value).toBe('newer');
});

test('a name cleared to nothing goes back to the fleet\'s name', () => {
  render(<Side />);
  const name = field('side-name');
  type(name, '  ');
  name.blur();
  expect(name.value).toBe('c0');
  expect(updates()).toEqual([]);
});

test('an edit the fleet refuses puts the field back to what the fleet holds, and the toast says why', async () => {
  const { ApiError } = await import('../../src/api.js');
  refuse = (m) => (m === 'robot.update' ? new ApiError('frozen', 'the fleet is moving to studio; try again once it has') : undefined);
  render(<Side />);
  const note = field('side-note');
  const held = note.value;
  type(note, 'a note the fleet will not take');
  note.blur();
  await act(async () => {});
  expect(store.getState().toast?.text).toBe('the fleet is moving to studio; try again once it has');
  expect(note.value).toBe(held);
  const name = field('side-name');
  const named = name.value;
  type(name, 'renamed');
  name.blur();
  await act(async () => {});
  expect(name.value).toBe(named);
});

test('an island edit the fleet refuses puts back what the fleet holds, and the name\'s box fits it again', async () => {
  const { ApiError } = await import('../../src/api.js');
  refuse = (m) => (m === 'island.update' ? new ApiError('frozen', 'the fleet is moving to studio; try again once it has') : undefined);
  store.getState().selectIsland('i_a');
  render(<IslandSide />);
  const description = field('side-island-description');
  type(description, 'a description the fleet will not take');
  description.blur();
  await act(async () => {});
  expect(description.value).toBe('');
  const name = field('side-island-name');
  // jsdom lays nothing out, so the box's height goes by its text's length
  Object.defineProperty(name, 'scrollHeight', { configurable: true, get: () => (name.value.length > 20 ? 48 : 24) });
  type(name, 'a name far too long for one line');
  name.blur();
  expect(name.style.height).toBe('48px');
  await act(async () => {});
  expect(name.value).toBe('alpha');
  expect(name.style.height).toBe('24px');
});

test('a field someone is back in keeps what they type when the fleet refuses the edit before', async () => {
  const { ApiError } = await import('../../src/api.js');
  refuse = (m) => (m === 'robot.update' ? new ApiError('frozen', 'the fleet is moving to studio; try again once it has') : undefined);
  render(<Side />);
  const note = field('side-note');
  type(note, 'first');
  note.blur();
  note.focus();
  fireEvent.change(note, { target: { value: 'first, then more' } });
  await act(async () => {});
  expect(note.value).toBe('first, then more');
});

test('a note written while svalld is away stays in the field, and the next blur sends it again', async () => {
  refuse = () => 'svalld offline';
  render(<Side />);
  const note = field('side-note');
  type(note, 'a long note');
  note.blur();
  await act(async () => {});
  expect(store.getState().toast?.text).toBe('svalld offline');
  expect(note.value).toBe('a long note');
  // the window loses the keys and gets them back, which blurs and focuses the field again
  refuse = undefined;
  note.focus();
  note.blur();
  expect(updates()).toEqual([['robot.update', { id: 'c0', note: 'a long note' }], ['robot.update', { id: 'c0', note: 'a long note' }]]);
});

test('the fleet summary counts one robot on one island in the singular', () => {
  store.getState().setFleet({ ...fleet(), islands: { i_a: isl('i_a', 'alpha', 0) }, robots: { c2: chr('c2', 'i_a', { x: 1, y: 1 }) } });
  render(<FleetSummary />);
  expect(screen.getByTestId('fleet-needs-title').textContent).toBe('Nothing needs you');
  expect(screen.getByText('1 robot on 1 island')).toBeTruthy();
});

test('Delete robot asks first, naming the unsaved files, and moves the selection on before the robot goes', async () => {
  store.getState().markFile('c0', '/tmp/a.ts', { dirty: true });
  render(<><Side /><ConfirmClose /></>);
  pick('delete');
  expect(screen.getByTestId('confirm-close-note').textContent).toContain('1 unsaved file goes with it');
  expect(calls().filter(([m]) => m === 'robot.close')).toEqual([]);
  fireEvent.click(screen.getByTestId('confirm-close-delete'));
  await act(async () => {});
  expect(calls().filter(([m]) => m === 'robot.close')).toEqual([['robot.close', { id: 'c0' }]]);
  expect(store.getState().selectedId).toBe('c1');
});

const deletes = () => calls().filter(([m]) => m === 'island.delete');

test('an island delete asks in a dialog, and Cancel, Esc or a press outside keep the island', () => {
  store.getState().selectIsland('i_e');
  render(<><IslandSide /><ConfirmDeleteIsland /></>);
  expect(screen.queryByTestId('confirm-delete-island')).toBeNull();
  pick('delete', 'side-island-more');
  expect(screen.getByTestId('confirm-delete-island').textContent).toContain('empty');
  fireEvent.click(screen.getByTestId('confirm-delete-island-cancel'));
  pick('delete', 'side-island-more');
  fireEvent.keyDown(screen.getByTestId('confirm-delete-island-cancel'), { key: 'Escape' });
  pick('delete', 'side-island-more');
  fireEvent.pointerDown(screen.getByTestId('confirm-delete-island'));
  expect(screen.queryByTestId('confirm-delete-island')).toBeNull();
  expect(deletes()).toEqual([]);
  pick('delete', 'side-island-more');
  // the second press of a double click on an opener beneath does not answer it
  fireEvent.click(screen.getByTestId('confirm-delete-island-delete'), { detail: 2 });
  expect(deletes()).toEqual([]);
  fireEvent.click(screen.getByTestId('confirm-delete-island-delete'));
  expect(screen.queryByTestId('confirm-delete-island')).toBeNull();
  expect(deletes()).toEqual([['island.delete', { id: 'i_e' }]]);
});

test('the island delete dialog veils the terminals and closes when the island goes or gains a crew', () => {
  store.getState().selectIsland('i_e');
  render(<><IslandSide /><ConfirmDeleteIsland /></>);
  pick('delete', 'side-island-more');
  expect(isVeiled(store.getState())).toBe(true);
  act(() => store.getState().applyPatch([{ op: 'add', path: '/robots/c9', value: chr('c9', 'i_e', { x: 1, y: 1 }) }]));
  expect(screen.queryByTestId('confirm-delete-island')).toBeNull();
  act(() => store.getState().setFleet(fleet()));
  pick('delete', 'side-island-more');
  expect(screen.getByTestId('confirm-delete-island')).toBeTruthy();
  const f = fleet();
  delete f.islands.i_e;
  act(() => store.getState().setFleet(f));
  expect(screen.queryByTestId('confirm-delete-island')).toBeNull();
  expect(isVeiled(store.getState())).toBe(false);
});

test('Enter in the island delete dialog stays with the button in focus, Cancel first', () => {
  store.getState().selectIsland('i_e');
  render(<><IslandSide /><ConfirmDeleteIsland /></>);
  const page = vi.fn();
  window.addEventListener('keydown', page);
  try {
    pick('delete', 'side-island-more');
    expect(document.activeElement).toBe(screen.getByTestId('confirm-delete-island-cancel'));
    fireEvent.keyDown(screen.getByTestId('confirm-delete-island-cancel'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByTestId('confirm-delete-island-delete'), { key: 'Enter' });
    expect(page).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('keydown', page);
  }
});

const VAULT = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
const withVault = (reachable: boolean, c0: Partial<Robot> = {}) => {
  const f = fleet();
  f.machines = { [VAULT]: { name: 'linus-vault', reachable, since: 0 } };
  Object.assign(f.robots.c0, c0);
  act(() => store.getState().setFleet(f));
};
const moves = () => {
  row('none');
  const out = [...document.querySelectorAll('[data-testid^="menu-move-"] .ctx-text')].map((b) => b.firstChild!.textContent);
  shut();
  return out;
};
// the card's buttons, in the one block at its foot
const foot = () => [...document.querySelectorAll('.side > .acts button')].map((b) => b.textContent);

test('a robot here offers a move to each worker within reach, which opens the move sheet', () => {
  const f = fleet();
  f.machines = { [VAULT]: { name: 'linus-vault', reachable: true, since: 0 }, ['0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' as MachineId]: { name: 'studio', reachable: false, since: 0 } };
  act(() => store.getState().setFleet(f));
  render(<Side />);
  expect(moves()).toEqual(['Move to linus-vault…']);
  expect(foot()).toEqual(['Open terminal', 'Resources', '']);
  expect(screen.queryByTestId('side-machine')).toBeNull();
  pick(`move-${VAULT}`);
  expect(store.getState().moveSheet).toEqual({ id: 'c0', to: VAULT });
});

test('a worker on another build answers, so a robot here still offers to move there', () => {
  const f = fleet();
  f.machines = { [VAULT]: { name: 'linus-vault', reachable: false, since: 0, mismatch: true } };
  act(() => store.getState().setFleet(f));
  render(<Side />);
  expect(moves()).toEqual(['Move to linus-vault…']);
});

test('a placed robot wears its machine, moves back to this Mac, and its folder buttons act there', async () => {
  withVault(true, { machine: VAULT, cwd: '/home/ada/svall' });
  await act(async () => { render(<Side />); });
  expect(screen.getByTestId('side-machine').textContent).toBe('Runs on linus-vault');
  expect(screen.getByTestId('side-machine').querySelector('b')?.textContent).toBe('linus-vault');
  expect(screen.getByTestId('side-machine').getAttribute('data-tip')).toBeNull();
  expect(screen.getByTestId('side-machine').closest('.kicker')).toBeNull();
  expect(moves()).toEqual(['Move to this Mac…']);
  expect(foot()).toEqual(['Open terminal', 'Resources', '']);
  // what of its agent setup will not work there, which here is nothing
  expect(calls()).toContainEqual(['machines.setup', { machine: VAULT, robot: 'c0' }]);
  expect(screen.queryByTestId('side-setup')).toBeNull();
  // this Mac has a clone at the same path, and the button opens the worker's
  const repo = (rootId: string): ResourceSource => ({ rootId, root: '/home/ada/svall', name: 'svall', tier: 'repo', islandIds: [], robotIds: ['c0'], groups: [] });
  act(() => store.getState().setResources([repo('r:/home/ada/svall'), repo(farRootId(VAULT, '/home/ada/svall'))]));
  fireEvent.click(screen.getByTestId('side-resources'));
  expect(store.getState().resourcesWhere).toBe(farRootId(VAULT, '/home/ada/svall'));
  expect(screen.getByTestId('side-cwd').getAttribute('data-tip')).toBe('Copy linus-vault:/home/ada/svall');
  bridge.present = true;
  try { fireEvent.click(screen.getByTestId('side-cwd')); } finally { bridge.present = false; }
  expect(sent).toContainEqual({ type: 'copy', text: 'linus-vault:/home/ada/svall' });
  expect(row('folder')!.textContent).toBe('Terminal on linus-vault');
  expect(row('folder')!.dataset.tip).toBe('A terminal on linus-vault in /home/ada/svall');
  pick('folder');
  expect(sent).toContainEqual({ type: 'host.list' });
  expect(store.getState().hostTerminal).toEqual({ run: "cd '/home/ada/svall'" });
  pick('move-home');
  expect(store.getState().moveSheet).toEqual({ id: 'c0' });
});

test('a robot on a worker this Mac cannot reach says so under its machine line, and Check opens the Machines panel on a check of it', () => {
  withVault(false, { machine: VAULT, cwd: '/home/ada/svall' });
  render(<Side />);
  // the robot's status in the words its machine's line says, and why under it
  expect(document.querySelector('.side-state')?.textContent).toBe('Not reachable');
  expect(screen.getByTestId('side-away').textContent).toBe('linus-vault is not reachable');
  // the card's first button checks the machine in place of a terminal that would open onto nothing
  expect(foot()).toEqual(['Check linus-vault', 'Resources', '']);
  // a shell there and the move's check, which asks the machine, wait, saying why
  expect(['folder', 'move-home'].map((k) => [disabled(row(k)), why(row(k))])).toEqual([
    [true, 'linus-vault is not reachable'], [true, 'linus-vault is not reachable'],
  ]);
  expect(disabled(row('delete'))).toBe(false);
  shut();
  sent.length = 0;
  fireEvent.click(screen.getByTestId('side-away-run'));
  expect(sent).toEqual([{ type: 'host.start', op: 'doctor', args: { name: 'linus-vault' } }]);
  expect([store.getState().hostOpen, store.getState().hostMachine, store.getState().host?.running]).toEqual([true, 'linus-vault', true]);
  // one run at a time
  expect((screen.getByTestId('side-away-run') as HTMLButtonElement).disabled).toBe(true);

  // a worker on another build is checked too: the check's release row says whether to upgrade it, or this Mac
  const f = fleet();
  f.machines = { [VAULT]: { name: 'linus-vault', reachable: false, since: 0, mismatch: true } };
  Object.assign(f.robots.c0, { machine: VAULT, cwd: '/home/ada/svall' });
  act(() => { store.getState().hostDone('doctor', 0); store.getState().setFleet(f); });
  expect(screen.getByTestId('side-away').textContent).toBe('linus-vault runs a different build; upgrade it under Machines');
  sent.length = 0;
  fireEvent.click(screen.getByTestId('side-away-run'));
  expect(sent).toEqual([{ type: 'host.start', op: 'doctor', args: { name: 'linus-vault' } }]);

  withVault(true, { machine: VAULT, cwd: '/home/ada/svall' });
  expect(screen.queryByTestId('side-away')).toBeNull();
});

test('a placed robot\'s machine line ends in how much of its agent setup is not there, and the card has no section for it', async () => {
  const login = { key: 'oauth:claude:mcp:notion', status: 'warn', detail: 'not logged in', run: 'claude', gap: { name: 'notion', what: 'not logged in' } };
  const was = call.getMockImplementation()!;
  call.mockImplementation((method: string, params?: unknown) => (method === 'machines.setup' ? Promise.resolve({ rows: [login] }) : was(method, params)));
  try {
    withVault(true, { machine: VAULT, cwd: '/home/ada/svall' });
    await act(async () => { render(<Side />); });
    expect(screen.getByTestId('side-machine').parentElement!.textContent).toBe('Runs on linus-vaultAgent setup · 1 missing');
    expect(document.querySelector('[data-section="robot.machine"]')).toBeNull();
    // out of reach, the machine's own check stands alone
    withVault(false, { machine: VAULT, cwd: '/home/ada/svall' });
    expect(screen.queryByTestId('side-setup')).toBeNull();
    expect(screen.getByTestId('side-away-run')).toBeTruthy();
  } finally { call.mockImplementation(was); }
});

test('Check of a far worker this Mac names as it names its home goes by the worker\'s id', () => {
  withVault(false, { machine: VAULT, cwd: '/home/ada/svall' });
  act(() => store.getState().setMachines([
    { id: '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f', name: 'linus-vault', ssh: 'ada@studio', platform: 'linux-x64' },
    { id: VAULT, name: 'linus-vault', ssh: 'ada@vault', platform: 'linux-x64', far: true },
  ]));
  render(<Side />);
  sent.length = 0;
  fireEvent.click(screen.getByTestId('side-away-run'));
  expect(sent).toEqual([{ type: 'host.start', op: 'doctor', args: { name: VAULT } }]);
});

test('Check of a worker this Mac lists as its own goes by its name alone', () => {
  withVault(false, { machine: VAULT, cwd: '/home/ada/svall' });
  act(() => store.getState().setMachines([{ id: VAULT, name: 'linus-vault', ssh: 'ada@vault', platform: 'linux-x64' }]));
  render(<Side />);
  sent.length = 0;
  fireEvent.click(screen.getByTestId('side-away-run'));
  expect(sent).toEqual([{ type: 'host.start', op: 'doctor', args: { name: 'linus-vault' } }]);
  expect(store.getState().host?.args).toEqual({ name: 'linus-vault' });
});

test('a card mounted for a robot the fleet does not list yet shows it once it appears', () => {
  const f = fleet();
  f.machines = { [VAULT]: { name: 'linus-vault', reachable: false, since: 0 } };
  act(() => store.getState().setFleet(f));
  const { container } = render(<SideCard id="c9" />);
  expect(container.innerHTML).toBe('');
  const later = fleet();
  later.machines = f.machines;
  later.robots.c9 = chr('c9', 'i_b', { x: 3, y: 3 }, { name: 'nine', machine: VAULT, cwd: '/home/ada/svall' });
  act(() => store.getState().setFleet(later));
  expect((screen.getByTestId('side-name') as HTMLInputElement).value).toBe('nine');
  expect(screen.getByTestId('side-away').textContent).toBe('linus-vault is not reachable');
  expect(screen.getByTestId('side-away-run').textContent).toBe('Check linus-vault');
});

test('a placed robot that landed on mission control can still move back to this Mac', () => {
  withVault(true, { machine: VAULT, islandId: 'home' });
  render(<Side />);
  expect(moves()).toEqual(['Move to this Mac…']);
});

test('a robot on a worker the fleet no longer lists goes by the machine\'s id', () => {
  withVault(true, { machine: '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' as MachineId });
  render(<Side />);
  expect(screen.getByTestId('side-machine').textContent).toBe('Runs on 0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f');
  expect(screen.getByTestId('side-cwd').getAttribute('data-tip')).toBe('Copy 0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f:/tmp');
});

test('a placed robot that is moving asks nothing of its machine and shows no section for it', async () => {
  withVault(true, { machine: VAULT, moving: { id: 'mv_0123456789', to: 'aaaaaaaa-0000-4000-8000-000000000000' as MachineId, phase: 'bundle' } });
  await act(async () => { render(<Side />); });
  expect(calls().some(([m]) => m === 'machines.setup')).toBe(false);
  expect(screen.queryByTestId('side-setup')).toBeNull();
});

test('mission control and a robot already moving offer no move', () => {
  withVault(true, { islandId: 'home' });
  render(<Side />);
  expect(moves()).toEqual([]);
  withVault(true, { moving: { id: 'mv_0123456789', to: VAULT, phase: 'bundle' } });
  expect(moves()).toEqual([]);
});

test('a window standing in for its home offers its move disabled, saying why, as only the home runs one; following it, it does', () => {
  const ME = 'aaaaaaaa-0000-4000-8000-000000000000' as MachineId;
  const HOME = 'bbbbbbbb-0000-4000-8000-000000000000' as MachineId;
  const f = store.getState().fleet;
  act(() => {
    store.getState().setFleet({ ...f, machines: { [ME]: { name: 'ada-mac', reachable: true, since: 0 } }, robots: { ...f.robots, c0: { ...f.robots.c0, machine: ME } } });
    store.getState().setVia({ machine: ME, home: HOME, name: 'studio', online: true });
  });
  render(<Side />);
  expect(moves()).toEqual(['Move to studio…']);
  expect([disabled(row('move-home')), why(row('move-home'))]).toEqual([false, undefined]);
  shut();
  act(() => store.getState().setVia({ machine: ME, home: HOME, name: 'studio' }));
  expect(moves()).toEqual(['Move to studio…']);
  expect([disabled(row('move-home')), why(row('move-home'))]).toEqual([true, 'studio is not reachable']);
});

test('a robot on a home the window cannot reach keeps its moves, held back and saying why', () => {
  const ME = 'aaaaaaaa-0000-4000-8000-000000000000' as MachineId;
  const HOME = 'bbbbbbbb-0000-4000-8000-000000000000' as MachineId;
  const f = store.getState().fleet;
  act(() => {
    store.getState().setFleet({ ...f, machines: { [ME]: { name: 'ada-mac', reachable: true, since: 0 } } });
    store.getState().setVia({ machine: ME, home: HOME, name: 'studio' });
  });
  render(<Side />);
  expect(moves()).toEqual(['Move to this Mac…']);
  expect([disabled(row(`move-${ME}`)), why(row(`move-${ME}`))]).toEqual([true, 'c0 runs on studio, which is not reachable; you can change it once it answers.']);
  pick(`move-${ME}`);
  expect(store.getState().moveSheet).toBeUndefined();
});

test('the summary counts far robots as not reachable in a window standing in for its home', () => {
  act(() => store.getState().setVia({ machine: 'aaaaaaaa-0000-4000-8000-000000000000' as MachineId, home: 'bbbbbbbb-0000-4000-8000-000000000000' as MachineId, name: 'studio' }));
  render(<FleetSummary />);
  expect(Number(screen.getByTestId('fleet-status-unknown').querySelector('b')?.textContent)).toBe(Object.keys(store.getState().fleet.robots).length);
});

describe('what a robot offers by where it runs', () => {
  const MAC = '11111111-1111-4111-8111-111111111111' as MachineId;
  const STUDIO = '22222222-2222-4222-8222-222222222222' as MachineId;
  const LAPTOP = '33333333-3333-4333-8333-333333333333' as MachineId;
  const onFar = (c0: Partial<Robot>, machines: Record<string, { name: string; reachable: boolean; since: number }> = {}) => {
    const f = fleet();
    f.machines = machines as typeof f.machines;
    Object.assign(f.robots.c0, c0);
    act(() => { store.getState().setFleet(f); store.getState().setVia({ machine: MAC, home: STUDIO, name: 'studio', online: true }); });
  };
  const finder = async () => {
    row('folder');
    bridge.present = true;
    try { await act(async () => { pick('folder'); }); } finally { bridge.present = false; }
  };
  // what the ⋯ menu offers for the robot's folder, or null for nothing
  const folder = () => { const t = row('folder')?.textContent ?? null; shut(); return t; };
  const shownInFinder = () => sent.filter((m) => m.type === 'openFolder' || m.type === 'reveal' || m.type === 'openFile');

  test('on a Mac home a robot here opens in Finder, naming this machine', async () => {
    withVault(true);
    act(() => store.getState().setShell({ home: '/h', log: [], op: false, machine: MAC }));
    await act(async () => { render(<Side />); });
    expect(folder()).toBe('Show in Finder');
    await finder();
    expect(shownInFinder()).toEqual([{ type: 'openFolder', path: '/tmp', machine: MAC }]);
    expect(screen.queryByTestId('side-machine')).toBeNull();
  });

  test('on a far home a robot on the home says where it runs and offers a terminal there, not Finder', async () => {
    onFar({ cwd: '/home/linus/app' });
    await act(async () => { render(<Side />); });
    expect(screen.getByTestId('side-machine').textContent).toBe('Runs on studio');
    expect(folder()).toBe('Terminal on studio');
    await finder();
    expect(shownInFinder()).toEqual([]);
    expect(store.getState().hostMachine).toBe('studio');
    expect(store.getState().hostTerminal).toEqual({ run: "cd '/home/linus/app'" });
  });

  test('on a far home a robot on this Mac keeps Finder, whatever machine id it names', async () => {
    onFar({ machine: MAC, cwd: '/Users/ada/app' });
    await act(async () => { render(<Side />); });
    expect(folder()).toBe('Show in Finder');
    await finder();
    expect(shownInFinder()).toEqual([{ type: 'openFolder', path: '/Users/ada/app', machine: MAC }]);
  });

  test('another Mac, which this one has no ssh to, offers no terminal once the registry says so', async () => {
    onFar({ machine: LAPTOP }, { [LAPTOP]: { name: 'ada-laptop', reachable: true, since: 0 } });
    await act(async () => { render(<Side />); });
    expect(sent).toContainEqual({ type: 'host.list' });
    expect(folder()).toBe('Terminal on ada-laptop');
    act(() => store.getState().setMachines([{ name: 'studio', id: STUDIO, ssh: 'linus@studio', platform: 'linux' }, { name: 'ada-laptop', id: LAPTOP, platform: 'darwin' }]));
    expect(folder()).toBeNull();
    expect(screen.getByTestId('side-machine').textContent).toBe('Runs on ada-laptop');
  });

  test('a path in the context of a robot elsewhere opens a terminal there, and one here is shown in Finder', async () => {
    const pill = (ref: string, kind: 'file' | 'folder') => ({ kind, ref, label: '', source: 'manual' as const });
    onFar({ context: [pill('/home/linus/app/a.md', 'file')] });
    const { unmount } = await act(async () => render(<Side />));
    bridge.present = true;
    try { await act(async () => { fireEvent.click(screen.getByText('a.md')); }); } finally { bridge.present = false; }
    expect(shownInFinder()).toEqual([]);
    expect(store.getState().hostTerminal).toEqual({ run: "cd '/home/linus/app'" });
    act(() => store.getState().closeHostTerminal());
    unmount();

    onFar({ machine: MAC, context: [pill('/Users/ada/app', 'folder')] });
    await act(async () => { render(<Side />); });
    bridge.present = true;
    try { await act(async () => { fireEvent.click(screen.getByText('app')); }); } finally { bridge.present = false; }
    expect(shownInFinder()).toEqual([{ type: 'openFolder', path: '/Users/ada/app', machine: MAC }]);
  });

  test('cdLine quotes a folder for the far shell', () => {
    expect(cdLine("/home/o'brien/a b")).toBe("cd '/home/o'\\''brien/a b'");
  });

  const pill = (kind: 'file' | 'folder', ref: string) => ({ kind, ref, label: '', source: 'manual' as const });
  const follow = async (item: ReturnType<typeof pill>, robot?: string) => {
    bridge.present = true;
    try { act(() => followLink(item, robot, { x: 0, y: 0 })); } finally { bridge.present = false; }
  };

  test('on a Mac home a path of a robot here, or of an island, is shown in Finder, naming this machine', async () => {
    act(() => store.getState().setShell({ home: '/h', log: [], op: false, machine: MAC }));
    await follow(pill('folder', '/Users/ada/app'), 'c0');
    await follow(pill('file', '/Users/ada/a.md'));
    expect(shownInFinder()).toEqual([{ type: 'openFolder', path: '/Users/ada/app', machine: MAC }, { type: 'reveal', path: '/Users/ada/a.md', machine: MAC }]);
    expect(store.getState().hostTerminal).toBeUndefined();
  });

  test('on a far home an island\'s path is the home\'s: a terminal there, and nothing on this Mac', async () => {
    onFar({});
    await follow(pill('folder', '/home/linus/app'));
    expect(shownInFinder()).toEqual([]);
    expect(store.getState().hostMachine).toBe('studio');
    expect(store.getState().hostTerminal).toEqual({ run: "cd '/home/linus/app'" });
  });

  test('a file at the root goes to the root, and a path the far shell must expand is typed nowhere', async () => {
    onFar({});
    await follow(pill('file', '/a.md'));
    expect(store.getState().hostTerminal).toEqual({ run: "cd '/'" });
    act(() => { store.getState().closeHostTerminal(); store.getState().toggleHost(false); });
    await follow(pill('folder', '~/app'));
    expect(store.getState().hostTerminal).toEqual({});
  });

  test('a path\'s machine a failed list cannot speak for opens its terminal; one missing from a good list is said, and the list asked for again', async () => {
    onFar({ machine: LAPTOP }, { [LAPTOP]: { name: 'added', reachable: true, since: 0 } });
    act(() => store.getState().setMachines([], 'svall host list exited with code 1'));
    await follow(pill('folder', '/home/linus/app'), 'c0');
    expect(store.getState().hostTerminal).toEqual({ run: "cd '/home/linus/app'" });
    act(() => { store.getState().closeHostTerminal(); store.getState().toggleHost(false); store.getState().setMachines([]); });
    sent.length = 0;
    await follow(pill('folder', '/home/linus/app'), 'c0');
    expect(store.getState().hostTerminal).toBeUndefined();
    expect(store.getState().toast).toEqual({ text: '/home/linus/app is on added.', tone: 'info' });
    expect(sent).toEqual([{ type: 'host.list' }]);
  });

  test('a list that failed says nothing of a machine: it keeps its terminal', async () => {
    onFar({ machine: LAPTOP }, { [LAPTOP]: { name: 'ada-laptop', reachable: true, since: 0 } });
    act(() => store.getState().setMachines([], 'svall host list exited with code 1'));
    await act(async () => { render(<Side />); });
    expect(folder()).toBe('Terminal on ada-laptop');
  });

  test('a machine missing from the list is asked for once more, and offers its terminal once it is there', async () => {
    onFar({ machine: LAPTOP }, { [LAPTOP]: { name: 'added', reachable: true, since: 0 } });
    act(() => store.getState().setMachines([{ name: 'studio', id: STUDIO, ssh: 'linus@studio', platform: 'linux' }]));
    await act(async () => { render(<Side />); });
    expect(folder()).toBeNull();
    expect(sent.filter((m) => m.type === 'host.list')).toHaveLength(1);
    act(() => store.getState().setMachines([{ name: 'added', id: LAPTOP, ssh: 'linus@added', platform: 'linux' }]));
    expect(folder()).toBe('Terminal on added');
    expect(sent.filter((m) => m.type === 'host.list')).toHaveLength(1);
  });

  test('a path on a machine this Mac has no ssh to is said on a toast', async () => {
    onFar({ machine: LAPTOP, context: [{ kind: 'folder', ref: '/Users/bo/app', label: '', source: 'manual' }] }, { [LAPTOP]: { name: 'ada-laptop', reachable: true, since: 0 } });
    act(() => store.getState().setMachines([{ name: 'ada-laptop', id: LAPTOP, platform: 'darwin' }]));
    await act(async () => { render(<Side />); });
    await act(async () => { fireEvent.click(screen.getByText('app')); });
    expect(store.getState().toast).toEqual({ text: '/Users/bo/app is on ada-laptop.', tone: 'info' });
    expect(store.getState().hostTerminal).toBeUndefined();
  });
});

test('the robot card ends in one row, Open terminal, Resources and ⋯, whose menu lists the rest with Delete last and alone', async () => {
  const f = store.getState().fleet;
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, agent: { kind: 'codex', sessionId: 's', status: 'idle', lastActivityAt: 0, transcriptPath: '/log' } } } }));
  render(<Side />);
  expect(foot()).toEqual(['Open terminal', 'Resources', '']);
  expect(screen.getByTestId('side-more').getAttribute('aria-label')).toBe(`More actions for ${f.robots.c0!.name}`);
  row('delete');
  const menu = screen.getByTestId('context-menu');
  expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(
    ['Move to island', 'Move to column', 'Move down', 'Hand over to a fresh conversation', 'Show in Finder', 'Rename', 'Star', 'Archive…', 'Delete…']);
  // a rule above the step, the folder, Rename, Archive and Delete
  expect([...menu.querySelectorAll('[role="separator"]')].map((el) => el.nextElementSibling?.getAttribute('data-testid')))
    .toEqual(['menu-step-on', 'menu-folder', 'menu-rename', 'menu-archive', 'menu-delete']);
  pick('rename');
  await act(async () => { await new Promise((r) => requestAnimationFrame(r)); });
  expect(document.activeElement).toBe(screen.getByTestId('side-name'));
});

test('the island card ends in New robot, Resources and ⋯, whose Delete says what to do first while the island has a crew', () => {
  store.getState().selectIsland('i_b');
  render(<IslandSide />);
  expect(foot()).toEqual(['New robot', 'Resources', '']);
  expect(row('delete', 'side-island-more')!.firstElementChild!.firstChild!.textContent).toBe('Delete…');
  expect(disabled(row('delete', 'side-island-more'))).toBe(true);
  expect(why(row('delete', 'side-island-more'))).toMatch(/^Move or delete its \d robots? first$/);
});

test('the fleet summary lists the robots that want you with why, ends in New robot, New island and ⋯, and its states select a robot', () => {
  const f = store.getState().fleet;
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, unread: true, asks: { next: 3, open: [{ n: 1, label: 'a', text: 'a', at: 1 }, { n: 2, label: 'b', text: 'b', at: 1 }], settled: [] } } } }));
  render(<><FleetSummary /><ContextMenu /></>);
  expect(foot()).toEqual(['New robot', 'New island', '']);
  expect(screen.getByTestId('fleet-needs-title').textContent).toBe('1 robot needs you');
  expect(screen.getByTestId('fleet-need-c0').textContent).toBe(`${f.robots.c0!.name}finished a turn · 2 open questions`);
  fireEvent.click(screen.getByTestId('fleet-need-c0'));
  expect(store.getState().selectedId).toBe('c0');
  act(() => store.getState().select(undefined));
  const counted = [...document.querySelectorAll<HTMLButtonElement>('[data-testid^="fleet-status-"]')].find((b) => !b.disabled)!;
  fireEvent.click(counted);
  expect(store.getState().selectedId).toBeDefined();
  fireEvent.click(screen.getByTestId('fleet-new-robot'));
  expect(store.getState().namingRobot).toBe(true);
  fireEvent.click(screen.getByTestId('fleet-more'));
  expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Arrange islands', 'Ask mission control…', 'Open archive', 'Machines…', 'Open fleet…']);
});

test('the state reads under the name with how long ago, a PR in review and open asks, and a blocked robot says why', () => {
  const f = store.getState().fleet;
  const pr = { kind: 'pr' as const, ref: 'https://github.com/o/r/pull/41', label: '#41', source: 'auto' as const, prState: 'open' as const };
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, context: [pr],
    agent: { kind: 'claude', sessionId: 's', status: 'blocked', lastActivityAt: Date.now() - 5 * 60_000 },
    asks: { open: [{ id: 'a1', text: 'which?', at: 0 }, { id: 'a2', text: 'and?', at: 0 }] } as never } } }));
  render(<Side />);
  const line = screen.getByTestId('side-status');
  expect(line.querySelector('.side-state')!.textContent).toBe('Needs you');
  expect(screen.getByTestId('set-info-robot-note').getAttribute('aria-label')).toBe('About Note');
  expect(line.querySelector('.side-ago')!.textContent).toBe('5m ago');
  expect(screen.getByTestId('side-pr').textContent).toBe('PR #41 in review');
  expect(screen.getByTestId('side-asks').textContent).toBe('2 questions');
  expect(screen.getByTestId('side-hint').textContent).toBe('Answer it in its terminal');
  // the name, then the state, as the card is read
  expect(screen.getByTestId('side-name').compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('Details names the column, moves the robot to another, and holds the Leader switch', () => {
  const f = store.getState().fleet;
  const [first, second] = f.columns;
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, column: second!.id, columnSource: 'manual' } } }));
  render(<Side />);
  const column = screen.getByTestId('side-column') as HTMLSelectElement;
  expect(column.value).toBe(second!.id);
  expect(screen.getByTestId('side-hand').textContent).toBe('by hand');
  fireEvent.change(column, { target: { value: first!.id } });
  expect(calls()).toContainEqual(['robot.place', { id: 'c0', columnId: first!.id }]);
  expect(screen.getByRole('switch', { name: 'Leader' }).closest('[data-section="robot.details"]')).toBeTruthy();
});

test('the robots a leader started list the one that needs the user first', () => {
  const f = store.getState().fleet;
  const agent = (status: 'working' | 'blocked') => ({ kind: 'claude' as const, sessionId: 's', status, lastActivityAt: 0 });
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots,
    c1: { ...f.robots.c1!, startedBy: 'c0', agent: agent('working') }, c2: { ...f.robots.c2!, startedBy: 'c0', agent: agent('blocked') } } }));
  render(<Side />);
  expect([...screen.getByTestId('side-started').querySelectorAll('.row b')].map((b) => b.textContent)).toEqual(['c2', 'c1']);
});

test('a stopped handover stays in sight while its machine is out of reach, and is finished only once it answers', async () => {
  const agent = { kind: 'claude' as const, sessionId: 'new', status: 'idle' as const, lastActivityAt: 0 };
  const stopped = { machine: VAULT, cwd: '/home/ada/svall', agent, handoverError: 'Interrupted',
    handover: { phase: 'starting' as const, from: 'old', at: 1, note: 'carry on', original: { cwd: '/home/ada/svall', unread: false, agent } } };
  withVault(false, stopped);
  render(<Side />);
  expect(screen.getByTestId('side-handover-state').textContent).toBe('Handover stoppedlinus-vault is not reachableFinish handover');
  const finish = () => screen.getByTestId('side-handover');
  const held = () => finish().getAttribute('aria-disabled') === 'true';
  expect(held()).toBe(true);
  fireEvent.click(finish());
  expect(calls().some(([m]) => m === 'robot.handover')).toBe(false);
  expect(store.getState().toast).toEqual({ text: 'linus-vault is not reachable', tone: 'info' });
  withVault(true, { ...stopped, moving: { id: 'mv_0123456789', to: VAULT, phase: 'bundle' } });
  expect([held(), screen.getByTestId('side-handover-held').textContent]).toEqual([true, 'Wait for the move to finish']);
  withVault(true, stopped);
  expect(held()).toBe(false);
  expect(screen.queryByTestId('side-handover-held')).toBeNull();
  await act(async () => { fireEvent.click(finish()); });
  expect(call).toHaveBeenCalledWith('robot.handover', { id: 'c0', recover: true });
});

test('the island\'s Resources open the same repository from its card and from its menu, the one most of its crew stand in on their machine', () => {
  const f = fleet();
  for (const k of Object.keys(f.robots)) delete f.robots[k];
  f.robots.a = chr('a', 'i_b', { x: 1, y: 1 }, { cwd: '/w/alpha' });
  f.robots.b = chr('b', 'i_b', { x: 2, y: 1 }, { cwd: '/w/beta', machine: VAULT });
  f.robots.c = chr('c', 'i_b', { x: 3, y: 1 }, { cwd: '/w/beta', machine: VAULT });
  f.machines = { [VAULT]: { name: 'linus-vault', reachable: true, since: 0 } };
  const repo = (rootId: string, root: string): ResourceSource => ({ rootId, root, name: root, tier: 'repo', islandIds: [], robotIds: [], groups: [] });
  act(() => { store.getState().setFleet(f); store.getState().setResources([repo('r:/w/alpha', '/w/alpha'), repo('r:/w/beta', '/w/beta'), repo(farRootId(VAULT, '/w/beta'), '/w/beta')]); store.getState().selectIsland('i_b'); });
  render(<IslandSide />);
  fireEvent.click(screen.getByTestId('side-island-resources'));
  const fromCard = store.getState().resourcesWhere;
  act(() => store.getState().toggleResources(false));
  act(() => { islandMenuAt('i_b'); });
  fireEvent.click(screen.getByTestId('menu-resources'));
  expect([fromCard, store.getState().resourcesWhere]).toEqual([farRootId(VAULT, '/w/beta'), farRootId(VAULT, '/w/beta')]);
});

test('Archive from the card\'s ⋯ asks in its dialog and archives, and waits with its reason in the row while work is under way', () => {
  const f = store.getState().fleet;
  const agent = (status: 'idle' | 'working') => ({ kind: 'codex' as const, sessionId: 's', status, lastActivityAt: 0, transcriptPath: '/log' });
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, agent: agent('working') } } }));
  render(<><Side /><ConfirmArchive /></>);
  expect(disabled(row('archive'))).toBe(true);
  expect(why(row('archive'))).toBeTruthy();
  shut();
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, agent: agent('idle') } } }));
  pick('archive');
  fireEvent.click(screen.getByTestId('confirm-archive-archive'));
  expect(calls()).toContainEqual(['robot.archive', { id: 'c0' }]);
});

test('the time on the state line is the terminal\'s that gives the state, said when that is the second one', () => {
  const f = store.getState().fleet;
  const agent = (status: 'idle' | 'blocked', mins: number) => ({ kind: 'claude' as const, sessionId: 's', status, lastActivityAt: Date.now() - mins * 60_000 });
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, agent: agent('idle', 1), tmux: { windowId: '@1', paneId: '%1' },
    second: { cwd: '/tmp', unread: false, agent: agent('blocked', 7), tmux: { windowId: '@2', paneId: '%2' } } } } }));
  render(<Side />);
  expect(screen.getByTestId('side-status').querySelector('.side-state')!.textContent).toBe('Needs you');
  expect(screen.getByTestId('side-status').querySelector('.side-ago')!.textContent).toBe('7m ago · second terminal');
});

test('the state line says asleep only while both terminals sleep, never beside a live second one', () => {
  const f = store.getState().fleet;
  const agent = (status: 'idle' | 'blocked') => ({ kind: 'claude' as const, sessionId: 's', status, lastActivityAt: Date.now() });
  const word = () => screen.getByTestId('side-status').querySelector('.side-state')!.textContent;
  const set = (second?: object) => act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, agent: agent('idle'), tmux: undefined, second: second as never } } }));
  set();
  render(<Side />);
  expect(word()).toBe('Idle · asleep');
  set({ cwd: '/tmp', unread: false, agent: agent('idle') });
  expect(word()).toBe('Idle · asleep');
  set({ cwd: '/tmp', unread: false, agent: agent('idle'), tmux: { windowId: '@2', paneId: '%2' } });
  expect(word()).toBe('Idle');
  set({ cwd: '/tmp', unread: false, agent: agent('blocked'), tmux: { windowId: '@2', paneId: '%2' } });
  expect(word()).toBe('Needs you');
});

test('a finished turn not yet read says so under the name', () => {
  const f = store.getState().fleet;
  act(() => store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, unread: true, agent: { kind: 'claude', sessionId: 's', status: 'done', lastActivityAt: 0 } } } }));
  render(<Side />);
  expect(screen.getByTestId('side-hint').textContent).toBe('Finished a turn you have not read');
});

test('the pickers carry their whole value in a tip, and the machine check its whole name for a screen reader', () => {
  withVault(false, { machine: VAULT, cwd: '/home/ada/svall' });
  render(<Side />);
  const f = store.getState().fleet;
  expect((screen.getByTestId('side-island') as HTMLSelectElement).title).toBe(f.islands[f.robots.c0!.islandId]!.name);
  expect((screen.getByTestId('side-column') as HTMLSelectElement).title).toBe(f.columns[0]!.name);
  expect(screen.getByTestId('side-away-run').getAttribute('aria-label')).toBe('Check linus-vault');
});

const SESSION = '01a0cd02-8ea0-75c1-89b3-89718ecbd91f';
const awake = (status: 'idle' | 'working' | 'blocked') => ({ kind: 'claude' as const, sessionId: SESSION, status, lastActivityAt: 0, transcriptPath: '/log' });
const setC0 = (patch: Partial<Robot>) => act(() => { const f = store.getState().fleet; store.getState().setFleet({ ...f, robots: { ...f.robots, c0: { ...f.robots.c0!, ...patch } } }); });
const sleeps = () => call.mock.calls.filter(([m]) => m === 'robot.sleep');

test('Sleep reads the robot at the press: one that started work, or waits in its second terminal, since the menu opened asks first', () => {
  setC0({ agent: awake('idle') });
  render(<Side />);
  row('sleep');
  setC0({ agent: awake('working') });
  pick('sleep');
  expect([store.getState().sleepingRobot, sleeps()]).toEqual(['c0', []]);
  act(() => store.getState().setSleepingRobot(undefined));
  setC0({ agent: awake('idle') });
  row('sleep');
  setC0({ second: { cwd: '/tmp', unread: false, agent: awake('blocked'), tmux: { windowId: '@2', paneId: '%2' } } });
  pick('sleep');
  expect([store.getState().sleepingRobot, sleeps()]).toEqual(['c0', []]);
  act(() => store.getState().setSleepingRobot(undefined));
  setC0({ second: undefined, agent: awake('idle') });
  pick('sleep');
  expect(sleeps()).toEqual([['robot.sleep', { id: 'c0' }]]);
});

test('Sleep is offered only for a session that can resume, and stands greyed with why for a machine out of reach', () => {
  setC0({ agent: { ...awake('idle'), transcriptPath: undefined } });
  render(<Side />);
  expect(row('sleep')).toBeNull();
  shut();
  withVault(false, { machine: VAULT, agent: awake('idle') });
  expect(disabled(row('sleep'))).toBe(true);
  expect(why(row('sleep'))).toMatch(/linus-vault/);
});

test('the palette sleeps the selected robot by its state at the press, as the menu does', () => {
  setC0({ agent: awake('idle') });
  act(() => store.getState().select('c0'));
  act(() => store.getState().setPalette(true));
  render(<CommandPalette />);
  fireEvent.change(screen.getByTestId('palette-query'), { target: { value: 'robot sleep' } });
  setC0({ agent: awake('working') });
  fireEvent.keyDown(screen.getByTestId('palette-query'), { key: 'Enter' });
  expect([store.getState().sleepingRobot, sleeps()]).toEqual(['c0', []]);
});

const sample = (row: { sleepable: boolean; shellOnly: boolean }, machine: string = VAULT) => {
  const use = { cpu: 0, mem: 0, procs: 1 };
  return { machines: [{ machine, load: { at: 0, cores: 8, total: use, app: use, robots: { c0: { ...use, ...row } } } }] };
};
const NOT_SLEEPABLE = "Its agent is not running or its conversation can't be resumed, so it can't sleep";

test.each([['an agent that cannot resume', { sleepable: false, shellOnly: false }], ['a shell', { sleepable: true, shellOnly: true }]])(
  'where the Load reading says %s, Sleep stands greyed with why in the menu, is left out of the palette, and a press already made says why',
  (_, reading) => {
    withVault(true, { machine: VAULT, agent: awake('idle') });
    render(<Side />);
    row('sleep');
    act(() => store.getState().setLoadSample(sample(reading) as never));
    pick('sleep');
    expect([store.getState().toast, store.getState().sleepingRobot, sleeps()]).toEqual([{ text: NOT_SLEEPABLE, tone: 'info' }, undefined, []]);
    expect([disabled(row('sleep')), why(row('sleep'))]).toEqual([true, NOT_SLEEPABLE]);
    shut();
    act(() => store.getState().select('c0'));
    act(() => store.getState().setPalette(true));
    render(<CommandPalette />);
    fireEvent.change(screen.getByTestId('palette-query'), { target: { value: 'robot sleep' } });
    expect(screen.queryAllByTestId('palette-row')).toEqual([]);
  });

test('a reading from the machine a robot has left does not grey its Sleep', () => {
  const LAPTOP = '33333333-3333-4333-8333-333333333333';
  withVault(true, { machine: VAULT, agent: awake('idle') });
  act(() => store.getState().setLoadSample(sample({ sleepable: false, shellOnly: false }, LAPTOP) as never));
  render(<Side />);
  expect(disabled(row('sleep'))).toBe(false);
  pick('sleep');
  expect(sleeps()).toEqual([['robot.sleep', { id: 'c0' }]]);
});

test('without a Load reading Sleep is offered, and a sleep the machine refuses says why as information, no dialog left open', async () => {
  const { ApiError } = await import('../../src/api.js');
  const refusal = "c0 can't be put to sleep: its agent is not running or its conversation can't resume";
  call.mockImplementation((m: string) => (m === 'robot.sleep' ? Promise.reject(new ApiError('invalid', refusal)) : Promise.resolve({})));
  try {
    setC0({ agent: awake('working') });
    render(<><Side /><ConfirmSleep /></>);
    pick('sleep');
    await act(async () => { fireEvent.click(screen.getByTestId('confirm-sleep-sleep')); });
    expect([store.getState().sleepingRobot, screen.queryByTestId('confirm-sleep')]).toEqual([undefined, null]);
    expect(store.getState().toast).toEqual({ text: refusal, tone: 'info' });
  } finally {
    call.mockImplementation(() => Promise.resolve({}));
  }
});

test('a robot picked in the palette or on the fleet card moves an open card to it, and leaves a closed one closed', () => {
  act(() => store.getState().focus('c0'));
  act(() => store.getState().setPalette(true));
  const { unmount } = render(<CommandPalette />);
  fireEvent.change(screen.getByTestId('palette-query'), { target: { value: 'c1' } });
  fireEvent.keyDown(screen.getByTestId('palette-query'), { key: 'Enter' });
  expect([store.getState().selectedId, store.getState().card]).toEqual(['c1', 'c1']);
  unmount();
  setC0({ unread: true });
  render(<FleetSummary />);
  fireEvent.click(screen.getByTestId('fleet-need-c0'));
  expect([store.getState().selectedId, store.getState().card]).toEqual(['c0', 'c0']);
  act(() => store.getState().closeCard());
  act(() => store.getState().select('c1'));
  fireEvent.click(screen.getByTestId('fleet-need-c0'));
  expect([store.getState().selectedId, store.getState().card]).toEqual(['c0', undefined]);
});

test.each([
  ['a move of the home', () => store.getState().setHomeMove({ id: 'hm_0123456789', to: VAULT, name: 'gpu-box', asks: true } as never), 'Read-only while the fleet moves to gpu-box.'],
  ['a copy cut off from its home', () => store.getState().setVia({ machine: '11111111-1111-4111-8111-111111111111' as MachineId, home: '22222222-2222-4222-8222-222222222222' as MachineId, name: 'studio' }), 'Read-only until it answers.'],
])('while %s, an island\'s menu and the sidebar change nothing and say why', (_, freeze, line) => {
  act(freeze);
  act(() => store.getState().selectIsland('i_e'));
  render(<><IslandSide /><Sidebar /></>);
  for (const key of ['rename', 'collapse', 'step-back', 'delete']) { expect([disabled(row(key, 'side-island-more')), why(row(key, 'side-island-more'))]).toEqual([true, line]); }
  shut();
  fireEvent.click(screen.getByTestId('sb-island-toggle-i_e'));
  expect(store.getState().toast).toEqual({ text: line, tone: 'info' });
  expect(call.mock.calls.filter(([m]) => /^island\./.test(m))).toEqual([]);
});
