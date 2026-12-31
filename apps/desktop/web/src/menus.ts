import { archiveProblem, columnOf, resumable, type MachineId, type Robot } from '@svall/protocol';
import { deleteEmptyColumn, moveRobotTo, newIsland, placeNow, placeRobot, releaseRobot, reorderColumn, reorderIsland, reviveRobot, saveRobot, setPlacing, setStar, sleepRobot, toggleIsland } from './actions.js';
import { app, deps } from './boot.js';
import { openFolder } from './bridge.js';
import { cdLine, hasRoute } from './host.js';
import { terminalOn } from './hostRun.js';
import { revealPath } from './ide/files.js';
import { openFleetPicker } from './keyboard.js';
import { answers, awayLine, frozenLine, homeName, machineOf, readOnlyLine, readsOn, robotMachine } from './placement.js';
import { sourceOfRoot } from './resources/model.js';
import { islandsSorted, robotsOf, scribePlaces, slotStatus } from './selectors.js';
import type { AppState } from './store/index.js';
import type { MenuEntry } from './store/ui.js';

type Press = Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault'>;

// the page draws the menu in its own look, so the browser's stays away
const showMenu = (e: Press, items: MenuEntry[]): void => {
  e.preventDefault();
  app.store.getState().openMenu({ x: e.clientX, y: e.clientY, items });
};

/** A ⋯ button's menu, above or below the button as the window has room. */
export const menuAt = (el: Element, items: MenuEntry[]): void => {
  const r = el.getBoundingClientRect();
  app.store.getState().openMenu({ x: r.left, y: r.bottom, up: r.top, items });
};

// a row that would change a frozen robot stands disabled and says why
const guarded = (id: string, entry: MenuEntry): MenuEntry => {
  const tip = frozenLine(app.store.getState(), id);
  return tip ? { title: entry.title, key: entry.key, tip, ...(entry.danger && { danger: true }), ...(entry.sep && { sep: true }) } : entry;
};

// a card without a field of the caller's own is renamed in the side card's name field
const renameInCard = (select: () => void, testid: string) => () => {
  select();
  app.store.getState().toggleSideCard(true);
  requestAnimationFrame(() => (document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null)?.focus());
};

export const openResources = (root: string | undefined, machine?: MachineId): void => {
  const s = app.store.getState();
  s.toggleResources(true, { where: (sourceOfRoot(s.resources, root, machine) ?? s.resources[0])?.rootId, what: 'all' });
};

/** The repository most of an island's robots stand in, with the machine they stand in it on, which its Resources open on. */
export function islandRepo(crew: Robot[]): { root: string | undefined; machine?: MachineId } {
  const n = new Map<string, { root: string; machine?: MachineId; n: number }>();
  for (const c of crew) {
    const root = c.repo?.mainRoot ?? c.cwd, key = `${c.machine ?? ''}\n${root}`;
    n.set(key, { root, machine: c.machine, n: (n.get(key)?.n ?? 0) + 1 });
  }
  const top = [...n.values()].sort((a, b) => b.n - a.n)[0];
  return { root: top?.root, ...(top?.machine && { machine: top.machine }) };
}

/** Why a handover cannot start or finish now: the robot's machine or the home out of reach, or a move under way. */
export function handoverHeld(s: Pick<AppState, 'fleet' | 'via' | 'home'>, c: Robot): string | undefined {
  return awayLine(s.fleet, c, s.via, s.home) ?? (s.via && s.via.online !== true ? `${homeName(s.fleet, s.via)} is not reachable`
    : c.moving ? 'Wait for the move to finish' : undefined);
}

/** The handover a robot can be asked for, and why not when it cannot; none while one runs. */
export function handoverEntry(id: string): MenuEntry | undefined {
  const s = app.store.getState();
  const c = s.fleet.robots[id];
  if (!c?.agent || c.handover) return undefined;
  const tip = handoverHeld(s, c) ?? (c.agent.status === 'blocked' ? 'Answer its question first' : undefined);
  return guarded(id, {
    title: 'Hand over to a fresh conversation', key: 'handover',
    tip: tip ?? 'The agent writes a summary, then continues from it in a new conversation in the same folder',
    run: tip ? undefined : () => void handOver(id, false),
  });
}

export const handOver = (id: string, recover: boolean): Promise<void> => {
  const sessionId = app.store.getState().fleet.robots[id]?.agent?.sessionId;
  return app.api().call('robot.handover', recover ? { id, recover: true } : { id, sessionId }).then(
    (r) => app.store.getState().showToast(r.status === 'recovered' ? 'Handover finished' : r.status === 'queued' ? 'Handover starts when the turn ends' : 'Handover started', 'ok'),
    (e: Error) => app.store.getState().showToast(e.message, 'error'));
};

/** The machines a robot can move to: back to its home, or to each worker that answers; none while it cannot move. */
function moveEntries(id: string): MenuEntry[] {
  const s = app.store.getState();
  const f = s.fleet, via = s.via, c = f.robots[id];
  if (!c) return [];
  const onHome = c.machine === undefined || c.machine === via?.home;
  if (c.moving || (onHome && f.islands[c.islandId]?.kind === 'home')) return [];
  const away = awayLine(f, c, via, s.home);
  // the move's check asks both the home and the robot's machine, so while either is out of reach the moves wait, saying why
  const held = (!via || via.online === true) && !away ? undefined : away ?? `${homeName(f, via!)} is not reachable`;
  const sheet = (to?: MachineId) => () => app.store.getState().setMoveSheet({ id, ...(to && { to }) });
  if (!onHome) return [guarded(id, { title: `Move to ${via ? homeName(f, via) : 'this Mac'}…`, key: 'move-home', tip: held, run: held ? undefined : sheet(via?.home) })];
  return Object.entries(f.machines ?? {}).filter(([, m]) => answers(m)).map(([m, w]) =>
    guarded(id, { title: `Move to ${m === via?.machine ? 'this Mac' : w.name}…`, key: `move-${m}`, tip: held, run: held ? undefined : sheet(m as MachineId) }));
}

/** Its folder, in Finder here or in a shell on the machine it runs on; none where this Mac has no way there. */
function folderEntry(id: string): MenuEntry | undefined {
  const s = app.store.getState();
  const c = s.fleet.robots[id];
  if (!c) return undefined;
  const placed = machineOf(s.fleet, c, s.via);
  if (!placed) return { title: 'Show in Finder', key: 'folder', tip: `Shows ${c.cwd} in Finder`, run: () => openFolder(app.bridge, c.cwd, robotMachine(c, s)) };
  if (!hasRoute(s, placed)) return undefined;
  const away = awayLine(s.fleet, c, s.via, s.home);
  return { title: `Terminal on ${placed}`, key: 'folder', tip: away ?? `A terminal on ${placed} in ${c.cwd}`, run: away ? undefined : () => terminalOn(placed, cdLine(c.cwd)) };
}

// read at the press, not when the menu opened: a robot mid-turn in either terminal, working or waiting on the user, would lose
// that turn, so its sleep asks first; one the fleet cannot change or reach says why
export function askSleep(id: string): void {
  const s = app.store.getState();
  const c = s.fleet.robots[id];
  if (!c?.tmux) return;
  const why = frozenLine(s, id) ?? awayLine(s.fleet, c, s.via, s.home) ?? unsleepable(s, id);
  if (why) s.showToast(why, 'info');
  else if (([1, 2] as const).some((t) => ['working', 'blocked'].includes(slotStatus(c, t)))) s.setSleepingRobot(id);
  else void sleepRobot(deps(), id);
}

// the Load panel's reading, while it is open, says which agents its machine could put to sleep and resume: none that has
// stopped or whose transcript is gone, and no shell; without a reading the machine is asked at the press and says why it can't
const NOT_SLEEPABLE = "Its agent is not running or its conversation can't be resumed, so it can't sleep";
// only the robot's own machine's reading counts: one taken before it moved speaks for a process it no longer has
const unsleepable = (s: Pick<AppState, 'loadSample' | 'fleet' | 'via' | 'shell'>, id: string): string | undefined => {
  const c = s.fleet.robots[id];
  const on = c && robotMachine(c, s);
  const row = on === undefined ? undefined : s.loadSample?.machines.find((m) => m.machine === on)?.load?.robots[id];
  return row && (!row.sleepable || row.shellOnly) ? NOT_SLEEPABLE : undefined;
};

const sleepEntry = (id: string, why?: string): MenuEntry =>
  ({ title: 'Sleep', key: 'sleep', tip: why ?? 'Ends its terminal to free memory; opening it resumes the conversation', run: why ? undefined : () => askSleep(id) });

// a robot picked from a list: an open card moves to it, as a pick on the map or the board does
export const showRobot = (id: string): void => { const s = app.store.getState(); if (s.card) s.focus(id); else s.select(id); };

// a step up or down a list, as a drag in it does; the first has no step back and the last none on
function steps(list: string[], id: string, names: [string, string], go: (to: string, after: boolean) => void): MenuEntry[] {
  const at = list.indexOf(id);
  if (at < 0) return [];
  const [back, on] = [list[at - 1], list[at + 1]];
  const items: MenuEntry[] = [
    ...(back ? [{ title: names[0], key: 'step-back', run: () => go(back, false) }] : []),
    ...(on ? [{ title: names[1], key: 'step-on', run: () => go(on, true) }] : []),
  ];
  return items.map((m, i) => (i === 0 ? { ...m, sep: true } : m));
}

/**
 * What can be done to a robot, in one order wherever it is offered: its card's ⋯, a right-click on it in the sidebar, map or
 * board, and the palette. `card` leaves out what the card's own row already shows.
 */
export function robotActions(id: string, o: { rename?: () => void; card?: boolean } = {}): MenuEntry[] {
  const s = app.store.getState();
  const f = s.fleet, c = f.robots[id];
  if (!c) return [];
  const away = awayLine(f, c, s.via, s.home);
  const here = columnOf(f, c).id;
  const starred = c.star !== undefined;
  const handover = handoverEntry(id);
  const folder = folderEntry(id);
  const unready = c.agent?.transcriptPath ? away ?? archiveProblem(c, f.robots) : undefined;
  const items: (MenuEntry | false | undefined)[] = [
    !o.card && { title: 'Open terminal', key: 'open', tip: away, run: away ? undefined : () => app.store.getState().focus(id) },
    ...moveEntries(id).map((m, i) => (i === 0 ? { ...m, sep: !o.card } : m)),
    guarded(id, { title: 'Move to island', key: 'island', items: islandsSorted(f).map((i) => ({
      title: i.name, checked: i.id === c.islandId, run: () => { if (i.id !== c.islandId) saveRobot(deps(), id, { islandId: i.id }); },
    })) }),
    guarded(id, { title: 'Move to column', key: 'column', items: f.columns.map((k) => ({
      title: k.name, checked: k.id === here, run: () => { if (k.id !== here) void placeRobot(deps(), id, k.id); },
    })) }),
    c.columnSource === 'manual' && guarded(id, { title: 'Let the scribe place it', key: 'place', run: () => releaseRobot(deps(), id) }),
    ...steps(robotsOf(f, c.islandId).map((r) => r.id), id, ['Move up', 'Move down'], (to, after) => moveRobotTo(deps(), id, { kind: 'robot', id: to }, after)).map((m) => guarded(id, m)),
    handover,
    c.tmux ? resumable(c.agent) && guarded(id, sleepEntry(id, away ?? unsleepable(s, id)))
      : guarded(id, { title: 'Wake', key: 'wake', tip: away, run: away ? undefined : () => void reviveRobot(deps(), id) }),
    folder && { ...folder, sep: true },
    !o.card && { title: 'Resources…', key: 'resources', ...(!folder && { sep: true }), run: () => openResources(c.repo?.mainRoot ?? c.cwd, c.machine) },
    guarded(id, { title: 'Rename', key: 'rename', sep: true, run: o.rename ?? renameInCard(() => app.store.getState().select(id), 'side-name') }),
    guarded(id, { title: starred ? 'Unstar' : 'Star', key: starred ? 'unstar' : 'star', run: () => setStar(deps(), id, !starred) }),
    !!c.agent?.transcriptPath && guarded(id, { title: 'Archive…', key: 'archive', sep: true, tip: unready ?? 'Keeps this conversation in the archive',
      run: unready ? undefined : () => app.store.getState().setArchivingRobot(id) }),
    guarded(id, { title: 'Delete…', key: 'delete', danger: true, sep: true, tip: 'Ends its terminal and deletes its note and docs', run: () => app.store.getState().setClosingRobot(id) }),
  ];
  return items.filter((x): x is MenuEntry => !!x);
}

// the daemon deletes only an empty island, so one with a crew shows Delete greyed out with what to do first
export function islandActions(id: string, o: { rename?: () => void; card?: boolean } = {}): MenuEntry[] {
  const s = app.store.getState(), f = s.fleet;
  const i = f.islands[id];
  if (!i) return [];
  // while the fleet takes no change, what would change the island stands greyed with why
  const frozen = readOnlyLine(s);
  const held = (e: MenuEntry): MenuEntry => (frozen ? { title: e.title, key: e.key, tip: frozen, ...(e.danger && { danger: true }), ...(e.sep && { sep: true }) } : e);
  const crew = robotsOf(f, id);
  const n = crew.length;
  const own = i.kind !== 'home';
  const items: (MenuEntry | false)[] = [
    own && held({ title: 'Rename', key: 'rename', run: o.rename ?? renameInCard(() => app.store.getState().selectIsland(id), 'side-island-name') }),
    held({ title: i.collapsed ? 'Expand' : 'Collapse', key: 'collapse', run: () => toggleIsland(deps(), id) }),
    // mission control stays last
    ...(own ? steps(islandsSorted(f).filter((x) => x.kind !== 'home').map((x) => x.id), id, ['Move up', 'Move down'], (to, after) => reorderIsland(deps(), id, to, after)).map(held) : []),
    !o.card && { title: 'Resources…', key: 'resources', run: () => { const r = islandRepo(crew); openResources(r.root, r.machine); } },
    own && held({ title: 'Delete…', key: 'delete', danger: true, sep: true,
      ...(n ? { tip: `Move or delete its ${n} ${n === 1 ? 'robot' : 'robots'} first` } : { run: () => app.store.getState().setDeletingIsland(id) }) }),
  ];
  return items.filter((x): x is MenuEntry => !!x);
}

/** The fleet's own commands, for the card that shows when nothing is selected. */
export function fleetActions(): MenuEntry[] {
  const s = app.store.getState();
  const items: (MenuEntry | false)[] = [
    s.view === 'map' && { title: 'Arrange islands', key: 'arrange', run: () => app.store.getState().askArrange() },
    { title: 'Ask mission control…', key: 'mission', run: () => app.store.getState().setMissionPrompt(true) },
    { title: 'Open archive', key: 'archive', sep: s.view === 'map', run: () => app.store.getState().toggleArchive(true) },
    { title: 'Machines…', key: 'machines', run: () => app.store.getState().toggleHost(true) },
    { title: 'Open fleet…', key: 'fleets', run: () => openFleetPicker(app.store) },
  ];
  return items.filter((x): x is MenuEntry => !!x);
}

export const robotMenu = (e: Press, id: string, rename?: () => void): void => showMenu(e, robotActions(id, { rename }));

export const islandMenu = (e: Press, id: string, rename?: () => void): void => showMenu(e, islandActions(id, { rename }));

export const archiveMenu = (e: Press, remove: () => void): void =>
  showMenu(e, [{ title: 'Delete…', key: 'delete', danger: true, run: remove }]);

export const newIslandEntry: MenuEntry = { title: 'New island…', run: () => newIsland(deps()) };

// a column with robots asks where they go before it is deleted; the board keeps its last column
export const columnMenu = (e: Press, id: string, o: { add(): void; rename(): void; collapse(): void }): void => {
  const f = app.store.getState().fleet;
  const crowded = Object.values(f.robots).some((c) => columnOf(f, c).id === id);
  const remove = () => (crowded ? app.store.getState().setDeletingColumn(id) : void deleteEmptyColumn(deps(), id));
  showMenu(e, [
    { title: 'New robot here', run: o.add },
    { title: 'Rename', run: o.rename, sep: true },
    { title: 'Collapse', run: o.collapse },
    ...steps(f.columns.map((k) => k.id), id, ['Move left', 'Move right'], (to, after) => reorderColumn(deps(), id, to, after)),
    { title: 'Delete…', key: 'delete', danger: true, sep: true, ...(f.columns.length > 1 ? { run: remove } : { tip: 'A board keeps at least one column' }) },
  ]);
};

// a robot on another machine has no folder here for Finder to show
export const fileMenu = (e: Press, id: string, path: string): void => {
  const s = app.store.getState();
  const on = readsOn(s.fleet, id, s.via);
  showMenu(e, [{ title: 'Show in Finder', ...(on ? { tip: `On ${on}` } : { run: () => revealPath(deps(), id, path) }) }]);
};

// the board's Auto-place chip: a placing pass now, then who places robots; both need the scribe running
export const placingMenu = (x: number, y: number): void => {
  const f = app.store.getState().fleet;
  const on = scribePlaces(f);
  const scribe = !f.scribeOff && !f.scribeAsk;
  const settings = () => app.store.getState().toggleSettings(true, 'fleet');
  app.store.getState().openMenu({ x, y, items: [
    { title: 'Place now', ...(scribe ? { run: () => void placeNow(deps()) } : { tip: 'Turn the scribe on in Settings → Fleet' }) },
    { title: 'Off', note: 'you place robots', checked: !on, sep: true, run: () => setPlacing(deps(), false) },
    // with the scribe off, its row says so and leads to where it turns on
    scribe ? { title: 'Scribe', note: 'places them for you', checked: on, run: () => setPlacing(deps(), true) }
      : { title: 'Scribe', note: 'off: turn on in Settings', checked: false, run: settings },
    { title: 'Scribe settings…', sep: true, run: settings },
  ] });
};
