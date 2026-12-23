import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { cleanHomes, makeHome } from '@svall/svalld/test-helpers';
import { PROTOCOL_VERSION } from '@svall/protocol';
import { installOpencodePlugin, opencodePaths } from '@svall/svalld/opencode/install';
import { resolvePaths } from '@svall/svalld/paths';
import { LAUNCHD_LABEL } from '@svall/svalld/profile';
import { daemonRuns } from '../src/commands/setup.js';
import { setupCommand } from '../src/definitions/setup.js';
import { companionArchive } from './controller/archive.js';

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tsx = path.join(root, 'node_modules/.bin/tsx');
const main = path.join(root, 'packages/cli/src/main.ts');
// isolate.ts's gh, launchctl and tailscale doubles, for a PATH a test builds without the agent CLIs
const DOUBLES = process.env.SVALL_TEST_BIN!;

describe('the probe after a Linux upgrade', () => {
  const daemon = (release: string) => () => Promise.resolve({ call: () => Promise.resolve({ release }), close: () => undefined });

  it('passes only a daemon that reports the release just installed', async () => {
    expect(await daemonRuns('1.2.4', daemon('1.2.4'), 0)).toBe(true);
    // the old daemon still answering is the upgrade that never restarted
    expect(await daemonRuns('1.2.4', daemon('1.2.3'), 300)).toBe(false);
  });

  it('keeps asking a daemon that is not up yet', async () => {
    let tries = 0;
    const late = () => (++tries < 3 ? Promise.reject(new Error('ECONNREFUSED')) : daemon('1.2.4')());
    expect(await daemonRuns('1.2.4', late, 5000, 10)).toBe(true);
  });
});

describe('svall setup on Linux', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); process.exitCode = 0; cleanHomes(); });

  it('looks for claude on the PATH the units run with, which holds ~/.local/bin where an ssh login may not', async () => {
    const home = makeHome();
    vi.stubEnv('HOME', home);
    fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.local', 'bin', 'claude'), '#!/bin/sh\necho "2.1.300 (Claude Code)"\n', { mode: 0o755 });
    vi.stubEnv('PATH', '/usr/bin:/bin');
    vi.stubEnv('SHELL', '/usr/bin/true');
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
    await setupCommand(() => ({ name: 'private', home: path.join(home, '.svall'), managed: true }), () => true, 'linux')
      .parseAsync(['--check'], { from: 'user' });
    // with no ~/.claude yet, only a claude found makes setup write its hooks
    expect(JSON.parse(out.join('')).warnings).toContain('! hooks  missing or out of date: run svall setup');
  });

  it('reports an OpenCode plugin setup would write, where the unit\'s XDG_CONFIG_HOME points', async () => {
    const home = makeHome();
    vi.stubEnv('HOME', home);
    vi.stubEnv('XDG_CONFIG_HOME', '');
    fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.local', 'bin', 'opencode'), '#!/bin/sh\necho "2.0.22"\n', { mode: 0o755 });
    const bin = makeHome();
    const config = path.join(home, 'dotfiles');
    fs.writeFileSync(path.join(bin, 'login-shell'), `#!/bin/sh\nexport XDG_CONFIG_HOME='${config}'\nexec /bin/sh -c "$2"\n`, { mode: 0o755 });
    vi.stubEnv('SHELL', path.join(bin, 'login-shell'));
    vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
    const check = async () => {
      const out: string[] = [];
      const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
      await setupCommand(() => ({ name: 'private', home: path.join(home, '.svall'), managed: true }), () => true, 'linux').parseAsync(['--check'], { from: 'user' });
      write.mockRestore();
      return JSON.parse(out.join('')).warnings as string[];
    };
    expect(await check()).toContain('! opencode plugin  missing or out of date: run svall setup');
    installOpencodePlugin(opencodePaths({ XDG_CONFIG_HOME: config }, home));
    expect(await check()).not.toContain('! opencode plugin  missing or out of date: run svall setup');
  });

  it('reports an OpenCode plugin that is out of date, and for a fleet that turned OpenCode off, the plugin setup would remove', async () => {
    const home = makeHome();
    vi.stubEnv('HOME', home);
    vi.stubEnv('XDG_CONFIG_HOME', '');
    vi.stubEnv('SHELL', '/usr/bin/true');
    vi.stubEnv('PATH', '/usr/bin:/bin');
    const opencode = opencodePaths({}, home);
    fs.mkdirSync(path.dirname(opencode.plugin), { recursive: true });
    fs.writeFileSync(opencode.plugin, '// an older build\'s plugin\n');
    const fleet = path.join(home, '.svall');
    const check = async () => {
      const out: string[] = [];
      const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
      await setupCommand(() => ({ name: 'private', home: fleet, managed: true }), () => true, 'linux').parseAsync(['--check'], { from: 'user' });
      write.mockRestore();
      return JSON.parse(out.join('')).warnings as string[];
    };
    expect(await check()).toContain('! opencode plugin  missing or out of date: run svall setup');
    fs.mkdirSync(fleet, { recursive: true });
    fs.writeFileSync(path.join(fleet, 'fleet.json'), JSON.stringify({ id: crypto.randomUUID() }));
    fs.writeFileSync(resolvePaths(fleet).nodeConfig, JSON.stringify({ agentsOff: ['opencode'] }));
    expect(await check()).toEqual(expect.arrayContaining([`! opencode plugin  turned off, and left in ${opencode.plugin}: run svall setup to remove it`]));
    expect(await check()).not.toContain('! opencode plugin  missing or out of date: run svall setup');
    fs.rmSync(opencode.plugin);
    expect((await check()).filter((w) => w.includes('opencode plugin'))).toEqual([]);
  });

  it('reports hooks left in the file of an agent the fleet turned off, and no missing ones once they are gone', async () => {
    const home = makeHome();
    vi.stubEnv('HOME', home);
    vi.stubEnv('CLAUDE_CONFIG_DIR', '');
    vi.stubEnv('CODEX_HOME', '');
    vi.stubEnv('SHELL', '/usr/bin/true');
    vi.stubEnv('PATH', '/usr/bin:/bin');
    const fleet = path.join(home, '.svall');
    const settings = path.join(home, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settings));
    fs.mkdirSync(fleet);
    fs.writeFileSync(path.join(fleet, 'fleet.json'), JSON.stringify({ id: crypto.randomUUID() }));
    fs.writeFileSync(resolvePaths(fleet).nodeConfig, JSON.stringify({ agentsOff: ['claude'] }));
    const check = async () => {
      const out: string[] = [];
      const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
      await setupCommand(() => ({ name: 'private', home: fleet, managed: true }), () => true, 'linux').parseAsync(['--check'], { from: 'user' });
      write.mockRestore();
      return (JSON.parse(out.join('')).warnings as string[]).filter((w) => w.startsWith('! hooks'));
    };
    fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `node '${resolvePaths(fleet).hookScript}' claude` }] }] } }));
    expect(await check()).toEqual(['! hooks  missing or out of date: run svall setup']);
    fs.writeFileSync(settings, '{}');
    expect(await check()).toEqual([]);
  });

  it('writes the hooks where the unit\'s CLAUDE_CONFIG_DIR and CODEX_HOME point, which only the login shell names', async () => {
    const home = makeHome();
    vi.stubEnv('HOME', home);
    const local = path.join(home, '.local', 'bin');
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, 'claude'), '#!/bin/sh\necho "2.1.300 (Claude Code)"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(local, 'codex'), '#!/bin/sh\necho "codex-cli 0.156.1"\n', { mode: 0o755 });
    const claudeDir = path.join(home, '.config', 'claude');
    const codexDir = path.join(home, '.config', 'codex');
    const bin = makeHome();
    fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\necho "tmux 3.5a"\n', { mode: 0o755 });
    // the account's profile sets both, and the ssh command setup runs in reads no profile
    fs.writeFileSync(path.join(bin, 'login-shell'), `#!/bin/sh\nexport CLAUDE_CONFIG_DIR='${claudeDir}' CODEX_HOME='${codexDir}'\nexec /bin/sh -c "$2"\n`, { mode: 0o755 });
    vi.stubEnv('SHELL', path.join(bin, 'login-shell'));
    vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await setupCommand(() => ({ name: 'private', home: path.join(home, '.svall'), managed: true }), () => true, 'linux')
      .parseAsync(['--no-launchctl'], { from: 'user' });
    expect(JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8')).hooks).toBeDefined();
    expect(JSON.parse(fs.readFileSync(path.join(codexDir, 'hooks.json'), 'utf8')).hooks).toBeDefined();
    expect(fs.existsSync(path.join(home, '.claude'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.codex'))).toBe(false);
    expect(fs.readFileSync(path.join(home, '.config', 'systemd', 'user', 'svall-svalld@private.service'), 'utf8'))
      .toContain(`Environment="CLAUDE_CONFIG_DIR=${claudeDir}"\nEnvironment="CODEX_HOME=${codexDir}"\n`);
  });

  it("puts the folder the login shell finds claude in, as nvm's, on the unit's PATH right after the runtime", async () => {
    const home = makeHome();
    vi.stubEnv('HOME', home);
    const nvm = path.join(home, '.nvm', 'versions', 'node', 'v22.11.0', 'bin');
    fs.mkdirSync(nvm, { recursive: true });
    fs.writeFileSync(path.join(nvm, 'claude'), '#!/bin/sh\necho "2.1.300 (Claude Code)"\n', { mode: 0o755 });
    const bin = makeHome();
    fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\necho "tmux 3.5a"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'login-shell'), `#!/bin/sh\nexport PATH='${nvm}':"$PATH"\nexec /bin/sh -c "$2"\n`, { mode: 0o755 });
    vi.stubEnv('SHELL', path.join(bin, 'login-shell'));
    vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await setupCommand(() => ({ name: 'private', home: path.join(home, '.svall'), managed: true }), () => true, 'linux')
      .parseAsync(['--no-launchctl'], { from: 'user' });
    const unit = fs.readFileSync(path.join(home, '.config', 'systemd', 'user', 'svall-svalld@private.service'), 'utf8');
    expect(/^Environment="PATH=(.*)"$/m.exec(unit)?.[1].split(':')[1]).toBe(nvm);
  });

  // under the same name the daemon still runs the tree the install replaced, and no other release may be kept
  it.each(['1.0.0', '1.1.0'])('restarts every fleet daemon onto a release installed over %s, and asks each from it', async (was) => {
    const home = process.env.HOME!;
    const prefix = path.join(home, '.local', 'share', 'svall');
    fs.mkdirSync(path.join(prefix, 'releases', was), { recursive: true });
    fs.symlinkSync(path.join(prefix, 'releases', was), path.join(prefix, 'current'));
    const unitDir = path.join(home, '.config', 'systemd', 'user');
    const bin = makeHome();
    const log = path.join(bin, 'systemctl.log');
    fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$*" >> '${log}'\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'loginctl'), '#!/bin/sh\necho Linger=yes\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\necho "tmux 3.5a"\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    vi.stubEnv('SHELL', '/usr/bin/true');
    const asked: string[] = [];
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise((r) => wss.once('listening', r));
    wss.on('connection', (ws) => {
      let authed = false;
      ws.on('message', (raw) => {
        if (!authed) { authed = true; ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } })); return; }
        asked.push(fs.readFileSync(log, 'utf8'));
        ws.send(JSON.stringify({ id: (JSON.parse(raw.toString()) as { id: number }).id, result: { release: '1.1.0' } }));
      });
    });
    const fleet = path.join(home, '.svall');
    fs.mkdirSync(fleet, { recursive: true });
    fs.writeFileSync(path.join(fleet, 'port'), String((wss.address() as { port: number }).port));
    fs.writeFileSync(path.join(fleet, 'token'), 't');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await setupCommand(() => ({ name: 'private', home: fleet, managed: true }), () => true, 'linux')
        .parseAsync(['--release', companionArchive(makeHome(), { version: '1.1.0', unsigned: true }), '--allow-unsigned'], { from: 'user' });
      expect(fs.readlinkSync(path.join(prefix, 'current'))).toBe(path.join(prefix, 'releases', '1.1.0'));
      expect(fs.readdirSync(unitDir)).toEqual(['svall-svalld@private.service']);
      // `enable --now` leaves a daemon running on the release it replaced
      expect(asked).toHaveLength(1);
      expect(asked[0].trim().split('\n').at(-1)).toBe('--user restart svall-svalld@private.service');
    } finally {
      await new Promise((r) => wss.close(r));
      for (const d of [prefix, path.join(home, '.config'), fleet]) fs.rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);

  it('restarts every fleet daemon after a rollback, so none keeps running the release it left, and never the gateway unit', async () => {
    const home = process.env.HOME!;
    const prefix = path.join(home, '.local', 'share', 'svall');
    for (const v of ['1.0.0', '1.1.0']) fs.mkdirSync(path.join(prefix, 'releases', v), { recursive: true });
    fs.symlinkSync(path.join(prefix, 'releases', '1.1.0'), path.join(prefix, 'current'));
    const unitDir = path.join(home, '.config', 'systemd', 'user');
    fs.mkdirSync(unitDir, { recursive: true });
    for (const u of ['svall-svalld@private.service', 'svall-svalld@work.service', 'svall-gateway.service', 'other.service']) {
      fs.writeFileSync(path.join(unitDir, u), '');
    }
    const bin = makeHome();
    const log = path.join(bin, 'systemctl.log');
    fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$*" >> '${log}'\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const probed: string[] = [];
    try {
      await setupCommand(() => ({ name: 'private', home: path.join(home, '.svall'), managed: true }), () => true, 'linux', async (fleet, release) => { probed.push(`${fleet} ${release}`); return true; })
        .parseAsync(['--rollback'], { from: 'user' });
      expect(fs.readlinkSync(path.join(prefix, 'current'))).toBe(path.join(prefix, 'releases', '1.0.0'));
      expect(fs.readFileSync(log, 'utf8').trim().split('\n')).toEqual([
        '--user restart svall-svalld@private.service',
        '--user restart svall-svalld@work.service',
      ]);
      expect(probed).toEqual(['private 1.0.0', 'work 1.0.0']);
    } finally {
      for (const d of [prefix, path.join(home, '.config')]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('takes a daemon back on an older protocol as answering from the release it went back to', async () => {
    const home = process.env.HOME!;
    const prefix = path.join(home, '.local', 'share', 'svall');
    for (const v of ['1.0.0', '1.1.0']) fs.mkdirSync(path.join(prefix, 'releases', v), { recursive: true });
    fs.symlinkSync(path.join(prefix, 'releases', '1.1.0'), path.join(prefix, 'current'));
    const unitDir = path.join(home, '.config', 'systemd', 'user');
    fs.mkdirSync(unitDir, { recursive: true });
    fs.writeFileSync(path.join(unitDir, 'svall-svalld@private.service'), '');
    const bin = makeHome();
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise((r) => wss.once('listening', r));
    wss.on('connection', (ws) => {
      let authed = false;
      ws.on('message', (raw) => {
        if (!authed) { authed = true; ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION - 1 } })); return; }
        ws.send(JSON.stringify({ id: (JSON.parse(raw.toString()) as { id: number }).id, result: { release: '1.0.0' } }));
      });
    });
    const fleet = path.join(home, '.svall');
    fs.mkdirSync(fleet, { recursive: true });
    fs.writeFileSync(path.join(fleet, 'port'), String((wss.address() as { port: number }).port));
    fs.writeFileSync(path.join(fleet, 'token'), 't');
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
    try {
      await setupCommand(() => ({ name: 'private', home: fleet, managed: true }), () => true, 'linux').parseAsync(['--rollback'], { from: 'user' });
      expect(JSON.parse(out.join('')).done).toContain('the private fleet\'s daemon answers from release 1.0.0');
    } finally {
      await new Promise((r) => wss.close(r));
      for (const d of [prefix, path.join(home, '.config'), fleet]) fs.rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);

  it('refuses a rollback asked with --check or --release, or for a fleet other than the private one, and goes back on nothing', async () => {
    const home = process.env.HOME!;
    const prefix = path.join(home, '.local', 'share', 'svall');
    for (const v of ['1.0.0', '1.1.0']) fs.mkdirSync(path.join(prefix, 'releases', v), { recursive: true });
    fs.symlinkSync(path.join(prefix, 'releases', '1.1.0'), path.join(prefix, 'current'));
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const setup = (name: string, argv: string[]) => setupCommand(() => ({ name, home: path.join(home, name === 'private' ? '.svall' : `.svall-${name}`), managed: true }), () => true, 'linux')
      .parseAsync(['--no-launchctl', '--rollback', ...argv], { from: 'user' });
    try {
      await expect(setup('private', ['--check'])).rejects.toThrow('--rollback takes neither --check nor --release');
      await expect(setup('private', ['--release', path.join(prefix, 'releases', '1.0.0')])).rejects.toThrow('--rollback takes neither --check nor --release');
      await expect(setup('work', [])).rejects.toThrow('svall setup configures the private fleet; run svall work to open that one');
      expect(fs.readlinkSync(path.join(prefix, 'current'))).toBe(path.join(prefix, 'releases', '1.1.0'));
    } finally {
      fs.rmSync(prefix, { recursive: true, force: true });
    }
  });

  it('fails a rollback, naming the fleet, when a restarted daemon does not answer from the release it went back to', async () => {
    const home = process.env.HOME!;
    const prefix = path.join(home, '.local', 'share', 'svall');
    for (const v of ['1.0.0', '1.1.0']) fs.mkdirSync(path.join(prefix, 'releases', v), { recursive: true });
    fs.symlinkSync(path.join(prefix, 'releases', '1.1.0'), path.join(prefix, 'current'));
    const unitDir = path.join(home, '.config', 'systemd', 'user');
    fs.mkdirSync(unitDir, { recursive: true });
    for (const u of ['svall-svalld@private.service', 'svall-svalld@work.service']) fs.writeFileSync(path.join(unitDir, u), '');
    const bin = makeHome();
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await expect(setupCommand(() => ({ name: 'private', home: path.join(home, '.svall'), managed: true }), () => true, 'linux', async (fleet) => fleet !== 'work')
        .parseAsync(['--rollback'], { from: 'user' })).rejects.toThrow(/the work fleet's daemon did not answer from release 1\.0\.0/);
    } finally {
      for (const d of [prefix, path.join(home, '.config')]) fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

// the Mac's setup, as a person runs it; on Linux `svall setup` is the companion's
describe.runIf(process.platform === 'darwin')('a first run that chose a server', () => {
  const run = async (env: Record<string, string>, ...args: string[]): Promise<{ stdout: string; stderr: string; code: number }> => {
    try {
      const { stdout, stderr } = await exec(tsx, [main, ...args], { env: { ...process.env, ...env } });
      return { stdout, stderr, code: 0 };
    } catch (e) {
      const err = e as { stdout: string; stderr: string; code: number };
      return { stdout: err.stdout, stderr: err.stderr, code: err.code };
    }
  };
  // stand-ins for the tmux and codex preflight asks for
  const tools = (home: string) => {
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\necho tmux 3.5a\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\necho codex-cli 0.160.0\n', { mode: 0o755 });
    return `${bin}:${DOUBLES}:${path.dirname(process.execPath)}:/usr/bin:/bin`;
  };
  const marker = (home: string) => path.join(home, '.svall', 'joining');
  const plist = (home: string) => path.join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
  const worker = { homeMachineId: '66666666-7777-8888-9999-aaaaaaaaaaaa', fleetId: '11111111-2222-3333-4444-555555555555', token: 'a'.repeat(48), homeName: 'studio' };

  it('sets up a Mac with no agent CLI, as its robots start on the server, and marks the fleet until the join lands', async () => {
    const home = makeHome();
    try {
      const bin = path.join(home, 'bin');
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\necho tmux 3.5a\n', { mode: 0o755 });
      fs.symlinkSync(process.execPath, path.join(bin, 'node'));
      const env = { HOME: home, PATH: `${bin}:${DOUBLES}:/usr/bin:/bin` };
      expect((await run(env, 'setup', '--no-launchctl')).stderr).toContain('no agent CLI');
      expect(fs.existsSync(path.join(home, '.svall'))).toBe(false);
      const r = await run(env, '--json', 'setup', '--no-launchctl', '--joining', '--svall-permissions', 'on');
      expect(r.code).toBe(0);
      expect(JSON.parse(r.stdout).warnings).toContainEqual(expect.stringContaining('no agent CLI'));
      expect(fs.existsSync(marker(home))).toBe(true);
      expect(fs.existsSync(plist(home))).toBe(true);
      expect((await run(env, 'setup', '--plan', '--joining')).stderr).toContain('--joining is for a setup that writes everything');
    } finally {
      cleanHomes();
    }
  });

  it('a setup to run here clears the mark, and refuses where the join made this fleet a worker before it landed', async () => {
    const home = makeHome();
    try {
      const env = { HOME: home, PATH: tools(home) };
      fs.mkdirSync(path.join(home, '.svall'));
      fs.writeFileSync(marker(home), '');
      fs.writeFileSync(path.join(home, '.svall', 'worker.json'), JSON.stringify(worker));
      const refused = await run(env, 'setup', '--no-launchctl', '--agents', 'codex');
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain('this Mac joined the fleet on studio, so it runs no fleet of its own: open Svall again and connect to studio');
      expect(fs.existsSync(plist(home))).toBe(false);
      expect(fs.existsSync(marker(home))).toBe(true);
      fs.rmSync(path.join(home, '.svall', 'worker.json'));
      expect((await run(env, 'setup', '--no-launchctl', '--agents', 'codex')).code).toBe(0);
      expect(fs.existsSync(marker(home))).toBe(false);
    } finally {
      cleanHomes();
    }
  });

  it('--if-needed, as an updated app runs it, adds the rules of svall commands the last setup did not know', async () => {
    const home = makeHome();
    try {
      const env = { HOME: home, PATH: tools(home) };
      const rules = path.join(home, '.codex/rules/svall.rules');
      const refresh = ['--json', 'setup', '--if-needed', '--no-launchctl'];
      expect((await run(env, 'setup', '--no-launchctl', '--agents', 'codex', '--svall-permissions', 'on')).code).toBe(0);
      const current = fs.readFileSync(rules, 'utf8');
      expect(JSON.parse((await run(env, ...refresh)).stdout).done).toEqual([]);
      fs.writeFileSync(rules, current.split('\n').filter((l) => !/"(ask|resolve)"/.test(l)).join('\n'));
      expect((await run(env, '--json', 'setup', '--check')).stdout).toContain('svall permissions');
      expect((await run(env, ...refresh)).code).toBe(0);
      expect(fs.readFileSync(rules, 'utf8')).toBe(current);
    } finally {
      cleanHomes();
    }
  });

  it('leaves a fleet that never forked as it was: no mark, and a worker with none sets up', async () => {
    const home = makeHome();
    try {
      const env = { HOME: home, PATH: tools(home) };
      fs.mkdirSync(path.join(home, '.svall'));
      fs.writeFileSync(path.join(home, '.svall', 'worker.json'), JSON.stringify(worker));
      expect((await run(env, 'setup', '--no-launchctl', '--agents', 'codex')).code).toBe(0);
      expect(fs.existsSync(plist(home))).toBe(true);
      expect(fs.existsSync(marker(home))).toBe(false);
    } finally {
      cleanHomes();
    }
  });
});
