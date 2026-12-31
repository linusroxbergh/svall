import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent, AgentKind, Robot } from '@svall/protocol';
import type { Proc } from '../src/dormancy.js';
import { Dormant } from '../src/errors.js';
import { Fleet } from '../src/fleet.js';
import { resolvePaths } from '../src/paths.js';
import type { LiveProc } from '../src/load/procs.js';
import { boot, cleanup, pane, SID, stopFleets, withAgent } from './fleet-boot.js';
import { cleanHomes, hasTmux, waitFor, waitForPolls } from './helpers.js';

const runIf = hasTmux() ? describe : describe.skip;

runIf('Fleet dormancy', () => {
  afterEach(async () => { await stopFleets(); cleanHomes(); });

  it('has every change on disk once it has stopped', async () => {
    const { fleet, home } = await boot();
    fleet.setDormancy(5);
    await fleet.stop();
    expect(JSON.parse(fs.readFileSync(resolvePaths(home).state, 'utf8')).dormantAfterHours).toBe(5);
  });

  it('waits on and kills only a pid that still runs its agent when it stops for a quit', async () => {
    const b = await boot();
    const { c } = await withAgent(b, 'claude');
    // the pid the agent had now runs another program, which the stop leaves be
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    let signal: string | null = null;
    other.on('exit', (_code, sig) => { signal = sig; });
    b.store.update((d) => { d.robots[c.id].agent!.pid = other.pid!; });
    b.procs.push({ pid: other.pid!, ppid: 1, pgid: other.pid!, args: 'sleep 30' });
    try {
      await b.fleet.stopAll();
      await new Promise((r) => setTimeout(r, 100));
      expect(signal).toBeNull();
      expect(b.store.state.robots[c.id].revive).toEqual({ command: `claude --resume ${SID}` });
    } finally {
      other.kill();
    }
  });

  describe('after a quit, reboot or crash', () => {
    const HOUR = 3_600_000;
    // a robot left dormant `ago` before now by what ended the fleet, with a resume that stays up unless `command` says otherwise
    const ended = async (b: Awaited<ReturnType<typeof boot>>, ago: number, agent: Partial<Agent> = {}, unread = false, command = 'sleep 600', backend: AgentKind = 'claude') => {
      const { c } = await withAgent(b, backend, 'sleep 600', backend);
      await b.tmux.killWindow(c.tmux!.windowId);
      await waitFor(() => b.store.state.robots[c.id].tmux === undefined);
      b.store.update((d) => {
        d.robots[c.id].revive = { command };
        d.robots[c.id].unread = unread;
        Object.assign(d.robots[c.id].agent!, { restingSince: Date.now() - ago, ...agent });
      });
      return c.id;
    };

    it('counts a robot a quit ends at rest from its last turn or look, and leaves out one mid-turn or at a shell', async () => {
      const b = await boot();
      const { c: rested } = await withAgent(b);
      const { c: looked } = await withAgent(b);
      const { c: busy } = await withAgent(b);
      const shell = await b.fleet.createRobot({ islandId: rested.islandId, cwd: '/tmp', command: 'sleep 600' });
      b.store.update((d) => {
        d.robots[rested.id].agent!.lastActivityAt = 1000;
        d.robots[looked.id].agent!.lastActivityAt = 1000;
        d.robots[busy.id].agent!.status = 'working';
      });
      const before = Date.now();
      b.fleet.markSeen(looked.id);
      await b.fleet.stopAll();
      const after = b.store.state.robots;
      expect(after[rested.id].agent?.restingSince).toBe(1000);
      expect(after[looked.id].agent?.restingSince).toBeGreaterThanOrEqual(before);
      expect(after[busy.id].agent?.restingSince).toBeUndefined();
      expect(after[busy.id].revive?.interrupted).toBe(true);
      expect(after[shell.id].agent).toBeUndefined();
      expect(JSON.parse(fs.readFileSync(resolvePaths(b.home).state, 'utf8')).robots[rested.id].agent.restingSince).toBe(1000);
    });

    it('counts a robot a reboot or crash ended at rest from its last turn, and leaves out one mid-turn', async () => {
      const b = await boot();
      const { c } = await withAgent(b);
      const { c: busy } = await withAgent(b);
      b.store.update((d) => {
        d.robots[c.id].agent!.lastActivityAt = 1000;
        d.robots[busy.id].agent!.status = 'working';
      });
      const state = structuredClone(b.store.state);
      await stopFleets();
      const again = await boot({ opening: true, state });
      const after = again.store.state.robots;
      expect(after[c.id].tmux).toBeUndefined();
      expect(after[c.id].agent?.restingSince).toBe(1000);
      expect(after[busy.id].agent?.restingSince).toBeUndefined();
      expect(after[busy.id].revive?.interrupted).toBe(true);
    });

    it('resumes a robot inside the limit as it was left, and leaves one past it or never marked dormant', async () => {
      const b = await boot({ resumeGapMs: 0 });
      b.fleet.setDormancy(20);
      const inside = await ended(b, 19 * HOUR, { status: 'done', prompt: 'API Error' }, true);
      const past = await ended(b, 21 * HOUR);
      const unmarked = await ended(b, HOUR, { restingSince: undefined });
      const since = b.store.state.robots[inside].agent!.restingSince;
      b.fleet.resumeResting();
      await b.fleet.settle();
      const after = b.store.state.robots;
      expect(after[inside].tmux).toBeDefined();
      expect(after[inside].unread).toBe(true);
      expect(after[inside].agent).toMatchObject({ status: 'done', prompt: 'API Error', restingSince: since });
      expect(b.fleet.readLast(inside)).toBe('[its last turn ended on an error: API Error]');
      expect(after[past].tmux).toBeUndefined();
      expect(after[past].agent?.restingSince).toBeUndefined();
      expect(after[unmarked].tmux).toBeUndefined();
    });

    it('opens a robot found past the limit as any other it opens', async () => {
      const b = await boot({ resumeGapMs: 0 });
      b.fleet.setDormancy(20);
      const past = await ended(b, 21 * HOUR, { status: 'done' }, true);
      b.fleet.resumeResting();
      await b.fleet.settle();
      const before = Date.now();
      await b.fleet.reviveRobot(past);
      const after = b.store.state.robots[past];
      expect(after.unread).toBe(false);
      expect(after.agent?.status).toBe('idle');
      expect(after.agent?.lastActivityAt).toBeGreaterThanOrEqual(before);
    });

    it('resumes any robot marked when no limit is set', async () => {
      const b = await boot({ resumeGapMs: 0 });
      b.fleet.setDormancy(0);
      const old = await ended(b, 1000 * HOUR);
      b.fleet.resumeResting();
      await b.fleet.settle();
      expect(b.store.state.robots[old].tmux).toBeDefined();
    });

    it('resumes the latest rest first, one at a time', async () => {
      const b = await boot({ resumeGapMs: 400 });
      const older = await ended(b, 3 * HOUR);
      const newer = await ended(b, HOUR);
      b.fleet.resumeResting();
      await waitFor(() => !!b.store.state.robots[newer].tmux);
      expect(b.store.state.robots[older].tmux).toBeUndefined();
      await waitFor(() => !!b.store.state.robots[older].tmux);
    });

    it('resumes no more once the fleet stops', async () => {
      const b = await boot({ resumeGapMs: 200 });
      const older = await ended(b, 3 * HOUR);
      const newer = await ended(b, HOUR);
      b.fleet.resumeResting();
      await waitFor(() => !!b.store.state.robots[newer].tmux);
      await b.fleet.stop();
      await b.fleet.settle();
      expect(b.store.state.robots[older].tmux).toBeUndefined();
      expect(b.store.state.robots[older].agent?.restingSince).toBeDefined();
    });

    it('forgets the rest of a robot whose resume fails, however it fails, and goes on to the next', async () => {
      const errors: string[] = [];
      const b = await boot({ resumeGapMs: 0, log: { info() {}, error: (m) => { errors.push(m); } } });
      const rejects = await ended(b, HOUR);
      const throws = await ended(b, 2 * HOUR);
      const next = await ended(b, 3 * HOUR);
      vi.spyOn(b.fleet, 'reviveRobot').mockRejectedValueOnce(new Error('no window')).mockImplementationOnce(() => { throw new Error('moving'); });
      b.fleet.resumeResting();
      await b.fleet.settle();
      expect(errors).toEqual(expect.arrayContaining([`resume ${rejects}: Error: no window`, `resume ${throws}: Error: moving`]));
      for (const id of [rejects, throws]) expect(b.store.state.robots[id].agent?.restingSince).toBeUndefined();
      expect(b.store.state.robots[next].tmux).toBeDefined();
    });

    it('takes a robot whose resume exits to its shell back to dormant, with its session, and logs it', async () => {
      const errors: string[] = [];
      const b = await boot({ resumeGapMs: 0, resumeMs: 300, log: { info() {}, error: (m) => { errors.push(m); } } });
      const id = await ended(b, HOUR, { status: 'done' }, true, `false ${SID}`);
      b.fleet.resumeResting();
      await waitFor(() => b.store.state.robots[id].resumeError !== undefined);
      const after = b.store.state.robots[id];
      expect(after.tmux).toBeUndefined();
      expect(after.revive?.command).toBe(`false ${SID}`);
      expect(after.agent).toMatchObject({ sessionId: SID, status: 'done' });
      expect(after.agent?.restingSince).toBeUndefined();
      expect(after.unread).toBe(true);
      expect(errors).toContain(after.resumeError);
    });

    it('waits out a shell slow to start, and the robot comes back as it was left', async () => {
      const b = await boot({ resumeGapMs: 0 });
      // Keep the shell in front until polls have seen it, as a slow rc file does.
      const ready = path.join(b.home, 'shell-ready');
      const go = path.join(b.home, 'shell-go');
      const id = await ended(b, HOUR, { status: 'done' }, true, `: ${SID}; : > '${ready}'; while [ ! -f '${go}' ]; do :; done; exec sleep 600`);
      const since = b.store.state.robots[id].agent!.restingSince;
      b.fleet.resumeResting();
      await b.fleet.settle();
      await waitFor(() => fs.existsSync(ready));
      await waitForPolls(b.fleet, 2);
      expect(b.store.state.robots[id].agent).toMatchObject({ status: 'done', restingSince: since });
      fs.writeFileSync(go, '');
      await waitFor(async () => (await b.tmux.listWindows()).find((w) => w.name === id)?.command === 'sleep');
      await b.fleet.onSocketEvent({ hook: { robotId: id, backend: 'claude', name: 'SessionStart', sessionId: SID, pid: 4242 } });
      expect(b.store.state.robots[id].agent).toMatchObject({ status: 'done', restingSince: since });
      expect(b.store.state.robots[id].unread).toBe(true);
    });

    it('stops watching a resume at a start once it has stayed up', async () => {
      const b = await boot({ resumeGapMs: 0, resumeMs: 200 });
      const id = await ended(b, HOUR, {}, false, `: ${SID}; sleep 600`);
      b.fleet.resumeResting();
      await waitFor(() => !!b.store.state.robots[id].tmux);
      await waitFor(() => !b.fleet['resuming'].has(id));
      expect(b.store.state.robots[id].tmux).toBeDefined();
      expect(b.store.state.robots[id].resumeError).toBeUndefined();
    });

    it('ends at the limit, or puts to sleep, a resumed Codex that has named no process', async () => {
      let list: Proc[] = [];
      const b = await boot({
        resumeGapMs: 0,
        readProcs: async () => list.map((p) => ({ pid: p.pid, ppid: p.ppid, start: 1, cpuNs: 0, mem: 0, path: p.args.split(' ')[0], args: p.args })),
        endOpts: { kill: () => {}, wait: async () => {} },
      });
      list = b.procs;
      const resumed = async () => {
        const id = await ended(b, HOUR, {}, false, 'sleep 600', 'codex');
        await b.fleet.reviveRobot(id, undefined, undefined, undefined, true);
        const pid = Number((await b.tmux.run('display', '-p', '-t', b.store.state.robots[id].tmux!.paneId, '#{pane_pid}')).trim());
        expect(b.store.state.robots[id].agent?.pid).not.toBe(pid);
        b.procs.splice(0, b.procs.length, { pid, ppid: 1, pgid: pid, args: `codex resume -c tui.resume_cwd=session ${SID}` });
        return id;
      };
      const put = await resumed();
      await b.fleet.sleepRobot(put);
      expect(b.store.state.robots[put].tmux).toBeUndefined();
      const due = await resumed();
      b.store.update((d) => { d.robots[due].agent!.restingSince = Date.now() - 13 * HOUR; });
      await b.fleet['endIdleAgents']();
      expect(b.store.state.robots[due].tmux).toBeUndefined();
    });

    it('takes a prompt or a hand to a robot still at rest as any revive', async () => {
      const b = await boot({ resumeGapMs: 0 });
      const prompted = await ended(b, HOUR, { status: 'done' }, true, `claude --resume ${SID}`);
      await b.fleet.run(prompted, 'go on', true);
      expect(await b.fleet.waitFor(prompted, ['done'], 100)).toBe('timeout');
      expect(b.store.state.robots[prompted].agent?.restingSince).toBeUndefined();
      expect(b.store.state.robots[prompted].unread).toBe(false);
      const opened = await ended(b, 13 * HOUR, { status: 'done' });
      await b.fleet.reviveRobot(opened);
      expect(b.store.state.robots[opened].agent).toMatchObject({ status: 'idle' });
      expect(b.store.state.robots[opened].agent?.restingSince).toBeUndefined();
      await b.fleet['endIdleAgents']();
      expect(b.store.state.robots[opened].tmux).toBeDefined();
    });

    it('leaves a robot whose folder is gone dormant where it was, and logs it', async () => {
      const errors: string[] = [];
      const b = await boot({ resumeGapMs: 0, log: { info() {}, error: (m) => { errors.push(m); } } });
      const id = await ended(b, HOUR);
      b.store.update((d) => { d.robots[id].cwd = '/nonexistent/folder'; });
      b.fleet.resumeResting();
      await b.fleet.settle();
      const after = b.store.state.robots[id];
      expect(after.tmux).toBeUndefined();
      expect(after.cwd).toBe('/nonexistent/folder');
      expect(after.agent?.restingSince).toBeUndefined();
      expect(errors).toContain(`resume ${id}: its folder /nonexistent/folder is gone`);
    });

    it('leaves a robot never prompted dormant, with no conversation to bring back', async () => {
      const b = await boot({ resumeGapMs: 0 });
      const id = await ended(b, HOUR, { transcriptPath: '/nonexistent/none.jsonl' }, false, `claude --resume ${SID}`);
      b.fleet.resumeResting();
      await b.fleet.settle();
      const after = b.store.state.robots[id];
      expect(after.tmux).toBeUndefined();
      expect(after.agent).toMatchObject({ sessionId: SID });
      expect(after.agent?.restingSince).toBeUndefined();
      expect(after.revive?.command).toBe(`claude --resume ${SID}`);
    });

    it('keeps the rest of a robot whose resume the fleet\'s stop cuts short', async () => {
      const b = await boot({ resumeGapMs: 0 });
      const id = await ended(b, HOUR);
      let fail!: (e: Error) => void;
      vi.spyOn(b.fleet, 'reviveRobot').mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
      b.fleet.resumeResting();
      await b.fleet.stop();
      fail(new Error('server gone'));
      await b.fleet.settle();
      expect(b.store.state.robots[id].agent?.restingSince).toBeDefined();
    });

    it('keeps counting from the first rest through another quit or crash', async () => {
      const b = await boot();
      const { c } = await withAgent(b);
      b.store.update((d) => { d.robots[c.id].agent!.restingSince = 1000; });
      const state = structuredClone(b.store.state);
      await b.fleet.stopAll();
      expect(b.store.state.robots[c.id].agent?.restingSince).toBe(1000);
      await stopFleets();
      const again = await boot({ opening: true, state });
      expect(again.store.state.robots[c.id].agent?.restingSince).toBe(1000);
    });

    it('leaves no daemon start\'s grace in the rest a quit keeps', async () => {
      const b = await boot();
      const { c } = await withAgent(b);
      b.store.update((d) => { d.robots[c.id].agent!.lastActivityAt = 1000; });
      await b.fleet.stop();
      const again = new Fleet({ ...b.fleet['deps'], pollMs: 60_000 });
      cleanup.push(() => again.stop());
      await again.start();
      await again.stopAll();
      expect(b.store.state.robots[c.id].agent?.restingSince).toBe(1000);
    });

    it('leaves a robot already dormant as it is at a restart', async () => {
      const b = await boot({ resumeGapMs: 0 });
      const id = await ended(b, HOUR, { restingSince: undefined });
      const state = structuredClone(b.store.state);
      await stopFleets();
      const again = await boot({ opening: true, state, resumeGapMs: 0 });
      again.fleet.resumeResting();
      await again.fleet.settle();
      expect(again.store.state.robots[id].tmux).toBeUndefined();
      expect(again.store.state.robots[id].agent?.restingSince).toBeUndefined();
    });

    it('keeps 2 s between resumes', async () => {
      const b = await boot();
      await ended(b, 3 * HOUR);
      await ended(b, HOUR);
      const real = b.fleet.reviveRobot.bind(b.fleet);
      const at: number[] = [];
      vi.spyOn(b.fleet, 'reviveRobot').mockImplementation((...args) => { at.push(Date.now()); return real(...args); });
      b.fleet.resumeResting();
      await waitFor(() => at.length === 2);
      expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(1990);
    });

    it('leaves one whose rest went while those before it came up', async () => {
      const b = await boot({ resumeGapMs: 200 });
      const older = await ended(b, 3 * HOUR);
      const newer = await ended(b, HOUR);
      b.fleet.resumeResting();
      await waitFor(() => !!b.store.state.robots[newer].tmux);
      b.store.update((d) => { delete d.robots[older].agent!.restingSince; });
      await b.fleet.settle();
      expect(b.store.state.robots[older].tmux).toBeUndefined();
    });

    it('leaves a moving robot, and one placed elsewhere, to their move and machine', async () => {
      const errors: string[] = [];
      const b = await boot({ resumeGapMs: 0, log: { info() {}, error: (m) => { errors.push(m); } } });
      const moving = await ended(b, HOUR);
      const placed = await ended(b, HOUR);
      b.store.update((d) => { d.robots[moving].moving = { id: 'mv_0123456789', to: '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a', phase: 'activate' } as never; });
      vi.spyOn(b.fleet as unknown as { runsHere(c: Robot): boolean }, 'runsHere').mockImplementation((c) => c.id !== placed);
      b.fleet.resumeResting();
      await b.fleet.settle();
      for (const id of [moving, placed]) {
        expect(b.store.state.robots[id].tmux).toBeUndefined();
        expect(b.store.state.robots[id].agent?.restingSince).toBeDefined();
      }
      expect(errors).toEqual([]);
    });
  });

  it('keeps every agent running while dormancy is off', async () => {
    const b = await boot();
    const { fleet, store } = b;
    const { c } = await withAgent(b);
    store.update((d) => { d.robots[c.id].agent!.lastActivityAt = 0; });
    fleet.setDormancy(0);
    await fleet['endIdleAgents']();
    expect(store.state.robots[c.id].tmux).toBeDefined();
    fleet.setDormancy(1);
    await fleet['endIdleAgents']();
    expect(store.state.robots[c.id].tmux).toBeUndefined();
  });

  it('leaves an agent whose pid is gone or runs another program, or whose launch a resume would change', async () => {
    const b = await boot();
    const { fleet, store, procs } = b;
    const { c, pid } = await withAgent(b);
    store.update((d) => { d.robots[c.id].agent!.lastActivityAt = 0; });
    for (const args of [undefined, 'vim notes.md', 'claude --dangerously-skip-permissions --disallowedTools Bash']) {
      procs.splice(0, procs.length, ...(args ? [{ pid, ppid: 1, pgid: pid, args }] : []));
      await fleet['endIdleAgents']();
      expect(store.state.robots[c.id].tmux).toBeDefined();
    }
    procs.splice(0, procs.length, { pid, ppid: 1, pgid: pid, args: 'claude' });
    await fleet['endIdleAgents']();
    expect(store.state.robots[c.id].tmux).toBeUndefined();
  });

  describe('sleepRobot', () => {
    // the agent's pid and args reach the fleet through the same list the sweep reads; nothing the sleep ends is signalled
    const live = (ps: Proc[]): LiveProc[] => ps.map((p) => ({ pid: p.pid, ppid: p.ppid, start: 1, cpuNs: 0, mem: 0, path: p.args.split(' ')[0], args: p.args }));
    const ended = { kills: 0, waits: 0, gate: Promise.resolve() };
    const reading = { hold: Promise.resolve() };
    const sleepBoot = (extra: { pollMs?: number } = {}) => {
      return boot({
        ...extra,
        readProcs: async () => { await reading.hold; return live(procsRef.list); },
        endOpts: { kill: () => { ended.kills++; }, wait: async () => { ended.waits++; await ended.gate; } },
      }).then((x) => { procsRef.list = x.procs; ended.kills = 0; ended.waits = 0; ended.gate = Promise.resolve(); reading.hold = Promise.resolve(); return x; });
    };
    const procsRef: { list: Proc[] } = { list: [] };
    it('archives a resting agent, closes its window and restores the same session asleep', async () => {
      const b = await sleepBoot();
      const { c, transcriptPath } = await withAgent(b);
      fs.writeFileSync(transcriptPath, JSON.stringify({ type: 'assistant', message: { content: 'Try the compact layout.' } }) + '\n');
      await b.fleet.archiveRobot(c.id);
      expect(await b.tmux.hasWindow(c.tmux!.windowId)).toBe(false);
      expect(b.store.state.robots[c.id]).toBeUndefined();
      const ref = b.store.state.archived![c.id];
      const restored = await b.fleet.archive.restore(ref);
      expect(restored.id).toBe(c.id);
      expect(restored.tmux).toBeUndefined();
      expect(restored.revive).toEqual({ command: `claude --resume ${SID}` });
    });

    it('puts a working robot to sleep without marking it interrupted', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      const windowId = c.tmux!.windowId;
      b.store.update((d) => { d.robots[c.id].agent!.status = 'working'; });
      await b.fleet.sleepRobot(c.id);
      const cur = b.store.state.robots[c.id];
      expect(cur.tmux).toBeUndefined();
      expect(cur.revive?.command).toBe(`claude --resume ${SID}`);
      expect(cur.revive?.interrupted).toBeUndefined();
      expect(await b.tmux.hasWindow(windowId)).toBe(false);
    });

    it('closes the second terminal with it', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      const second = (await b.fleet.openSecond(c.id)).second!.tmux!.windowId;
      await b.fleet.sleepRobot(c.id);
      expect(b.store.state.robots[c.id].second).toBeUndefined();
      expect(await b.tmux.hasWindow(second)).toBe(false);
    });

    it('closes a second terminal opened while it read the processes', async () => {
      const b = await sleepBoot({ pollMs: 60_000 });
      const { c } = await withAgent(b);
      let release!: () => void;
      reading.hold = new Promise<void>((r) => { release = r; });
      const sleeping = b.fleet.sleepRobot(c.id);
      const second = (await b.fleet.openSecond(c.id)).second!.tmux!.windowId;
      release();
      await sleeping;
      expect(b.store.state.robots[c.id].second).toBeUndefined();
      expect(await b.tmux.hasWindow(second)).toBe(false);
    });

    it('waits on no second agent whose pid now runs another program', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      await b.fleet.openSecond(c.id);
      const other = spawn('sleep', ['30'], { stdio: 'ignore' });
      let signal: string | null = null;
      other.on('exit', (_code, sig) => { signal = sig; });
      b.store.update((d) => { d.robots[c.id].second!.agent = { kind: 'claude', sessionId: SID, status: 'idle', lastActivityAt: 0, pid: other.pid! }; });
      b.procs.push({ pid: other.pid!, ppid: 1, pgid: other.pid!, args: 'sleep 30' });
      try {
        await b.fleet.sleepRobot(c.id);
        const done = await Promise.race([Promise.resolve(b.fleet['ending'].get(c.id)).then(() => true), new Promise((r) => setTimeout(() => r(false), 3000))]);
        expect(done).toBe(true);
        expect(signal).toBeNull();
      } finally {
        other.kill();
      }
    });

    it('waits on no dormant second terminal whose stale pid another agent now runs', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      const other = spawn('sleep', ['30'], { stdio: 'ignore' });
      let signal: string | null = null;
      other.on('exit', (_code, sig) => { signal = sig; });
      b.store.update((d) => {
        d.robots[c.id].second = { cwd: '/tmp', unread: false, revive: { command: `claude --resume ${SID}` }, agent: { kind: 'claude', sessionId: SID, status: 'idle', lastActivityAt: 0, pid: other.pid! } };
      });
      b.procs.push({ pid: other.pid!, ppid: 1, pgid: other.pid!, args: 'claude' });
      try {
        await b.fleet.sleepRobot(c.id);
        const done = await Promise.race([Promise.resolve(b.fleet['ending'].get(c.id)).then(() => true), new Promise((r) => setTimeout(() => r(false), 3000))]);
        expect(done).toBe(true);
        expect(signal).toBeNull();
      } finally {
        other.kill();
      }
    });

    it('refuses a robot it could not resume', async () => {
      const b = await sleepBoot();
      const { c, transcriptPath } = await withAgent(b);
      fs.rmSync(transcriptPath);
      const before = structuredClone(b.store.state.robots[c.id]);
      await expect(b.fleet.sleepRobot(c.id)).rejects.toMatchObject({ code: 'invalid', message: `${c.name} can't be put to sleep: its agent is not running or its conversation can't resume` });
      expect(b.store.state.robots[c.id]).toEqual(before);
      expect(await b.tmux.hasWindow(c.tmux!.windowId)).toBe(true);
      fs.writeFileSync(transcriptPath, '');
      await b.fleet.sleepRobot(c.id);
      await expect(b.fleet.sleepRobot(c.id)).rejects.toMatchObject({ code: 'invalid' });
    });

    it('leaves a slept robot asleep at the next start', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      b.store.update((d) => { d.robots[c.id].agent!.status = 'working'; });
      await b.fleet.sleepRobot(c.id);
      await b.fleet.resumeInterrupted();
      expect(b.store.state.robots[c.id].tmux).toBeUndefined();
    });
  
    it('leaves a robot a start resumed asleep at the next start, once put to sleep', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      b.store.update((d) => { d.robots[c.id].agent!.restingSince = Date.now(); });
      await b.fleet.sleepRobot(c.id);
      b.fleet.resumeResting();
      await b.fleet.settle();
      expect(b.store.state.robots[c.id].tmux).toBeUndefined();
    });

    it('makes a revive started right after wait for the agent and what it started to end', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      let release!: () => void;
      ended.gate = new Promise<void>((r) => { release = r; });
      await b.fleet.sleepRobot(c.id);
      const revived = b.fleet.reviveRobot(c.id);
      await new Promise((r) => setTimeout(r, 300));
      expect(b.store.state.robots[c.id].tmux).toBeUndefined();
      release();
      expect((await revived).tmux).toBeDefined();
    });

    it('lets one of two concurrent sleeps win, and ends the robot once', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      const waits = ended.waits;
      const [x, y] = await Promise.allSettled([b.fleet.sleepRobot(c.id), b.fleet.sleepRobot(c.id)]);
      expect([x.status, y.status].sort()).toEqual(['fulfilled', 'rejected']);
      expect((x.status === 'rejected' ? x : y as PromiseRejectedResult).reason).toMatchObject({ code: 'invalid' });
      await b.fleet['ending'].get(c.id);
      expect(ended.waits - waits).toBe(1);
    });

    it('leaves a second terminal that ran an agent dormant with the session it resumes and its launch flags, and closes its window', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      const { windowId: second, paneId } = (await b.fleet.openSecond(c.id)).second!.tmux!;
      const pid = Number((await b.tmux.run('display', '-p', '-t', paneId, '#{pane_pid}')).trim());
      b.procs.push({ pid, ppid: 1, pgid: pid, args: 'claude --effort xhigh' });
      const sessionId = '11111111-1111-4111-8111-111111111111';
      b.store.update((d) => { d.robots[c.id].second!.agent = { kind: 'claude', sessionId, transcriptPath: '/t', status: 'idle', lastActivityAt: 1, pid }; });
      await b.fleet.sleepRobot(c.id);
      expect(b.store.state.robots[c.id].second?.tmux).toBeUndefined();
      expect(b.store.state.robots[c.id].second?.revive).toEqual({ command: `claude --effort 'xhigh' --resume ${sessionId}` });
      expect(await b.tmux.hasWindow(second)).toBe(false);
    });

    it('gives no reconcile the windows it is closing, so a dormant second terminal is not taken back', async () => {
      const b = await sleepBoot();
      const { c } = await withAgent(b);
      await b.fleet.openSecond(c.id);
      b.store.update((d) => { d.robots[c.id].second!.agent = { kind: 'claude', sessionId: SID, transcriptPath: '/t', status: 'idle', lastActivityAt: 1 }; });
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      const kill = b.tmux.killWindow.bind(b.tmux);
      vi.spyOn(b.tmux, 'killWindow').mockImplementation(async (id) => { await held; await kill(id); });
      const sleeping = b.fleet.sleepRobot(c.id);
      await waitFor(() => b.store.state.robots[c.id].tmux === undefined);
      await b.fleet.reconcileNow();
      expect(b.store.state.robots[c.id].tmux).toBeUndefined();
      expect(b.store.state.robots[c.id].second?.tmux).toBeUndefined();
      release();
      await sleeping;
    });
  });

  it('leaves an agent with work in the background, or no transcript to resume from', async () => {
    const b = await boot();
    const { fleet, store, procs } = b;
    const { c, pid, transcriptPath } = await withAgent(b);
    store.update((d) => { d.robots[c.id].agent!.lastActivityAt = 0; });
    // a dev server the Bash tool started, in a process group of its own
    procs.push({ pid: 99_001, ppid: pid, pgid: 99_001, args: 'zsh -c pnpm dev' });
    await fleet['endIdleAgents']();
    expect(store.state.robots[c.id].tmux).toBeDefined();
    procs.pop();
    fs.rmSync(transcriptPath);
    await fleet['endIdleAgents']();
    expect(store.state.robots[c.id].tmux).toBeDefined();
  });

  it('leaves an agent with a second terminal open', async () => {
    const b = await boot();
    const { fleet, store } = b;
    const { c } = await withAgent(b);
    await fleet.openSecond(c.id);
    store.update((d) => { d.robots[c.id].agent!.lastActivityAt = 0; });
    await fleet['endIdleAgents']();
    expect(store.state.robots[c.id].tmux).toBeDefined();
    expect(store.state.robots[c.id].second).toBeDefined();
  });

  it('leaves an agent with a prompt held for it', async () => {
    const b = await boot();
    const { fleet, store } = b;
    const { c } = await withAgent(b);
    vi.spyOn(b.tmux, 'screen').mockResolvedValue(pane('claude-draft'));
    expect(await fleet.run(c.id, 'go', true)).toBe('queued');
    store.update((d) => { d.robots[c.id].agent!.lastActivityAt = 0; });
    await fleet['endIdleAgents']();
    expect(store.state.robots[c.id].tmux).toBeDefined();
  });

  it('gives a robot the user has just looked at a whole rest before its agent is ended', async () => {
    const b = await boot();
    const { fleet, store } = b;
    const { c } = await withAgent(b);
    store.update((d) => { d.robots[c.id].unread = true; d.robots[c.id].agent!.status = 'done'; d.robots[c.id].agent!.lastActivityAt = 0; });
    fleet.markSeen(c.id);
    await fleet['endIdleAgents']();
    expect(store.state.robots[c.id].tmux).toBeDefined();
    // the look leaves the agent's own last activity as it was
    expect(store.state.robots[c.id].agent!.lastActivityAt).toBe(0);
  });

  it('gives every agent awake at a daemon start a whole rest before ending it', async () => {
    const b = await boot();
    const { c } = await withAgent(b);
    b.store.update((d) => { d.robots[c.id].agent!.lastActivityAt = 0; });
    await b.fleet.stop();
    const again = new Fleet({ ...b.fleet['deps'], pollMs: 60_000 });
    cleanup.push(() => again.stop());
    await again.start();
    await again['endIdleAgents']();
    expect(b.store.state.robots[c.id].tmux).toBeDefined();
  });

  it('wakes a dormant claude with a prompt run into it, as its launch prompt', async () => {
    const b = await boot();
    const { fleet, store, tmux, home } = b;
    const { c } = await withAgent(b);
    store.update((d) => { d.robots[c.id].agent!.lastActivityAt = 0; });
    await fleet['endIdleAgents']();
    await expect(fleet.run(c.id, 'run the tests again', false)).rejects.toThrow(Dormant);
    // what would be typed is kept, so no real claude starts
    const typed: string[] = [];
    vi.spyOn(tmux, 'sendLine').mockImplementation(async (_pane, text) => { typed.push(text); });
    await fleet.run(c.id, 'run the tests again', true);
    expect(store.state.robots[c.id].tmux).toBeDefined();
    const file = path.join(home, `${c.id}.prompt`);
    expect(typed).toEqual([`. '${file}'`]);
    const task = path.join(home, 'tasks', fs.readdirSync(path.join(home, 'tasks')).find((n) => n.startsWith(`${c.id}-`))!);
    expect(fs.readFileSync(file, 'utf8')).toBe(`rm -f '${file}'; claude --resume ${SID} -- 'Read and follow your prompt in @"${task}"'\n`);
    expect(fs.readFileSync(task, 'utf8')).toBe('run the tests again');
  });

  it('wakes a dormant codex with its prompt without replaying context directories', async () => {
    const b = await boot();
    const { fleet, store, tmux, home } = b;
    const { c } = await withAgent(b, 'codex', 'sleep 600', 'codex');
    store.update((d) => {
      d.robots[c.id].agent!.lastActivityAt = 0;
      d.robots[c.id].context.push({ kind: 'file', ref: '/handovers/task.md', label: 'brief', source: 'manual' });
    });
    await fleet['endIdleAgents']();
    const typed: string[] = [];
    vi.spyOn(tmux, 'sendLine').mockImplementation(async (_pane, text) => { typed.push(text); });
    await fleet.run(c.id, 'run the tests again', true);
    const file = path.join(home, `${c.id}.prompt`);
    expect(typed).toEqual([`. '${file}'`]);
    const task = path.join(home, 'tasks', fs.readdirSync(path.join(home, 'tasks')).find((n) => n.startsWith(`${c.id}-`))!);
    expect(fs.readFileSync(file, 'utf8')).toBe(`rm -f '${file}'; codex resume --no-daemon -c check_for_update_on_startup=false -c tui.resume_cwd=session ${SID} -- 'Read and follow your prompt in ${task}'\n`);
    expect(fs.readFileSync(task, 'utf8')).toBe('run the tests again');
  });
});
