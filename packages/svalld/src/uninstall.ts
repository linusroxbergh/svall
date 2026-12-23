import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathRecordFile, removeSetupPaths, startupFile, setupPath } from './setup-path.js';
import { setSvallPermissions } from './svall-permissions.js';
import { removeOwnedTrust, trustRecordFile } from './placement/trust.js';
import { unmergeHooks, unmergeStatusLine } from './agent-hooks.js';
import { codexPaths, type CodexPaths } from './codex/install.js';
import { fleetHomes } from './fleet-homes.js';
import { isLoaded } from './launchd.js';
import { SystemdError, daemonReload, disableUnit, lingerState, realRun, type Run } from './linux/service.js';
import { agentHomesEnv, ourUnits } from './linux/setup.js';
import { fleetOrigin, portsServing, resolveTailscale, unserve, type MobileDeps } from './mobile.js';
import { opencodePaths, removeOpencodePlugin, type OpencodePaths } from './opencode/install.js';
import { claudePaths, resolvePaths } from './paths.js';
import { BUNDLE_ID, LAUNCHD_LABEL, SHIM } from './profile.js';
import { readJsonSettings, readOrUndefined, requireWritable, writeJsonSettings, type JsonSettings } from './settings-file.js';
import { foreignShim, ownShim, shimNames } from './setup.js';
import { noServer, resolveTmux } from './tmux/tmux.js';

const exec = promisify(execFile);

// one step that fails must not cost the user the steps after it, or the report of the ones before
async function attempt(done: string[], what: string, step: () => string[] | Promise<string[]>): Promise<void> {
  try { done.push(...await step()); } catch (e) { done.push(`could not ${what}: ${(e as Error).message}`); }
}

const remove = (done: string[], file: string, note = ''): Promise<void> => attempt(done, `remove ${file}${note}`, () => {
  fs.rmSync(file, { recursive: true, force: true });
  return [`removed ${file}${note}`];
});

const isAgentPlist = (f: string): boolean => f.startsWith(`${LAUNCHD_LABEL}.`) && f.endsWith('.plist');

// `tailscale serve --bg` outlives the daemon, the port it listened on and a reboot, so a fleet's link is found
// by the key it proxies to, or by its daemon's address; a machine without tailscale has none
async function unserveFleets(homes: string[], d: MobileDeps): Promise<string[]> {
  // every daemon start writes its fleet's key, so fleets that never started have no link, and tailscale is not asked
  if (!homes.some((h) => d.read(resolvePaths(h).mobileKey) !== undefined)) return [];
  let bin: string;
  try { bin = await resolveTailscale(d); } catch { return []; }
  let status: string;
  try {
    status = await d.run(bin, ['serve', 'status', '--json']);
    // a tailscale that cannot start can still exit 0, saying so in prose
    try { JSON.parse(status); } catch { throw new Error(status.trim() || 'no output'); }
  } catch (e) {
    // most often a Tailscale that is not running, which serves no link, so a note rather than a failed step
    return [`left any phone link in place, as Tailscale did not answer (${(e as Error).message.split('\n')[0]}); once it runs, tailscale serve status lists it`];
  }
  const done: string[] = [];
  for (const home of homes) {
    const key = d.read(resolvePaths(home).mobileKey)?.trim();
    for (const port of portsServing(status, key, fleetOrigin(d, home))) {
      await unserve(d, bin, port).then(
        () => { done.push(`turned off the phone link to ${home} on port ${port}`); },
        () => { done.push(`could not turn off the phone link to ${home}; run tailscale serve --https=${port} off`); },
      );
    }
  }
  return done;
}

export type AppQuit = { isApp(pid: number): boolean; quit(pid: number): Promise<void>; wait(ms: number): Promise<void> };

export const appQuit: AppQuit = {
  isApp: (pid) => {
    try { return /(^|\/)Svall$/.test(execFileSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8' }).trim()); } catch { return false; }
  },
  // by pid, as a quit sent to the bundle id can reach another window, one already asking about unsaved edits
  quit: (pid) => {
    const script = `ObjC.import('AppKit'); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); if (!a.isNil() && !a.terminate) throw new Error('macOS did not pass the quit on')`;
    return exec('osascript', ['-l', 'JavaScript', '-e', script], { timeout: 60_000 })
      .then(() => undefined, (e: Error & { stderr?: string }) => { throw new Error(e.stderr?.trim() || 'osascript did not answer'); });
  },
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
};

// app.pid outlives a crash, after which its pid can be another process's
export const appPid = (home: string, app: Pick<AppQuit, 'isApp'>): number | undefined => {
  const [pid, owner] = (readOrUndefined(path.join(home, 'app.pid')) ?? '').trim().split('\t');
  return owner && path.resolve(owner) === path.resolve(home) && Number(pid) > 0 && app.isApp(Number(pid)) ? Number(pid) : undefined;
};

const QUIT_WAIT_S = 60;

// an open window could write its sign-ins, caches and defaults back after they move or are purged. Each is asked once and waited for:
// a second quit while it asks about unsaved edits would answer for the user. The mark in its home has it quit without asking first
export async function quitApp(homes: string[], app: AppQuit, command: string, skipPid?: number): Promise<string[]> {
  const open = homes.map((h) => [h, appPid(h, app)] as const).filter((o): o is readonly [string, number] => o[1] !== undefined && o[1] !== skipPid);
  for (const [home, pid] of open) {
    const mark = path.join(home, 'quit-quietly');
    fs.writeFileSync(mark, '');
    try {
      await app.quit(pid).catch((e: Error) => {
        throw new Error(`could not ask Svall to quit (${e.message.split('\n')[0]}), so nothing was changed; quit it, then run ${command} again`);
      });
      for (let s = 0; s < QUIT_WAIT_S && app.isApp(pid); s++) await app.wait(1000);
    } finally {
      fs.rmSync(mark, { force: true });
    }
    if (app.isApp(pid)) throw new Error(`Svall did not quit within ${QUIT_WAIT_S} s, so nothing was changed; quit it, then run ${command} again`);
  }
  return open.length ? ['quit Svall'] : [];
}

// the units this machine's setup wrote, stopped before their files go
export async function removeUnits(o: { unitDir: string; systemctl: boolean; run: Run }): Promise<string[]> {
  const done: string[] = [];
  const units = ourUnits(o.unitDir);
  for (const unit of units) {
    // a daemon that would not stop keeps running without its unit, so say so rather than claim it went
    if (o.systemctl) await disableUnit(o.run, unit).catch((e: SystemdError) => { done.push(`could not stop ${unit}: ${e.message}`); });
    await remove(done, path.join(o.unitDir, unit));
  }
  if (!units.length || !o.systemctl) return done;
  await daemonReload(o.run).catch(() => {});
  // setup turns lingering on, but the account may have had it on before
  const { username } = os.userInfo();
  if (await lingerState(o.run, username).then((l) => l.linger, () => false)) {
    done.push(`${username}'s services still run while logged out, which setup turns on; if nothing else needs it: loginctl disable-linger ${username}`);
  }
  return done;
}

// the releases setup installed, the companions a controller fetched and the units' logs; anything else under the prefix stays
async function removeReleases(prefix: string): Promise<string[]> {
  const done: string[] = [];
  for (const name of ['releases', 'current', 'companions', 'log']) {
    const p = path.join(prefix, name);
    if (!fs.lstatSync(p, { throwIfNoEntry: false })) continue;
    await remove(done, p);
  }
  return done;
}

async function removeShims(shimDir: string): Promise<string[]> {
  const done: string[] = [];
  for (const name of shimNames(shimDir)) {
    const shim = path.join(shimDir, name);
    if (ownShim(shim)) await remove(done, shim);
    else if (foreignShim(shim)) done.push(`left ${shim}, which Svall did not write; delete it yourself if you do not want it`);
  }
  return done;
}

// each file once, however many linked folders lead to it; the file itself stays unresolved, so a hooks file that is
// a link is written, never removed
const once = (files: string[]): string[] => {
  const real = (file: string): string => {
    try { return path.join(fs.realpathSync(path.dirname(file)), path.basename(file)); } catch { return file; }
  };
  return files.filter((file, i) => files.findIndex((f) => real(f) === real(file)) === i);
};

// takes back what setup put outside the fleet homes: the hooks, statusline and plugin running `home`'s scripts, every
// fleet's phone link, service and tmux server, the mirror's copied keys, the releases and the shims; fleet data stays for purge
export async function runUninstall(o: {
  home: string; userHome?: string; homes: string[]; settingsPaths: string[]; codex: CodexPaths; opencode: OpencodePaths; launchAgentsDir: string; shimDir: string; launchctl: boolean;
  mobile: MobileDeps; app: AppQuit; tmux?: string; skipPid?: number; platform?: NodeJS.Platform; unitDir?: string; prefix?: string; cache?: string; run?: Run;
}): Promise<string[]> {
  // $TMUX names the server the caller's terminal runs in; stopping it would end this run before the shims and the report
  const inside = o.homes.find((h) => resolvePaths(h).tmuxSock === o.tmux?.split(',')[0]);
  if (inside) throw new Error(`this terminal runs inside the tmux server of ${inside}, which uninstall stops; run ${SHIM} uninstall from a terminal outside Svall`);
  const paths = resolvePaths(o.home);
  const linux = (o.platform ?? process.platform) === 'linux' && o.unitDir;
  // Linux setup put the hooks under the agent homes the daemon's unit is given, which this command's env may not name
  const agentHomes = linux ? await agentHomesEnv(o.run ?? realRun) : {};
  const settingsPaths = once([...o.settingsPaths, ...(agentHomes.CLAUDE_CONFIG_DIR ? [path.join(agentHomes.CLAUDE_CONFIG_DIR, 'settings.json')] : [])]);
  type Take = (settings: Record<string, unknown>) => Record<string, unknown>;
  const claude: Take = (s) => unmergeStatusLine(unmergeHooks(s, paths.hookScript), paths.statusScript);
  const codex: Take = (s) => unmergeHooks(s, paths.hookScript);
  const edits: [JsonSettings, Take, string][] = [
    ...settingsPaths.map((file): [JsonSettings, Take, string] => [readJsonSettings(file), claude, 'claude hooks and statusline removed']),
    ...once([o.codex.hooks, ...(agentHomes.CODEX_HOME ? [codexPaths(agentHomes).hooks] : [])])
      .filter((file) => fs.existsSync(file)).map((file): [JsonSettings, Take, string] => [readJsonSettings(file), codex, 'codex hooks removed']),
  ];
  // neither agent needs its file, so one that held only Svall's goes, unless it links elsewhere
  const removing = (current: JsonSettings, next: Record<string, unknown>) =>
    !Object.keys(next).length && Object.keys(current.settings).length > 0 && !fs.lstatSync(current.file).isSymbolicLink();
  // a file that cannot take its change stops the run before anything is removed
  for (const [current, take] of edits) requireWritable(current, take(current.settings), removing(current, take(current.settings)));
  const done = await quitApp(o.homes, o.app, `${SHIM} uninstall`, o.skipPid);
  for (const [{ file }, take, what] of edits) {
    await attempt(done, `take Svall's hooks out of ${file}`, () => {
      // read again, as an agent may write its file while the app takes its time to quit
      const current = readJsonSettings(file);
      const next = take(current.settings);
      if (!removing(current, next)) return writeJsonSettings(current, next, what);
      fs.rmSync(file);
      return [`removed ${file}`];
    });
  }
  for (const file of settingsPaths) await attempt(done, `take back the svall permissions beside ${file} and in ${path.join(o.codex.dir, 'rules/svall.rules')}`, () => setSvallPermissions(file, o.codex.dir, false, []));
  await attempt(done, `take back the PATH lines ${pathRecordFile(o.home)} lists`, () => removeSetupPaths(o.home));
  for (const shell of o.userHome ? ['zsh', 'bash', 'fish'] : []) {
    await attempt(done, `take Svall's PATH line out of the ${shell} startup file`, () => {
      const file = startupFile(o.userHome!, shell, shell === 'zsh' ? process.env.ZDOTDIR : undefined, process.env.XDG_CONFIG_HOME);
      return file && fs.existsSync(file) ? setupPath(file, o.shimDir, shell === 'fish', true) : [];
    });
  }
  // Older setup runs may have used another bash fallback or the default fish config home.
  for (const file of o.userHome ? ['.bash_profile', '.bash_login', '.profile', '.config/fish/conf.d/svall.fish'].map((f) => path.join(o.userHome!, f)) : []) {
    if (fs.existsSync(file)) await attempt(done, `take Svall's PATH line out of ${file}`, () => setupPath(file, o.shimDir, false, true));
  }
  for (const plugin of [o.opencode, ...(agentHomes.XDG_CONFIG_HOME ? [opencodePaths(agentHomes)] : [])]) {
    await attempt(done, `remove ${plugin.plugin}`, () => removeOpencodePlugin(plugin));
  }
  await attempt(done, 'turn off the phone links', () => unserveFleets(o.homes, o.mobile));

  if (linux) await attempt(done, `remove the units in ${o.unitDir}`, () => removeUnits({ unitDir: o.unitDir!, systemctl: o.launchctl, run: o.run ?? realRun }));
  const agents = !linux && fs.existsSync(o.launchAgentsDir) ? fs.readdirSync(o.launchAgentsDir).filter(isAgentPlist).sort() : [];
  for (const name of agents) {
    const plist = path.join(o.launchAgentsDir, name);
    // a daemon that would not stop keeps running without its plist, so say so rather than claim it went
    if (o.launchctl && await exec('launchctl', ['bootout', `gui/${os.userInfo().uid}`, plist]).then(() => false, () => isLoaded(path.basename(name, '.plist')))) {
      done.push(`could not stop ${name}; it may still be running`);
    }
    await remove(done, plist);
  }
  // a robot's agent would run on in tmux, spending usage with no app left to show it; a companion's server is
  // stopped by the tmux its release carries, so before the release goes
  for (const home of o.homes) {
    const sock = resolvePaths(home).tmuxSock;
    if (!fs.existsSync(sock)) continue;
    await exec(resolveTmux(), ['-S', sock, 'kill-server']).then(
      () => { done.push(`stopped tmux server ${sock}`); },
      // a server that died, as in a reboot, leaves its socket
      (e) => { if (!noServer(e)) done.push(`could not stop tmux server ${sock}`); },
    );
  }
  for (const home of new Set([o.home, ...o.homes])) {
    await attempt(done, `take back the folder trust ${trustRecordFile(home)} lists`, () => removeOwnedTrust(trustRecordFile(home), o.userHome ?? os.homedir()));
  }
  // the keys a home's mirror copied into the agent files its daemons wrote, now that nothing runs to write them back; the
  // mirror is loaded here, as it leads through docs-sync to the fleet, which loads this one
  const { takeBackCopies } = await import('./placement/mirror-apply.js');
  const env = linux ? agentHomes : process.env;
  const agentFiles = { homedir: os.homedir(), claudeDir: claudePaths(env).dir, claudeJson: claudePaths(env).json, codexDir: codexPaths(env).dir, opencodeDir: opencodePaths(env).dir };
  for (const home of o.homes) {
    const stateFile = resolvePaths(home).mirrorState;
    await attempt(done, `take back the keys Svall copied, which ${stateFile} lists`, () => takeBackCopies({ ...agentFiles, stateFile }));
  }
  // a worker's phone.json holds its home's push signing key and devices
  for (const home of o.homes) {
    const { phone } = resolvePaths(home);
    if (fs.existsSync(phone)) await remove(done, phone, ', the phone keys its home copied');
  }
  if (o.prefix) await attempt(done, `remove the releases in ${o.prefix}`, () => removeReleases(o.prefix!));
  // where host add uploads and stages a release
  if (linux && o.cache && fs.existsSync(o.cache)) await remove(done, o.cache);
  await attempt(done, `remove the shims in ${o.shimDir}`, () => removeShims(o.shimDir));
  return done;
}

/** Each fleet home's folder of copies of a person's own agent files. */
export const fleetBackups = (homedir: string): string[] => fleetHomes(homedir).map((h) => resolvePaths(h).mirrorBackup).filter((f) => fs.existsSync(f));

// what macOS keeps by the app's bundle id rather than in a fleet home: every fleet's browser sign-ins, the caches,
// the updater's HTTP storage and cookies, the saved window state and the defaults
export const libraryData = (homedir: string): string[] =>
  [path.join('WebKit', BUNDLE_ID), path.join('Caches', BUNDLE_ID), path.join('HTTPStorages', BUNDLE_ID),
    path.join('HTTPStorages', `${BUNDLE_ID}.binarycookies`), path.join('Saved Application State', `${BUNDLE_ID}.savedState`),
    path.join('Preferences', `${BUNDLE_ID}.plist`)]
    .map((p) => path.join(homedir, 'Library', p));

export function fleetData(o: { homedir: string; appDests: string[]; fromApp?: boolean }): string[] {
  if (o.fromApp) return fleetHomes(o.homedir);
  const appName = BUNDLE_ID.endsWith('.dev') ? 'Svall Dev.app' : 'Svall.app';
  const apps = [...new Set(o.appDests)].map((d) => path.join(d, appName)).filter((p) => fs.existsSync(p));
  return [...fleetHomes(o.homedir), ...apps, ...libraryData(o.homedir).filter((p) => fs.existsSync(p))];
}

export async function purge(paths: string[]): Promise<string[]> {
  const done: string[] = [];
  for (const p of paths) {
    // one path that will not go must not cost the user the report of the ones that did
    try {
      fs.rmSync(p, { recursive: true, force: true });
      done.push(`deleted ${p}`);
    } catch (e) {
      done.push(`could not delete ${p}: ${(e as Error).message}`);
    }
  }
  return done;
}
