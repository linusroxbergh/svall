// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { emptyState, type MachineId } from '@svall/protocol';
import { ApiError } from '../../src/api.js';
import type { Via } from '../../src/placement.js';
import { call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { CreationDialog } = await import('../../src/CreationDialog.js');
const { newIsland, newRobotOn } = await import('../../src/actions.js');
const { deps } = await import('../../src/boot.js');

const MAC = '11111111-1111-4111-8111-111111111111' as MachineId;
const STUDIO = '22222222-2222-4222-8222-222222222222' as MachineId;
const far: Via = { machine: MAC, home: STUDIO, name: 'studio', online: true };
const apart: Via = { machine: MAC, home: STUDIO, name: 'studio' };

const DEFAULTS = { cwd: '/home/linus', home: '/home/linus/.svall/home' };
type Folders = { path: string; clone: boolean; remote?: string; from?: MachineId }[];
const FOLDERS: Folders = [{ path: '/home/linus/app', clone: true }, { path: '/home/linus/notes', clone: false }];

// a daemon that answers the list, and refuses or takes the start as `create` says
function answers(machine: MachineId, folders: Folders, create: (p: { cwd: string }) => Promise<unknown> = () => Promise.resolve({ id: 'c_new' }), start?: string) {
  call.mockImplementation(((m: string, p: { cwd: string }) => {
    if (m === 'workspace.clones') return Promise.resolve({ machine, folders, defaults: DEFAULTS, ...(start && { start }) });
    return m === 'robot.create' ? create(p) : Promise.resolve({});
  }) as never);
}
const creates = () => call.mock.calls.filter(([m]) => m === 'robot.create').map(([, p]) => p as { cwd: string });
const asked = () => call.mock.calls.filter(([m]) => m === 'workspace.clones').length;

async function open(via?: Via) {
  act(() => { store.getState().setVia(via); store.getState().setNamingRobot(true); });
  await act(async () => { render(<CreationDialog />); });
}
// the list opens under the folder the dialog stands on
const openList = () => { const at = screen.queryByTestId('new-robot-at'); if (at?.getAttribute('aria-expanded') === 'false') fireEvent.click(at); };
const shown = () => { openList(); return [...document.querySelectorAll('[data-testid="new-robot-folders"] [role="option"]:not([data-testid="new-robot-other"])')].map((b) => b.textContent); };
const folder = () => screen.getByTestId<HTMLInputElement>('new-robot-folder');
// the listed folder the dialog stands on, none while the field holds the folder
const picked = () => screen.queryByTestId('new-robot-at')?.getAttribute('data-tip') ?? undefined;
const pick = (path: string) => { openList(); fireEvent.click(screen.getByTestId(`new-robot-pick-${path}`)); };
const typeOther = () => { openList(); fireEvent.click(screen.getByTestId('new-robot-other')); };
const create = async () => { await act(async () => { fireEvent.click(screen.getByTestId('new-robot-create')); }); };

beforeEach(() => {
  call.mockReset();
  freshStore();
  act(() => store.getState().selectIsland('i_b'));
});

test('a new island asks for this Mac’s folders even with no workers and keeps the requested map position', async () => {
  call.mockImplementation((m) => Promise.resolve(m === 'workspace.clones'
    ? { machine: MAC, folders: FOLDERS, defaults: DEFAULTS } : { id: 'i_new' }));
  newIsland(deps(), { x: 20, y: 10 });
  await act(async () => { render(<CreationDialog />); });
  expect(call.mock.calls).toEqual([['workspace.clones', {}]]);
  expect(screen.queryByTestId('new-robot-more')).toBeNull();
  expect(screen.getByTestId('new-island-name')).toBe(document.activeElement);
  fireEvent.click(screen.getByTestId('new-island-at'));
  fireEvent.click(screen.getByTestId('new-island-other'));
  const path = screen.getByLabelText('Folder');
  expect(screen.getByTestId('new-island-create').hasAttribute('disabled')).toBe(true);
  fireEvent.change(path, { target: { value: '  ~/code/docs  ' } });
  await act(async () => { fireEvent.keyDown(path, { key: 'Enter' }); });
  expect(call.mock.calls.slice(1)).toEqual([['island.create', { name: 'Island 4', position: { x: 17, y: 8 }, folder: '~/code/docs' }]]);
  expect(store.getState()).toMatchObject({ selectedIslandId: 'i_new', namingIsland: undefined });
});

test('an island made in a window this Mac serves prefers this Mac, whose folders it lists', async () => {
  answers(MAC, [{ path: '/Users/ada/app', clone: true }]);
  act(() => store.getState().setVia({ ...far, served: true }));
  newIsland(deps());
  await act(async () => { render(<CreationDialog />); });
  expect(screen.getByTestId('new-island-where').textContent).toBe('folder on this Mac');
  await act(async () => { fireEvent.click(screen.getByTestId('new-island-create')); });
  expect(call).toHaveBeenCalledWith('island.create', { name: 'Island 4', folder: '/Users/ada/app', machine: MAC });
});

test('an island keeps the fleet\'s default folder as its own only once it is picked', async () => {
  answers(STUDIO, [...FOLDERS, { path: DEFAULTS.cwd, clone: false }]);
  act(() => store.getState().setVia(far));
  newIsland(deps());
  await act(async () => { render(<CreationDialog />); });
  await act(async () => { fireEvent.click(screen.getByTestId('new-island-create')); });
  expect(call).toHaveBeenLastCalledWith('island.create', { name: 'Island 4' });
  act(() => newIsland(deps()));
  await act(async () => {});
  fireEvent.click(screen.getByTestId('new-island-at'));
  fireEvent.click(screen.getByTestId(`new-island-pick-${DEFAULTS.cwd}`));
  await act(async () => { fireEvent.click(screen.getByTestId('new-island-create')); });
  expect(call).toHaveBeenLastCalledWith('island.create', { name: 'Island 4', folder: DEFAULTS.cwd });
});

test('an island cancelled while its folders load creates nothing', async () => {
  let answer!: (r: unknown) => void;
  call.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  newIsland(deps());
  render(<CreationDialog />);
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });
  fireEvent.click(screen.getByText('Cancel'));
  await act(async () => { answer({ machine: MAC, folders: FOLDERS, defaults: DEFAULTS }); });
  expect(call.mock.calls).toEqual([['workspace.clones', {}]]);
  expect(store.getState().selectedIslandId).toBe('i_b');
});

test('on a Mac home the dialog has no folder field, asks for no list, and starts as ever', async () => {
  answers(MAC, FOLDERS);
  await open();
  expect(screen.queryByTestId('new-robot-folder')).toBeNull();
  expect(screen.queryByTestId('new-robot-where')).toBeNull();
  expect(asked()).toBe(0);
  await create();
  expect(creates()).toEqual([expect.objectContaining({ islandId: 'i_b', cwd: '/tmp' })]);
  expect(screen.queryByTestId('new-robot')).toBeNull();
  expect(store.getState()).toMatchObject({ focusedId: 'c_new', selectedId: 'c_new', card: 'c_new', sideCardOpen: true });
});

test('on a Mac home a folder gone gives way to the fleet\'s default, as ever', async () => {
  call.mockImplementation(((m: string, p: { cwd: string }) => (m === 'robot.create' && p.cwd === '/tmp'
    ? Promise.reject(new ApiError('not_a_folder', 'cwd /tmp is not a directory')) : Promise.resolve({ id: 'c_new' }))) as never);
  act(() => { const f = store.getState().fleet; store.getState().setFleet({ ...f, newRobotStart: 'shell' }); });
  await open();
  await create();
  expect(creates().map((p) => p.cwd)).toEqual(['/tmp', store.getState().fleet.defaultCwd]);
  expect(store.getState().namingRobot).toBe(false);
});

test('the + beside an island whose robot works on this Mac opens the dialog, and the robot starts on that island, in its column', async () => {
  answers(STUDIO, FOLDERS);
  const f = store.getState().fleet;
  act(() => { store.getState().select('c0'); store.getState().setVia(far); store.getState().setFleet({ ...f, robots: { c3: { ...f.robots.c0, id: 'c3', islandId: 'i_e', machine: MAC, cwd: '/Users/ada/x' } } }); });
  await act(async () => { await newRobotOn(deps(), 'i_e', 'k_review'); render(<CreationDialog />); });
  expect(creates()).toEqual([]);
  expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on studio');
  pick('/home/linus/notes');
  await create();
  expect(creates()).toEqual([expect.objectContaining({ islandId: 'i_e', cwd: '/home/linus/notes' })]);
  expect(call.mock.calls.filter(([m]) => m === 'robot.place').map(([, p]) => p)).toEqual([{ id: 'c_new', columnId: 'k_review' }]);
  expect(store.getState().namingRobot).toBe(false);
});

test('on a far home it lists the home\'s folders and starts in the one chosen, naming no machine', async () => {
  answers(STUDIO, FOLDERS);
  await open(far);
  expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on studio');
  expect(shown()).toEqual(['~/app', '~/notes']);
  pick('/home/linus/notes');
  expect(picked()).toBe('/home/linus/notes');
  // a pick puts the list away, the focus back on the folder
  expect(screen.queryByTestId('new-robot-folders')).toBeNull();
  expect(document.activeElement).toBe(screen.getByTestId('new-robot-at'));
  expect(screen.queryByTestId('new-robot-folder')).toBeNull();
  await create();
  expect(creates()).toHaveLength(1);
  expect(creates()[0]).toEqual({ islandId: 'i_b', cwd: '/home/linus/notes' });
  expect(store.getState().namingRobot).toBe(false);
});

test('on a far home it asks for the island\'s folders, beside the robot it starts by, and stands on the one the home names', async () => {
  answers(STUDIO, FOLDERS, undefined, '/home/linus/notes');
  await open(far);
  expect(call.mock.calls.filter(([m]) => m === 'workspace.clones').map(([, p]) => p)).toEqual([{ islandId: 'i_b', beside: 'c0' }]);
  expect(picked()).toBe('/home/linus/notes');
});

test('a folder only another machine holds says it will be cloned, and the robot starts once the home has cloned it', async () => {
  const x = { path: '/home/linus/x', clone: true, remote: 'git@github.com:a/x.git', from: MAC };
  let cloned: (v: unknown) => void = () => {};
  answers(STUDIO, [x, ...FOLDERS], () => new Promise((r) => { cloned = r; }), x.path);
  await open(far);
  expect(shown()).toEqual(['~/x will clone (first time)', '~/app', '~/notes']);
  expect(picked()).toBe(x.path);
  await create();
  expect(creates()).toEqual([{ islandId: 'i_b', cwd: x.path, remote: x.remote }]);
  expect(screen.getByTestId('new-robot-create').textContent).toBe('Cloning…');
  await act(async () => { cloned({ id: 'c_new' }); });
  expect(store.getState().namingRobot).toBe(false);
});

test('it starts on the folder of the robot beside it when the home has that, else on the first listed', async () => {
  const f = store.getState().fleet;
  act(() => store.getState().setFleet({ ...f, robots: {
    ...f.robots, c0: { ...f.robots.c0, cwd: '/home/linus/notes' }, c1: { ...f.robots.c1, cwd: '/Users/ada/code', machine: MAC },
  } }));
  answers(STUDIO, FOLDERS);
  await open(far);
  expect(picked()).toBe('/home/linus/notes');
});

test('a robot here beside it names no folder on the home, so the first listed stands', async () => {
  const f = store.getState().fleet;
  act(() => store.getState().setFleet({ ...f, robots: { c0: { ...f.robots.c0, cwd: '/Users/ada/code', machine: MAC } } }));
  answers(STUDIO, FOLDERS);
  await open(far);
  expect(picked()).toBe('/home/linus/app');
});

test('a typed path the home refuses is said in the dialog, with the home\'s name, and is not retried anywhere else', async () => {
  answers(STUDIO, FOLDERS, (p) => Promise.reject(new ApiError('not_a_folder', `cwd ${p.cwd} is not a directory`, { kind: p.cwd.endsWith('.txt') ? 'file' : 'missing' })));
  await open(far);
  typeOther();
  fireEvent.change(folder(), { target: { value: ' /home/linus/x ' } });
  await create();
  expect(screen.getByTestId('new-robot-refused').textContent).toBe('No such folder on studio');
  expect(creates().map((p) => p.cwd)).toEqual(['/home/linus/x']);
  expect(store.getState().namingRobot).toBe(true);
  // the same folder would be refused again, so Create waits for another, and Enter in either field asks nothing
  expect([screen.getByTestId('new-robot-create').hasAttribute('disabled'), screen.getByTestId('new-robot-create').dataset.tip]).toEqual([true, 'Choose another folder on studio']);
  fireEvent.keyDown(folder(), { key: 'Enter' });
  fireEvent.keyDown(screen.getByTestId('new-robot-name'), { key: 'Enter' });
  await act(async () => {});
  expect(creates()).toHaveLength(1);
  fireEvent.change(folder(), { target: { value: '/home/linus/app' } });
  expect(screen.queryByTestId('new-robot-refused')).toBeNull();
  expect(screen.getByTestId('new-robot-create').hasAttribute('disabled')).toBe(false);
  fireEvent.change(folder(), { target: { value: '~/fartest-file.txt' } });
  await create();
  expect(screen.getByTestId('new-robot-refused').textContent).toBe('That is a file, not a folder');
});

test('a refusal is of a folder on the machine the list came from, so a list read from another machine clears it', async () => {
  answers(STUDIO, FOLDERS, () => Promise.reject(new ApiError('not_a_folder', 'cwd /home/linus/x is not a directory', { kind: 'missing' })));
  await open(far);
  typeOther();
  fireEvent.change(folder(), { target: { value: '/home/linus/x' } });
  await create();
  expect(screen.getByTestId('new-robot-refused').textContent).toBe('No such folder on studio');
  answers(MAC, [{ path: '/Users/ada/app', clone: true }]);
  await act(async () => { store.getState().setVia(apart); });
  expect(screen.queryByTestId('new-robot-refused')).toBeNull();
  expect(screen.getByTestId('new-robot-create').hasAttribute('disabled')).toBe(false);
});

test('another refusal is the home\'s own words, on the toast', async () => {
  answers(STUDIO, FOLDERS, () => Promise.reject(new ApiError('invalid', 'island i_b is full')));
  await open(far);
  await create();
  expect(store.getState().toast?.text).toBe('island i_b is full');
  expect(screen.queryByTestId('new-robot-refused')).toBeNull();
});

test('with no folder there is nothing to create until one is typed, and the list says why it is empty', async () => {
  answers(STUDIO, []);
  await open(far);
  expect(screen.getByTestId('new-robot-none').textContent).toBe('No clone or robot folder on studio yet.');
  expect(screen.queryByTestId('new-robot-folders')).toBeNull();
  expect(screen.queryByTestId('new-robot-other')).toBeNull();
  expect(screen.getByTestId('new-robot-create').hasAttribute('disabled')).toBe(true);
  expect(screen.getByTestId('new-robot-create').dataset.tip).toBe('Choose a folder on studio');
  fireEvent.keyDown(folder(), { key: 'Enter' });
  await act(async () => {});
  expect(creates()).toEqual([]);
  fireEvent.change(folder(), { target: { value: '/srv/app' } });
  // a path typed says what the empty line said
  expect(screen.queryByTestId('new-robot-none')).toBeNull();
  expect(screen.getByTestId('new-robot-create').dataset.tip).toBeUndefined();
  fireEvent.keyDown(folder(), { key: 'Enter' });
  await act(async () => {});
  expect(creates().map((p) => p.cwd)).toEqual(['/srv/app']);
});

test('in fallback the list is this Mac\'s, its clones alone, and the worker\'s away rule is said in its own words', async () => {
  const outside = '/Users/ada/notes is not inside a clone on ada-mac; start it in one';
  answers(MAC, [{ path: '/Users/ada/app', clone: true }, { path: '/Users/ada/notes', clone: false }], () => Promise.reject(new ApiError('invalid', outside)));
  await open(apart);
  expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on this Mac');
  const away = screen.getByTestId('new-robot-away');
  expect([...away.querySelectorAll('.said > div > span')].map((e) => e.textContent)).toEqual(['studio is not reachable', 'This robot starts on this Mac.']);
  expect(away.querySelector('.said')!.getAttribute('data-mark')).toBe('warn');
  expect(shown()).toEqual(['~/app']);
  typeOther();
  fireEvent.change(folder(), { target: { value: '/Users/ada/notes' } });
  await create();
  expect(store.getState().toast?.text).toBe(outside);
  expect(screen.queryByTestId('new-robot-refused')).toBeNull();
  expect(store.getState().namingRobot).toBe(true);
});

test('in fallback with no clone it says so', async () => {
  answers(MAC, [{ path: '/Users/ada/notes', clone: false }]);
  await open(apart);
  expect(screen.getByTestId('new-robot-none').textContent).toBe('No clone listed here; type a path inside one.');
});

test('a refusal in fallback that names no folder there says this Mac, never the home', async () => {
  answers(MAC, [{ path: '/Users/ada/app', clone: true }], () => Promise.reject(new ApiError('not_a_folder', 'cwd /x is not a directory')));
  await open(apart);
  typeOther();
  fireEvent.change(folder(), { target: { value: '/x' } });
  await create();
  expect(screen.getByTestId('new-robot-refused').textContent).toBe('No such folder on this Mac');
});

test('a window whose home dials it reads the list where the robot would start, and says so', async () => {
  answers(MAC, FOLDERS);
  await open(far);
  expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on this Mac');
});

test('a window that changes source reads the list again, and a folder the user chose stands', async () => {
  answers(STUDIO, FOLDERS);
  await open(far);
  expect(picked()).toBe('/home/linus/app');
  answers(MAC, [{ path: '/Users/ada/app', clone: true }]);
  await act(async () => { store.getState().setVia(apart); });
  expect(asked()).toBe(2);
  expect(shown()).toEqual(['~/app']);
  expect(picked()).toBe('/Users/ada/app');

  typeOther();
  fireEvent.change(folder(), { target: { value: '/Users/ada/typed' } });
  answers(STUDIO, FOLDERS);
  await act(async () => { store.getState().setVia(far); });
  expect(shown()).toEqual(['~/app', '~/notes']);
  expect(folder().value).toBe('/Users/ada/typed');
});

test('a list that cannot be read leaves the field to type in', async () => {
  call.mockImplementation((() => Promise.reject(new Error('svalld connection closed'))) as never);
  await open(far);
  expect(shown()).toEqual([]);
  expect(screen.getByText('studio did not list its folders')).toBeTruthy();
  expect(screen.queryByTestId('new-robot-none')).toBeNull();
  expect(folder().value).toBe('');
});

test('closing it forgets the folder and the list', async () => {
  answers(STUDIO, FOLDERS);
  await open(far);
  typeOther();
  fireEvent.change(folder(), { target: { value: '/typed' } });
  act(() => store.getState().setNamingRobot(false));
  await act(async () => { store.getState().setNamingRobot(true); });
  expect(picked()).toBe('/home/linus/app');
  expect(screen.queryByTestId('new-robot-folder')).toBeNull();
  expect(asked()).toBe(2);
});

describe('where the field starts, on what a new fleet\'s state holds', () => {
  const HELD: Folders = [{ path: '/home/linus/aardvark', clone: true }, { path: DEFAULTS.cwd, clone: false }, { path: DEFAULTS.home, clone: false }];
  const fresh = () => {
    const f = emptyState();
    act(() => { store.getState().setFleet({ ...f, islands: store.getState().fleet.islands }); store.getState().selectIsland(undefined); });
    expect(f.defaultCwd).toBe('~');
    expect(f.home.cwd.startsWith('~/')).toBe(true);
  };

  test('mission control selected: its own folder, as the home spells it', async () => {
    fresh();
    act(() => store.getState().selectIsland('home'));
    answers(STUDIO, HELD);
    await open(far);
    expect(picked()).toBe(DEFAULTS.home);
    await create();
    expect(creates()[0]).toMatchObject({ islandId: 'home', cwd: DEFAULTS.home });
  });

  test('an empty island selected: the fleet\'s default, as the home spells it', async () => {
    fresh();
    act(() => store.getState().selectIsland('i_e'));
    answers(STUDIO, HELD);
    await open(far);
    expect(picked()).toBe(DEFAULTS.cwd);
  });

  test('in fallback a start that is no clone gives way to the first clone listed', async () => {
    fresh();
    act(() => store.getState().selectIsland('i_e'));
    answers(MAC, [{ path: '/Users/ada', clone: false }, { path: '/Users/ada/app', clone: true }]);
    await open(apart);
    expect(picked()).toBe('/Users/ada/app');
  });
});

test('on a Mac home a folder refused with an agent to start is said on the toast, as ever', async () => {
  const words = 'cwd /tmp is not a directory';
  call.mockImplementation(((m: string) => (m === 'robot.create' ? Promise.reject(new ApiError('not_a_folder', words)) : Promise.resolve({}))) as never);
  act(() => { const f = store.getState().fleet; store.getState().setFleet({ ...f, newRobotStart: 'agent' }); });
  await open();
  await create();
  expect(store.getState().toast?.text).toBe(words);
  expect(store.getState().namingRobot).toBe(true);
  expect(screen.queryByTestId('new-robot-refused')).toBeNull();
});

test('an answer from a source it has left is not listed', async () => {
  let answer: (r: unknown) => void = () => {};
  call.mockImplementationOnce((() => new Promise((r) => { answer = r; })) as never);
  await open(far);
  answers(MAC, [{ path: '/Users/ada/app', clone: true }]);
  await act(async () => { store.getState().setVia(apart); });
  await act(async () => { answer({ machine: STUDIO, folders: FOLDERS, defaults: DEFAULTS }); });
  expect(shown()).toEqual(['~/app']);
  expect(picked()).toBe('/Users/ada/app');
});

test('a window that learns its home is elsewhere with the dialog open asks then', async () => {
  answers(MAC, [{ path: '/Users/ada/app', clone: true }]);
  await open();
  expect(asked()).toBe(0);
  await act(async () => { store.getState().setVia(apart); });
  expect(asked()).toBe(1);
  expect(shown()).toEqual(['~/app']);
});

test('the field takes a path as typed', async () => {
  answers(STUDIO, FOLDERS);
  await open(far);
  typeOther();
  expect([folder().getAttribute('autocapitalize'), folder().getAttribute('spellcheck')]).toEqual(['off', 'false']);
});

test('a window its daemon stops serving reads the list again, as the robot now starts on the home', async () => {
  answers(MAC, [{ path: '/Users/ada/app', clone: true }]);
  await open({ ...far, served: true });
  expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on this Mac');
  answers(STUDIO, FOLDERS);
  await act(async () => { store.getState().setVia(far); });
  expect(asked()).toBe(2);
  expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on studio');
});

test('a robot\'s folder gone gives way to the fleet\'s default, not to the first clone sorted', async () => {
  const f = store.getState().fleet;
  act(() => store.getState().setFleet({ ...f, robots: { c0: { ...f.robots.c0, cwd: '/home/linus/gone' } } }));
  answers(STUDIO, [{ path: '/home/linus/aardvark', clone: true }, { path: DEFAULTS.cwd, clone: false }]);
  await open(far);
  expect(picked()).toBe(DEFAULTS.cwd);
});

test('while the list is read one line stands where the folder will, and a Create asked for then starts once it is read', async () => {
  let answer: (r: unknown) => void = () => {};
  answers(STUDIO, FOLDERS);
  call.mockImplementationOnce((() => new Promise((r) => { answer = r; })) as never);
  await open(far);
  expect(screen.getByTestId('new-robot-reading').textContent).toBe('Reading studio\'s folders…');
  expect(screen.getByTestId('new-robot-reading').getAttribute('aria-busy')).toBe('true');
  expect(screen.queryByTestId('new-robot-folder')).toBeNull();
  expect(screen.queryByTestId('new-robot-at')).toBeNull();
  fireEvent.keyDown(screen.getByTestId('new-robot-name'), { key: 'Enter' });
  await act(async () => {});
  expect(creates()).toEqual([]);
  await act(async () => { answer({ machine: STUDIO, folders: FOLDERS, defaults: DEFAULTS }); });
  expect(creates()).toEqual([{ islandId: 'i_b', cwd: '/home/linus/app' }]);
  expect(store.getState().namingRobot).toBe(false);
});

test('Other folder… brings the field, which takes the keys; a listed folder puts it away', async () => {
  answers(STUDIO, FOLDERS);
  await open(far);
  expect(screen.queryByTestId('new-robot-folder')).toBeNull();
  // the list is put away until the folder is pressed
  expect(screen.queryByTestId('new-robot-folders')).toBeNull();
  openList();
  expect(screen.getByTestId('new-robot-other').getAttribute('aria-selected')).toBe('false');
  typeOther();
  expect(document.activeElement).toBe(folder());
  expect(folder().value).toBe('');
  expect(folder().placeholder).toBe('~/code/project');
  expect(picked()).toBeUndefined();
  expect(screen.getByTestId('new-robot-other').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByTestId('new-robot-create').hasAttribute('disabled')).toBe(true);
  fireEvent.change(folder(), { target: { value: '/srv/app' } });
  await create();
  expect(creates().map((p) => p.cwd)).toEqual(['/srv/app']);
});

test('the arrow keys walk the list, choosing as they go, and leave the focus there on Other folder…', async () => {
  answers(STUDIO, FOLDERS);
  await open(far);
  expect(picked()).toBe('/home/linus/app');
  openList();
  const list = screen.getByTestId('new-robot-folders');
  const tabbable = () => [...list.querySelectorAll('[role="option"]')].filter((o) => o.getAttribute('tabindex') === '0').map((o) => o.textContent);
  expect(tabbable()).toEqual(['~/app']);
  screen.getByTestId('new-robot-pick-/home/linus/app').focus();
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(picked()).toBe('/home/linus/notes');
  expect(document.activeElement).toBe(screen.getByTestId('new-robot-pick-/home/linus/notes'));
  expect(tabbable()).toEqual(['~/notes']);
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(screen.getByTestId('new-robot-other').getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(screen.getByTestId('new-robot-other'));
  expect(screen.getByTestId('new-robot-folder')).toBeTruthy();
  // at the foot ArrowDown stays on Other folder…, at the top ArrowUp on the first
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByTestId('new-robot-other'));
  fireEvent.keyDown(document.activeElement!, { key: 'Home' });
  expect(picked()).toBe('/home/linus/app');
  expect(screen.queryByTestId('new-robot-folder')).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
  expect(document.activeElement).toBe(screen.getByTestId('new-robot-pick-/home/linus/app'));
  expect(picked()).toBe('/home/linus/app');
});

test('a row the arrow keys reach is brought clear of the pinned Other folder…', async () => {
  const seen = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value(this: HTMLElement, o: unknown) { seen(this.dataset.testid, o); } });
  try {
    answers(STUDIO, FOLDERS);
    await open(far);
    openList();
    screen.getByTestId('new-robot-pick-/home/linus/app').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(seen).toHaveBeenLastCalledWith('new-robot-pick-/home/linus/notes', { block: 'nearest' });
  } finally {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView;
  }
});

test('folders past the list\'s foot are said by a fade over it, gone once the list is scrolled to its end', async () => {
  // jsdom lays nothing out, so the list's heights are the ones a window would measure
  const tall = { clientHeight: 119, scrollHeight: 340 };
  for (const [k, v] of Object.entries(tall)) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get() { return (this as HTMLElement).dataset.testid === 'new-robot-folders' ? v : 0; } });
  try {
    answers(STUDIO, FOLDERS);
    await open(far);
    openList();
    const list = screen.getByTestId('new-robot-folders');
    expect(list.hasAttribute('data-more')).toBe(true);
    list.scrollTop = 221;
    fireEvent.scroll(list);
    expect(list.hasAttribute('data-more')).toBe(false);
  } finally {
    for (const k of Object.keys(tall)) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
  }
});

test('a listed folder chosen after Other folder… is the one created in', async () => {
  answers(STUDIO, FOLDERS);
  await open(far);
  typeOther();
  fireEvent.change(folder(), { target: { value: '/srv/app' } });
  fireEvent.click(screen.getByTestId('new-robot-pick-/home/linus/notes'));
  expect(screen.queryByTestId('new-robot-folder')).toBeNull();
  await create();
  expect(creates().map((p) => p.cwd)).toEqual(['/home/linus/notes']);
});

test('a folder chosen from a list a new source no longer holds shows in the field, not nowhere', async () => {
  answers(STUDIO, FOLDERS);
  await open(far);
  pick('/home/linus/notes');
  answers(MAC, [{ path: '/Users/ada/app', clone: true }]);
  await act(async () => { store.getState().setVia(apart); });
  expect(picked()).toBeUndefined();
  expect(folder().value).toBe('/home/linus/notes');
  expect(screen.getByTestId('new-robot-other').getAttribute('aria-selected')).toBe('true');
});

test('a cancelled creation places its robot in the original column without closing a later dialog', async () => {
  let finish!: (value: unknown) => void;
  answers(MAC, FOLDERS, () => new Promise((resolve) => { finish = resolve; }));
  await open();
  act(() => store.getState().setNamingRobot(true, 'k_review'));
  await create();
  fireEvent.click(screen.getByText('Cancel'));
  act(() => store.getState().setNamingRobot(true, 'k_done'));
  fireEvent.change(screen.getByTestId('new-robot-name'), { target: { value: 'next' } });
  await act(async () => { finish({ id: 'c_new' }); });
  expect(store.getState().namingRobot).toBe(true);
  expect(store.getState().namingColumn).toBe('k_done');
  expect(screen.getByTestId<HTMLInputElement>('new-robot-name').value).toBe('next');
  expect(store.getState().focusedId).not.toBe('c_new');
  expect(call.mock.calls.filter(([m]) => m === 'robot.place').map(([, p]) => p)).toEqual([{ id: 'c_new', columnId: 'k_review' }]);
});

describe('a fleet with a worker that answers', () => {
  const VAULT = '33333333-3333-4333-8333-333333333333' as MachineId;
  const ASLEEP = '44444444-4444-4444-8444-444444444444' as MachineId;
  const STALE = '55555555-5555-4555-8555-555555555555' as MachineId;
  const link = (name: string, o: object = {}) => ({ name, reachable: true, since: 0, ...o });
  const HERE: Folders = [{ path: '/Users/ada/app', clone: true }, { path: '/Users/ada/notes', clone: false }];
  const THERE: Folders = [{ path: '/home/linus/app', clone: true, remote: 'git@github.com:a/app.git', from: MAC }, { path: '/home/linus/code', clone: false }];
  const workers = (machines: object) => act(() => { const f = store.getState().fleet; store.getState().setFleet({ ...f, machines } as typeof f); });
  const rows = () => [...screen.getByTestId('new-robot-machines').querySelectorAll('[role="option"]')].map((b) => `${b.textContent}${b.getAttribute('aria-selected') === 'true' ? ' *' : ''}`);
  const lists = () => call.mock.calls.filter(([m]) => m === 'workspace.clones').map(([, p]) => p);
  // each machine answers with its own folders
  const machines = (create: () => Promise<unknown> = () => Promise.resolve({ id: 'c_new' })) => call.mockImplementation(((m: string, p: { machine?: MachineId }) => {
    if (m === 'workspace.clones') return Promise.resolve(p.machine ? { machine: p.machine, folders: THERE, defaults: DEFAULTS, start: THERE[0].path } : { machine: MAC, folders: HERE, defaults: DEFAULTS, start: HERE[0].path });
    return m === 'robot.create' ? create() : Promise.resolve({});
  }) as never);
  const name = () => screen.getByTestId('new-robot-name');

  test('an island gets its own machine and folder, which the next robot starts with', async () => {
    workers({ [VAULT]: link('linus-vault') });
    act(() => store.getState().selectIsland('home'));
    call.mockImplementation(((m: string, p: { machine?: MachineId }) => {
      if (m === 'workspace.clones') return Promise.resolve({ machine: p.machine ?? MAC, folders: p.machine ? FOLDERS : HERE, defaults: DEFAULTS, start: p.machine ? FOLDERS[1].path : undefined });
      return Promise.resolve({ id: m === 'island.create' ? 'i_e' : 'c_new' });
    }) as never);
    newIsland(deps());
    await act(async () => { render(<CreationDialog />); });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' docs ' } });
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'ArrowDown' }); });
    expect(lists()).toEqual([{}, { machine: VAULT }]);
    fireEvent.click(screen.getByTestId('new-island-at'));
    fireEvent.click(screen.getByTestId('new-island-pick-/home/linus/notes'));
    await act(async () => { fireEvent.click(screen.getByTestId('new-island-create')); });
    expect(call).toHaveBeenCalledWith('island.create', { name: 'docs', machine: VAULT, folder: '/home/linus/notes' });
    expect(creates()).toEqual([]);
    const f = store.getState().fleet;
    act(() => store.getState().setFleet({ ...f, islands: { ...f.islands, i_e: { ...f.islands.i_e, machine: VAULT, folder: '~/notes' } } }));
    await act(async () => { await newRobotOn(deps(), 'i_e'); });
    expect(lists().at(-1)).toEqual({ islandId: 'i_e', machine: VAULT });
    expect(picked()).toBe('/home/linus/notes');
    await create();
    expect(creates()).toEqual([{ islandId: 'i_e', cwd: '/home/linus/notes', machine: VAULT }]);
  });

  test('an offline preferred worker asks before starting on the home', async () => {
    machines();
    workers({ [VAULT]: link('linus-vault', { reachable: false }) });
    const f = store.getState().fleet;
    act(() => store.getState().setFleet({ ...f, islands: { ...f.islands, i_e: { ...f.islands.i_e, machine: VAULT, folder: '~/notes' } } }));
    await act(async () => { await newRobotOn(deps(), 'i_e'); render(<CreationDialog />); });
    expect(creates()).toEqual([]);
    expect(screen.getByText('linus-vault is unavailable')).toBeTruthy();
    expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on this Mac');
    await create();
    expect(creates()).toEqual([{ islandId: 'i_e', cwd: '/Users/ada/app' }]);
  });

  test('a Mac home lists itself, chosen, and each worker that answers, and Return starts the robot here', async () => {
    machines();
    workers({ [VAULT]: link('linus-vault'), [ASLEEP]: link('asleep', { reachable: false }), [STALE]: link('stale', { mismatch: true }) });
    await open();
    expect(rows()).toEqual(['this Machome *', 'linus-vault']);
    expect(lists()).toEqual([{ islandId: 'i_b', beside: 'c0' }]);
    expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on this Mac');
    expect(picked()).toBe('/Users/ada/app');
    fireEvent.keyDown(name(), { key: 'Enter' });
    await act(async () => {});
    expect(creates()).toEqual([{ islandId: 'i_b', cwd: '/Users/ada/app' }]);
  });

  test('the arrow keys in the name choose a worker, whose folders are read and where the robot then starts', async () => {
    machines();
    workers({ [VAULT]: link('linus-vault') });
    await open();
    pick('/Users/ada/notes');
    await act(async () => { fireEvent.keyDown(name(), { key: 'ArrowDown' }); });
    expect(rows()).toEqual(['this Machome', 'linus-vault *']);
    expect(lists().at(-1)).toEqual({ islandId: 'i_b', beside: 'c0', machine: VAULT });
    expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on linus-vault');
    // a folder chosen on one machine is not another's
    expect(picked()).toBe('/home/linus/app');
    expect(screen.getByTestId('new-robot-at').textContent).toBe('~/app will clone (first time)');
    // past the last machine the choice stays
    await act(async () => { fireEvent.keyDown(name(), { key: 'ArrowDown' }); });
    expect(lists()).toHaveLength(2);
    fireEvent.keyDown(name(), { key: 'Enter' });
    await act(async () => {});
    expect(creates()).toEqual([{ islandId: 'i_b', cwd: '/home/linus/app', remote: 'git@github.com:a/app.git', machine: VAULT }]);
  });

  test('the arrow keys walk the machine list too, the focus following, and Return there creates', async () => {
    machines();
    workers({ [VAULT]: link('linus-vault') });
    await open();
    screen.getByTestId('new-robot-machine-home').focus();
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' }); });
    expect(document.activeElement).toBe(screen.getByTestId(`new-robot-machine-${VAULT}`));
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' }); });
    expect(rows()).toEqual(['this Machome *', 'linus-vault']);
    expect(picked()).toBe('/Users/ada/app');
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    await act(async () => {});
    expect(creates()).toEqual([{ islandId: 'i_b', cwd: '/Users/ada/app' }]);
  });

  test('a Return before a worker has listed its folders starts the robot once it has', async () => {
    let answer: (r: unknown) => void = () => {};
    machines();
    workers({ [VAULT]: link('linus-vault') });
    await open();
    call.mockImplementationOnce((() => new Promise((r) => { answer = r; })) as never);
    await act(async () => { fireEvent.click(screen.getByTestId(`new-robot-machine-${VAULT}`)); });
    expect(screen.getByTestId('new-robot-reading').textContent).toBe('Reading linus-vault\'s folders…');
    fireEvent.keyDown(name(), { key: 'Enter' });
    await act(async () => {});
    expect(creates()).toEqual([]);
    await act(async () => { answer({ machine: VAULT, folders: THERE, defaults: DEFAULTS, start: '/home/linus/code' }); });
    expect(creates()).toEqual([{ islandId: 'i_b', cwd: '/home/linus/code', machine: VAULT }]);
  });

  test('a worker with no folder to start in waits for one to be typed', async () => {
    call.mockImplementation(((m: string, p: { machine?: MachineId }) => (m === 'workspace.clones'
      ? Promise.resolve({ machine: p.machine ?? MAC, folders: p.machine ? [] : HERE, defaults: DEFAULTS }) : Promise.resolve({ id: 'c_new' }))) as never);
    workers({ [VAULT]: link('linus-vault') });
    await open();
    await act(async () => { fireEvent.click(screen.getByTestId(`new-robot-machine-${VAULT}`)); });
    expect(screen.getByTestId('new-robot-none').textContent).toBe('No clone or robot folder on linus-vault yet.');
    expect([screen.getByTestId('new-robot-create').hasAttribute('disabled'), screen.getByTestId('new-robot-create').dataset.tip]).toEqual([true, 'Choose a folder on linus-vault']);
  });

  test('a far home is listed first by its name, and this Mac as what it is', async () => {
    machines();
    workers({ [MAC]: link('ada-mac'), [VAULT]: link('linus-vault') });
    await open(far);
    expect(rows()).toEqual(['studiohome *', 'this Mac', 'linus-vault']);
    await act(async () => { fireEvent.click(screen.getByTestId(`new-robot-machine-${MAC}`)); });
    expect(lists().at(-1)).toEqual({ islandId: 'i_b', beside: 'c0', machine: MAC });
    expect(screen.getByTestId('new-robot-where').textContent).toBe('folder on this Mac');
  });

  test('a worker that stops answering gives the choice back to the home', async () => {
    machines();
    workers({ [VAULT]: link('linus-vault') });
    await open();
    await act(async () => { fireEvent.click(screen.getByTestId(`new-robot-machine-${VAULT}`)); });
    await act(async () => { workers({ [VAULT]: link('linus-vault', { reachable: false }) }); });
    expect(screen.queryByTestId('new-robot-machines')).toBeNull();
    expect(screen.queryByTestId('new-robot-where')).toBeNull();
    await create();
    expect(creates()).toEqual([expect.objectContaining({ islandId: 'i_b', cwd: '/tmp' })]);
    expect(creates()[0]).not.toHaveProperty('machine');
  });

  test('a Create waiting on a worker\'s folders starts nothing on the home when that worker stops answering', async () => {
    machines();
    workers({ [VAULT]: link('linus-vault'), [STALE]: link('other') });
    await open();
    call.mockImplementationOnce((() => new Promise(() => {})) as never);
    await act(async () => { fireEvent.click(screen.getByTestId(`new-robot-machine-${VAULT}`)); });
    fireEvent.keyDown(name(), { key: 'Enter' });
    await act(async () => { workers({ [VAULT]: link('linus-vault', { reachable: false }), [STALE]: link('other') }); });
    expect(picked()).toBe('/Users/ada/app');
    expect(creates()).toEqual([]);
  });

  test('a worker that comes back is not chosen again, and its folder does not stay for the home', async () => {
    machines();
    workers({ [VAULT]: link('linus-vault'), [STALE]: link('other') });
    await open();
    await act(async () => { fireEvent.click(screen.getByTestId(`new-robot-machine-${VAULT}`)); });
    pick('/home/linus/code');
    await act(async () => { workers({ [VAULT]: link('linus-vault', { reachable: false }), [STALE]: link('other') }); });
    expect(picked()).toBe('/Users/ada/app');
    await act(async () => { workers({ [VAULT]: link('linus-vault'), [STALE]: link('other') }); });
    expect(rows()).toEqual(['this Machome *', 'linus-vault', 'other']);
  });

  test('a folder a worker refused does not hold Create once that worker stops answering', async () => {
    machines(() => Promise.reject(new ApiError('not_a_folder', 'cwd /home/linus/app is not a directory', { kind: 'missing' })));
    workers({ [VAULT]: link('linus-vault') });
    await open();
    await act(async () => { fireEvent.click(screen.getByTestId(`new-robot-machine-${VAULT}`)); });
    await create();
    expect(screen.getByTestId('new-robot-refused').textContent).toBe('No such folder on linus-vault');
    await act(async () => { workers({}); });
    expect(screen.getByTestId('new-robot-create').hasAttribute('disabled')).toBe(false);
  });

  test('the machine stays as it is while the robot is being made', async () => {
    machines(() => new Promise(() => {}));
    workers({ [VAULT]: link('linus-vault') });
    await open();
    await create();
    await act(async () => { fireEvent.keyDown(name(), { key: 'ArrowDown' }); fireEvent.click(screen.getByTestId(`new-robot-machine-${VAULT}`)); });
    expect(rows()).toEqual(['this Machome *', 'linus-vault']);
  });

  test('an agent the home does not find raises no word of it for a robot on a worker', async () => {
    machines();
    workers({ [VAULT]: link('linus-vault') });
    act(() => { const f = store.getState().fleet; store.getState().setFleet({ ...f, newRobotStart: 'agent', mainAgent: 'claude', agentsFound: [] }); });
    await open();
    await act(async () => { fireEvent.click(screen.getByTestId(`new-robot-machine-${VAULT}`)); });
    await create();
    expect(creates()).toHaveLength(1);
    expect(store.getState().toast).toBeFalsy();
  });

  test('no machine is asked for mission control, off the home, or in a window its own daemon serves', async () => {
    machines();
    workers({ [MAC]: link('ada-mac'), [VAULT]: link('linus-vault') });
    act(() => store.getState().selectIsland('home'));
    await open(far);
    expect(screen.queryByTestId('new-robot-machines')).toBeNull();
    act(() => store.getState().selectIsland('i_b'));
    expect(screen.getByTestId('new-robot-machines')).toBeTruthy();
    await act(async () => { store.getState().setVia(apart); });
    expect(screen.queryByTestId('new-robot-machines')).toBeNull();
    await act(async () => { store.getState().setVia({ ...far, served: true }); });
    expect(screen.queryByTestId('new-robot-machines')).toBeNull();
  });

  test('the + beside an island asks first, but for mission control', async () => {
    machines();
    workers({ [VAULT]: link('linus-vault') });
    await act(async () => { await newRobotOn(deps(), 'i_b'); });
    expect(creates()).toEqual([]);
    expect(store.getState()).toMatchObject({ namingRobot: true, selectedIslandId: 'i_b' });
    act(() => store.getState().setNamingRobot(false));
    await act(async () => { await newRobotOn(deps(), 'home'); });
    expect(creates()).toEqual([expect.objectContaining({ islandId: 'home' })]);
  });
});
