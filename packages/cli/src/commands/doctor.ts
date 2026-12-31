import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { z } from 'zod';
import { FleetConfig, NodeConfig, releaseAdvice, releaseGaps, type AgentKind, type ReleaseAdvice, type LimitsReport } from '@svall/protocol';
import { releaseVersion } from '@svall/svalld/release';
import { claudeHooksCurrent, codexHooksCurrent, codexInstalled, hooksInstalled } from '@svall/svalld/agent-hooks';
import { AGENTS, AGENT_KINDS, findAgents } from '@svall/svalld/agents';
import { BWRAP_COMMAND, BWRAP_DENIED, BWRAP_PROFILE, USERNS_RESTRICTED, codexPaths, type CodexPaths } from '@svall/svalld/codex/install';
import { Config, configRefusal, configStray, parseConfig, peekConfig } from '@svall/svalld/config';
import { launchdEnv, plistEnv, plistFile, plistRun } from '@svall/svalld/launchd';
import { WHY, readLimits } from '@svall/svalld/linux/limits';
import { lingerState, realRun, unitStatus, type Run } from '@svall/svalld/linux/service';
import { agentLoginEnv, svalldUnitName, unitDirOf, unitEnv } from '@svall/svalld/linux/setup';
import { configDir, copiedRemedy, hardwareId, rebindMachine } from '@svall/svalld/machine';
import { opencodePaths, opencodePluginCurrent, type OpencodePaths } from '@svall/svalld/opencode/install';
import { claudePaths, resolvePaths, userPaths } from '@svall/svalld/paths';
import { PRIVATE, SHIM, profileHome, profileLabel } from '@svall/svalld/profile';
import { ownRuntime } from '@svall/svalld/runtime';
import { readOrUndefined } from '@svall/svalld/settings-file';
import { shimsCurrent } from '@svall/svalld/setup';
import { MARK, grouped, rawLines, renderGroups, tickMark, useColor, type Check } from '../checks-view.js';
import { Client, restartHint, withClient } from '../client.js';
import { limitsLine } from '../controller/limits.js';
import { askCodexTrust, type HookTrust } from '@svall/svalld/codex/trust';
import { printResult } from '../format.js';
import type { Target } from '../target.js';
import { checkoutVersion } from '../version.js';
import { missing, preflight, realPreflightDeps, type PreflightDeps } from './preflight.js';

// daemonEnv and daemonPath: the agent homes and PATH setup hands a fleet's daemon from this account, which the agent checks ran with
export type Report = { version?: string; home: string; config: { fleet: string; node: string }; checks: Check[]; log: { path: string; lines: string[] }; daemonEnv?: Record<string, string>; daemonPath?: string };

export type DoctorDeps = PreflightDeps & {
  read(file: string): string | undefined;
  connect(home: string): Promise<{ close(): void }>;
  connectHook(path: string): Promise<void>;
  uid: number;
  settingsPath: string;
  // the fleet whose scripts setup points the Claude and Codex hooks at
  hooksHome: string;
  launchAgentsDir: string;
  unitDir: string;
  // what setup would hand a fleet's daemon from this account
  daemonEnv: Record<string, string>;
  codex: CodexPaths;
  opencode: OpencodePaths;
  exists(path: string): boolean;
  // agent CLIs on PATH, as setup finds them
  found: AgentKind[];
  integrations?: AgentKind[];
  codexTrust(): Promise<HookTrust | undefined>;
  // whether the shims hold what setup would write now
  shimsCurrent: boolean;
  // the program this build's plist starts svalld with
  daemon: string[];
  user: string;
  // machine.json, and the hardware id of the machine doctor runs on
  machine: { file: string; hardwareId?: string };
  // on Linux, what the fleet may use of this machine, as its daemon says it, or as its unit reads without one
  limits?(t: Target): Promise<LimitsReport>;
  // what the controller that asks calls this machine, which host doctor hands over as SVALL_HOME_WORD
  called?: string;
  // the release installed here, and the fleet's machines as its daemon last heard them
  release?: string;
  fleetMachines?(t: Target): Promise<{ id: string; name: string; role: string; release?: string; dialsIn?: true }[]>;
};
const LOG_LINES = 20;

async function gh(d: DoctorDeps): Promise<Check> {
  try {
    // on Linux, with the daemon's PATH and XDG_CONFIG_HOME, where its gh keeps the login
    await d.run('gh', ['auth', 'status'], { path: d.agentPath });
    return { name: 'gh', status: 'ok', detail: 'logged in' };
  } catch (e) {
    const run = !missing(e) ? 'gh auth login' : d.platform === 'linux' ? 'sudo apt install gh' : 'brew install gh';
    return { name: 'gh', status: 'warn', detail: `${missing(e) ? 'not installed' : 'not logged in'}: pull request links stay unresolved`, action: run, run };
  }
}

// svalld waits, without starting, while its fleet.json or node.json does not parse, or the config.json they are
// still to be split out of, or its config files lie in a layout it refuses; a config.json beside fleet.json it moves aside
function config(t: Target, d: DoctorDeps): Check {
  const p = resolvePaths(t.home);
  const refused = configRefusal(p, (file) => d.exists(file));
  if (refused) return { name: 'config', status: 'fail', detail: `${refused.replace(/\.$/, '')}; a stopped svalld waits for it to be fixed` };
  const files: [string, z.ZodTypeAny][] = d.read(p.fleetConfig) === undefined && d.read(p.legacyConfig) !== undefined
    ? [[p.legacyConfig, Config]]
    : [[p.fleetConfig, FleetConfig], [p.nodeConfig, NodeConfig]];
  const found = files.flatMap(([file, schema]) => { const text = d.read(file); return text === undefined ? [] : [{ file, text, schema }]; });
  if (!found.length) return { name: 'config', status: 'ok', detail: 'defaults', raw: `there is no ${p.fleetConfig}` };
  try {
    for (const f of found) parseConfig(f.text, f.file, f.schema);
    if (configStray(p, (file) => d.exists(file))) {
      return { name: 'config', status: 'warn', detail: `${p.legacyConfig} is not read: svalld moves it aside unread as it starts; copy anything you still want from it into ${p.fleetConfig} or ${p.nodeConfig}` };
    }
    return { name: 'config', status: 'ok', detail: found.map((f) => f.file).join(' and ') };
  } catch (e) {
    return { name: 'config', status: 'fail', detail: `${(e as Error).message}; a stopped svalld waits for it to be fixed` };
  }
}

// a machine.json copied from another machine gives this one that machine's id
function machine(d: DoctorDeps): Check {
  const { file, hardwareId: actual } = d.machine;
  let stored: string | undefined;
  try { stored = (JSON.parse(d.read(file) ?? '{}') as { hardwareId?: string }).hardwareId; } catch { /* svalld names a file it cannot read */ }
  if (!stored || !actual) return { name: 'machine id', status: 'skip', detail: `no hardware id to compare ${file} with` };
  return stored === actual
    ? { name: 'machine id', status: 'ok', detail: `${file} was made on this machine` }
    : { name: 'machine id', status: 'warn', detail: `${file} was made on hardware ${stored}, and this machine is ${actual}: ${copiedRemedy(file)}` };
}

/** Why this run is not a person's at a terminal outside the fleets, or undefined when it is. */
export function unattended(env: NodeJS.ProcessEnv, tty: boolean): string | undefined {
  if (!tty) return 'has no terminal';
  // a session an older svalld started carries SVALL_CHAR_ID
  if (env.SVALL_ROBOT_ID || env.SVALL_CHAR_ID) return 'is a robot\'s';
  // $TMUX names the server the terminal runs in, and a fleet's is the tmux.sock in its home
  const sock = env.TMUX?.split(',')[0];
  const home = sock && path.dirname(sock);
  if (home && sock === resolvePaths(home).tmuxSock && fs.existsSync(resolvePaths(home).fleetConfig)) return 'is in a fleet\'s tmux pane';
  return undefined;
}

/**
 * `svall doctor --rebind`: machine.json bound to this machine's hardware, for a person whose machine changed hardware
 * under it; on a copy of another machine's file, both would go by one id.
 */
export function rebindMachineFile(o: { file: string; hardwareId?: string; unattended?: string; read(file: string): string | undefined; rebind(hardwareId: string): void }): { ok: boolean; message: string } {
  if (o.unattended) return { ok: false, message: `nothing was changed: rebinding machine.json needs a person at a terminal outside any fleet's agents and tmux panes, and this run ${o.unattended}` };
  if (!o.hardwareId) return { ok: false, message: `this machine's hardware id cannot be read, so ${o.file} has nothing to be bound to` };
  let stored: string | undefined;
  try { stored = (JSON.parse(o.read(o.file) ?? '{}') as { hardwareId?: string }).hardwareId; } catch { /* svalld names a file it cannot read */ }
  if (stored === o.hardwareId) return { ok: true, message: `${o.file} was made on this machine: there is nothing to rebind` };
  o.rebind(o.hardwareId);
  return { ok: true, message: `${o.file} is bound to this machine's hardware: restart svalld to run its fleets as this machine` };
}

async function heldBy(d: DoctorDeps, port: number, host?: string): Promise<string | undefined> {
  try {
    const out = await d.run('lsof', ['-nP', `-iTCP${host ? `@${host}` : ''}:${port}`, '-sTCP:LISTEN', '-Fpc']);
    const pid = /^p(\d+)$/m.exec(out)?.[1];
    return pid && `${/^c(.+)$/m.exec(out)?.[1] ?? 'a process'} (pid ${pid})`;
  } catch { return undefined; }
}

async function svalld(t: Target, d: DoctorDeps): Promise<Check> {
  const paths = resolvePaths(t.home);
  const port = d.read(paths.port)?.trim();
  if (!port) {
    // svalld does not start while another process listens on the port node.json sets, on its host: one on another
    // address, even a wildcard, leaves that bind free
    const [file, schema]: [string, z.ZodTypeAny] = d.read(paths.fleetConfig) === undefined && d.read(paths.legacyConfig) !== undefined
      ? [paths.legacyConfig, Config] : [paths.nodeConfig, NodeConfig];
    let set: number | undefined;
    let host: string | undefined;
    try {
      const text = d.read(file) ?? '{}';
      parseConfig(text, file, schema);
      ({ port: set, host = '127.0.0.1' } = JSON.parse(text) as { port?: number; host?: string });
    } catch { /* the config check reports it */ }
    const by = set ? await heldBy(d, set, host) : undefined;
    if (by) return { name: 'svalld', status: 'fail', detail: `not running: ${by} holds port ${set}, which ${file} sets; stop it, or take port out of ${path.basename(file)}` };
    // the daemon runs while Svall is open on the fleet; one that stopped otherwise says why in the log below
    return { name: 'svalld', status: 'warn', detail: `not running (no port file in ${t.home}): it starts when Svall opens on this fleet` };
  }
  try {
    (await d.connect(t.home)).close();
    return { name: 'svalld', status: 'ok', detail: `running on port ${port}` };
  } catch (e) {
    const by = await heldBy(d, Number(port));
    return { name: 'svalld', status: 'fail', detail: `port ${port} does not answer${by ? `; ${by} holds it` : ''}`, raw: (e as Error).message };
  }
}

async function hookReceiver(t: Target, d: DoctorDeps): Promise<Check> {
  const paths = resolvePaths(t.home);
  // the daemon listens only while Svall is open on the fleet, as the svalld check says
  if (!d.read(paths.port)?.trim()) return { name: 'hook receiver', status: 'skip', detail: 'not checked', raw: "it waits for Svall's background service" };
  const path = paths.hooksSock;
  try {
    await d.connectHook(path);
    return { name: 'hook receiver', status: 'ok', detail: 'answers', raw: path };
  } catch (e) {
    // node adds " - Local (undefined:undefined)" to a socket's error message, so the code stands for it
    const why = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
    return { name: 'hook receiver', status: 'fail', detail: 'does not answer', action: restartHint(t), raw: `${path} does not answer (${why})` };
  }
}

async function launchd(t: Target, d: DoctorDeps): Promise<Check> {
  if (!t.managed) return { name: 'launchd', status: 'ok', detail: 'not managed', raw: `${t.home} is not a profile home` };
  const label = profileLabel(t.name);
  try {
    const out = await d.run('launchctl', ['print', `gui/${d.uid}/${label}`]);
    // the service's own fields sit one tab in; deeper ones belong to its endpoints and triggers
    const fields = out.split('\n').filter((l) => /^\t(state|last exit code|runs) =/.test(l)).map((l) => l.trim());
    // a job at rest is the fleet with its window shut; only one that last exited in failure is wrong
    const failed = !fields.includes('state = running') && fields.some((f) => /^last exit code = [1-9]/.test(f));
    const raw = `${label}: ${fields.join(', ') || 'loaded'}`;
    return failed ? { name: 'launchd', status: 'fail', detail: 'stopped with an error', raw } : { name: 'launchd', status: 'ok', detail: fields.includes('state = running') ? 'running' : 'loaded', raw };
  } catch {
    return { name: 'launchd', status: 'fail', detail: 'not loaded', action: `${SHIM} ${t.name === PRIVATE ? 'setup' : t.name}`, raw: label, ...(t.name === PRIVATE && { run: `${SHIM} setup` }) };
  }
}

function plistOf(t: Target, d: DoctorDeps): { plist: string; fix: string } {
  const label = profileLabel(t.name);
  const plist = plistFile(d.launchAgentsDir, label);
  return { plist, fix: t.name === PRIVATE ? `${SHIM} setup` : `launchctl bootout gui/${d.uid}/${label}, delete ${plist}, then ${SHIM} ${t.name}` };
}

// launchd finds a checkout's node through the plist's PATH, which starts at the node setup ran with; the app names its own
function daemonNode(t: Target, d: DoctorDeps): Check {
  if (!t.managed) return { name: 'daemon node', status: 'skip', detail: 'not managed' };
  const { plist, fix } = plistOf(t, d);
  const run = plistRun(d.read(plist) ?? '');
  const program = run.program[0];
  if (program?.endsWith('/Contents/Helpers/node')) return { name: 'daemon node', status: 'ok', detail: "the app's own", raw: program };
  const dir = run.path[0];
  if (!dir) return { name: 'daemon node', status: 'skip', detail: `no PATH in ${plist}` };
  if (!d.exists(path.join(dir, 'node'))) return { name: 'daemon node', status: 'warn', detail: 'gone', action: fix, raw: `${dir}/node` };
  return /^\/nix\/store\/|\/Cellar\/|\/v?\d+\.\d+\.\d+[^/]*\//.test(`${dir}/`)
    ? { name: 'daemon node', status: 'warn', detail: 'one node version, which the service stops with once it is removed', action: `after changing node: ${fix}`, raw: dir }
    : { name: 'daemon node', status: 'ok', detail: 'found', raw: `${dir}/node` };
}

// launchd runs the plist's program with only the plist's PATH, and logs nothing to svalld.log when it cannot:
// a checkout, app or release moved or deleted since setup, or an agent CLI installed since outside that PATH
function daemonPath(t: Target, d: DoctorDeps): Check {
  if (!t.managed) return { name: 'daemon path', status: 'skip', detail: 'not managed' };
  const { plist, fix } = plistOf(t, d);
  const text = d.read(plist);
  if (text === undefined) return { name: 'daemon path', status: 'skip', detail: `no ${plist}` };
  const run = plistRun(text);
  const missing = run.program.find((p) => !d.exists(p));
  if (missing) return { name: 'daemon path', status: 'fail', detail: 'its program is gone', action: fix, raw: `${missing} is gone, so launchd cannot start svalld` };
  const finds = (dirs: string[], bin: string) => dirs.some((dir) => d.exists(path.join(dir, bin)));
  const lacks = AGENT_KINDS.map((k) => AGENTS[k].bin).filter((bin) => finds(d.pathEnv.split(':'), bin) && !finds(run.path, bin));
  return lacks.length
    ? { name: 'daemon path', status: 'warn', detail: `does not find ${lacks.join(' or ')}`, action: fix, raw: `the PATH in ${plist} has no ${lacks.join(' or ')}, which this shell finds` }
    : { name: 'daemon path', status: 'ok', detail: 'finds the agent CLIs' };
}

// a named fleet's unit is the controller's to write, so there is nothing to type on this machine
const unitFix = (t: Target): string => (t.name === PRIVATE ? `${SHIM} setup` : `${SHIM} host upgrade <this machine> from the controller`);

// launchd and systemd give svalld only the environment its plist or unit holds, which setup took from this account
function daemonEnv(t: Target, d: DoctorDeps): Check {
  if (!t.managed) return { name: 'daemon env', status: 'skip', detail: 'not managed' };
  const keys = Object.keys(d.daemonEnv);
  const linux = d.platform === 'linux';
  if (!keys.length) {
    return { name: 'daemon env', status: 'ok', detail: 'none to carry', raw: 'this account sets none of CLAUDE_CONFIG_DIR, CODEX_HOME, XDG_CONFIG_HOME or XDG_DATA_HOME' };
  }
  const { plist: file, fix } = linux ? { plist: path.join(d.unitDir, svalldUnitName(t.name)), fix: unitFix(t) } : plistOf(t, d);
  const text = d.read(file);
  if (text === undefined) return { name: 'daemon env', status: 'skip', detail: `no ${file}` };
  const lacks = keys.filter((k) => !text.includes((linux ? unitEnv : plistEnv)(k, d.daemonEnv[k])));
  return lacks.length
    ? { name: 'daemon env', status: 'warn', detail: `lacks ${lacks.join(' and ')}`, action: fix, raw: `${file} lacks ${lacks.join(' and ')}, which this account sets`, ...(linux && t.name === PRIVATE && { run: `${SHIM} setup` }) }
    : { name: 'daemon env', status: 'ok', detail: 'same as this account', raw: keys.join(' and ') };
}

// the unit's PATH holds the agents' folders setup found through the login shell, which an agent moved since leaves stale
function unitDaemonPath(t: Target, d: DoctorDeps): Check {
  if (!t.managed) return { name: 'daemon path', status: 'skip', detail: 'not managed' };
  const file = path.join(d.unitDir, svalldUnitName(t.name));
  const text = d.read(file);
  if (text === undefined) return { name: 'daemon path', status: 'skip', detail: `no ${file}` };
  return text.includes(unitEnv('PATH', d.agentPath ?? ''))
    ? { name: 'daemon path', status: 'ok', detail: 'finds the agent CLIs' }
    : { name: 'daemon path', status: 'warn', detail: 'does not find the agent CLIs', action: unitFix(t), raw: `the PATH in ${file} is not where this account's login shell finds the agent CLIs`, ...(t.name === PRIVATE && { run: `${SHIM} setup` }) };
}

// the wrappers take stdout and stderr; doctor's runner reports a failure by throwing
const asRun = (d: DoctorDeps): Run => async (cmd, args) => ({ stdout: await d.run(cmd, args), stderr: '' });

async function unitCheck(name: string, t: Target, d: DoctorDeps): Promise<Check> {
  const unit = svalldUnitName(t.name);
  try {
    const s = await unitStatus(asRun(d), unit);
    const raw = `${unit}: ${s.load}, ${s.active} (${s.sub}), ${s.state}`;
    if (s.active === 'active') return { name, status: 'ok', detail: 'running', raw };
    // setup writes the unit again and starts it
    return { name, status: 'fail', detail: s.load === 'not-found' ? 'not installed' : 'not running', action: unitFix(t), raw, ...(t.name === PRIVATE && { run: `${SHIM} setup` }) };
  } catch (e) {
    return { name, status: 'fail', detail: 'could not be read', raw: (e as Error).message };
  }
}

function systemd(t: Target, d: DoctorDeps): Promise<Check> {
  if (!t.managed) return Promise.resolve({ name: 'systemd', status: 'ok', detail: 'not managed', raw: `${t.home} is not a profile home` });
  return unitCheck('systemd', t, d);
}

async function linger(d: DoctorDeps): Promise<Check> {
  try {
    const l = await lingerState(asRun(d), d.user);
    return l.linger
      ? { name: 'linger', status: 'ok', detail: 'on' }
      : { name: 'linger', status: 'warn', detail: 'off: the fleet stops when you log out', action: l.action, run: l.action };
  } catch (e) {
    return { name: 'linger', status: 'warn', detail: 'could not be read', raw: (e as Error).message };
  }
}

async function limits(t: Target, d: DoctorDeps): Promise<Check[]> {
  if (!d.limits) return [];
  try {
    const r = await d.limits(t);
    const more = r.hits && r.limits.memoryMb ? { action: `${SHIM} host limits ${d.called ?? '<this machine>'} --memory <amount> allows it more` } : {};
    return [{ name: 'limits', status: WHY[r.state] || r.hits ? 'warn' : 'ok', detail: limitsLine(r, d.called ?? 'this machine'), ...more }];
  } catch (e) {
    return [{ name: 'limits', status: 'warn', detail: (e as Error).message }];
  }
}

// a person at this machine is told of the fleet's other releases; a controller's check of it is about the machine alone
async function releases(t: Target, d: DoctorDeps): Promise<Check[]> {
  if (!d.fleetMachines || !d.release || d.called !== undefined) return [];
  const machines = await d.fleetMachines(t).catch(() => []);
  if (machines.length < 2 || d.release === 'dev') return [];
  const gaps = releaseGaps(machines, d.release);
  const unknown = machines.filter((m) => !m.release).map((m) => m.name);
  const untold = unknown.length ? `; ${new Intl.ListFormat('en').format(unknown)} ${unknown.length === 1 ? 'has' : 'have'} not said ${unknown.length === 1 ? 'its release' : 'their releases'} yet` : '';
  if (!gaps.length) return [{ name: 'releases', status: 'ok', detail: `${unknown.length ? 'every other machine' : 'every machine of the fleet'} runs ${d.release}${untold}` }];
  const advice = releaseAdvice(machines, d.release);
  const by = (what: ReleaseAdvice['do']) => machines.filter((m) => advice.get(m.id)?.do === what).map((m) => m.name);
  const list = (ns: string[]) => new Intl.ListFormat('en').format(ns);
  const [here, upgrade, own] = [by('update-here'), by('upgrade'), by('self')];
  const action = here.length ? `update Svall on this machine${gaps.length > here.length ? ' first' : ''}`
    : [upgrade.length ? `${SHIM} host upgrade ${upgrade[0]}${upgrade.length > 1 ? ', then each other one' : ''}, on the Mac or the fleet's home` : '',
      own.length ? `update Svall on ${list(own)}, as ${own.length === 1 ? 'it dials' : 'they dial'} in` : ''].filter(Boolean).join('; ');
  return [{ name: 'releases', status: 'warn', detail: `${gaps.map((g) => `${g.name} runs ${g.release}, ${g.gap}`).join('; ')}; this machine runs ${d.release}${untold}`, action }];
}

function hooks(d: DoctorDeps): Check {
  if (d.integrations && !d.integrations.includes('claude')) return { name: 'hooks', status: 'skip', detail: 'turned off in setup' };
  if (!d.found.includes('claude') && !d.exists(path.dirname(d.settingsPath))) return { name: 'hooks', status: 'skip', detail: 'Claude Code is not installed' };
  const text = d.read(d.settingsPath);
  let ok = false;
  let current = false;
  let disabled = false;
  try {
    const settings = text === undefined ? undefined : JSON.parse(text);
    ok = settings !== undefined && hooksInstalled(settings, d.hooksHome);
    current = ok && claudeHooksCurrent(settings, d.hooksHome);
    disabled = settings?.disableAllHooks === true;
  } catch { /* unparseable counts as missing */ }
  if (!ok) return { name: 'hooks', status: 'fail', detail: `not installed in ${d.settingsPath}: ${SHIM} setup`, run: `${SHIM} setup` };
  if (disabled) return { name: 'hooks', status: 'fail', detail: `${d.settingsPath} sets disableAllHooks, so no robot gets a status; remove it` };
  return current
    ? { name: 'hooks', status: 'ok', detail: `installed in ${d.settingsPath}` }
    : { name: 'hooks', status: 'warn', detail: `out of date in ${d.settingsPath}: run ${SHIM} setup`, run: `${SHIM} setup` };
}

export async function codexCheck(d: Pick<DoctorDeps, 'codex' | 'exists' | 'read' | 'hooksHome' | 'found' | 'integrations' | 'codexTrust'>): Promise<Check> {
  if (d.integrations && !d.integrations.includes('codex')) return { name: 'codex hooks', status: 'skip', detail: 'turned off in setup' };
  if (!d.found.includes('codex') && !d.exists(d.codex.dir)) return { name: 'codex hooks', status: 'skip', detail: 'not installed' };
  const script = resolvePaths(d.hooksHome).hookScript;
  let written = false;
  let current = false;
  try {
    const hooks = JSON.parse(d.read(d.codex.hooks) ?? '{}');
    written = codexInstalled(hooks, script);
    current = written && codexHooksCurrent(hooks, script);
  } catch { /* unparseable counts as missing */ }
  if (!written) return { name: 'codex hooks', status: 'fail', detail: `not installed in ${d.codex.hooks}: ${SHIM} setup`, run: `${SHIM} setup` };
  if (!current) return { name: 'codex hooks', status: 'warn', detail: `out of date in ${d.codex.hooks}: run ${SHIM} setup, then trust them in Codex`, run: `${SHIM} setup` };
  const trust = await d.codexTrust();
  if (!trust) return { name: 'codex hooks', status: 'ok', detail: `installed in ${d.codex.hooks}; couldn't ask Codex about trust, check /hooks in Codex` };
  return trust.untrusted
    ? { name: 'codex hooks', status: 'warn', detail: 'not trusted yet: start codex and choose "Trust all and continue", or trust them in /hooks', run: 'codex' }
    : { name: 'codex hooks', status: 'ok', detail: `installed in ${d.codex.hooks}; trusted` };
}

// Codex runs each command in a bwrap user namespace, which AppArmor's restriction denies a program it has no profile for
async function codexSandbox(d: DoctorDeps): Promise<Check> {
  const name = 'codex sandbox';
  if (!d.found.includes('codex')) return { name, status: 'skip', detail: 'not installed' };
  if (d.read(USERNS_RESTRICTED)?.trim() !== '1') return { name, status: 'skip', detail: 'AppArmor does not restrict user namespaces here' };
  try {
    await d.run('codex', ['sandbox', '--', 'true'], { path: d.agentPath });
    return { name, status: 'ok', detail: 'starts, with AppArmor restricting user namespaces' };
  } catch (e) {
    const err = e as Error & { killed?: boolean; code?: unknown };
    // execFile's message is its own first line, then what the command wrote to stderr
    const said = err.message.trim().split('\n').slice(1).join('\n').trim();
    if (BWRAP_DENIED.test(said)) {
      return { name, status: 'warn', detail: `AppArmor keeps bwrap from making the user namespace Codex runs commands in (${said.split('\n').at(-1)}), so a Codex robot asks before each one: ${BWRAP_PROFILE}`, run: BWRAP_COMMAND };
    }
    const why = err.killed ? 'it did not finish in time' : said.split('\n').at(-1) || `exit ${String(err.code)}, nothing said`;
    return { name, status: 'warn', detail: `codex sandbox -- true failed (${why}): run codex sandbox -- true there to see why` };
  }
}

export function opencodeCheck(d: Pick<DoctorDeps, 'opencode' | 'exists' | 'read' | 'found' | 'integrations'>): Check {
  if (d.integrations && !d.integrations.includes('opencode')) return { name: 'opencode plugin', status: 'skip', detail: 'turned off in setup' };
  if (!d.found.includes('opencode') && !d.exists(d.opencode.dir)) return { name: 'opencode plugin', status: 'skip', detail: 'not installed' };
  const text = d.read(d.opencode.plugin);
  if (text === undefined) return { name: 'opencode plugin', status: 'fail', detail: `not installed in ${d.opencode.plugin}: ${SHIM} setup`, run: `${SHIM} setup` };
  return opencodePluginCurrent(text)
    ? { name: 'opencode plugin', status: 'ok', detail: `installed in ${d.opencode.plugin}` }
    : { name: 'opencode plugin', status: 'warn', detail: `out of date in ${d.opencode.plugin}: run ${SHIM} setup`, run: `${SHIM} setup` };
}

function shims(d: DoctorDeps): Check {
  return d.shimsCurrent
    ? { name: 'shims', status: 'ok', detail: `${SHIM} in ${d.shimDir} runs this build` }
    : { name: 'shims', status: 'warn', detail: `missing or not what this build writes: run ${SHIM} setup from the build you use` };
}

// only the build it runs: the plist's PATH and env come from the shell setup ran in, which the daemon checks compare
function plistCheck(t: Target, d: DoctorDeps): Check {
  if (!t.managed) return { name: 'launchd plist', status: 'skip', detail: 'not managed' };
  const { plist, fix } = plistOf(t, d);
  const text = d.read(plist);
  if (text === undefined) return { name: 'launchd plist', status: 'warn', detail: `missing: ${fix}` };
  return plistRun(text).program.join('\n') === d.daemon.join('\n')
    ? { name: 'launchd plist', status: 'ok', detail: `${plist} runs this build` }
    : { name: 'launchd plist', status: 'warn', detail: `runs another build: ${fix}, from the build you use` };
}

export async function doctor(t: Target, d: DoctorDeps): Promise<Report> {
  const paths = resolvePaths(t.home);
  const linux = d.platform === 'linux';
  const checks = [
    ...await preflight(d),
    await gh(d),
    config(t, d),
    machine(d),
    await svalld(t, d),
    ...await releases(t, d),
    await hookReceiver(t, d),
    ...(linux
      ? [await systemd(t, d), daemonEnv(t, d), unitDaemonPath(t, d), await linger(d), ...await limits(t, d)]
      : [await launchd(t, d), daemonNode(t, d), daemonPath(t, d), daemonEnv(t, d)]),
    hooks(d),
    await codexCheck(d),
    ...(linux ? [await codexSandbox(d)] : []),
    opencodeCheck(d),
    shims(d),
    ...(linux ? [] : [plistCheck(t, d)]),
  ];
  const lines = (d.read(paths.log) ?? '').split('\n').filter(Boolean).slice(-LOG_LINES);
  return {
    home: t.home,
    config: { fleet: paths.fleetConfig, node: paths.nodeConfig },
    checks,
    log: { path: paths.log, lines },
  };
}

/** One padded line per check, for a report too short to group, and what a tool said under one that failed or warned. */
export function checkLines(checks: Check[]): string[] {
  const width = Math.max(...checks.map((c) => c.name.length));
  return checks.map((c) => `${MARK[c.status]} ${c.name.padEnd(width)}  ${tickMark(c.tick)}${[c.detail, c.action].filter(Boolean).join(' -> ')}${rawLines(c)}`);
}

/** What `svall doctor` prints when it is not asked for JSON. */
export function reportLines(report: Report, color = false): string[] {
  return [
    ...(report.version ? [`svall ${report.version}`] : []),
    `fleet ${report.home}`,
    `config ${report.config.fleet} and ${report.config.node}`,
    renderGroups(grouped(report.checks), color),
    '',
    `last ${LOG_LINES} lines of ${report.log.path}:`,
    ...(report.log.lines.length ? report.log.lines : ['(empty)']),
  ];
}

const execFileP = promisify(execFile);

function connectHook(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(path);
    socket.setTimeout(1000, () => socket.destroy(new Error('timed out')));
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('error', reject);
  });
}

export function doctorActions(target: () => Target, json: () => boolean, platform: NodeJS.Platform) {
  return { doctor: async (o: { rebind?: boolean }) => {
    if (o.rebind) {
      const file = path.join(configDir(), 'machine.json');
      const r = rebindMachineFile({
        file, hardwareId: hardwareId(), read: readOrUndefined, rebind: (hw) => rebindMachine(hw),
        unattended: unattended(process.env, process.stdin.isTTY === true && process.stdout.isTTY === true),
      });
      process.stdout.write(`${r.message}\n`);
      if (!r.ok) process.exitCode = 1;
      return;
    }
    const t = target();
    let integrations: AgentKind[] | undefined;
    try { integrations = peekConfig(resolvePaths(profileHome(PRIVATE))).integrations; } catch { /* the private fleet's doctor reports it */ }
    const { launchAgents, shimDir } = userPaths();
    // a login shell asked over ssh must leave host add's doctor its own time to answer
    const login = platform === 'linux' ? await agentLoginEnv((cmd, args) => execFileP(cmd, args, { timeout: 10_000 })) : { homes: launchdEnv(), agentDirs: [] };
    const daemonEnv = login.homes;
    const pre = realPreflightDeps(t.home, platform, platform === 'linux' ? daemonEnv : {}, login.agentDirs);
    // the hooks are checked where the daemon's agents read them, which an ssh command's env may not name
    const codex = codexPaths(daemonEnv);
    const report: Report = { version: checkoutVersion(), ...(platform === 'linux' && { daemonEnv, daemonPath: pre.agentPath }), ...await doctor(t, {
      ...pre,
      read: readOrUndefined,
      connect: (home) => Client.connect(home),
      connectHook,
      uid: os.userInfo().uid,
      settingsPath: path.join(claudePaths(daemonEnv).dir, 'settings.json'),
      hooksHome: profileHome(PRIVATE),
      launchAgentsDir: launchAgents,
      unitDir: unitDirOf(os.homedir()),
      daemonEnv,
      codex,
      opencode: opencodePaths(daemonEnv),
      exists: fs.existsSync,
      found: findAgents(pre.agentPath ?? pre.pathEnv),
      integrations,
      codexTrust: () => askCodexTrust({ codexHome: codex.dir, script: resolvePaths(profileHome(PRIVATE)).hookScript }),
      shimsCurrent: shimsCurrent(shimDir, ownRuntime()),
      ...(process.platform === 'linux' && {
        limits: (t: Target) => withClient(() => Client.connect(t.home), (c) => c.call('machines.limits', {}))
          .catch(() => readLimits({ fleet: t.name, home: t.home, unitDir: unitDirOf(os.homedir()), run: realRun })),
      }),
      ...(process.env.SVALL_HOME_WORD && { called: process.env.SVALL_HOME_WORD }),
      release: releaseVersion(),
      fleetMachines: (t: Target) => withClient(() => Client.connect(t.home), (c) => c.call('machines.list', {})).then((r) => r.machines),
      daemon: ownRuntime().daemon,
      user: os.userInfo().username,
      machine: { file: path.join(configDir(), 'machine.json'), hardwareId: hardwareId() },
    }) };
    printResult(report, json(), () => reportLines(report, useColor()).join('\n'));
    if (report.checks.some((c) => c.status === 'fail')) process.exitCode = 1;
  } };
}
