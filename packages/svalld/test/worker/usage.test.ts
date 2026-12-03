import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentKind, Robot, SpendSnapshot, UsageSnapshot } from '@svall/protocol';
import { dispatch } from '../../src/api/methods.js';
import { mergeUsage } from '../../src/usage/merge.js';
import { placed, robot, stopWorlds, until, world } from '../placement/world.js';

afterEach(stopWorlds);

// a robot whose agent runs in its pane, its transcript at `file`
const running = (make: typeof robot, id: string, kind: AgentKind, file: string): Robot =>
  make({ id, tmux: { windowId: '@1', paneId: '%1' }, agent: { kind, sessionId: 's', status: 'idle', lastActivityAt: 0, transcriptPath: file } });

// a codex rollout whose last turn, at `at`, reports its primary window at `pct`
const rollout = (pct: number, at: string): string => JSON.stringify({
  timestamp: at, type: 'event_msg',
  payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 10 }, model_context_window: 100 }, rate_limits: { primary: { used_percent: pct, window_minutes: 300 } } },
}) + '\n';
// the home's robot took the newer turn, which a worker reading it would show
const tails = { '/w1/c_1.jsonl': rollout(40, '2026-10-25T12:00:00.000Z'), '/mac/c_h.jsonl': rollout(90, '2026-10-25T13:00:00.000Z') };
const session: UsageSnapshot = { available: true, windows: [{ key: 'session', label: 'Session', pct: 10 }] };
// a claude robot on the home beside a codex one on w1, as both stores hold them
const fleet = { c_m: running(robot, 'c_m', 'claude', '/mac/c_m.jsonl'), c_1: running(placed, 'c_1', 'codex', '/w1/c_1.jsonl') };

const linked = async (w: ReturnType<typeof world>): Promise<void> => {
  await w.link();
  await until(() => { if (!w.worker.connection.connected()) throw new Error('w1 is not linked yet'); });
};

describe('usage across machines', () => {
  it('a worker reads codex windows off its own robots\' rollouts and leaves the home\'s robots alone', async () => {
    const w = world({ worker: { robots: { c_1: running(placed, 'c_1', 'codex', '/w1/c_1.jsonl'), c_h: running(robot, 'c_h', 'codex', '/mac/c_h.jsonl') } }, usage: { tails } });
    const usage = w.worker.usage;
    expect(await usage()).toMatchObject({ available: true, windows: [{ key: 'codex:primary', pct: 40, at: Date.parse('2026-10-25T12:00:00.000Z') }] });
  });

  it('a window more than one machine reads off a transcript shows the newest reading, in the home\'s place', () => {
    const codex = (pct: number, at?: number) => ({ key: 'codex:primary', label: 'Codex 5 hours', pct, ...(at && { at }) });
    const home: UsageSnapshot = { available: true, windows: [{ key: 'session', label: 'Session', pct: 10 }, codex(5, 1_000)] };
    expect(mergeUsage(home, [{ available: true, windows: [codex(40, 3_000)] }, { available: true, windows: [codex(60, 2_000)] }]).windows)
      .toEqual([{ key: 'session', label: 'Session', pct: 10 }, codex(40, 3_000)]);
    expect(mergeUsage(home, [{ available: true, windows: [codex(40, 500)] }]).windows).toEqual(home.windows);
    // a window read live was read as the panel asked, so the home's stands
    expect(mergeUsage({ available: true, windows: [codex(5)] }, [{ available: true, windows: [codex(40, 3_000)] }]).windows).toEqual([codex(5)]);
  });

  it('the home\'s usage.get carries a worker\'s codex window beside its own claude windows, home first where keys meet', async () => {
    expect(mergeUsage({ available: true, windows: [{ key: 'session', label: 'Session', pct: 10 }, { key: 'codex:primary', label: 'Codex', pct: 5 }] }, [{ available: true, windows: [{ key: 'codex:primary', label: 'Codex', pct: 40 }, { key: 'codex:secondary', label: 'Codex 7 days', pct: 3 }] }]).windows.map((w) => [w.key, w.pct]))
      .toEqual([['session', 10], ['codex:primary', 5], ['codex:secondary', 3]]);
    const claude = vi.fn(async () => session);
    const w = world({ home: { robots: fleet }, worker: { robots: fleet }, usage: { claude, tails } });
    await linked(w);
    expect(await dispatch({ id: 1, method: 'usage.get', params: {} }, w.home.ctx))
      .toMatchObject({ result: { available: true, windows: [{ key: 'session', pct: 10 }, { key: 'codex:primary', pct: 40 }] } });
    // w1 leaves the home's claude robot to the home, so Claude's login is asked once, by the home
    expect(claude).toHaveBeenCalledTimes(1);
  });

  it('merges plan limits as available when a running machine\'s are, and idle when every machine is', () => {
    const idle: UsageSnapshot = { available: true, idle: true, windows: [] };
    const codex = [{ key: 'codex:primary', label: 'Codex', pct: 40 }];
    expect(mergeUsage(idle, [idle])).toEqual(idle);
    expect(mergeUsage(session, [idle])).toEqual(session);
    expect(mergeUsage({ available: false, windows: [] }, [{ available: true, windows: codex }])).toEqual({ available: true, windows: codex });
    // an idle machine asks no plan, so it says nothing of whether plan limits apply
    expect(mergeUsage({ available: false, windows: [] }, [idle])).toEqual({ available: false, windows: [] });
    expect(mergeUsage(idle, [{ available: false, windows: [] }])).toEqual({ available: false, windows: [] });
  });

  it('windows read under different logins each stand, and one login\'s merge as one', () => {
    const week = (account: string, pct: number) => ({ key: 'week', label: 'Week', pct, account });
    const codex = (account: string, pct: number, at: number) => ({ key: 'codex:primary', label: 'Codex 5 hours', pct, at, account });
    expect(mergeUsage({ available: true, windows: [week('d@x.io', 98)] }, [{ available: true, windows: [week('r@x.io', 33), codex('r@x.io', 1, 2_000)] }]).windows)
      .toEqual([week('d@x.io', 98), week('r@x.io', 33), codex('r@x.io', 1, 2_000)]);
    expect(mergeUsage({ available: true, windows: [week('r@x.io', 98)] }, [{ available: true, windows: [week('r@x.io', 33)] }]).windows).toEqual([week('r@x.io', 98)]);
    // a newer reading of another login's window is that login's, not a newer one of this
    expect(mergeUsage({ available: true, windows: [codex('d@x.io', 5, 1_000)] }, [{ available: true, windows: [codex('r@x.io', 40, 3_000)] }]).windows)
      .toEqual([codex('d@x.io', 5, 1_000), codex('r@x.io', 40, 3_000)]);
    // a window whose login is unknown is no known login's, on whichever machine it was read
    const unknown = { key: 'week', label: 'Week', pct: 50 };
    expect(mergeUsage({ available: true, windows: [unknown] }, [{ available: true, windows: [week('r@x.io', 33)] }]).windows).toEqual([unknown, week('r@x.io', 33)]);
    expect(mergeUsage({ available: true, windows: [week('r@x.io', 33)] }, [{ available: true, windows: [unknown] }]).windows).toEqual([week('r@x.io', 33), unknown]);
  });

  it('the home\'s usage.get shows a worker\'s Claude login beside its own when they differ', async () => {
    const week = (account: string, pct: number): UsageSnapshot => ({ available: true, windows: [{ key: 'week', label: 'Week', pct, account }] });
    const robots = { c_m: fleet.c_m, c_2: running(placed, 'c_2', 'claude', '/w1/c_2.jsonl') };
    const w = world({ home: { robots }, worker: { robots }, usage: { claude: async () => week('d@x.io', 98), workerClaude: async () => week('r@x.io', 33) } });
    await linked(w);
    expect(await dispatch({ id: 1, method: 'usage.get', params: {} }, w.home.ctx))
      .toEqual({ id: 1, result: { available: true, windows: [...week('d@x.io', 98).windows, ...week('r@x.io', 33).windows] } });
  });

  it('the home\'s spend.get adds a worker\'s tokens and cost, read over the home\'s days, to its own', async () => {
    const spend = (cost: number, output: number): SpendSnapshot => {
      const p = { tokens: { input: 0, output, cacheRead: 0, cacheWrite: 0 }, costUsd: cost, unpriced: [] };
      return { today: p, week: p, priced: true };
    };
    let asked: unknown;
    const w = world({ home: { robots: fleet }, worker: { robots: fleet }, far: { 'spend.get': async (p: unknown) => { asked = p; return spend(2, 20); } } });
    await linked(w);
    const span = { today: 5_000, week: 1_000 };
    expect(await dispatch({ id: 1, method: 'spend.get', params: { span } }, { ...w.home.ctx, spend: async () => spend(1, 10) })).toEqual({ id: 1, result: spend(3, 30) });
    // the worker counts over the home's days
    expect(asked).toEqual({ span });
  });

  it('a worker that does not answer leaves the home\'s windows standing', async () => {
    const w = world({ home: { robots: fleet }, worker: { robots: fleet }, far: { 'usage.get': () => new Promise(() => {}) }, usage: { claude: async () => session, tails } });
    await linked(w);
    const asked = Date.now();
    expect(await dispatch({ id: 1, method: 'usage.get', params: {} }, w.home.ctx)).toEqual({ id: 1, result: session });
    // within the 5 s budget plus a loaded machine's slack, well short of a link call's own 30 s
    expect(Date.now() - asked).toBeLessThan(15_000);
  }, 25_000);

  it('a worker whose answer is not a usage reading is left out, and the home\'s windows answer', async () => {
    const w = world({ home: { robots: fleet }, worker: { robots: fleet }, far: { 'usage.get': async () => ({ available: true }) }, usage: { claude: async () => session, tails } });
    await linked(w);
    expect(await dispatch({ id: 1, method: 'usage.get', params: {} }, w.home.ctx)).toEqual({ id: 1, result: session });
  });
});
