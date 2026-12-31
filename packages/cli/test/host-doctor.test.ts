import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MachineId, PROTOCOL_VERSION, type SetupRow } from '@svall/protocol';
import { machineId } from '@svall/svalld/machine';
import { resolvePaths } from '@svall/svalld/paths';
import { joiningOf } from '../src/commands/host.js';
import { consentHost, doctorHost, rowStep, type HostReport, type StepEvent } from '../src/controller/host.js';
import { MachineRegistry } from '../src/controller/registry.js';
import { SshError } from '../src/controller/ssh.js';
import {
  BASE, DF, DOCTOR, ELSEWHERE, FLEET, HOME, OTHER_FLEET, OTHER_MAC, REMOTE, SERVES, SVALL, THERE, UNIT_PATH, deps, doctorJson, events, fleet, okRow, ssh, ticked, unticked,
  useHostWorld, work,
} from './controller/host-world.js';

useHostWorld();

describe('host doctor', () => {
  const registered = (home = HOME): MachineRegistry => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.add({
      name: 'trift', ssh: 'trift.test', platform: 'linux', arch: 'arm64',
      home, svallBase: BASE,
    }, REMOTE);
    return registry;
  };

  it('points to doctor on this machine or a worker that dials in', async () => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.add({ name: 'ada-mac', platform: 'darwin', arch: 'arm64', home: HOME, svallBase: BASE, dial: 'worker' }, REMOTE);
    await expect(doctorHost('ada-mac', deps({ registry }))).rejects.toThrow('ada-mac dials in; run svall doctor on it');
    await expect(doctorHost('local', deps({ registry }))).rejects.toThrow('is this machine; run svall doctor');
    const named = deps({ registry, fleet: { home: fleet, profile: 'work' } });
    fs.writeFileSync(resolvePaths(fleet).workersFile, JSON.stringify({ [REMOTE]: { token: 'a'.repeat(48), addedAt: 1, profile: 'other' } }));
    await expect(doctorHost('local', named)).rejects.toThrow('is this machine; run svall -p work doctor');
    await expect(doctorHost('ada-mac', named)).rejects.toThrow('ada-mac dials in; run svall -p other doctor on it');
  });

  it('consentHost asks the daemon with the registry\'s id and the row\'s fields, the rows asked without waiting, and the command prints the rows with [x]', async () => {
    const asked: unknown[] = [];
    const waits: number[] = [];
    const rows = await consentHost('trift', { item: 'claude:mcp:linear', on: true }, deps({
      registry: registered(),
      setupRows: (_m, wait) => { waits.push(wait); return Promise.resolve([unticked('claude:mcp:linear')]); },
      consent: (...a) => { asked.push(a); return Promise.resolve([ticked('claude:mcp:linear')]); },
    }));
    expect([asked, waits]).toEqual([[[REMOTE, 'claude:mcp:linear', ['env.LINEAR_API_KEY'], true]], [0]]);
    const { stepLine } = await import('../src/commands/host.js');
    expect(stepLine(rowStep(rows[0]))).toContain('[x]');
  });

  it('consentHost refuses an item no row names, a field its row does not list, and --field with off, which unticks every field; it takes listed fields as given', async () => {
    const consent = vi.fn(() => Promise.resolve([]));
    const d = deps({ registry: registered(), setupRows: () => Promise.resolve([unticked('claude:mcp:linear')]), consent });
    await expect(consentHost('trift', { item: 'codex:mcp:nope', on: true }, d)).rejects.toThrow('trift has no agent setup item codex:mcp:nope; svall host doctor trift --all lists them');
    await expect(consentHost('trift', { item: 'claude:mcp:linear', on: true, fields: ['env.X'] }, d))
      .rejects.toThrow('claude:mcp:linear has no key env.X; svall host doctor trift --all lists its keys');
    const named = { ...d, fleet: { ...d.fleet, profile: 'work' } };
    await expect(consentHost('trift', { item: 'codex:mcp:nope', on: true }, named)).rejects.toThrow('trift has no agent setup item codex:mcp:nope; svall -p work host doctor trift --all lists them');
    await expect(consentHost('trift', { item: 'claude:mcp:linear', on: true, fields: ['env.X'] }, named)).rejects.toThrow('svall -p work host doctor trift --all lists its keys');
    await expect(consentHost('trift', { item: 'claude:mcp:linear', on: false, fields: ['env.LINEAR_API_KEY'] }, d)).rejects.toThrow('off takes every key of the item; drop --field');
    expect(consent).not.toHaveBeenCalled();
    await consentHost('trift', { item: 'claude:mcp:linear', on: true, fields: ['env.LINEAR_API_KEY'] }, d);
    expect(consent).toHaveBeenCalledWith(REMOTE, 'claude:mcp:linear', ['env.LINEAR_API_KEY'], true);
    await consentHost('trift', { item: 'claude:mcp:linear', on: false }, d);
    expect(consent).toHaveBeenLastCalledWith(REMOTE, 'claude:mcp:linear', ['env.LINEAR_API_KEY'], false);
  });

  it('reads the companion\'s own doctor, version, linger and free space', async () => {
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }, null, 2) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
    const report = await doctorHost('trift', deps({ registry: registered() }));
    expect(report.checks.map((c) => c.name)).toEqual(expect.arrayContaining(['systemd', 'linger', 'release', 'space']));
    expect(report.checks.find((c) => c.name === 'release')).toMatchObject({ status: 'ok', detail: expect.stringContaining('1.2.3') });
  });

  it("says the far doctor's PATH row of a shell there, as its reader is here", async () => {
    const said = JSON.parse(DOCTOR) as { checks: object[] };
    said.checks.push({ name: 'path', status: 'warn', detail: 'svall is not on PATH in your shell', action: 'add /home/linus/.local/bin to PATH in your shell profile' });
    ssh.reply(['doctor', '--json'], { stdout: JSON.stringify(said) });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
    const report = await doctorHost('trift', deps({ registry: registered() }));
    expect(report.checks.find((c) => c.name === 'path')).toEqual({ name: 'path', status: 'warn', detail: 'svall is not on PATH in a shell there', action: 'add /home/linus/.local/bin to PATH in your shell profile' });
  });

  it('emits a start before each probe and every check as a step once found, in the report\'s order, the connection and the companion\'s doctor steps of their own', async () => {
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
    const report = await doctorHost('trift', deps({ registry: registered(), setupRows: () => Promise.resolve([okRow('var:X')]) }));
    const ended = events.filter((e) => e.status !== 'start');
    expect(ended.slice(0, 2)).toEqual([{ step: 'master', status: 'ok', detail: 'connected' }, { step: 'doctor', status: 'ok', detail: 'answered' }]);
    expect(ended.slice(2).map((e) => e.step)).toEqual(report.checks.map((c) => c.name));
    // each probe's start comes before what it found
    const at = (step: string, status?: string) => events.findIndex((e) => e.step === step && (status ? e.status === status : e.status !== 'start'));
    for (const step of ['master', 'doctor', 'release', 'versions', 'space', 'home']) expect(at(step, 'start')).toBeLessThan(at(step));
    expect(at('mirror:var:X')).toBe(events.length - 1);
  });

  it("asks the far doctor about this fleet's own unit there, in this Mac's name for the machine, and has the daemon retry a down link before it reads the rows", async () => {
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE, worker: SERVES }) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
    const order: string[] = [];
    await doctorHost('trift', deps({
      registry: registered(), fleet: { home: fleet, profile: 'work' },
      refreshLinks: () => { order.push('refresh'); return Promise.resolve(); },
      setupRows: () => { order.push('rows'); return Promise.resolve([]); },
    }));
    expect(ssh.remoteCalls().filter((w) => w.includes('doctor'))).toEqual([['env', 'SVALL_HOME_WORD=trift', SVALL, '-p', 'work', 'doctor', '--json']]);
    expect(order).toEqual(['refresh', 'rows']);
  });

  it('a doctor that cannot reach the machine says so as the connection step, in the words of a home with no one at its ssh, and reports that row alone', async () => {
    const refused = new SshError('auth', 'ssh could not reach trift.test; run ssh trift.test once in a terminal, then try again', 'linus@trift.test: Permission denied (publickey).');
    const report = await doctorHost('trift', deps({ registry: registered(), openMaster: () => Promise.reject(refused) }));
    const master = {
      name: 'master', status: 'fail', detail: 'this Mac cannot log in to trift.test', action: expect.stringContaining("ssh-copy-id 'trift.test'"), run: expect.stringContaining('ssh-keygen'),
      raw: 'linus@trift.test: Permission denied (publickey).',
    };
    expect(report).toEqual({ machine: 'trift', checks: [master] });
    const { name: _, ...step } = master;
    expect(events).toEqual([{ step: 'master', status: 'start' }, { step: 'master', ...step }]);
    const away = await doctorHost('trift', deps({ registry: registered(), openMaster: () => Promise.reject(new Error('ssh: connect to host trift.test port 22: No route to host')) }));
    expect(away.checks[0]).toMatchObject({ detail: 'this Mac cannot reach trift.test', action: 'check Tailscale on both machines, then ssh trift.test from this Mac' });
  });

  it('fails a machine whose fleet there does not run as a worker, so the check ends ready only once robots can move there', async () => {
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }) });
    expect((await doctorHost('trift', deps({ registry: registered() }))).checks.find((c) => c.name === 'worker')).toEqual({
      name: 'worker', status: 'fail', detail: "does not run this fleet's robots yet", action: 'svall host upgrade trift sets it up',
    });
    ssh.clearReplies();
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE, worker: SERVES }) });
    const named = await doctorHost('trift', deps({ registry: registered(), fleet: { home: fleet, profile: 'work' } }));
    expect(named.checks.find((c) => c.name === 'worker')).toEqual({ name: 'worker', status: 'ok', detail: 'worker of this fleet' });
    expect(ssh.remoteCalls().filter((w) => w.includes('version')).at(-1)).toEqual([SVALL, '-p', 'work', 'version', '--json']);
  });

  describe('a machine this fleet owes a re-enrol', () => {
    const replies = (worker?: object) => {
      ssh.clearReplies();
      ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
      ssh.reply(['svall-space'], { stdout: DF });
      ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
      ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE, ...(worker && { worker }) }) });
    };

    it('waits for the re-enrol its refresh set off before it reads the worker, which joined at once', async () => {
      replies();
      const asked: string[] = [];
      const report = await doctorHost('trift', deps({
        registry: registered(),
        joining: (m) => {
          asked.push(m);
          // it lands on the second ask, and the machine serves this fleet from then on
          if (asked.length < 2) return Promise.resolve({ why: '' });
          replies(SERVES);
          return Promise.resolve(undefined);
        },
      }));
      expect(asked).toEqual([REMOTE, REMOTE]);
      expect(report.checks.find((c) => c.name === 'worker')).toEqual({ name: 'worker', status: 'ok', detail: 'worker of this fleet' });
    });

    it('reads one still owed once the wait is over as joining, with its reason and no upgrade', async () => {
      replies();
      let now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        const report = await doctorHost('trift', deps({ registry: registered(), joining: () => { now += 10_000; return Promise.resolve({ why: 'No route to host' }); } }));
        expect(report.checks.find((c) => c.name === 'worker')).toEqual({ name: 'worker', status: 'warn', detail: 'has not joined yet', raw: 'No route to host' });
      } finally { clock.mockRestore(); }
    });

    it('stops waiting once a try that ended after it began says why, as one that cannot land does at once', async () => {
      replies();
      let asks = 0;
      const report = await doctorHost('trift', deps({
        registry: registered(),
        // the first answer is of a try before this check; the next, of the one its refresh set off
        joining: () => Promise.resolve({ why: 'No route to host', tried: ++asks < 2 ? 1 : Date.now() }),
      }));
      expect(asks).toBe(2);
      expect(report.checks.find((c) => c.name === 'worker')).toEqual({ name: 'worker', status: 'warn', detail: 'has not joined yet', raw: 'No route to host' });
    });

    it('reads a machine that serves this fleet, or one another fleet holds, as it is, whatever is owed it', async () => {
      const owed = () => Promise.resolve({ why: 'No route to host', tried: Date.now() });
      replies(SERVES);
      expect((await doctorHost('trift', deps({ registry: registered(), joining: owed }))).checks.find((c) => c.name === 'worker')).toEqual({ name: 'worker', status: 'ok', detail: 'worker of this fleet' });
      replies({ homeMachineId: OTHER_MAC, homeName: 'bea-mbp', fleetId: OTHER_FLEET });
      expect((await doctorHost('trift', deps({ registry: registered(), joining: owed }))).checks.find((c) => c.name === 'worker')).toEqual({
        name: 'worker', status: 'fail', detail: 'trift already serves bea-mbp as a worker; remove it from bea-mbp first', action: 'on bea-mbp, run svall host remove trift',
      });
    });

    it('reads what is owed the machine asked from its own row of machines.list', () => {
      const rows = [{ id: OTHER_MAC, joining: 'gone', joinTried: 5 }, { id: REMOTE, joining: '' }, { id: 'third' }];
      expect(joiningOf(rows, REMOTE)).toEqual({ why: '' });
      expect(joiningOf(rows, OTHER_MAC)).toEqual({ why: 'gone', tried: 5 });
      expect(joiningOf(rows, 'third')).toBeUndefined();
    });
  });

  it("says the fleet's home, which this machine serves as a worker, is home of this fleet, and asks no agent setup rows of it", async () => {
    fs.writeFileSync(resolvePaths(fleet).workerFile, JSON.stringify({ homeMachineId: REMOTE, fleetId: FLEET, token: 't'.repeat(48), homeName: 'trift' }));
    const setupRows = vi.fn(() => Promise.resolve([unticked('claude:mcp:linear')]));
    const answer = (o: object) => {
      ssh.clearReplies();
      ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
      ssh.reply(['svall-space'], { stdout: DF });
      ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
      ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE, ...o }) });
    };
    answer({ role: 'home', fleetId: FLEET });
    const report = await doctorHost('trift', deps({ registry: registered(), setupRows }));
    expect(report.checks.find((c) => c.name === 'worker')).toEqual({ name: 'worker', status: 'ok', detail: 'home of this fleet' });
    expect(report.checks.some((c) => c.name.startsWith('mirror:'))).toBe(false);
    expect(setupRows).not.toHaveBeenCalled();
    // the home of another fleet, or one an older release runs that names no role, is no home of this one
    for (const o of [{ role: 'home', fleetId: OTHER_FLEET }, {}]) {
      answer(o);
      expect((await doctorHost('trift', deps({ registry: registered() }))).checks.find((c) => c.name === 'worker')).toMatchObject({ status: 'fail' });
    }
    // nor is a copy of this fleet on another machine than the one its worker.json names
    fs.writeFileSync(resolvePaths(fleet).workerFile, JSON.stringify({ homeMachineId: OTHER_MAC, fleetId: FLEET, token: 't'.repeat(48), homeName: 'elsewhere' }));
    answer({ role: 'home', fleetId: FLEET });
    expect((await doctorHost('trift', deps({ registry: registered() }))).checks.find((c) => c.name === 'worker')).toMatchObject({ status: 'fail' });
    // nor is any home to a fleet that serves none: most fleets, which have no worker.json here
    fs.rmSync(resolvePaths(fleet).workerFile);
    answer({ role: 'home', fleetId: FLEET });
    const plain = await doctorHost('trift', deps({ registry: registered() }));
    expect(plain.checks.find((c) => c.name === 'worker')).toEqual({ name: 'worker', status: 'fail', detail: "does not run this fleet's robots yet", action: 'svall host upgrade trift sets it up' });
    expect(plain.checks.find((c) => c.name === 'release')).toMatchObject({ status: 'ok' });
  });

  it("fails a machine whose fleet home serves another Mac as a worker, with that row's action", async () => {
    for (const [far, row] of [
      [{ worker: { homeMachineId: OTHER_MAC, homeName: 'bea-mbp', fleetId: OTHER_FLEET } }, { detail: 'trift already serves bea-mbp as a worker; remove it from bea-mbp first', action: 'on bea-mbp, run svall host remove trift' }],
      [{ worker: { ...SERVES, fleetId: OTHER_FLEET } }, { detail: "does not run this fleet's robots yet", action: 'svall host upgrade trift sets it up' }],
    ] as const) {
      ssh.clearReplies();
      ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
      ssh.reply(['svall-space'], { stdout: DF });
      ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
      ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE, ...far }) });
      expect((await doctorHost('trift', deps({ registry: registered() }))).checks.find((c) => c.name === 'worker')).toEqual({ name: 'worker', status: 'fail', ...row });
    }
  });

  it("compares each agent's release, as the companion's units run it, with this Mac's, and names the update there", async () => {
    const homes = { CLAUDE_CONFIG_DIR: `${HOME}/agents/claude` };
    ssh.reply(['doctor', '--json'], { stdout: JSON.stringify({ ...JSON.parse(DOCTOR), daemonEnv: homes }) });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }) });
    ssh.reply(['svall-space'], { stdout: DF });
    const env = [UNIT_PATH, `CLAUDE_CONFIG_DIR=${homes.CLAUDE_CONFIG_DIR}`];
    // the machine's own claude check names no command for one below Svall's floor
    ssh.reply([...env, 'claude', '--version'], { stdout: '2.1.250 (Claude Code)\n' });
    ssh.reply([...env, 'codex', '--version'], { stdout: 'codex-cli 0.156.1\n' });
    const report = await doctorHost('trift', deps({ registry: registered() }));
    expect(report.checks.find((c) => c.name === 'versions')).toEqual({
      name: 'versions', status: 'warn', detail: 'Claude Code 2.1.250 there, 2.1.278 on this Mac', action: 'ssh trift.test, then claude update', run: 'claude update',
    });
    // a check only reads
    expect(ssh.remoteCalls().filter((w) => w.includes('claude')).map((w) => w.slice(-1))).toEqual([['--version']]);
  });

  it('the release row says the release there as on this Mac, older than it, newer than it, or one that cannot talk to it', async () => {
    const release = async (version: Record<string, unknown>, mine = '1.2.3') => {
      ssh.clearReplies();
      ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
      ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE, ...version }) });
      ssh.reply(['svall-space'], { stdout: DF });
      const report = await doctorHost('trift', deps({ registry: registered(), controller: { release: mine, protocol: PROTOCOL_VERSION, releaseRoot: work, signed: true } }));
      const { name: _, ...row } = report.checks.find((c) => c.name === 'release')!;
      return row;
    };
    expect(await release({})).toEqual({ status: 'ok', detail: '1.2.3, same as this Mac' });
    expect(await release({ release: '1.2.2' })).toEqual({ status: 'fail', detail: '1.2.2 there, 1.2.3 on this Mac', action: 'svall host upgrade trift' });
    expect(await release({ release: '1.2.4' })).toEqual({ status: 'fail', detail: '1.2.4 there, 1.2.3 on this Mac', action: 'update svall on this Mac' });
    expect(await release({ protocol: PROTOCOL_VERSION - 1 })).toEqual({ status: 'fail', detail: "1.2.3 there, a build that cannot talk to this Mac's", action: 'svall host upgrade trift' });
    // a development build past the tag the machine runs is this Mac's to install there
    expect(await release({}, '1.2.3-4-gabcdef0')).toEqual({ status: 'fail', detail: '1.2.3 there, 1.2.3-4-gabcdef0 on this Mac', action: 'svall host upgrade trift' });
  });

  it('host doctor lists the rows as checks with action, tick and forward, which its --all lists after the verdict', async () => {
    const { doctorText } = await import('../src/commands/host.js');
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE, worker: SERVES }) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-home'], { stdout: `${HOME}\nlinus\n` });
    const login: SetupRow = {
      key: 'oauth:codex:mcp:figma', status: 'skip', run: 'codex mcp login figma', forward: 1455, detail: 'log in once on trift; the row stays either way: codex mcp login figma',
      gap: { name: 'figma', what: 'log in once there; the row stays' },
    };
    const asked: [MachineId, number][] = [];
    const report = await doctorHost('trift', deps({
      registry: registered(),
      setupRows: (m, wait) => { asked.push([m, wait]); return Promise.resolve([unticked('claude:mcp:linear'), unticked('codex:mcp:github'), okRow('var:X'), login]); },
    }));
    expect(asked).toEqual([[REMOTE, 0]]);
    expect(report.checks.filter((c) => c.name.startsWith('mirror:'))).toMatchObject([
      { name: 'mirror:claude:mcp:linear', status: 'warn', action: "copy linear's keys to trift", tick: { on: false } },
      { name: 'mirror:codex:mcp:github', status: 'warn', action: "copy github's keys to trift", tick: { on: false } }, { name: 'mirror:var:X', status: 'ok' },
      { name: 'mirror:oauth:codex:mcp:figma', status: 'skip', run: 'codex mcp login figma', forward: 1455 },
    ]);
    // after the checks the machine answers
    expect(report.checks.findIndex((c) => c.name.startsWith('mirror:'))).toBe(report.checks.length - 4);
    expect(doctorText(report, 'trift', THERE, { all: true }).split('\n').slice(-4)).toEqual([
      '3 parts of your agent setup are not on trift yet:',
      '  linear  keys not copied (env.LINEAR_API_KEY)  → svall host consent trift claude:mcp:linear on',
      '  github  keys not copied (env.GITHUB_API_KEY)  → svall host consent trift codex:mcp:github on',
      '  figma   log in once there; the row stays      → ssh -L 1455:localhost:1455 trift.test, then codex mcp login figma',
    ]);
  });

  it('a not-checked row names the doctor of the fleet the rows were asked of', async () => {
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE, worker: SERVES }) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-home'], { stdout: `${HOME}\nlinus\n` });
    const report = await doctorHost('trift', deps({ registry: registered(), fleet: { home: fleet, profile: 'work' }, setupRows: () => Promise.reject(new Error('svalld is not running')) }));
    expect(report.checks.at(-1)).toEqual({
      name: 'mirror:unchecked', status: 'warn', detail: 'not checked', raw: 'svalld is not running', action: 'svall -p work host doctor trift once Svall is open', gap: { name: 'agent setup', what: 'not checked' },
    });
  });

  it('keeps what a check found and the release the machine runs, by machine id, for host list', async () => {
    const config = path.join(work, 'config');
    ssh.reply(['doctor', '--json'], { stdout: doctorJson({ status: 'warn', detail: 'off for linus' }) });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE, worker: { ...SERVES, homeMachineId: machineId(config) } }) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-home'], { stdout: `${HOME}\nlinus\n` });
    registered().save();
    const { hostCommands } = await import('../src/definitions/host.js');
    const { lastChecks } = await import('../src/commands/host.js');
    const said: string[] = [];
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { said.push(String(chunk)); return true; });
    try {
      await hostCommands(() => true, () => ({ name: 'private', home: fleet, managed: true }), () => config).parseAsync(['doctor', 'trift'], { from: 'user' });
    } finally {
      out.mockRestore();
    }
    // linger; the mirror's not-checked row, as this fleet's daemon is not running, is agent setup and no warning
    expect(lastChecks(config)).toEqual({ [REMOTE]: { at: expect.any(Number), failed: 0, warned: 1, release: '1.2.3' } });
    expect((JSON.parse(said.join('')) as HostReport).checks.at(-1)).toEqual({
      name: 'mirror:unchecked', status: 'warn', detail: 'not checked', raw: expect.stringMatching(/^svalld is not running|^Svall's background service is not running/), action: 'svall host doctor trift once Svall is open',
      gap: { name: 'agent setup', what: 'not checked' },
    });
    expect(Date.now() - lastChecks(config)[REMOTE]!.at).toBeLessThan(60_000);
  });

  it('counts what an add, upgrade or rollback found as a check does: its steps but the agent setup, and a release not this Mac\'s as failed', async () => {
    const { runCheck } = await import('../src/commands/host.js');
    const steps = new Map([['install', 'ok'], ['probe', 'warn'], ['rollback', 'warn'], ['mirror:github', 'warn']]);
    const controller = { ...deps().controller, release: '1.2.3' };
    expect(runCheck(steps, '1.2.2', controller)).toEqual({ at: expect.any(Number), failed: 1, warned: 2, release: '1.2.2' });
    expect(runCheck(steps, '1.2.3', controller)).toEqual({ at: expect.any(Number), failed: 0, warned: 2, release: '1.2.3' });
    expect(runCheck(steps, '1.2.2', { ...controller, release: 'dev' })).toMatchObject({ failed: 0 });
  });

  it('with --steps prints each step as an NDJSON line as it goes, then the same report', async () => {
    const config = path.join(work, 'config');
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-home'], { stdout: `${HOME}\nlinus\n` });
    registered().save();
    const { hostCommands } = await import('../src/definitions/host.js');
    const said: string[] = [];
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { said.push(String(chunk)); return true; });
    try {
      await hostCommands(() => true, () => ({ name: 'private', home: fleet, managed: true }), () => config).parseAsync(['doctor', 'trift', '--steps'], { from: 'user' });
    } finally {
      out.mockRestore();
    }
    const steps = said.slice(0, -1).map((l) => JSON.parse(l) as StepEvent);
    expect(steps[0]).toEqual({ step: 'master', status: 'start' });
    const report = JSON.parse(said.at(-1)!) as HostReport;
    expect(steps.filter((e) => e.status !== 'start' && e.step !== 'master' && e.step !== 'doctor').map((e) => e.step)).toEqual(report.checks.map((c) => c.name));
  });

  it("drops a removed machine's check, and the file with the last one", async () => {
    const config = path.join(work, 'config');
    fs.mkdirSync(config, { recursive: true });
    const check = { at: 1, failed: 0, warned: 0 };
    fs.writeFileSync(path.join(config, 'checks.json'), JSON.stringify({ [REMOTE]: check, [OTHER_MAC]: check }));
    const { forgetCheck, lastChecks } = await import('../src/commands/host.js');
    forgetCheck(config, REMOTE);
    expect(lastChecks(config)).toEqual({ [OTHER_MAC]: check });
    forgetCheck(config, REMOTE);
    expect(lastChecks(config)).toEqual({ [OTHER_MAC]: check });
    forgetCheck(config, OTHER_MAC);
    expect(fs.existsSync(path.join(config, 'checks.json'))).toBe(false);
  });

  it("keeps a machine's check while host remove leaves it in the registry, and drops it with --forget", async () => {
    const config = path.join(work, 'config');
    const registry = MachineRegistry.load(config);
    registry.add({ name: 'trift', ssh: 'refused.test', platform: 'linux', arch: 'arm64', home: HOME, svallBase: BASE }, REMOTE);
    registry.save();
    const check = { at: 1, failed: 0, warned: 0 };
    fs.writeFileSync(path.join(config, 'checks.json'), JSON.stringify({ [REMOTE]: check, [OTHER_MAC]: check }));
    const { hostCommands } = await import('../src/definitions/host.js');
    const { lastChecks } = await import('../src/commands/host.js');
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await hostCommands(() => true, () => ({ name: 'private', home: fleet, managed: true }), () => config).parseAsync(['remove', 'trift'], { from: 'user' }).catch(() => undefined);
      expect(lastChecks(config)).toEqual({ [REMOTE]: check, [OTHER_MAC]: check });
      await hostCommands(() => true, () => ({ name: 'private', home: fleet, managed: true }), () => config).parseAsync(['remove', 'trift', '--forget'], { from: 'user' });
      expect(lastChecks(config)).toEqual({ [OTHER_MAC]: check });
    } finally { out.mockRestore(); process.exitCode = 0; }
  });

  it('keeps a check that could not reach the machine as failed, so host list never shows an older ready', async () => {
    const config = path.join(work, 'config');
    const registry = MachineRegistry.load(config);
    registry.add({ name: 'trift', ssh: 'refused.test', platform: 'linux', arch: 'arm64', home: HOME, svallBase: BASE }, REMOTE);
    registry.save();
    const { hostCommands } = await import('../src/definitions/host.js');
    const { lastChecks } = await import('../src/commands/host.js');
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await hostCommands(() => true, () => ({ name: 'private', home: fleet, managed: true }), () => config).parseAsync(['doctor', 'trift'], { from: 'user' });
      expect(process.exitCode).toBe(1);
    } finally { out.mockRestore(); process.exitCode = 0; }
    expect(lastChecks(config)).toEqual({ [REMOTE]: { at: expect.any(Number), failed: 1, warned: 0 } });
  });

  it('names the remote user, not the machine, when the companion reports no linger of its own', async () => {
    ssh.reply(['doctor', '--json'], { stdout: doctorJson() });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }, null, 2) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-home'], { stdout: `${HOME}\nlinus\n` });
    ssh.reply(['svall-linger'], { stdout: 'Linger=no\n' });
    const report = await doctorHost('trift', deps({ registry: registered() }));
    const linger = report.checks.find((c) => c.name === 'linger');
    expect(linger).toMatchObject({ status: 'warn', detail: 'off: the fleet stops when you log out', action: 'ssh trift.test, then sudo loginctl enable-linger linus', run: 'sudo loginctl enable-linger linus' });
    // a check only reads
    expect(ssh.remoteCalls().some((c) => c.join(' ').includes('enable-linger'))).toBe(false);
  });

  it('reads the report a companion doctor prints before it exits 1 for a failing check', async () => {
    const failing = JSON.stringify({ checks: [...JSON.parse(DOCTOR).checks, { name: 'hooks', status: 'fail', detail: 'not installed in ~/.claude/settings.json: svall setup' }] });
    ssh.reply(['doctor', '--json'], { stdout: failing, code: 1 });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }, null, 2) });
    ssh.reply(['svall-space'], { stdout: DF });
    const report = await doctorHost('trift', deps({ registry: registered() }));
    expect(report.checks.find((c) => c.name === 'hooks')).toMatchObject({ status: 'fail' });
    expect(report.checks.find((c) => c.name === 'systemd')).toMatchObject({ status: 'ok' });
    expect(report.checks.find((c) => c.name === 'doctor')).toBeUndefined();
  });

  it('still reports a companion doctor that exits without a report', async () => {
    ssh.reply(['doctor', '--json'], { stderr: 'node: bad option\n', code: 9 });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }, null, 2) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-home'], { stdout: `${HOME}\nlinus\n` });
    ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
    const report = await doctorHost('trift', deps({ registry: registered() }));
    expect(report.checks.find((c) => c.name === 'doctor')).toMatchObject({ status: 'fail', detail: 'Svall there did not answer', raw: expect.stringContaining('exited 9') });
  });

  it('checks the far account still has the home the registry records for it', async () => {
    const answer = (home: string): void => {
      ssh.clearReplies();
      ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
      ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }, null, 2) });
      ssh.reply(['svall-space'], { stdout: DF });
      ssh.reply(['svall-home'], { stdout: `${home}\nlinus\n` });
    };
    const home = async () => (await doctorHost('trift', deps({ registry: registered() }))).checks.find((c) => c.name === 'home');
    answer(HOME);
    expect(await home()).toEqual({ name: 'home', status: 'ok', detail: HOME });
    answer(ELSEWHERE);
    expect(await home()).toEqual({
      name: 'home', status: 'fail', detail: `${ELSEWHERE} there, ${HOME} in this list`, action: 'svall host remove trift, then svall host add again',
    });
  });

  it('passes the home of a machine registered at a home other than this Mac\'s', async () => {
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: REMOTE }, null, 2) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-home'], { stdout: `${ELSEWHERE}\nlinus\n` });
    const report = await doctorHost('trift', deps({ registry: registered(ELSEWHERE) }));
    expect(report.checks.find((c) => c.name === 'home')).toEqual({ name: 'home', status: 'ok', detail: ELSEWHERE });
  });

  it('reports a release other than the controller\'s as a failure', async () => {
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '0.9.0', protocol: PROTOCOL_VERSION, machineId: REMOTE }, null, 2) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
    const report = await doctorHost('trift', deps({ registry: registered() }));
    expect(report.checks.find((c) => c.name === 'release')).toMatchObject({ status: 'fail', action: 'svall host upgrade trift' });
  });

  it('says to update svall on this Mac when the machine runs a newer release', async () => {
    ssh.reply(['doctor', '--json'], { stdout: DOCTOR });
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '9.0.0', protocol: PROTOCOL_VERSION, machineId: REMOTE }, null, 2) });
    ssh.reply(['svall-space'], { stdout: DF });
    ssh.reply(['svall-linger'], { stdout: 'Linger=yes\n' });
    const report = await doctorHost('trift', deps({ registry: registered() }));
    expect(report.checks.find((c) => c.name === 'release')).toMatchObject({ status: 'fail', action: 'update svall on this Mac' });
  });
});

describe('host list', () => {
  it('names each machine with its ssh and its last check, this Mac without an ssh', async () => {
    const config = path.join(work, 'config');
    const registry = MachineRegistry.load(config);
    registry.add({ name: 'trift', ssh: 'ada@trift', platform: 'linux', arch: 'arm64', home: HOME, svallBase: BASE }, REMOTE);
    const { machineRows } = await import('../src/commands/host.js');
    const check = { at: 1, failed: 0, warned: 2, release: '1.2.3' };
    const rows = machineRows(registry, { [REMOTE]: check });
    expect(rows).toEqual([
      { name: registry.localMachine().name, id: registry.localId, platform: `${process.platform === 'linux' ? 'linux' : 'darwin'}-${process.arch}` },
      { name: 'trift', id: REMOTE, ssh: 'ada@trift', platform: 'linux-arm64', check },
    ]);
    // a home a join found on the release this one runs says so, as a check of it would
    const { keepJoined, lastChecks } = await import('../src/controller/checks.js');
    keepJoined(config, REMOTE as never, '1.2.4', true);
    expect(machineRows(registry, lastChecks(config), undefined, '1.2.4')[1]).toMatchObject({ current: true, check: { release: '1.2.4', failed: 0 } });
    // a machine last checked on the release this one runs with nothing found says so; with anything left there, or on another release, it does not
    expect(machineRows(registry, { [REMOTE]: { ...check, warned: 0 } }, undefined, '1.2.3')[1]).toMatchObject({ current: true });
    expect(machineRows(registry, { [REMOTE]: check }, undefined, '1.2.3')[1]).not.toHaveProperty('current');
    expect(machineRows(registry, { [REMOTE]: { ...check, warned: 0 } }, undefined, '1.2.4')[1]).not.toHaveProperty('current');
    // nor one whose last check failed, though it warned of nothing
    expect(machineRows(registry, { [REMOTE]: { ...check, warned: 0, failed: 1 } }, undefined, '1.2.3')[1]).not.toHaveProperty('current');
  });

  it("gives each machine's release as the fleet's daemon heard it, else as its last check found it, and says which differ from this machine's", async () => {
    const { releasedRows, releaseLines } = await import('../src/commands/host.js');
    const rows = [
      { name: 'mac', id: 'm', platform: 'darwin-arm64' },
      { name: 'vault', id: 'v', ssh: 'ada@vault', platform: 'linux-x64', check: { at: 1, failed: 0, warned: 0, release: 'v1.2.0' } },
      { name: 'box', id: 'b', ssh: 'ada@box', platform: 'linux-x64', check: { at: 1, failed: 0, warned: 0, release: 'v1.8.0' } },
      { name: 'new', id: 'n', ssh: 'ada@new', platform: 'linux-x64' },
    ];
    const out = releasedRows(rows, [{ id: 'm', release: 'v1.8.0' }, { id: 'v', release: 'v1.5.0' }, { id: 'n', release: 'v1.9.0' }], 'v1.8.0');
    expect(out.map((r) => [r.name, r.release, r.gap])).toEqual([['mac', 'v1.8.0', undefined], ['vault', 'v1.5.0', 'older'], ['box', 'v1.8.0', undefined], ['new', 'v1.9.0', 'newer']]);
    // a newer machine has this one update first, before any upgrade
    expect(releaseLines(out, [], 'v1.8.0', 'svall')).toEqual(["new runs a newer release than this machine's v1.8.0: update Svall here first"]);
    // a worker that dials in has no ssh route for host upgrade, beside one that has
    const laptop = { name: 'laptop', id: 'l', platform: 'darwin-arm64' };
    expect(releaseLines(releasedRows([rows[1], laptop], [{ id: 'v', release: 'v1.5.0' }, { id: 'l', release: 'v1.5.0' }], 'v1.8.0'), [], 'v1.8.0', 'svall')).toEqual([
      'vault needs an upgrade: svall host upgrade vault',
      "laptop runs an older release than this machine's v1.8.0: update Svall on it, as it dials in",
    ]);
    expect(releaseLines(releasedRows(rows, [{ id: 'v', release: 'v1.5.0' }, { id: 'b', release: 'v1.7.0' }], 'v1.8.0'), [], 'v1.8.0', 'svall -p work')).toEqual([
      'vault and box need upgrades: svall -p work host upgrade <name>, the home first, then each worker',
    ]);
    // a worker waits for a home that is behind this machine, whose release it takes
    const fleet = [{ id: 'v', role: 'home', release: 'v1.5.0' }, { id: 'b', role: 'worker', release: 'v1.7.0' }];
    expect(releaseLines(releasedRows(rows.slice(1, 3), fleet, 'v1.8.0'), fleet, 'v1.8.0', 'svall')).toEqual([
      'vault needs an upgrade: svall host upgrade vault',
      "box takes vault's release, once vault has its upgrade",
    ]);
    // a development build takes any release for its own
    expect(releasedRows(rows, [{ id: 'v', release: 'v1.5.0' }], 'dev').some((r) => r.gap)).toBe(false);
  });
});
