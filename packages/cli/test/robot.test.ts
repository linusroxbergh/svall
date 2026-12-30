import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, MachineId, WORKTREE_ACTION, type Asks, type MoveSheet, type Refusal, type Robot, type SetupRow } from '@svall/protocol';
import * as clients from '../src/client.js';
import * as prompt from '../src/prompt.js';
import type { Client } from '../src/client.js';
import { buildProgram } from '../src/program.js';
import { agentFor, termOf } from '../src/commands/robot.js';
import { robotCommands } from '../src/definitions/robot.js';
import { statusCommand } from '../src/definitions/status.js';
import { contextOf, readStatus, stateOf, statusText } from '../src/render.js';

// how a machine is reached from this Mac's terminal, as the registry names it
const THERE = (name: string) => ({ ssh: `linus@${name}`, svall: 'svall' });

const base: Robot = {
  id: 'c_a', islandId: 'i_1', cell: { x: 0, y: 0 }, name: 'a', portrait: 'fox', note: '', cwd: '/r', context: [],
  tmux: { windowId: '@1', paneId: '%1' }, shell: { lastOutputAt: 0 }, unread: false,
};
const agent = (status: 'working' | 'idle' | 'blocked' | 'done') => ({ kind: 'claude' as const, sessionId: 's', transcriptPath: '/t', status, lastActivityAt: 1 });

describe('readStatus', () => {
  it('separates offline state, a blocked second terminal and robot-wide asks without exposing the session', () => {
    const machine = MachineId.parse('810b1960-6c61-44ac-9d7c-c54f7ba5b995');
    const robot: Robot = { ...base, machine, agent: { ...agent('done'), shellsOnly: true },
      second: { ...base, agent: { ...agent('blocked'), prompt: 'need review' } },
      asks: { next: 2, open: [{ n: 1, label: 'QA', text: 'private question', at: 0 }] } };
    const state = { machines: { [machine]: { name: 'away', reachable: false, since: 0 } } };
    expect(statusText(readStatus(state, robot))).toContain('offline, last known done · shells running');
    const second = readStatus(state, robot, 2);
    expect(second).toMatchObject({ term: 2, state: 'blocked', askCount: 1, asks: ['QA'], reason: 'need review' });
    expect(JSON.stringify(second)).not.toMatch(/transcriptPath|sessionId|private question/);
  });
});

describe('stateOf', () => {
  it('reads as before with one terminal', () => {
    expect(stateOf(base)).toBe('shell');
    expect(stateOf({ ...base, agent: agent('done'), unread: true })).toBe('done*');
  });
  it('names the second session after the main one', () => {
    const second = { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, unread: false };
    expect(stateOf({ ...base, agent: agent('working'), second })).toBe('working +shell');
    expect(stateOf({ ...base, second: { ...second, agent: agent('done'), unread: true } })).toBe('shell +done*');
    expect(stateOf({ ...base, second: { cwd: '/tmp', unread: false, revive: { command: '' } } })).toBe('shell +dormant');
  });
  it('shows a robot whose robot messages wait on the user as blocked', () => {
    expect(stateOf({ ...base, agent: agent('idle'), relayed: { n: 200, held: 'h1' } })).toBe('blocked');
  });
});

describe('contextOf', () => {
  const withPct = (contextPct: number) => ({ ...agent('working'), contextPct });
  it('is empty without a context, and shows the fuller of the two sessions', () => {
    expect(contextOf(base)).toBe('');
    expect(contextOf({ ...base, agent: withPct(12) })).toBe('12%');
    expect(contextOf({ ...base, agent: withPct(12), second: { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, unread: false, agent: withPct(80) } })).toBe('80%');
    expect(contextOf({ ...base, agent: withPct(80), second: { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, unread: false, agent: withPct(12) } })).toBe('80%');
    expect(contextOf({ ...base, second: { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, unread: false, agent: withPct(30) } })).toBe('30%');
  });
});

describe('termOf', () => {
  it('takes 1, 2 or nothing', () => {
    expect(termOf(undefined)).toBeUndefined();
    expect(termOf('1')).toBeUndefined();
    expect(termOf('2')).toBe(2);
    expect(() => termOf('3')).toThrow(/--term/);
  });
});

describe('agentFor', () => {
  it('starts the main agent for --run alone and a bare --agent, and a named one otherwise', () => {
    expect(agentFor({ run: 'hi' }, 'codex')).toBe('codex');
    expect(agentFor({ agent: true }, 'codex')).toBe('codex');
    expect(agentFor({ agent: 'claude', run: 'hi' }, 'codex')).toBe('claude');
    expect(agentFor({ codex: true }, 'claude')).toBe('codex');
    expect(agentFor({ claude: true }, 'codex')).toBe('claude');
    expect(agentFor({ run: 'hi', command: 'node x.mjs' }, 'codex')).toBeUndefined();
    expect(agentFor({}, 'codex')).toBeUndefined();
  });
  it('starts opencode for --opencode', () => {
    expect(agentFor({ opencode: true }, 'claude')).toBe('opencode');
    expect(agentFor({ agent: 'opencode' }, 'claude')).toBe('opencode');
  });
});

describe('robot new', () => {
  it('refuses two agents, or an agent and a command, rather than drop one', async () => {
    const cmd = robotCommands(async () => { throw new Error('connected'); }, () => false, THERE);
    cmd.commands.find((c) => c.name() === 'new')!.exitOverride().configureOutput({ writeErr: () => {} });
    for (const flags of [['--claude', '--codex'], ['--agent', 'codex', '--command', 'x'], ['--codex', '--command', 'x'], ['--agent', '--claude']]) {
      await expect(cmd.parseAsync(['node', 'robot', 'new', '--island', 'i', '--cwd', '/tmp', ...flags]), flags.join(' ')).rejects.toThrow(/cannot be used with/);
    }
  });

  it('starts it on a named machine with the cwd left for that machine to read, and on this one by default or as local', async () => {
    const mac = MachineId.parse('810b1960-6c61-44ac-9d7c-c54f7ba5b995');
    const home = MachineId.parse('5f0c2a3e-1f43-4f0e-9d53-0c8f0c3f9a11');
    const state = { islands: { i_1: { id: 'i_1', name: 'home' } }, robots: {}, machines: { [mac]: { name: 'mac', reachable: true, since: 0 } } };
    const call = vi.fn(async (m: string, _p?: unknown) => (m === 'state.get' ? state : m === 'fleet.home' ? { machine: home, name: 'studio', mine: true, me: home } : { ...base, id: 'c_new' }));
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const run = (...args: string[]) => robotCommands(async () => ({ call, close() {} }) as unknown as Client, () => false, THERE)
      .parseAsync(['new', '--island', 'i_1', ...args], { from: 'user' });
    await run('--cwd', '~/code', '--machine', 'Mac');
    await run('--cwd', '/tmp', '--machine', 'Studio');
    await run('--cwd', '/tmp');
    await run('--cwd', '/tmp', '--machine', 'local');
    await expect(run('--cwd', '/tmp', '--machine', 'gone')).rejects.toThrow(/no machine "gone"/);
    const creates = call.mock.calls.filter(([m]) => m === 'robot.create').map(([, p]) => p);
    const here = expect.not.objectContaining({ machine: expect.anything() });
    expect(creates).toEqual([expect.objectContaining({ cwd: '~/code', machine: mac }), expect.objectContaining({ machine: home }), here, here]);
    vi.restoreAllMocks();
  });
});

describe('robot new --run', () => {
  afterEach(() => { process.exitCode = 0; vi.restoreAllMocks(); });
  const create = async (runSent: boolean, json = false) => {
    let out = '';
    let err = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err += String(s); return true; });
    const client = { call: async (m: string) => (m === 'state.get' ? { islands: { i_1: { id: 'i_1', name: 'home' } }, robots: {} } : { ...base, id: 'c_new', runSent }), close() {} };
    await robotCommands(async () => client as unknown as Client, () => json, THERE).parseAsync(['new', '--island', 'i_1', '--cwd', '/tmp', '--run', 'go'], { from: 'user' });
    return { out, err };
  };

  it('prints the bare id, says on stderr the prompt was not sent, and exits 2', async () => {
    const { out, err } = await create(false);
    expect(out).toBe('c_new\n');
    expect(err).toBe('prompt not sent; svall robot run c_new "<prompt>" sends it\n');
    expect(process.exitCode).toBe(2);
  });

  it('keeps the JSON, which carries runSent, and exits 2 with --json', async () => {
    const { out } = await create(false, true);
    expect(JSON.parse(out)).toMatchObject({ id: 'c_new', runSent: false });
    expect(process.exitCode).toBe(2);
  });

  it('exits 0 once the prompt is sent', async () => {
    expect(await create(true)).toEqual({ out: 'c_new\n', err: '' });
    expect(process.exitCode ?? 0).toBe(0);
  });
});

describe('robot new --report', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const create = async (...flags: string[]) => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const created: unknown[] = [];
    const client = { call: async (m: string, p: unknown) => (m === 'state.get' ? { islands: { i_1: { id: 'i_1', name: 'home' } }, robots: { c_lead: { ...base, id: 'c_lead', name: 'lead' } } } : (created.push(p), { ...base, id: 'c_new', runSent: true })), close() {} };
    await robotCommands(async () => client as unknown as Client, () => false, THERE).parseAsync(['new', '--island', 'i_1', '--cwd', '/tmp', ...flags], { from: 'user' });
    return created;
  };

  it('names the robot that started it, which a report goes to', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_lead');
    expect(await create('--run', 'go', '--report')).toEqual([expect.objectContaining({ run: 'go', startedBy: 'c_lead', report: true })]);
    expect(await create('--run', 'go')).toEqual([expect.not.objectContaining({ report: true })]);
    expect(await create('--run', 'go')).toEqual([expect.objectContaining({ startedBy: 'c_lead' })]);
    // a robot no longer in the fleet started nothing
    vi.stubEnv('SVALL_ROBOT_ID', 'c_gone');
    expect(await create('--run', 'go')).toEqual([expect.not.objectContaining({ startedBy: expect.anything() })]);
  });

  it('refuses a report with no prompt to report on, outside a robot, or from its second terminal', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_lead');
    await expect(create('--report')).rejects.toThrow('--report needs --run: it reports on that prompt');
    vi.stubEnv('SVALL_TERM', '2');
    await expect(create('--run', 'go', '--report')).rejects.toThrow("start it from the robot's first terminal, where the report comes back");
    vi.stubEnv('SVALL_TERM', '');
    vi.stubEnv('SVALL_ROBOT_ID', '');
    vi.stubEnv('SVALL_CHAR_ID', '');
    await expect(create('--run', 'go', '--report')).rejects.toThrow('--report needs a robot to report to; run it inside one');
  });
});

describe("robot new's model", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const command = async (...flags: string[]) => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const created: { command?: string }[] = [];
    const client = { call: async (m: string, p: { command?: string }) => (m === 'state.get' ? { islands: { i_1: { id: 'i_1', name: 'home' } }, robots: {} } : (created.push(p), { ...base, id: 'c_new', runSent: true })), close() {} };
    await robotCommands(async () => client as unknown as Client, () => false, THERE).parseAsync(['new', '--island', 'i_1', '--cwd', '/tmp', ...flags], { from: 'user' });
    return created[0].command;
  };

  it("starts a robot's Claude on opus and Codex on its newest Terra unless --command names a model, and the CLI's own outside a robot", async () => {
    const codex = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-'));
    fs.writeFileSync(path.join(codex, 'models_cache.json'), JSON.stringify({ models: [
      { slug: 'gpt-6-astra', visibility: 'list', priority: 1 }, { slug: 'gpt-5.6-terra', visibility: 'list', priority: 8 },
      { slug: 'gpt-7-terra', visibility: 'hide', priority: 0 }, { slug: 'gpt-6.1-terra', visibility: 'list', priority: 3 },
    ] }));
    vi.stubEnv('CODEX_HOME', codex);
    vi.stubEnv('SVALL_ROBOT_ID', 'c_lead');
    expect(await command('--run', 'go')).toBe('claude --model opus');
    expect(await command('--codex')).toBe('codex -m gpt-6.1-terra');
    expect(await command('--opencode')).toBe('opencode');
    expect(await command('--command', 'claude --model fable')).toBe('claude --model fable');
    // with no model list, Codex's own default
    fs.rmSync(codex, { recursive: true, force: true });
    expect(await command('--codex')).toBe('codex');
    vi.stubEnv('SVALL_ROBOT_ID', '');
    vi.stubEnv('SVALL_CHAR_ID', '');
    expect(await command('--claude')).toBe('claude');
  });
});

describe('robot list --started-by', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it('lists only the robots that robot started', async () => {
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    const robots = { c_lead: { ...base, id: 'c_lead', name: 'lead' }, c_kid: { ...base, id: 'c_kid', name: 'kid', startedBy: 'c_lead' }, c_x: { ...base, id: 'c_x', name: 'other' } };
    const client = { call: async () => ({ version: 13, islands: {}, robots }), close() {} };
    await robotCommands(async () => client as unknown as Client, () => true, THERE).parseAsync(['list', '--started-by', 'lead'], { from: 'user' });
    expect((JSON.parse(out) as Robot[]).map((c) => c.id)).toEqual(['c_kid']);
  });
});

describe('robot workers', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const run = async (json: boolean, ...args: string[]) => {
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    const robots = {
      c_lead: { ...base, id: 'c_lead', name: 'lead' },
      c_kid: { ...base, id: 'c_kid', startedBy: 'c_lead', report: { to: 'c_else', says: 'private prompt' },
        note: 'private note', agent: { ...agent('working'), contextPct: 15 }, second: { ...base, agent: { ...agent('blocked'), contextPct: 81, prompt: 'private' } } },
      c_other: { ...base, id: 'c_other', startedBy: 'c_else', report: { to: 'c_lead' } },
      c_both: { ...base, id: 'c_both', startedBy: 'c_lead', report: { to: 'c_lead' } },
      c_else: { ...base, id: 'c_else', startedBy: 'c_kid' },
    };
    const call = vi.fn(async () => ({ robots, islands: {} }));
    await robotCommands(async () => ({ call, close() {} }) as unknown as Client, () => json, THERE)
      .parseAsync(['workers', ...args], { from: 'user' });
    expect(call).toHaveBeenCalledTimes(1);
    expect(out).not.toMatch(/private|sessionId|transcriptPath/);
    return out;
  };
  it('shows the union once, keeps terminal usage separate and identifies reports owed elsewhere', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_lead');
    expect(JSON.parse(await run(true))).toMatchObject([
      { id: 'c_kid', state: 'working', contextPct: 15, reportTo: 'c_else', second: { state: 'blocked', contextPct: 81 } },
      { id: 'c_other', reportTo: 'c_lead' }, { id: 'c_both', reportTo: 'c_lead' },
    ]);
    vi.stubEnv('SVALL_ROBOT_ID', '');
    expect(await run(false, 'lead')).toMatch(/working +15% .*c_else +blocked 81%/);
    await expect(run(true)).rejects.toThrow('name a robot');
  });
});

describe('robot prompt arguments', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const prompt = async (verb: 'run' | 'send', ...args: string[]) => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_a');
    vi.stubEnv('SVALL_TERM', '1');
    vi.stubEnv('SVALL_HOME', '/tmp/svall-prompt-test');
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const call = vi.fn(async (method: string, _params: unknown) => method === 'state.get'
      ? { robots: { c_a: base }, islands: {}, svallPermissions: true } : { delivery: 'delivered' });
    const connect = vi.spyOn(clients, 'connectFor').mockResolvedValue({ call, close() {} } as unknown as Client);
    const program = buildProgram();
    const robot = program.commands.find((c) => c.name() === 'robot')!;
    robot.commands.find((c) => c.name() === verb)!.exitOverride().configureOutput({ writeErr: () => {} });
    await program.parseAsync(['robot', verb, 'c_a', ...args], { from: 'user' });
    expect(program.opts()).toEqual({});
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ home: '/tmp/svall-prompt-test', host: undefined }));
    return call.mock.calls.slice(1);
  };

  it.each(['run', 'send'] as const)('passes dash-leading text through robot %s', async (verb) => {
    for (const text of ['- [ ] fix the bug', '-1 is wrong']) {
      expect(await prompt(verb, text)).toEqual([[`robot.${verb}`, expect.objectContaining({ text })]]);
    }
  });

  it.each(['run', 'send'] as const)('stops parsing local and global options after -- in robot %s', async (verb) => {
    const words = ['see', '--report', '-p', 'prod', '--json', '--host', 'vault', '--no-enter', '--term', '2'];
    expect(await prompt(verb, '--', ...words)).toEqual([[`robot.${verb}`, verb === 'run'
      ? { id: 'c_a', text: words.join(' '), enter: true, term: undefined }
      : { id: 'c_a', from: 'c_a', text: words.join(' ') }]]);
  });

  it('takes --report before literal text', async () => {
    expect(await prompt('send', '--report', '--', 'see', '--report', '-p', 'prod', '--json')).toEqual([
      ['robot.send', { id: 'c_a', from: 'c_a', text: 'see --report -p prod --json', report: true }],
    ]);
  });

  it.each(['run', 'send'] as const)('passes restricted flags as text only in robot %s', async (verb) => {
    const words = ['--command', 'id', '--note-file', '/tmp/note', '--carry', '.env'];
    expect(await prompt(verb, ...words)).toEqual([[`robot.${verb}`, verb === 'run'
      ? { id: 'c_a', text: words.join(' '), enter: true, term: undefined }
      : { id: 'c_a', from: 'c_a', text: words.join(' ') }]]);
  });
});

describe('robot send', () => {
  afterEach(() => { process.exitCode = 0; vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const lead: Robot = { ...base, id: 'c_lead', name: 'lead' };
  const send = async (answer: () => Promise<unknown>, ...flags: string[]) => {
    let out = '';
    let err = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err += String(s); return true; });
    const calls: [string, unknown][] = [];
    const client = { call: async (m: string, p: unknown) => { calls.push([m, p]); return m === 'state.get' ? { version: 13, islands: {}, robots: { c_a: { ...base, name: 'chat tone' }, c_lead: lead } } : answer(); }, close() {} };
    await robotCommands(async () => client as unknown as Client, () => false, THERE).parseAsync(['node', 'robot', 'send', 'chat tone', 'review', 'it', ...flags]);
    return { out, err, sent: calls.filter(([m]) => m === 'robot.send').map(([, p]) => p) };
  };

  it('sends as the robot whose terminal it runs in, and prints the delivery', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_lead');
    expect(await send(async () => ({ delivery: 'queued' }))).toEqual({ out: 'queued: it goes in once the prompt line is clear\n', err: '', sent: [{ id: 'c_a', from: 'c_lead', text: 'review it' }] });
  });

  it('asks for a report with --report, and says when the message waits on the user', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_lead');
    expect(await send(async () => ({ delivery: 'held' }), '--report')).toEqual({
      out: 'held: it has taken 200 robot messages since the user last prompted it; it goes in once the user lets it\n', err: '',
      sent: [{ id: 'c_a', from: 'c_lead', text: 'review it', report: true }],
    });
  });

  it('says why on stderr and exits 2 when the robot is waiting on an answer', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_lead');
    const { out, err } = await send(async () => { throw new ApiError('blocked', 'a is waiting on an answer'); });
    expect({ out, err }).toEqual({ out: '', err: 'refused: a is waiting on an answer\n' });
    expect(process.exitCode).toBe(2);
  });

  it('sends as the robot a session an older svalld started names', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', undefined);
    vi.stubEnv('SVALL_CHAR_ID', 'c_lead');
    expect((await send(async () => ({ delivery: 'delivered' }))).sent).toEqual([{ id: 'c_a', from: 'c_lead', text: 'review it' }]);
  });

  it('refuses outside a robot, or from its second terminal, before it reaches the fleet', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', undefined);
    vi.stubEnv('SVALL_CHAR_ID', undefined);
    await expect(send(async () => ({ delivery: 'delivered' }))).rejects.toThrow('run this inside a robot; svall robot run types as the user');
    vi.stubEnv('SVALL_ROBOT_ID', 'c_lead');
    vi.stubEnv('SVALL_TERM', '2');
    await expect(send(async () => ({ delivery: 'delivered' }))).rejects.toThrow("send from the robot's first terminal, where an answer comes back");
  });
});

describe('robot read --last', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const read = async (...flags: string[]) => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const asked: unknown[] = [];
    const client = { call: async (m: string, p: unknown) => { if (m !== 'state.get') asked.push(p); return m === 'state.get' ? { version: 13, islands: {}, robots: { c_a: base } } : { text: 'done', start: 'a', end: 'b', before: null }; }, close() {} };
    const cmd = robotCommands(async () => client as unknown as Client, () => false, THERE);
    cmd.commands.find((c) => c.name() === 'read')!.exitOverride().configureOutput({ writeErr: () => {} });
    await cmd.parseAsync(['node', 'robot', 'read', 'a', ...flags]);
    return asked;
  };

  it('uses fleet state alone for status and preserves explicit legacy lines', async () => {
    expect(await read('--status')).toEqual([]);
    expect(await read('--transcript', '--lines', '12')).toEqual([{ id: 'c_a', source: 'transcript', lines: 12 }]);
    expect(await read()).toMatchObject([{ source: 'screen', lines: 50 }]);
    expect(await read('--transcript')).toMatchObject([{ id: 'c_a', chars: 10000 }]);
    expect(await read('--last-user', '--term', '2')).toMatchObject([{ id: 'c_a', view: 'last-user', term: 2 }]);
    expect(await read('--transcript', '--detail', 'tools', '--before', 'b', '--after', 'a', '--chars', '123'))
      .toEqual([{ id: 'c_a', chars: 123, before: 'b', after: 'a', detail: 'tools' }]);
  });

  it('rejects incompatible options', async () => {
    for (const flags of [['--chars', '50'], ['--before', 'a'], ['--status', '--last-user'], ['--last-user', '--lines', '10'],
      ['--transcript', '--lines', '2', '--chars', '50'], ['--transcript', '--chars', '0']]) await expect(read(...flags)).rejects.toThrow();
  });

  it("asks for the agent's last answer, and not together with the transcript", async () => {
    expect(await read('--last')).toMatchObject([{ id: 'c_a', source: 'last' }]);
    await expect(read('--last', '--transcript')).rejects.toThrow(/cannot be used with/);
  });
});

describe('a robot command that stops on an error', () => {
  it('closes its connection to the fleet', async () => {
    const close = vi.fn();
    const client = { call: async () => ({ version: 13, islands: {}, robots: { c_a: base } }), close };
    await expect(robotCommands(async () => client as unknown as Client, () => false, THERE).parseAsync(['node', 'robot', 'show', 'nobody'])).rejects.toThrow('no robot "nobody"');
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('robot wait', () => {
  afterEach(() => { process.exitCode = 0; vi.restoreAllMocks(); });
  const wait = async (ref: string, robots: Record<string, Robot>, flags: string[] = []) => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const calls: string[] = [];
    const client = { call: async (m: string) => { calls.push(m); return m === 'state.get' ? { version: 13, islands: {}, robots } : { status: 'gone' }; }, close() {} };
    await robotCommands(async () => client as unknown as Client, () => false, THERE).parseAsync(['node', 'robot', 'wait', ref, '--until', 'idle', ...flags]);
    return calls;
  };

  it('exits 3 for a robot that is already closed, and says the ref matched none', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await wait('c_closed', { c_a: base });
    expect(process.exitCode).toBe(3);
    expect(stderr).toHaveBeenCalledWith('svall: no robot "c_closed"\n');
  });

  it('checks its flags before it looks the robot up', async () => {
    await expect(wait('c_closed', { c_a: base }, ['--timeout', 'soon'])).rejects.toThrow(/--timeout/);
    await expect(wait('c_closed', { c_a: base }, ['--term', '3'])).rejects.toThrow(/--term/);
  });

  it('refuses a name two robots share', async () => {
    await expect(wait('a', { c_a: base, c_b: { ...base, id: 'c_b' } })).rejects.toThrow(/matches/);
  });
});

describe('a resume that failed', () => {
  const error = "ada's terminal resumed claude session s, but claude exited back to its shell, so it is dormant again with that session; revive it to see";
  const dormant = { tmux: undefined, revive: { command: 'claude --resume s' } };
  const ada: Robot = { ...base, id: 'c_ada', name: 'ada', agent: agent('idle'), ...dormant, resumeError: error };
  const bo: Robot = { ...base, id: 'c_bo', name: 'bo', second: { cwd: '/r', unread: false, agent: agent('idle'), revive: { command: 'claude --resume s' }, resumeError: 'gone' } };
  // a terminal open again keeps no failure worth naming
  const cy: Robot = { ...base, id: 'c_cy', name: 'cy', resumeError: 'stale' };
  const client = {
    via: 'trift',
    call: async (method: string) => (method === 'state.get' ? { robots: { c_ada: ada, c_bo: bo, c_cy: cy }, islands: { i_1: { id: 'i_1', name: 'home' } } } : {}),
    close: () => undefined,
  } as unknown as Client;

  async function print(command: Command, ...argv: string[]): Promise<string> {
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true; });
    try {
      await command.parseAsync(argv, { from: 'user' });
    } finally {
      spy.mockRestore();
    }
    return out.join('');
  }

  it('is named under svall status and robot list, for each dormant terminal that holds one', async () => {
    const lines = [`ada: resume failed: ${error}`, 'bo (second terminal): resume failed: gone'];
    for (const out of [await print(statusCommand(async () => client, () => false, () => '/h')), await print(robotCommands(async () => client, () => false, THERE), 'list')]) {
      expect(out.trimEnd().split('\n').slice(-2)).toEqual(lines);
      expect(out).not.toMatch(/stale/);
    }
  });
});

describe('robot handover', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it('prepares by id, checkpoints itself and reads status and history without requesting a switch', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', base.id);
    vi.stubEnv('SVALL_TERM', '1');
    const call = vi.fn(async (method: string) => method === 'state.get'
      ? { robots: { [base.id]: { ...base, agent: agent('working') } }, islands: {} }
      : { status: 'waiting' });
    const connect = async () => ({ call, close() {} } as unknown as Client);
    const run = (...args: string[]) => robotCommands(connect, () => false, THERE).parseAsync(['handover', ...args], { from: 'user' });
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await run('a');
    await run('--note', 'continue');
    await run('--status');
    await run('--history');
    expect(call.mock.calls.filter(([m]) => m === 'robot.handover')).toEqual([
      ['robot.handover', { id: base.id, sessionId: 's', self: true }],
      ['robot.handover', { id: base.id, sessionId: 's', self: true, note: 'continue' }],
    ]);
    vi.stubEnv('SVALL_TERM', '2');
    await expect(run('--note', 'continue')).rejects.toThrow('first terminal');
  });
});

describe('robot revive', () => {
  const ada: Robot = { ...base, id: 'c_ada', name: 'ada', tmux: undefined };
  function daemon(held = ada) {
    const calls: [string, Record<string, unknown>][] = [];
    const client = {
      call: async (method: string, params: Record<string, unknown>) => {
        if (method === 'state.get') return { robots: { c_ada: held }, islands: { i_1: { id: 'i_1', name: 'home' } } };
        calls.push([method, params]);
        return ada;
      },
      close: () => undefined,
    };
    return { calls, connect: async () => client as unknown as Client };
  }
  const run = async (d: ReturnType<typeof daemon>, ...argv: string[]) => {
    let out = '';
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    try { await robotCommands(d.connect, () => false, THERE).parseAsync(['revive', 'ada', ...argv], { from: 'user' }); } finally { spy.mockRestore(); }
    return out;
  };

  it('resumes the session, or with --fresh starts a new one from a summary of it, in either terminal', async () => {
    const d = daemon();
    await run(d);
    await run(d, '--fresh');
    await run(d, '--fresh', '--term', '2');
    expect(d.calls).toEqual([['robot.revive', { id: 'c_ada' }], ['robot.fresh', { id: 'c_ada' }], ['robot.fresh', { id: 'c_ada', term: 2 }]]);
    await expect(run(d, '--term', '2')).rejects.toThrow(/--term goes with --fresh/);
  });

  it('says where the old session stays once a fresh one has started', async () => {
    const old = { kind: 'codex' as const, sessionId: 'old-1', transcriptPath: '/h/.codex/sessions/r.jsonl', status: 'idle' as const, lastActivityAt: 0 };
    const d = daemon({ ...ada, agent: old, second: { cwd: '/r', unread: false, agent: { ...old, kind: 'opencode', sessionId: 'ses_old' } } });
    expect(await run(d, '--fresh')).toBe('c_ada dormant; old session old-1 kept at /h/.codex/sessions/r.jsonl\n');
    expect(await run(d, '--fresh', '--term', '2')).toBe('c_ada dormant; old session ses_old kept in OpenCode\n');
  });
});

describe('robot move to a machine', () => {
  afterEach(() => { process.exitCode = 0; vi.restoreAllMocks(); });
  const VAULT = '7b9e3c1a-0d2f-4e5a-8b6c-9d0e1f2a3b4c';
  const kanban: Robot = {
    ...base, id: 'c_1', name: 'kanban',
    repo: { root: '/Users/ada/code/svall/.claude/worktrees/kanban-board', mainRoot: '/Users/ada/code/svall', branch: 'kanban-board', isWorktree: true },
  };
  const state = { version: 13, islands: { i_1: { id: 'i_1', name: 'work' } }, robots: { c_1: kanban }, machines: { [VAULT]: { name: 'linus-vault', reachable: true, since: 0 } } };
  const sheet: MoveSheet = {
    sessionBytes: 4_200_000, branch: 'kanban-board', commits: 2, changedFiles: 2, untrackedFiles: 1, clone: 'clone', credentialFiles: ['.env'], stays: ['.env stays here'],
    interrupts: false, question: false, notInRepo: false,
  };
  const refusal: Refusal = { reason: 'linus-vault is not reachable', action: 'Try again when it is awake', details: ['kanban is working; interrupt it now'] };

  const HOME = '0f1e2d3c-4b5a-4697-8877-665544332211';
  function daemon(o: { check?: unknown; moveTo?: () => unknown; robots?: Record<string, Robot>; answers?: string; setup?: SetupRow[] | Error } = {}) {
    const calls: [string, unknown][] = [];
    const setup: unknown[] = [];
    const client = {
      call: async (method: string, params: unknown) => {
        if (method === 'state.get') return { ...state, robots: o.robots ?? state.robots };
        if (method === 'system.info') return { machineId: o.answers ?? HOME };
        if (method === 'fleet.home') return { name: 'ada-mac' };
        if (method === 'machines.setup') {
          setup.push(params);
          if (o.setup instanceof Error) throw o.setup;
          return { rows: o.setup ?? [] };
        }
        calls.push([method, params]);
        if (method === 'robot.moveRetry') return {};
        if (method === 'robot.moveCheck') return o.check ?? { ok: true, sheet };
        return o.moveTo ? o.moveTo() : { moveId: 'mv_0123456789' };
      },
      close: () => undefined,
    };
    return { calls, setup, connect: async () => client as unknown as Client };
  }
  const run = async (d: ReturnType<typeof daemon>, argv: string[], json = false) => {
    let out = '';
    let err = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err += String(s); return true; });
    await robotCommands(d.connect, () => json, THERE).parseAsync(['move', ...argv], { from: 'user' });
    vi.restoreAllMocks();
    return { out, err };
  };

  it('svall robot move c_1 --machine linus-vault prints the sheet and the move id; a refusal exits 2 with reason and action', async () => {
    const d = daemon();
    expect(await run(d, ['c_1', '--machine', 'linus-vault'])).toEqual({
      out: 'session 4 MB · branch kanban-board: 2 commits not on origin, 3 changed files · svall on linus-vault: will clone (first time) · .env stays here\nmv_0123456789\n',
      err: '',
    });
    expect(d.calls).toEqual([['robot.moveCheck', { id: 'c_1', machine: VAULT }], ['robot.moveTo', { id: 'c_1', machine: VAULT }]]);
    expect(process.exitCode).toBeFalsy();

    const refused = daemon({ check: { ok: false, refusal } });
    expect(await run(refused, ['kanban', '--machine', VAULT])).toEqual({ out: '', err: 'refused: linus-vault is not reachable\n  → Try again when it is awake\n' });
    const two = daemon({ check: { ok: false, refusal: { ...refusal, more: [{ reason: 'kanban is on a detached HEAD', action: 'Check out a branch first' }] } } });
    expect((await run(two, ['kanban', '--machine', VAULT])).err)
      .toBe('refused: linus-vault is not reachable\n  → Try again when it is awake\nand: kanban is on a detached HEAD\n  → Check out a branch first\n');
    expect(refused.calls.map(([m]) => m)).toEqual(['robot.moveCheck']);
    expect(process.exitCode).toBe(2);
  });

  it('lists what of the robot\'s agent setup will not work on the machine yet, between the sheet and the move id, and gives it with --json', async () => {
    const linear: SetupRow = {
      key: 'claude:mcp:linear', status: 'warn', action: "copy linear's keys to linus-vault", detail: 'copied without its keys (env.LINEAR_API_KEY lin…90)',
      tick: { item: 'claude:mcp:linear', fields: ['env.LINEAR_API_KEY'], on: false, preview: ['env.LINEAR_API_KEY lin…90'] }, gap: { name: 'linear', what: 'keys not copied (env.LINEAR_API_KEY)' },
    };
    const notion: SetupRow = {
      key: 'oauth:claude:mcp:notion', status: 'warn', action: 'log in once on linus-vault', run: 'MCP_OAUTH_CALLBACK_PORT=3118 claude', forward: 3118,
      detail: 'then /mcp and sign in to notion', gap: { name: 'notion', what: 'not logged in' },
    };
    const d = daemon({ setup: [linear, notion, { key: 'var:X', status: 'ok', detail: 'X is set on linus-vault' }] });
    expect((await run(d, ['c_1', '--machine', 'linus-vault'])).out.split('\n').slice(1)).toEqual([
      "2 parts of kanban's agent setup will not work on linus-vault yet:",
      '  linear  keys not copied (env.LINEAR_API_KEY)  → svall host consent linus-vault claude:mcp:linear on',
      '  notion  not logged in                         → ssh -L 3118:localhost:3118 linus@linus-vault, then MCP_OAUTH_CALLBACK_PORT=3118 claude, /mcp',
      'mv_0123456789', '',
    ]);
    expect(d.setup).toEqual([{ machine: VAULT, robot: 'c_1' }]);
    expect(JSON.parse((await run(daemon({ setup: [linear, notion] }), ['c_1', '--machine', 'linus-vault'], true)).out)).toEqual({ ok: true, sheet, moveId: 'mv_0123456789', setup: [linear, notion] });

    const chrome: SetupRow = { key: 'maconly:claude:chrome', status: 'skip', detail: 'd', gap: { name: 'chrome', what: 'runs only on a Mac' } };
    expect((await run(daemon({ setup: [chrome] }), ['c_1', '--machine', 'linus-vault'])).out.split('\n')[1]).toBe('chrome runs only on a Mac.');
    expect((await run(daemon({ setup: [linear, chrome] }), ['c_1', '--machine', 'linus-vault'])).out.split('\n').slice(1, 4))
      .toEqual(["1 part of kanban's agent setup will not work on linus-vault yet:", '  linear  keys not copied (env.LINEAR_API_KEY)  → svall host consent linus-vault claude:mcp:linear on', '  chrome runs only on a Mac']);

    // the way back asks nothing, and a refused move lists nothing
    const back = daemon({ setup: [linear] });
    await run(back, ['c_1', '--machine', 'local']);
    expect(back.setup).toEqual([]);
    const refused = daemon({ check: { ok: false, refusal }, setup: [linear] });
    await run(refused, ['c_1', '--machine', 'linus-vault']);
    expect(refused.setup).toEqual([]);
    process.exitCode = 0;
    // a daemon that cannot list it, as a worker's cannot, leaves the move as it started
    expect((await run(daemon({ setup: new ApiError('not_on_worker', 'not on a worker') }), ['c_1', '--machine', 'linus-vault'])).out.split('\n').slice(1)).toEqual(['mv_0123456789', '']);
    expect(process.exitCode).toBeFalsy();
  });

  it('says a refusal the move itself answers as the checks do, and gives either as one JSON object with --json', async () => {
    const late = () => { throw new ApiError('refused', 'kanban is working; interrupt it now', { refusal: { reason: 'kanban is working', action: 'Interrupt it now', details: [] } }); };
    expect((await run(daemon({ moveTo: late }), ['c_1', '--machine', 'linus-vault'])).err).toBe('refused: kanban is working\n  → Interrupt it now\n');
    expect(process.exitCode).toBe(2);
    process.exitCode = 0;

    expect(JSON.parse((await run(daemon(), ['c_1', '--machine', 'linus-vault'], true)).out)).toEqual({ ok: true, sheet, moveId: 'mv_0123456789' });
    expect(process.exitCode).toBeFalsy();
    expect(JSON.parse((await run(daemon({ check: { ok: false, refusal } }), ['c_1', '--machine', 'linus-vault'], true)).out)).toEqual({ ok: false, refusal });
    expect(process.exitCode).toBe(2);
  });

  it('refuses an --interrupt-after past 24h before it asks the daemon', async () => {
    const d = daemon();
    await expect(run(d, ['c_1', '--machine', 'linus-vault', '--interrupt-after', '600h'])).rejects.toThrow('--interrupt-after takes at most 24h, not 600h');
    expect(d.calls).toEqual([]);
  });

  it('sends the interrupt and the credential files chosen, and phrases what else the sheet says', async () => {
    const d = daemon({
      check: { ok: true, sheet: { ...sheet, sessionBytes: 0, branch: 'kanban', commits: 1, changedFiles: 0, untrackedFiles: 0, clone: 'warm', stays: [], interrupts: true, question: true, converts: { main: '/Users/ada/code/svall', branch: 'kanban', changed: 1 } } },
    });
    const { out } = await run(d, ['c_1', '--machine', 'linus-vault', '--interrupt-after', '30s', '--carry', '.env', '--carry', 'id_rsa']);
    expect(out.split('\n')[0]).toBe('branch kanban: 1 commit not on origin · svall on linus-vault: cloned already · your 1 changed file in svall\'s main checkout moves to a new branch kanban · its open question is dropped; it asks again · what still runs is interrupted');
    expect(d.calls[0]).toEqual(['robot.moveCheck', { id: 'c_1', machine: VAULT, carry: ['.env', 'id_rsa'], interruptAfterMs: 30_000 }]);
    expect(d.calls[1]).toEqual(['robot.moveTo', { id: 'c_1', machine: VAULT, carry: ['.env', 'id_rsa'], interruptAfterMs: 30_000 }]);

    const clean = daemon({ check: { ok: true, sheet: { ...sheet, sessionBytes: 0, branch: 'kanban', commits: 0, changedFiles: 0, untrackedFiles: 0, stays: [], converts: { main: '/Users/ada/code/svall', branch: 'kanban', changed: 0 } } } });
    expect((await run(clean, ['c_1', '--machine', 'linus-vault'])).out.split('\n')[0]).toBe("branch kanban · svall on linus-vault: will clone (first time) · it leaves svall's main checkout for a new branch kanban");

    const shell = daemon({ check: { ok: true, sheet: { ...sheet, branch: '', commits: 0, changedFiles: 0, untrackedFiles: 0, stays: [], credentialFiles: [], notInRepo: true } } });
    expect((await run(shell, ['c_1', '--machine', 'linus-vault'])).out.split('\n')[0]).toBe('session 4 MB · in no repository: it moves with its session only');
  });

  it('gives a robot sharing a main checkout its own worktree with --own-worktree, and says the checkout keeps its changes', async () => {
    const converts = { main: '/Users/ada/code/svall', branch: 'kanban', changed: 2, keep: true as const };
    const d = daemon({ check: { ok: true, sheet: { ...sheet, sessionBytes: 0, branch: 'kanban', commits: 0, changedFiles: 0, untrackedFiles: 0, clone: 'warm', stays: [], converts } } });
    const { out } = await run(d, ['c_1', '--machine', 'linus-vault', '--own-worktree']);
    expect(out.split('\n')[0]).toBe("branch kanban · svall on linus-vault: cloned already · it leaves svall's main checkout for a new branch kanban; the checkout keeps its 2 changed files");
    expect(d.calls).toEqual([['robot.moveCheck', { id: 'c_1', machine: VAULT, ownWorktree: true }], ['robot.moveTo', { id: 'c_1', machine: VAULT, ownWorktree: true }]]);

    const shared = daemon({ check: { ok: false, refusal: { reason: "Two robots share svall's main checkout", action: WORKTREE_ACTION, details: [] } } });
    expect((await run(shared, ['c_1', '--machine', 'linus-vault'])).err).toBe("refused: Two robots share svall's main checkout\n  → Give it its own worktree (--own-worktree)\n");
    expect(process.exitCode).toBe(2);
  });

  it('svall robot move c_1 --machine local brings it back to this Mac by the home\'s id', async () => {
    const d = daemon({ check: { ok: true, sheet: { ...sheet, sessionBytes: 0, commits: 0, changedFiles: 0, untrackedFiles: 0, clone: 'warm', credentialFiles: [], stays: [] } } });
    expect((await run(d, ['c_1', '--machine', 'local'])).out).toBe('branch kanban-board · svall on this Mac: cloned already\nmv_0123456789\n');
    expect(d.calls).toEqual([['robot.moveCheck', { id: 'c_1', machine: HOME }], ['robot.moveTo', { id: 'c_1', machine: HOME }]]);

    // a terminal on a worker reaches that worker's daemon, whose own id local would name
    const far = daemon({ answers: VAULT });
    expect(await run(far, ['c_1', '--machine', 'local'])).toEqual({ out: '', err: 'refused: this terminal is on linus-vault\n  → run this on ada-mac\n' });
    expect(far.calls).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it('retries the move a robot is in with --retry, and says so when it is in none', async () => {
    const moving = { ...kanban, moving: { id: 'mv_abcdefghij', to: VAULT, phase: 'activate', error: 'claude exited' } } as Robot;
    const d = daemon({ robots: { c_1: moving } });
    expect((await run(d, ['kanban', '--retry'])).out).toBe('mv_abcdefghij\n');
    expect(d.calls).toEqual([['robot.moveRetry', { moveId: 'mv_abcdefghij' }]]);
    await expect(run(daemon(), ['c_1', '--retry'])).rejects.toThrow('kanban is in no move to retry');
  });

  it('takes one of --island, --machine and --retry, and names a machine the fleet does not have', async () => {
    await expect(run(daemon(), ['c_1'])).rejects.toThrow('name one of --island, --machine and --retry');
    const cmd = robotCommands(daemon().connect, () => false, THERE);
    cmd.commands.find((c) => c.name() === 'move')!.exitOverride().configureOutput({ writeErr: () => {} });
    for (const flags of [
      ['--island', 'work', '--machine', 'linus-vault'], ['--island', 'work', '--carry', '.env'], ['--machine', 'linus-vault', '--cell', '1,1'],
      ['--retry', '--island', 'work'], ['--retry', '--machine', 'linus-vault'], ['--retry', '--carry', '.env'], ['--retry', '--interrupt-after', '30s'],
      ['--island', 'work', '--own-worktree'], ['--retry', '--own-worktree'], ['--machine', 'linus-vault', '--own-worktree', '--carry', '.env'],
    ]) {
      await expect(cmd.parseAsync(['move', 'c_1', ...flags], { from: 'user' }), flags.join(' ')).rejects.toThrow(/cannot be used with/);
    }
    await expect(run(daemon(), ['c_1', '--machine', 'trift'])).rejects.toThrow('no machine "trift"');
  });
});

describe('robot ask and resolve', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const run = async (args: string[], json = false, resolved = true) => {
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    const open = [{ n: 7, label: 'Deploy', text: 'Deploy early?', at: 1 }];
    const call = vi.fn(async (m: string, _p: unknown) => m === 'state.get' ? { version: 13, islands: {}, robots: { c_a: { ...base, asks: { next: 8, open } } } }
      : m === 'robot.asks.add' ? { n: 7 } : { resolved });
    const client = { call, close() {} };
    await robotCommands(async () => client as unknown as Client, () => json, THERE).parseAsync(args, { from: 'user' });
    return { out, calls: call.mock.calls };
  };
  const question = ['ask', '--title', 'Deploy', '--question', 'Deploy early?\nThis needs your login.'];

  it('writes to the calling robot without reading the fleet, and reminds the agent to also ask in chat', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_a');
    vi.stubEnv('SVALL_TERM', '1');
    expect(await run([...question, '--recommendation', 'Wait.'])).toEqual({
      calls: [['robot.asks.add', { id: 'c_a', label: 'Deploy', text: 'Deploy early?\nThis needs your login.\nRecommendation: Wait.' }]],
      out: "Saved ask 7. Write it in chat now too, and in this turn's final message.\n",
    });
    expect(JSON.parse((await run(question, true)).out)).toEqual({ n: 7 });
    expect(await run(['resolve', '7'])).toEqual({ calls: [['robot.asks.resolve', { id: 'c_a', n: 7 }]], out: 'Resolved ask 7.\n' });
    expect((await run(['resolve', '7'], false, false)).out).toBe('Ask 7 is not open.\n');
    await expect(run(['resolve', '0'])).rejects.toThrow('at least 1');
    await expect(run(['ask', '--title', 'x', '--question', ' ', '--recommendation', 'Wait.'])).rejects.toThrow('empty');
  });

  it('lists the calling robot’s open asks when resolve gets no number, and resolves none', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_a');
    vi.stubEnv('SVALL_TERM', '1');
    const { out, calls } = await run(['resolve']);
    expect(out).toBe('7 Deploy: Deploy early?\n');
    expect(calls.map(([m]) => m)).toEqual(['state.get']);
  });

  it('needs the robot’s own main terminal', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', undefined);
    vi.stubEnv('SVALL_CHAR_ID', undefined);
    await expect(run(question)).rejects.toThrow('first terminal');
    vi.stubEnv('SVALL_ROBOT_ID', 'c_a');
    vi.stubEnv('SVALL_TERM', '2');
    await expect(run(question)).rejects.toThrow('ask the user in chat alone');
    await expect(run(['resolve', '7'])).rejects.toThrow('first terminal');
  });
});

describe('robot asks', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const asks = { next: 3, open: [{ n: 1, label: 'Install', text: 'User-level?', at: 1 }, { n: 2, label: 'Lists', text: 'Keep both,\nor merge?', at: 1 }] };
  const run = async (args: string[], cleared: { text?: string } = {}, sent?: Asks['sent']) => {
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    const calls: [string, unknown][] = [];
    const robots = { c_a: { ...base, asks: { ...asks, ...(sent && { sent }) } } };
    const client = { call: async (m: string, p: unknown) => { calls.push([m, p]); return m === 'state.get' ? { version: 13, islands: {}, robots } : cleared; }, close() {} };
    await robotCommands(async () => client as unknown as Client, () => false, THERE).parseAsync(['node', 'robot', 'asks', 'a', ...args]);
    return { out, calls: calls.map(([m, p]) => (m === 'state.get' ? m : [m, p])) };
  };

  it('prints each open ask by its number and label, or clears them', async () => {
    expect((await run([])).out).toBe('1 Install: User-level?\n2 Lists: Keep both,\nor merge?\n');
    expect(await run(['--clear'])).toEqual({ out: 'cleared\n', calls: ['state.get', ['robot.asks.clear', { id: 'c_a' }]] });
  });

  it('says what clear took back, and that a message held on another machine goes in still', async () => {
    expect((await run(['--clear'], { text: '1 yes' })).out).toBe('cleared, and took back your message on them:\n1 yes\n');
    const held = { text: '1 yes', labels: [], at: 1, delivery: 'queued' as const };
    expect((await run(['--clear'], {}, held)).out).toBe(`cleared; ${base.name}'s machine may still hold your message on them, which goes in when its prompt line frees:\n1 yes\n`);
  });
});

describe('leader commands', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  function cli() {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const state = {
      islands: { i_1: { id: 'i_1', name: 'home' } },
      robots: { c_a: { ...base, startedBy: 'lead' }, other: { ...base, id: 'other', name: 'unrelated' }, lead: { ...base, name: 'boss', id: 'lead', leader: true } },
      leadership: { cap: 5 },
    };
    const call = vi.fn(async (method: string, p: { leader?: boolean }) => {
      if (method === 'state.get') return state;
      return { ...base, leader: p.leader };
    });
    const client = { call, close() {} } as unknown as Client;
    const run = (...args: string[]) => robotCommands(async () => client, () => false, THERE).parseAsync(args, { from: 'user' });
    return { run, call };
  }
  const create = ['new', '--island', 'i_1', '--cwd', '/tmp', '--leader'];

  it.each([true, false])('uses --leader directly for creation and updates (TTY %s)', async (isTTY) => {
    const { run, call } = cli();
    vi.spyOn(process, 'stdin', 'get').mockReturnValue({ isTTY } as typeof process.stdin);
    const ask = vi.spyOn(prompt, 'ask').mockResolvedValue('');
    await run(...create);
    await run('update', 'c_a', '--leader');
    await run('update', 'c_a', '--no-leader');
    expect(ask).not.toHaveBeenCalled();
    expect(call.mock.calls.filter(([m]) => m !== 'state.get')).toEqual([
      ['robot.create', expect.objectContaining({ leader: true })],
      ['robot.update', expect.objectContaining({ leader: true })],
      ['robot.update', expect.objectContaining({ leader: false })],
    ]);
  });

  it('lets a robot make itself a leader from its first terminal and prints the role', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'c_a');
    const { run, call } = cli();
    vi.stubEnv('SVALL_TERM', '2');
    await expect(run('update', 'c_a', '--leader')).rejects.toThrow(/first terminal/);
    vi.stubEnv('SVALL_TERM', '1');
    await run('update', 'c_a', '--leader');
    expect(call).toHaveBeenCalledWith('robot.update', expect.objectContaining({ id: 'c_a', leader: true }));
    expect(vi.mocked(process.stdout.write).mock.calls.join('')).toMatch(/You are now a leader\.\nLeader role\n[^]*\(end of leader role\)/);
  });

  it('still accepts the old --agree flag as a read-only preview', async () => {
    const { run, call } = cli();
    await run('leadership', '--agree');
    expect(call.mock.calls.map(([m]) => m)).toEqual(['state.get']);
  });

  it('passes delegated creation to the daemon with the caller and no model override, without asking for consent', async () => {
    vi.stubEnv('SVALL_ROBOT_ID', 'lead');
    const { run, call } = cli();
    await run(...create, '--run', 'coordinate', '--report');
    expect(call).toHaveBeenCalledWith('robot.create', expect.objectContaining({ leader: true, startedBy: 'lead', command: 'claude', report: true }));
    await expect(run('archive', 'other')).rejects.toThrow(/workers you started/);
    vi.stubEnv('SVALL_TERM', '2');
    await expect(run('archive', 'c_a')).rejects.toThrow(/first terminal/);
    await expect(run(...create)).rejects.toThrow(/first terminal/);
    expect(call).not.toHaveBeenCalledWith('robot.archive', expect.anything());
    vi.stubEnv('SVALL_TERM', '1');
    await run('archive', 'c_a');
    expect(call).toHaveBeenCalledWith('robot.archive', { id: 'c_a' });
    await expect(run('update', 'c_a', '--leader')).rejects.toThrow(/only itself/);
    await expect(run('update', 'lead', '--no-leader')).rejects.toThrow(/only the user/);
    vi.stubEnv('SVALL_ROBOT_ID', 'gone');
    await expect(run(...create)).rejects.toThrow(/no longer/);
    expect(call.mock.calls.filter(([m]) => m === 'robot.create')).toHaveLength(1);
  });
});
