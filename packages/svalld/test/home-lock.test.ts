import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoadSampler } from '../src/load/sampler.js';
import { silentLogger } from '../src/log.js';
import { startDaemon } from '../src/main.js';
import { resolvePaths } from '../src/paths.js';
import { Tmux } from '../src/tmux/tmux.js';
import { Workspace } from '../src/workspace/workspace.js';
import { cleanHomes, daemonStarts, hasTmux, makeHome, waitFor } from './helpers.js';

const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, '../../..');
const runIf = hasTmux() ? describe : describe.skip;

runIf('one daemon per home', () => {
  const homes: string[] = [];
  const { start, stopStarts } = daemonStarts(startDaemon);
  afterEach(async () => {
    vi.restoreAllMocks();
    await stopStarts();
    for (const h of homes.splice(0)) { const p = resolvePaths(h); await new Tmux(p.tmuxSock, p.tmuxConf).killServer(); }
    cleanHomes();
  });

  function fleetHome(): string {
    const home = makeHome();
    homes.push(home);
    // port 0: a start that got as far as the api must never reach for the real fleet's port
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh', port: 0 }));
    return home;
  }

  it('refuses a second daemon before it touches the state, the hooks, tmux.conf or the tmux server', async () => {
    const home = fleetHome();
    const paths = resolvePaths(home);
    const first = await start({ home, port: 0, log: silentLogger });
    try {
      // what a second start would rewrite, or move aside, if it got that far
      fs.writeFileSync(paths.tmuxConf, '# the running one\n');
      fs.writeFileSync(paths.hookScript, '// the running one\n');
      fs.writeFileSync(paths.state, '{not json');
      const running = first.fleet['deps'].tmux;
      const asked: string[][] = [];
      const run = Tmux.prototype.run;
      vi.spyOn(Tmux.prototype, 'run').mockImplementation(function (this: Tmux, ...args: string[]) {
        if (this !== running) asked.push(args);
        return run.apply(this, args);
      });

      await expect(start({ home, port: 0, log: silentLogger })).rejects.toThrow(/svalld is already running for/);
      expect(fs.readFileSync(paths.tmuxConf, 'utf8')).toBe('# the running one\n');
      expect(fs.readFileSync(paths.hookScript, 'utf8')).toBe('// the running one\n');
      expect(fs.readdirSync(home).filter((f) => f.startsWith('state.json.broken-'))).toEqual([]);
      expect(asked).toEqual([]);
    } finally {
      await first.stop();
    }
    // the lock goes with the daemon that held it
    await (await start({ home, port: 0, log: silentLogger })).stop();
  });

  it('stops the rest, logs why and lets the home go when one part fails to stop', async () => {
    const home = fleetHome();
    const paths = resolvePaths(home);
    const errors: string[] = [];
    const d = await start({ home, port: 0, log: { info() {}, error: (m) => { errors.push(m); } } });
    const stopped = vi.spyOn(d.fleet, 'stop');
    vi.spyOn(LoadSampler.prototype, 'stop').mockImplementationOnce(() => { throw new Error('load boom'); });
    vi.spyOn(Workspace.prototype, 'close').mockImplementationOnce(() => { throw new Error('watch boom'); });
    await d.stop();
    expect(stopped).toHaveBeenCalled();
    expect(errors.filter((m) => m.startsWith('stop: ')).map((m) => m.split('\n')[0])).toEqual(['stop: Error: watch boom', 'stop: Error: load boom']);
    expect(fs.existsSync(paths.port)).toBe(false);
    await (await start({ home, port: 0, log: silentLogger })).stop();
  });

  it('refuses a start while another svalld runs for the home, and starts once that one is killed, its tmux server still up', async () => {
    const home = fleetHome();
    const paths = resolvePaths(home);
    // one process, so the kill below is a kill -9 of the daemon itself
    const holder = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'packages/svalld/src/bin.ts')], { cwd: root, env: { ...process.env, SVALL_HOME: home }, stdio: 'ignore' });
    try {
      await waitFor(() => fs.existsSync(paths.port), 30_000);
      await expect(start({ home, port: 0, log: silentLogger })).rejects.toThrow(/svalld is already running for/);
      holder.kill('SIGKILL');
      await new Promise((r) => holder.once('exit', r));
      // the tmux server it started outlives it, and holds nothing of its lock
      expect(await new Tmux(paths.tmuxSock, paths.tmuxConf).listSessions()).not.toEqual([]);
      await (await start({ home, port: 0, log: silentLogger })).stop();
    } finally {
      if (holder.exitCode === null) holder.kill('SIGKILL');
    }
  }, 40_000);

  it('lets go of the lock when a start fails, and a stop run twice lets go once', async () => {
    const home = fleetHome();
    fs.writeFileSync(path.join(home, 'config.json'), '{not json');
    await expect(start({ home, port: 0, log: silentLogger })).rejects.toThrow(/JSON/);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh', port: 0 }));
    const daemon = await start({ home, port: 0, log: silentLogger });
    await daemon.stop();
    await expect(daemon.stop()).resolves.toBeUndefined();
  });

  it('starts in a home whose path is as long as its hook socket allows', async () => {
    // a unix socket path holds at most 104 bytes on macOS
    const base = fleetHome();
    const home = path.join(base, 'x'.repeat(104 - base.length - '/'.length - '/hooks.sock'.length));
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh', port: 0 }));
    homes.push(home);
    expect(resolvePaths(home).hooksSock).toHaveLength(104);
    await (await start({ home, port: 0, log: silentLogger })).stop();
  });

  it('leaves the running daemon\'s log as it was, unrotated and with nothing added, when svalld is started again for its home', async () => {
    const home = fleetHome();
    const paths = resolvePaths(home);
    const first = await start({ home, port: 0, log: silentLogger });
    const big = 6 * 1024 * 1024;
    fs.writeFileSync(paths.log, 'x'.repeat(big));
    try {
      const r = await exec(path.join(root, 'node_modules/.bin/tsx'), [path.join(root, 'packages/svalld/src/bin.ts')], { env: { ...process.env, SVALL_HOME: home }, timeout: 30_000 })
        .then(() => 0, (e: { code: number }) => e.code);
      expect(r).toBe(1);
      expect(fs.existsSync(`${paths.log}.1`)).toBe(false);
      expect(fs.readFileSync(paths.log, 'utf8')).toBe('x'.repeat(big));
    } finally {
      await first.stop();
    }
  }, 40_000);
});
