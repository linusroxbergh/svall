import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { FleetState, emptyState } from '@svall/protocol';
import { resolvePaths } from '../src/paths.js';
import { Tmux } from '../src/tmux/tmux.js';
import { cleanHomes, hasTmux, makeHome, waitFor } from './helpers.js';

const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, '../../..');
const tsx = path.join(root, 'node_modules/.bin/tsx');
const bin = path.join(root, 'packages/svalld/src/bin.ts');
const runIf = hasTmux() ? describe : describe.skip;

async function runBin(home: string): Promise<{ code: number; stderr: string }> {
  try {
    const { stderr } = await exec(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, timeout: 30_000 });
    return { code: 0, stderr };
  } catch (e) {
    const err = e as { code: number; stderr: string };
    return { code: err.code, stderr: err.stderr };
  }
}

describe('svalld bin on the other build\'s home', () => {
  afterEach(cleanHomes);

  it('waits rather than exiting for the app to start it again every ten seconds', async () => {
    // the tests run as the release, whose daemon refuses Svall Dev's homes
    const home = path.join(makeHome(), '.svall-dev');
    const log = () => (fs.existsSync(resolvePaths(home).log) ? fs.readFileSync(resolvePaths(home).log, 'utf8') : '');
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => log().includes("svalld waits until that build's setup takes the fleet over"), 30_000);
      expect(log()).toContain('belongs to Svall Dev');
      await new Promise((r) => setTimeout(r, 500));
      expect(daemon.exitCode).toBeNull();
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 40_000);
});

const described = { id: 'i_a', name: 'a', description: 'the plan', instructions: '', context: [], position: { x: 0, y: 0 }, size: { w: 4, h: 3 }, seed: 1 };

runIf('svalld bin', () => {
  const homes: string[] = [];
  afterEach(async () => {
    for (const h of homes.splice(0)) { const p = resolvePaths(h); await new Tmux(p.tmuxSock, p.tmuxConf).killServer(); }
    cleanHomes();
  });

  it('stops the fleet when the app quits, answers, and exits for good', async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => fs.existsSync(p.port), 30_000);
      const ws = new WebSocket(`ws://127.0.0.1:${fs.readFileSync(p.port, 'utf8').trim()}`);
      await once(ws, 'open');
      const answer = new Promise((resolve) => ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.id === 1) resolve(m); }));
      ws.send(JSON.stringify({ token: fs.readFileSync(p.token, 'utf8').trim() }));
      ws.send(JSON.stringify({ id: 1, method: 'fleet.stop', params: {} }));
      expect(await answer).toEqual({ id: 1, result: {} });
      // exit 0 is the end launchd leaves be, and the app is what starts it again
      const [code] = await once(daemon, 'exit');
      expect(code).toBe(0);
      expect(fs.existsSync(p.port)).toBe(false);
      await expect(new Tmux(p.tmuxSock, p.tmuxConf).run('list-sessions')).rejects.toThrow();
    } finally {
      if (daemon.exitCode === null) { daemon.kill('SIGTERM'); await once(daemon, 'exit'); }
    }
  }, 60_000);

  it("runs as a worker with no --worker when the fleet home holds worker.json, as a Mac's launchd agent starts every fleet", async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    fs.writeFileSync(p.workerFile, JSON.stringify({ homeMachineId: crypto.randomUUID(), fleetId: crypto.randomUUID(), token: 't'.repeat(48), homeName: 'studio' }), { mode: 0o600 });
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => fs.existsSync(p.port), 30_000);
      // the worker's end of the link, which only a worker listens on
      expect(fs.lstatSync(p.linkSock).isSocket()).toBe(true);
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 60_000);

  it('exits non-zero and logs why when startup fails', async () => {
    const home = makeHome();
    homes.push(home);
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const port = (blocker.address() as net.AddressInfo).port;
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh', host: '127.0.0.1', port }));
    try {
      const r = await runBin(home);
      expect(r.code).toBe(1);
      expect(fs.readFileSync(resolvePaths(home).log, 'utf8')).toMatch(/svalld failed to start: .*EADDRINUSE/);
    } finally {
      await new Promise((r) => blocker.close(r));
    }
  }, 40_000);

  it("refuses a second svalld for a running home on its own stderr and exit code, and leaves the running one's log alone", async () => {
    const home = makeHome();
    homes.push(home);
    const paths = resolvePaths(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh', port: 0 }));
    const running = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => fs.existsSync(paths.port), 30_000);
      const r = await runBin(home);
      expect(r.code).toBe(1);
      expect(fs.readFileSync(paths.log, 'utf8')).not.toMatch(/already running|failed to start/);
      expect(r.stderr).toBe(`svalld is already running for ${home}\n`);
    } finally {
      running.kill('SIGTERM');
      if (running.exitCode === null) await once(running, 'exit');
    }
  }, 70_000);

  it('waits on a newer state.json before writing anything, naming the copy to go back to on a terminal, and starts once it changes', async () => {
    const home = makeHome();
    homes.push(home);
    const version = FleetState.shape.version.value;
    const state = path.join(home, 'state.json');
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh', port: 0 }));
    fs.writeFileSync(state, JSON.stringify({ version: version + 1, islands: {}, robots: {} }));
    for (const at of [100, 200]) fs.writeFileSync(path.join(home, `state.json.v${version}-${at}`), '{}');
    const log = () => (fs.existsSync(resolvePaths(home).log) ? fs.readFileSync(resolvePaths(home).log, 'utf8') : '');
    const why = `move ${path.join(home, `state.json.v${version}-200`)} to ${state}; svalld starts once it is fixed`;
    let out = '';
    const pty = spawn('python3', [path.join(import.meta.dirname, 'fixtures', 'on-pty.py'), tsx, bin], { env: { ...process.env, SVALL_HOME: home } });
    pty.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    try {
      await waitFor(() => out.includes(why), 30_000);
      expect(out).toContain(`state.json is version ${version + 1}`);
      expect(log()).toContain(why);
      for (const written of ['hooks', 'tmux.conf', 'token']) expect(fs.existsSync(path.join(home, written))).toBe(false);
      fs.writeFileSync(state, JSON.stringify(emptyState()));
      await waitFor(() => log().includes('svalld started'), 30_000);
    } finally {
      pty.stdin.write('\x03');
      if (pty.exitCode === null) await once(pty, 'exit');
    }
  }, 70_000);

  it("waits on a fleet's home a worker.json would flip, saying what the first snapshot would erase, and starts as the home once the file goes", async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    const log = () => (fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8') : '');
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    const state = JSON.stringify({ ...emptyState(), robots: { c_a: { id: 'c_a', islandId: 'i_a', cell: { x: 0, y: 0 }, name: 'a', portrait: 'fox', note: '', instructions: '', cwd: '/x', context: [], shell: { lastOutputAt: 0 }, unread: false } } });
    fs.writeFileSync(p.state, state);
    fs.writeFileSync(p.workerFile, JSON.stringify({ homeMachineId: crypto.randomUUID(), fleetId: crypto.randomUUID(), token: 't'.repeat(48), homeName: 'studio' }), { mode: 0o600 });
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => log().includes('svalld starts once it is fixed'), 30_000);
      expect(log()).toContain(`${p.workerFile} makes this fleet home a worker, but it holds 1 robot as a fleet's home, which the first snapshot would erase; remove the file, or enrol an empty fleet`);
      expect(fs.readFileSync(p.state, 'utf8')).toBe(state);
      expect(fs.existsSync(p.linkSock)).toBe(false);
      fs.rmSync(p.workerFile);
      await waitFor(() => fs.existsSync(p.port), 30_000);
      expect(fs.existsSync(p.linkSock)).toBe(false);
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 70_000);

  it('waits on a home move\'s marker it cannot read, guessing nothing, and starts once the file is fixed', async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    const log = () => (fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8') : '');
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    fs.writeFileSync(p.homeMoving, '{ half');
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => log().includes('svalld starts once it is fixed'), 30_000);
      expect(log()).toContain(`invalid ${p.homeMoving}`);
      expect(fs.existsSync(p.port)).toBe(false);
      fs.rmSync(p.homeMoving);
      await waitFor(() => fs.existsSync(p.port), 30_000);
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 70_000);

  it.each(['push', 'phoneFallbacks'] as const)('waits on a %s file it cannot read, keeping it, and starts once it can', async (name) => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    const log = () => (fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8') : '');
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    fs.mkdirSync(p[name]);
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => log().includes('svalld starts once it is fixed'), 30_000);
      expect(log()).toContain(`${p[name]} cannot be read`);
      // refused before the start wrote anything
      expect(fs.existsSync(p.token)).toBe(false);
      fs.rmdirSync(p[name]);
      await waitFor(() => fs.existsSync(p.port), 30_000);
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 70_000);

  it('waits on the journal it cannot read of a home move whose folder stands, naming it, and starts once the file is fixed', async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    const log = () => (fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8') : '');
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    const journal = path.join(p.homeMoves, 'hm_abcdefghij.ndjson');
    fs.mkdirSync(journal, { recursive: true });
    fs.mkdirSync(path.join(home, 'adopt-hm_abcdefghij'));
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => log().includes('svalld starts once it is fixed'), 30_000);
      expect(log()).toContain(`${journal} cannot be read`);
      expect(fs.existsSync(p.port)).toBe(false);
      fs.rmdirSync(journal);
      await waitFor(() => fs.existsSync(p.port), 30_000);
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 70_000);

  it('starts once a journal it could not read is made readable again, as a mode change is a fix too', async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    const log = () => (fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8') : '');
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    const journal = path.join(p.homeMoves, 'hm_abcdefghij.ndjson');
    fs.mkdirSync(p.homeMoves, { recursive: true });
    fs.writeFileSync(journal, `${JSON.stringify({ phase: 'staged', at: 1 })}\n`, { mode: 0o000 });
    fs.mkdirSync(path.join(home, 'adopt-hm_abcdefghij'));
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => log().includes('svalld starts once it is fixed'), 30_000);
      expect(log()).toContain(`${journal} cannot be read`);
      fs.chmodSync(journal, 0o600);
      await waitFor(() => fs.existsSync(p.port), 30_000);
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 70_000);

  it("waits on a fleet's home a worker.json would flip when all it holds is an island with something on it", async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    const log = () => (fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8') : '');
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    fs.writeFileSync(p.state, JSON.stringify({ ...emptyState(), islands: { i_a: described } }));
    fs.writeFileSync(p.workerFile, JSON.stringify({ homeMachineId: crypto.randomUUID(), fleetId: crypto.randomUUID(), token: 't'.repeat(48), homeName: 'studio' }), { mode: 0o600 });
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => log().includes('svalld starts once it is fixed'), 30_000);
      expect(log()).toContain(`${p.workerFile} makes this fleet home a worker, but it holds 1 island as a fleet's home, which the first snapshot would erase; remove the file, or enrol an empty fleet`);
      expect(fs.existsSync(p.linkSock)).toBe(false);
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 60_000);

  const run = async <T>(home: string, f: () => Promise<T>): Promise<T> => {
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      return await f();
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  };
  const logOf = (p: ReturnType<typeof resolvePaths>) => (fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8') : '');
  const enrolled = JSON.stringify({ homeMachineId: crypto.randomUUID(), fleetId: crypto.randomUUID(), token: 't'.repeat(48), homeName: 'studio' });

  it('boots a worker with no link yet that holds what it made while its home was away, as its outbox says it has started here', async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    fs.writeFileSync(p.workerFile, enrolled, { mode: 0o600 });
    await run(home, () => waitFor(() => fs.existsSync(p.linkSock), 30_000));
    expect(fs.existsSync(p.epoch)).toBe(true);
    const state = JSON.parse(fs.readFileSync(p.state, 'utf8'));
    fs.writeFileSync(p.state, JSON.stringify({ ...state, islands: { ...state.islands, i_a: described } }));
    fs.rmSync(p.linkSock, { force: true });
    await run(home, () => waitFor(() => fs.existsSync(p.linkSock), 30_000));
    expect(logOf(p)).not.toContain('makes this fleet home a worker');
  }, 90_000);

  it("a former worker started as a home holds its fleet as its own again, resuming none of its old home's robots, so a worker.json on it is refused", async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    const was = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const transcriptPath = path.join(home, `${sessionId}.jsonl`);
    fs.writeFileSync(transcriptPath, '');
    // awake on the old home, as a snapshot carried it: its window is that machine's
    const c_old = {
      id: 'c_old', islandId: 'i_a', cell: { x: 0, y: 0 }, name: 'old', portrait: 'fox', note: '', instructions: '', cwd: home, context: [], shell: { lastOutputAt: 0 }, unread: false,
      tmux: { windowId: '@9', paneId: '%9' }, agent: { kind: 'claude', sessionId, transcriptPath, status: 'idle', lastActivityAt: Date.now() },
    };
    fs.writeFileSync(p.state, JSON.stringify({ ...emptyState(), islands: { i_a: described }, robots: { c_old }, machines: { [was]: { name: 'studio', reachable: false, since: 1, snapshot: { version: 1, at: 1 } } } }));
    fs.mkdirSync(path.dirname(p.epoch), { recursive: true });
    fs.writeFileSync(p.epoch, 'old\n');
    await run(home, () => waitFor(() => fs.existsSync(p.port), 30_000));
    const after = JSON.parse(fs.readFileSync(p.state, 'utf8'));
    expect(after.machines[was].snapshot).toBeUndefined();
    expect(after.robots.c_old.tmux).toBeUndefined();
    expect(after.robots.c_old.agent.restingSince).toBeUndefined();
    expect(fs.existsSync(p.epoch)).toBe(false);
    fs.writeFileSync(p.workerFile, enrolled, { mode: 0o600 });
    await run(home, () => waitFor(() => logOf(p).includes('holds 1 robot and 1 island as a fleet'), 30_000));
  }, 90_000);

  it('a worker.json put back after a start as a home holds the daemon back, until enrolling again for its fleet boots it as a worker', async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    fs.writeFileSync(p.state, JSON.stringify({ ...emptyState(), islands: { i_a: described } }));
    fs.mkdirSync(path.dirname(p.epoch), { recursive: true });
    fs.writeFileSync(p.epoch, 'old\n');
    await run(home, () => waitFor(() => fs.existsSync(p.port), 30_000));
    expect(fs.existsSync(p.epoch)).toBe(false);
    fs.writeFileSync(p.workerFile, enrolled, { mode: 0o600 });
    const { homeMachineId, fleetId, homeName, token } = JSON.parse(enrolled);
    await run(home, async () => {
      await waitFor(() => logOf(p).includes('holds 1 island as a fleet'), 30_000);
      expect(fs.existsSync(p.linkSock)).toBe(false);
      const enrol = spawn(tsx, [path.join(root, 'packages/cli/src/main.ts'), 'worker', 'enroll', '--home-machine', homeMachineId, '--home-name', homeName, '--fleet-id', fleetId],
        { env: { ...process.env, SVALL_HOME: home }, stdio: ['pipe', 'ignore', 'inherit'] });
      enrol.stdin.end(token);
      const [code] = await once(enrol, 'exit');
      expect(code).toBe(0);
      await waitFor(() => fs.existsSync(p.linkSock), 30_000);
    });
    expect(fs.readFileSync(p.epoch, 'utf8').trim()).not.toBe('');
  }, 120_000);

  it("waits, naming the fix, when this machine's id cannot be read to tell what a worker.json would flip, and starts once it can", async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    const config = makeHome();
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', port: 0 }));
    fs.writeFileSync(p.workerFile, enrolled, { mode: 0o600 });
    const machine = path.join(config, 'machine.json');
    fs.writeFileSync(machine, '{');
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home, SVALL_CONFIG_DIR: config }, stdio: 'ignore' });
    try {
      await waitFor(() => logOf(p).includes('svalld starts once it is fixed'), 30_000);
      expect(logOf(p)).toMatch(/invalid machine file .*machine\.json/);
      fs.rmSync(machine);
      await waitFor(() => fs.existsSync(p.linkSock), 30_000);
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 90_000);

  it('waits for a config.json that does not parse to be fixed, rather than exiting for launchd to restart', async () => {
    const home = makeHome();
    homes.push(home);
    const config = path.join(home, 'config.json');
    const log = () => (fs.existsSync(resolvePaths(home).log) ? fs.readFileSync(resolvePaths(home).log, 'utf8') : '');
    fs.writeFileSync(config, '{ "shell": "/bin/sh", }');
    const daemon = spawn(tsx, [bin], { env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => log().includes('svalld starts once it is fixed'), 30_000);
      expect(log()).toMatch(/invalid config .*config\.json: .*JSON/);
      fs.writeFileSync(config, JSON.stringify({ shell: '/bin/sh', port: 0 }));
      await waitFor(() => log().includes('svalld started'), 30_000);
      expect(daemon.exitCode).toBeNull();
      expect(log().match(/invalid config/g)).toHaveLength(1);
    } finally {
      daemon.kill('SIGTERM');
      if (daemon.exitCode === null) await once(daemon, 'exit');
    }
  }, 70_000);
});
