import { describe, expect, it } from 'vitest';
import { emptyState, type ContextItem, type MachineId } from '@svall/protocol';
import { arrowFrom, boardColumns, placesOf, robotsByPriority, robotsOf, contextPctOf, countsByStatus, DISPLAY_STATUSES, firstOfNextIsland, homeIsland, inReview, isMonitoring, islandStatus, islandsSorted, isUnread, isVeiled, mainPr, needYou, neighbor, placingAsking, resumeErrorOf, scribePlaces, selectedOf, slotStatus, statusOf, stripOrder, subagentCount, waitsOnPhone, wantsUser } from '../src/selectors.js';
import { chr, fleet } from './fixtures.js';

describe('selectors', () => {
  it('says how many need you, one in the singular', () => {
    expect([needYou(1), needYou(2)]).toEqual(['1 needs you', '2 need you']);
  });

  it('orders islands by name and robots by slot', () => {
    expect(islandsSorted(fleet()).map((i) => i.id)).toEqual(['i_a', 'i_b', 'i_e', 'home']);
    expect(robotsOf(fleet(), 'i_b').map((c) => c.id)).toEqual(['c0', 'c1']);
    expect(stripOrder(fleet()).map((c) => c.id)).toEqual(['c2', 'c0', 'c1']);
  });
  it('puts islands a drag has ordered first, and the rest after them by name', () => {
    const f = fleet();
    f.islands.i_e.order = 0;
    f.islands.i_b.order = 1;
    expect(islandsSorted(f).map((i) => i.id)).toEqual(['i_e', 'i_b', 'i_a', 'home']);
    expect(stripOrder(f).map((c) => c.id)).toEqual(['c0', 'c1', 'c2']);
  });
  it('works out a crew and the strip once per fleet', () => {
    const f = fleet();
    expect(robotsOf(f, 'i_b')).toBe(robotsOf(f, 'i_b'));
    expect(stripOrder(f)).toBe(stripOrder(f));
    expect(robotsOf({ ...f }, 'i_b')).not.toBe(robotsOf(f, 'i_b'));
  });
  it('walks neighbours across the fleet in strip order with wrap-around', () => {
    expect(neighbor(fleet(), 'c1', 1)?.c.id).toBe('c2');
    expect(neighbor(fleet(), 'c0', -1)?.c.id).toBe('c2');
    expect(neighbor(fleet(), 'c2', 1)?.c.id).toBe('c0');
    expect(neighbor(fleet(), 'c2', -1)?.c.id).toBe('c1');
    expect(neighbor(fleet(), undefined, 1)?.c.id).toBe('c2');
    expect(neighbor(emptyState(), undefined, 1)).toBeUndefined();
  });
  it('jumps to the first robot of the next non-empty island', () => {
    expect(firstOfNextIsland(fleet(), 'c2')?.id).toBe('c0');
    expect(firstOfNextIsland(fleet(), 'c1')?.id).toBe('c2');
    expect(firstOfNextIsland(fleet(), undefined)?.id).toBe('c2');
  });
  it('skips collapsed islands when walking and jumping', () => {
    const f = fleet();
    f.islands.i_b.collapsed = true;
    expect(neighbor(f, 'c2', 1)).toBeUndefined();
    expect(neighbor(f, 'c0', 1)?.c.id).toBe('c2');
    expect(firstOfNextIsland(f, 'c2')?.id).toBe('c2');
    expect(firstOfNextIsland(f, 'c0')?.id).toBe('c2');
    f.islands.i_a.collapsed = true;
    expect(neighbor(f, 'c2', -1)).toBeUndefined();
    expect(firstOfNextIsland(f, undefined)).toBeUndefined();
  });
  it('walks the sidebar rows: the starred while their section is open, then each open island, a starred robot in both', () => {
    const f = fleet();
    f.robots.c0.star = 0;
    const walk = (id: string, step: 1 | -1, onStar = false) => { const r = neighbor(f, id, step, true, onStar); return r && `${r.c.id}${r.starred ? '*' : ''}`; };
    expect(walk('c2', 1)).toBe('c0');
    expect(walk('c0', 1)).toBe('c1');
    expect(walk('c1', 1)).toBe('c0*');
    expect(walk('c0', 1, true)).toBe('c2');
    expect(walk('c2', -1)).toBe('c0*');
    expect(walk('c0', -1, true)).toBe('c1');
    expect(walk('c1', -1)).toBe('c0');
    expect(neighbor(f, 'c2', 1)?.c.id).toBe('c0');
    f.islands.i_b.collapsed = true;
    expect(walk('c2', 1)).toBe('c0*');
    expect(walk('c0', 1)).toBe('c2');
    expect(neighbor(f, 'c2', 1)).toBeUndefined();
  });
  it('derives a display status', () => {
    expect(statusOf(chr('x', 'i', { x: 0, y: 0 }))).toBe('shell');
    expect(statusOf(chr('x', 'i', { x: 0, y: 0 }, { tmux: undefined, agent: { kind: 'claude', sessionId: 's', transcriptPath: 't', status: 'done', lastActivityAt: 0 } }))).toBe('done');
    expect(statusOf(chr('x', 'i', { x: 0, y: 0 }, { agent: { kind: 'claude', sessionId: 's', transcriptPath: 't', status: 'blocked', lastActivityAt: 0 } }))).toBe('blocked');
  });
  it('shows a robot moving between machines as moving, and one on a worker whose link is down as unknown', () => {
    const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
    const working = { agent: { kind: 'claude' as const, sessionId: 's', transcriptPath: 't', status: 'working' as const, lastActivityAt: 0 } };
    const f = { machines: { [vault]: { name: 'linus-vault', reachable: false, since: 0 } } };
    const placed = chr('x', 'i', { x: 0, y: 0 }, { ...working, machine: vault });
    expect(statusOf(placed, f)).toBe('unknown');
    expect(statusOf(placed)).toBe('working');
    expect(statusOf(placed, { machines: { [vault]: { ...f.machines[vault], reachable: true } } })).toBe('working');
    expect(statusOf(chr('x', 'i', { x: 0, y: 0 }, { ...working, moving: { id: 'mv_0123456789', to: vault, phase: 'bundle' } }))).toBe('moving');
    expect(statusOf({ ...placed, moving: { id: 'mv_0123456789', to: vault, phase: 'activate' } }, f)).toBe('moving');
  });
  it('asks nothing of the user for a robot last seen blocked on a worker out of reach', () => {
    const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
    const blocked = chr('x', 'i', { x: 0, y: 0 }, { machine: vault, agent: { kind: 'claude', sessionId: 's', transcriptPath: 't', status: 'blocked', lastActivityAt: 0 } });
    expect(wantsUser(blocked, { machines: { [vault]: { name: 'linus-vault', reachable: false, since: 0 } } })).toBe(false);
    expect(wantsUser(blocked, { machines: { [vault]: { name: 'linus-vault', reachable: true, since: 0 } } })).toBe(true);
  });
  it('a working robot with an open ask wants the user, one with only settled asks does not, and the phone counts neither', () => {
    const working = { kind: 'claude' as const, sessionId: 's', transcriptPath: 't', status: 'working' as const, lastActivityAt: 0 };
    const asking = chr('x', 'i', { x: 0, y: 0 }, { agent: working, asks: { next: 2, open: [{ n: 1, label: 'a', text: 'A?', at: 0 }] } });
    const settled = chr('x', 'i', { x: 0, y: 0 }, { agent: working, asks: { next: 2, open: [], settled: [{ n: 1, label: 'a', at: 0 }] } });
    expect(wantsUser(asking, {})).toBe(true);
    expect(wantsUser(settled, {})).toBe(false);
    expect(waitsOnPhone(asking, {})).toBe(false);
  });
  it('shows a robot with no window as idle, whatever turn or question its agent was left on', () => {
    for (const status of ['working', 'blocked'] as const) {
      expect(statusOf(chr('x', 'i', { x: 0, y: 0 }, { tmux: undefined, agent: { kind: 'claude', sessionId: 's', transcriptPath: 't', status, lastActivityAt: 0 } }))).toBe('idle');
    }
  });
  it('anything the page spreads over a surface hides it first', () => {
    const base = { namingRobot: false, missionPrompt: false, palette: false, closingRobot: undefined, resourcesOpen: false, hostOpen: false, fleet: fleet() };
    expect(isVeiled(base)).toBe(false);
    expect(isVeiled({ ...base, missionPrompt: true })).toBe(true);
    expect(isVeiled({ ...base, namingRobot: true })).toBe(true);
    expect(isVeiled({ ...base, palette: true })).toBe(true);
    expect(isVeiled({ ...base, closingRobot: 'c0' })).toBe(true);
    expect(isVeiled({ ...base, deletingIsland: 'i_e' })).toBe(true);
    expect(isVeiled({ ...base, hostOpen: true })).toBe(true);
    expect(isVeiled({ ...base, moveSheet: { id: 'c0' } })).toBe(true);
    expect(isVeiled({ ...base, fleet: { ...fleet(), scribeAsk: true } })).toBe(true);
    expect(isVeiled({ ...base, view: 'board', fleet: { ...fleet(), placingAsk: true } })).toBe(true);
    expect(isVeiled({ ...base, view: 'map', fleet: { ...fleet(), placingAsk: true } })).toBe(false);
  });
  it('veils while the resources shelf is open', () => {
    expect(isVeiled({ namingRobot: false, missionPrompt: false, palette: false, resourcesOpen: true, hostOpen: false, fleet: fleet() })).toBe(true);
  });
});

describe('arrowFrom', () => {
  // two rows as a crew of five stands: a, b, c above, d and e centred under them
  const grid = () => {
    const f = fleet();
    for (const [id, x, y] of [['a', 1, 1], ['b', 4, 1], ['c', 7, 1], ['d', 3, 5], ['e', 6, 5]] as const) f.robots[id] = chr(id, 'i_e', { x, y });
    f.robots.far = chr('far', 'i_b', { x: 10, y: 1 });
    return f;
  };
  const go = (id: string, arrow: 'up' | 'down' | 'left' | 'right', onMap = true) => arrowFrom(grid(), id, arrow, onMap)?.id;
  it('on the map moves to the nearest robot of the island the arrow points at', () => {
    expect(go('a', 'right')).toBe('b');
    expect(go('b', 'left')).toBe('a');
    expect(go('a', 'down')).toBe('d');
    expect(go('c', 'down')).toBe('e');
    expect(go('e', 'up')).toBe('c');
    expect(go('d', 'right')).toBe('e');
  });
  it('stops at the island\'s edge instead of wrapping or leaving it', () => {
    expect(go('a', 'left')).toBeUndefined();
    expect(go('a', 'up')).toBeUndefined();
    expect(go('c', 'right')).toBeUndefined();
    expect(go('e', 'down')).toBeUndefined();
  });
  it('on the board steps through the island in the sidebar\'s order', () => {
    expect(robotsOf(grid(), 'i_e').map((c) => c.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(go('c', 'down', false)).toBe('d');
    expect(go('c', 'right', false)).toBe('d');
    expect(go('c', 'up', false)).toBe('b');
    expect(go('c', 'left', false)).toBe('b');
    expect(go('a', 'up', false)).toBeUndefined();
    expect(go('e', 'down', false)).toBeUndefined();
  });
});

describe('placingAsking', () => {
  it('asks on the board only, and only once the scribe has its answer', () => {
    const asking = { ...fleet(), placingAsk: true as const };
    expect(placingAsking({ view: 'board', fleet: asking })).toBe(true);
    expect(placingAsking({ view: 'map', fleet: asking })).toBe(false);
    expect(placingAsking({ view: 'board', fleet: { ...asking, scribeAsk: true } })).toBe(false);
    expect(placingAsking({ view: 'board', fleet: asking, fleetPicker: 'bare' })).toBe(false);
    expect(placingAsking({ view: 'board', fleet: fleet() })).toBe(false);
  });
});

describe('scribePlaces', () => {
  it('places robots only while placing is on and the scribe runs', () => {
    expect(scribePlaces(fleet())).toBe(true);
    expect(scribePlaces({ ...fleet(), placingOff: true })).toBe(false);
    expect(scribePlaces({ ...fleet(), placingAsk: true })).toBe(false);
    expect(scribePlaces({ ...fleet(), scribeOff: true })).toBe(false);
    expect(scribePlaces({ ...fleet(), scribeAsk: true })).toBe(false);
  });
});

describe('selectedOf', () => {
  it('falls back from the selection to the focus to the first robot', () => {
    const f = fleet();
    expect(selectedOf({ fleet: f, selectedId: 'c1', focusedId: 'c0' })).toBe('c1');
    expect(selectedOf({ fleet: f, selectedId: 'gone', focusedId: 'c0' })).toBe('c0');
    expect(selectedOf({ fleet: f, selectedId: undefined, focusedId: undefined })).toBe('c2');
    expect(selectedOf({ fleet: emptyState(), selectedId: undefined, focusedId: undefined })).toBeUndefined();
  });
});

describe('board', () => {
  const agent = (status: 'working' | 'idle' | 'blocked' | 'done') => ({ kind: 'claude' as const, sessionId: 's', transcriptPath: '/t', status, lastActivityAt: 0 });
  const busy = () => {
    const f = fleet();
    f.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { agent: agent('idle') });
    f.robots.c1 = chr('c1', 'i_b', { x: 2, y: 1 }, { agent: agent('done'), unread: true });
    f.robots.c3 = chr('c3', 'i_b', { x: 3, y: 1 }, { agent: agent('done') });
    f.robots.c4 = chr('c4', 'i_a', { x: 2, y: 1 }, { agent: agent('blocked') });
    f.robots.c5 = chr('c5', 'i_a', { x: 3, y: 1 }, { tmux: undefined });
    return f;
  };
  it('orders robots by priority: blocked, done unread, working, idle, done seen, shell; ties in strip order', () => {
    expect(robotsByPriority(busy()).map((c) => c.id)).toEqual(['c4', 'c1', 'c0', 'c3', 'c2', 'c5']);
  });
  it('gives an island the status of its most pressing robot', () => {
    const f = busy();
    expect(islandStatus(f, 'i_a')).toBe('blocked');
    expect(islandStatus(f, 'i_b')).toBe('done');
    expect(islandStatus(f, 'i_e')).toBeUndefined();
  });
  it('fills each column in the sidebar order with the robots asked for, a robot in no known column in the first', () => {
    const f = fleet();
    f.robots.c0.column = 'review';
    f.robots.c1.column = 'gone';
    const ids = (cols: ReturnType<typeof boardColumns>) => cols.map((k) => [k.column.id, k.robots.map((c) => c.id)]);
    expect(ids(boardColumns(f, () => true, new Map()))).toEqual([['todo', ['c2', 'c1']], ['doing', []], ['review', ['c0']], ['done', []]]);
    expect(ids(boardColumns(f, (c) => c.islandId === 'i_b', new Map()))).toEqual([['todo', ['c1']], ['doing', []], ['review', ['c0']], ['done', []]]);
    expect(placesOf(f)).toEqual(new Map([['c0', 'review'], ['c1', 'todo'], ['c2', 'todo']]));
  });
  it('puts the robots that arrived at the top of their column, the latest first', () => {
    const f = fleet();
    const first = (arrived: Map<string, number>) => boardColumns(f, () => true, arrived)[0].robots.map((c) => c.id);
    f.robots.c0.column = 'todo';
    expect(first(new Map())).toEqual(['c2', 'c0', 'c1']);
    expect(first(new Map([['c1', 5]]))).toEqual(['c1', 'c2', 'c0']);
    expect(first(new Map([['c1', 5], ['c0', 9]]))).toEqual(['c0', 'c1', 'c2']);
  });
});

describe('countsByStatus', () => {
  it('lists every display status in a fixed order', () => {
    expect(DISPLAY_STATUSES).toEqual(['working', 'idle', 'blocked', 'done', 'shell']);
  });

  it('counts the fixture fleet as three shells', () => {
    expect(countsByStatus(fleet())).toEqual({ working: 0, idle: 0, blocked: 0, done: 0, shell: 3, moving: 0, unknown: 0 });
  });

  it('counts agents by agent status, a dormant one\'s too', () => {
    const agent = { kind: 'claude' as const, sessionId: 's', transcriptPath: '/t', status: 'working' as const, lastActivityAt: 0 };
    const f = fleet();
    f.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { agent });
    f.robots.c1 = chr('c1', 'i_b', { x: 2, y: 1 }, { agent: { ...agent, status: 'blocked' } });
    f.robots.c2 = chr('c2', 'i_a', { x: 1, y: 1 }, { tmux: undefined, agent: { ...agent, status: 'idle' } });
    expect(countsByStatus(f)).toEqual({ working: 1, idle: 1, blocked: 1, done: 0, shell: 0, moving: 0, unknown: 0 });
  });

  it('counts a robot on a worker out of reach as unknown', () => {
    const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
    const f = fleet();
    f.machines = { [vault]: { name: 'linus-vault', reachable: false, since: 0 } };
    f.robots.c0.machine = vault;
    expect(countsByStatus(f)).toEqual({ working: 0, idle: 0, blocked: 0, done: 0, shell: 2, moving: 0, unknown: 1 });
    expect(islandStatus(f, 'i_b')).toBe('unknown');
  });
});

describe('a window standing in for a far home', () => {
  const ME = '11111111-1111-4111-8111-111111111111' as MachineId;
  const via = { machine: ME, home: '22222222-2222-4222-8222-222222222222' as MachineId, name: 'studio' };
  const standing = () => {
    const f = fleet();
    for (const c of Object.values(f.robots)) { c.agent = { kind: 'claude', sessionId: 's', transcriptPath: 't', status: 'blocked', lastActivityAt: 0 }; c.islandId = 'i_a'; }
    return f;
  };

  it('reads a far robot as unknown in the counts and on its island, whatever the copy says', () => {
    const f = standing();
    expect(countsByStatus(f).blocked).toBe(Object.keys(f.robots).length);
    expect(countsByStatus(f, via).blocked).toBe(0);
    expect(countsByStatus(f, via).unknown).toBe(Object.keys(f.robots).length);
    expect(islandStatus(f, 'i_a')).toBe('blocked');
    expect(islandStatus(f, 'i_a', via)).toBe('unknown');
  });

  it('reads a robot on this Mac as it is, so it is the one its island wears', () => {
    const f = standing();
    f.robots.c1.machine = ME;
    expect(islandStatus(f, 'i_a', via)).toBe('blocked');
    expect(countsByStatus(f, via).blocked).toBe(1);
  });
});

describe('home island', () => {
  it('sorts last whatever its name, and is found by kind', () => {
    const f = fleet();
    expect(islandsSorted(f).map((i) => i.id)).toEqual(['i_a', 'i_b', 'i_e', 'home']);
    expect(homeIsland(f)?.id).toBe('home');
  });
  it('is the last stop of the island cycle', () => {
    const f = fleet();
    f.robots.c9 = chr('c9', 'home', { x: 1, y: 1 });
    expect(firstOfNextIsland(f, 'c1')?.id).toBe('c9');
    expect(firstOfNextIsland(f, 'c9')?.id).toBe('c2');
  });
});

describe('a robot with two sessions', () => {
  const agent = (status: 'working' | 'idle' | 'blocked' | 'done', contextPct?: number) =>
    ({ kind: 'claude' as const, sessionId: 's', transcriptPath: '/t', status, contextPct, lastActivityAt: 1 });
  const second = (a?: ReturnType<typeof agent>, unread = false) => ({ cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, agent: a, unread });
  const at = { x: 0, y: 0 };

  it('shows the most urgent of the two: blocked, working, done, idle, shell', () => {
    expect(statusOf(chr('c', 'i', at, { agent: agent('idle'), second: second(agent('working')) }))).toBe('working');
    expect(statusOf(chr('c', 'i', at, { agent: agent('working'), second: second(agent('blocked')) }))).toBe('blocked');
    expect(statusOf(chr('c', 'i', at, { agent: agent('done'), second: second(agent('working')) }))).toBe('working');
    expect(statusOf(chr('c', 'i', at, { agent: agent('idle'), second: second() }))).toBe('idle');
    expect(statusOf(chr('c', 'i', at, { tmux: undefined, second: second() }))).toBe('shell');
  });
  it('still tells the two apart', () => {
    const c = chr('c', 'i', at, { agent: agent('idle'), second: second(agent('working')) });
    expect(slotStatus(c, 1)).toBe('idle');
    expect(slotStatus(c, 2)).toBe('working');
  });
  it('reads a second terminal without a window as it does the main one, a turn or question left open as idle', () => {
    const dormant = { cwd: '/tmp', unread: false, revive: { command: 'codex resume s' } };
    expect(slotStatus(chr('c', 'i', at, { second: dormant }), 2)).toBe('shell');
    expect(slotStatus(chr('c', 'i', at, { second: { ...dormant, agent: agent('working') } }), 2)).toBe('idle');
    expect(statusOf(chr('c', 'i', at, { agent: agent('done'), second: { ...dormant, agent: agent('blocked') } }))).toBe('done');
  });
  it('reads the fuller context and either unread flag', () => {
    const c = chr('c', 'i', at, { agent: agent('idle', 20), second: second(agent('done', 71), true) });
    expect(contextPctOf(c)).toBe(71);
    expect(contextPctOf(chr('c', 'i', at))).toBeUndefined();
    expect(isUnread(c)).toBe(true);
    expect(wantsUser(c, fleet())).toBe(true);
  });
  it('monitors in either session count', () => {
    expect(isMonitoring(chr('c', 'i', at, { agent: { ...agent('idle'), monitors: ['m1'] } }))).toBe(true);
    expect(isMonitoring(chr('c', 'i', at, { agent: agent('idle'), second: { ...second(), agent: { ...agent('idle'), monitors: ['m1'] } } }))).toBe(true);
    expect(isMonitoring(chr('c', 'i', at, { agent: agent('idle'), second: second(agent('working')) }))).toBe(false);
  });
  it('counts the subagents of both sessions', () => {
    expect(subagentCount(chr('c', 'i', at, { agent: agent('idle') }))).toBe(0);
    expect(subagentCount(chr('c', 'i', at, { agent: { ...agent('working'), subagents: ['a1', 'a2'] }, second: { ...second(), agent: { ...agent('working'), subagents: ['b1'] } } }))).toBe(3);
  });
});

describe('the PR in review', () => {
  const pr = (n: number, prState?: ContextItem['prState']): ContextItem =>
    ({ kind: 'pr', ref: `https://github.com/o/r/pull/${n}`, label: `#${n}`, source: 'auto', prState });
  const issue: ContextItem = { kind: 'issue', ref: 'https://github.com/o/r/issues/3', label: '#3', source: 'auto' };
  const withLinks = (...context: ContextItem[]) => chr('c', 'i', { x: 0, y: 0 }, { context });

  it('is the first PR among the links, wherever the PR stands', () => {
    expect(mainPr(withLinks(issue, pr(7, 'open'), pr(8, 'open')))?.ref).toBe('https://github.com/o/r/pull/7');
    expect(mainPr(withLinks(issue))).toBeUndefined();
  });
  it('is in review only while open: not a draft, approved, sent back, merged, closed or unread', () => {
    expect(inReview(withLinks(pr(7, 'open')))).toBe(true);
    for (const s of ['draft', 'approved', 'changes', 'merged', 'closed', undefined] as const) expect(inReview(withLinks(pr(7, s)))).toBe(false);
  });
  it('goes by the main PR alone', () => {
    expect(inReview(withLinks(pr(7, 'draft'), pr(8, 'open')))).toBe(false);
  });
  it('is the branch PR the user added by hand, ahead of a PR the scribe found', () => {
    const found = { ...pr(5), source: 'scribe' as const }, added = { ...pr(7, 'open'), source: 'manual' as const };
    expect(mainPr(withLinks(found, added))).toBe(added);
    expect(inReview(withLinks(found, added))).toBe(true);
  });
});

describe('resumeErrorOf', () => {
  it("shows a dormant terminal's resume error whatever the fleet's config says", () => {
    expect(resumeErrorOf({ resumeError: 'claude did not come up' })).toBe('claude did not come up');
    expect(resumeErrorOf({ tmux: {}, resumeError: 'x' })).toBeUndefined();
  });
  it('shows nothing for a terminal there is not', () => {
    expect(resumeErrorOf(undefined)).toBeUndefined();
  });
});
