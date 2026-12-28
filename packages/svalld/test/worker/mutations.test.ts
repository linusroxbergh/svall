import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, HOME_ISLAND, Mutation, type FleetState, type Island, type Robot } from '@svall/protocol';
import { dispatch } from '../../src/api/methods.js';
import { docsDir } from '../../src/docs.js';
import type { Tmux } from '../../src/tmux/tmux.js';
import { pane } from '../fleet-boot.js';
import { H, W, island, placed, robot, stopWorlds, until, world } from '../placement/world.js';

afterEach(async () => {
  vi.useRealTimers();
  await stopWorlds();
});

const UNREACHABLE = 'ada-mac is not reachable';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });

/** w1, its link to the home not started, running c_1 in a worktree of `clone`, with mission control and a tmux that records the windows it opens, the text it types and the windows it kills. */
function setup(o: { home?: Partial<FleetState> } = {}) {
  const opened: string[] = [];
  const typed: string[] = [];
  const killed: string[] = [];
  let n = 1;
  const tmux: Partial<Tmux> = {
    newWindow: async (name) => { opened.push(name); n++; return { windowId: `@${n}`, paneId: `%${n}` }; },
    sendLine: async (_paneId, text) => { typed.push(text); },
    killWindow: async (windowId) => { killed.push(windowId); },
    listWindows: async () => [],
    serverPid: async () => undefined,
    screen: async () => ({ rows: [''], cursor: 0, shown: true, command: 'bash' }),
  };
  const w = world({ ...o, worker: { machines: { [W]: { name: 'w1', reachable: true, since: 1 } } }, tmux });
  const clone = path.join(w.worker.paths.home, 'clone');
  const wt = path.join(clone, '.claude', 'worktrees', 'c_1');
  fs.mkdirSync(clone);
  git(clone, 'init', '-q', '-b', 'main');
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(clone, 'worktree', 'add', '-q', '-b', 'c_1', wt);
  w.worker.store.update((d) => {
    d.robots.c_1 = placed({ id: 'c_1', cwd: wt, tmux: { windowId: '@1', paneId: '%1' }, repo: { root: wt, mainRoot: clone, branch: 'c_1', isWorktree: true } });
    d.islands[HOME_ISLAND] = { ...island, id: HOME_ISLAND, kind: 'home', name: 'mission control', position: { x: 20, y: 0 } };
  });
  const create = (p: Record<string, unknown> = {}) => dispatch({ id: 1, method: 'robot.create', params: { islandId: 'i_1', cwd: clone, ...p } }, w.worker.ctx);
  const call = (method: string, params: Record<string, unknown>) => dispatch({ id: 1, method, params }, w.worker.ctx);
  const mutations = () => w.worker.outbox.after(w.worker.outbox.acked()).filter((e) => e.kind === 'mutation').map((e) => Mutation.parse(e.data));
  return { w, clone, wt, opened, typed, killed, create, call, mutations };
}

const madeIn = (r: unknown): Robot => (r as { result: Robot }).result;
const drained = (w: ReturnType<typeof setup>['w']) => until(() => { if (!w.worker.mutations.drained()) throw new Error('the home has not acked it all yet'); });

describe('a worker serving its robots while the home is away', () => {
  it('robot.create from a worker pane makes the robot here with machine set from the first write, the slept note as the user\'s, and journals a mutation carrying the record', async () => {
    const { w, clone, opened, create, mutations } = setup();
    const first: Robot[] = [];
    w.worker.store.subscribe(() => {
      for (const c of Object.values(w.worker.store.state.robots)) if (c.id !== 'c_1' && !first.some((f) => f.id === c.id)) first.push(c);
    });
    const r = await create({ name: 'reviewer' });
    expect(r).toMatchObject({ result: { name: 'reviewer', machine: W, placement: { generation: 0 }, note: 'started on w1 while ada-mac was away', noteSource: 'manual' } });
    const { id } = madeIn(r);
    expect(first.map((c) => [c.id, c.machine, c.placement])).toEqual([[id, W, { generation: 0 }]]);
    expect(opened).toEqual([id]);
    expect(mutations()).toMatchObject([{ method: 'robot.create', params: { islandId: 'i_1', cwd: clone, name: 'reviewer' }, robot: { id, machine: W }, snapshotVersion: 0 }]);
  });

  it('a create whose start line fails leaves no robot and journals nothing', async () => {
    const { w, create, mutations } = setup();
    w.worker.tmux.sendLine = async () => { throw new Error('the pane is gone'); };
    expect(await create({ command: 'claude' })).toMatchObject({ error: { message: 'the pane is gone' } });
    expect(Object.keys(w.worker.store.state.robots)).toEqual(['c_1']);
    expect(mutations()).toEqual([]);
  });

  it('state.get and robot.show answer from the store with the new robot in them while the home is away', async () => {
    const { create, call } = setup();
    const { id } = madeIn(await create());
    expect(Object.keys((await call('state.get', {}) as { result: FleetState }).result.robots)).toContain(id);
    expect(await call('robot.show', { id })).toMatchObject({ result: { text: expect.stringContaining(`You are Svall robot ${id}`) } });
  });

  it('refuses what it would journal while the fleet moves here, and takes it again as the move ends', async () => {
    const w = setup();
    w.w.worker.ctx.mutations!.setFrozen(true);
    await expect(w.create()).resolves.toMatchObject({ error: { code: 'frozen', message: 'the fleet is moving here from ada-mac; try again once it has' } });
    w.w.worker.ctx.mutations!.setFrozen(false);
    expect(await w.create()).toMatchObject({ result: { machine: W } });
  });

  it('a cwd outside the clones is refused with its path; mission control is refused; the sixth create since the last ack is refused with the quota sentence', async () => {
    const { create, opened } = setup();
    await expect(create({ cwd: os.tmpdir() })).resolves.toMatchObject({ error: { code: 'invalid', message: `${os.tmpdir()} is not in a clone on w1; while ada-mac is away a new robot starts in one` } });
    await expect(create({ islandId: HOME_ISLAND })).resolves.toMatchObject({ error: { message: 'mission control stays on ada-mac; start it on another island' } });
    for (let i = 0; i < 5; i++) expect(await create()).toMatchObject({ result: { machine: W } });
    await expect(create()).resolves.toMatchObject({ error: { code: 'invalid', message: 'w1 has started 5 robots since ada-mac last answered; wait for it' } });
    expect(opened).toHaveLength(5);
  });

  it('a window on this machine is told of this Mac, while the note goes by its name', async () => {
    const { w, clone } = setup();
    const inWindow = (p: Record<string, unknown> = {}) => dispatch({ id: 1, method: 'robot.create', params: { islandId: 'i_1', cwd: clone, ...p } }, { ...w.worker.ctx, viewer: { ...w.worker.ctx.viewer, fallback: true } });
    await expect(inWindow({ cwd: os.tmpdir() })).resolves.toMatchObject({ error: { code: 'invalid', message: `${os.tmpdir()} is not in a clone on this Mac; while ada-mac is away a new robot starts in one` } });
    for (let i = 0; i < 5; i++) expect(await inWindow()).toMatchObject({ result: { note: 'started on w1 while ada-mac was away' } });
    await expect(inWindow()).resolves.toMatchObject({ error: { code: 'invalid', message: 'this Mac has started 5 robots since ada-mac last answered; wait for it' } });
  });

  it('two creates at once for the fifth place start one robot, and the other is refused with the quota sentence', async () => {
    const { create, opened, mutations } = setup();
    for (let i = 0; i < 4; i++) await create();
    const both = await Promise.all([create(), create()]);
    expect(both.filter((r) => 'result' in r)).toHaveLength(1);
    expect(both.filter((r) => 'error' in r)).toMatchObject([{ error: { code: 'invalid', message: 'w1 has started 5 robots since ada-mac last answered; wait for it' } }]);
    expect(opened).toHaveLength(5);
    expect(mutations()).toHaveLength(5);
  });

  it('the quota opens again once the home has acked', async () => {
    const { w, create } = setup({ home: { robots: { c_1: placed({ id: 'c_1' }) } } });
    const quota = { error: { code: 'invalid', message: 'w1 has started 5 robots since ada-mac last answered; wait for it' } };
    for (let i = 0; i < 5; i++) expect(await create()).toMatchObject({ result: { machine: W } });
    expect(await create()).toMatchObject(quota);
    // the Mac wakes and acks the five over the link, then sleeps again
    await w.link();
    await drained(w);
    expect(Object.keys(w.home.store.state.robots).filter((id) => id !== 'c_1')).toHaveLength(5);
    w.home.links.stop();
    await until(() => { if (w.worker.connection.connected()) throw new Error('still linked'); });
    for (let i = 0; i < 5; i++) expect(await create()).toMatchObject({ result: { machine: W, note: 'started on w1 while ada-mac was away' } });
    expect(await create()).toMatchObject(quota);
  });

  it('robot.update of name, note, context and instructions is served with their base; figure is refused with the one sentence', async () => {
    const { call, mutations } = setup();
    const context = [{ kind: 'other', ref: 'https://example.com/spec', label: 'spec', source: 'manual' }];
    const update = { id: 'c_1', name: 'scout', note: 'reviewing', context, instructions: 'be brief' };
    expect(await call('robot.update', update)).toMatchObject({ result: { name: 'scout', note: 'reviewing', noteSource: 'manual', context, instructions: 'be brief' } });
    expect(mutations()).toMatchObject([{ method: 'robot.update', params: update, base: { name: 'c_1', note: '', context: [], instructions: '' }, snapshotVersion: 0 }]);
    expect(await call('robot.update', { id: 'c_1', figure: 2 })).toMatchObject({ error: { code: 'not_reachable', message: UNREACHABLE } });
    expect(await call('robot.update', { id: 'c_1', note: 'x', islandId: 'i_1' })).toMatchObject({ error: { code: 'not_reachable', message: UNREACHABLE } });
    expect(mutations()).toHaveLength(1);
  });

  it("robot.update past the link's line limit is refused before it changes the robot here, and journals nothing", async () => {
    const { w, call, mutations } = setup();
    const context = [{ kind: 'other', ref: 'https://example.com/spec', label: 'x'.repeat(2 * 1024 * 1024), source: 'manual' }];
    expect(await call('robot.update', { id: 'c_1', note: 'kept out', context })).toMatchObject({ error: { code: 'too_large', message: expect.stringMatching(/^this change is \d+ bytes, over the 2097152 the link to \w+ carries$/) } });
    expect(w.worker.store.state.robots.c_1).toMatchObject({ note: '', context: [] });
    expect(mutations()).toEqual([]);
  });

  it('robot.close of a robot here kills its window, locks its worktree "closed robot <id>" and journals; robot.run types once and journals its delivery', async () => {
    const { w, clone, typed, killed, call, mutations } = setup();
    expect(await call('robot.run', { id: 'c_1', text: 'go on' })).toEqual({ id: 1, result: { delivery: 'delivered' } });
    expect(typed).toEqual(['go on']);
    expect(await call('robot.close', { id: 'c_1' })).toEqual({ id: 1, result: {} });
    expect(killed).toEqual(['@1']);
    expect(w.worker.store.state.robots.c_1).toBeUndefined();
    expect(git(clone, 'worktree', 'list', '--porcelain')).toContain('locked closed robot c_1');
    expect(mutations()).toMatchObject([
      { method: 'robot.run', params: { id: 'c_1', text: 'go on', enter: true }, delivery: 'delivered' },
      { method: 'robot.close', params: { id: 'c_1' } },
    ]);
  });

  it("robot.send to a robot here types another robot's message as a run, and journals it as one", async () => {
    const { w, typed, call, mutations } = setup();
    w.worker.store.update((d) => {
      d.robots.c_lead = placed({ id: 'c_lead', name: 'lead' });
      d.robots.c_1.agent = { kind: 'claude', sessionId: 's', status: 'idle', lastActivityAt: 1 };
    });
    w.worker.tmux.screen = async () => pane('claude-empty');
    const text = "[from robot lead; reply with svall robot send 'lead']\nreview it";
    expect(await call('robot.send', { id: 'c_1', from: 'c_lead', text: 'review it' })).toEqual({ id: 1, result: { delivery: 'delivered' } });
    expect(typed).toEqual([text]);
    expect(mutations()).toMatchObject([{ method: 'robot.run', params: { id: 'c_1', text, enter: true, agentOnly: true }, delivery: 'delivered' }]);
  });

  it('refuses a report while the home that keeps reports is away, and sends without one', async () => {
    const { w, typed, call, create } = setup();
    w.worker.store.update((d) => {
      d.robots.c_lead = placed({ id: 'c_lead', name: 'lead' });
      d.robots.c_1.agent = { kind: 'claude', sessionId: 's', status: 'idle', lastActivityAt: 1 };
    });
    w.worker.tmux.screen = async () => pane('claude-empty');
    const away = { error: { code: 'not_reachable', message: 'ada-mac is not reachable, and it keeps the report' } };
    expect(await call('robot.send', { id: 'c_1', from: 'c_lead', text: 'review it', report: true })).toMatchObject(away);
    expect(await create({ startedBy: 'c_lead', report: true, command: 'claude', run: 'go' })).toMatchObject(away);
    expect(typed).toEqual([]);
    expect(await call('robot.send', { id: 'c_1', from: 'c_lead', text: 'review it' })).toMatchObject({ result: { delivery: 'delivered' } });
  });

  it('an offline close is journaled before its robot is forgotten', async () => {
    const { w, call, mutations } = setup();
    const journaledAtKill: string[][] = [];
    w.worker.tmux.killWindow = async () => { journaledAtKill.push(mutations().map((m) => m.method)); };
    expect(await call('robot.close', { id: 'c_1' })).toEqual({ id: 1, result: {} });
    expect(journaledAtKill).toEqual([['robot.close']]);
  });

  it('robot.seen of a robot here is taken here with the home away, and goes home as its report, not a mutation', async () => {
    const { w, call, mutations } = setup();
    w.worker.store.update((d) => { d.robots.c_1.unread = true; });
    expect(await call('robot.seen', { id: 'c_1' })).toMatchObject({ result: { id: 'c_1', unread: false } });
    expect(w.worker.store.state.robots.c_1.unread).toBe(false);
    expect(mutations()).toEqual([]);
    expect(w.worker.outbox.after(w.worker.outbox.acked()).at(-1)).toMatchObject({ kind: 'robot.sync', data: { robotId: 'c_1', fields: { unread: false } } });
  });

  it('robot.update and robot.close of a home robot are still refused with the one sentence', async () => {
    const { w, call, mutations } = setup();
    w.worker.store.update((d) => { d.robots.c_home = robot({ id: 'c_home', cell: { x: 3, y: 0 } }); });
    expect(await call('robot.update', { id: 'c_home', note: 'x' })).toEqual({ id: 1, error: { code: 'not_reachable', message: UNREACHABLE } });
    expect(await call('robot.close', { id: 'c_home' })).toEqual({ id: 1, error: { code: 'not_reachable', message: UNREACHABLE } });
    expect(mutations()).toEqual([]);
  });

  it('island.create, an island.update of name, description and fold, and island.delete are served here and journaled in order, the update with its base; the docs stay', async () => {
    const { w, call, mutations } = setup();
    const made = (await call('island.create', { name: 'docs', description: 'd' }) as { result: Island }).result;
    expect(w.worker.store.state.islands[made.id]).toMatchObject({ name: 'docs', description: 'd' });
    expect(await call('island.update', { id: made.id, name: 'notes', description: 'e', collapsed: true })).toMatchObject({ result: { id: made.id, name: 'notes', description: 'e', collapsed: true } });
    const docs = docsDir(w.worker.paths.docs, 'island', made.id);
    fs.mkdirSync(docs, { recursive: true });
    expect(await call('island.delete', { id: made.id })).toEqual({ id: 1, result: {} });
    expect(w.worker.store.state.islands[made.id]).toBeUndefined();
    expect(fs.existsSync(docs)).toBe(true);
    expect(mutations()).toMatchObject([
      { method: 'island.create', params: { name: 'docs', description: 'd' }, island: made },
      { method: 'island.update', params: { id: made.id, name: 'notes', description: 'e', collapsed: true }, base: { name: 'docs', description: 'd', collapsed: false } },
      { method: 'island.delete', params: { id: made.id } },
    ]);
  });

  it('mission control, an island update past name, description and fold, and a new island with context get the one sentence; a delete of an island with a robot is refused; nothing is journaled', async () => {
    const { call, mutations } = setup();
    const refused = { id: 1, error: { code: 'not_reachable', message: UNREACHABLE } };
    expect(await call('island.update', { id: HOME_ISLAND, name: 'x' })).toEqual(refused);
    expect(await call('island.delete', { id: HOME_ISLAND })).toEqual(refused);
    expect(await call('island.update', { id: 'i_1', name: 'x', position: { x: 3, y: 9 } })).toEqual(refused);
    expect(await call('island.create', { name: 'x', context: [{ kind: 'other', ref: 'https://example.com/spec', label: 'spec', source: 'manual' }] })).toEqual(refused);
    expect(await call('island.delete', { id: 'i_1' })).toEqual({ id: 1, error: { code: 'invalid', message: 'island a is not empty' } });
    expect(mutations()).toEqual([]);
  });

  it('with only reports unacked and the link live, an update goes to the home and a create gets neither the quota, the clone check nor the slept note', async () => {
    const { w, call, create, mutations } = setup({ home: { robots: { c_1: placed({ id: 'c_1' }) } } });
    await w.link();
    await until(() => { if (w.worker.outbox.last() !== w.worker.outbox.acked()) throw new Error('not drained yet'); });
    w.worker.store.update((d) => { d.robots.c_1.unread = true; });
    expect(w.worker.outbox.after(w.worker.outbox.acked()).map((e) => e.kind)).toEqual(['robot.sync']);
    expect(await call('robot.update', { id: 'c_1', note: 'linked' })).toMatchObject({ result: { note: 'linked' } });
    expect(w.home.store.state.robots.c_1.note).toBe('linked');
    w.worker.store.update((d) => { d.robots.c_1.unread = false; });
    expect(await call('robot.update', { id: 'c_1', figure: 2 })).toMatchObject({ result: { figure: 2 } });
    // the home holds every mutation unacked, and the link stays live
    const release = w.home.hold();
    for (let i = 0; i < 6; i++) expect(await create()).toMatchObject({ result: { machine: W, note: '' } });
    expect(await create({ cwd: os.tmpdir() })).toMatchObject({ result: { machine: W, note: '' } });
    expect(mutations()).toHaveLength(7);
    expect(madeIn(await create()).noteSource).toBeUndefined();
    release();
  });

  it("while linked, a phone's new island, rename, fold and delete are served here and journaled, and a move of an island goes to the home", async () => {
    const home = { islands: { i_1: island, i_2: { ...island, id: 'i_2', name: 'b', position: { x: 10, y: 0 } } }, robots: { c_1: placed({ id: 'c_1' }) } };
    const { w, mutations } = setup({ home });
    w.worker.store.update((d) => { d.islands.i_2 = structuredClone(home.islands.i_2); });
    await w.link();
    await drained(w);
    const phone = { kind: 'phone', login: 'me@example.com', send: () => {}, backlog: () => 0 } as const;
    // the home takes no mutation while held, so what each call journaled here is still unacked
    const served = async (method: string, params: Record<string, unknown>) => {
      const release = w.home.hold();
      const r = await dispatch({ id: 1, method, params }, { ...w.worker.ctx, viewer: phone });
      const journaled = mutations().map((m) => m.method);
      release();
      await drained(w);
      return { r, journaled };
    };
    const made = await served('island.create', { name: 'docs' });
    expect(made.journaled).toEqual(['island.create']);
    const { id } = (made.r as { result: Island }).result;
    expect((await served('island.update', { id: 'i_1', name: 'phoned', collapsed: true })).journaled).toEqual(['island.update']);
    expect((await served('island.delete', { id: 'i_2' })).journaled).toEqual(['island.delete']);
    expect(w.home.store.state.islands[id]).toMatchObject({ name: 'docs' });
    expect(w.home.store.state.islands.i_1).toMatchObject({ name: 'phoned', collapsed: true });
    expect(w.home.store.state.islands.i_2).toBeUndefined();
    const moved = await served('island.update', { id: 'i_1', position: { x: 0, y: 20 } });
    expect(moved).toMatchObject({ r: { result: { position: { x: 0, y: 20 } } }, journaled: [] });
    expect(w.home.store.state.islands.i_1.position).toEqual({ x: 0, y: 20 });
  });

  it('while linked with a mutation unacked, update of a robot here is served locally; once it is acked the next goes to the home', async () => {
    const { w, call } = setup({ home: { robots: { c_1: placed({ id: 'c_1' }) } } });
    const update = (note: string) => call('robot.update', { id: 'c_1', note });
    expect(await update('offline')).toMatchObject({ result: { note: 'offline' } });
    const release = w.home.hold();
    const linking = w.link();
    await until(() => { if (!w.worker.connection.connected()) throw new Error('not linked yet'); });
    expect(await update('held')).toMatchObject({ result: { note: 'held' } });
    expect(w.home.store.state.robots.c_1.note).toBe('');
    release();
    await linking;
    await drained(w);
    expect(w.home.store.state.robots.c_1.note).toBe('held');
    expect(await update('home')).toMatchObject({ result: { note: 'home' } });
    expect(w.home.store.state.robots.c_1.note).toBe('home');
  });

  it('a snapshot that comes while mutations are unacked keeps what they changed here: an update, a close and a new robot', async () => {
    const { w, call, create } = setup({ home: { robots: { c_1: placed({ id: 'c_1' }), c_2: placed({ id: 'c_2', cell: { x: 5, y: 2 } }) } } });
    w.worker.store.update((d) => { d.robots.c_2 = placed({ id: 'c_2', cell: { x: 5, y: 2 }, tmux: { windowId: '@7', paneId: '%7' } }); });
    await w.link();
    await drained(w);
    // the home takes none of what follows until released
    const release = w.home.hold();
    const made = madeIn(await create());
    expect(await call('robot.update', { id: 'c_1', note: 'mine here' })).toMatchObject({ result: { note: 'mine here' } });
    expect(await call('robot.close', { id: 'c_2' })).toEqual({ id: 1, result: {} });
    // a change at home sends a snapshot without any of the three
    w.home.store.update((d) => { d.robots.c_1.instructions = 'from home'; });
    await until(() => expect(w.worker.store.state.robots.c_1.instructions).toBe('from home'));
    expect(w.worker.store.state.robots.c_1).toMatchObject({ note: 'mine here', noteSource: 'manual' });
    expect(w.worker.store.state.robots.c_2).toBeUndefined();
    expect(w.worker.store.state.robots[made.id]).toBeDefined();
    release();
    await drained(w);
    expect(w.home.store.state.robots.c_1).toMatchObject({ note: 'mine here', instructions: 'from home' });
    expect(w.home.store.state.robots.c_2).toBeUndefined();
  });

  it('a snapshot that comes while island mutations are unacked keeps an island made, changed and deleted here', async () => {
    const home = { islands: { i_1: island, i_2: { ...island, id: 'i_2', name: 'b', position: { x: 10, y: 0 } } }, robots: { c_1: placed({ id: 'c_1' }) } };
    const { w, call, create } = setup({ home });
    w.worker.store.update((d) => { d.islands.i_2 = structuredClone(home.islands.i_2); });
    await w.link();
    await drained(w);
    const release = w.home.hold();
    // a new robot the home has yet to take, so the island calls after it are served here
    await create();
    const made = (await call('island.create', { name: 'docs' }) as { result: Island }).result;
    await call('island.update', { id: 'i_1', name: 'renamed', collapsed: true });
    expect(await call('island.delete', { id: 'i_2' })).toEqual({ id: 1, result: {} });
    w.home.store.update((d) => { d.islands.i_1.instructions = 'from home'; });
    await until(() => expect(w.worker.store.state.islands.i_1.instructions).toBe('from home'));
    expect(w.worker.store.state.islands.i_1).toMatchObject({ name: 'renamed', collapsed: true });
    expect(w.worker.store.state.islands[made.id]).toMatchObject({ name: 'docs' });
    expect(w.worker.store.state.islands.i_2).toBeUndefined();
    release();
    await drained(w);
    expect(w.home.store.state.islands.i_1).toMatchObject({ name: 'renamed', collapsed: true, instructions: 'from home' });
    expect(w.home.store.state.islands[made.id]).toMatchObject({ name: 'docs' });
    expect(w.home.store.state.islands.i_2).toBeUndefined();
  });

  it('an acked mutation is recorded in journal/applied.ndjson with what it changed, before the outbox trims it', async () => {
    const { w, create, call } = setup({ home: { robots: { c_1: placed({ id: 'c_1' }) } } });
    // the file keeps its last 500 lines
    fs.writeFileSync(w.worker.paths.applied, Array.from({ length: 499 }, (_, i) => `${JSON.stringify({ n: i })}\n`).join(''));
    const made = madeIn(await create());
    await call('robot.update', { id: 'c_1', note: 'reviewing' });
    await call('island.update', { id: 'i_1', name: 'renamed' });
    const entries = w.worker.outbox.after(0).filter((e) => e.kind === 'mutation');
    const [m, u, i] = entries.map((e) => Mutation.parse(e.data));
    const held: string[] = [];
    const record = w.worker.mutations.acked.bind(w.worker.mutations);
    vi.spyOn(w.worker.mutations, 'acked').mockImplementation((dropped) => { held.push(fs.readFileSync(w.worker.paths.outbox, 'utf8')); record(dropped); });
    await w.link();
    await drained(w);
    expect(held.some((text) => text.includes(m.id) && text.includes(u.id))).toBe(true);
    const lines = fs.readFileSync(w.worker.paths.applied, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as unknown);
    expect(lines).toHaveLength(500);
    expect(lines[0]).toEqual({ n: 2 });
    expect(lines.slice(-3)).toEqual([
      { id: m.id, seq: entries[0].seq, method: 'robot.create', at: m.at, changed: { robotId: made.id, islandId: 'i_1', cell: made.cell } },
      { id: u.id, seq: entries[1].seq, method: 'robot.update', at: u.at, changed: { robotId: 'c_1', note: 'reviewing' } },
      { id: i.id, seq: entries[2].seq, method: 'island.update', at: i.at, changed: { islandId: 'i_1', name: 'renamed' } },
    ]);
  });

  it('the brief says context as of <time> once the snapshot is an hour old and the home is unreachable', async () => {
    const now = Date.now();
    const { w, call } = setup({ home: { robots: { c_1: placed({ id: 'c_1' }) } } });
    w.worker.store.update((d) => { d.machines![H] = { name: 'mac', reachable: true, since: 1, snapshot: { version: 1, at: now } }; });
    const brief = async () => (await call('robot.show', { id: 'c_1' }) as { result: { text: string } }).result.text;
    expect(await brief()).not.toContain('context as of');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now + 61 * 60_000);
    const text = await brief();
    expect(text).toContain(`context as of ${new Date(now).toISOString()}; mac is not reachable`);
    expect(text.split('\n').slice(0, 2)).toEqual(['# Svall context', `context as of ${new Date(now).toISOString()}; mac is not reachable`]);
    vi.useRealTimers();
    await w.link();
    expect(await brief()).not.toContain('context as of');
    expect(await brief()).not.toContain('is not reachable');
  });
});

describe('a robot the home starts on a worker', () => {
  const onWorker = (w: ReturnType<typeof setup>['w'], p: Record<string, unknown>) => dispatch({ id: 1, method: 'robot.create', params: { islandId: 'i_1', machine: W, ...p } }, w.home.ctx);

  it('keeps a delegated slot when the home times out before the worker opens its window', async () => {
    const { w, clone, create, call, opened } = setup();
    await w.link();
    await call('robot.leadership.set', { agreed: true, cap: 1 });
    const lead = madeIn(await create({ leader: true, cwd: clone }));
    const start = () => onWorker(w, { cwd: clone, startedBy: lead.id });
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const open = w.worker.fleet.createRobot.bind(w.worker.fleet);
    vi.spyOn(w.worker.fleet, 'createRobot').mockImplementationOnce(async (p, id) => {
      entered();
      await gate;
      return open(p, id);
    });
    const send = w.home.links.call.bind(w.home.links);
    const rpc = vi.spyOn(w.home.links, 'call').mockImplementation(async (machine, method, params, options) => {
      if (method !== 'robot.createDelegated') return send(machine, method, params, options);
      void send(machine, method, params, options).catch(() => {});
      await started;
      throw new ApiError('timeout', 'late worker');
    });
    try {
      expect(await start()).toMatchObject({ error: { code: 'timeout' } });
      await until(() => rpc.mock.calls.some(([, method]) => method === 'robot.creationStatus'));
      expect(await start()).toMatchObject({ error: { code: 'invalid' } });
    } finally {
      rpc.mockRestore();
      release();
    }
    await until(() => Object.values(w.home.store.state.robots).some(r => r.startedBy === lead.id));
    expect(await start()).toMatchObject({ error: { code: 'invalid' } });
    expect(opened).toHaveLength(2);
  });

  it('applies the first agreement before starting a remote leader, and counts its local delegations at home', async () => {
    const { w, clone, create, call, opened } = setup();
    await w.link();
    expect(await call('robot.leadership.set', { agreed: true, cap: 1 })).toMatchObject({ result: {} });
    const result = await create({ leader: true, cwd: clone });
    expect(result).toMatchObject({ result: { machine: W, leader: true } });
    const lead = madeIn(result);
    // Simulate a promotion whose snapshot has not reached the caller yet.
    w.worker.store.update((d) => { delete d.robots[lead.id].leader; });
    const worker = await create({ startedBy: lead.id });
    expect(worker).toMatchObject({ result: { machine: W, startedBy: lead.id, delegated: true } });
    expect(w.home.store.state.robots[madeIn(worker).id].delegated).toBe(true);
    expect(await create({ startedBy: lead.id })).toMatchObject({ error: { code: 'invalid', message: expect.stringContaining('limit of 1') } });
    expect(opened).toHaveLength(2);
  });

  it('is made there, journaled home, and answered as the home holds it', async () => {
    const { w, clone, opened } = setup();
    await w.link();
    const made = madeIn(await onWorker(w, { cwd: clone, name: 'far' }));
    expect(made).toMatchObject({ name: 'far', machine: W, cwd: clone, islandId: 'i_1' });
    expect(opened).toEqual([made.id]);
    expect(w.home.store.state.robots[made.id]).toEqual(made);
    expect(w.worker.store.state.robots[made.id]).toMatchObject({ machine: W, placement: { generation: 0 } });
    await drained(w);
  });

  it('is refused in the worker\'s own words for a folder it lacks, and for mission control before the worker is asked', async () => {
    const { w, clone, opened } = setup({ home: { islands: { i_1: island, [HOME_ISLAND]: { ...island, id: HOME_ISLAND, kind: 'home', name: 'mission control', position: { x: 20, y: 0 } } } } });
    await w.link();
    expect(await onWorker(w, { cwd: path.join(clone, 'gone') })).toMatchObject({ error: { code: 'not_a_folder', data: { kind: 'missing' } } });
    expect(await onWorker(w, { cwd: clone, islandId: HOME_ISLAND })).toMatchObject({ error: { code: 'invalid', message: 'mission control stays on its home; start it on another island' } });
    expect(opened).toEqual([]);
  });

  it('a worker makes one named for itself and sends one named for another machine home', async () => {
    const { w, clone, create, opened } = setup();
    expect([w.worker.mutations.serves('robot.create', { machine: W }), w.worker.mutations.serves('robot.create', { machine: H }), w.worker.mutations.serves('robot.create', {})]).toEqual([true, false, true]);
    await w.link();
    expect(madeIn(await create({ cwd: clone, machine: W }))).toMatchObject({ machine: W });
    expect(opened).toHaveLength(1);
  });

  it('is made on an island the home has only just made', async () => {
    const { w, clone } = setup();
    await w.link();
    const { id } = (await dispatch({ id: 1, method: 'island.create', params: { name: 'fresh' } }, w.home.ctx) as { result: Island }).result;
    expect(madeIn(await onWorker(w, { cwd: clone, islandId: id }))).toMatchObject({ machine: W, islandId: id });
    await drained(w);
  });

  it('lists its folders for the home, with what the home found for it to clone', async () => {
    const { w, clone } = setup();
    await w.link();
    const offer = { path: path.join(w.worker.paths.home, 'absent'), remote: 'git@github.com:a/absent.git', from: H };
    const listed = await w.home.links.call<{ machine: string; folders: { path: string; remote?: string }[]; start?: string }>(W, 'workspace.clones', { islandId: 'i_1', offers: [offer, { ...offer, path: clone }] });
    expect(listed.machine).toBe(W);
    // a place it holds is listed as it is, and one it lacks as a clone to make
    expect(listed.folders.slice(0, 2)).toEqual([{ ...offer, clone: true }, { path: clone, clone: true }]);
    expect(listed.start).toBe(offer.path);
    // a place with no clone to make is listed only where it is
    const plain = await w.home.links.call<typeof listed>(W, 'workspace.clones', { islandId: 'i_1', offers: [{ path: offer.path, from: H }, { path: clone, from: H }] });
    expect(plain.start).toBe(clone);
  });
});
