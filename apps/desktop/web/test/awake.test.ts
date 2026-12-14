import type { Agent, AgentStatus, Robot, FleetState, MobileStatus } from '@svall/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AWAKE_WINDOW_MS, awakeHold, followAwake, needOf, type Need } from '../src/awake.js';
import type { ToShell } from '../src/bridge.js';
import { createAppStore } from '../src/store/index.js';
import { fleet } from './fixtures.js';

const T0 = 1_000_000_000;
const agent = (status: AgentStatus, extra: Partial<Agent> = {}): Agent => ({ kind: 'claude', sessionId: 's', status, lastActivityAt: 0, ...extra });
const patch = (f: FleetState, id: string, p: Partial<Robot>): FleetState =>
  ({ ...f, robots: { ...f.robots, [id]: { ...f.robots[id]!, ...p } } });
const second = (status: AgentStatus, extra: Partial<Agent> = {}): Robot['second'] => ({ cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, agent: agent(status, extra), unread: false });
const phone = (login: string, since = 1) => ({ login, since });
const need = (o: Partial<Need> = {}): Need => ({ working: 0, shells: 0, waiting: 0, phones: 0, since: 0, ...o });
const mobile = (phones: { login: string; since: number }[]): MobileStatus => ({ serving: true, url: '', port: 1, logins: [], phones });

describe('needOf', () => {
  it('counts every agent at work, a second terminal\'s too, but not one whose window is gone', () => {
    let f = patch(fleet(), 'c0', { agent: agent('working'), second: second('working') });
    f = patch(f, 'c1', { agent: agent('working'), tmux: undefined });
    expect(needOf(f, [])).toMatchObject({ working: 2, shells: 0, waiting: 0, phones: 0 });
  });

  it('counts an agent whose turn left only shells running apart from the agents at work', () => {
    let f = patch(fleet(), 'c0', { agent: agent('working', { background: true, shellsOnly: true }) });
    f = patch(f, 'c1', { agent: agent('working', { background: true }) });
    expect(needOf(f, [])).toMatchObject({ working: 1, shells: 1 });
  });

  it('counts the shells of a turn that has since read done, until their window is gone', () => {
    let f = patch(fleet(), 'c0', { agent: agent('done', { background: true, shellsOnly: true }), unread: true });
    f = patch(f, 'c1', { agent: agent('idle', { background: true, shellsOnly: true }) });
    f = patch(f, 'c2', { agent: agent('idle', { background: true, shellsOnly: true }), tmux: undefined });
    expect(needOf(f, [])).toMatchObject({ working: 0, shells: 2, waiting: 1 });
  });

  it("counts a second terminal's shells while that terminal's window lives", () => {
    let f = patch(fleet(), 'c0', { agent: agent('idle'), second: second('done', { background: true, shellsOnly: true }) });
    f = patch(f, 'c1', { agent: agent('idle'), second: { ...second('done', { background: true, shellsOnly: true })!, tmux: undefined } });
    expect(needOf(f, [])).toMatchObject({ shells: 1 });
  });

  it('counts the robots blocked or done and unread, and the phones on the fleet', () => {
    let f = patch(fleet(), 'c0', { agent: agent('blocked') });
    f = patch(f, 'c1', { agent: agent('done'), unread: true });
    f = patch(f, 'c2', { agent: agent('done') });
    expect(needOf(f, [phone('me')])).toMatchObject({ working: 0, waiting: 2, phones: 1 });
  });

  it('does not count a robot whose only need is its open asks', () => {
    const f = patch(fleet(), 'c0', { agent: agent('idle'), asks: { next: 2, open: [{ n: 1, label: 'Install', text: 'User-level?', at: 1 }] } });
    expect(needOf(f, [])).toMatchObject({ waiting: 0 });
  });

  it('counts nothing of a robot that runs on a worker, which needs nothing of this Mac', () => {
    const W = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as NonNullable<Robot['machine']>;
    let f = patch(fleet(), 'c0', { agent: agent('working', { lastActivityAt: 500 }), second: second('working'), machine: W });
    f = patch(f, 'c1', { agent: agent('blocked'), machine: W });
    f = { ...f, machines: { [W]: { name: 'linus-vault', reachable: true, since: 0 } } };
    expect(needOf(f, [])).toEqual(need());
  });

  it('dates the need from the newest activity of any agent, in either terminal, or the newest phone', () => {
    let f = patch(fleet(), 'c0', { agent: agent('blocked', { lastActivityAt: 100 }) });
    f = patch(f, 'c1', { agent: agent('idle', { lastActivityAt: 200 }), second: second('idle', { lastActivityAt: 300 }) });
    expect(needOf(f, [phone('me', 250)]).since).toBe(300);
    expect(needOf(f, [phone('me', 250), phone('you', 400)]).since).toBe(400);
  });

  it('dates the need of an agent resumed at rest from that rest, not its resume', () => {
    const f = patch(fleet(), 'c0', { agent: agent('done', { lastActivityAt: 500, restingSince: 100 }), unread: true });
    expect(needOf(f, []).since).toBe(100);
  });
});

describe('awakeHold', () => {
  it('holds while agents work, named by how many, with no end', () => {
    expect(awakeHold(need({ working: 3 }), { mode: 'needs', now: T0 })).toEqual({ reason: '3 agents working' });
    expect(awakeHold(need({ working: 1, waiting: 2 }), { mode: 'working', now: T0 })).toEqual({ reason: '1 agent working' });
  });

  it('holds nothing when off, whatever the fleet needs', () => {
    expect(awakeHold(need({ working: 3, waiting: 1, shells: 1 }), { mode: 'off', now: T0 })).toBeUndefined();
  });

  it('holds a shell left running for the window in either mode, and a wait or a phone only while set to need you', () => {
    const until = T0 + AWAKE_WINDOW_MS;
    expect(awakeHold(need({ shells: 1, since: T0 }), { mode: 'working', now: T0 })).toEqual({ reason: '1 agent with a shell running', until });
    expect(awakeHold(need({ waiting: 2, shells: 1, phones: 1, since: T0 }), { mode: 'needs', now: T0 })).toEqual({ reason: '2 robots waiting on you', until });
    expect(awakeHold(need({ phones: 1, since: T0 }), { mode: 'needs', now: T0 })).toEqual({ reason: '1 phone connected', until });
    expect(awakeHold(need({ waiting: 1, phones: 1, since: T0 }), { mode: 'working', now: T0 })).toBeUndefined();
    expect(awakeHold(need({ since: T0 }), { mode: 'needs', now: T0 })).toBeUndefined();
  });

  it('lets go once the window after the last activity is over', () => {
    expect(awakeHold(need({ waiting: 1, shells: 1, since: T0 }), { mode: 'needs', now: T0 + AWAKE_WINDOW_MS })).toBeUndefined();
  });
});

describe('followAwake', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
  afterEach(() => { vi.useRealTimers(); });

  it('holds this Mac awake for no phone on a far home, whose link is that home\'s', () => {
    const { store, holds, stop } = setup(fleet());
    store.getState().setStatus('online');
    store.getState().setMobile(mobile([phone('a@b', T0)]));
    expect(holds().at(-1)).toBe('1 phone connected');
    store.getState().setVia({ machine: '11111111-1111-4111-8111-111111111111', home: '22222222-2222-4222-8222-222222222222', name: 'studio', online: true } as never);
    expect(holds().at(-1)).toBe(null);
    stop();
  });

  function setup(f?: FleetState) {
    const store = createAppStore();
    if (f) store.getState().setFleet(f);
    const sent: ToShell[] = [];
    const stop = followAwake({ store, bridge: { send: (m) => { sent.push(m); } } });
    const holds = () => sent.filter((m) => m.type === 'awake').map((m) => m.reason ?? null);
    return { store, holds, stop };
  }

  it('lets go of any hold first, then holds only while the daemon is in reach', () => {
    const { store, holds, stop } = setup(patch(fleet(), 'c0', { agent: agent('working', { lastActivityAt: T0 }) }));
    expect(holds()).toEqual([null]);
    store.getState().setStatus('online');
    store.getState().setStatus('offline');
    expect(holds()).toEqual([null, '1 agent working', null]);
    stop();
  });

  it('holds for the window after work ends in a wait, counted from the fleet, so a reload does not start it again', () => {
    const { store, holds, stop } = setup();
    store.getState().setStatus('online');
    store.getState().setFleet(patch(fleet(), 'c0', { agent: agent('working', { lastActivityAt: T0 }) }));
    vi.advanceTimersByTime(10 * 60_000);
    const done = patch(fleet(), 'c0', { agent: agent('done', { lastActivityAt: Date.now() }), unread: true });
    store.getState().setFleet(done);
    vi.advanceTimersByTime(20 * 60_000);
    const reloaded = setup(done);
    reloaded.store.getState().setStatus('online');
    vi.advanceTimersByTime(10 * 60_000 - 1);
    expect(holds()).toEqual([null, '1 agent working', '1 robot waiting on you']);
    expect(reloaded.holds()).toEqual([null, '1 robot waiting on you']);
    vi.advanceTimersByTime(1);
    expect(holds()).toEqual([null, '1 agent working', '1 robot waiting on you', null]);
    expect(reloaded.holds()).toEqual([null, '1 robot waiting on you', null]);
    stop();
    reloaded.stop();
  });

  it('holds for a server an agent left running only for the window, and for a phone that comes on, until turned off', () => {
    const { store, holds, stop } = setup(patch(fleet(), 'c0', { agent: agent('working', { background: true, shellsOnly: true, lastActivityAt: T0 }) }));
    store.getState().setStatus('online');
    vi.advanceTimersByTime(AWAKE_WINDOW_MS);
    expect(holds()).toEqual([null, '1 agent with a shell running', null]);
    store.getState().setMobile(mobile([phone('me', Date.now())]));
    vi.advanceTimersByTime(AWAKE_WINDOW_MS - 1);
    store.getState().setSettings({ keepAwake: 'off' });
    expect(holds()).toEqual([null, '1 agent with a shell running', null, '1 agent with a shell running', null]);
    stop();
  });

  it('looks again each minute, so a hold whose end passed while its timer stalled goes within a minute', () => {
    const { store, holds, stop } = setup(patch(fleet(), 'c0', { agent: agent('blocked', { lastActivityAt: T0 }) }));
    store.getState().setStatus('online');
    vi.setSystemTime(T0 + AWAKE_WINDOW_MS + 60 * 60_000);
    expect(holds()).toEqual([null, '1 robot waiting on you']);
    vi.advanceTimersByTime(60_000);
    expect(holds()).toEqual([null, '1 robot waiting on you', null]);
    stop();
  });
});
