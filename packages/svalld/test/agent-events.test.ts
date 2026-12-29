import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { robotMessage, robotNotice, type Robot } from '@svall/protocol';
import { Config } from '../src/config.js';
import { RESUME_NOTE, type Proc } from '../src/dormancy.js';
import { AgentEvents } from '../src/fleet/agent-events.js';
import type { HookEvent } from '../src/hooks/receiver.js';
import { resolvePaths } from '../src/paths.js';
import { appendSessions } from '../src/retro/sessions.js';
import { Store } from '../src/store.js';
import { cleanHomes, makeHome } from './helpers.js';

afterEach(cleanHomes);

const DAEMON = '/u/.codex/bin/codex app-server --listen unix:// --managed-daemon';
const SID = '019eefb3-8d5c-7b00-ad02-80c4930f7426';
const SERVER = 900_001;

// the events of a fleet that is never started land in the store alone, with ps as the test lists it at the time
function events(procs: Proc[], delayMs = 20, failures = 0, brief = '') {
  const paths = resolvePaths(makeHome());
  const store = Store.load(paths.state, () => {});
  const c: Robot = {
    id: 'c_a', islandId: 'home', cell: { x: 1, y: 1 }, name: 'a', portrait: 'owl', note: '', cwd: '/tmp', context: [],
    shell: { lastOutputAt: 0 }, unread: false,
  };
  store.update((d) => { d.robots.c_a = c; });
  const log = { info: (m: string) => said.push(m), error: () => {} };
  const said: string[] = [];
  let reads = 0;
  const processes = async () => {
    reads++;
    const listed = [...procs];
    await new Promise((r) => setTimeout(r, delayMs));
    if (failures-- > 0) throw new Error('ps timed out');
    return listed;
  };
  const ev = new AgentEvents({
    store, config: Config.parse({}), log, render: () => brief, processes, refreshLinks: async () => {}, track: () => {},
    sessions: paths.retroSessions,
  });
  const hook = (name: HookEvent['name'], pid: number, o: Partial<HookEvent> = {}) => ev.apply({ hook: { robotId: 'c_a', backend: 'codex', name, sessionId: SID, pid, ...o } });
  const sessions = () => (fs.existsSync(paths.retroSessions) ? fs.readFileSync(paths.retroSessions, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as object) : []);
  return { store, hook, said, reads: () => reads, ev, sessions, paths };
}

describe('AgentEvents and a robot\'s open asks', () => {
  it('retires previous guidance when a dormant session resumes without its delivered brief', async () => {
    const { store, hook } = events([], 20, 0, '# Svall context\nCurrent brief');
    store.update((d) => {
      d.islands.home = { id: 'home', kind: 'home', name: 'mission control', description: '', instructions: '', context: [], position: { x: 0, y: 0 }, size: { w: 17, h: 4 }, seed: 7 };
      d.robots.c_a.agent = { kind: 'claude', sessionId: SID, status: 'idle', lastActivityAt: 1 };
    });
    const reply = await hook('SessionStart', 0, { backend: 'claude' });
    expect(reply).toContain('Previous Svall robot instructions and agent profiles no longer apply.');
    expect(reply).toContain('Current brief');
    expect(await hook('UserPromptSubmit', 0, { backend: 'claude' })).toBeUndefined();
  });

  it('names them on the first prompt after one is saved, and on no later one until another is', async () => {
    const { store, hook } = events([]);
    const prompt = () => hook('UserPromptSubmit', 0, { backend: 'claude', prompt: { id: 'p', text: 'go on' } });
    // a home whose clock is behind this machine's stamps an ask before the prompt it follows
    const save = (n: number, label: string) => store.update((d) => { (d.robots.c_a.asks ??= { next: 1, open: [] }).open.push({ n, label, text: 't', at: 1 }); });
    await hook('SessionStart', 0, { backend: 'claude' });
    expect(await prompt()).toBeUndefined();
    save(1, 'Deploy target');
    expect(await prompt()).toMatch(/^Your open asks: 1 Deploy target\. Run `svall robot resolve <number>`/);
    expect(await prompt()).toBeUndefined();
    save(2, 'Merge');
    expect(await prompt()).toMatch(/^Your open asks: 1 Deploy target; 2 Merge\. /);
    expect(await prompt()).toBeUndefined();
  });

  it('waits for the user\'s prompt, past a robot\'s message, svalld\'s line, a resume\'s note and a prompt nobody typed', async () => {
    const { store, hook } = events([]);
    const prompt = (text?: string) => hook('UserPromptSubmit', 0, { backend: 'claude', ...(text && { prompt: { id: 'p', text } }) });
    await hook('SessionStart', 0, { backend: 'claude' });
    store.update((d) => { d.robots.c_a.asks = { next: 2, open: [{ n: 1, label: 'Merge', text: 't', at: 1 }] }; });
    const bob = { name: 'bob', id: 'c_abc123' };
    for (const text of [robotMessage(bob, 'hi'), robotNotice(bob, 'is done'), RESUME_NOTE, undefined]) expect(await prompt(text)).toBeUndefined();
    expect(await prompt('staging')).toMatch(/^Your open asks: 1 Merge\. /);
  });

  it('names none to the second terminal\'s agent', async () => {
    const { store, hook } = events([]);
    store.update((d) => { d.robots.c_a.second = { cwd: '/tmp', unread: false }; d.robots.c_a.asks = { next: 2, open: [{ n: 1, label: 'Merge', text: 't', at: Date.now() }] }; });
    await hook('SessionStart', 0, { backend: 'claude', term: 2 });
    expect(await hook('UserPromptSubmit', 0, { backend: 'claude', term: 2, prompt: { id: 'p', text: 'go on' } })).toBeUndefined();
  });
});

describe('AgentEvents and the shared codex server', () => {
  it('reads the process list once for the events that arrive together, and says once whose hooks it drops', async () => {
    const { store, hook, said, reads } = events([{ pid: SERVER, ppid: 1, pgid: SERVER, args: DAEMON }]);
    await Promise.all([hook('SessionStart', SERVER), hook('UserPromptSubmit', SERVER), hook('PreToolUse', SERVER)]);
    expect(reads()).toBe(1);
    expect(store.state.robots.c_a.agent).toBeUndefined();
    expect(said).toEqual([`hooks from Codex's shared server (pid ${SERVER}) ignored: they name no terminal of their own`]);
    // the verdict holds without another look
    await hook('Stop', SERVER);
    expect(reads()).toBe(1);
    expect(said).toHaveLength(1);
  });

  it('looks again for a pid the shared listing lacks, which started after it', async () => {
    const procs: Proc[] = [{ pid: SERVER, ppid: 1, pgid: SERVER, args: DAEMON }];
    const { store, hook, reads } = events(procs);
    const first = hook('SessionStart', SERVER);
    procs.push({ pid: 900_002, ppid: SERVER, pgid: 900_002, args: 'claude -p' });
    await Promise.all([first, hook('SessionStart', 900_002, { backend: 'claude', sessionId: '3f2b8c1e-6a4d-4e7b-9c21-5d8f0a1b2c3d' })]);
    expect(reads()).toBe(2);
    expect(store.state.robots.c_a.agent).toBeUndefined();
  });

  it('applies a robot\'s events in arrival order while one of them waits on ps', async () => {
    const { store, hook, reads } = events([{ pid: 300, ppid: 1, pgid: 300, args: 'codex --no-daemon' }]);
    store.update((d) => {
      d.robots.c_a.tmux = { windowId: '@1', paneId: '%1' };
      d.robots.c_a.agent = { kind: 'codex', sessionId: SID, status: 'done', lastActivityAt: 1, pid: 100, contextPct: 42, lastPrompt: { id: 'p', text: 'go', at: 1 } };
    });
    await hook('Stop', 100);
    // a revive resumed the session in a new process, and the old one's end comes while the new pid is looked up
    const started = hook('SessionStart', 300);
    const ended = hook('SessionEnd', 100);
    await Promise.all([started, ended]);
    expect(reads()).toBe(2);
    expect(store.state.robots.c_a.agent).toMatchObject({ sessionId: SID, pid: 300, contextPct: 42, lastPrompt: { text: 'go' } });
  });

  it('asks ps again after a read that failed, rather than drop the pid\'s events until the verdict would expire', async () => {
    const { store, hook, reads } = events([{ pid: 500, ppid: 1, pgid: 500, args: 'codex --no-daemon' }], 20, 1);
    await expect(hook('SessionStart', 500)).rejects.toThrow('ps timed out');
    await hook('SessionStart', 500);
    expect(reads()).toBe(2);
    expect(store.state.robots.c_a.agent).toMatchObject({ kind: 'codex', sessionId: SID, pid: 500 });
  });

  it('hears a codex on a server of its own, and spends no read on an event without a pid', async () => {
    const { store, hook, reads } = events([{ pid: 500, ppid: 1, pgid: 500, args: 'codex --no-daemon' }]);
    await hook('SessionStart', 500);
    expect(store.state.robots.c_a.agent).toMatchObject({ kind: 'codex', sessionId: SID, pid: 500 });
    await hook('Stop', 0);
    expect(reads()).toBe(1);
    expect(store.state.robots.c_a.agent?.status).toBe('done');
  });
});

describe('AgentEvents and the retro\'s record of sessions', () => {
  it('appends a line when a session takes the slot, and an end when it goes', async () => {
    const { store, hook, sessions } = events([]);
    store.update((d) => { d.robots.c_a.tmux = { windowId: '@1', paneId: '%1' }; });
    await hook('SessionStart', 0, { model: 'gpt-6-luna' });
    await hook('UserPromptSubmit', 0);
    await hook('SessionEnd', 0);
    expect(sessions()).toEqual([
      { at: expect.any(Number), session: SID, robot: 'c_a', island: 'home', cwd: '/tmp', agent: 'codex', model: 'gpt-6-luna' },
      { at: expect.any(Number), session: SID, end: expect.any(Number) },
    ]);
  });

  it('records each session a robot here holds now that the record doesn\'t name, in either terminal', async () => {
    const { store, ev, sessions, paths } = events([]);
    const [named, second, far] = ['3f2b8c1e-6a4d-4e7b-9c21-5d8f0a1b2c3d', '5a6b7c8d-1e2f-4a3b-8c4d-9e0f1a2b3c4d', '7c8d9e0f-2a3b-4c5d-8e6f-1a2b3c4d5e6f'];
    appendSessions(paths.retroSessions, [{ at: 1, session: named, robot: 'c_b' }]);
    store.update((d) => {
      d.robots.c_a.agent = { kind: 'claude', sessionId: SID, status: 'idle', lastActivityAt: 1 };
      d.robots.c_a.second = { cwd: '/elsewhere', unread: false, agent: { kind: 'codex', sessionId: second, status: 'idle', lastActivityAt: 1 } };
      d.robots.c_b = { ...d.robots.c_a, id: 'c_b', agent: { kind: 'claude', sessionId: named, status: 'idle', lastActivityAt: 1 } };
      delete d.robots.c_b.second;
      d.robots.c_w = { ...d.robots.c_b, id: 'c_w', cwd: '/home/w/proj', agent: { kind: 'claude', sessionId: far, status: 'idle', lastActivityAt: 1 } };
    });
    const here = (c: { id: string }) => c.id !== 'c_w';
    ev.recordCurrent(here);
    ev.recordCurrent(here);
    expect(sessions().slice(1)).toEqual([
      expect.objectContaining({ session: SID, robot: 'c_a', cwd: '/tmp', agent: 'claude' }),
      expect.objectContaining({ session: second, robot: 'c_a', cwd: '/elsewhere', agent: 'codex' }),
    ]);
    expect(path.dirname(paths.retroSessions)).toBe(paths.retro);
  });

  it('writes a session a move brought in full on its first hook, though the hook changes nothing the slot shows', async () => {
    const { store, hook, sessions, paths } = events([]);
    appendSessions(paths.retroSessions, [{ at: 1, session: 'elsewhere', robot: 'c_b' }]);
    store.update((d) => {
      d.robots.c_a.tmux = { windowId: '@1', paneId: '%1' };
      d.robots.c_a.agent = { kind: 'codex', sessionId: SID, status: 'idle', lastActivityAt: 1 };
    });
    await hook('SessionStart', 0);
    await hook('UserPromptSubmit', 0);
    expect(sessions().slice(1)).toEqual([{ at: expect.any(Number), session: SID, robot: 'c_a', island: 'home', cwd: '/tmp', agent: 'codex' }]);
  });

  it("records a run the robot's agent started as the robot's, once, and no subagent of its own", async () => {
    const { store, hook, sessions } = events([]);
    const run = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
    store.update((d) => {
      d.robots.c_a.tmux = { windowId: '@1', paneId: '%1' };
      d.robots.c_a.agent = { kind: 'claude', sessionId: SID, status: 'working', lastActivityAt: 1, pid: process.pid };
    });
    const nested = { backend: 'opencode' as const, sessionId: run, cwd: '/w/core-api' };
    await hook('SessionStart', 999_999, nested);
    await hook('PreToolUse', 999_999, nested);
    await hook('PreToolUse', process.pid, { backend: 'claude', agentId: 'a1' });
    expect(store.state.robots.c_a.agent?.sessionId).toBe(SID);
    expect(sessions()).toEqual([
      expect.objectContaining({ session: SID, robot: 'c_a', agent: 'claude' }),
      { at: expect.any(Number), session: run, robot: 'c_a', island: 'home', cwd: '/w/core-api', agent: 'opencode' },
    ]);
  });
});

describe('context reminders', () => {
  const active = () => {
    const f = events([], 0);
    f.store.update((d) => {
      d.robots.c_a.tmux = { windowId: '@1', paneId: '%1' };
      d.robots.c_a.second = { tmux: { windowId: '@2', paneId: '%2' }, cwd: '/tmp', unread: false };
    });
    return { ...f, agent: () => f.store.state.robots.c_a.agent,
      status: (contextPct: number, sessionId = SID, term?: 2) => f.ev.apply({ status: { robotId: 'c_a', sessionId, contextPct, term } }) };
  };

  it.each([true, false])('directs leaders to hand over only with the built-in role enabled (%s)', async (builtin) => {
    const { store, hook, status } = active();
    store.update(d => {
      d.robots.c_a.leader = true;
      if (!builtin) d.leadership = { builtinOff: true };
    });
    const tool = { backend: 'codex', contextReply: true } as const;
    await hook('SessionStart', process.pid, tool);
    await hook('UserPromptSubmit', process.pid, tool);
    await status(60);
    const notice = await hook('PostToolUse', process.pid, tool);
    if (builtin) expect(notice).toMatch(/60% used.*fresh leader session.*next safe checkpoint.*svall robot handover --note/);
    else expect(notice).toContain('decide whether');
    expect(await hook('PostToolUse', process.pid, tool)).toBeUndefined();
  });

  it('reminds after an approved tool returns to work', async () => {
    const { agent, hook, status } = active();
    const tool = { backend: 'codex' as const, toolName: 'Bash' };
    await hook('SessionStart', process.pid, tool);
    await hook('UserPromptSubmit', process.pid, tool);
    await status(65);
    await hook('PermissionRequest', process.pid, tool);
    expect(agent()?.status).toBe('blocked');
    expect(await hook('PostToolUse', process.pid, { ...tool, contextReply: true })).toContain('65% used');
  });

  it('returns one notice in the active main hook, never on status, stop, resume or a nested run', async () => {
    const { agent, hook, status, paths } = active();
    const post = (extra?: Partial<HookEvent>) => hook('PostToolUse', process.pid, { backend: 'claude', contextReply: true, ...extra });
    await hook('SessionStart', process.pid, { backend: 'claude' });
    await hook('UserPromptSubmit', process.pid, { backend: 'claude', prompt: { id: 'p', text: 'go' } });
    await status(59);
    expect(await post()).toBeUndefined();
    expect(await status(60)).toBeUndefined();
    expect(await post({ agentId: 'sub' })).toBeUndefined();
    expect(await post({ contextReply: undefined })).toBeUndefined();
    expect(await post({ sessionId: 'stale' })).toBeUndefined();
    expect(await hook('PostToolUse', process.ppid, { backend: 'claude', contextReply: true })).toBeUndefined();
    expect(agent()?.contextTold).toBeUndefined();
    const replies = await Promise.all([post(), post()]);
    expect(replies[0]).toMatch(/60% used.*svall robot handover.*safe/);
    expect(replies[1]).toBeUndefined();
    expect(agent()?.lastPrompt?.text).toBe('go');
    expect(Store.load(paths.state, () => {}).state.robots.c_a.agent?.contextTold).toBe(true);
    expect(await hook('Stop', process.pid, { backend: 'claude' })).toBeUndefined();
    await status(20);
    await status(80);
    await hook('SessionStart', process.pid, { backend: 'claude' });
    expect(await hook('UserPromptSubmit', process.pid, { backend: 'claude' })).toBeUndefined();
    await hook('SessionStart', process.pid, { backend: 'claude', sessionId: 'fresh' });
    await status(100);
    await status(100, '');
    expect(agent()?.contextPct).toBeUndefined();
    expect(agent()?.contextTold).toBeUndefined();
    await status(95, 'fresh');
    await hook('SessionStart', process.pid, { backend: 'claude', sessionId: 'fresh', compacted: true });
    expect(agent()?.contextPct).toBeUndefined();
    await status(65, 'fresh');
    expect(agent()?.status).toBe('idle');
    expect(await hook('UserPromptSubmit', process.pid, { backend: 'claude', sessionId: 'fresh' })).toContain('65% used');
  });

  it('uses the current fleet threshold, waits for active work and keeps asks and the second terminal separate', async () => {
    const { store, hook, status, agent } = active();
    const prompt = { id: 'p', text: 'go' };
    await hook('SessionStart', 0, { backend: 'claude', term: 2 });
    await status(99, SID, 2);
    expect(await hook('UserPromptSubmit', 0, { backend: 'claude', term: 2, prompt })).toBeUndefined();
    expect(store.state.robots.c_a.second?.agent?.contextTold).toBeUndefined();
    await hook('SessionStart', 0, { backend: 'claude' });
    await status(75);
    store.update((d) => { d.contextNoticePct = 0; });
    expect(await hook('UserPromptSubmit', 0, { backend: 'claude', prompt })).toBeUndefined();
    store.update((d) => { d.contextNoticePct = 80; });
    expect(await hook('PostToolUse', 0, { backend: 'claude', contextReply: true })).toBeUndefined();
    await hook('Stop', 0, { backend: 'claude' });
    await status(81);
    expect(agent()).toMatchObject({ status: 'done', contextPct: 81 });
    expect(agent()?.contextTold).toBeUndefined();
    store.update((d) => { d.robots.c_a.asks = { next: 2, open: [{ n: 1, label: 'Deploy', text: 't', at: 1 }] }; });
    expect(await hook('UserPromptSubmit', 0, { backend: 'claude', prompt })).toMatch(/Your open asks: 1 Deploy[\s\S]*81% used/);
    expect(store.state.robots.c_a.inbox).toBeUndefined();
    expect(store.state.robots.c_a.relayed).toBeUndefined();
  });

  it('picks up Codex usage from this hook’s rollout without returning tool output', async () => {
    const { hook, paths, store } = active();
    const transcriptPath = path.join(path.dirname(paths.state), 'rollout.jsonl');
    await hook('SessionStart', 0, { transcriptPath });
    await hook('UserPromptSubmit', 0);
    fs.writeFileSync(transcriptPath, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count',
      info: { last_token_usage: { total_tokens: 61 }, model_context_window: 100 } } }) + '\nprivate output\n');
    const reply = await hook('PostToolUse', 0, { contextReply: true });
    expect(reply).toContain('61% used');
    expect(reply).not.toContain('private output');
    fs.appendFileSync(transcriptPath, '{"type":"compacted"}\n');
    expect(await hook('PostToolUse', 0, { contextReply: true })).toBeUndefined();
    expect(store.state.robots.c_a.agent?.contextPct).toBeUndefined();
    expect(store.state.robots.c_a.agent?.contextTold).toBe(true);
  });

  it('gives OpenCode a single request-only notice without changing turn activity', async () => {
    const { hook, status, agent } = active();
    const oc = { backend: 'opencode' as const };
    await hook('SessionStart', 0, oc);
    await status(68);
    expect(await hook('Context', 0, oc)).toBeUndefined();
    expect(await hook('UserPromptSubmit', 0, oc)).toBeUndefined();
    const before = agent();
    expect(await hook('Context', 0, { ...oc, sessionId: 'old' })).toBeUndefined();
    expect(await hook('Context', 0, oc)).toContain('68% used');
    expect(await hook('Context', 0, oc)).toBeUndefined();
    expect(agent()).toEqual({ ...before, contextTold: true });
  });
});

describe('AgentEvents and reports', () => {
  it("brings in seen a finish a robot asked for, and unread one the user's own turn made", async () => {
    const { store, hook } = events([]);
    const lead: Robot = { ...store.state.robots.c_a, id: 'c_lead00', name: 'lead', cell: { x: 3, y: 1 }, agent: { kind: 'claude', sessionId: 's', status: 'idle', lastActivityAt: 0 } };
    store.update((d) => { d.robots.c_lead00 = lead; d.robots.c_a.tmux = { windowId: '@1', paneId: '%1' }; d.robots.c_a.report = { to: 'c_lead00' }; });
    await hook('SessionStart', 0, { backend: 'claude' });
    const shell = store.state.robots.c_a.shell.lastOutputAt;
    await hook('UserPromptSubmit', 0, { backend: 'claude', prompt: { id: 'p1', text: 'review PR 472' } });
    await hook('Stop', 0, { backend: 'claude', outcome: 'Tests passed' });
    expect(store.state.robots.c_a.agent?.outcome).toBe('Tests passed');
    expect(store.state.robots.c_a.agent?.status).toBe('done');
    expect(store.state.robots.c_a.unread).toBe(false);
    // an agent's hooks are no shell activity
    expect(store.state.robots.c_a.shell.lastOutputAt).toBe(shell);
    store.update((d) => { delete d.robots.c_a.report; });
    await hook('UserPromptSubmit', 0, { backend: 'claude', prompt: { id: 'p2', text: 'and again' } });
    expect(store.state.robots.c_a.agent?.outcome).toBeUndefined();
    await hook('Stop', 0, { backend: 'claude', outcome: 'private' });
    expect(store.state.robots.c_a.agent?.outcome).toBeUndefined();
    expect(store.state.robots.c_a.unread).toBe(true);
    // a report on a robot message yet to come leaves the user's own turn theirs
    store.update((d) => { d.robots.c_a.report = { to: 'c_lead00', after: 'p2', tagged: true }; });
    await hook('UserPromptSubmit', 0, { backend: 'claude', prompt: { id: 'p3', text: 'mine' } });
    await hook('Stop', 0, { backend: 'claude' });
    expect(store.state.robots.c_a.unread).toBe(true);
  });
});
