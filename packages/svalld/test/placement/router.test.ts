import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatch } from '../../src/api/methods.js';
import { markDormant } from '../../src/dormancy.js';
import { updateAgents, unreachableLine } from '../../src/placement/router.js';
import { H, W, placed, robot, stopWorlds, until, world } from './world.js';

afterEach(stopWorlds);

// the robot runs on w1; the home holds its record, tmux ids and all, as w1 last reported them
const onW1 = placed({ id: 'c_1', tmux: { windowId: '@1', paneId: '%1' } });
const UNREACHABLE = 'ada-mac is not reachable';

describe('routing calls for placed robots', () => {
  it('robot.run on the home for a robot placed on w1 goes over the link and returns its delivery', async () => {
    const asked: unknown[] = [];
    const w = world({ home: { robots: { c_1: onW1 } }, worker: { robots: { c_1: onW1 } }, far: { 'robot.run': async (p) => { asked.push(p); return { delivery: 'queued' }; } } });
    await w.link();
    expect(await dispatch({ id: 1, method: 'robot.run', params: { id: 'c_1', text: 'go on' } }, w.home.ctx)).toEqual({ id: 1, result: { delivery: 'queued' } });
    expect(asked).toEqual([{ id: 'c_1', text: 'go on', enter: true }]);
  });

  it("robot.run's refusal of a terminal with no agent reaches the worker's run", async () => {
    const asked: unknown[] = [];
    const far = world({ home: { robots: { c_1: onW1 } }, worker: { robots: { c_1: onW1 } }, far: { 'robot.run': async (p) => { asked.push(p); return { delivery: 'queued' }; } } });
    await far.link();
    await dispatch({ id: 1, method: 'robot.run', params: { id: 'c_1', text: 'go on', agentOnly: true } }, far.home.ctx);
    expect(asked).toEqual([{ id: 'c_1', text: 'go on', enter: true, agentOnly: true }]);
    const w = world({ home: { robots: { c_1: onW1 } }, worker: { robots: { c_1: onW1 } } });
    const run = vi.spyOn(w.worker.fleet, 'run').mockResolvedValue('delivered');
    await w.link();
    await dispatch({ id: 2, method: 'robot.run', params: { id: 'c_1', text: 'go on', agentOnly: true } }, w.home.ctx);
    expect(run.mock.calls[0]?.[5]).toBe(true);
  });

  it('a robot on a worker adds and resolves asks on the home', async () => {
    const w = world({ home: { robots: { c_1: onW1 } }, worker: { robots: { c_1: onW1 } } });
    await w.link();
    await until(() => { if (!w.worker.connection.connected()) throw new Error('w1 is not linked yet'); });
    const params = { id: 'c_1', label: 'Deploy', text: 'Wait for CI?' };
    expect(await dispatch({ id: 1, method: 'robot.asks.add', params }, w.worker.ctx)).toEqual({ id: 1, result: { n: 1 } });
    expect(w.home.store.state.robots.c_1.asks?.open[0].text).toBe(params.text);
    expect(await dispatch({ id: 2, method: 'robot.asks.resolve', params: { id: 'c_1', n: 1 } }, w.worker.ctx))
      .toEqual({ id: 2, result: { resolved: true } });
    expect(w.home.store.state.robots.c_1.asks?.open).toEqual([]);
  });

  it("robot.send on the home for a robot placed on w1 goes over the link as a run of the message, named for its sender", async () => {
    const asked: unknown[] = [];
    const target = { ...onW1, agent: { kind: 'claude' as const, sessionId: 's', status: 'idle' as const, lastActivityAt: 1 } };
    const w = world({ home: { robots: { c_1: target, c_lead: robot({ id: 'c_lead', name: 'lead' }) } }, worker: { robots: { c_1: target } }, far: { 'robot.run': async (p) => { asked.push(p); return { delivery: 'delivered' }; } } });
    await w.link();
    expect(await dispatch({ id: 1, method: 'robot.send', params: { id: 'c_1', from: 'c_lead', text: 'review it' } }, w.home.ctx)).toEqual({ id: 1, result: { delivery: 'delivered' } });
    expect(asked).toEqual([{ id: 'c_1', text: "[from robot lead; reply with svall robot send 'lead']\nreview it", enter: true, agentOnly: true }]);
  });

  it('robot.run while w1 is down answers not_reachable naming w1', async () => {
    const w = world({ home: { robots: { c_1: onW1 } }, connect: () => Promise.reject(new Error('connect ECONNREFUSED')) });
    w.home.links.start();
    await until(() => { if (w.home.store.state.machines?.[W]?.reachable !== false) throw new Error('w1 not marked down yet'); });
    expect(await dispatch({ id: 1, method: 'robot.run', params: { id: 'c_1', text: 'go on' } }, w.home.ctx))
      .toEqual({ id: 1, error: { code: 'not_reachable', message: 'w1 is not reachable' } });
  });

  it('forwards a bounded read to the owner with the same result as a local read', async () => {
    const target = { ...onW1, agent: { kind: 'codex' as const, sessionId: 's', status: 'idle' as const, lastActivityAt: 1,
      transcriptPath: import.meta.dirname + '/../fixtures/rollout-0.155.jsonl' } };
    const w = world({ home: { robots: { c_1: target } }, worker: { robots: { c_1: target } } });
    await w.link();
    const request = { id: 1, method: 'robot.transcript', params: { id: 'c_1', chars: 1000, includeLatestUser: true } };
    const remote = await dispatch(request, w.home.ctx);
    expect(remote).toMatchObject({ result: { text: expect.stringContaining('Yes, I can.'), latestUser: 'can you add an island?' } });
    expect(await dispatch(request, w.worker.ctx)).toEqual(remote);
    expect(await dispatch({ ...request, params: { ...request.params, before: 'bad' } }, w.home.ctx)).toMatchObject({ error: { code: 'invalid' } });
  });

  it("on the worker, robot.read of a robot's last answer is read there with the home down", async () => {
    const idle = { ...onW1, agent: { kind: 'claude' as const, sessionId: 's', status: 'idle' as const, lastActivityAt: 1 } };
    const w = world({ worker: { robots: { c_1: idle }, machines: { [W]: { name: 'w1', reachable: true, since: 1 } } } });
    await w.worker.connection.start();
    expect(await dispatch({ id: 1, method: 'robot.read', params: { id: 'c_1', source: 'last' } }, w.worker.ctx))
      .toEqual({ id: 1, result: { text: '[no final message: its last turn was interrupted or ended after a tool call, or it has not had one]' } });
  });

  it('on the worker, robot.read and robot.update of its note answer locally with the home down; robot.update of its figure is refused with the one sentence', async () => {
    const captured: string[] = [];
    const w = world({
      worker: { robots: { c_1: onW1, c_home: robot({ id: 'c_home', tmux: { windowId: '@1', paneId: '%1' } }) }, machines: { [W]: { name: 'w1', reachable: true, since: 1 } } },
      tmux: { capture: async (paneId: string) => { captured.push(paneId); return Buffer.from('$ make test\nok\n'); } },
    });
    await w.worker.connection.start();
    expect(await dispatch({ id: 1, method: 'robot.read', params: { id: 'c_1' } }, w.worker.ctx)).toEqual({ id: 1, result: { text: '$ make test\nok\n' } });
    expect(captured).toEqual(['%1']);
    expect(await dispatch({ id: 2, method: 'state.get', params: {} }, w.worker.ctx)).toMatchObject({ result: { robots: { c_1: { machine: W } } } });
    expect(await dispatch({ id: 3, method: 'robot.update', params: { id: 'c_1', note: 'reviewing' } }, w.worker.ctx)).toMatchObject({ id: 3, result: { note: 'reviewing' } });
    expect(await dispatch({ id: 3, method: 'robot.update', params: { id: 'c_1', figure: 2 } }, w.worker.ctx))
      .toEqual({ id: 3, error: { code: 'not_reachable', message: UNREACHABLE } });
    // a robot the home runs is the home's to read, whatever ids the mirror holds for it
    expect(await dispatch({ id: 4, method: 'robot.read', params: { id: 'c_home' } }, w.worker.ctx)).toEqual({ id: 4, error: { code: 'not_reachable', message: UNREACHABLE } });
    expect(await dispatch({ id: 4, method: 'robot.prompts', params: { id: 'c_home' } }, w.worker.ctx)).toEqual({ id: 4, error: { code: 'not_reachable', message: UNREACHABLE } });
    expect(captured).toEqual(['%1']);
    expect(await dispatch({ id: 5, method: 'island.arrange', params: {} }, w.worker.ctx)).toEqual({ id: 5, error: { code: 'not_reachable', message: UNREACHABLE } });
  });

  it('on the worker, a call its mirror cannot answer is the home\'s, and the change comes back in the next snapshot', async () => {
    const w = world({ home: { robots: { c_1: onW1 } }, worker: { robots: { c_1: onW1 } } });
    await w.link();
    // a change to a robot here is the home's once the worker has read the home's first ack and has none left to send
    await until(() => { if (!w.worker.connection.connected()) throw new Error('w1 is not linked yet'); });
    await until(() => { if (w.worker.outbox.last() !== w.worker.outbox.acked()) throw new Error('not drained yet'); });
    expect(await dispatch({ id: 1, method: 'robot.update', params: { id: 'c_1', note: 'reviewing' } }, w.worker.ctx)).toMatchObject({ id: 1, result: { id: 'c_1', note: 'reviewing' } });
    expect(w.home.store.state.robots.c_1.note).toBe('reviewing');
    await until(() => { if (w.worker.store.state.robots.c_1.note !== 'reviewing') throw new Error('no snapshot yet'); });
  });

  it('on the worker, a call it sends on comes back in its names: the home as it calls it, and its own machine as this Mac', async () => {
    const moving = (to: typeof W) => ({ moving: { id: 'mv_0123456789', to, phase: 'prepare' as const } });
    const robots = { c_1: robot({ id: 'c_1', ...moving(W) }), c_2: placed({ id: 'c_2', ...moving(H) }) };
    const w = world({ home: { robots }, worker: { robots }, names: { home: 'studio', me: W } });
    await w.link();
    await until(() => { if (!w.worker.connection.connected()) throw new Error('w1 is not linked yet'); });
    const close = (id: string) => dispatch({ id: 1, method: 'robot.close', params: { id } }, w.worker.ctx);
    expect(await close('c_1')).toMatchObject({ error: { code: 'moving', message: 'moving to this Mac' } });
    expect(await close('c_2')).toMatchObject({ error: { code: 'moving', message: 'moving to studio' } });
  });

  it('robot.seen for a placed robot is taken where it runs, and the unread it clears comes back home', async () => {
    const unread = placed({ id: 'c_1', tmux: { windowId: '@1', paneId: '%1' }, unread: true });
    const w = world({ home: { robots: { c_1: unread } }, worker: { robots: { c_1: unread } } });
    await w.link();
    expect(() => w.home.fleet.markSeen('c_1')).toThrow('c_1 runs on w1');
    expect(await dispatch({ id: 1, method: 'robot.seen', params: { id: 'c_1' } }, w.home.ctx)).toMatchObject({ id: 1, result: { id: 'c_1', unread: false } });
    expect(w.worker.store.state.robots.c_1.unread).toBe(false);
    await until(() => { if (w.home.store.state.robots.c_1.unread) throw new Error('not reported yet'); });
  });

  it('a change the worker makes to a robot placed there with no hook behind it reaches the home', async () => {
    const w = world({ home: { robots: { c_1: onW1 } }, worker: { robots: { c_1: onW1 } } });
    await w.link();
    // as the worker's poll leaves a robot whose window died without a word
    w.worker.store.update((d) => { markDormant(d.robots.c_1); });
    await until(() => { if (w.home.store.state.robots.c_1.tmux) throw new Error('not reported yet'); });
    expect(w.home.store.state.robots.c_1.revive).toEqual({ command: '' });
  });

  it('on the worker, machines.list lists the home with no robots, and nothing the worker sends home gives the home an entry of its own', async () => {
    const w = world({ home: { robots: { c_1: onW1 } }, worker: { robots: { c_1: onW1 } } });
    await w.link();
    await until(() => { if (!w.worker.store.state.machines?.[H]) throw new Error('no snapshot yet'); });
    const listed = await dispatch({ id: 1, method: 'machines.list', params: {} }, w.worker.ctx) as { result: { machines: { id: string }[] } };
    expect(listed.result.machines.find((m) => m.id === H)).toMatchObject({ id: H, name: 'mac', role: 'home', reachable: true, robots: 0 });
    expect(listed.result.machines.find((m) => m.id === W)).toMatchObject({ name: 'w1', robots: 1 });
    w.worker.store.update((d) => { markDormant(d.robots.c_1); });
    await until(() => { if (w.home.store.state.robots.c_1.tmux) throw new Error('not reported yet'); });
    expect(Object.keys(w.home.store.state.machines ?? {})).toEqual([W]);
  });

  it('the home takes from a worker only calls about its robots, islands and tabs, and the worker only the params it can read', async () => {
    const w = world({ home: { robots: { c_1: onW1 } }, worker: { robots: { c_1: onW1 } } });
    await w.link();
    await until(() => { if (!w.worker.connection.connected()) throw new Error('w1 is not linked yet'); });
    for (const method of ['fleets.create', 'fleet.stop', 'mobile.set', 'fs.write', 'column.add', 'placing.set']) {
      await expect(w.worker.connection.call(method, {})).rejects.toMatchObject({ code: 'unauthorized', message: `${method} is not taken from a worker` });
    }
    await expect(w.home.links.call(W, 'robot.run', { id: 'c_1' })).rejects.toMatchObject({ code: 'invalid_params' });
  });
});

describe('updateAgents', () => {
  it('runs each agent\'s own update in turn, and the first that fails says so by its name, the command and the last line it printed behind', async () => {
    const ran: string[] = [];
    const ok = async (cmd: string, args: string[]) => { ran.push([cmd, ...args].join(' ')); return { code: 0, stdout: '', stderr: '' }; };
    await updateAgents(['claude', 'opencode'], ok);
    expect(ran).toEqual(['claude update', 'opencode upgrade']);

    const failing = async (cmd: string) => (cmd === 'claude' ? { code: 1, stdout: 'Checking for updates\n', stderr: 'fetching\nnetwork unreachable\n' } : { code: 0, stdout: '', stderr: '' });
    await expect(updateAgents(['claude', 'codex'], failing)).rejects.toMatchObject({ code: 'internal', message: 'Claude Code did not update', data: { raw: 'claude update exited 1: network unreachable' } });
  });

  it('runs an agent\'s update once for two asks at the same time, both waiting on it', async () => {
    let runs = 0;
    let done!: () => void;
    const slow = async () => { runs++; await new Promise<void>((resolve) => { done = resolve; }); return { code: 0, stdout: '', stderr: '' }; };
    const both = Promise.all([updateAgents(['claude'], slow), updateAgents(['claude'], slow)]);
    await Promise.resolve();
    done();
    await both;
    expect(runs).toBe(1);
  });
});

describe('what a worker says of a home it cannot reach', () => {
  it('a Mac that dials it sleeps, and comes back; a server it dials is simply out of reach', () => {
    expect(unreachableLine('w1', 'this Mac')).toBe('w1 cannot reach this Mac right now; try again when it is awake');
    expect(unreachableLine('ada-mac', 'studio')).toBe('studio is not reachable');
  });
});
