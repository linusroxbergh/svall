import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { methods, type AgentKind, type Robot } from '@svall/protocol';
import { Config } from '../src/config.js';
import { Fleet } from '../src/fleet.js';
import { silentLogger } from '../src/log.js';
import { resolvePaths } from '../src/paths.js';
import { ProcessTable } from '../src/processes.js';
import { Store } from '../src/store.js';
import { Tmux, type LiveWindow } from '../src/tmux/tmux.js';
import { cleanHomes, makeHome } from './helpers.js';

afterEach(() => { vi.restoreAllMocks(); cleanHomes(); });
const id = 'c_abc123';
const from = '8a6216b5-1234-4567-a987-123456789012';
const next = 'fffffef1-1234-4567-a987-123456789012';
const note = 'Preserve the dirty tree. Check the test. $(echo do-not-execute)';
const by = 'c_abc456';

function fixture(kind: AgentKind = 'codex', args = 'codex --no-daemon -c check_for_update_on_startup=false -p test -m old --yolo -- task') {
  const paths = resolvePaths(makeHome());
  const store = Store.load(paths.state, () => {});
  const tmux = new Tmux(paths.tmuxSock, paths.tmuxConf, 'unused');
  const fleet = new Fleet({ store, paths, config: Config.parse({}), tmux, log: silentLogger, processes: async () => [], runTimeoutMs: 50 });
  const island = fleet.createIsland({ name: 'Test' });
  const old = path.join(paths.home, 'old.jsonl');
  fs.writeFileSync(old, 'previous conversation');
  const dirty = path.join(paths.home, 'uncommitted');
  fs.writeFileSync(dirty, 'my edit');
  const window = (n: number): LiveWindow => ({ name: id, windowId: '@' + n, paneId: '%' + n, panePid: n, path: paths.home, activity: 1, dead: false, command: kind });
  let live: LiveWindow[] = [window(1)];
  const pid = 111111;
  const state: Robot = {
    id, name: 'Ada', islandId: island.id, startedBy: by, agentProfile: 'test', cell: { x: 1, y: 1 }, portrait: 'fox',
    cwd: paths.home, note: 'manual', instructions: 'keep', shell: { lastOutputAt: 0 }, context: [], unread: false, tmux: { windowId: '@1', paneId: '%1' },
    agent: { kind, pid, sessionId: from, model: 'chosen', transcriptPath: old, status: 'idle', lastActivityAt: 2, contextPct: 87, brief: 'old brief' },
    asks: { next: 2, open: [{ at: 1, label: 'Publish?', text: 'Publish now?', n: 1 }] },
    report: { to: by, prompt: 'p' }, inbox: [{ from: by, text: 'pending' }], relayed: { n: 5 },
  };
  store.update(d => { d.robots[id] = state; d.robots[by] = { ...state, id: by, name: 'Lead', cell: { x: 2, y: 2 } }; });
  const mutate = (fn: (r: Robot) => void) => store.update(d => fn(d.robots[id]));
  const robot = () => fleet.robot(id);
  const table = vi.spyOn(ProcessTable, 'read').mockImplementation(async () => {
    const proc = (pid: number, ppid: number, pgid: number, tpgid: number, args: string) => ({ pid, ppid, pgid, tpgid, args, stat: 'S' });
    return new ProcessTable(live.flatMap(w => w.panePid === 1 ? [proc(1, 0, 1, pid, 'zsh'), proc(pid, 1, pid, pid, args)] : [proc(2, 0, 2, 2, 'zsh')]));
  });
  vi.spyOn(tmux, 'listWindows').mockImplementation(async () => live);
  vi.spyOn(tmux, 'run').mockResolvedValue('');
  vi.spyOn(tmux, 'hasWindow').mockImplementation(async wid => live.some(w => w.windowId === wid));
  const screen = vi.spyOn(tmux, 'screen').mockResolvedValue({ rows: [kind === 'claude' ? '❯ ' : '› '], shown: true, command: kind, cursor: 0 });
  const kill = vi.spyOn(tmux, 'killWindow').mockImplementation(async wid => { live = live.filter(w => w.windowId !== wid); });
  const open = vi.spyOn(tmux, 'newWindow').mockImplementation(async (name, cwd) => {
    expect([name, cwd]).toEqual([id, paths.home]);
    expect(live).toEqual([]);
    expect(Store.load(paths.state, () => {}).state.robots[id].handover?.original?.revive?.command).toContain(from);
    live.push(window(2));
    return { windowId: '@2', paneId: '%2' };
  });
  let command = '', prompt = '';
  const send = vi.spyOn(tmux, 'sendLine').mockImplementation(async (_, line) => {
    expect(line).toContain('. ');
    command = fs.readFileSync(path.join(paths.home, id + '.prompt'), 'utf8');
    const task = fs.readdirSync(paths.tasks).find(n => !n.includes('handover'))!;
    prompt = fs.readFileSync(path.join(paths.tasks, task), 'utf8');
    const base = { robotId: id, sessionId: next, backend: kind };
    await fleet.onSocketEvent({ hook: { ...base, name: 'SessionStart' } });
    await fleet.onSocketEvent({ hook: { ...base, name: 'UserPromptSubmit', prompt: { id: 'p2', text: prompt } } });
  });
  return { fleet, paths, tmux, robot, mutate, state, table, open, kill, send, screen, dirty, old, launch: () => ({ command, prompt }) };
}

it('keeps the robot, workspace, asks and messages, starts a different session and rotates only the checkpoint', async () => {
  const { fleet, state, robot, mutate, launch, dirty, old } = fixture();
  mutate(r => { r.checkpoint = { kind: 'codex', sessionId: 'earlier', at: 2, file: '/old.md', transcriptPath: '/old.log', note: 'obsolete' }; });
  expect(await fleet.handover({ id, note })).toEqual({ status: 'started', sessionId: next });
  const r = robot();
  expect(r).toMatchObject({ id, startedBy: by, agentProfile: 'test', instructions: 'keep', note: 'manual', cwd: state.cwd,
    agent: { kind: 'codex', status: 'working', sessionId: next }, report: { to: by, prompt: 'p2' }, asks: state.asks, inbox: state.inbox, relayed: state.relayed });
  expect(r.agent?.contextPct).toBeUndefined();
  expect(r.handover).toBeUndefined();
  expect(r.history).toEqual([{ kind: 'codex', sessionId: 'earlier', at: 2, file: '/old.md', transcriptPath: '/old.log' }]);
  expect(r.checkpoint).toMatchObject({ sessionId: from, transcriptPath: old, note });
  expect(fs.readFileSync(r.checkpoint!.file, 'utf8')).toBe(note + '\n');
  expect(fs.readFileSync(old, 'utf8')).toBe('previous conversation');
  expect(fs.readFileSync(dirty, 'utf8')).toBe('my edit');
  expect(launch().command).toContain("-p 'test' -m 'chosen' --yolo");
  expect(launch().command).not.toMatch(/do-not-execute|resume/);
  expect(launch().prompt).toContain(note);
  expect(launch().prompt).toContain('1 Publish?');
  expect(launch().prompt).not.toMatch(/obsolete|previous conversation/);
  expect(fleet.brief(id)).not.toContain('obsolete');
});

it('requires a checkpoint from the working agent itself and switches only after its Stop', async () => {
  const { fleet, mutate, robot, kill } = fixture();
  mutate(c => { c.agent!.status = 'working'; });
  await expect(fleet.handover({ id, note })).rejects.toThrow('working');
  expect(await fleet.handover({ id, note, self: true })).toEqual({ status: 'waiting' });
  expect(kill).not.toHaveBeenCalled();
  await expect(fleet.handover({ id, note })).rejects.toThrow('Wait');
  expect(() => fleet.reviveRobot(id)).toThrow('Wait');
  await expect(fleet.sleepRobot(id)).rejects.toThrow('Wait');
  await expect(fleet.closeRobot(id)).rejects.toThrow('Wait');
  expect(await fleet.send(id, by, 'while waiting')).toBe('queued');
  await fleet.onSocketEvent({ hook: { robotId: id, backend: 'codex', sessionId: from, name: 'Stop' } });
  await fleet.settle();
  expect(robot().agent?.sessionId).toBe(next);
  expect(robot().inbox?.at(-1)?.text).toContain('while waiting');
});

it('leaves the old session in place when a new prompt supersedes the checkpoint', async () => {
  const { fleet, mutate, robot, kill } = fixture();
  mutate(c => { c.agent!.status = 'working'; });
  await fleet.handover({ id, note, self: true });
  await fleet.onSocketEvent({ hook: { robotId: id, backend: 'codex', sessionId: from, name: 'UserPromptSubmit', prompt: { id: 'p', text: 'more' } } });
  await fleet.settle();
  expect(robot().handoverError).toContain('changed');
  expect(kill).not.toHaveBeenCalled();
});

it('refuses stale, blocked, queued, background or unsupported launches and a draft without disturbing a pane', async () => {
  const { fleet, paths, mutate, screen, kill } = fixture();
  await expect(fleet.handover({ id, sessionId: next, note })).rejects.toThrow('matching');
  mutate(c => { c.agent!.status = 'blocked'; });
  await expect(fleet.handover({ id, note })).rejects.toThrow('Answer');
  mutate(c => { c.agent!.status = 'idle'; c.report!.queued = true; });
  await expect(fleet.handover({ id, note })).rejects.toThrow('delivered');
  mutate(c => { delete c.report!.queued; c.agent!.background = true; });
  await expect(fleet.handover({ id, note })).rejects.toThrow('pending');
  mutate(c => { delete c.agent!.background; });
  screen.mockResolvedValue({ rows: ['› draft'], shown: true, cursor: 0, command: 'codex' });
  await expect(fleet.handover({ id, note })).rejects.toThrow('draft');
  expect(kill).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(paths.home, id + '.prompt'))).toBe(false);
  const unsafe = fixture('claude', 'claude --unknown value');
  await expect(unsafe.fleet.handover({ id, note })).rejects.toThrow('repeat');
  expect(unsafe.kill).not.toHaveBeenCalled();
});

it('keeps Claude role, model and permission flags but never starts another worktree', async () => {
  const { fleet, launch } = fixture('claude', 'node /npm/claude-code/cli.js -w branch --agent dev --effort high --permission-mode plan --model opus');
  await fleet.handover({ id, note });
  expect(launch().command).toContain("claude --agent 'dev' --effort 'high' --permission-mode 'plan' --model 'chosen'");
});

it('requires an acknowledged fresh prompt and restores the original dormant session after a silent start', async () => {
  const { fleet, send, robot, kill } = fixture();
  send.mockImplementation(async () => { await fleet.onSocketEvent({ hook: { robotId: id, sessionId: next, backend: 'codex', name: 'SessionStart' } }); });
  await expect(fleet.handover({ id, note })).rejects.toThrow('acknowledge');
  expect(kill.mock.calls).toEqual([['@1'], ['@2']]);
  expect(robot()).toMatchObject({ agent: { sessionId: from }, revive: { command: expect.stringContaining(from) }, resumeError: expect.stringContaining('Revive') });
  expect(robot().tmux).toBeUndefined();
  expect(robot().checkpoint).toBeUndefined();
});

it('never opens beside a surviving window and never loses the original on launch failure', async () => {
  const { fleet, robot, kill, open } = fixture();
  kill.mockResolvedValueOnce(undefined);
  await expect(fleet.handover({ id, note })).rejects.toThrow('still open');
  expect(open).not.toHaveBeenCalled();
  expect(robot().tmux?.windowId).toBe('@1');
  open.mockRejectedValueOnce(new Error('spawn failed'));
  await expect(fleet.handover({ id, note })).rejects.toThrow('spawn failed');
  expect(robot().revive?.command).toContain(from);
  expect(robot().handover).toBeUndefined();
});

it('forwards a placed robot to its machine, never touching a local pane', async () => {
  const { fleet, paths, tmux, open } = fixture();
  const forward = vi.fn(async () => ({ status: 'waiting' }));
  const remote = { forward, runsHere: () => false } as unknown as ConstructorParameters<typeof Fleet>[0]['remote'];
  const home = new Fleet({ store: fleet['deps'].store, paths, config: Config.parse({}), tmux, log: silentLogger, remote });
  expect(await home.handover({ id, note })).toEqual({ status: 'waiting' });
  expect(forward).toHaveBeenCalledWith(id, 'robot.handover', { id, note });
  expect(open).not.toHaveBeenCalled();
});

it('rejects empty and oversized checkpoint notes at the protocol boundary', () => {
  for (const note of [' ', 'x'.repeat(16001)]) expect(methods['robot.handover'].params.safeParse({ id, note }).success).toBe(false);
});

it('uses a dormant resume only for flags, after confirming the old pane and process are gone', async () => {
  const { fleet, mutate, tmux, robot, launch } = fixture();
  await tmux.killWindow('@1');
  mutate(c => {
    delete c.tmux;
    c.revive = { command: `codex resume -c tui.resume_cwd=session --profile 'test' ${from}` };
  });
  expect(await fleet.handover({ id, note })).toEqual({ status: 'started', sessionId: next });
  expect(launch().command).toContain("--profile 'test' --model 'chosen'");
  expect(launch().command).not.toContain('resume');
  expect(robot().revive).toBeUndefined();
});

it('reserves the session on ambiguous exit and recovers safely once the pane goes away', async () => {
  const { fleet, robot, open, send, kill } = fixture();
  send.mockRejectedValueOnce(new Error('send failed'));
  const close = kill.getMockImplementation()!;
  kill.mockImplementationOnce(close).mockResolvedValueOnce(undefined);
  await expect(fleet.handover({ id, note })).rejects.toThrow('--recover');
  expect(robot().handover?.original?.agent?.sessionId).toBe(from);
  expect(() => fleet.reviveRobot(id)).toThrow('Wait');
  expect(() => fleet.run(id, 'message', true)).toThrow('Wait');
  await close('@2');
  expect(await fleet.handover({ id, recover: true })).toEqual({ status: 'recovered' });
  expect(robot().handover).toBeUndefined();
  expect(robot().revive?.command).toContain(from);
  expect(open).toHaveBeenCalledTimes(1);
});

it('only asks the existing agent to prepare when no note was supplied', async () => {
  const { fleet, kill, send } = fixture();
  send.mockResolvedValueOnce(undefined);
  expect(await fleet.handover({ id })).toEqual({ status: 'delivered' });
  expect(send.mock.calls[0][1]).toContain('svall robot handover --note');
  expect(kill).not.toHaveBeenCalled();
});

it('reads the old transcript through the normal bounded reader without accepting arbitrary paths', async () => {
  const { fleet, old } = fixture('claude', 'claude');
  fs.writeFileSync(old, JSON.stringify({ type: 'user', message: { role: 'user', content: 'the previous task' } }) + '\n');
  await fleet.handover({ id, note });
  const params = methods['robot.transcript'].params.parse({ id, previous: from });
  expect((await fleet.readPage(params)).text).toContain('the previous task');
  await expect(fleet.readPage(methods['robot.transcript'].params.parse({ id, previous: old }))).rejects.toThrow('No such handover');
});

it('does not replace a blocked or interrupted turn that was still running when it requested the switch', async () => {
  const { fleet, mutate, kill, robot } = fixture();
  mutate(c => { c.agent!.status = 'working'; });
  await fleet.handover({ id, note, self: true });
  await fleet.onSocketEvent({ hook: { robotId: id, backend: 'codex', sessionId: from, name: 'Interrupt' } });
  await fleet.settle();
  expect(kill).not.toHaveBeenCalled();
  expect(robot().handoverError).toContain('did not finish');
});

it('recovers the original resume from disk across a daemon restart before the new window opens', async () => {
  const { fleet, tmux, paths, mutate, open, kill, state } = fixture();
  await tmux.killWindow('@1');
  mutate(c => {
    c.handover = { phase: 'starting', at: 123, from, note, original: {
      cwd: state.cwd, agent: state.agent!, revive: { command: `codex resume -c tui.resume_cwd=session ${from}` }, unread: false,
    } };
    delete c.agent;
    delete c.tmux;
  });
  const store = Store.load(paths.state, () => {});
  const restarted = new Fleet({ ...fleet['deps'], store });
  await restarted['handovers'].recover(id);
  expect(restarted.robot(id)).toMatchObject({ agent: { sessionId: from }, revive: { command: expect.stringContaining(from) } });
  expect(restarted.robot(id).handover).toBeUndefined();
  expect(open).not.toHaveBeenCalled();
  expect(kill).toHaveBeenCalledTimes(1);
});

it('prefers the latest Codex rollout model over a stale hook and retains custom config flags', async () => {
  const { fleet, old, launch } = fixture('codex', 'codex -c model_reasoning_effort=high -m original --no-daemon');
  fs.writeFileSync(old, JSON.stringify({ type: 'turn_context', payload: { model: 'selected-model' } }) + '\n');
  await fleet.handover({ id, note });
  expect(launch().command).toContain("-c 'model_reasoning_effort=high' -m 'selected-model'");
});

it('opens a standalone OpenCode session without its old session selector', async () => {
  const { fleet, launch, screen } = fixture('opencode', `opencode --standalone --auto -s ${from}`);
  screen.mockResolvedValue({ rows: ['┃ ', '┃ Plan'], shown: true, cursor: 0, command: 'opencode' });
  await fleet.handover({ id, note });
  expect(launch().command).toContain('opencode --standalone --auto --prompt=');
  expect(launch().command).not.toContain(from);
});

it('leaves a different window with the robot name alone during rollback', async () => {
  const { fleet, tmux, send, kill, robot } = fixture();
  send.mockImplementationOnce(async () => {
    const windows = await tmux.listWindows();
    Object.assign(windows[0], { windowId: '@3', paneId: '%3' });
    throw new Error('send failed');
  });
  await expect(fleet.handover({ id, note })).rejects.toThrow('different terminal');
  expect(kill).toHaveBeenCalledTimes(1);
  expect(robot().handover?.original?.agent?.sessionId).toBe(from);
});

it('refuses to kill a replacement agent of the same kind in the same pane', async () => {
  const { fleet, send, table, kill, robot } = fixture();
  send.mockImplementationOnce(async () => {
    table.mockResolvedValue(new ProcessTable([
      { pid: 2, ppid: 0, pgid: 2, tpgid: 333333, args: 'zsh', stat: 'S' },
      { pid: 333333, ppid: 2, pgid: 333333, tpgid: 333333, args: 'codex', stat: 'S' },
    ]));
    const base = { robotId: id, sessionId: next, backend: 'codex' as const, pid: 222222 };
    await fleet.onSocketEvent({ hook: { ...base, name: 'SessionStart' } });
    throw new Error('launch failed');
  });
  await expect(fleet.handover({ id, note })).rejects.toThrow('may be busy');
  expect(kill).toHaveBeenCalledTimes(1);
  expect(robot().handover?.original?.agent?.sessionId).toBe(from);
});

it('recognizes a revived Codex by its session before its first hook updates the pid', async () => {
  const { fleet, mutate } = fixture('codex', 'codex resume ' + from);
  mutate(c => { c.agent!.pid = 999999; });
  await expect(fleet.handover({ id, note })).resolves.toMatchObject({ status: 'started' });
});

it('does not advertise an undelivered request as a report owed by the fresh turn', async () => {
  const { fleet, mutate, launch, robot } = fixture();
  mutate(c => { c.report = { to: by, tagged: true, says: 'pending' }; });
  await fleet.handover({ id, note });
  expect(launch().prompt).not.toContain('You owe a report');
  expect(robot().report?.prompt).toBeUndefined();
});

it('rebinds an active report even when provider prompt ids repeat', async () => {
  const { fleet, mutate, robot } = fixture();
  mutate(c => { c.report = { to: by, prompt: 'p2', says: 'old turn' }; });
  await fleet.handover({ id, note });
  expect(robot().report).toEqual({ to: by, prompt: 'p2' });
});

it('waits through a stale prompt until the new session acknowledges this checkpoint', async () => {
  const { fleet, send, mutate } = fixture();
  const launch = send.getMockImplementation()!;
  send.mockImplementationOnce(async (...args) => {
    await launch(...args);
    let saved = '';
    mutate(c => {
      saved = c.agent!.lastPrompt!.text;
      c.agent!.lastPrompt!.text = 'previous prompt';
    });
    setTimeout(() => mutate(c => { c.agent!.lastPrompt!.text = saved; }), 5);
  });
  await expect(fleet.handover({ id, note })).resolves.toMatchObject({ status: 'started' });
});
