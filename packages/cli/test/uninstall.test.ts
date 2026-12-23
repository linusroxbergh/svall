import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unitDirOf } from '@svall/svalld/linux/setup';
import { machineId } from '@svall/svalld/machine';
import { realDeps } from '@svall/svalld/mobile';
import { bundleRuntime, releaseRuntime } from '@svall/svalld/runtime';
import { runUninstall } from '@svall/svalld/uninstall';
import { keptLine, uninstall, type UninstallDeps } from '../src/commands/uninstall.js';
import { uninstallCommand } from '../src/definitions/uninstall.js';

function fake(o: { answer?: string; isTTY?: boolean; data?: string[]; backups?: string[] } = {}) {
  const prompts: string[] = [];
  const purged: string[][] = [];
  const deps: UninstallDeps = {
    uninstall: async () => ['removed /u/.local/bin/svall'],
    data: () => o.data ?? ['/u/.svall', '/Applications/Svall.app'],
    backups: () => o.backups ?? [],
    purge: async (paths) => { purged.push(paths); return paths.map((p) => `deleted ${p}`); },
    prompt: async (q) => { prompts.push(q); return o.answer ?? ''; },
    isTTY: o.isTTY ?? true,
  };
  return { deps, prompts, purged };
}

describe('uninstall', () => {
  it('the command itself names a fleet home\'s mirror-backup in what it keeps', async () => {
    const homedir = fs.mkdtempSync(path.join(os.tmpdir(), 'svall-u-'));
    fs.mkdirSync(path.join(homedir, '.svall/mirror-backup/2026-11-05'), { recursive: true });
    fs.writeFileSync(path.join(homedir, '.svall/fleet.json'), '{}');
    vi.spyOn(os, 'homedir').mockReturnValue(homedir);
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => { out.push(a.join(' ')); });
    vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => { out.push(String(s)); return true; }) as never);
    await uninstallCommand(() => true, (async () => []) as never).parseAsync(['--from-app'], { from: 'user' });
    expect(out.join('\n')).toContain(path.join(homedir, '.svall/mirror-backup'));
  });

  it('names the copies of a person\'s own files in mirror-backup, as it asks, as it keeps them, and as --purge deletes them', async () => {
    const backups = ['/u/.svall/mirror-backup'];
    const no = fake({ answer: 'n', backups });
    const kept = await uninstall({ purge: false }, no.deps);
    expect(no.prompts[0]).toContain('/u/.svall/mirror-backup, which holds the copies of your own agent files');
    expect(kept.done.join('\n')).toContain('kept /u/.svall/mirror-backup, which holds the copies of your own agent files');
    const purge = fake({ backups });
    const gone = await uninstall({ purge: true }, purge.deps);
    expect(purge.prompts).toEqual([]);
    expect(gone.done.join('\n')).toContain('deleted /u/.svall/mirror-backup, which holds the copies of your own agent files');
    const none = fake({ answer: 'n' });
    await uninstall({ purge: false }, none.deps);
    expect(none.prompts[0]).not.toContain('mirror-backup');
  });

  it('asks before deleting the fleets, and keeps them unless the answer is yes', async () => {
    const no = fake({ answer: 'n' });
    expect(await uninstall({ purge: false }, no.deps)).toEqual({ done: ['removed /u/.local/bin/svall'], kept: ['/u/.svall', '/Applications/Svall.app'] });
    expect(no.prompts[0]).toMatch(/\/u\/\.svall[\s\S]*Svall\.app[\s\S]*\[y\/N\]/);
    expect(no.purged).toEqual([]);

    const yes = fake({ answer: 'yes' });
    expect((await uninstall({ purge: false }, yes.deps)).kept).toEqual([]);
    expect(yes.purged).toEqual([['/u/.svall', '/Applications/Svall.app']]);
  });

  it('deletes without asking under --purge, and keeps without asking when no one can answer', async () => {
    const purge = fake({ isTTY: false });
    expect((await uninstall({ purge: true }, purge.deps)).done).toContain('deleted /u/.svall');
    expect(purge.prompts).toEqual([]);

    const script = fake({ isTTY: false, answer: 'y' });
    expect((await uninstall({ purge: false }, script.deps)).kept).toHaveLength(2);
    expect(script.prompts).toEqual([]);
    expect(script.purged).toEqual([]);
  });

  it.each([true, false])('keeps the fleets without asking when a step failed, as they hold the records of what it left, with purge %s', async (purge) => {
    const f = fake({ answer: 'y' });
    const failed = 'could not take back the PATH lines /u/.svall/setup-path.json lists: EACCES';
    expect(await uninstall({ purge }, { ...f.deps, uninstall: async () => [failed] })).toEqual({ done: [failed], kept: ['/u/.svall', '/Applications/Svall.app'] });
    expect(f.prompts).toEqual([]);
    expect(f.purged).toEqual([]);
  });

  it('does not ask when there is nothing left to delete', async () => {
    const f = fake({ data: [] });
    expect(await uninstall({ purge: false }, f.deps)).toEqual({ done: ['removed /u/.local/bin/svall'], kept: [] });
    expect(f.prompts).toEqual([]);
  });

  it('says how to delete what it kept with a command that is still there', () => {
    expect(keptLine(['/u/.svall', '/u/.svall-work'], releaseRuntime('/u/.local/share/svall/current')))
      .toBe("kept /u/.svall, /u/.svall-work; rm -rf '/u/.svall' '/u/.svall-work' deletes them");
    expect(keptLine(['/u/.svall'], bundleRuntime('/Applications/Svall.app')))
      .toBe("kept /u/.svall; '/Applications/Svall.app/Contents/Helpers/node' '/Applications/Svall.app/Contents/Resources/runtime/svall.mjs' uninstall --purge deletes them");
  });
});

describe('svall uninstall', () => {
  afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

  it('uninstalls where a fleet.json names a gateway, with no --force', async () => {
    // this test's own HOME, as a Linux companion's: a fleet it runs for its gateway, and the gateway's unit
    const home = path.join(os.homedir(), '.svall');
    const fleet = '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'fleet.json'), JSON.stringify({ id: fleet, gatewayMachineId: '42aa0b1c-2d3e-4f50-8617-9a0b1c2d3e4f' }));
    fs.writeFileSync(path.join(home, 'owner.json'), JSON.stringify({ fleetId: fleet, generation: 3, ownerMachineId: machineId() }));
    const unitDir = unitDirOf(os.homedir());
    fs.mkdirSync(unitDir, { recursive: true });
    fs.writeFileSync(path.join(unitDir, 'svall-gateway.service'), '[Service]\n');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const linux = uninstallCommand(() => false, (o) => runUninstall({ ...o, platform: 'linux', run: async () => ({ stdout: '', stderr: '' }) }));
    await linux.parseAsync(['--no-launchctl'], { from: 'user' });
    expect(process.exitCode ?? 0).toBe(0);
    expect(fs.existsSync(path.join(unitDir, 'svall-gateway.service'))).toBe(false);
  });

  it.each([[false, 'finish these by hand'], [true, 'quit Svall and drag it to the Trash']])('exits 1 and names on stderr what it could not do or left, from the app: %s', async (fromApp, next) => {
    const [out, err]: string[][] = [[], []];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => { err.push(String(s)); return true; });
    const done = ['removed /u/a', 'could not remove /u/b: EACCES', 'left /u/c, which Svall did not write'];
    await uninstallCommand(() => fromApp, async () => done).parseAsync(['--no-launchctl', ...(fromApp ? ['--from-app'] : [])], { from: 'user' });
    expect(process.exitCode).toBe(1);
    expect(err.join('')).toContain(next);
    expect(err.join('')).toContain('\ncould not remove /u/b: EACCES\nleft /u/c, which Svall did not write\n');
    if (fromApp) expect(JSON.parse(out.join('')).done).toEqual(expect.arrayContaining(done));
    else expect(out.join('')).toMatch(/^removed \/u\/a\n(kept .*\n)?$/);
  });

  it('exits 0 where Tailscale is installed but not running, and says any phone link stays', async () => {
    const home = path.join(os.homedir(), '.svall');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'fleet.json'), JSON.stringify({ id: '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' }));
    fs.writeFileSync(path.join(home, 'mobile-key'), 'mine');
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true; });
    const mobile = realDeps(async (_cmd, args) => { if (args[0] === 'serve') throw new Error('is Tailscale running?'); return ''; });
    await uninstallCommand(() => false, (o) => runUninstall({ ...o, mobile, platform: 'linux', run: async () => ({ stdout: '', stderr: '' }) })).parseAsync(['--no-launchctl'], { from: 'user' });
    expect(process.exitCode ?? 0).toBe(0);
    expect(out.join('')).toContain('left any phone link in place, as Tailscale did not answer (is Tailscale running?)');
  });

  it('exits 0 and prints what it left on stdout when no step failed', async () => {
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true; });
    await uninstallCommand(() => false, async () => ['left /u/c, which Svall did not write']).parseAsync(['--no-launchctl'], { from: 'user' });
    expect(process.exitCode ?? 0).toBe(0);
    expect(out.join('')).toContain('left /u/c');
  });

  it('fails as the uninstall it runs does', async () => {
    const broken = uninstallCommand(() => false, async () => { throw new Error('this terminal runs inside the tmux server of /u/.svall'); });
    await expect(broken.parseAsync(['--no-launchctl'], { from: 'user' })).rejects.toThrow(/tmux server/);
  });
});
