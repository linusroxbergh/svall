import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  BrowserTab, CLONE_TIMEOUT_MS, DROP_PART, ErrorFrame, FleetState, HelloReply, HelloResult, INSTRUCTIONS_MAX, LoadSnapshot, MAX_SIDE, MAX_URL, MachineRecord, MobileStatus, PART_BYTES,
  PROTOCOL_VERSION, ROBOT_NOTE_MAX, RUN_TEXT_MAX, RUN_TIMEOUT_MS, Refusal, Request, RequestPart, Robot, TerminalSlot, WorkerFile, emptyState, methods, robotMessage, serverWait, type Event,
} from '../src/index.js';

describe('serverWait', () => {
  it('extends the deadline for the calls the daemon holds open', () => {
    expect(serverWait('state.get', {})).toBe(0);
    // past a far command, its forward and a greeting, or the page gives up on an answer on its way
    expect(serverWait('home.connection', {})).toBeGreaterThan(50_000);
    expect(serverWait('machines.setVar', { machine: 'm', name: 'X', value: 'v' })).toBe(15 * 60_000);
    expect(serverWait('robot.wait', { id: 'c', until: ['idle'] })).toBe(600_000);
    expect(serverWait('robot.wait', { id: 'c', until: ['idle'], timeoutMs: 5_000 })).toBe(5_000);
    expect(serverWait('robot.create', { islandId: 'home', cwd: '/tmp' })).toBe(0);
    expect(serverWait('robot.create', { islandId: 'home', cwd: '/tmp', command: 'claude', run: 'hi' })).toBe(RUN_TIMEOUT_MS);
    // a move answers once it has run past its commit; an interrupt chosen for later extends its rest
    expect(serverWait('robot.moveTo', { id: 'c', machine: UUID_A })).toBe(30 * 60_000);
    expect(serverWait('robot.moveTo', { id: 'c', machine: UUID_A, interruptAfterMs: 60_000 })).toBe(31 * 60_000);
    // a check asks the worker its agents and its clone, whose ls-remote alone may take 20 s
    expect(serverWait('robot.moveCheck', { id: 'c', machine: UUID_A })).toBe(3 * 60_000);
    // a retry waits out the worker's taking the snapshot, the robot's start there and the release
    expect(serverWait('robot.moveRetry', { moveId: 'mv_0123456789' })).toBe(5 * 60_000);
    expect(serverWait('robot.drop', { id: 'c', upload: 'ab', name: 'x' })).toBe(10 * 60_000);
    // the setup rows wait for the link as long as asked, then for the worker's two answers; a tick waits for its push
    expect(serverWait('machines.setup', { machine: UUID_A })).toBe(20_000);
    expect(serverWait('machines.setup', { machine: UUID_A, waitMs: 5_000 })).toBe(25_000);
    expect(serverWait('machines.consent', { machine: UUID_A, item: 'claude:mcp:linear', fields: [], on: false })).toBe(15 * 60_000);
    // the worker runs each agent's update in turn
    expect(serverWait('machines.updateAgents', { machine: UUID_A, kinds: ['claude', 'codex'] })).toBe(10 * 60_000 + 30_000);
    // each fix may start a robot
    expect(serverWait('retro.mark', { marks: [{ id: 'a', action: 'fix' }, { id: 'b', action: 'later' }, { id: 'c', action: 'fix' }] })).toBe(2 * RUN_TIMEOUT_MS);
  });
});

describe('messages', () => {
  it('parses a request envelope', () => {
    expect(Request.parse({ id: 1, method: 'state.get' })).toEqual({ id: 1, method: 'state.get' });
  });
  it('applies defaults to robot.run params', () => {
    expect(methods['robot.run'].params.parse({ id: 'c_1', text: 'ls' })).toEqual({ id: 'c_1', text: 'ls', enter: true });
  });
  it('rejects robot.read with an unknown source', () => {
    expect(() => methods['robot.read'].params.parse({ id: 'c_1', source: 'brain' })).toThrow();
  });
  it('term.attach takes an id and returns how to attach', () => {
    expect(methods['term.attach'].params.parse({ id: 'c_a' })).toEqual({ id: 'c_a' });
    const attach = { socket: '/tmp/x/tmux.sock', session: 'v-c_a', tmux: '/usr/bin/tmux', machine: 'home' };
    expect(methods['term.attach'].result.parse(attach)).toEqual(attach);
  });
  it('robot.move takes an island and a cell', () => {
    expect(methods['robot.move'].params.parse({ id: 'c', islandId: 'i', cell: { x: 1, y: 2 } })).toEqual({ id: 'c', islandId: 'i', cell: { x: 1, y: 2 } });
  });
  it('robot.update strips unknown keys like slot rather than refusing them', () => {
    expect(methods['robot.update'].params.parse({ id: 'c', slot: 1 })).toEqual({ id: 'c' });
  });
  it('island.create keeps the folder and drops a machine sent by an older client', () => {
    const island = { name: 'docs', folder: '~/docs' };
    expect(methods['island.create'].params.parse({ ...island, machine: UUID_A })).toEqual(island);
  });

  it('island.create refuses a size below 4x3', () => {
    expect(() => methods['island.create'].params.parse({ name: 'x', size: { w: 3, h: 3 } })).toThrow();
  });
  // an island's ground is built cell by cell, so one asked for at 20000x20000 runs the daemon out of memory
  it('refuses to make or grow an island past the cap, while a state holding a larger one still loads', () => {
    for (const size of [{ w: MAX_SIDE + 1, h: 5 }, { w: 7, h: MAX_SIDE + 1 }, { w: 20000, h: 20000 }]) {
      expect(methods['island.create'].params.safeParse({ name: 'x', size }).success).toBe(false);
      expect(methods['island.update'].params.safeParse({ id: 'i', size }).success).toBe(false);
    }
    expect(methods['island.update'].params.parse({ id: 'i', size: { w: MAX_SIDE, h: MAX_SIDE } }).size).toEqual({ w: MAX_SIDE, h: MAX_SIDE });
    const island = { id: 'i', name: 'x', description: '', instructions: '', context: [], position: { x: 0, y: 0 }, size: { w: 1000, h: 1000 }, seed: 1 };
    expect(FleetState.safeParse({ version: 12, islands: { i: island }, robots: {} }).success).toBe(true);
  });
  // a worker journals each for its home over a link whose lines stop at 2 MiB
  it('refuses a note over ROBOT_NOTE_MAX and a text typed into a robot over RUN_TEXT_MAX', () => {
    const note = 'x'.repeat(ROBOT_NOTE_MAX);
    const text = 'x'.repeat(RUN_TEXT_MAX);
    expect(methods['robot.update'].params.safeParse({ id: 'c', note }).success).toBe(true);
    expect(methods['robot.update'].params.safeParse({ id: 'c', note: `${note}x` }).success).toBe(false);
    // a state holding a longer one still loads
    expect(Robot.shape.note.safeParse(`${note}x`).success).toBe(true);
    expect(methods['robot.run'].params.safeParse({ id: 'c', text }).success).toBe(true);
    expect(methods['robot.run'].params.safeParse({ id: 'c', text: `${text}x` }).success).toBe(false);
    // a message leaves room for the line naming its sender, which robot.run types before it
    const sent = text.slice(1024);
    expect(methods['robot.send'].params.safeParse({ id: 'c', from: 'd', text: sent }).success).toBe(true);
    expect(methods['robot.send'].params.safeParse({ id: 'c', from: 'd', text: `${sent}x` }).success).toBe(false);
    expect(robotMessage({ name: 'n'.repeat(1000), id: 'c_abcdef' }, sent).length).toBeLessThanOrEqual(RUN_TEXT_MAX);
    expect(methods['robot.create'].params.safeParse({ islandId: 'i', cwd: '/', run: text }).success).toBe(true);
    expect(methods['robot.create'].params.safeParse({ islandId: 'i', cwd: '/', run: `${text}x` }).success).toBe(false);
    // a message on a robot's asks stays in the state, as a note does
    expect(methods['robot.asks.send'].params.safeParse({ id: 'c', text: note }).success).toBe(true);
    expect(methods['robot.asks.send'].params.safeParse({ id: 'c', text: `${note}x` }).success).toBe(false);
  });
  // arranging for a window of no width at all would push every island out to Infinity, which the state cannot hold
  it('arranges for the shape of a real window, and refuses one of no width or no height', () => {
    for (const aspect of [390 / 844, 16 / 9, 3440 / 1440]) expect(methods['island.arrange'].params.safeParse({ aspect }).success).toBe(true);
    for (const aspect of [5e-324, 1e-6, 1e6, Infinity]) expect(methods['island.arrange'].params.safeParse({ aspect }).success).toBe(false);
  });
  // the brief would cut them short, so the user hears of it when saving rather than the agent never seeing the rest
  it('refuses instructions past the length the brief carries, while a state holding longer ones still loads', () => {
    const long = 'x'.repeat(INSTRUCTIONS_MAX + 1);
    expect(methods['island.create'].params.safeParse({ name: 'x', instructions: long }).success).toBe(false);
    expect(methods['island.update'].params.safeParse({ id: 'i', instructions: long }).success).toBe(false);
    expect(methods['robot.update'].params.safeParse({ id: 'c', instructions: long }).success).toBe(false);
    expect(methods['robot.update'].params.safeParse({ id: 'c', instructions: long.slice(1) }).success).toBe(true);
    const island = { id: 'i', name: 'x', description: '', instructions: long, context: [], position: { x: 0, y: 0 }, size: { w: 6, h: 4 }, seed: 1 };
    expect(FleetState.safeParse({ version: 12, islands: { i: island }, robots: {} }).success).toBe(true);
  });
  // past 2^31-1 ms a timer fires at once, so a wait that long would answer timeout straight away
  it('waits a whole number of milliseconds a timer can hold', () => {
    const wait = (timeoutMs: number) => methods['robot.wait'].params.safeParse({ id: 'c', until: ['idle'], timeoutMs }).success;
    expect([0, 5_000, 2_000_000_000].map(wait)).toEqual([true, true, true]);
    expect([-1, 1.5, 2 ** 31, Infinity].map(wait)).toEqual([false, false, false, false]);
  });
  it('reads the handshake reply a daemon admits a socket with', () => {
    expect(HelloReply.safeParse({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } }).success).toBe(true);
    expect(HelloReply.safeParse({ id: 0, result: { ok: true } }).success).toBe(false);
    expect(HelloReply.safeParse({ id: 3, result: {} }).success).toBe(false);
  });
  it('takes the long urls pages keep, refuses one past the cap, and still loads a state holding a longer one', () => {
    const long = `https://a.test/#${'x'.repeat(MAX_URL)}`;
    expect(methods['browser.open'].params.safeParse({ id: 'c', url: long }).success).toBe(false);
    expect(methods['browser.update'].params.safeParse({ id: 'c', tab: 't_1', url: long }).success).toBe(false);
    expect(methods['browser.update'].params.safeParse({ id: 'c', tab: 't_1', url: long.slice(0, MAX_URL) }).success).toBe(true);
    // a playground keeps its whole source in the fragment
    const playground = `https://www.typescriptlang.org/play#code/${'A'.repeat(64 * 1024)}`;
    expect(methods['browser.open'].params.safeParse({ id: 'c', url: playground }).success).toBe(true);
    expect(methods['browser.update'].params.safeParse({ id: 'c', tab: 't_1', url: playground }).success).toBe(true);
    expect(BrowserTab.safeParse({ id: 't_1', url: long, title: '' }).success).toBe(true);
  });
  it('names the browser methods', () => {
    expect(methods['browser.open'].params.parse({ id: 'c', url: 'https://a.test' })).toEqual({ id: 'c', url: 'https://a.test' });
    expect(methods['browser.open'].params.parse({ id: 'c', url: 'https://a.test', tab: 't_12345678' }).tab).toBe('t_12345678');
    expect(() => methods['browser.open'].params.parse({ id: 'c', url: 'https://a.test', tab: '' })).toThrow();
    expect(methods['browser.update'].params.parse({ id: 'c', tab: 't_1', title: 'T' })).toEqual({ id: 'c', tab: 't_1', title: 'T' });
    expect(Object.keys(methods)).toEqual(expect.arrayContaining(['browser.open', 'browser.close', 'browser.activate', 'browser.update']));
  });

  it('fs and repo methods take a robot id and a root-relative path', () => {
    expect(methods['fs.list'].params.parse({ id: 'c_1', path: '' })).toEqual({ id: 'c_1', path: '' });
    expect(methods['fs.read'].result.parse({ text: 'x', mtimeMs: 1.5, root: '/r' })).toEqual({ text: 'x', mtimeMs: 1.5, root: '/r' });
    expect(methods['fs.write'].params.parse({ id: 'c_1', path: 'a.ts', text: '', mtimeMs: 2 }).mtimeMs).toBe(2);
    expect(methods['fs.write'].result.parse({ mtimeMs: 3, conflict: true })).toEqual({ mtimeMs: 3, conflict: true });
    expect(methods['repo.status'].params.parse({ id: 'c_1' })).toEqual({ id: 'c_1', base: 'head' });
    expect(() => methods['repo.status'].params.parse({ id: 'c_1', base: 'trunk' })).toThrow();
    expect(methods['repo.status'].result.parse({ branch: 'main', files: [{ path: 'b', status: 'R', from: 'a' }] }).files[0].from).toBe('a');
    expect(methods['repo.file'].params.parse({ id: 'c_1', path: 'b', base: 'main', from: 'a' }).from).toBe('a');
    expect(methods['repo.file'].result.parse({ binary: true })).toEqual({ binary: true });
    expect(methods['repo.watch'].params.parse({ id: 'c_1' })).toEqual({ id: 'c_1' });
    expect(methods['repo.unwatch'].result.parse({})).toEqual({});
  });
  it('takes term 2 on the calls that reach a terminal, and nothing else', () => {
    expect(methods['robot.run'].params.parse({ id: 'c_1', text: 'ls', term: 2 })).toEqual({ id: 'c_1', text: 'ls', enter: true, term: 2 });
    expect(methods['robot.read'].params.parse({ id: 'c_1', term: 2 })).toMatchObject({ term: 2 });
    expect(methods['robot.wait'].params.parse({ id: 'c_1', until: ['idle'], term: 2 })).toMatchObject({ term: 2 });
    expect(methods['term.attach'].params.parse({ id: 'c_1', term: 2 })).toEqual({ id: 'c_1', term: 2 });
    expect(() => methods['robot.run'].params.parse({ id: 'c_1', text: 'ls', term: 1 })).toThrow();
    expect(() => methods['robot.run'].params.parse({ id: 'c_1', text: 'ls', term: 3 })).toThrow();
  });
  it('robot.second takes an id', () => {
    expect(methods['robot.second'].params.parse({ id: 'c_1' })).toEqual({ id: 'c_1' });
  });
  it('a robot may carry a second terminal, live or dormant', () => {
    const second = { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, unread: false };
    expect(TerminalSlot.parse(second)).toEqual(second);
    const dormant = { cwd: '/tmp', unread: false, revive: { command: 'codex resume s' } };
    expect(TerminalSlot.parse(dormant)).toEqual(dormant);
    expect(() => TerminalSlot.parse({ unread: false })).toThrow();
  });
});

describe('robot.create run', () => {
  it('accepts run and reports runSent', () => {
    const p = methods['robot.create'].params.parse({ islandId: 'home', cwd: '/tmp', command: 'claude', run: '/svall-organise' });
    expect(p.run).toBe('/svall-organise');
    const c = { id: 'c_1', islandId: 'home', cell: { x: 1, y: 1 }, name: 'organise', portrait: 'owl', description: '', note: '', instructions: '', cwd: '/tmp', context: [], shell: { lastOutputAt: 0 }, unread: false };
    expect(methods['robot.create'].result.parse({ ...c, runSent: false }).runSent).toBe(false);
    expect(methods['robot.create'].result.parse(c).runSent).toBeUndefined();
  });
});

describe('term.input', () => {
  it('takes the bytes base64-encoded, not as raw text', () => {
    expect(methods['term.input'].params.parse({ id: 'c_1', data: 'ZWNobyBoaQo=' }).data).toBe('ZWNobyBoaQo=');
    expect(() => methods['term.input'].params.parse({ id: 'c_1', data: 'echo hi\n' })).toThrow();
  });
});

describe('robot.transcript', () => {
  const request = methods['robot.transcript'].params;
  it('defaults to a bounded message page and validates both request variants', () => {
    expect(request.parse({ id: 'a' })).toEqual({ id: 'a', view: 'page', chars: 10000, detail: 'messages', includeLatestUser: false });
    expect(request.parse({ id: 'a', view: 'last-user', term: 2 })).toEqual({ id: 'a', view: 'last-user', term: 2, chars: 10000 });
    for (const fields of [{ chars: 0 }, { chars: 100001 }, { chars: 1.5 }, { before: 'a'.repeat(513) }, { detail: 'verbose' },
      { view: 'last-user', after: 'a' }, { lines: 50 }]) expect(request.safeParse({ id: 'a', ...fields }).success).toBe(false);
  });
});

describe('protocol version', () => {
  it('is 57 so older clients cannot mistake named robot messages for user prompts', () => {
    expect(PROTOCOL_VERSION).toBe(57);
  });

  it('was 55 without a separate scribe agent choice', () => {
    const params = methods['scribeAgent.set'].params;
    expect(params.parse({ agent: 'codex' })).toEqual({ agent: 'codex' });
    expect(params.parse({ agent: null })).toEqual({ agent: null });
    expect(params.safeParse({}).success).toBe(false);
    expect(params.safeParse({ agent: 'unknown' }).success).toBe(false);
  });

  it('was 50 without robot.run\'s agentOnly, which refuses a terminal with no agent rather than type into its shell', () => {
    expect(methods['robot.run'].params.parse({ id: 'c_1', text: 'x', agentOnly: true }).agentOnly).toBe(true);
  });

  it('was 49 with load.get answering the one machine\'s reading, not each machine\'s', () => {
    const one = { at: 0, cores: 8, total: { cpu: 0, mem: 0, procs: 0 }, app: { cpu: 0, mem: 0, procs: 0 }, robots: {} };
    expect(methods['load.get'].result.safeParse(one).success).toBe(false);
    expect(methods['load.get'].result.parse({ machines: [{ machine: UUID_A, load: one }, { machine: UUID_B }] }).machines).toHaveLength(2);
  });

  it('was 48 with one login line for all of usage.get, not the login each window was read under', () => {
    const usage = methods['usage.get'].result.parse({ available: true, account: 'a@x.io', windows: [{ key: 'week', label: 'Week', pct: 5, account: 'b@x.io' }] });
    expect(usage).toEqual({ available: true, windows: [{ key: 'week', label: 'Week', pct: 5, account: 'b@x.io' }] });
  });

  it('was 47 without an island\'s folder, the clones New robot offers for it, and the remote robot.create clones', () => {
    expect(methods['island.update'].params.parse({ id: 'i_1', folder: '~/code/x' }).folder).toBe('~/code/x');
    expect(methods['workspace.clones'].params.parse({ islandId: 'i_1', beside: 'c_1' })).toEqual({ islandId: 'i_1', beside: 'c_1' });
    const row = { path: '/home/a/x', clone: true, remote: 'git@github.com:a/x.git', from: UUID_A };
    expect(methods['workspace.clones'].result.parse({ machine: UUID_A, folders: [row], defaults: { cwd: '/home/a', home: '/home/a/.svall/home' }, start: '/home/a/x' }).folders).toEqual([row]);
    expect(methods['robot.create'].params.parse({ islandId: 'i_1', cwd: '/home/a/x', remote: 'git@github.com:a/x.git' }).remote).toBe('git@github.com:a/x.git');
    expect(() => methods['robot.create'].params.parse({ islandId: 'i_1', cwd: '/x', remote: '--upload-pack=x' })).toThrow();
    expect(serverWait('robot.create', { remote: 'r' })).toBe(CLONE_TIMEOUT_MS);
  });

  it('was 46 without a machine\'s limits and the event that says its fleet hit one', () => {
    const limits = { size: { cores: 12, memoryMb: 96256 }, suggested: { cpus: 11, memoryMb: 95232 }, limits: {}, state: 'none' };
    expect(methods['machines.limits'].result.parse(limits).state).toBe('none');
    expect(methods['machines.setLimits'].params.parse({ machine: UUID_A, cpus: null, memoryMb: 2048 }).memoryMb).toBe(2048);
  });

  it('was 45 without what a tool said beside a move\'s refusal and a setup row, and a phone problem\'s fix, command and tool words', () => {
    const refusal = Refusal.parse({ reason: 'r', action: 'a', raw: 'exited 1: x', details: [], more: [{ reason: 'm', action: 'b', raw: 'y' }] });
    expect([refusal.raw, refusal.more?.[0].raw]).toEqual(['exited 1: x', 'y']);
    expect(methods['home.setup'].result.parse({ rows: [{ key: 'k', status: 'warn', detail: 'd', raw: 'z' }] }).rows[0].raw).toBe('z');
    const phone = MobileStatus.parse({ serving: false, url: '', port: 1, logins: [], phones: [], error: 'e', fix: 'f', run: 'sudo tailscale up', raw: 'r' });
    expect([phone.fix, phone.run, phone.raw]).toEqual(['f', 'sudo tailscale up', 'r']);
  });

  it('was 43 without a home move\'s freeze, check and run, a far fleet\'s id, and the move a crew robot goes ahead of', () => {
    expect(methods['fleet.freeze'].params.parse({ id: 'hm_0123456789', to: UUID_A }).to).toBe(UUID_A);
    expect(methods['fleet.thaw'].params.parse({ id: 'hm_0123456789' }).id).toBe('hm_0123456789');
    expect(methods['fleet.homeCheck'].params.parse({ to: UUID_A }).to).toBe(UUID_A);
    expect(methods['fleet.homeMove'].params.parse({ op: 'status' }).op).toBe('status');
    expect(methods['fleet.homeMove'].params.safeParse({ op: 'told', id: 'hm_0123456789' }).success).toBe(false);
    expect(methods['fleet.home'].result.parse({ machine: UUID_A, name: 'studio', mine: false, me: UUID_A, fleetId: UUID_A }).fleetId).toBe(UUID_A);
    expect(methods['robot.moveTo'].params.parse({ id: 'c_1', machine: UUID_A, homeMove: 'hm_0123456789' }).homeMove).toBe('hm_0123456789');
  });

  it('was 42 without the folders a new robot can start in, and the root of fleet.json', () => {
    const folders = [{ path: '/home/ada/app', clone: true }];
    const defaults = { cwd: '/home/ada', home: '/home/ada/.svall/home' };
    expect(methods['workspace.clones'].result.parse({ machine: UUID_A, folders, defaults })).toEqual({ machine: UUID_A, folders, defaults });
    expect(methods['workspace.clones'].result.safeParse({ folders }).success).toBe(false);
    expect(methods['fleet.config'].result.parse({ rootId: 'r:/home/ada/.svall', path: 'fleet.json' }).path).toBe('fleet.json');
  });

  it('was 41 without a worker\'s copy of its agent setup, its rows and ticks, and each field\'s tick in a row', () => {
    expect(methods['machines.copySetupFrom'].params.parse({ machine: UUID_A }).machine).toBe(UUID_A);
    expect(methods['machines.copySetupFrom'].result.parse({ sent: 2, backup: '/b' }).backup).toBe('/b');
    expect(methods['home.setupConsent'].params.parse({ item: 'claude:mcp:a', fields: ['env.A'], on: false }).on).toBe(false);
    const row = { key: 'claude:mcp:a', status: 'warn', detail: 'x', tick: { item: 'claude:mcp:a', fields: ['env.A', 'env.B'], on: false, preview: [], ticked: ['env.A'] } };
    expect(methods['home.setup'].result.parse({ rows: [row], backup: '/b' }).rows[0].tick?.ticked).toEqual(['env.A']);
  });

  it('was 41 with the fleet\'s home, how a window reaches it, and each machine\'s role', () => {
    expect(methods['fleet.home'].result.parse({ machine: UUID_A, name: 'studio', mine: false, me: UUID_A }).mine).toBe(false);
    const far = { machine: UUID_A, name: 'studio', state: 'connected', ssh: 'ada@studio', controlSocket: '/tmp/m', port: 50000, token: 't', release: '0.21' };
    expect(methods['home.connection'].result.parse(far).state).toBe('connected');
    expect(methods['home.connection'].result.parse({ machine: UUID_A, name: 'studio', state: 'version', release: '0.22', detail: 'x', newer: true }).newer).toBe(true);
    for (const state of ['connected', 'connecting', 'unreachable', 'auth', 'version', 'mismatch']) expect(methods['home.connection'].result.safeParse({ machine: UUID_A, name: 's', state }).success).toBe(true);
    expect(methods['home.connection'].result.safeParse({ machine: UUID_A, name: 's', state: 'lost' }).success).toBe(false);
    expect(methods['machines.list'].result.safeParse({ machines: [{ id: UUID_A, name: 's', reachable: true, robots: 1 }] }).success).toBe(false);
    expect(methods['machines.list'].result.parse({ machines: [{ id: UUID_A, name: 's', role: 'home', platform: 'linux', reachable: true, robots: 1 }] }).machines[0].platform).toBe('linux');
    expect(WorkerFile.parse({ homeMachineId: UUID_A, fleetId: UUID_A, token: 't'.repeat(32), homeName: 's', homeSvallBase: '/home/ada/.local/share/svall' }).homeSvallBase).toContain('svall');
  });

  it('was 38 without drops: drop.part takes one part of at most a mebibyte of a 32-hex upload, and robot.drop names it', () => {
    const upload = 'ab'.repeat(16);
    expect(methods['drop.part'].params.parse({ upload, index: 0, data: '' })).toEqual({ upload, index: 0, data: '' });
    expect(methods['drop.part'].params.safeParse({ upload: '../x', index: 0, data: '' }).success).toBe(false);
    expect(methods['drop.part'].params.safeParse({ upload, index: 0, data: Buffer.alloc(DROP_PART + 3).toString('base64') }).success).toBe(false);
    expect(methods['robot.drop'].params.parse({ id: 'c_1', upload, name: 'shot.png' })).toEqual({ id: 'c_1', upload, name: 'shot.png' });
  });

  it('was 39 without term.attach naming the machine a robot runs on, or a worker that dials its home', () => {
    const attach = { socket: '/s', session: 'v-c_a', tmux: '/t' };
    expect(methods['term.attach'].result.safeParse(attach).success).toBe(false);
    expect(methods['term.attach'].result.parse({ ...attach, machine: UUID_A }).machine).toBe(UUID_A);
    expect(methods['term.attach'].result.safeParse({ ...attach, machine: 'studio' }).success).toBe(false);
    const record = { name: 'mac', platform: 'darwin', arch: 'arm64', home: '/Users/ada', svallBase: '/Users/ada/.svall' };
    expect(MachineRecord.parse({ ...record, dial: 'worker' }).dial).toBe('worker');
    expect(MachineRecord.safeParse({ ...record, dial: 'both' }).success).toBe(false);
    const worker = { homeMachineId: UUID_A, fleetId: UUID_A, token: 't'.repeat(32), homeName: 'studio' };
    expect(WorkerFile.parse({ ...worker, homeSsh: 'ada@studio', homeSocket: '/home/ada/.svall/w/0123456789ab.sock' }).homeSsh).toBe('ada@studio');
    expect(WorkerFile.safeParse({ ...worker, homeSsh: '-oProxyCommand=sh' }).success).toBe(false);
    expect(WorkerFile.safeParse({ ...worker, homeSocket: '/home/a:b/.svall/w/0123456789ab.sock' }).success).toBe(false);
    expect(WorkerFile.safeParse({ ...worker, homeSocket: 'w/x.sock' }).success).toBe(false);
    for (const homeSocket of ['/home/ada/.ssh/authorized_keys', '/home/ada/.svall/state.json', '/home/ada/.svall/w/short.sock', '/home/ada/.svall/../w/0123456789ab.sock']) {
      expect(WorkerFile.safeParse({ ...worker, homeSocket }).success).toBe(false);
    }
  });

  it('machines.setup and machines.consent take and answer', () => {
    expect(methods['machines.consent'].params.parse({ machine: UUID_A, item: 'claude:mcp:linear', fields: ['env.K'], on: true }).on).toBe(true);
    expect(methods['machines.setup'].params.parse({ machine: UUID_A, waitMs: 5_000 }).waitMs).toBe(5_000);
    expect(methods['machines.setup'].params.safeParse({ machine: UUID_A, waitMs: 60_001 }).success).toBe(false);
    const row = { key: 'claude:mcp:linear', status: 'ok', detail: 'keys copied to w1', tick: { item: 'claude:mcp:linear', fields: ['env.K'], on: true, preview: ['env.K lin…90'] } };
    expect(methods['machines.setup'].result.parse({ rows: [row] })).toEqual({ rows: [row] });
  });

  it("was 32 with a worker's outbox epoch and the home's user folder on the link, and each machine's user folder, last replayed event and last snapshot in the fleet", () => {
    const link = { name: 'linus-vault', reachable: false, since: 1, home: '/home/linus', replayed: { epoch: 'e', seq: 2 }, snapshot: { version: 7, at: 3 } };
    expect(FleetState.parse({ ...emptyState(), machines: { [UUID_A]: link } }).machines).toEqual({ [UUID_A]: link });
  });

  it('was 31 with a robot moved to another machine, the machines it can go to, and the route a terminal attaches over', () => {
    const sheet = {
      sessionBytes: 4_000_000, branch: 'kanban', commits: 2, changedFiles: 3, untrackedFiles: 0, clone: 'clone', credentialFiles: ['.env'], stays: ['.env stays here'],
      interrupts: false, question: false, notInRepo: false,
    };
    expect(methods['robot.moveCheck'].result.parse({ ok: true, sheet })).toEqual({ ok: true, sheet });
    expect(methods['robot.moveCheck'].result.parse({ ok: false, refusal: { reason: 'r', action: 'a', details: [] } })).toEqual({ ok: false, refusal: { reason: 'r', action: 'a', details: [] } });
    expect(methods['robot.moveTo'].params.safeParse({ id: 'c_a', machine: 'linus-vault' }).success).toBe(false);
    expect(methods['robot.moveTo'].result.safeParse({ moveId: 'mv_0123456789' }).success).toBe(true);
    expect(methods['robot.moveRetry'].params.safeParse({ moveId: 'nope' }).success).toBe(false);
    expect(methods['machines.list'].result.parse({ machines: [{ id: UUID_A, name: 'linus-vault', role: 'worker', reachable: true, robots: 1 }] }).machines[0].robots).toBe(1);
    expect(methods['machines.refresh'].result.parse({})).toEqual({});
    const via = { ssh: 'linus-vault', controlSocket: '/tmp/svall-501/1-abc' };
    expect(methods['term.attach'].result.parse({ socket: '/s', session: 'v-c_a', tmux: '/t', machine: UUID_A, via }).via).toEqual(via);
  });

  it("was 30 with the board's columns, robots placed by hand or let go, placing.set, and a sweep of columns alone", () => {
    expect(methods['scribe.sweep'].params.parse({ columns: true })).toEqual({ columns: true });
    expect(methods['robot.place'].params.safeParse({ id: 'c_a', columnId: 'todo' }).success).toBe(true);
    expect(methods['column.delete'].params.safeParse({ id: 'todo' }).success).toBe(false);
    expect(methods['column.reorder'].params.safeParse({ id: 'todo', targetId: 'done' }).success).toBe(false);
    expect(methods['column.add'].result.parse(emptyState().columns)).toEqual(emptyState().columns);
    expect(methods['placing.set'].params.safeParse({ enabled: false }).success).toBe(true);
  });

  it("was 28 with robot.* methods, the fleet's robots and each one's figure", () => {
    expect(methods['robot.update'].params.parse({ id: 'c_a', figure: 7 })).toEqual({ id: 'c_a', figure: 7 });
    expect('char.update' in methods).toBe(false);
    expect(FleetState.safeParse({ ...emptyState(), robots: {} }).success).toBe(true);
  });

  it("was 27 with model.set, which picks the crew's or the scribe's model for one CLI", () => {
    expect(methods['model.set'].params.parse({ of: 'home', agent: 'codex' })).toEqual({ of: 'home', agent: 'codex' });
    expect(methods['model.set'].params.safeParse({ of: 'home', model: 'opus' }).success).toBe(false);
  });

  it('was 26 with the tmux that serves the socket in term.attach, which a terminal on another machine runs', () => {
    expect(methods['term.attach'].result.safeParse({ socket: '/s', session: 'v-c_a' }).success).toBe(false);
  });

  it('was 25 with the pairing link beside the phone address and the machine\'s cores in the load reading', () => {
    expect(MobileStatus.parse({ serving: true, url: 'https://m/', pair: 'https://m/#p', port: 443, logins: [], phones: [] }).pair).toBe('https://m/#p');
    const u = { cpu: 1, mem: 2, procs: 3 };
    expect(LoadSnapshot.safeParse({ at: 1, total: u, app: u, robots: {} }).success).toBe(false);
    expect(LoadSnapshot.parse({ at: 1, cores: 8, total: u, app: u, robots: {} }).cores).toBe(8);
  });

  it('was 22 with the load reading', () => {
    expect(methods['load.get'].params.safeParse({}).success).toBe(true);
    const u = { cpu: 1, mem: 2, procs: 3 };
    expect(LoadSnapshot.safeParse({ at: 1, cores: 8, total: u, app: u, robots: { c_a: { ...u, shellOnly: true, sleepable: false } } }).success).toBe(true);
  });

  it('was 21 with robot portraits', () => {
    expect(methods['robot.update'].params.parse({ id: 'c_a', figure: 42 }).figure).toBe(42);
  });

  it('was 20 with robots starred', () => {
    expect(methods['robot.star'].params.safeParse({ id: 'c_a' }).success).toBe(true);
    expect(methods['robot.star'].params.safeParse({ id: 'c_a', targetId: 'c_b', after: true }).success).toBe(true);
    expect(methods['robot.unstar'].params.safeParse({ id: 'c_a' }).success).toBe(true);
    const c = { id: 'c_1', islandId: 'home', cell: { x: 1, y: 1 }, name: 'n', portrait: 'owl', note: '', instructions: '', cwd: '/tmp', context: [], shell: { lastOutputAt: 0 }, unread: false };
    expect(methods['robot.star'].result.parse({ ...c, star: 0 }).star).toBe(0);
  });

  it('was 19 with OpenCode as an agent kind', () => {
    expect(methods['mainAgent.set'].params.safeParse({ agent: 'opencode' }).success).toBe(true);
  });

  it('was 18 with shelf rows set aside and put back', () => {
    expect(methods['resources.delete'].params.safeParse({ id: 'r:/u/.claude', path: 'skills/tidy' }).success).toBe(true);
    expect(methods['resources.delete'].result.safeParse({ token: 't' }).success).toBe(true);
    expect(methods['resources.restore'].params.safeParse({ token: 't' }).success).toBe(true);
  });

  it('was 17 with fleets listed, started and named from the app', () => {
    expect(methods['fleets.list'].result.safeParse({ fleets: [{ home: '/u/.svall', name: 'private', current: true, windowOpen: true }] }).success).toBe(true);
    expect(methods['fleets.create'].params.safeParse({ name: 'work' }).success).toBe(true);
    expect(methods['fleets.start'].params.safeParse({ home: '/u/.svall-work' }).success).toBe(true);
    expect(methods['fleet.rename'].params.safeParse({ name: 'home' }).success).toBe(true);
    expect(FleetState.parse({ ...emptyState(), name: 'home' }).name).toBe('home');
    expect(serverWait('fleets.create', { name: 'work' })).toBeGreaterThan(15_000);
    expect(serverWait('fleets.start', { home: '/u/.svall-work' })).toBeGreaterThan(15_000);
  });

  it('was 16 with islands reordered from the sidebar', () => {
    expect(methods['island.reorder'].params.safeParse({ id: 'i_a', targetId: 'i_b', after: true }).success).toBe(true);
    expect(methods['island.reorder'].params.safeParse({ id: 'i_a', targetId: 'i_b' }).success).toBe(false);
    expect(methods['mainAgent.set'].params.safeParse({ agent: 'codex' }).success).toBe(true);
    expect(methods['mainAgent.set'].params.safeParse({ agent: 'gemini' }).success).toBe(false);
  });
});

const UUID_A = '42aa0b1c-2d3e-4f50-8617-9a0b1c2d3e4f';
const UUID_B = '9b4d0b1c-2d3e-4f50-8617-9a0b1c2d3e4f';
const INFO = {
  machineId: UUID_B, release: '0.9.0', protocol: PROTOCOL_VERSION, stateSchema: 9,
  platform: 'linux', arch: 'x64', agentAdapters: [{ kind: 'claude', version: '2.1.280', adapter: 1, home: '/Users/linus/.claude', loggedIn: true, hooks: true }],
};

describe('system.info and requests in parts', () => {
  it('says what a machine is and what it can run', () => {
    const info = {
      machineId: UUID_A, release: '0.9.0', protocol: PROTOCOL_VERSION, stateSchema: 9,
      platform: 'darwin', arch: 'arm64',
      agentAdapters: [{ kind: 'claude', version: '2.0.1', adapter: 1, home: '/Users/linus/.claude', loggedIn: true, hooks: false }, { kind: 'codex', adapter: 1 }],
    };
    expect(methods['system.info'].result.parse(info)).toEqual(info);
    expect(() => methods['system.info'].result.parse({ ...info, platform: 'windows' })).toThrow();
  });

  it('says which git a machine runs, when it has one', () => {
    const info = { ...INFO, git: '2.43.0' };
    expect(methods['system.info'].result.parse(info).git).toBe('2.43.0');
    expect(methods['system.info'].result.parse(INFO).git).toBeUndefined();
  });

  it('sends a request too large for one socket message as parts of it, in order', () => {
    const part = { part: { id: 3, index: 0, count: 2, data: Buffer.from('{"id":3').toString('base64') } };
    expect(RequestPart.parse(part)).toEqual(part);
    expect(() => RequestPart.parse({ part: { ...part.part, index: -1 } })).toThrow();
    expect(() => RequestPart.parse({ part: { ...part.part, count: 0 } })).toThrow();
    expect(Request.safeParse(part).success).toBe(false);
    // a part in base64 stays under the daemon's 8 MiB message cap
    expect(Math.ceil(PART_BYTES / 3) * 4 + 200).toBeLessThan(8 * 1024 * 1024);
  });
});

describe('events', () => {
  // the compiler refuses a missing or a stray one
  it('names every event the union carries', () => {
    expectTypeOf<Event['event']>().toEqualTypeOf<'state.patch' | 'term.output' | 'term.resync' | 'repo.changed' | 'mobile.phones' | 'app.show' | 'machines.limitHit'>();
  });
});

describe('handshake', () => {
  it("reads a hello reply as the daemon's protocol version", () => {
    expect(HelloResult.parse({ ok: true, protocol: PROTOCOL_VERSION })).toEqual({ ok: true, protocol: PROTOCOL_VERSION });
    expect(HelloResult.parse({ ok: true, protocol: PROTOCOL_VERSION, capabilities: ['links'] })).toEqual({ ok: true, protocol: PROTOCOL_VERSION });
    expect(() => HelloResult.parse({ ok: false, protocol: PROTOCOL_VERSION })).toThrow();
    expect(() => HelloResult.parse({ ok: true, protocol: '10' })).toThrow();
  });
});

describe('error frame', () => {
  it('carries a code, a message and the structured rest', () => {
    expect(ErrorFrame.parse({ code: 'not_found', message: 'no such robot' }).data).toBeUndefined();
    const refused = ErrorFrame.parse({ code: 'refused', message: 'r; a', data: { refusal: { reason: 'r', action: 'a', details: [] } } });
    expect(Refusal.parse(refused.data?.refusal).reason).toBe('r');
    expect(() => ErrorFrame.parse({ code: 'refused', message: 'x', data: 'refusal' })).toThrow();
  });
});
