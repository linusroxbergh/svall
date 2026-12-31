import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, PROTOCOL_VERSION, emptyState } from '@svall/protocol';
import { resolvePaths } from '@svall/svalld/paths';
import { workersOf } from '@svall/svalld/fleet/home-freeze';
import { issueToken, tokenFor } from '@svall/svalld/placement/workers';
import { dialingFleet, removeHost } from '../src/controller/host.js';
import { MachineRegistry } from '../src/controller/registry.js';
import { BASE, FLEET, HOME, MAC, OTHER_FLEET, OTHER_MAC, REMOTE, SERVES, SVALL, TOKEN, deps, events, fleet, ssh, step, useHostWorld, work } from './controller/host-world.js';

useHostWorld();

describe('host remove', () => {
  it.each([[{}], [{ forget: true }]])('leaves the home of a sibling fleet, %j: no far uninstall, its record kept, the fleet named', async (o) => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.put(REMOTE, { name: 'studio', ssh: 'ada@studio', platform: 'linux', arch: 'x64', home: HOME, svallBase: BASE });
    registry.save();
    const sibling = resolvePaths(path.join(work, '.svall-fartest'));
    fs.mkdirSync(sibling.home);
    fs.writeFileSync(sibling.fleetConfig, JSON.stringify({ id: OTHER_FLEET }));
    fs.writeFileSync(sibling.workerFile, JSON.stringify({ homeMachineId: REMOTE, fleetId: OTHER_FLEET, token: 't'.repeat(48), homeName: 'studio' }));
    const out = await removeHost('studio', o, deps({ registry }));
    expect(out.result).not.toBe('ready');
    expect(step('machine').at(-1)).toMatchObject({ status: 'fail', detail: expect.stringContaining(sibling.home), action: `bring the fleet in ${sibling.home} back here first: SVALL_HOME=${sibling.home} svall fleet home set local` });
    expect(ssh.remoteCalls().some((w) => w.includes('uninstall'))).toBe(false);
    expect(ssh.calls()).toEqual([]);
    expect(MachineRegistry.load(path.join(work, 'config')).get('studio')).toBeDefined();
  });

  it('this fleet\'s own home stays, until the fleet is brought back', async () => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.put(REMOTE, { name: 'studio', ssh: 'ada@studio', platform: 'linux', arch: 'x64', home: HOME, svallBase: BASE });
    registry.save();
    fs.writeFileSync(resolvePaths(fleet).workerFile, JSON.stringify({ homeMachineId: REMOTE, fleetId: FLEET, token: 't'.repeat(48), homeName: 'studio' }));
    const out = await removeHost('studio', {}, deps({ registry }));
    expect(out.result).not.toBe('ready');
    expect(step('machine').at(-1)).toMatchObject({ status: 'fail', detail: "studio is this fleet's home, so it stays listed here", action: 'bring the fleet back here first: svall fleet home set local' });
    expect(ssh.calls()).toEqual([]);
  });

  describe('a fleet on this account that dials the machine', () => {
    const listed = () => {
      const registry = MachineRegistry.load(path.join(work, 'config'));
      registry.put(REMOTE, { name: 'studio', ssh: 'ada@studio', platform: 'linux', arch: 'x64', home: HOME, svallBase: BASE });
      registry.save();
      return registry;
    };
    const dialing = (dir: string, text: string) => {
      const paths = resolvePaths(path.join(work, dir));
      fs.mkdirSync(paths.home, { recursive: true });
      fs.writeFileSync(paths.workerFile, text);
      return paths;
    };
    const names = (machine: string) => JSON.stringify({ homeMachineId: machine, fleetId: OTHER_FLEET, token: 't'.repeat(48), homeName: 'studio' });

    it.each(['.svall-dev', '.svall-dev-fartest', '.svall', '.svall-work'])('counts %s, as both builds share the registry', async (dir) => {
      const { home } = dialing(dir, names(REMOTE));
      expect(dialingFleet(REMOTE, work)).toEqual({ home });
      expect((await removeHost('studio', {}, deps({ registry: listed() }))).result).not.toBe('ready');
      expect(step('machine').at(-1)).toMatchObject({ status: 'fail', detail: expect.stringContaining(home) });
      expect(ssh.calls()).toEqual([]);
    });

    it('reads an unreadable worker.json apart, with what to do, and it holds back any machine', async () => {
      const broken = dialing('.svall-x', '{ not json');
      expect(dialingFleet(REMOTE, work)).toEqual({ home: broken.home, unreadable: true });
      expect((await removeHost('studio', { forget: true }, deps({ registry: listed() }))).result).not.toBe('ready');
      expect(step('machine').at(-1)).toMatchObject({ status: 'fail', detail: `cannot read ${broken.workerFile}, which may name studio`, action: 'fix it' });
      expect(MachineRegistry.load(path.join(work, 'config')).get('studio')).toBeDefined();
    });

    it('names the fleet that does name it over one it cannot read, and a file naming another home holds nothing back', () => {
      dialing('.svall-a', '{ not json');
      const { home } = dialing('.svall-b', names(REMOTE));
      expect(dialingFleet(REMOTE, work)).toEqual({ home });
      fs.rmSync(path.join(work, '.svall-a'), { recursive: true });
      expect(dialingFleet(OTHER_MAC, work)).toBeUndefined();
    });
  });

  it('drops a worker that dials in and its token here, with nothing there to reach, and has its link looked at again', async () => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.put(REMOTE, { name: 'ada-mac', platform: 'darwin', arch: 'arm64', home: HOME, svallBase: BASE, dial: 'worker' });
    registry.save();
    const paths = resolvePaths(fleet);
    issueToken(paths, REMOTE);
    const sibling = resolvePaths(path.join(work, '.svall-work'));
    fs.mkdirSync(sibling.home);
    fs.writeFileSync(sibling.fleetConfig, JSON.stringify({ id: OTHER_FLEET }));
    issueToken(sibling, REMOTE);
    const refreshLinks = vi.fn(() => Promise.resolve());
    expect(await removeHost('ada-mac', {}, deps({ registry, refreshLinks }))).toMatchObject({ result: 'ready' });
    expect(step('uninstall').at(-1)).toMatchObject({ status: 'skip', detail: 'not reached from here; run svall uninstall on ada-mac to remove Svall' });
    expect(ssh.calls()).toEqual([]);
    expect(registry.get('ada-mac')).toBeUndefined();
    expect(MachineRegistry.load(path.join(work, 'config')).get('ada-mac')).toBeUndefined();
    expect(tokenFor(paths, REMOTE)).toBeUndefined();
    expect(tokenFor(sibling, REMOTE)).toBeUndefined();
    expect(refreshLinks).toHaveBeenCalledOnce();
  });

  it('refuses a worker that dials in while a sibling fleet that dials it too is enrolling, and every fleet keeps its token', async () => {
    const { enrolLock } = await import('@svall/svalld/kernel-lock');
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.put(REMOTE, { name: 'ada-mac', platform: 'darwin', arch: 'arm64', home: HOME, svallBase: BASE, dial: 'worker' });
    registry.save();
    const ours = issueToken(resolvePaths(fleet), REMOTE);
    const sibling = resolvePaths(path.join(work, '.svall-work'));
    fs.mkdirSync(sibling.home);
    fs.writeFileSync(sibling.fleetConfig, JSON.stringify({ id: OTHER_FLEET }));
    const theirs = issueToken(sibling, REMOTE);
    const held = await enrolLock(sibling.home);
    const busy = await removeHost('ada-mac', {}, deps({ registry }));
    held?.();
    expect(busy.stopped).toBe('registry');
    expect(step('registry').at(-1)).toMatchObject({ status: 'fail', detail: 'this home is enrolling a worker, or moving the fleet', action: 'try again in a moment' });
    expect(tokenFor(sibling, REMOTE)).toBe(theirs);
    expect(tokenFor(resolvePaths(fleet), REMOTE)).toBe(ours);
    expect(registry.get('ada-mac')).toBeDefined();
  });

  it('refuses a worker that dials in while a robot here runs on it', async () => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.put(REMOTE, { name: 'ada-mac', platform: 'darwin', arch: 'arm64', home: HOME, svallBase: BASE, dial: 'worker' });
    const ada = { id: 'c_ada', islandId: 'i_1', cell: { x: 0, y: 0 }, name: 'ada', portrait: 'fox', note: '', cwd: '/x', context: [], shell: { lastOutputAt: 0 }, unread: false, machine: REMOTE, placement: { generation: 1 } };
    fs.writeFileSync(path.join(fleet, 'state.json'), JSON.stringify({ ...emptyState(), robots: { c_ada: ada } }));
    expect(await removeHost('ada-mac', {}, deps({ registry }))).toMatchObject({ result: 'actions', stopped: 'machine' });
    expect(registry.get('ada-mac')).toBeDefined();
  });

  const registered = (destination: string): MachineRegistry => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.add({
      name: 'trift', ssh: destination, platform: 'linux', arch: 'arm64',
      home: HOME, svallBase: BASE,
    }, REMOTE);
    return registry;
  };
  // the fleet homes there: this fleet's, as this Mac's worker
  beforeEach(() => { ssh.reply(['svall-workers'], { stdout: `.svall\t${JSON.stringify({ ...SERVES, token: TOKEN })}\n` }); });

  it('uninstalls nothing while a robot of a fleet here is on the machine or moving to it, and names them; --forget still drops the route', async () => {
    const ada = {
      id: 'c_ada', islandId: 'i_1', cell: { x: 0, y: 0 }, name: 'ada', portrait: 'fox', note: '', cwd: '/home/ada/app', context: [], shell: { lastOutputAt: 0 }, unread: false,
      machine: REMOTE, placement: { generation: 1 },
    };
    const bo = { ...ada, id: 'c_bo', name: 'bo', cell: { x: 1, y: 0 }, machine: undefined, placement: undefined, moving: { id: 'mv_0123456789', to: REMOTE, phase: 'bundle' } };
    const cy = { ...ada, id: 'c_cy', name: 'cy', cell: { x: 2, y: 0 }, machine: undefined, placement: undefined };
    const state = (robots: object) => fs.writeFileSync(path.join(fleet, 'state.json'), JSON.stringify({ ...emptyState(), robots }));
    ssh.reply(['uninstall'], { stdout: 'removed\n' });
    const registry = registered('trift.test');

    state({ c_ada: ada, c_bo: bo, c_cy: cy });
    const many = await removeHost('trift', {}, deps({ registry }));
    expect(many).toEqual({ result: 'actions', stopped: 'machine', actions: ['svall robot move <id> --machine local for each'] });
    expect(step('machine').at(-1)).toMatchObject({ status: 'fail', detail: '2 robots are on trift: ada, bo; move them back first' });
    state({ c_ada: ada, c_cy: cy });
    events.length = 0;
    expect(await removeHost('trift', {}, deps({ registry, fleet: { home: fleet, profile: 'work' } }))).toMatchObject({ actions: ['svall -p work robot move c_ada --machine local'] });
    expect(step('machine').at(-1)).toMatchObject({ status: 'fail', detail: '1 robot is on trift: ada; move it back first' });
    expect(ssh.remoteCalls()).toEqual([]);
    expect(registry.get('trift')).toBeDefined();

    expect((await removeHost('trift', { forget: true }, deps({ registry }))).result).toBe('ready');
    expect(registry.get('trift')).toBeUndefined();
  });

  it('says which archived robots a removed machine leaves without a way back', async () => {
    const archived = { c_old: { id: 'c_old', key: '33333333-3333-4333-8333-333333333333', name: 'old', portrait: 'fox', machine: REMOTE, at: 1, origin: { id: 'i_1', name: 'one' }, kind: 'claude', files: 0, summary: '', source: 'note' } };
    fs.writeFileSync(path.join(fleet, 'state.json'), JSON.stringify({ ...emptyState(), archived }));
    ssh.reply(['uninstall'], { stdout: 'removed\n' });
    const registry = registered('trift.test');
    expect((await removeHost('trift', {}, deps({ registry }))).result).toBe('ready');
    expect(step('machine').at(-1)).toMatchObject({ status: 'warn', detail: '1 archived robot there cannot be restored until trift is added again' });
    expect(registry.get('trift')).toBeUndefined();
  });

  it('drops the token, and the profile a move kept with it, so a later add enrols afresh', async () => {
    for (const forget of [false, true]) {
      fs.writeFileSync(resolvePaths(fleet).workersFile, JSON.stringify({ [REMOTE]: { token: 'a'.repeat(48), addedAt: 1, profile: 'private' } }));
      ssh.reply(['uninstall'], { stdout: 'removed\n' });
      expect((await removeHost('trift', { forget }, deps({ registry: registered('trift.test'), fleet: { home: fleet, profile: 'work' } }))).result).toBe('ready');
      expect(JSON.parse(fs.readFileSync(resolvePaths(fleet).workersFile, 'utf8'))).toEqual({});
    }
  });

  it('leaves a sibling fleet its own token for a machine this fleet dials, on remove and on --forget', async () => {
    const sibling = resolvePaths(path.join(work, '.svall-work'));
    fs.mkdirSync(sibling.home);
    fs.writeFileSync(sibling.fleetConfig, JSON.stringify({ id: OTHER_FLEET }));
    const theirs = issueToken(sibling, REMOTE);
    for (const forget of [false, true]) {
      issueToken(resolvePaths(fleet), REMOTE);
      ssh.reply(['uninstall'], { stdout: 'removed\n' });
      expect((await removeHost('trift', { forget }, deps({ registry: registered('trift.test') }))).result).toBe('ready');
      expect(tokenFor(resolvePaths(fleet), REMOTE)).toBeUndefined();
      expect(tokenFor(sibling, REMOTE)).toBe(theirs);
    }
  });

  it('leaves a sibling a token that holds back no move of its own, as nothing links by it once the record is gone', async () => {
    vi.stubEnv('SVALL_CONFIG_DIR', path.join(work, 'config'));
    const sibling = resolvePaths(path.join(work, '.svall-work'));
    fs.mkdirSync(sibling.home);
    fs.writeFileSync(sibling.fleetConfig, JSON.stringify({ id: OTHER_FLEET }));
    issueToken(sibling, REMOTE);
    const registry = registered('trift.test');
    registry.save();
    expect(workersOf(sibling)).toEqual([REMOTE]);
    expect((await removeHost('trift', { forget: true }, deps({ registry }))).result).toBe('ready');
    expect(tokenFor(sibling, REMOTE)).toBeDefined();
    expect(workersOf(sibling)).toEqual([]);
    vi.unstubAllEnvs();
  });

  it("clears the machine's consent in every fleet home here, on remove and on --forget", async () => {
    const second = path.join(work, '.svall-other');
    fs.mkdirSync(second, { recursive: true });
    fs.writeFileSync(resolvePaths(second).fleetConfig, JSON.stringify({ id: FLEET }));
    const files = [resolvePaths(fleet).mirrorConsent, resolvePaths(second).mirrorConsent];
    for (const forget of [false, true]) {
      for (const f of files) fs.writeFileSync(f, JSON.stringify({ [REMOTE]: ['claude:mcp:linear#env.K'], [OTHER_MAC]: ['codex:mcp:g#env.K'] }));
      ssh.reply(['uninstall'], { stdout: 'removed\n' });
      await removeHost('trift', { forget }, deps({ registry: registered('trift.test') }));
      for (const f of files) expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ [OTHER_MAC]: ['codex:mcp:g#env.K'] });
    }
  });

  it('goes on past a consent file that cannot be read, leaves it as it is, and says it may still hold the machine\'s ticks', async () => {
    const file = resolvePaths(fleet).mirrorConsent;
    fs.writeFileSync(file, '{"broken');
    await removeHost('trift', { forget: true }, deps({ registry: registered('trift.test') }));
    expect(step('registry').at(-1)).toMatchObject({ status: 'ok', detail: `forgotten; left as it is; ${file} cannot be read and may still hold its ticks under ${REMOTE}` });
    expect(fs.readFileSync(file, 'utf8')).toBe('{"broken');
  });

  it('names the machine on the line the far uninstall ends with, whose rm -rf is for that machine', async () => {
    ssh.reply(['uninstall'], { stdout: `removed ${BASE}/current\nkept ${HOME}/.svall; rm -rf '${HOME}/.svall' deletes them\n` });
    await removeHost('trift', {}, deps({ registry: registered('trift.test') }));
    expect(step('uninstall').at(-1)).toMatchObject({ status: 'ok', detail: 'Svall removed', raw: `kept ${HOME}/.svall; rm -rf '${HOME}/.svall' deletes them` });
  });

  it('shows what the far uninstall did with the keys the mirror copied there, and ends with what is left to do where it could not take one back or one changed there since', async () => {
    const claudeJson = `${HOME}/.claude.json`;
    const mcp = `${HOME}/.claude/plugins/cache/mp/acme/1.0.0/.mcp.json`;
    ssh.reply(['uninstall'], { stdout: [
      `took 1 key the mirror copied out of ${HOME}/.claude/settings.json`,
      `could not take the mirror's keys back from ${claudeJson}: ${claudeJson} cannot be parsed`,
      `left ${mcp}, which holds keys the mirror copied and changed there since`,
      `removed ${BASE}/current`,
    ].join('\n') });
    const registry = registered('trift.test');
    const out = await removeHost('trift', {}, deps({ registry }));
    expect(events.filter((e) => e.status !== 'start').at(-1)).toMatchObject({
      step: 'keys', status: 'warn', detail: 'copied keys left in 2 files', action: 'ssh trift.test, then remove them by hand',
    });
    expect(step('keys').at(-1)!.raw!.split('\n')).toEqual([
      `took 1 key the mirror copied out of ${HOME}/.claude/settings.json`, `could not take the mirror's keys back from ${claudeJson}: ${claudeJson} cannot be parsed`,
      `left ${mcp}, which holds keys the mirror copied and changed there since`,
    ]);
    expect(out).toMatchObject({ result: 'actions', actions: ['ssh trift.test, then remove them by hand'] });
    expect(registry.get('trift')).toBeUndefined();
  });

  it('shows the keys the far uninstall took back as done, in its words and an earlier release\'s', async () => {
    const blobs = `removed 2 unapplied copies of the agent setup left in ${HOME}/.svall`;
    ssh.reply(['uninstall'], { stdout: `took 1 key Svall copied out of ${HOME}/.claude.json\ntook 1 key the mirror copied out of ${HOME}/.codex/config.toml\n${blobs}\nremoved ${HOME}/.svall/phone.json, the phone keys its home copied\nremoved ${BASE}/current\n` });
    expect(await removeHost('trift', {}, deps({ registry: registered('trift.test') }))).toEqual({ result: 'ready', actions: [] });
    expect(step('keys').at(-1)).toMatchObject({
      status: 'ok', detail: 'copied keys removed from 4 files',
      raw: `took 1 key Svall copied out of ${HOME}/.claude.json\ntook 1 key the mirror copied out of ${HOME}/.codex/config.toml\n${blobs}\nremoved ${HOME}/.svall/phone.json, the phone keys its home copied`,
    });
  });

  it('uninstalls nothing on a machine that answers as another than the registry names, as an alias that now leads elsewhere', async () => {
    ssh.reply(['version', '--json'], { stdout: JSON.stringify({ release: '1.2.3', protocol: PROTOCOL_VERSION, machineId: OTHER_MAC }, null, 2) });
    ssh.reply(['uninstall'], { stdout: 'removed\n' });
    const registry = registered('trift.test');
    const out = await removeHost('trift', {}, deps({ registry }));
    expect(out.result).toBe('actions');
    expect(step('uninstall').at(-1)).toMatchObject({ status: 'fail', detail: 'trift.test now reaches another machine than trift', raw: expect.stringContaining(`trift.test now reaches machine ${OTHER_MAC}, not trift (${REMOTE})`) });
    expect(ssh.remoteCalls().some((w) => w.includes('uninstall'))).toBe(false);
    expect(registry.get('trift')).toBeDefined();
  });

  it('removes a worker of this fleet that still names the home the fleet left', async () => {
    ssh.clearReplies();
    const far = path.join(work, 'far');
    const base = `${far}/.local/share/svall`;
    fs.mkdirSync(`${base}/current/bin`, { recursive: true });
    fs.writeFileSync(`${base}/current/bin/svall`, `#!/bin/sh\ncase "$1" in version) printf '%s\\n' '${JSON.stringify({ machineId: REMOTE }, null, 2)}' ;; uninstall) echo removed ;; esac\n`, { mode: 0o755 });
    fs.mkdirSync(path.join(far, '.svall'), { recursive: true });
    fs.writeFileSync(path.join(far, '.svall', 'worker.json'), JSON.stringify({ homeMachineId: OTHER_MAC, homeName: 'bea-mbp', fleetId: FLEET, token: TOKEN }));
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.add({ name: 'trift', ssh: 'trift.test', platform: 'linux', arch: 'arm64', home: far, svallBase: base }, REMOTE);
    ssh.execute({});
    expect((await removeHost('trift', {}, deps({ registry }))).stopped).toBeUndefined();
    expect(registry.get('trift')).toBeUndefined();
  });

  it('uninstalls nothing on a machine where a fleet home serves another Mac, or whose fleet homes cannot be read, as svall uninstall there stops every fleet on it', async () => {
    ssh.clearReplies();
    const far = path.join(work, 'far');
    const base = `${far}/.local/share/svall`;
    fs.mkdirSync(`${base}/current/bin`, { recursive: true });
    fs.writeFileSync(`${base}/current/bin/svall`, `#!/bin/sh\ncase "$1" in version) printf '%s\\n' '${JSON.stringify({ machineId: REMOTE }, null, 2)}' ;; uninstall) echo removed ;; esac\n`, { mode: 0o755 });
    const serving = (dir: string, worker: object) => {
      fs.mkdirSync(path.join(far, dir), { recursive: true });
      fs.writeFileSync(path.join(far, dir, 'worker.json'), JSON.stringify({ ...worker, token: TOKEN }, null, 2));
    };
    serving('.svall', SERVES);
    serving('.svall-work', { homeMachineId: OTHER_MAC, homeName: 'bea-mbp', fleetId: OTHER_FLEET });
    fs.mkdirSync(path.join(far, '.svall-idle'));
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.add({ name: 'trift', ssh: 'trift.test', platform: 'linux', arch: 'arm64', home: far, svallBase: base }, REMOTE);
    ssh.execute({});
    const action = 'forget it here with svall host remove trift --forget, or uninstall there once nothing else uses it: ssh trift.test, then svall uninstall';
    const unread = 'cannot tell whether trift runs another fleet; uninstalling stops every fleet there';
    const refused = async (detail: string, raw?: unknown) => {
      events.length = 0;
      expect(await removeHost('trift', {}, deps({ registry }))).toEqual({ result: 'actions', stopped: 'uninstall', actions: [action] });
      expect(step('uninstall').at(-1)).toMatchObject({ status: 'fail', detail, action, ...(raw !== undefined && { raw }) });
      expect(ssh.remoteCalls().some((w) => w.includes('uninstall'))).toBe(false);
      expect(registry.get('trift')).toBeDefined();
    };

    await refused('trift also runs robots for bea-mbp; uninstalling stops them too');
    for (const text of [`{"homeMachineId": "${OTHER_MAC}", "tok`, 'null', '{"homeName": "bea-mbp"}']) {
      fs.writeFileSync(path.join(far, '.svall-work', 'worker.json'), text);
      await refused(unread, `${far}/.svall-work/worker.json cannot be read`);
    }
    fs.rmSync(path.join(far, '.svall-work', 'worker.json'));
    fs.mkdirSync(path.join(far, '.svall-work', 'worker.json'));
    await refused(unread, expect.stringMatching(/^the worker\.json files there exited 1: /));

    fs.rmSync(path.join(far, '.svall-work'), { recursive: true });
    // the private fleet there serves another Mac, and this Mac's fleet is a named one
    serving('.svall', { homeMachineId: OTHER_MAC, homeName: 'bea-mbp', fleetId: OTHER_FLEET });
    serving('.svall-work', SERVES);
    await refused('trift also runs robots for bea-mbp; uninstalling stops them too');

    serving('.svall', SERVES);
    expect(await removeHost('trift', {}, deps({ registry }))).toEqual({ result: 'ready', actions: [] });
    expect(ssh.remoteCalls().filter((w) => w.includes('uninstall'))).toEqual([[`${base}/current/bin/svall`, 'uninstall']]);
    expect(registry.get('trift')).toBeUndefined();
  });

  it('keeps a machine another process listed while the uninstall ran', async () => {
    ssh.reply(['uninstall'], { stdout: 'removed\n' });
    const registry = registered('trift.test');
    registry.save();
    const openMaster = (destination: string) => {
      const other = MachineRegistry.load(path.join(work, 'config'));
      other.add({ name: 'vault', ssh: 'vault.test', platform: 'linux', arch: 'arm64', home: HOME, svallBase: BASE }, OTHER_MAC);
      other.save();
      return deps().openMaster(destination);
    };
    expect((await removeHost('trift', {}, deps({ registry, openMaster }))).result).toBe('ready');
    const saved = MachineRegistry.load(path.join(work, 'config'));
    expect(saved.get('trift')).toBeUndefined();
    expect(saved.get('vault')?.id).toBe(OTHER_MAC);
  });

  it('drops the route of a machine Svall is already gone from, and keeps it where an install, a unit or another machine is there', async () => {
    ssh.clearReplies();
    const far = path.join(work, 'far');
    const base = `${far}/.local/share/svall`;
    fs.mkdirSync(`${base}/current/bin`, { recursive: true });
    fs.writeFileSync(`${base}/current/bin/svall`, '#!/bin/sh\nexec /nowhere/node\n', { mode: 0o755 });
    const registry = MachineRegistry.load(path.join(work, 'config'));
    registry.add({ name: 'trift', ssh: 'trift.test', platform: 'linux', arch: 'arm64', home: far, svallBase: base }, REMOTE);
    registry.save();
    ssh.execute({});

    expect(await removeHost('trift', {}, deps({ registry }))).toMatchObject({ result: 'actions', stopped: 'uninstall' });
    expect(step('uninstall').at(-1)).toMatchObject({ status: 'fail', detail: 'stopped with an error' });
    expect(registry.get('trift')).toBeDefined();

    fs.rmSync(base, { recursive: true });
    const unit = path.join(far, '.config/systemd/user/svall-svalld@private.service');
    const id = path.join(far, '.config/svall/machine.json');
    for (const file of [unit, id]) fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(id, JSON.stringify({ id: REMOTE }));
    fs.writeFileSync(unit, '');
    expect(await removeHost('trift', {}, deps({ registry }))).toMatchObject({ stopped: 'uninstall' });
    fs.rmSync(unit);
    fs.writeFileSync(id, JSON.stringify({ id: OTHER_MAC }));
    expect(await removeHost('trift', {}, deps({ registry }))).toMatchObject({ stopped: 'uninstall' });
    expect(registry.get('trift')).toBeDefined();

    fs.writeFileSync(id, JSON.stringify({ id: REMOTE }));
    expect(await removeHost('trift', {}, deps({ registry }))).toEqual({ result: 'ready', actions: [] });
    expect(step('uninstall').at(-1)).toMatchObject({ status: 'ok', detail: 'Svall was already gone' });
    expect(registry.get('trift')).toBeUndefined();
  });

  it('keeps the route of a machine whose uninstall outlasts ssh, and says it may still finish there', async () => {
    ssh.reply(['uninstall'], { code: 255 });
    const registry = registered('trift.test');
    expect(await removeHost('trift', {}, deps({ registry }))).toMatchObject({ result: 'actions', stopped: 'uninstall' });
    expect(step('uninstall').at(-1)).toMatchObject({ status: 'fail', detail: 'did not finish', action: expect.stringContaining('it may still finish there') });
    expect(registry.get('trift')).toBeDefined();
  });

  it('keeps the route for a machine it cannot reach', async () => {
    const registry = registered('refused.test');
    const out = await removeHost('trift', {}, deps({ registry }));
    expect(out.result).toBe('actions');
    expect(registry.get('trift')).toBeDefined();
    expect(step('uninstall').at(-1)).toMatchObject({ detail: 'trift is not reachable', action: 'svall host remove trift --forget drops it from the list and leaves it as it is', raw: expect.stringContaining('refused.test') });
  });

  it('forgets a machine it could reach without touching it', async () => {
    ssh.reply(['uninstall'], { stdout: 'removed\n' });
    const registry = registered('trift.test');
    const out = await removeHost('trift', { forget: true }, deps({ registry }));
    expect(registry.get('trift')).toBeUndefined();
    expect(ssh.calls()).toEqual([]);
    // a forget that went through leaves nothing to do, so it ends ready and exits 0
    expect(out).toEqual({ result: 'ready', actions: [] });
    expect(step('uninstall').at(-1)).toMatchObject({ status: 'skip', detail: 'left as it is; Svall stays on trift' });
  });

  it('reports a far uninstall that failed for itself with its exit and what it said, not as a machine out of reach', async () => {
    const stderr = ['svall: tmux refused to stop the fleet', ...Array.from({ length: 10 }, (_, n) => `could not stop svall-svalld@work-${n}.service: unit still running`)].join('\n');
    ssh.reply(['uninstall'], { stderr, code: 1 });
    const registry = registered('trift.test');
    const out = await removeHost('trift', {}, deps({ registry }));
    expect(out.result).toBe('actions');
    const failed = step('uninstall').at(-1);
    expect(failed).toMatchObject({ status: 'fail', detail: 'stopped with an error', raw: `svall uninstall exited 1 on trift.test: ${stderr}` });
    expect(failed?.action).toContain('ssh trift.test, then finish the uninstall by hand');
    expect(registry.get('trift')).toBeDefined();
  });

  const fleetAt = (name: string, o: { gateway?: string; owner?: string } = {}): string => {
    const home = path.join(work, name);
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'fleet.json'), JSON.stringify({ id: FLEET, ...(o.gateway ? { gatewayMachineId: o.gateway } : {}) }));
    if (o.owner) fs.writeFileSync(path.join(home, 'owner.json'), JSON.stringify({ fleetId: FLEET, generation: 2, ownerMachineId: o.owner }));
    return home;
  };
  const gatewayOf = (home: string): string | undefined =>
    (JSON.parse(fs.readFileSync(path.join(home, 'fleet.json'), 'utf8')) as { gatewayMachineId?: string }).gatewayMachineId;

  it('remove runs svall uninstall there with no flag before it drops the registry entry, and leaves this Mac\'s fleet.json as it is', async () => {
    ssh.reply(['uninstall'], { stdout: 'removed\n' });
    const registry = registered('trift.test');
    const mine = fleetAt('.svall', { gateway: REMOTE, owner: MAC });
    const out = await removeHost('trift', {}, deps({ registry }));
    expect(out.result).toBe('ready');
    expect(ssh.remoteCalls().find((a) => a.includes('uninstall'))).toEqual([SVALL, 'uninstall']);
    expect(events.filter((e) => e.status !== 'start').map((e) => e.step)).toEqual(['machine', 'uninstall', 'registry']);
    expect(registry.get('trift')).toBeUndefined();
    expect(gatewayOf(mine)).toBe(REMOTE);
  });

  it("has the fleet's daemon drop its record of a removed machine, and goes on when it keeps it", async () => {
    ssh.reply(['uninstall'], { stdout: 'removed\n' });
    const forgetRecord = vi.fn(() => Promise.reject(new Error('1 robot is recorded on trift: ada; delete it first')));
    expect((await removeHost('trift', {}, deps({ registry: registered('trift.test'), forgetRecord }))).result).toBe('ready');
    expect(forgetRecord).toHaveBeenCalledWith(REMOTE);
  });

  it('forgets a worker the fleet records and no registry here lists, with its token, and touches nothing there', async () => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    const paths = resolvePaths(fleet);
    issueToken(paths, REMOTE);
    const recorded = vi.fn(() => Promise.resolve({ id: REMOTE, name: 'vault' }));
    const forgetRecord = vi.fn(() => Promise.resolve());
    expect(await removeHost('vault', {}, deps({ registry, recorded, forgetRecord }))).toEqual({ result: 'ready', actions: [] });
    expect(recorded).toHaveBeenCalledWith('vault');
    expect(forgetRecord.mock.calls).toEqual([[REMOTE, true], [REMOTE, false]]);
    expect(tokenFor(paths, REMOTE)).toBeUndefined();
    expect(ssh.calls()).toEqual([]);
    expect(step('registry').at(-1)).toMatchObject({ status: 'ok', detail: 'forgotten; left as it is' });
  });

  it("asks the fleet's daemon first, so a recorded worker it keeps, as one a robot is moving to, keeps its token, ticks and record", async () => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    const paths = resolvePaths(fleet);
    issueToken(paths, REMOTE);
    fs.writeFileSync(paths.mirrorConsent, JSON.stringify({ [REMOTE]: ['claude:settings#env.A'] }));
    const forgetRecord = vi.fn((_m: string, check?: boolean) => Promise.reject(new Error(`1 robot is recorded on vault: ada; delete it first${check ? '' : ' (late)'}`)));
    const out = await removeHost('vault', { forget: true }, deps({ registry, recorded: () => Promise.resolve({ id: REMOTE, name: 'vault' }), forgetRecord }));
    expect(out.result).toBe('actions');
    expect(step('machine').at(-1)).toMatchObject({ status: 'fail', detail: '1 robot is recorded on vault: ada', action: 'delete it first' });
    expect(forgetRecord.mock.calls).toEqual([[REMOTE, true]]);
    expect(tokenFor(paths, REMOTE)).toBeDefined();
    expect(JSON.parse(fs.readFileSync(paths.mirrorConsent, 'utf8'))).toEqual({ [REMOTE]: ['claude:settings#env.A'] });
  });

  it('keeps the record of a recorded worker until its token and ticks are taken back, and forgets it on a retry once they can be', async () => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    const paths = resolvePaths(fleet);
    issueToken(paths, REMOTE);
    const forgetRecord = vi.fn((_m: string, _check?: boolean) => Promise.resolve());
    const forgot = () => forgetRecord.mock.calls.filter(([, check]) => !check);
    const run = () => removeHost('vault', {}, deps({ registry, recorded: () => Promise.resolve({ id: REMOTE, name: 'vault' }), forgetRecord }));

    fs.chmodSync(paths.workersFile, 0o000);
    expect((await run()).result).toBe('actions');
    expect(step('registry').at(-1)).toMatchObject({ status: 'fail', detail: `its access could not be taken back: ${paths.workersFile} cannot be changed`, action: 'fix it, then forget vault again' });
    expect(forgot()).toEqual([]);
    fs.chmodSync(paths.workersFile, 0o600);

    fs.writeFileSync(paths.mirrorConsent, '{ not json');
    events.length = 0;
    expect((await run()).result).toBe('actions');
    expect(step('registry').at(-1)).toMatchObject({ status: 'fail', detail: `its ticks could not be taken back: ${paths.mirrorConsent} cannot be read` });
    expect(tokenFor(paths, REMOTE)).toBeUndefined();
    expect(forgot()).toEqual([]);

    fs.writeFileSync(paths.mirrorConsent, JSON.stringify({ [REMOTE]: ['claude:settings#env.A'] }));
    events.length = 0;
    expect(await run()).toEqual({ result: 'ready', actions: [] });
    expect(forgot()).toEqual([[REMOTE, false]]);
    expect(JSON.parse(fs.readFileSync(paths.mirrorConsent, 'utf8'))).toEqual({});
  });

  it("says to upgrade a fleet's daemon too old to forget a machine, before anything is taken back", async () => {
    const registry = MachineRegistry.load(path.join(work, 'config'));
    const paths = resolvePaths(fleet);
    issueToken(paths, REMOTE);
    const older = () => Promise.reject(new ApiError('unknown_method', 'unknown method machines.forget'));
    expect((await removeHost('vault', {}, deps({ registry, recorded: () => Promise.resolve({ id: REMOTE, name: 'vault' }), forgetRecord: older }))).result).toBe('actions');
    expect(step('machine').at(-1)).toMatchObject({ status: 'fail', detail: "this fleet's daemon runs an older Svall, which cannot forget a machine", action: 'upgrade it to this release, then forget vault again' });
    expect(tokenFor(paths, REMOTE)).toBeDefined();
  });

  it('leaves the record of a removed machine whose token here could not be taken back', async () => {
    ssh.reply(['uninstall'], { stdout: 'removed\n' });
    const paths = resolvePaths(fleet);
    issueToken(paths, REMOTE);
    fs.chmodSync(paths.workersFile, 0o000);
    const forgetRecord = vi.fn(() => Promise.resolve());
    try {
      await removeHost('trift', {}, deps({ registry: registered('trift.test'), forgetRecord }));
    } finally { fs.chmodSync(paths.workersFile, 0o600); }
    expect(forgetRecord).not.toHaveBeenCalled();
  });

  it('forgets an unreachable machine and says the remote was left alone', async () => {
    const registry = registered('refused.test');
    const out = await removeHost('trift', { forget: true }, deps({ registry }));
    expect(registry.get('trift')).toBeUndefined();
    expect(out.result).toBe('ready');
    expect(step('uninstall').at(-1)).toMatchObject({ status: 'skip', detail: 'left as it is; Svall stays on trift' });
  });
});
