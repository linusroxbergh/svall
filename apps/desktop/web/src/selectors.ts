import { byCell, byIslandOrder, columnOf, placingOn, shownAgent, starredOf, type AgentKind, type Column, type Robot, type ContextItem, type FleetState, type Island } from '@svall/protocol';
import { SINGLE, type Panes } from './panes.js';
import { startsBeside, unreachableOf, type Via } from './placement.js';
import type { View } from './store/ui.js';

export type DisplayStatus = 'working' | 'idle' | 'blocked' | 'done' | 'shell' | 'moving' | 'unknown';

// a stable identity, so a selector defaulting to "no CLIs found" does not retrigger on every render
export const NO_AGENTS: AgentKind[] = [];

export const islandsSorted = (f: Pick<FleetState, 'islands'>): Island[] => Object.values(f.islands).sort(byIslandOrder);

// the islands the map draws in the panned world; home is drawn in screen space, and a folded island not at all
export const mapIslands = (f: FleetState): Island[] => Object.values(f.islands).filter((i) => i.kind !== 'home' && !i.collapsed);

export const mapIslandsSorted = (f: FleetState): Island[] => mapIslands(f).sort(byIslandOrder);

export const homeIsland = (f: FleetState): Island | undefined => Object.values(f.islands).find((i) => i.kind === 'home');

// mission control's crew start with the home command; anywhere else a new robot is a shell
export const startOf = (f: FleetState, islandId: string): { command?: string } =>
  (f.islands[islandId]?.kind === 'home' ? { command: f.home.command } : f.newRobotStart === 'agent' ? { command: f.mainAgent ?? 'claude' } : {});

// a fleet object is replaced only by a patch or a snapshot, while every row's selector asks again on every store change
const crews = new WeakMap<FleetState, Map<string, Robot[]>>();
const strips = new WeakMap<FleetState, Robot[]>();

export const robotsOf = (f: FleetState, islandId: string): Robot[] => {
  let byIsland = crews.get(f);
  if (!byIsland) crews.set(f, (byIsland = new Map()));
  let crew = byIsland.get(islandId);
  if (!crew) byIsland.set(islandId, (crew = Object.values(f.robots).filter((c) => c.islandId === islandId).sort(byCell)));
  return crew;
};

// where a new robot starts when it takes another one's directory: the repo itself, never the worktree that one sits in
export const startCwd = (c: Robot): string => (c.repo?.isWorktree ? c.repo.mainRoot : c.cwd);

/** Where a new robot on the island starts, in the order tried: its folder, `base`'s or another robot's on the machine it starts on,
 *  the fleet's default. On a far home New robot takes over while the island names a folder elsewhere; off its home, the folder too. */
export function startCwds(f: FleetState, islandId: string, via?: Via, base?: Robot): string[] {
  if (f.islands[islandId]?.kind === 'home') return [f.home.cwd];
  const crew = robotsOf(f, islandId);
  const beside = [base, ...crew].find((c) => c?.islandId === islandId && (!via || startsBeside(c, via)));
  const folder = via && !via.online ? undefined : f.islands[islandId]?.folder;
  const fallback = !via || (via.online && !folder && !crew.some((c) => !startsBeside(c, via))) ? f.defaultCwd : undefined;
  return [...new Set([folder, beside && startCwd(beside), fallback].filter((p): p is string => !!p))];
}

export const islandCwd = (f: FleetState, islandId: string, via?: Via): string => startCwds(f, islandId, via)[0] ?? f.defaultCwd;

export const stripOrder = (f: FleetState): Robot[] => {
  let strip = strips.get(f);
  if (!strip) strips.set(f, (strip = islandsSorted(f).flatMap((i) => robotsOf(f, i.id))));
  return strip;
};

export const STARRED = 'sidebar.starred';

type SidebarRow = { c: Robot; starred: boolean };

const sidebarRows = (f: FleetState, starsOpen: boolean): SidebarRow[] => [
  ...(starsOpen ? starredOf(f).map((c) => ({ c, starred: true })) : []),
  ...islandsSorted(f).filter((i) => !i.collapsed).flatMap((i) => robotsOf(f, i.id).map((c) => ({ c, starred: false }))),
];

// the row before or after the selection's, wrapping around; a starred robot has a row in Starred and one on its island,
// `onStar` says which it is on, and the walk passes its other one
export function neighbor(f: FleetState, id: string | undefined, step: 1 | -1, starsOpen = false, onStar = false): SidebarRow | undefined {
  const rows = sidebarRows(f, starsOpen);
  const own = rows.findIndex((r) => r.c.id === id && r.starred === onStar);
  const i = own >= 0 ? own : rows.findIndex((r) => r.c.id === id);
  if (i < 0) return rows[0];
  const n = rows.length;
  for (let k = 1; k < n; k++) {
    const r = rows[(((i + step * k) % n) + n) % n];
    if (r.c.id !== id) return r;
  }
  return undefined;
}

export function firstOfNextIsland(f: FleetState, id: string | undefined): Robot | undefined {
  const islands = islandsSorted(f);
  const current = id ? f.robots[id]?.islandId : undefined;
  const i = islands.findIndex((x) => x.id === current);
  for (let k = 1; k <= islands.length; k++) {
    const island = islands[(i + k) % islands.length];
    const first = island.collapsed ? undefined : robotsOf(f, island.id)[0];
    if (first) return first;
  }
  return undefined;
}

export type Arrow = 'up' | 'down' | 'left' | 'right';

// the island-mate an arrow moves to: on the map the nearest whose cell lies that way, a cell aside costing two ahead;
// on the board, which draws no island, the one before or after in the sidebar
export function arrowFrom(f: FleetState, id: string, arrow: Arrow, onMap: boolean): Robot | undefined {
  const from = f.robots[id];
  if (!from) return undefined;
  const crew = robotsOf(f, from.islandId);
  const back = arrow === 'up' || arrow === 'left';
  if (!onMap) return crew[crew.indexOf(from) + (back ? -1 : 1)];
  const across = arrow === 'left' || arrow === 'right';
  let best: Robot | undefined, least = Infinity;
  for (const c of crew) {
    const dx = c.cell.x - from.cell.x, dy = c.cell.y - from.cell.y;
    const ahead = (back ? -1 : 1) * (across ? dx : dy), cost = ahead + 2 * Math.abs(across ? dy : dx);
    if (ahead > 0 && cost < least) { best = c; least = cost; }
  }
  return best;
}

// why a terminal that lies dormant could not resume
export const resumeErrorOf = (slot: { tmux?: unknown; resumeError?: string } | undefined): string | undefined =>
  slot && !slot.tmux ? slot.resumeError : undefined;

// one terminal's status: 1 is the main terminal, 2 the second
export const slotStatus = (c: Robot, term: 1 | 2): DisplayStatus => {
  const slot = term === 2 ? c.second : c;
  const s = (term === 2 ? c.second?.agent : shownAgent(c))?.status ?? 'shell';
  // with its window gone nothing runs and nothing waits on the user, whatever the agent last reported
  return slot && !slot.tmux && (s === 'working' || s === 'blocked') ? 'idle' : s;
};

// what the robot shows when its sessions differ: the one that needs the user soonest
const URGENCY: DisplayStatus[] = ['blocked', 'working', 'done', 'idle', 'shell'];

// a robot between machines is moving; given the fleet's machines, one on a machine out of reach is unknown
export const statusOf = (c: Robot, f?: Pick<FleetState, 'machines'>, via?: Via): DisplayStatus => {
  if (c.moving) return 'moving';
  if (f && unreachableOf(f, c, via)) return 'unknown';
  const all = c.second ? [slotStatus(c, 1), slotStatus(c, 2)] : [slotStatus(c, 1)];
  return URGENCY.find((s) => all.includes(s)) ?? 'shell';
};

/** A status as the window says it: a robot whose machine does not answer is not reachable, as its machine is. */
export const statusName = (s: DisplayStatus): string => (s === 'unknown' ? 'not reachable' : s === 'blocked' ? 'needs you' : s);
export const needYou = (n: number): string => `${n} ${n === 1 ? 'needs' : 'need'} you`;

export const isUnread = (c: Robot): boolean => c.unread || !!c.second?.unread;

export { contextPctOf } from '@svall/protocol';

export const DISPLAY_STATUSES: DisplayStatus[] = ['working', 'idle', 'blocked', 'done', 'shell'];

// what needs the user first: blocked, then finished and unread, then the rest by how alive they are
const PRIORITY: DisplayStatus[] = ['blocked', 'done', 'working', 'moving', 'idle', 'unknown', 'shell'];
export const priorityOf = (c: Robot, f: Pick<FleetState, 'machines'>, via?: Via): number => {
  const s = statusOf(c, f, via);
  return s === 'done' && !isUnread(c) ? PRIORITY.indexOf('idle') + 0.5 : PRIORITY.indexOf(s);
};

export function robotsByPriority(f: FleetState, via?: Via): Robot[] {
  const order = stripOrder(f);
  return order.map((c, i) => ({ c, i })).sort((a, b) => priorityOf(a.c, f, via) - priorityOf(b.c, f, via) || a.i - b.i).map((x) => x.c);
}

/** What the phone, its Home Screen badge and keep-awake count as waiting on the user: an unread turn, or an agent blocked on a question. */
export const waitsOnPhone = (c: Robot, f: Pick<FleetState, 'machines'>, via?: Via): boolean => isUnread(c) || statusOf(c, f, via) === 'blocked';
/** What the desktop marks as needing the user: what the phone counts, or open questions saved by a robot. */
export const wantsUser = (c: Robot, f: Pick<FleetState, 'machines'>, via?: Via): boolean => waitsOnPhone(c, f, via) || !!c.asks?.open.length;

// the PR the work is on: the branch's own, the one svalld reads a state for, else the first among the links
export const mainPr = (c: Robot): ContextItem | undefined =>
  c.context.find((it) => it.kind === 'pr' && it.prState) ?? c.context.find((it) => it.kind === 'pr');
export const inReview = (c: Robot): boolean => mainPr(c)?.prState === 'open';
export const isMonitoring = (c: Robot): boolean => Boolean(c.agent?.monitors?.length || c.second?.agent?.monitors?.length);
export const isShellRunning = (c: Robot): boolean => Boolean(c.agent?.shellsOnly || c.second?.agent?.shellsOnly);
export const subagentCount = (c: Robot): number => (c.agent?.subagents?.length ?? 0) + (c.second?.agent?.subagents?.length ?? 0);

// the island wears the status of its most pressing robot
export function islandStatus(f: FleetState, islandId: string, via?: Via): DisplayStatus | undefined {
  const first = robotsOf(f, islandId).reduce<Robot | undefined>((top, c) => (top && priorityOf(top, f, via) <= priorityOf(c, f, via) ? top : c), undefined);
  return first ? statusOf(first, f, via) : undefined;
}

export function countsByStatus(f: FleetState, via?: Via): Record<DisplayStatus, number> {
  const out = { working: 0, idle: 0, blocked: 0, done: 0, shell: 0, moving: 0, unknown: 0 };
  for (const c of Object.values(f.robots)) out[statusOf(c, f, via)] += 1;
  return out;
}

export const selectedOf = (s: { fleet: FleetState; selectedId?: string; focusedId?: string }): string | undefined => {
  if (s.selectedId && s.fleet.robots[s.selectedId]) return s.selectedId;
  if (s.focusedId && s.fleet.robots[s.focusedId]) return s.focusedId;
  return stripOrder(s.fleet)[0]?.id;
};

export type BoardColumn = { column: Column; robots: Robot[] };

// the board's columns left to right, each holding the robots `shown` keeps in the sidebar's order, except that one
// with an arrival number goes to the top, the highest first
export function boardColumns(f: FleetState, shown: (c: Robot) => boolean, arrived: ReadonlyMap<string, number>): BoardColumn[] {
  const cols = f.columns.map((column) => ({ column, robots: [] as Robot[] }));
  const byId = new Map(cols.map((k) => [k.column.id, k]));
  for (const c of stripOrder(f)) if (shown(c)) byId.get(columnOf(f, c).id)!.robots.push(c);
  for (const k of cols) k.robots.sort((a, b) => (arrived.get(b.id) ?? 0) - (arrived.get(a.id) ?? 0));
  return cols;
}

export const placesOf = (f: FleetState): Map<string, string> => new Map(Object.values(f.robots).map((c) => [c.id, columnOf(f, c).id]));

export const panesOf = (s: { ide: Record<string, { panes: Panes }> }, id: string | undefined): Panes => (id && s.ide[id]?.panes) || SINGLE;

// the home takes an ask's answer, so a window on the Mac's copy of its fleet is not asked, and its terminals draw
const reachesHome = (s: { via?: Via }): boolean => !s.via || !!s.via.online;

export const scribeAsking = (s: { fleet: FleetState; fleetPicker?: string; via?: Via }): boolean =>
  !!s.fleet.scribeAsk && !s.fleetPicker && reachesHome(s);

// the board asks about the scribe's placing once the scribe's own ask is answered
export const placingAsking = (s: { view?: View; fleet: FleetState; fleetPicker?: string; via?: Via }): boolean =>
  s.view === 'board' && !!s.fleet.placingAsk && !s.fleet.scribeAsk && !s.fleetPicker && reachesHome(s);

// placing rides the scribe's passes, so with the scribe off nothing places robots
export const scribePlaces = (f: FleetState): boolean => placingOn(f) && !f.scribeOff && !f.scribeAsk;

export const OPACITY_PANE = 'machine';
// the shell draws terminals and browser tabs above the page, so anything the page spreads over one
// only reads as on top once that surface is hidden. An overlay that covers a rect takes a cutout instead. The settings sheet
// veils them but on the pane whose sliders set their opacity, which has to be seen to be set, and there it takes a cutout
export const isVeiled = (s: { settingsOpen?: boolean; settingsPane?: string; homeSheet?: unknown; seedAsk?: true; view?: View; namingRobot: boolean; namingIsland?: unknown; missionPrompt: boolean; palette: boolean; archivingRobot?: string; closingRobot?: string; sleepingRobot?: string; deletingIsland?: string; deletingColumn?: string; fleetPicker?: string; moveSheet?: unknown; resourcesOpen: boolean; hostOpen: boolean; fleetUpgrade?: { state: string }; fleet: FleetState; via?: Via }): boolean =>
  s.namingRobot || !!s.namingIsland || s.missionPrompt || s.palette || s.archivingRobot !== undefined || s.closingRobot !== undefined || s.sleepingRobot !== undefined || s.deletingIsland !== undefined || s.deletingColumn !== undefined || s.fleetPicker !== undefined
  || s.moveSheet !== undefined || s.homeSheet !== undefined || s.seedAsk === true || s.resourcesOpen || s.hostOpen || s.fleetUpgrade?.state === 'asking' || scribeAsking(s) || placingAsking(s)
  || (s.settingsOpen === true && s.settingsPane !== OPACITY_PANE);

// the name a fleet's home directory gives it: ~/.svall (or ~/.svall-dev) is the private fleet, ~/.svall-work is work
export const directoryName = (home: string): string => {
  const base = home.replace(/\/+$/, '').split('/').pop() ?? '';
  return base === '.svall' || base === '.svall-dev' ? 'private' : base.replace(/^\.svall-(dev-)?/, '');
};
