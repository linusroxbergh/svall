import { AgentKind, contextKind, DEFAULT_SIZE, HOME_ISLAND, keptSession, type Cell, type Column, type ContextItem, type HomeAction, type MachineId, type Params, type Result, type Robot, type Size } from '@svall/protocol';
import { ApiError, CONNECTION_LOST, type Api } from './api.js';
import { copyText, shim, type Bridge } from './bridge.js';
import type { DropTarget } from './drop.js';
import { withoutSecond } from './panes.js';
import { phoneProblem, phoneSaid } from './phoneText.js';
import { myMachine, readOnlyLine, startMachines } from './placement.js';
import type { FieldRef } from './resources/model.js';
import { robotsOf, islandsSorted, mapIslandsSorted, panesOf, selectedOf, startCwds, startOf } from './selectors.js';
import type { AppState, AppStore } from './store/index.js';

export type Deps = { api: Api; store: AppStore; bridge: Bridge };
// the fleet calls need the socket and the mirror; only the keyboard also needs the shell
type ActionDeps = Pick<Deps, 'api' | 'store'>;

const toast = (d: ActionDeps) => (e: Error) => d.store.getState().showToast(e);

/** Copies `text` and says so once the clipboard holds it, or why it does not. */
export const copyAndSay = (d: Pick<Deps, 'store' | 'bridge'>, text: string): Promise<void> =>
  copyText(d.bridge, text).then(() => d.store.getState().showToast('Copied', 'ok'), (e: Error) => d.store.getState().showToast(`Not copied: ${e.message}`));

// the codes the fleet refuses an edit with; any other failure, as a dropped link, a timeout or a restart, leaves it to send again
const REFUSALS = new Set(['frozen', 'invalid', 'invalid_params', 'not_found', 'moving']);
const refused = (e: Error): boolean => e instanceof ApiError && REFUSALS.has(e.code);

// making an island or robot puts the settings window away, so what was made is in sight
const closeSettings = (d: ActionDeps): void => { if (d.store.getState().settingsOpen) d.store.getState().toggleSettings(false); };

// a folder can be gone (a removed worktree), so one the fleet refuses as not a directory gives way to the next of `fallbacks`
export async function createRobot(api: Pick<Api, 'call'>, params: Params<'robot.create'>, fallbacks: string[]): Promise<Result<'robot.create'>> {
  try {
    return await api.call('robot.create', params);
  } catch (e) {
    const [next, ...rest] = fallbacks.filter((p) => p !== params.cwd);
    if (next === undefined || !/not a directory/.test((e as Error).message)) throw e;
    return createRobot(api, { ...params, cwd: next }, rest);
  }
}

export const showCreated = (d: ActionDeps, id: string, how: 'focus' | 'select' = 'focus'): void => {
  const s = d.store.getState();
  if (how === 'focus') s.focus(id); else s.select(id);
  s.toggleSideCard(true);
};

// a crew member whose CLI svalld doesn't find only prints command not found; the toast says why, and a
// login shell that finds it still gets its chance
function warnUnfound(d: ActionDeps, command: string): boolean {
  const cli = command.trim().split(/\s+/)[0];
  const found = d.store.getState().fleet.agentsFound;
  const unfound = AgentKind.safeParse(cli).success && found !== undefined && !found.includes(cli as AgentKind);
  if (unfound) d.store.getState().showToast(`Mission control runs ${cli}, which Svall's background service doesn't find. Install it, then run ${shim()} setup.`);
  return unfound;
}

// the new robot's id, or nothing when the fleet refused, the reason already on a toast, or when New Robot asks first: a
// window through a worker with no folder of the island's on the machine the robot starts on asks for one there, and a
// fleet with a worker that answers asks which machine
export async function newRobotOn(d: ActionDeps, islandId: string, column?: string): Promise<string | undefined> {
  closeSettings(d);
  const { fleet: f, via } = d.store.getState();
  const ask = () => { d.store.getState().selectIsland(islandId); d.store.getState().setNamingRobot(true, column); return undefined; };
  const [dir, ...rest] = startCwds(f, islandId, via);
  // a worker that answers is a choice to make, but for mission control, which stays on the home
  if (dir === undefined || (f.islands[islandId]?.kind !== 'home' && startMachines(f, via).length > 1)) return ask();
  const start = startOf(f, islandId);
  if (start.command) warnUnfound(d, start.command);
  try {
    const c = await createRobot(d.api, { islandId, cwd: dir, ...start }, rest);
    showCreated(d, c.id);
    return c.id;
  } catch (e) {
    if (via && f.islands[islandId]?.kind !== 'home' && /not a directory/.test((e as Error).message)) return ask();
    d.store.getState().showToast(e as Error);
    return undefined;
  }
}

// A robot row inserts before or after it, even across islands; an island row appends to its crew.
export function moveRobotTo(d: ActionDeps, id: string, target: DropTarget, after = false): void {
  const f = d.store.getState().fleet;
  const other = target.kind === 'robot' ? f.robots[target.id] : undefined;
  if (target.kind === 'robot' && (!other || other.id === id)) return;
  if (other) {
    d.api.call('robot.reorder', { id, targetId: other.id, after }).catch(toast(d));
    return;
  }
  d.api.call('robot.move', { id, islandId: target.id }).catch(toast(d));
}

// a hand move on the board: the robot stays in the column until it is let go, and its agent is told nothing
export function placeRobot(d: ActionDeps, id: string, columnId: string): Promise<unknown> {
  return d.api.call('robot.place', { id, columnId }).catch(toast(d));
}

export function releaseRobot(d: ActionDeps, id: string): void {
  d.api.call('robot.release', { id }).catch(toast(d));
}

const freeColumnName = (cols: Column[]): string => {
  const taken = new Set(cols.map((k) => k.name.toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? 'New column' : `New column ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
};

// the new column's id; it goes last
export async function addColumn(d: ActionDeps): Promise<string | undefined> {
  const name = freeColumnName(d.store.getState().fleet.columns);
  try {
    const cols = await d.api.call('column.add', { name });
    return cols.find((k) => k.name === name)?.id;
  } catch (e) {
    d.store.getState().showToast(e as Error);
    return undefined;
  }
}

export function renameColumn(d: ActionDeps, id: string, name: string): void {
  d.api.call('column.rename', { id, name }).catch(toast(d));
}

export function reorderColumn(d: ActionDeps, id: string, targetId: string, after: boolean): void {
  if (id !== targetId) d.api.call('column.reorder', { id, targetId, after }).catch(toast(d));
}

export function deleteColumn(d: ActionDeps, id: string, moveTo: string): void {
  d.api.call('column.delete', { id, moveTo }).catch(toast(d));
}

// an empty column goes at once, and the toast offers it back where it stood
export async function deleteEmptyColumn(d: ActionDeps, id: string): Promise<void> {
  const cols = d.store.getState().fleet.columns;
  const at = cols.findIndex((k) => k.id === id);
  if (at < 0 || cols.length < 2) return;
  const { name } = cols[at];
  const before = cols[at - 1]?.id;
  try {
    await d.api.call('column.delete', { id, moveTo: cols[at === 0 ? 1 : at - 1].id });
  } catch (e) {
    d.store.getState().showToast(e as Error);
    return;
  }
  const undo = async () => {
    try {
      const back = await d.api.call('column.add', { name, ...(before ? { afterId: before } : {}) });
      const made = back.find((k) => k.name === name);
      // a column added without afterId goes last, so the first comes back by a reorder
      if (!before && made && back[0].id !== made.id) await d.api.call('column.reorder', { id: made.id, targetId: back[0].id, after: false });
    } catch (e) {
      d.store.getState().showToast(e as Error);
    }
  };
  d.store.getState().showToast(`Deleted “${name}”`, 'ok', { label: 'Undo', run: () => void undo() });
}

// asking for the state a robot already has sends nothing; robot.star would move a starred one first
export function setStar(d: ActionDeps, id: string, on: boolean): void {
  const c = d.store.getState().fleet.robots[id];
  if (!c || on === (c.star !== undefined)) return;
  (on ? d.api.call('robot.star', { id }) : d.api.call('robot.unstar', { id })).catch(toast(d));
}

// without a target the robot goes first among the starred
export function starRobotAt(d: ActionDeps, id: string, targetId?: string, after?: boolean): void {
  if (id !== targetId) d.api.call('robot.star', { id, targetId, after }).catch(toast(d));
}

// dropped on a free cell a robot keeps that spot; without one the fleet stands it in the first free one
export const moveRobotToCell = (d: ActionDeps, id: string, islandId: string, cell?: Cell): void => {
  d.api.call('robot.move', { id, islandId, cell }).catch(toast(d));
};

// the island is centred on the drop cell; the fleet stands the robot in from its coast
export function newIslandAround(d: ActionDeps, id: string, cell: Cell): void {
  const c = d.store.getState().fleet.robots[id];
  if (!c) return;
  closeSettings(d);
  const size = DEFAULT_SIZE;
  const position = { x: cell.x - Math.floor(size.w / 2), y: cell.y - Math.floor(size.h / 2) };
  d.api.call('island.create', { name: islandName(c.cwd), position, size })
    .then((island) => d.api.call('robot.move', { id, islandId: island.id }))
    .catch(toast(d));
}

// the map holds the island where the drag left it until the fleet answers, so a refusal hands the
// caller its own undo before the toast
export const moveIsland = (d: ActionDeps, id: string, position: Cell, onRefused?: () => void): void => {
  d.api.call('island.update', { id, position }).catch((e: Error) => { onRefused?.(); toast(d)(e); });
};

export const resizeIsland = (d: ActionDeps, id: string, size: Size, onRefused?: () => void): void => {
  d.api.call('island.update', { id, size }).catch((e: Error) => { onRefused?.(); toast(d)(e); });
};

// while the fleet takes no change an island's change is not sent, and the user is told why
const islandFrozen = (d: ActionDeps): boolean => {
  const line = readOnlyLine(d.store.getState());
  if (line) d.store.getState().showToast(line, 'info');
  return line !== undefined;
};

export function reorderIsland(d: ActionDeps, id: string, targetId: string, after: boolean): void {
  if (id !== targetId && !islandFrozen(d)) d.api.call('island.reorder', { id, targetId, after }).catch(toast(d));
}

// folding is the island's own state, so the map and the sidebar read the same flag on every client
export function toggleIsland(d: ActionDeps, id: string): void {
  const island = d.store.getState().fleet.islands[id];
  if (!island || islandFrozen(d)) return;
  d.api.call('island.update', { id, collapsed: !island.collapsed }).catch(toast(d));
}

// one the map makes on its own says nothing when refused, as a home frozen for a move refuses it, or cut off by svalld's
// restart; any other failure of it is logged
export function arrangeIslands(d: ActionDeps, aspect?: number, homeRoom?: number, automatic = false): void {
  d.api.call('island.arrange', { aspect, homeRoom }).catch(automatic ? (e: Error) => {
    if (!refused(e) && e.message !== CONNECTION_LOST) console.warn(`island.arrange: ${e.message}`);
  } : toast(d));
}

// without a cell the daemon picks the spot
export function newIsland(d: ActionDeps, cell?: Cell): void {
  closeSettings(d);
  const n = Object.values(d.store.getState().fleet.islands).filter((i) => i.kind !== 'home').length + 1;
  const position = cell && { x: cell.x - Math.floor(DEFAULT_SIZE.w / 2), y: cell.y - Math.floor(DEFAULT_SIZE.h / 2) };
  d.store.getState().setNamingIsland({ name: `Island ${n}`, position });
}

const islandName = (cwd: string): string => (cwd === '~' ? 'island' : cwd.split('/').filter(Boolean).pop() ?? 'island');

// the folder of the robot a new one stands beside, and the island it asks for, if any yet
function besideOf(s: AppState): { islandId?: string; base?: Robot; start: string } {
  const current = s.selectedId ?? s.card ?? selectedOf(s);
  const islandSel = s.selectedIslandId;
  const base = islandSel ? robotsOf(s.fleet, islandSel)[0] : current ? s.fleet.robots[current] : undefined;
  const islandId = islandSel || base?.islandId;
  return { islandId, base, start: (islandId && startCwds(s.fleet, islandId, s.via, base)[0]) || s.fleet.defaultCwd };
}

// the selected island, else the current robot's island, else the first shown one, else the first hidden one
const landingOf = (s: AppState): string | undefined =>
  besideOf(s).islandId || mapIslandsSorted(s.fleet)[0]?.id || islandsSorted(s.fleet).find((i) => i.kind !== 'home')?.id;

/** What New robot asks the machine a robot would start on: the island it lands on and the robot of that island it starts beside. */
export function newRobotAsk(s: AppState): Params<'workspace.clones'> {
  const { base } = besideOf(s);
  const islandId = landingOf(s);
  return { ...(islandId && { islandId }), ...(base && base.islandId === islandId && { beside: base.id }) };
}

/** The folder New Robot's field starts on: where the new robot would stand, mission control's own there. */
export function newRobotFolder(s: AppState): string {
  const { islandId, start } = besideOf(s);
  return islandId && s.fleet.islands[islandId]?.kind === 'home' ? s.fleet.home.cwd : start;
}

// the selected island, else the current robot's island, else the first shown one, else the first hidden one,
// which comes back with the robot, else a fresh island, named for `folder` when the caller chose one; `made` says it is fresh
export async function newRobotTarget(d: ActionDeps, folder?: string): Promise<{ islandId: string; cwd: string; made?: true }> {
  const s = d.store.getState();
  const { base, start } = besideOf(s);
  const found = landingOf(s);
  const islandId = found || (await d.api.call('island.create', { name: islandName(folder ?? start) })).id;
  const cwd = (found && startCwds(s.fleet, found, s.via, base)[0]) || start;
  return { islandId, cwd, ...(!found && { made: true as const }) };
}

// the caller reports a refusal, so the dialog can stay open on one; a folder it names is the one meant, with nothing to give way
// to, and an island made for it goes if the folder is refused. Any other refusal keeps it, as the next try may need it
// remote: what the machine the robot starts on clones into `cwd` first; machine: a worker it starts on in place of the home
export async function newNamedRobot(d: ActionDeps, p: { name: string; note: string; refs: string[]; leader?: true; cwd?: string; remote?: string; machine?: MachineId }): Promise<string> {
  closeSettings(d);
  const { islandId, cwd, made } = await newRobotTarget(d, p.cwd);
  const f = d.store.getState().fleet;
  const start = startOf(f, islandId);
  // the fleet knows only the agents its home finds
  if (start.command && !p.machine) warnUnfound(d, start.command);
  const params = { islandId, cwd: p.cwd ?? cwd, ...(p.leader && { leader: p.leader }), ...(p.name ? { name: p.name } : {}), ...start, ...(p.remote && { remote: p.remote }), ...(p.machine && { machine: p.machine }) };
  const fallbacks = startCwds(f, islandId, d.store.getState().via, besideOf(d.store.getState()).base);
  const c = await (p.cwd === undefined ? createRobot(d.api, params, fallbacks) : d.api.call('robot.create', params).catch(async (e: unknown) => {
    if (made && (e as { code?: string }).code === 'not_a_folder') await d.api.call('island.delete', { id: islandId }).catch(() => {});
    throw e;
  }));
  if (p.leader && !c.leader) throw new Error(`${c.name} was created, but not as a leader. Update Svall on the fleet's home, then turn Leader on in its side card.`);
  if (p.note || p.refs.length) {
    // the robot already exists, so a refused path is reported rather than retried
    await d.api.call('robot.update', {
      id: c.id,
      ...(p.note ? { note: p.note } : {}),
      ...(p.refs.length ? { context: p.refs.map((ref) => ({ kind: contextKind(ref), ref, label: '', source: 'manual' as const })) } : {}),
    }).catch(toast(d));
  }
  return c.id;
}

// the crew member can reach the mirror before the fleet answers its start, so it is selected from there;
// a selection made meanwhile (away from `before`) is the user's
function selectOnArrival(d: ActionDeps, before: string | undefined): () => void {
  const known = new Set(Object.keys(d.store.getState().fleet.robots));
  const stop = d.store.subscribe((s) => {
    const fresh = Object.values(s.fleet.robots).find((c) => c.islandId === HOME_ISLAND && !known.has(c.id));
    if (!fresh) return;
    stop();
    if (d.store.getState().selectedId === before) showCreated(d, fresh.id, 'select');
  });
  return stop;
}

// without a label the daemon names it; false when the fleet refused, the reason already on a toast.
// With focus, the crew member still chosen once the daemon answers opens its terminal
export async function startHomeRobot(d: ActionDeps, p: { prompt: string; label?: string; focus?: boolean }): Promise<boolean> {
  closeSettings(d);
  const { home } = d.store.getState().fleet;
  const before = d.store.getState().selectedId;
  const stop = selectOnArrival(d, before);
  const unfound = warnUnfound(d, home.command);
  try {
    const c = await d.api.call('robot.create', { islandId: HOME_ISLAND, cwd: home.cwd, ...(p.label ? { name: p.label } : {}), command: home.command, run: p.prompt });
    // a crew member the mirror already has was chosen for, or yielded, on arrival
    const s = d.store.getState();
    const arrived = Boolean(s.fleet.robots[c.id]);
    const chosen = s.selectedId === (arrived ? c.id : before);
    if (chosen && (p.focus || !arrived)) showCreated(d, c.id, p.focus ? 'focus' : 'select');
    // an agent that never reported in was booting slowly or is waiting on a question of its own; either
    // way the crew member is there and the prompt is still the user's to send, so it is not thrown away
    if (!unfound) {
      if (c.runSent === false) {
        d.store.getState().showToast(`${c.name} started, prompt not sent`, 'ok',
          { label: 'Send it', run: () => { d.api.call('robot.run', { id: c.id, text: p.prompt, enter: true }).catch(toast(d)); } });
      } else {
        d.store.getState().showToast(`${c.name} started`, 'ok');
      }
    }
    return true;
  } catch (e) {
    d.store.getState().showToast(e as Error);
    return false;
  } finally {
    stop();
  }
}

// a button names its skill as a slash command, Claude's form; codex takes the same skill as $name
export const skillPrompt = (command: string, prompt: string): string =>
  (/^codex(\s|$)/.test(command.trim()) ? prompt.replace(/^\/(?=[\w-]+(\s|$))/, '$') : prompt);

export const startHomeAction = async (d: ActionDeps, action: HomeAction): Promise<void> => {
  await startHomeRobot(d, { prompt: skillPrompt(d.store.getState().fleet.home.command, action.prompt), label: action.label, focus: true });
};

// an edit that never reached the fleet may have left with its field, so the toast keeps it to send again
// a fleet frozen for a home move names the machine it is moving to, which the window says by its own name for it
function unsaid(d: ActionDeps, e: Error): string {
  const to = e instanceof ApiError && e.code === 'frozen' ? e.data?.to : undefined;
  const s = d.store.getState();
  const name = typeof to !== 'string' ? undefined : to === myMachine(s) ? 'this Mac' : s.fleet.machines?.[to as MachineId]?.name;
  return name ? `Not saved: the fleet is moving to ${name}.` : e.message;
}

const unsent = (d: ActionDeps, retry: () => void) => (e: Error) =>
  d.store.getState().showToast(unsaid(d, e), 'error', refused(e) ? undefined : { label: 'Try again', run: retry });

// false once the fleet refused it, for a field to put back what the fleet holds; one that never reached the fleet stays to send again
const saved = (d: ActionDeps, call: Promise<unknown>, retry: () => void): Promise<boolean> =>
  call.then(() => true, (e: Error) => { unsent(d, retry)(e); return !refused(e); });

export const saveLeaderInstructions = (d: ActionDeps, personal: string): Promise<boolean> =>
  saved(d, d.api.call('robot.leadership.set', { personal }), () => { void saveLeaderInstructions(d, personal); });

export const saveRobot = (d: ActionDeps, id: string, patch: Omit<Params<'robot.update'>, 'id'>): Promise<boolean> =>
  saved(d, d.api.call('robot.update', { id, ...patch }), () => { void saveRobot(d, id, patch); });

// a context write carries the whole list, so a failed one is only reported: sent again later it could drop items added meanwhile
export const saveRobotContext = (d: ActionDeps, id: string, context: ContextItem[], removed?: string): void => {
  d.api.call('robot.update', { id, context, ...(removed && { removed: [removed] }) }).catch(toast(d));
};

export const reviveRobot = (d: ActionDeps, id: string): Promise<boolean> =>
  d.api.call('robot.revive', { id }).then(() => true, (e: Error) => { toast(d)(e); return false; });

// a move stopped after its commit runs on from the step it stopped at
export const retryMove = (d: ActionDeps, moveId: string): Promise<void> =>
  d.api.call('robot.moveRetry', { moveId }).then(() => {}, toast(d));

// a new session in the terminal's folder, told what the session that could not resume held
export const startFresh = (d: ActionDeps, id: string, second?: boolean): Promise<void> => {
  const c = d.store.getState().fleet.robots[id];
  const old = (second ? c?.second : c)?.agent;
  return d.api.call('robot.fresh', { id, ...(second && { term: 2 as const }) })
    .then(() => { if (c && old) d.store.getState().showToast(`${c.name} started fresh; ${keptSession(old)}`, 'ok'); }, toast(d));
};

// the pane waits on the terminal it asked for, so a refusal closes that pane again and says why
export const openSecondTerminal = (d: ActionDeps, id: string): void => {
  d.api.call('robot.second', { id }).catch((e: Error) => {
    const s = d.store.getState();
    const c = s.fleet.robots[id];
    if (c && !c.second) s.setPanes(id, withoutSecond(panesOf(s, id)));
    toast(d)(e);
  });
};

export const saveIsland = (d: ActionDeps, id: string, patch: Omit<Params<'island.update'>, 'id'>): Promise<boolean> =>
  islandFrozen(d) ? Promise.resolve(false) : saved(d, d.api.call('island.update', { id, ...patch }), () => { void saveIsland(d, id, patch); });

export const saveIslandContext = (d: ActionDeps, id: string, context: ContextItem[], removed?: string): void => {
  if (islandFrozen(d)) return;
  d.api.call('island.update', { id, context, ...(removed && { removed: [removed] }) }).catch(toast(d));
};

export const deleteIsland = (d: ActionDeps, id: string): void => {
  if (islandFrozen(d)) return;
  d.api.call('island.delete', { id }).catch(toast(d));
};

// everything the robot started ends; opening it again resumes its session, and one svalld cannot resume is refused
// a sleep the machine refuses says why as information, as the menu does for one it knows cannot sleep
export const sleepRobot = (d: ActionDeps, id: string): Promise<void> =>
  d.api.call('robot.sleep', { id }).then(() => {}, (e: Error) => (refused(e) ? d.store.getState().showToast(e.message, 'info') : toast(d)(e)));

export const saveEntityField = (d: ActionDeps, r: FieldRef, value: string): Promise<boolean> =>
  (r.tier === 'robot' ? saveRobot(d, r.id, { note: value })
    : saveIsland(d, r.id, r.field === 'note' ? { description: value } : { instructions: value }));

export const activateBrowserTab = (d: ActionDeps, id: string, tab: string): void => { d.api.fire('browser.activate', { id, tab }); };

export const closeBrowserTab = (d: ActionDeps, id: string, tab: string): void => { d.api.fire('browser.close', { id, tab }); };

export const setScribe = (d: ActionDeps, enabled: boolean): void => {
  d.api.call('scribe.set', { enabled }).catch(toast(d));
};

// placing rides the scribe's passes, so turning it on turns on a scribe that is off
export const setPlacing = (d: ActionDeps, enabled: boolean): void => {
  const f = d.store.getState().fleet;
  if (enabled && (f.scribeOff || f.scribeAsk)) setScribe(d, true);
  d.api.call('placing.set', { enabled }).catch(toast(d));
};

// one scribe pass that only moves robots to the columns their work is at, Auto-place on or off
export async function placeNow(d: ActionDeps): Promise<void> {
  d.store.getState().setPlacingNow(true);
  try {
    const { lines } = await d.api.call('scribe.sweep', { columns: true });
    const moved = lines.filter((l) => l.includes('  column: ')).length;
    const failed = lines.filter((l) => l.includes('  failed: ')).length;
    const text = moved ? `Moved ${moved} robot${moved === 1 ? '' : 's'}` : 'Every robot is in its column';
    d.store.getState().showToast(failed ? `${text}; the scribe failed on ${failed}` : text, failed ? 'error' : 'ok');
  } catch (e) {
    toast(d)(e as Error);
  } finally {
    d.store.getState().setPlacingNow(false);
  }
}

export const setWorktrees = (d: ActionDeps, enabled: boolean): void => {
  d.api.call('worktrees.set', { enabled }).catch(toast(d));
};

export const setMainAgent = (d: ActionDeps, agent: AgentKind): void => {
  d.api.call('mainAgent.set', { agent }).catch(toast(d));
};

export const setScribeAgent = (d: ActionDeps, agent: AgentKind | null): void => {
  d.api.call('scribeAgent.set', { agent }).catch(toast(d));
};

export const setModel = (d: ActionDeps, of: 'scribe' | 'home', agent: AgentKind, model: string | undefined): void => {
  d.api.call('model.set', { of, agent, model }).catch(toast(d));
};

// The Dock counts all configured fleets on this Mac, including ones with no window open.
export async function listFleets({ api, store }: ActionDeps) {
  const { fleets } = await api.call('fleets.list', {});
  store.getState().setMultipleFleets(fleets.length > 1);
  return fleets;
}

// only the label changes, and the window title with it; a refusal is the caller's to show
export const renameFleet = async (d: Pick<Deps, 'api' | 'bridge'>, name: string): Promise<void> => {
  await d.api.call('fleet.rename', { name });
  d.bridge.send({ type: 'retitle' });
};

export const setContextNotice = (d: ActionDeps, pct: number): void => {
  d.api.call('contextNotice.set', { pct }).catch(toast(d));
};

export const setDormancy = (d: ActionDeps, hours: number): void => {
  d.api.call('dormancy.set', { hours }).catch(toast(d));
};

// the daemon holds the only answer, and `svall mobile` can change it while the app is open
export const loadMobileStatus = (d: ActionDeps): Promise<void> =>
  d.api.call('mobile.get', {}).then((m) => d.store.getState().setMobile(m)).catch(() => {});

// a link that cannot be made comes back as a status carrying the reason, not as a rejection;
// the open phone panel says that reason itself, where a toast would cover it
export const serveFleet = (d: ActionDeps, enabled: boolean): Promise<void> =>
  d.api.call('mobile.set', { enabled })
    .then((m) => {
      d.store.getState().setMobile(m);
      const problem = m.error ? phoneProblem(m) : undefined;
      // what no open pane says yet: the panel left while the link was starting
      if (problem && !phoneSaid()) d.store.getState().showToast({ text: /\w$/.test(problem.line) ? `${problem.line}.` : problem.line, fix: problem.fix, run: problem.run, raw: problem.raw });
    })
    .catch(toast(d));
