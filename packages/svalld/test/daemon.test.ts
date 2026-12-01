import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { emptyState } from '@svall/protocol';
import { codexInstalled } from '../src/agent-hooks.js';
import { codexPaths } from '../src/codex/install.js';
import { silentLogger } from '../src/log.js';
import { machineId } from '../src/machine.js';
import { readOrCreateToken, startDaemon, type Daemon } from '../src/main.js';
import { resolvePaths } from '../src/paths.js';
import { runtimeVersion } from '../src/runtime.js';
import { Tmux } from '../src/tmux/tmux.js';
import { cleanHomes, daemonStarts, hasTmux, makeHome, waitFor } from './helpers.js';

const runIf = hasTmux() ? describe : describe.skip;

// the machine id system.info answers over the daemon's socket
async function systemInfo(d: Daemon): Promise<{ machineId: string }> {
  const ws = new WebSocket(`ws://127.0.0.1:${d.port}`);
  try {
    await new Promise((r) => ws.once('open', r));
    const reply = new Promise<{ result: { machineId: string } }>((resolve) => {
      ws.on('message', (raw) => { const m = JSON.parse(raw.toString()) as { id?: number }; if (m.id === 1) resolve(m as never); });
    });
    ws.send(JSON.stringify({ token: d.token }));
    ws.send(JSON.stringify({ id: 1, method: 'system.info', params: {} }));
    return (await reply).result;
  } finally {
    ws.close();
  }
}

// a port the test holds stands in for the default, which a running fleet may hold
const defaults = vi.hoisted(() => ({ port: 0 }));
vi.mock('../src/profile.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/profile.js')>();
  return { ...actual, get DEFAULT_PORT() { return defaults.port; } };
});

runIf('startDaemon', () => {
  const homes: string[] = [];
  const { start, stopStarts } = daemonStarts(startDaemon);
  afterEach(async () => {
    await stopStarts();
    for (const h of homes.splice(0)) { const p = resolvePaths(h); await new Tmux(p.tmuxSock, p.tmuxConf).killServer(); }
    cleanHomes();
  });

  it('keeps the fleet home, its keys and its hook socket to this account, a home an earlier start left open included', async () => {
    const home = makeHome();
    homes.push(home);
    fs.chmodSync(home, 0o755);
    const d = await start({ home, port: 0, log: silentLogger });
    const p = resolvePaths(home);
    const mode = (f: string): number => fs.statSync(f).mode & 0o777;
    try {
      expect(mode(home)).toBe(0o700);
      for (const f of [p.token, p.mobileKey, p.vapid]) expect(mode(f), f).toBe(0o600);
      expect(fs.statSync(p.hooksSock).isSocket()).toBe(true);
      expect(mode(p.hooksSock)).toBe(0o600);
    } finally {
      await d.stop();
    }
  });

  it('writes the codex hooks when the private fleet starts, and no other fleet does', async () => {
    const codex = codexPaths();
    fs.mkdirSync(codex.dir, { recursive: true });
    const other = makeHome();
    homes.push(other);
    await (await start({ home: other, port: 0, log: silentLogger })).stop();
    expect(fs.existsSync(codex.hooks)).toBe(false);

    const home = path.join(os.homedir(), '.svall');
    fs.mkdirSync(home, { recursive: true });
    homes.push(home);
    await (await start({ home, port: 0, log: silentLogger })).stop();
    const written = JSON.parse(fs.readFileSync(codex.hooks, 'utf8'));
    expect(codexInstalled(written, resolvePaths(home).hookScript)).toBe(true);
    expect(written.hooks.Stop[0].hooks[0].command).toContain(resolvePaths(home).hookScript);
  });

  it('says once in its log that a config.json linked back to the file its split moved aside is not read', async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    const dotfile = path.join(makeHome(), 'svall.json');
    fs.writeFileSync(dotfile, JSON.stringify({ shell: '/bin/sh' }));
    fs.symlinkSync(dotfile, p.legacyConfig);
    await (await start({ home, port: 0, log: silentLogger })).stop();
    // `stow -R` or `home-manager switch` puts the link back
    fs.symlinkSync(dotfile, p.legacyConfig);
    const logged: string[] = [];
    await (await start({ home, port: 0, log: { info: (m) => logged.push(m), error: (m) => logged.push(m) } })).stop();
    expect(logged.filter((l) => l.startsWith(`${p.legacyConfig} is not read`))).toHaveLength(1);
  });

  it('starts again on its split after a downgrade wrote config.json beside it, saying where that file went', async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    // a fleet as the release before this one left it: state schema 8 and one config.json
    fs.writeFileSync(p.state, JSON.stringify({ ...emptyState(), version: 8 }));
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ shell: '/bin/sh', mainAgent: 'codex' }));
    await (await start({ home, port: 0, log: silentLogger })).stop();
    const fleet = fs.readFileSync(p.fleetConfig, 'utf8');

    // the older release reads its kept state back, and its setup writes a config.json of its own
    const kept = fs.readdirSync(home).find((f) => f.startsWith('state.json.v8-'))!;
    fs.copyFileSync(path.join(home, kept), p.state);
    fs.writeFileSync(p.legacyConfig, JSON.stringify({ mainAgent: 'claude' }));

    const logged: string[] = [];
    const again = await start({ home, port: 0, log: { info: (m) => logged.push(m), error: (m) => logged.push(m) } });
    try {
      expect(again.store.state.version).toBe(12);
      expect(fs.readFileSync(p.fleetConfig, 'utf8')).toBe(fleet);
      expect(JSON.parse(fleet).mainAgent).toBe('codex');
      expect(fs.existsSync(p.legacyConfig)).toBe(false);
      const aside = fs.readdirSync(home).filter((f) => f.startsWith('config.json.unread-'));
      expect(aside).toHaveLength(1);
      expect(logged.filter((l) => l.startsWith(`${p.legacyConfig} moved to ${path.join(home, aside[0])} unread`))).toHaveLength(1);
    } finally {
      await again.stop();
    }
  });

  it('has the fleet on disk by the time its port file goes', async () => {
    const home = makeHome();
    homes.push(home);
    const paths = resolvePaths(home);
    const d = await start({ home, port: 0, log: silentLogger });
    d.fleet.setDormancy(7);
    let onDisk: number | undefined;
    const rm = fs.rmSync.bind(fs);
    const spy = vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => {
      if (p === paths.port) onDisk = JSON.parse(fs.readFileSync(paths.state, 'utf8')).dormantAfterHours;
      rm(p, o);
    });
    try { await d.stop(); } finally { spy.mockRestore(); }
    expect(onDisk).toBe(7);
  });

  it('returns from a second stop only once the first has the fleet on disk', async () => {
    const home = makeHome();
    homes.push(home);
    const paths = resolvePaths(home);
    const d = await start({ home, port: 0, log: silentLogger });
    d.fleet.setDormancy(7);
    const first = d.stop();
    await d.stop();
    expect(JSON.parse(fs.readFileSync(paths.state, 'utf8')).dormantAfterHours).toBe(7);
    expect(fs.existsSync(paths.port)).toBe(false);
    await first;
  });

  it('writes the version it runs as and its pid, which a launch refresh compares with the app\'s', async () => {
    const home = makeHome();
    homes.push(home);
    await (await start({ home, port: 0, log: silentLogger })).stop();
    expect(fs.readFileSync(path.join(home, 'version'), 'utf8')).toBe(`${runtimeVersion()}\n${process.pid}\n`);
  });

  it('writes no codex hooks when the private fleet starts with Codex turned off in setup', async () => {
    const codex = codexPaths();
    fs.rmSync(codex.hooks, { force: true });
    fs.mkdirSync(codex.dir, { recursive: true });
    const home = path.join(os.homedir(), '.svall');
    fs.mkdirSync(home, { recursive: true });
    homes.push(home);
    fs.writeFileSync(path.join(home, 'node.json'), JSON.stringify({ integrations: ['claude'] }));
    await (await start({ home, port: 0, log: silentLogger })).stop();
    expect(fs.existsSync(codex.hooks)).toBe(false);
  });

  it('gives a fleet with no main agent of its own the private fleet\'s, and keeps one it has', async () => {
    const privateConfig = path.join(os.homedir(), '.svall', 'fleet.json');
    fs.mkdirSync(path.dirname(privateConfig), { recursive: true });
    const before = fs.existsSync(privateConfig) ? fs.readFileSync(privateConfig, 'utf8') : undefined;
    fs.writeFileSync(privateConfig, JSON.stringify({ id: crypto.randomUUID(), mainAgent: 'codex' }));
    try {
      const home = makeHome();
      homes.push(home);
      const d = await start({ home, port: 0, log: silentLogger });
      expect(d.store.state.mainAgent).toBe('codex');
      await d.stop();
      const own = resolvePaths(home).fleetConfig;
      fs.writeFileSync(own, JSON.stringify({ ...JSON.parse(fs.readFileSync(own, 'utf8')), mainAgent: 'claude' }));
      const again = await start({ home, port: 0, log: silentLogger });
      expect(again.store.state.mainAgent).toBe('claude');
      await again.stop();
    } finally {
      if (before === undefined) fs.rmSync(privateConfig); else fs.writeFileSync(privateConfig, before);
    }
  });

  it('survives a daemon restart, then a tmux restart', async () => {
    const home = makeHome();
    homes.push(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh' }));
    const paths = resolvePaths(home);

    fs.mkdirSync(path.dirname(paths.hookScript), { recursive: true });
    fs.writeFileSync(paths.hookScript, '// stale\n');

    const d1 = await start({ home, port: 0, log: silentLogger });
    // a start refreshes the hook scripts, so an install that only pulled still speaks the reply protocol
    expect(fs.readFileSync(paths.hookScript, 'utf8')).toContain('additionalContext');
    expect(fs.readFileSync(paths.port, 'utf8')).toBe(String(d1.port));
    expect(fs.readFileSync(paths.token, 'utf8')).toHaveLength(48);
    expect(fs.existsSync(paths.tmuxConf)).toBe(true);
    // the app attaches with the tmux the daemon runs, not one it finds on its own
    expect(fs.readFileSync(path.join(home, 'tmux-binary'), 'utf8')).toBe(new Tmux(paths.tmuxSock, paths.tmuxConf).binary);
    const island = d1.fleet.createIsland({ name: 'x' });
    const c = await d1.fleet.createRobot({ islandId: island.id, cwd: '/tmp' });
    await d1.fleet.run(c.id, 'echo persist-me', true);
    await waitFor(async () => (await d1.fleet.readScreen(c.id, 20)).includes('persist-me'));
    await d1.stop();
    expect(fs.existsSync(paths.port)).toBe(false);

    const d2 = await start({ home, port: 0, log: silentLogger });
    expect(d2.token).toBe(d1.token);
    const again = d2.store.state.robots[c.id];
    expect(again.tmux).toEqual(c.tmux);
    expect(await d2.fleet.readScreen(c.id, 20)).toContain('persist-me');
    await d2.fleet.onSocketEvent({ hook: { robotId: c.id, backend: 'claude', name: 'SessionStart', sessionId: '9d1e4c2a-7b3f-4a6e-8c5d-2f1a0b9c8d7e', transcriptPath: '/nope' } });
    // at rest past the idle limit, so the start leaves it for a revive
    d2.store.update((s) => { s.robots[c.id].agent!.lastActivityAt = 0; });
    await d2.stop();

    await new Tmux(paths.tmuxSock, paths.tmuxConf).killServer();
    const d3 = await start({ home, port: 0, log: silentLogger });
    const dormant = d3.store.state.robots[c.id];
    expect(dormant.tmux).toBeUndefined();
    expect(dormant.revive).toEqual({ command: 'claude --resume 9d1e4c2a-7b3f-4a6e-8c5d-2f1a0b9c8d7e' });
    d3.store.update((s) => { s.robots[c.id].revive = { command: 'echo back' }; });
    await d3.fleet.reviveRobot(c.id);
    await waitFor(async () => (await d3.fleet.readScreen(c.id, 20)).includes('back'));
    await d3.stop();
  });

  it('resumes at its start an agent a tmux restart ended at rest inside the idle limit', async () => {
    const home = makeHome();
    homes.push(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh' }));
    const paths = resolvePaths(home);
    const sessionId = '9d1e4c2a-7b3f-4a6e-8c5d-2f1a0b9c8d7e';
    const transcriptPath = path.join(home, `${sessionId}.jsonl`);
    fs.writeFileSync(transcriptPath, '');
    const d1 = await start({ home, port: 0, log: silentLogger });
    const c = await d1.fleet.createRobot({ islandId: d1.fleet.createIsland({ name: 'x' }).id, cwd: '/tmp' });
    await d1.fleet.onSocketEvent({ hook: { robotId: c.id, backend: 'claude', name: 'SessionStart', sessionId, transcriptPath } });
    await d1.stop();
    await new Tmux(paths.tmuxSock, paths.tmuxConf).killServer();
    const d2 = await start({ home, port: 0, log: silentLogger });
    // the screen with its wrapped lines joined: a prompt that holds a long machine name wraps the resume
    const tmux = new Tmux(paths.tmuxSock, paths.tmuxConf);
    await waitFor(async () => { const pane = d2.store.state.robots[c.id].tmux?.paneId; return !!pane && (await tmux.run('capture-pane', '-p', '-J', '-t', pane)).includes(`--resume ${sessionId}`); });
    await d2.stop();
  });

  it('rejects when the port is taken and leaves nothing running', async () => {
    const home = makeHome();
    homes.push(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh' }));
    const paths = resolvePaths(home);
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const port = (blocker.address() as net.AddressInfo).port;
    try {
      await expect(start({ home, port, host: '127.0.0.1', log: silentLogger })).rejects.toThrow(`EADDRINUSE: address already in use 127.0.0.1:${port}`);
      expect(fs.existsSync(paths.hooksSock)).toBe(false);
      expect(fs.existsSync(paths.port)).toBe(false);
      await waitFor(async () => (await new Tmux(paths.tmuxSock, paths.tmuxConf).run('list-clients')).trim() === '');
    } finally {
      await new Promise((r) => blocker.close(r));
    }
  });

  it('listens on the default port while it is free, and on a free one while another process holds it', async () => {
    const home = makeHome();
    homes.push(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh' }));
    const paths = resolvePaths(home);
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    defaults.port = (blocker.address() as net.AddressInfo).port;
    try {
      const d = await start({ home, log: silentLogger });
      expect(d.port).not.toBe(defaults.port);
      expect(fs.readFileSync(paths.port, 'utf8')).toBe(String(d.port));
      await d.stop();
      await new Promise((r) => blocker.close(r));
      const again = await start({ home, log: silentLogger });
      expect(again.port).toBe(defaults.port);
      await again.stop();
    } finally {
      defaults.port = 0;
      if (blocker.listening) await new Promise((r) => blocker.close(r));
    }
  });

  it('keeps the first daemon receiving hooks when a second start is refused', async () => {
    const home = makeHome();
    homes.push(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh' }));
    const paths = resolvePaths(home);
    const first = await start({ home, port: 0, log: silentLogger });
    try {
      await expect(start({ home, port: first.port, host: '127.0.0.1', log: silentLogger })).rejects.toThrow(/already running/);
      expect(fs.existsSync(paths.hooksSock)).toBe(true);
      const c = await first.fleet.createRobot({ islandId: first.fleet.createIsland({ name: 'x' }).id, cwd: '/tmp' });
      await new Promise<void>((resolve, reject) => {
        const socket = net.createConnection(paths.hooksSock);
        socket.once('error', reject);
        socket.once('connect', () => {
          socket.end(JSON.stringify({ robotId: c.id, backend: 'codex', hook: {
            hook_event_name: 'SessionStart', session_id: '9d1e4c2a-7b3f-4a6e-8c5d-2f1a0b9c8d7e',
          } }) + '\n', resolve);
        });
      });
      await waitFor(() => first.fleet.robot(c.id).agent?.kind === 'codex');
    } finally {
      await first.stop();
    }
  });

  // a key learned while the link was up opens nothing once the link has been turned off; the log never names the login
  it('turns the phone key over on a mobile off, shutting out the old key and letting in the one in mobile-key', async () => {
    const home = makeHome();
    homes.push(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh', mobile: { logins: ['me@example.com'] } }));
    const paths = resolvePaths(home);
    const logged: string[] = [];
    const d = await start({ home, port: 0, log: { info: (m) => logged.push(m), error: (m) => logged.push(m) } });
    const sockets: WebSocket[] = [];
    const pass = fs.readFileSync(paths.mobilePass, 'utf8').trim();
    const open = (key?: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${d.port}/${key ?? ''}`, key ? { headers: { 'Tailscale-User-Login': 'me@example.com', cookie: `svall-pass=${pass}` } } : {});
      sockets.push(ws);
      return ws;
    };
    const reply = (ws: WebSocket, id: number) => new Promise<unknown>((resolve, reject) => {
      ws.on('message', (raw) => { const m = JSON.parse(raw.toString()) as { id?: number }; if (m.id === id) resolve(m); });
      ws.once('close', (code) => reject(new Error(`closed ${code}`)));
    });
    try {
      const old = fs.readFileSync(paths.mobileKey, 'utf8').trim();
      expect(await reply(open(old), 0)).toMatchObject({ result: { ok: true } });
      const app = open();
      await new Promise((r) => app.once('open', r));
      const admitted = reply(app, 0);
      app.send(JSON.stringify({ token: d.token }));
      await admitted;
      const answered = reply(app, 1);
      app.send(JSON.stringify({ id: 1, method: 'mobile.set', params: { enabled: false } }));
      await answered;
      const fresh = fs.readFileSync(paths.mobileKey, 'utf8').trim();
      expect(fresh).not.toBe(old);
      const stale = open(old);
      await new Promise((r) => stale.once('open', r));
      const refused = reply(stale, 1);
      stale.send(JSON.stringify({ id: 1, method: 'state.get', params: {} }));
      await expect(refused).rejects.toThrow('closed 4401');
      expect(await reply(open(fresh), 0)).toMatchObject({ result: { ok: true } });
      expect(logged).toContain('api: phone socket');
      expect(logged.join('\n')).not.toContain('me@example.com');
    } finally {
      for (const s of sockets) s.close();
      await d.stop();
    }
  });

  it('keeps every fleet\'s keys and the Claude login out of Files, one made after the start and never set up among them', async () => {
    const home = path.join(os.homedir(), '.svall-files');
    fs.mkdirSync(home, { recursive: true });
    homes.push(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ shell: '/bin/sh' }));
    fs.writeFileSync(path.join(home, '.env'), 'ANTHROPIC_API_KEY=secret');
    fs.writeFileSync(path.join(home, 'worker.json'), '{"token":"secret"}');
    fs.writeFileSync(path.join(home, 'workers.json'), '{"m":{"token":"secret"}}');
    fs.mkdirSync(path.join(home, 'journal/home'), { recursive: true });
    fs.writeFileSync(path.join(home, 'journal/home/hm_abcdefghij.ndjson'), '{"phase":"staged","at":1}\n');
    fs.mkdirSync(path.join(home, 'adopt-hm_abcdefghij/incoming'), { recursive: true });
    fs.writeFileSync(path.join(home, 'adopt-hm_abcdefghij/incoming/fleet.json'), '{}');
    const claudeDir = path.join(os.homedir(), '.claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, '.credentials.json'), '{"secret":1}');
    fs.writeFileSync(path.join(claudeDir, 'CLAUDE.md'), '# me\n');
    const d = await start({ home, port: 0, log: silentLogger });
    const later = path.join(os.homedir(), '.svall-later');
    fs.mkdirSync(later, { recursive: true });
    fs.writeFileSync(path.join(later, 'token'), 'secret');
    fs.mkdirSync(path.join(later, 'journal/home'), { recursive: true });
    fs.writeFileSync(path.join(later, 'journal/home/hm_abcdefghij.ndjson'), '{"phase":"staged","at":1}\n');
    const ws = new WebSocket(`ws://127.0.0.1:${d.port}`);
    let next = 1;
    const call = (method: string, params: unknown) => new Promise<{ result?: unknown; error?: { code: string } }>((resolve) => {
      const id = next++;
      const take = (raw: WebSocket.RawData) => { const m = JSON.parse(raw.toString()) as { id?: number }; if (m.id === id) { ws.off('message', take); resolve(m as never); } };
      ws.on('message', take);
      ws.send(JSON.stringify({ id, method, params }));
    });
    try {
      await new Promise((r) => ws.once('open', r));
      ws.send(JSON.stringify({ token: d.token }));
      const c = await d.fleet.createRobot({ islandId: d.fleet.createIsland({ name: 'x' }).id, cwd: os.homedir() });
      for (const p of [
        '.svall-files/token', '.svall-files/mobile-key', '.svall-files/vapid.json', '.svall-files/.env', '.svall-files/worker.json', '.svall-files/workers.json', '.svall-later/token',
        '.svall-files/journal/home/hm_abcdefghij.ndjson', '.svall-files/adopt-hm_abcdefghij/incoming/fleet.json', '.svall-later/journal/home/hm_abcdefghij.ndjson',
      ]) {
        expect(await call('fs.read', { id: c.id, path: p })).toMatchObject({ error: { code: 'invalid' } });
      }
      for (const p of ['.svall-files/fleet.json', '.svall-files/node.json']) {
        expect(await call('fs.read', { id: c.id, path: p })).toMatchObject({ result: { text: expect.any(String) } });
      }
      expect(await call('fs.read', { id: `r:${claudeDir}`, path: '.credentials.json' })).toMatchObject({ error: { code: 'invalid' } });
      expect(await call('fs.read', { id: `r:${claudeDir}`, path: 'CLAUDE.md' })).toMatchObject({ result: { text: '# me\n' } });
    } finally {
      ws.close();
      await d.stop();
    }
  });

  it('on a real first start lists where a robot can start, opens fleet.json alone through its root, and refuses a typed path that is no folder', async () => {
    const home = makeHome();
    homes.push(home);
    const d = await start({ home, port: 0, log: silentLogger });
    let running = d;
    const paths = resolvePaths(home);
    const ws = new WebSocket(`ws://127.0.0.1:${d.port}`);
    let next = 1;
    const call = <R = unknown>(method: string, params: unknown) => new Promise<{ result: R; error?: { code: string; message: string } }>((resolve) => {
      const id = next++;
      const take = (raw: WebSocket.RawData) => { const m = JSON.parse(raw.toString()) as { id?: number }; if (m.id === id) { ws.off('message', take); resolve(m as never); } };
      ws.on('message', take);
      ws.send(JSON.stringify({ id, method, params }));
    });
    try {
      await new Promise((r) => ws.once('open', r));
      ws.send(JSON.stringify({ token: d.token }));
      const island = d.fleet.createIsland({ name: 'x' });
      const c = await d.fleet.createRobot({ islandId: island.id, cwd: fs.realpathSync(makeHome()) });
      await d.store.flush();
      const listed = await call<{ machine: string; folders: { path: string }[]; defaults: { cwd: string } }>('workspace.clones', {});
      expect(listed.result.machine).toBe(machineId());
      expect(listed.result.folders.map((f) => f.path)).toEqual(expect.arrayContaining([c.cwd, listed.result.defaults.cwd]));

      const { result: config } = await call<{ rootId: string; path: string }>('fleet.config', {});
      expect(config).toEqual({ rootId: `r:${home}`, path: 'fleet.json' });
      const read = await call<{ text: string; mtimeMs: number; root: string }>('fs.read', { id: config.rootId, path: config.path });
      expect(JSON.parse(read.result.text)).toMatchObject({ id: expect.any(String) });
      expect(fs.existsSync(paths.state)).toBe(true);
      const unknownRoot = { error: { code: 'not_found', message: `no robot ${config.rootId}` } };
      expect(await call('fs.read', { id: config.rootId, path: 'state.json' })).toMatchObject(unknownRoot);
      expect(await call('fs.read', { id: config.rootId, path: paths.state })).toMatchObject(unknownRoot);
      expect(await call('fs.list', { id: config.rootId, path: '' })).toMatchObject(unknownRoot);
      expect(await call('fs.write', { id: config.rootId, path: config.path, text: '{ nope', mtimeMs: read.result.mtimeMs, root: read.result.root })).toMatchObject({ error: { code: 'invalid' } });
      expect(fs.readFileSync(paths.fleetConfig, 'utf8')).toBe(read.result.text);
      const text = `${JSON.stringify({ ...JSON.parse(read.result.text), defaultCwd: os.tmpdir() }, null, 2)}\n`;
      expect(await call('fs.write', { id: config.rootId, path: config.path, text, mtimeMs: read.result.mtimeMs, root: read.result.root })).toMatchObject({ result: { mtimeMs: expect.any(Number) } });

      // a link to a key is refused as the key is, by what this start handed the root
      const aside = `${paths.fleetConfig}.aside`;
      fs.renameSync(paths.fleetConfig, aside);
      fs.symlinkSync(paths.token, paths.fleetConfig);
      expect(await call('fs.read', { id: config.rootId, path: config.path })).toMatchObject({ error: { code: 'invalid' } });
      fs.rmSync(paths.fleetConfig);
      fs.renameSync(aside, paths.fleetConfig);

      const robots = Object.keys(d.store.state.robots).length;
      for (const [cwd, kind] of [[path.join(home, 'no-such'), 'missing'], [paths.fleetConfig, 'file'], [path.join(paths.fleetConfig, 'under'), 'missing'], ['relative/path']]) {
        expect(await call('robot.create', { islandId: island.id, cwd })).toMatchObject({ error: { code: 'not_a_folder', ...(kind && { data: { kind } }) } });
      }
      expect(Object.keys(d.store.state.robots)).toHaveLength(robots);

      // what the editor saved is what the next start runs on
      ws.close();
      await d.stop();
      running = await start({ home, port: 0, log: silentLogger });
      expect(running.store.state.defaultCwd).toBe(os.tmpdir());
    } finally {
      ws.close();
      await running.stop();
    }
  });

  it('refuses to start with an install hint when tmux is not on PATH', async () => {
    const home = makeHome();
    const saved = process.env.PATH;
    process.env.PATH = home;
    try {
      await expect(start({ home, port: 0, log: silentLogger })).rejects.toThrow(/tmux not found.*brew install tmux/);
    } finally {
      process.env.PATH = saved;
    }
  });

  it('starts a home an older release left, owner.json naming another machine and a handover journal open, and runs its robots', async () => {
    const home = makeHome();
    homes.push(home);
    const p = resolvePaths(home);
    const fleetId = crypto.randomUUID();
    const other = crypto.randomUUID();
    fs.writeFileSync(p.fleetConfig, JSON.stringify({ id: fleetId, gatewayMachineId: crypto.randomUUID(), handover: { enabled: true } }));
    fs.writeFileSync(p.nodeConfig, JSON.stringify({ shell: '/bin/sh' }));
    fs.writeFileSync(path.join(home, 'owner.json'), JSON.stringify({ fleetId, generation: 2, ownerMachineId: other }));
    fs.mkdirSync(path.join(home, 'controller'));
    fs.writeFileSync(path.join(home, 'controller', 'route.json'), JSON.stringify({ ownerMachineId: other, generation: 2, at: '2026-10-01T00:00:00.000Z' }));
    fs.mkdirSync(path.join(home, 'handover'));
    fs.writeFileSync(path.join(home, 'handover', 'journal.json'), JSON.stringify({ role: 'source', transactionId: 'tx-1', phase: 'frozen' }));
    const state = emptyState();
    state.islands.i_1 = { id: 'i_1', name: 'a', description: '', instructions: '', context: [], position: { x: 0, y: 0 }, size: { w: 6, h: 4 }, seed: 1 };
    state.robots.c_old001 = {
      id: 'c_old001', islandId: 'i_1', cell: { x: 1, y: 1 }, name: 'ada', portrait: 'owl', note: '', instructions: '', cwd: '/tmp', context: [],
      shell: { lastOutputAt: 0 }, unread: false, revive: { command: 'echo back-from-an-older-release', interrupted: true },
    };
    fs.writeFileSync(p.state, JSON.stringify(state));
    const d = await start({ home, port: 0, log: silentLogger });
    expect((await systemInfo(d)).machineId).toBe(machineId());
    await waitFor(async () => !!d.store.state.robots.c_old001.tmux && (await d.fleet.readScreen('c_old001', 20)).includes('back-from-an-older-release'));
    await d.stop();
  });
});

runIf('the machine id a daemon runs as', () => {
  const homes: string[] = [];
  afterEach(async () => {
    delete process.env.SVALL_CONFIG_DIR;
    for (const h of homes.splice(0)) { const p = resolvePaths(h); await new Tmux(p.tmuxSock, p.tmuxConf).killServer(); }
    cleanHomes();
  });

  // a ~/.config whose machine id can be neither read nor made, and what the log says to do about it
  function brokenConfig(how: 'read-only' | 'a file' | 'holding a corrupt machine.json'): string {
    const config = path.join(makeHome(), '.config');
    process.env.SVALL_CONFIG_DIR = path.join(config, 'svall');
    if (how === 'read-only') { fs.mkdirSync(config, { mode: 0o555 }); return `sudo chown -R $USER ${config}`; }
    if (how === 'a file') { fs.writeFileSync(config, ''); return 'move it aside'; }
    fs.mkdirSync(path.join(config, 'svall'), { recursive: true });
    fs.writeFileSync(path.join(config, 'svall', 'machine.json'), '{"id":');
    return 'invalid machine file';
  }

  // the lines a start logs, and a logger that keeps them
  const logged = () => {
    const lines: string[] = [];
    return { lines, log: { info: (line: string) => { lines.push(line); }, error: (line: string) => { lines.push(line); } } };
  };

  it.each(['read-only', 'a file'] as const)('starts a home with no worker and ~/.config %s, saying how to fix it', async (how) => {
    const says = brokenConfig(how);
    const home = makeHome();
    homes.push(home);
    const { lines, log } = logged();
    const d = await startDaemon({ home, port: 0, log });
    try {
      expect(d.store.state.islands.home.kind).toBe('home');
    } finally {
      await d.stop();
    }
    expect(lines.filter((l) => l.includes(says))).toHaveLength(1);
  });

  it('does not start a home whose machine.json does not parse while machines.json lists a worker, and says to restore it', async () => {
    brokenConfig('holding a corrupt machine.json');
    const dir = process.env.SVALL_CONFIG_DIR!;
    const vault = { name: 'vault', ssh: 'vault', platform: 'linux', arch: 'x64', home: '/home/ada', svallBase: '/home/ada/.svall' };
    fs.writeFileSync(path.join(dir, 'machines.json'), JSON.stringify({ machines: { [crypto.randomUUID()]: vault } }));
    const home = makeHome();
    homes.push(home);
    await expect(startDaemon({ home, port: 0, log: silentLogger, hardware: () => 'b' }))
      .rejects.toThrow('restore it from backup: each worker knows this Mac by the id in it, and with a new id every worker needs svall host add <name> again');
    expect(fs.readFileSync(path.join(dir, 'machine.json'), 'utf8')).toBe('{"id":');
  });

  it('starts a home with no worker whose machine.json cannot be read, as a fresh id it names', async () => {
    brokenConfig('holding a corrupt machine.json');
    // `svall host list` writes this Mac's own record, which is no worker
    const mac = { name: 'mac', platform: 'darwin', arch: 'arm64', home: '/Users/ada', svallBase: '/Users/ada/.svall' };
    fs.writeFileSync(path.join(process.env.SVALL_CONFIG_DIR!, 'machines.json'), JSON.stringify({ machines: { [crypto.randomUUID()]: mac } }));
    const home = makeHome();
    homes.push(home);
    const { lines, log } = logged();
    const d = await startDaemon({ home, port: 0, log });
    try {
      const id = (await systemInfo(d)).machineId;
      expect(lines).toContainEqual(expect.stringContaining('delete the file to mint a new machine id, or restore it from backup'));
      expect(lines).toContainEqual(expect.stringContaining(`no worker knows this Mac, so it runs as ${id}`));
    } finally {
      await d.stop();
    }
  });

  it('binds a machine.json made on other hardware to this machine and keeps its id', async () => {
    const dir = path.join(makeHome(), 'svall');
    process.env.SVALL_CONFIG_DIR = dir;
    fs.mkdirSync(dir);
    const machineJson = path.join(dir, 'machine.json');
    const id = crypto.randomUUID();
    fs.writeFileSync(machineJson, JSON.stringify({ id, hardwareId: 'a' }));
    const home = makeHome();
    homes.push(home);
    const { lines, log } = logged();
    const d = await startDaemon({ home, port: 0, log, hardware: () => 'b' });
    try {
      expect((await systemInfo(d)).machineId).toBe(id);
      expect(JSON.parse(fs.readFileSync(machineJson, 'utf8'))).toEqual({ id, hardwareId: 'b' });
      expect(lines).toContainEqual(`${machineJson} was made on hardware a, and this machine is b; the file is this machine's from now on`);
    } finally {
      await d.stop();
    }
  });
});

describe('readOrCreateToken', () => {
  afterEach(cleanHomes);

  it('regenerates an empty or whitespace-only token file', () => {
    const file = path.join(makeHome(), 'token');
    fs.writeFileSync(file, '');
    const t = readOrCreateToken(file);
    expect(t).toHaveLength(48);
    expect(fs.readFileSync(file, 'utf8')).toBe(t);
    fs.writeFileSync(file, ' \n');
    expect(readOrCreateToken(file)).not.toBe(t);
    expect(readOrCreateToken(file)).toHaveLength(48);
  });
});
