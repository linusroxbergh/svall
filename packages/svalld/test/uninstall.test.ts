import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  claudeHooksCurrent, codexInstalled, hookCommand, mergeHooks, mergeStatusLine, statusWrapper, unmergeHooks, unmergeStatusLine,
} from '../src/agent-hooks.js';
import { codexPaths } from '../src/codex/install.js';
import { sha256Hex } from '../src/hash.js';
import { installOpencodePlugin, opencodePaths } from '../src/opencode/install.js';
import { realDeps } from '../src/mobile.js';
import type { Run } from '../src/linux/service.js';
import { machineId } from '../src/machine.js';
import { BUNDLE_ID, LAUNCHD_LABEL } from '../src/profile.js';
import { bundleRuntime, checkoutRuntime } from '../src/runtime.js';
import { runSetup, shimText } from '../src/setup.js';
import { pathRecordFile, setupPath, startupFile } from '../src/setup-path.js';
import { seedTrust, trustRecordFile } from '../src/placement/trust.js';
import { fleetHomes } from '../src/fleet-homes.js';
import { appQuit, fleetData, purge, quitApp, runUninstall, type AppQuit } from '../src/uninstall.js';
import { cleanHomes, hasTmux, makeHome, waitFor } from './helpers.js';

afterEach(() => { vi.unstubAllEnvs(); cleanHomes(); });
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const script = '/h/.svall/hooks/agent-hook.mjs';
const statusScript = '/h/.svall/hooks/claude-status.mjs';
const hook = hookCommand('/n/node', script, 'claude');
const status = statusWrapper('/n/node', statusScript);
const noTailscale = realDeps(() => Promise.reject(new Error('no tailscale')));
// no test has an app open to quit, so one that tries fails
const noApp: AppQuit = { isApp: () => false, quit: () => Promise.reject(new Error('quit an app that is not open')), wait: async () => {} };

describe('unmergeHooks', () => {
  it('removes only Svall entries and the groups and events they leave empty', () => {
    const mine = { hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'keep.sh' }] }] }, model: 'x' };
    expect(unmergeHooks(mergeHooks(mine, hook, script), script)).toEqual(mine);
    expect(unmergeHooks(mergeHooks({}, hook, script), script)).toEqual({});
  });

  it('keeps a hook of yours that shares a group with an Svall entry', () => {
    const shared = { hooks: { Stop: [{ matcher: '*', hooks: [{ type: 'command', command: hook }, { type: 'command', command: 'mine.sh' }] }] } };
    expect(unmergeHooks(shared, script)).toEqual({ hooks: { Stop: [{ matcher: '*', hooks: [{ type: 'command', command: 'mine.sh' }] }] } });
  });
});

describe('unmergeStatusLine', () => {
  it('gives back the statusline setup wrapped, with its other keys', () => {
    const mine = { statusLine: { type: 'command', command: "ccstatusline --it's", padding: 1 } };
    expect(unmergeStatusLine(mergeStatusLine(mine, status, statusScript), statusScript)).toEqual(mine);
  });

  it('removes a wrapper that wrapped nothing, and leaves a statusline of your own alone', () => {
    expect(unmergeStatusLine(mergeStatusLine({}, status, statusScript), statusScript)).toEqual({});
    const mine = { statusLine: { type: 'command', command: 'ccstatusline' } };
    expect(unmergeStatusLine(mine, statusScript)).toEqual(mine);
  });
});

function installed() {
  const root = makeHome();
  const home = path.join(root, '.svall');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ home: { cwd: path.join(home, 'home') } }));
  const settingsPath = path.join(root, '.claude', 'settings.json');
  const mine = { hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'keep.sh' }] }] }, statusLine: { type: 'command', command: 'ccstatusline' } };
  fs.mkdirSync(path.dirname(settingsPath));
  fs.writeFileSync(settingsPath, JSON.stringify(mine));
  const launchAgentsDir = path.join(root, 'LaunchAgents');
  const shimDir = path.join(root, 'bin');
  return { root, home, settingsPath, mine, launchAgentsDir, shimDir, o: { home, homes: [home], settingsPath, settingsPaths: [settingsPath], launchAgentsDir, shimDir, runtime: checkoutRuntime(repoRoot), launchctl: false, codex: codexPaths({ CODEX_HOME: path.join(root, '.codex') }), opencode: opencodePaths({ XDG_CONFIG_HOME: path.join(root, '.config'), XDG_DATA_HOME: path.join(root, '.local/share') }), mobile: noTailscale, app: noApp } };
}

describe('fleetHomes', () => {
  it('lists only this variant\'s fleet homes', () => {
    const u = fs.mkdtempSync(path.join(os.tmpdir(), 'u-'));
    for (const d of ['.svall', '.svall-work', '.svall-dev', '.svall-dev-x']) {
      fs.mkdirSync(path.join(u, d)); fs.writeFileSync(path.join(u, d, 'config.json'), '{}');
    }
    expect(fleetHomes(u).map((h) => path.basename(h))).toEqual(['.svall', '.svall-work']);
  });

  it('counts a home whose split stopped between moving config.json aside and writing fleet.json', () => {
    const u = makeHome();
    fs.mkdirSync(path.join(u, '.svall-work'));
    fs.writeFileSync(path.join(u, '.svall-work', 'config.json.bak'), '{}');
    expect(fleetHomes(u)).toEqual([path.join(u, '.svall-work')]);
  });

  it('lists a fleet whose home is named for a command svall keeps, which no -p reaches but uninstall still stops', () => {
    const u = makeHome();
    for (const d of ['.svall-host', '.svall-fleet', '.svall-robot', '.svall-work', '.svall-gateway', '.svall-help', '.svall-status']) fs.mkdirSync(path.join(u, d));
    for (const d of ['.svall-host', '.svall-fleet', '.svall-robot', '.svall-work', '.svall-help', '.svall-status']) fs.writeFileSync(path.join(u, d, 'fleet.json'), '{}');
    // no fleet can be named help or status, so such a folder is the user's
    expect(fleetHomes(u).map((h) => path.basename(h))).toEqual(['.svall-fleet', '.svall-host', '.svall-robot', '.svall-work']);
    expect(fleetData({ homedir: u, appDests: [], fromApp: true })).toEqual(fleetHomes(u));
  });
});

describe('runUninstall', () => {
  it('cleans owned PATH, permissions and mission-control trust while retaining chosen-project trust', async () => {
    const f = installed();
    const claude = path.dirname(f.settingsPath);
    vi.stubEnv('CLAUDE_CONFIG_DIR', claude);
    fs.mkdirSync(f.o.codex.dir, { recursive: true });
    const recordFile = trustRecordFile(f.home);
    const mission = path.join(f.home, 'home');
    const project = path.join(f.root, 'project');
    for (const kind of ['claude', 'codex'] as const) {
      const options = { agentHome: kind === 'claude' ? claude : f.o.codex.dir, homedir: f.root, agentRunning: async () => false, waitMs: 1000, create: true };
      await seedTrust(kind, mission, { ...options, recordFile });
      await seedTrust(kind, project, options);
    }
    await runSetup({ ...f.o, agents: ['claude', 'codex'], svallPermissions: true });
    const profile = startupFile(f.root, '/bin/bash')!;
    setupPath(profile, f.shimDir, false, false, pathRecordFile(f.home));
    await runUninstall({ ...f.o, userHome: f.root });
    expect(fs.existsSync(profile)).toBe(false);
    expect(fs.existsSync(pathRecordFile(f.home))).toBe(false);
    expect(fs.existsSync(recordFile)).toBe(false);
    expect(fs.existsSync(path.join(f.o.codex.dir, 'rules/svall.rules'))).toBe(false);
    expect(fs.existsSync(path.join(claude, 'svall-permissions.json'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))).toEqual(f.mine);
    const trust = JSON.parse(fs.readFileSync(path.join(claude, '.claude.json'), 'utf8')).projects;
    expect(Object.keys(trust)).toEqual([fs.realpathSync(f.root) + '/project']);
    const codex = fs.readFileSync(f.o.codex.config, 'utf8');
    expect(codex).toContain('/project');
    expect(codex).not.toContain('/home"]');
  });

  it('rejects an unowned Codex rules destination before setup changes hooks or startup files', async () => {
    const f = installed();
    fs.mkdirSync(path.join(f.o.codex.dir, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(f.o.codex.dir, 'rules/svall.rules'), '# mine\n');
    const profile = path.join(f.root, '.zshrc');
    fs.writeFileSync(profile, '# mine\n');
    const before = fs.readFileSync(f.settingsPath, 'utf8');
    await expect(runSetup({ ...f.o, agents: ['claude', 'codex'], svallPermissions: true, pathFile: profile }))
      .rejects.toThrow('not managed by Svall');
    expect(fs.readFileSync(f.settingsPath, 'utf8')).toBe(before);
    expect(fs.readFileSync(profile, 'utf8')).toBe('# mine\n');
    expect(fs.existsSync(f.shimDir)).toBe(false);
  });

  it('takes back a key a fleet\'s mirror copied into the agent files its daemons write, by that fleet\'s record', async () => {
    const f = installed();
    const claudeDir = path.join(f.root, 'agent/.claude');
    vi.stubEnv('CLAUDE_CONFIG_DIR', claudeDir);
    const claudeJson = path.join(claudeDir, '.claude.json');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(claudeJson, JSON.stringify({ mcpServers: { linear: { command: 'npx', env: { LINEAR_API_KEY: 'lin_fake_1234567890' } } } }));
    const record = JSON.stringify(['.claude.json', 'mcpServers', 'linear', 'env', 'LINEAR_API_KEY']);
    fs.mkdirSync(path.join(f.home, 'cache'));
    fs.writeFileSync(path.join(f.home, 'cache/mirror-state.json'), JSON.stringify({
      files: {}, docs: {}, servers: {}, secrets: { [record]: sha256Hex('lin_fake_1234567890') }, bare: { [record]: { value: '${LINEAR_API_KEY}' } },
    }));
    expect(await runUninstall(f.o)).toContain(`took 1 key Svall copied out of ${claudeJson}`);
    expect(JSON.parse(fs.readFileSync(claudeJson, 'utf8')).mcpServers.linear.env).toEqual({ LINEAR_API_KEY: '${LINEAR_API_KEY}' });
  });

  it('removes the phone keys a worker\'s home copied there, and says so as host remove reads it', async () => {
    const { o, home } = installed();
    const phone = path.join(home, 'phone.json');
    fs.writeFileSync(phone, '{}', { mode: 0o600 });
    const lines = await runUninstall(o);
    expect(lines).toContain(`removed ${phone}, the phone keys its home copied`);
    expect(fs.existsSync(phone)).toBe(false);
  });

  it('removes the OpenCode plugin', async () => {
    const { o } = installed();
    installOpencodePlugin(o.opencode);
    expect(await runUninstall(o)).toContain(`removed ${o.opencode.plugin}`);
    expect(fs.existsSync(o.opencode.plugin)).toBe(false);
  });

  it('writes the codex hooks beside the user own, once, and takes back only its own', async () => {
    const f = installed();
    const hooksFile = f.o.codex.hooks;
    const mine = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine.sh' }] }] } };
    fs.mkdirSync(f.o.codex.dir);
    fs.writeFileSync(hooksFile, JSON.stringify(mine));

    const first = await runSetup(f.o);
    expect(first.some((l) => l.includes('/hooks'))).toBe(true);
    expect(codexInstalled(JSON.parse(fs.readFileSync(hooksFile, 'utf8')), path.join(f.home, 'hooks/agent-hook.mjs'))).toBe(true);
    // codex skills and rules are rewritten every run; only the hooks write is once
    expect((await runSetup(f.o)).some((l) => l.includes('codex') && !l.startsWith('home codex'))).toBe(false);

    await runUninstall(f.o);
    expect(JSON.parse(fs.readFileSync(hooksFile, 'utf8'))).toEqual(mine);
  });

  it('changes nothing when the codex hooks file is not JSON, on the way in or out', async () => {
    const f = installed();
    fs.mkdirSync(f.o.codex.dir);
    fs.writeFileSync(f.o.codex.hooks, '{ "hooks": ');
    await expect(runSetup(f.o)).rejects.toThrow(`${f.o.codex.hooks} is not valid JSON`);
    expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))).toEqual(f.mine);
    expect(fs.existsSync(f.shimDir)).toBe(false);

    fs.rmSync(f.o.codex.hooks);
    await runSetup(f.o);
    const set = fs.readFileSync(f.settingsPath, 'utf8');
    fs.writeFileSync(f.o.codex.hooks, '{ "hooks": ');
    await expect(runUninstall(f.o)).rejects.toThrow('is not valid JSON');
    expect(fs.readFileSync(f.settingsPath, 'utf8')).toBe(set);
  });

  it('takes back nothing while a file linked into a read-only folder holds its hooks, and the rest once it does not', async () => {
    const f = installed();
    fs.mkdirSync(f.o.codex.dir);
    await runSetup(f.o);
    const set = fs.readFileSync(f.settingsPath, 'utf8');
    const store = path.join(f.root, 'store');
    fs.mkdirSync(store);
    const link = (text: string) => {
      fs.rmSync(f.o.codex.hooks);
      fs.chmodSync(store, 0o755);
      fs.writeFileSync(path.join(store, 'hooks.json'), text);
      fs.chmodSync(store, 0o555);
      fs.symlinkSync(path.join(store, 'hooks.json'), f.o.codex.hooks);
    };
    const plist = path.join(f.launchAgentsDir, 'io.github.linusroxbergh.svall.svalld.plist');
    try {
      link(fs.readFileSync(f.o.codex.hooks, 'utf8'));
      await expect(runUninstall(f.o)).rejects.toThrow(`${f.o.codex.hooks} links to`);
      expect(fs.readFileSync(f.settingsPath, 'utf8')).toBe(set);
      expect(fs.existsSync(plist)).toBe(true);
      link('{}');
      await runUninstall(f.o);
      expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))).toEqual(f.mine);
      expect(fs.existsSync(plist)).toBe(false);
      expect(fs.existsSync(path.join(f.shimDir, 'svall'))).toBe(false);
    } finally {
      fs.chmodSync(store, 0o755);
    }
  });

  it('leaves a machine without codex alone', async () => {
    const f = installed();
    await runSetup(f.o);
    await runUninstall(f.o);
    expect(fs.existsSync(f.o.codex.dir)).toBe(false);
  });

  it('removes a codex hooks file that held only its hooks', async () => {
    const f = installed();
    fs.mkdirSync(f.o.codex.dir);
    await runSetup(f.o);
    expect(await runUninstall(f.o)).toContain(`removed ${f.o.codex.hooks}`);
    expect(fs.readdirSync(f.o.codex.dir)).toEqual([]);
  });

  it('removes a Claude settings file that setup made, even once it is read-only', async () => {
    const f = installed();
    fs.rmSync(f.settingsPath);
    await runSetup(f.o);
    fs.chmodSync(f.settingsPath, 0o444);
    expect(await runUninstall(f.o)).toContain(`removed ${f.settingsPath}`);
    expect(fs.existsSync(f.settingsPath)).toBe(false);
  });

  it('keeps what an agent writes into its settings while the app quits', async () => {
    const f = installed();
    fs.rmSync(f.settingsPath);
    await runSetup(f.o);
    fs.writeFileSync(path.join(f.home, 'app.pid'), `101\t${f.home}`);
    let open = true;
    const app: AppQuit = {
      isApp: () => open,
      quit: async () => {
        const s = JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'));
        fs.writeFileSync(f.settingsPath, JSON.stringify({ ...s, model: 'opus' }));
      },
      wait: async () => { open = false; },
    };
    await runUninstall({ ...f.o, app });
    expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))).toEqual({ model: 'opus' });
  });

  it('quits each open window once by its pid, waiting for it to go before the next, and before it takes anything back', async () => {
    const f = installed();
    await runSetup(f.o);
    const work = path.join(f.root, '.svall-work');
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, 'config.json'), '{}');
    fs.writeFileSync(path.join(f.home, 'app.pid'), `101\t${f.home}`);
    fs.writeFileSync(path.join(work, 'app.pid'), `102\t${work}`);
    const plist = path.join(f.launchAgentsDir, `${LAUNCHD_LABEL}.plist`);
    const open = new Set([101, 102]);
    const asked: [number, boolean, boolean][] = [];
    let waits = 0;
    // each window takes a few seconds to answer, as one asking about unsaved edits would; the mark in its home has it skip the question
    const app: AppQuit = {
      isApp: (pid) => open.has(pid),
      quit: async (pid) => { asked.push([pid, fs.existsSync(plist), fs.existsSync(path.join(pid === 101 ? f.home : work, 'quit-quietly'))]); },
      wait: async () => { if (++waits % 5 === 0) open.delete(asked[asked.length - 1][0]); },
    };
    const lines = await runUninstall({ ...f.o, homes: [f.home, work], app });
    expect(asked).toEqual([[101, true, true], [102, true, true]]);
    expect(fs.existsSync(path.join(work, 'quit-quietly'))).toBe(false);
    expect(waits).toBe(10);
    expect(lines[0]).toBe('quit Svall');

    // one that stays, as after Cancel, is asked once and stops the run before anything is taken back
    const g = installed();
    await runSetup(g.o);
    fs.writeFileSync(path.join(g.home, 'app.pid'), `101\t${g.home}`);
    let quits = 0;
    let waited = 0;
    const stays: AppQuit = { isApp: (pid) => pid === 101, quit: async () => { quits++; }, wait: async () => { waited++; } };
    await expect(runUninstall({ ...g.o, app: stays })).rejects.toThrow('Svall did not quit within 60 s, so nothing was changed');
    expect([quits, waited]).toEqual([1, 60]);
    expect(fs.existsSync(path.join(g.launchAgentsDir, `${LAUNCHD_LABEL}.plist`))).toBe(true);

    // a quit macOS will not pass on stops the run at once, with the reason
    const refused: AppQuit = { ...stays, quit: () => Promise.reject(new Error('Not authorized to send Apple events to Svall. (-1743)')) };
    await expect(runUninstall({ ...g.o, app: refused }))
      .rejects.toThrow('could not ask Svall to quit (Not authorized to send Apple events to Svall. (-1743)), so nothing was changed');
    expect(waited).toBe(60);
    // a mark left behind would have the user's own next quit skip the question
    expect(fs.existsSync(path.join(g.home, 'quit-quietly'))).toBe(false);

    // a pid the file names for another home is some other fleet's
    fs.writeFileSync(path.join(g.home, 'app.pid'), `101\t/elsewhere/.svall`);
    expect(await runUninstall({ ...g.o, app: stays })).toContain(`removed ${path.join(g.launchAgentsDir, `${LAUNCHD_LABEL}.plist`)}`);
    expect(quits).toBe(1);
  });

  it('does not quit the app that asked for the uninstall', async () => {
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'u-'));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), 'u-'));
    fs.writeFileSync(path.join(a, 'app.pid'), `111\t${a}`);
    fs.writeFileSync(path.join(b, 'app.pid'), `222\t${b}`);
    const quit: number[] = [];
    const open = new Set([111, 222]);
    const app: AppQuit = { isApp: (pid) => open.has(pid), quit: async (pid) => { quit.push(pid); open.delete(pid); }, wait: async () => {} };
    await quitApp([a, b], app, 'svall uninstall', 111);
    expect(quit).toEqual([222]);
  });

  it('leaves the app and its Library data to the app when the app itself asked', () => {
    const u = fs.mkdtempSync(path.join(os.tmpdir(), 'u-'));
    fs.mkdirSync(path.join(u, 'Apps', 'Svall.app'), { recursive: true });
    fs.mkdirSync(path.join(u, 'Library', 'Caches', BUNDLE_ID), { recursive: true });
    const data = fleetData({ homedir: u, appDests: [path.join(u, 'Apps')], fromApp: true });
    expect(data).not.toContain(path.join(u, 'Apps', 'Svall.app'));
    expect(data).not.toContain(path.join(u, 'Library', 'Caches', BUNDLE_ID));
  });

  it('takes a pid that app.pid names but is not Svall for a window that crashed', async () => {
    const f = installed();
    await runSetup(f.o);
    fs.writeFileSync(path.join(f.home, 'app.pid'), `${process.pid}\t${f.home}`);
    expect(await runUninstall({ ...f.o, app: { ...noApp, isApp: appQuit.isApp } })).toContain(`removed ${path.join(f.launchAgentsDir, `${LAUNCHD_LABEL}.plist`)}`);
  });

  it('writes a codex hooks file that links elsewhere, rather than removing the link', async () => {
    const f = installed();
    fs.mkdirSync(f.o.codex.dir);
    await runSetup(f.o);
    const target = path.join(f.root, 'dotfiles', 'hooks.json');
    fs.mkdirSync(path.dirname(target));
    fs.renameSync(f.o.codex.hooks, target);
    fs.symlinkSync(target, f.o.codex.hooks);
    await runUninstall(f.o);
    expect(fs.lstatSync(f.o.codex.hooks).isSymbolicLink()).toBe(true);
    expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual({});
  });

  it('undoes what setup added to the machine and keeps the fleet', async () => {
    const f = installed();
    await runSetup(f.o);
    fs.writeFileSync(path.join(f.launchAgentsDir, 'io.github.linusroxbergh.svall.svalld.work.plist'), '<plist/>');
    fs.writeFileSync(path.join(f.launchAgentsDir, 'com.other.plist'), '<plist/>');
    fs.writeFileSync(path.join(f.shimDir, 'other'), 'x');

    const lines = await runUninstall(f.o);
    expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))).toEqual(f.mine);
    expect(fs.readdirSync(f.launchAgentsDir)).toEqual(['com.other.plist']);
    expect(fs.readdirSync(f.shimDir)).toEqual(['other']);
    expect(fs.existsSync(path.join(f.home, 'fleet.json'))).toBe(true);
    expect(lines).toContain(`removed ${path.join(f.launchAgentsDir, 'io.github.linusroxbergh.svall.svalld.work.plist')}`);

    // a second run has nothing of ours left to take back, so it writes nothing and backs nothing up
    expect(await runUninstall(f.o)).toEqual([]);
    expect(fs.readdirSync(path.dirname(f.settingsPath)).filter((n) => n.includes('.bak-'))).toHaveLength(2);
  });

  it('gives a settings file back as it was written: its key order, indent, escapes and missing trailing newline', async () => {
    const f = installed();
    const text = '{\n    "statusLine": {\n        "command": "ccstatusline",\n        "type": "command"\n    },\n    "model": "opus \\u2014 1m",\n    "hooks": {\n        "Stop": [\n            {\n                "matcher": "",\n                "hooks": [\n                    {\n                        "type": "command",\n                        "command": "keep.sh"\n                    }\n                ]\n            }\n        ]\n    }\n}';
    fs.writeFileSync(f.settingsPath, text);
    await runSetup(f.o);
    expect(fs.readFileSync(f.settingsPath, 'utf8')).not.toBe(text);
    await runUninstall(f.o);
    expect(fs.readFileSync(f.settingsPath, 'utf8')).toBe(text);
    const crlf = '{\r\n  "model": "opus"\r\n}\r\n';
    fs.writeFileSync(f.settingsPath, crlf);
    await runSetup(f.o);
    await runUninstall(f.o);
    expect(fs.readFileSync(f.settingsPath, 'utf8')).toBe(crlf);
  });

  it('leaves a settings file whose keys only stand in another order than its own as it is', async () => {
    const f = installed();
    await runSetup(f.o);
    const reversed = (v: unknown): unknown => (Array.isArray(v) ? v.map(reversed)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) : v);
    const reordered = `${JSON.stringify(reversed(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))), null, 2)}\n`;
    fs.writeFileSync(f.settingsPath, reordered);
    expect(claudeHooksCurrent(JSON.parse(reordered), f.home)).toBe(true);
    const backups = () => fs.readdirSync(path.dirname(f.settingsPath)).filter((n) => n.includes('.bak-')).length;
    const before = backups();
    await runSetup(f.o);
    expect(fs.readFileSync(f.settingsPath, 'utf8')).toBe(reordered);
    expect(backups()).toBe(before);
  });

  it('takes its hooks back from every Claude settings file it is given', async () => {
    const f = installed();
    await runSetup(f.o);
    const other = path.join(f.root, 'claude-config', 'settings.json');
    fs.mkdirSync(path.dirname(other));
    fs.copyFileSync(f.settingsPath, other);
    await runUninstall({ ...f.o, settingsPaths: [other, f.settingsPath] });
    expect(JSON.parse(fs.readFileSync(other, 'utf8'))).toEqual(f.mine);
    expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))).toEqual(f.mine);
  });

  it('on Linux removes only Svall units and the releases, and keeps the fleet', async () => {
    const f = installed();
    await runSetup(f.o);
    const unitDir = path.join(f.root, '.config', 'systemd', 'user');
    fs.mkdirSync(unitDir, { recursive: true });
    for (const name of ['svall-svalld@private.service', 'svall-svalld@work.service', 'svall-gateway.service', 'someone-else.service']) {
      fs.writeFileSync(path.join(unitDir, name), '[Service]\n');
    }
    const prefix = path.join(f.root, '.local', 'share', 'svall');
    fs.mkdirSync(path.join(prefix, 'releases', '1.0.0'), { recursive: true });
    fs.mkdirSync(path.join(prefix, 'log'), { recursive: true });
    fs.symlinkSync(path.join(prefix, 'releases', '1.0.0'), path.join(prefix, 'current'));
    const calls: string[][] = [];
    const run: Run = async (cmd, args) => { calls.push([cmd, ...args]); return { stdout: '', stderr: '' }; };

    const cache = path.join(f.root, '.cache', 'svall');
    fs.mkdirSync(path.join(cache, 'staging-1.0.0'), { recursive: true });

    const lines = await runUninstall({ ...f.o, platform: 'linux', unitDir, prefix, cache, run, launchctl: true });
    expect(fs.existsSync(cache)).toBe(false);
    expect(lines).toContain(`removed ${cache}`);
    expect(fs.readdirSync(unitDir)).toEqual(['someone-else.service']);
    expect(calls.filter(([cmd]) => cmd === 'systemctl')).toEqual([
      ['systemctl', '--user', 'disable', '--now', 'svall-svalld@private.service'],
      ['systemctl', '--user', 'disable', '--now', 'svall-svalld@work.service'],
      ['systemctl', '--user', 'disable', '--now', 'svall-gateway.service'],
      ['systemctl', '--user', 'daemon-reload'],
    ]);
    expect(fs.existsSync(path.join(prefix, 'releases'))).toBe(false);
    expect(fs.existsSync(path.join(prefix, 'log'))).toBe(false);
    expect(fs.lstatSync(path.join(prefix, 'current'), { throwIfNoEntry: false })).toBeUndefined();
    expect(fs.existsSync(path.join(f.home, 'fleet.json'))).toBe(true);
    expect(fs.existsSync(path.join(f.shimDir, 'svall'))).toBe(false);
    expect(lines.some((l) => l.includes('someone-else'))).toBe(false);
  });

  it('on Linux stops each fleet\'s tmux server with the tmux the release carries, before the release goes', async () => {
    const f = installed();
    const prefix = path.join(f.root, '.local', 'share', 'svall');
    const release = path.join(prefix, 'releases', '1.0.0');
    fs.mkdirSync(path.join(release, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(release, 'bin', 'tmux'), `#!/bin/sh\necho "$@" >> '${f.root}/tmux-calls'\n`, { mode: 0o755 });
    vi.stubEnv('SVALL_RELEASE_ROOT', release);
    const sock = path.join(f.home, 'tmux.sock');
    fs.writeFileSync(sock, '');
    const run: Run = async () => ({ stdout: '', stderr: '' });

    const lines = await runUninstall({ ...f.o, platform: 'linux', unitDir: path.join(f.root, 'units'), prefix, run });
    expect(lines).toContain(`stopped tmux server ${sock}`);
    expect(fs.readFileSync(path.join(f.root, 'tmux-calls'), 'utf8')).toBe(`-S ${sock} kill-server\n`);
    expect(fs.existsSync(release)).toBe(false);
  });

  it('on Linux takes its hooks back from the agent homes the login shell names, as well as the defaults', async () => {
    const f = installed();
    fs.mkdirSync(f.o.codex.dir);
    await runSetup(f.o);
    const settingsPath = path.join(f.root, 'claude home', 'settings.json');
    const codex = codexPaths({ CODEX_HOME: path.join(f.root, 'codex home') });
    fs.mkdirSync(path.dirname(settingsPath));
    fs.writeFileSync(settingsPath, JSON.stringify(f.mine));
    fs.mkdirSync(codex.dir);
    await runSetup({ ...f.o, settingsPath, codex });
    const run: Run = async (cmd) => ({ stdout: cmd === 'systemctl' ? '' : `svall-agent-homes\n${path.dirname(settingsPath)}\n${codex.dir}\n`, stderr: '' });

    await runUninstall({ ...f.o, platform: 'linux', unitDir: path.join(f.root, 'units'), run });
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8'))).toEqual(f.mine);
    expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))).toEqual(f.mine);
    expect(fs.readdirSync(codex.dir)).toEqual([]);
    expect(fs.readdirSync(f.o.codex.dir)).toEqual([]);
  });

  it('on Linux removes the OpenCode plugin from the XDG_CONFIG_HOME the login shell names, as well as the default', async () => {
    const f = installed();
    const there = opencodePaths({ XDG_CONFIG_HOME: path.join(f.root, 'dotfiles') });
    installOpencodePlugin(f.o.opencode);
    installOpencodePlugin(there);
    const run: Run = async (cmd) => ({ stdout: cmd === 'systemctl' ? '' : `svall-agent-homes\n\n\n${path.join(f.root, 'dotfiles')}\n\n`, stderr: '' });

    const lines = await runUninstall({ ...f.o, platform: 'linux', unitDir: path.join(f.root, 'units'), run });
    expect(lines).toEqual(expect.arrayContaining([`removed ${f.o.opencode.plugin}`, `removed ${there.plugin}`]));
    expect(fs.existsSync(f.o.opencode.plugin)).toBe(false);
    expect(fs.existsSync(there.plugin)).toBe(false);
  });

  it('on Linux takes the codex hooks back once when ~/.codex links to the folder the login shell names', async () => {
    const f = installed();
    const codex = codexPaths({ CODEX_HOME: path.join(f.root, 'dotfiles', 'codex') });
    fs.mkdirSync(codex.dir, { recursive: true });
    fs.symlinkSync(codex.dir, f.o.codex.dir);
    await runSetup({ ...f.o, codex });
    const run: Run = async (cmd) => ({ stdout: cmd === 'systemctl' ? '' : `svall-agent-homes\n\n${codex.dir}\n`, stderr: '' });

    const lines = await runUninstall({ ...f.o, platform: 'linux', unitDir: path.join(f.root, 'units'), run });
    expect(lines.filter((l) => l.includes('hooks.json'))).toEqual([`removed ${f.o.codex.hooks}`]);
    expect(fs.readdirSync(codex.dir)).toEqual([]);
    expect(fs.existsSync(path.join(f.shimDir, 'svall'))).toBe(false);
  });

  it('on a Mac removes the releases it installed too, and keeps anything else under the prefix', async () => {
    const f = installed();
    await runSetup(f.o);
    const prefix = path.join(f.root, '.local', 'share', 'svall');
    fs.mkdirSync(path.join(prefix, 'releases', '1.0.0'), { recursive: true });
    fs.mkdirSync(path.join(prefix, 'companions'), { recursive: true });
    fs.mkdirSync(path.join(prefix, 'notes'), { recursive: true });
    fs.symlinkSync(path.join(prefix, 'releases', '1.0.0'), path.join(prefix, 'current'));

    await runUninstall({ ...f.o, platform: 'darwin', unitDir: path.join(f.root, 'units'), prefix });
    expect(fs.readdirSync(prefix)).toEqual(['notes']);
  });

  it('writes nothing on a machine where setup never ran', async () => {
    const f = installed();
    fs.writeFileSync(f.settingsPath, JSON.stringify({ hooks: {}, model: 'x' }));
    expect(await runUninstall(f.o)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))).toEqual({ hooks: {}, model: 'x' });
    expect(fs.readdirSync(path.dirname(f.settingsPath))).toEqual(['settings.json']);
  });

  it('removes the shim of an installed app', async () => {
    const f = installed();
    fs.mkdirSync(f.shimDir);
    const shim = path.join(f.shimDir, 'svall');
    fs.writeFileSync(shim, shimText(bundleRuntime('/Applications/Svall.app')));
    expect(await runUninstall(f.o)).toContain(`removed ${shim}`);
    expect(fs.existsSync(shim)).toBe(false);
  });

  it('leaves an svall on PATH that setup did not write', async () => {
    const f = installed();
    fs.mkdirSync(f.shimDir);
    fs.writeFileSync(path.join(f.shimDir, 'svall'), '#!/bin/sh\necho someone else\n');
    expect(await runUninstall(f.o)).toEqual([`left ${path.join(f.shimDir, 'svall')}, which Svall did not write; delete it yourself if you do not want it`]);
    expect(fs.readFileSync(path.join(f.shimDir, 'svall'), 'utf8')).toContain('someone else');
  });

  it.each([['is not loaded', 1, false], ['would not stop', 0, true]])('says a launchd agent could not be stopped only while launchd still has it: one that %s', async (_what, print, said) => {
    const f = installed();
    const bin = path.join(f.root, 'fake');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'launchctl'), `#!/bin/sh\n[ "$1" = print ] && exit ${print}\nexit 5\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    fs.mkdirSync(f.launchAgentsDir);
    const plist = path.join(f.launchAgentsDir, `${LAUNCHD_LABEL}.plist`);
    fs.writeFileSync(plist, '');
    expect(await runUninstall({ ...f.o, launchctl: true, platform: 'darwin' }))
      .toEqual([...(said ? [`could not stop ${LAUNCHD_LABEL}.plist; it may still be running`] : []), `removed ${plist}`]);
  });

  it.runIf(hasTmux())('reports no failure for the socket of a tmux server that died', async () => {
    const f = installed();
    const sock = path.join(f.home, 'tmux.sock');
    execFileSync('tmux', ['-S', sock, '-f', '/dev/null', 'new-session', '-d', 'cat', '-']);
    const pid = Number(execFileSync('tmux', ['-S', sock, 'display-message', '-p', '#{pid}'], { encoding: 'utf8' }));
    process.kill(pid, 'SIGKILL');
    await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
    expect(fs.existsSync(sock)).toBe(true);
    expect(await runUninstall(f.o)).toEqual([]);
  });

  it.runIf(hasTmux())('stops every fleet\'s tmux server and keeps its home', async () => {
    const f = installed();
    const sock = path.join(f.home, 'tmux.sock');
    try {
      execFileSync('tmux', ['-S', sock, '-f', '/dev/null', 'new-session', '-d', 'cat', '-']);
      const pid = Number(execFileSync('tmux', ['-S', sock, 'display-message', '-p', '#{pid}'], { encoding: 'utf8' }));
      expect(await runUninstall(f.o)).toEqual([`stopped tmux server ${sock}`]);
      const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
      await waitFor(() => !alive());
      expect(fs.existsSync(path.join(f.home, 'config.json'))).toBe(true);
    } finally {
      try { execFileSync('tmux', ['-S', sock, 'kill-server'], { stdio: 'ignore' }); } catch { /* already gone */ }
    }
  });

  it('turns off every phone link that proxies to its fleet\'s key, whatever port the daemon had, and no other', async () => {
    const f = installed();
    const work = path.join(f.root, '.svall-work');
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, 'config.json'), '{}');
    for (const [home, key] of [[f.home, 'mine'], [work, 'work']]) fs.writeFileSync(path.join(home, 'mobile-key'), key);
    // no daemon runs, and the private fleet's had another port when its link went on; the work fleet's port proxies to a key it no longer holds
    const web = { 'mac.ts.net:443': 'http://127.0.0.1:47799/mine', 'mac.ts.net:8443': 'http://127.0.0.1:47801/old', 'mac.ts.net:10000': 'http://127.0.0.1:3000/notmine' };
    const calls: string[][] = [];
    const tailscale = (serveStatus: () => string) => realDeps(async (_cmd, args) => {
      calls.push(args);
      return args.join(' ') === 'serve status --json' ? serveStatus() : '';
    });
    const served = () => JSON.stringify({ Web: Object.fromEntries(Object.entries(web).map(([at, proxy]) => [at, { Handlers: { '/': { Proxy: proxy } } }])) });

    expect(await runUninstall({ ...f.o, homes: [f.home, work], mobile: tailscale(served) })).toEqual([`turned off the phone link to ${f.home} on port 443`]);
    expect(calls.filter((a) => a.includes('off'))).toEqual([['serve', '--https=443', 'off']]);

    calls.length = 0;
    const unread = tailscale(() => { throw new Error('tailscaled is not running\nretry later'); });
    expect(await runUninstall({ ...f.o, homes: [f.home, work], mobile: unread })).toEqual(['left any phone link in place, as Tailscale did not answer (tailscaled is not running); once it runs, tailscale serve status lists it']);
    expect(calls.filter((a) => a.includes('off'))).toEqual([]);
  });

  it('turns off a phone link its running daemon serves under a key already turned over', async () => {
    const f = installed();
    fs.writeFileSync(path.join(f.home, 'mobile-key'), 'new');
    fs.writeFileSync(path.join(f.home, 'port'), '47801');
    const web = { 'mac.ts.net:443': 'http://127.0.0.1:47801/old', 'mac.ts.net:8443': 'http://127.0.0.1:47802/other' };
    const calls: string[][] = [];
    const served = JSON.stringify({ Web: Object.fromEntries(Object.entries(web).map(([at, proxy]) => [at, { Handlers: { '/': { Proxy: proxy } } }])) });
    const mobile = realDeps(async (_cmd, args) => { calls.push(args); return args.join(' ') === 'serve status --json' ? served : ''; });
    expect(await runUninstall({ ...f.o, mobile })).toEqual([`turned off the phone link to ${f.home} on port 443`]);
    expect(calls.filter((a) => a.includes('off'))).toEqual([['serve', '--https=443', 'off']]);
  });

  it('asks tailscale nothing when no fleet has ever started', async () => {
    const f = installed();
    const calls: string[][] = [];
    expect(await runUninstall({ ...f.o, mobile: realDeps(async (_cmd, args) => { calls.push(args); return ''; }) })).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('carries on when tailscale answers its serve status in prose', async () => {
    const f = installed();
    await runSetup(f.o);
    fs.writeFileSync(path.join(f.home, 'mobile-key'), 'mine');
    const mobile = realDeps(async (_cmd, args) => args.join(' ') === 'serve status --json' ? 'The Tailscale CLI failed to start: Failed to load preferences.\n' : '');
    expect(await runUninstall({ ...f.o, mobile })).toContain('left any phone link in place, as Tailscale did not answer (The Tailscale CLI failed to start: Failed to load preferences.); once it runs, tailscale serve status lists it');
    expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8'))).toEqual(f.mine);
    expect(fs.readdirSync(f.launchAgentsDir)).toEqual([]);
    expect(fs.readdirSync(f.shimDir)).toEqual([]);
  });

  it('refuses from a terminal inside a fleet\'s tmux server before it changes anything', async () => {
    const f = installed();
    await runSetup(f.o);
    await expect(runUninstall({ ...f.o, tmux: `${path.join(f.home, 'tmux.sock')},123,0` })).rejects.toThrow('run svall uninstall from a terminal outside Svall');
    expect(fs.existsSync(path.join(f.launchAgentsDir, 'io.github.linusroxbergh.svall.svalld.plist'))).toBe(true);
    expect(fs.existsSync(path.join(f.shimDir, 'svall'))).toBe(true);
    expect(await runUninstall({ ...f.o, tmux: '/private/tmp/tmux-501/default,123,0' })).toContain(`removed ${path.join(f.shimDir, 'svall')}`);
  });

  it('uninstalls whatever a handover journal, an owner.json or the gateway\'s records there hold', async () => {
    const FLEET = '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
    const f = installed();
    await runSetup(f.o);
    const prefix = path.join(f.root, '.local', 'share', 'svall');
    fs.mkdirSync(path.join(f.home, 'handover'));
    fs.writeFileSync(path.join(f.home, 'handover/journal.json'), '{}');
    fs.writeFileSync(path.join(f.home, 'fleet.json'), JSON.stringify({ id: FLEET, gatewayMachineId: '42aa0b1c-2d3e-4f50-8617-9a0b1c2d3e4f' }));
    fs.writeFileSync(path.join(f.home, 'owner.json'), JSON.stringify({ fleetId: FLEET, generation: 3, ownerMachineId: machineId() }));
    fs.mkdirSync(path.join(prefix, 'gateway/fleets'), { recursive: true });
    fs.writeFileSync(path.join(prefix, 'gateway/fleets', `${FLEET}.json`), '{}');
    expect(await runUninstall({ ...f.o, prefix })).toContain(`removed ${path.join(f.shimDir, 'svall')}`);
    expect(fs.existsSync(path.join(f.launchAgentsDir, `${LAUNCHD_LABEL}.plist`))).toBe(false);
  });

  it.each([
    ['a permissions record that is not JSON', (f: ReturnType<typeof installed>) => fs.writeFileSync(path.join(path.dirname(f.settingsPath), 'svall-permissions.json'), '{ nope'), 'could not take back the svall permissions beside'],
    ['a permissions.allow that is not a list', (f: ReturnType<typeof installed>) => fs.writeFileSync(f.settingsPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(f.settingsPath, 'utf8')), permissions: { allow: 'all' } })), 'could not take back the svall permissions beside'],
    ['a PATH record that is not JSON', (f: ReturnType<typeof installed>) => fs.writeFileSync(pathRecordFile(f.home), '{ nope'), 'could not take back the PATH lines'],
    ['a trust record that is not JSON', (f: ReturnType<typeof installed>) => fs.writeFileSync(trustRecordFile(f.home), '{ nope'), 'could not take back the folder trust'],
  ])('goes on past %s, and says what it left', async (_what, breakIt, said) => {
    const f = installed();
    await runSetup({ ...f.o, agents: ['claude'], svallPermissions: true });
    breakIt(f);
    const lines = await runUninstall(f.o);
    expect(lines.some((l) => l.startsWith(said))).toBe(true);
    expect(JSON.parse(fs.readFileSync(f.settingsPath, 'utf8')).hooks).toEqual(f.mine.hooks);
    expect(fs.existsSync(path.join(f.launchAgentsDir, `${LAUNCHD_LABEL}.plist`))).toBe(false);
    expect(fs.existsSync(path.join(f.shimDir, 'svall'))).toBe(false);
  });

  it('takes the PATH block out of every startup file on record past one it cannot edit, and names that one', async () => {
    const f = installed();
    const [bad, good] = ['bad.rc', 'good.rc'].map((n) => path.join(f.root, n)) as [string, string];
    for (const rc of [bad, good]) {
      fs.writeFileSync(rc, 'mine\n');
      setupPath(rc, f.shimDir, false, false, pathRecordFile(f.home));
    }
    fs.chmodSync(bad, 0o444);
    const lines = await runUninstall(f.o);
    expect(lines.some((l) => l.startsWith(`could not take Svall's PATH line out of ${fs.realpathSync.native(bad)}: `)), lines.join('\n')).toBe(true);
    expect(fs.readFileSync(good, 'utf8')).not.toContain('Svall PATH');
  });

  it.each([['on', 'yes', true], ['off', 'no', false]])('on Linux says how to turn lingering off while it is %s, and leaves it as it is', async (_state, linger, said) => {
    const f = installed();
    const unitDir = path.join(f.root, 'units');
    fs.mkdirSync(unitDir);
    fs.writeFileSync(path.join(unitDir, 'svall-svalld@private.service'), '[Service]\n');
    const calls: string[][] = [];
    const run: Run = async (cmd, args) => { calls.push([cmd, ...args]); return { stdout: cmd === 'loginctl' ? `Linger=${linger}\n` : '', stderr: '' }; };
    const lines = await runUninstall({ ...f.o, platform: 'linux', unitDir, run, launchctl: true });
    expect(lines.some((l) => l.includes(`loginctl disable-linger ${os.userInfo().username}`))).toBe(said);
    expect(calls.filter(([cmd]) => cmd === 'loginctl').map((c) => c[1])).toEqual(['show-user']);
  });

  it('takes nothing from a Claude settings link whose file is gone, and removes the rest', async () => {
    const f = installed();
    await runSetup(f.o);
    fs.rmSync(f.settingsPath);
    fs.symlinkSync(path.join(f.root, 'gone.json'), f.settingsPath);
    await runUninstall(f.o);
    expect(fs.readlinkSync(f.settingsPath)).toBe(path.join(f.root, 'gone.json'));
    expect(fs.existsSync(path.join(f.shimDir, 'svall'))).toBe(false);
  });

  it('changes nothing when the Claude settings are not valid JSON', async () => {
    const f = installed();
    await runSetup(f.o);
    fs.writeFileSync(f.settingsPath, '{ nope');
    fs.writeFileSync(path.join(f.home, 'app.pid'), `101\t${f.home}`);
    await expect(runUninstall({ ...f.o, app: { ...noApp, isApp: () => true } })).rejects.toThrow('is not valid JSON');
    expect(fs.existsSync(path.join(f.launchAgentsDir, 'io.github.linusroxbergh.svall.svalld.plist'))).toBe(true);
    expect(fs.existsSync(path.join(f.shimDir, 'svall'))).toBe(true);
  });
});

describe('purge', () => {
  it('finds every fleet home, the app and what macOS keeps under the app id, and deletes only those', async () => {
    const root = makeHome();
    for (const d of ['.svall', '.svall-work', '.svalls', 'other']) fs.mkdirSync(path.join(root, d));
    for (const d of ['.svall', '.svall-work']) fs.writeFileSync(path.join(root, d, 'config.json'), '{}');
    const appDest = path.join(root, 'Applications');
    fs.mkdirSync(path.join(appDest, 'Svall.app'), { recursive: true });
    const library = path.join(root, 'Library');
    const ids = ['io.github.linusroxbergh.svall'];
    const webkit = ids.map((id) => path.join(library, 'WebKit', id));
    const caches = ids.map((id) => path.join(library, 'Caches', id));
    const prefs = ids.map((id) => path.join(library, 'Preferences', `${id}.plist`));
    const http = ids.map((id) => path.join(library, 'HTTPStorages', id));
    const saved = ids.map((id) => path.join(library, 'Saved Application State', `${id}.savedState`));
    for (const d of [...webkit, ...caches, ...http, ...saved, path.join(library, 'Caches', 'com.other')]) fs.mkdirSync(d, { recursive: true });
    fs.mkdirSync(path.join(library, 'Preferences'));
    for (const f of [...prefs, path.join(library, 'Preferences', 'com.other.plist')]) fs.writeFileSync(f, '<plist/>');
    const cookies = ids.map((id) => path.join(library, 'HTTPStorages', `${id}.binarycookies`));
    for (const f of cookies) fs.writeFileSync(f, '');

    const data = fleetData({ homedir: root, appDests: [appDest] });
    expect(data).toEqual([path.join(root, '.svall'), path.join(root, '.svall-work'), path.join(appDest, 'Svall.app'), webkit[0], caches[0], http[0], cookies[0], saved[0], prefs[0]]);
    await purge(data);
    expect(fs.readdirSync(root).sort()).toEqual(['.svalls', 'Applications', 'Library', 'other']);
    expect(fs.readdirSync(path.join(library, 'WebKit'))).toEqual([]);
    expect(fs.readdirSync(path.join(library, 'HTTPStorages'))).toEqual([]);
    expect(fs.readdirSync(path.join(library, 'Saved Application State'))).toEqual([]);
    expect(fs.readdirSync(path.join(library, 'Caches'))).toEqual(['com.other']);
    expect(fs.readdirSync(path.join(library, 'Preferences'))).toEqual(['com.other.plist']);
    expect(fs.readdirSync(appDest)).toEqual([]);
    expect(fleetData({ homedir: root, appDests: [appDest] })).toEqual([]);
  });

  it('leaves a folder of yours that is only named like a fleet, and a dangling link', async () => {
    const root = makeHome();
    fs.mkdirSync(path.join(root, '.svall-backup'));
    fs.writeFileSync(path.join(root, '.svall-backup', 'notes.md'), 'mine');
    fs.symlinkSync(path.join(root, 'gone'), path.join(root, '.svall-old'));
    expect(fleetData({ homedir: root, appDests: ['/nowhere'] })).toEqual([]);
  });

  it('reports a path it could not delete and still deletes the rest', async () => {
    const root = makeHome();
    const gone = path.join(root, '.svall');
    fs.mkdirSync(gone);
    fs.writeFileSync(path.join(gone, 'config.json'), '{}');
    const locked = path.join(root, 'locked');
    const app = path.join(locked, 'Svall.app');
    fs.mkdirSync(app, { recursive: true });
    fs.chmodSync(locked, 0o555);
    try {
      const lines = await purge([gone, app]);
      expect(lines[0]).toBe(`deleted ${gone}`);
      expect(lines[1]).toMatch(/^could not delete /);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

});
