import fs from 'node:fs';
import path from 'node:path';
import type { AgentKind } from '@svall/protocol';
import {
  claudeHooksCurrent, codexHooksCurrent, hookRemovals, installClaudeHooks, installCodexHooks, readCodexHooks, requireWritableHooks, type Removal,
} from './agent-hooks.js';
import { isExecutable } from './agents.js';
import type { CodexPaths } from './codex/install.js';
import { initConfig, loadConfig, peekConfig, reservedFleetNames } from './config.js';
import { writeDurable } from './durable.js';
import { bootstrapAgent, isLoaded, plistCurrent, plistFile, takenOverBy, writePlist } from './launchd.js';
import { installOpencodePlugin, opencodePluginCurrent, removeOpencodePlugin, type OpencodePaths } from './opencode/install.js';
import { LAUNCHD_LABEL, PRIVATE, SHIM, homePrefix, profileLabel, profileOf, reservedProfileHomes } from './profile.js';
import { HOOK_SCRIPT, expandHome, realPathOrSelf as realPath, resolvePaths, type Paths } from './paths.js';
import { assetDir, hookHelperSource, hookHelperSources, variant, type Runtime } from './runtime.js';
import { readJsonSettings, readOrUndefined, writeJsonSettings, type JsonSettings } from './settings-file.js';
import { shq } from './text.js';
import { pathRecordFile, setupPath } from './setup-path.js';
import { requireSvallPermissions, setSvallPermissions, svallPermissionsStale } from './svall-permissions.js';

// the scripts speak the daemon's socket protocol, so every daemon start refreshes them and the helper that stands in
// for them; without a built helper the scripts run
export function installHookScripts(paths: Paths, helper: string | undefined = hookHelperSource()): void {
  const hooksSrc = assetDir('hooks');
  // a hook may be reading a script as it is replaced, so an unchanged one stays and a changed one is renamed into place
  for (const [name, dest] of [[HOOK_SCRIPT, paths.hookScript], ['claude-status.mjs', paths.statusScript]]) {
    const text = fs.readFileSync(path.join(hooksSrc, name), 'utf8');
    if (readOrUndefined(dest) !== text) writeDurable(dest, Buffer.from(text), { mode: 0o644 });
  }
  const tmp = `${paths.hookHelper}.${process.pid}.tmp`;
  try {
    // a checkout's build older than its sources would run in place of newer scripts
    if (!helper || !isExecutable(helper) || hookHelperSources().some((s) => fs.statSync(s).mtimeMs > fs.statSync(helper).mtimeMs)) {
      fs.rmSync(paths.hookHelper, { force: true });
      return;
    }
    // a new file's first run waits ~90 ms on its signature check, so an unchanged one stays
    if (isExecutable(paths.hookHelper) && fs.readFileSync(helper).equals(fs.readFileSync(paths.hookHelper))) return;
    // renamed into place, as a hook may be running the old file and macOS kills a process whose binary changes under it
    fs.copyFileSync(helper, tmp);
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, paths.hookHelper);
  } catch {
    // the helper only saves time, so one that cannot be put in place leaves the scripts to run
    fs.rmSync(tmp, { force: true });
    fs.rmSync(paths.hookHelper, { force: true });
  }
}

// every daemon start refreshes Svall's instructions and the skills the mission control buttons call in the crew's cwd;
// the CLAUDE.md and the settings are the user's, seeded once, and only `svall setup` replaces edited settings, keeping a copy
export function installHomeTemplate(cwd: string, o: { replaceSettings: boolean; addRetro?: boolean }): string[] {
  const done: string[] = [];
  const template = assetDir('home');
  const skills = assetDir('skills');
  const dir = expandHome(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const claudeMd = path.join(dir, 'CLAUDE.md');
  if (!fs.existsSync(claudeMd)) {
    fs.copyFileSync(path.join(template, 'CLAUDE.md'), claudeMd);
    done.push(`home CLAUDE.md -> ${claudeMd}`);
  }
  const dotClaude = path.join(dir, '.claude');
  fs.mkdirSync(dotClaude, { recursive: true });
  fs.cpSync(path.join(template, '.claude/rules'), path.join(dotClaude, 'rules'), { recursive: true, force: true });
  done.push(`home rules -> ${dotClaude}/rules`);
  fs.cpSync(skills, path.join(dotClaude, 'skills'), { recursive: true, force: true });
  done.push(`home skills -> ${dotClaude}/skills`);
  // codex reads AGENTS.md, .agents/skills and .codex/rules instead; each start writes them from the same template
  const agentsMd = path.join(dir, 'AGENTS.md');
  const agentsHeader = '<!-- svalld rewrites this file on every start from .claude/rules/svall.md and CLAUDE.md; add your own rules to CLAUDE.md -->';
  // CLAUDE.md -> AGENTS.md (a common convention) would otherwise make AGENTS.md read, then append, itself
  if (fs.existsSync(agentsMd) && fs.existsSync(claudeMd) && realPath(agentsMd) === realPath(claudeMd)) {
    done.push(`home AGENTS.md left alone, as it is CLAUDE.md, so a Codex crew misses Svall's rules -> ${agentsMd}`);
  } else {
    if (fs.existsSync(agentsMd) && !fs.readFileSync(agentsMd, 'utf8').startsWith(agentsHeader)) {
      const backup = `${agentsMd}.bak-${Date.now()}`;
      fs.copyFileSync(agentsMd, backup);
      done.push(`backup -> ${backup}`);
    }
    const rules = fs.readFileSync(path.join(template, '.claude/rules/svall.md'), 'utf8');
    writeDurable(agentsMd, Buffer.from(`${agentsHeader}\n\n${rules}\n${fs.readFileSync(claudeMd, 'utf8')}`), { mode: 0o644 });
    done.push(`home AGENTS.md -> ${agentsMd}`);
  }
  fs.cpSync(skills, path.join(dir, '.agents/skills'), { recursive: true, force: true });
  done.push(`home codex skills -> ${dir}/.agents/skills`);
  fs.cpSync(path.join(template, '.codex/rules'), path.join(dir, '.codex/rules'), { recursive: true, force: true });
  done.push(`home codex rules -> ${dir}/.codex/rules`);
  const settings = path.join(dotClaude, 'settings.json');
  const shipped = fs.readFileSync(path.join(template, '.claude/settings.json'), 'utf8');
  const read = fs.existsSync(settings) ? fs.readFileSync(settings, 'utf8') : undefined;
  // settings that allow `svall char` gain the same rules for `svall robot`, the name the rules use
  const robot = read && !read.includes('"Bash(svall robot ') ? read.replace(/^(\s*)"Bash\(svall char ([^"]+)\)"/gm, '$1"Bash(svall robot $2)",\n$1"Bash(svall char $2)"') : read;
  const retro = robot && o.addRetro ? withRetro(robot, shipped) : robot;
  // settings that allow `svall retro findings` gain `svall retro show`, which prints one of its findings
  const shown = retro && !retro.includes('"Bash(svall retro show:') ? retro.replace(/^(\s*)"Bash\(svall retro findings:\*\)"/m, '$1"Bash(svall retro findings:*)",\n$1"Bash(svall retro show:*)"') : retro;
  // settings that allow `svall robot update` gain `svall robot send`, which messages a robot as this one, and so for `char`
  const sent = shown && !shown.includes('"Bash(svall robot send:') ? shown.replace(/^(\s*)"Bash\(svall (robot|char) update:\*\)"/gm, '$1"Bash(svall $2 update:*)",\n$1"Bash(svall $2 send:*)"') : shown;
  // Upgrade unedited mission control settings, whatever order the steps above left the rules in. Leave custom permissions to their owner.
  const previous = shipped.replace(/^ *"Bash\(svall (robot|char) (ask|resolve):\*\)",\n/gm, '');
  const lines = (t?: string) => t?.split('\n').map((l) => l.replace(/,$/, '')).sort().join('\n');
  const current = lines(sent) === lines(previous) ? shipped : sent;
  if (current !== read) {
    writeDurable(settings, Buffer.from(current!), { mode: 0o644 });
    done.push(`home settings -> ${settings}`);
  }
  if (current === shipped) return done;
  if (current !== undefined) {
    if (!o.replaceSettings) return done;
    const backup = `${settings}.bak-${Date.now()}`;
    fs.copyFileSync(settings, backup);
    done.push(`backup -> ${backup}`);
  }
  writeDurable(settings, Buffer.from(shipped), { mode: 0o644 });
  done.push(`home settings -> ${settings}`);
  return done;
}

// the shipped `svall retro` rules, after the scribe's in the allow list of settings that allow no `svall retro` yet
function withRetro(text: string, shipped: string): string {
  let json: { permissions?: { allow?: unknown } } | null;
  try { json = JSON.parse(text); } catch { throw new Error('.claude/settings.json is not JSON, so the svall retro rules could not be added'); }
  const allow = json?.permissions?.allow;
  if (!Array.isArray(allow) || allow.some((r) => String(r).startsWith('Bash(svall retro'))) return text;
  const retro = (JSON.parse(shipped).permissions.allow as string[]).filter((r) => r.startsWith('Bash(svall retro '));
  const scribe = allow.indexOf('Bash(svall scribe sweep:*)');
  allow.splice(scribe < 0 ? allow.length : scribe + 1, 0, ...retro);
  return `${JSON.stringify(json, null, 2)}\n`;
}

export type FleetHome = { home: string; port?: number };

/** What a fleet home needs before its daemon starts: the hook scripts and the config. */
export function setupFleetHome(o: FleetHome): string[] {
  const done: string[] = [];
  const paths = resolvePaths(o.home);
  installHookScripts(paths);
  done.push(`hook script -> ${paths.hookScript}`);
  done.push(`statusline script -> ${paths.statusScript}`);
  for (const file of initConfig(paths, { port: o.port }, (line) => done.push(line))) done.push(`config -> ${file}`);
  return done;
}

export type HomeSetup = FleetHome & { label: string; runtime: Runtime; launchAgentsDir: string };

export async function setupHome(o: HomeSetup): Promise<string[]> {
  const done = setupFleetHome(o);
  done.push(`launchd plist -> ${writePlist(o)}`);
  return done;
}

/** Points every fleet but the private one at `runtime`, as moving or updating the app leaves their plists behind. */
export async function refreshFleetPlists(o: { homes: string[]; runtime: Runtime; launchAgentsDir: string; launchctl: boolean; takeOver: boolean }): Promise<{ done: string[]; restarted: string[] }> {
  const done: string[] = [];
  const restarted: string[] = [];
  for (const home of o.homes) {
    const name = profileOf(home);
    const label = profileLabel(name);
    if (name === PRIVATE || plistCurrent({ home, label, launchAgentsDir: o.launchAgentsDir, runtime: o.runtime })) continue;
    const owner = o.takeOver ? undefined : takenOverBy(readOrUndefined(plistFile(o.launchAgentsDir, label)), o.runtime);
    if (owner) { done.push(`left ${home}, which ${owner} runs`); continue; }
    // one fleet that cannot be set up, such as one whose config svalld would refuse, must not cost the others their refresh
    try {
      done.push(...await setupHome({ home, label, runtime: o.runtime, launchAgentsDir: o.launchAgentsDir }));
      // a fleet the user left stopped stays stopped
      if (o.launchctl && await isLoaded(label)) {
        done.push(await bootstrapAgent(o.launchAgentsDir, label));
        restarted.push(label);
      }
    } catch (e) {
      done.push(`left ${home}: ${(e as Error).message}`);
    }
  }
  return { done, restarted };
}

// Svall Dev also answers to `svall`, the name the briefs use, while no release has installed its own
export const shimNames = (shimDir: string): string[] => {
  if (variant === 'release') return [SHIM];
  let text = '';
  try { text = fs.readFileSync(path.join(shimDir, 'svall'), 'utf8'); } catch { /* none yet */ }
  return text.includes('Contents/Resources/runtime/svall.mjs') ? [SHIM] : [SHIM, 'svall'];
};

/** The command line that runs `r`'s CLI, which still works once uninstall has removed the shims. */
export const cliCommand = (r: Runtime): string => r.cli.map(shq).join(' ');

export const shimText = (r: Runtime): string => `#!/bin/sh\nexec ${cliCommand(r)} "$@"\n`;

// a companion release's shim links to its svall through `current`, by the full path: the kernel resolves a relative
// link from the folder a linked ~/.local/bin really is
const releaseLink = (release: string): string => path.join(release, 'bin', 'svall');

const linkOf = (file: string): string | undefined =>
  (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.readlinkSync(file) : undefined);

const shimCurrent = (file: string, runtime: Runtime): boolean =>
  (runtime.release ? linkOf(file) === releaseLink(runtime.release) : readOrUndefined(file) === shimText(runtime));

/** Whether the shims hold what setup would write now to run `runtime`. */
export const shimsCurrent = (shimDir: string, runtime: Runtime): boolean => shimNames(shimDir).every((name) => shimCurrent(path.join(shimDir, name), runtime));

const SHIM_MARKS = ['packages/cli/src/main.ts', 'Contents/Resources/runtime/svall.mjs'];
const RELEASE_DIR = path.join('share', 'svall');

/** Whether setup wrote `file`: a link into an installed release, or a script that runs a checkout's or the app's CLI. */
export function ownShim(file: string): boolean {
  if (linkOf(file)?.includes(RELEASE_DIR)) return true;
  const text = readOrUndefined(file);
  return text !== undefined && SHIM_MARKS.some((m) => text.includes(m));
}

/** Whether a file or link that setup did not write is at `file`. */
export const foreignShim = (file: string): boolean => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined && !ownShim(file);

/** Whether a line of setup's report names a shim it left, which only the user can move. */
export const leftShim = (line: string): boolean => /^left .*, which Svall did not write: /.test(line);

// a companion release is reached through `current`, so an upgrade that moves it needs no new shim
function writeShims(shimDir: string, runtime: Runtime): string[] {
  fs.mkdirSync(shimDir, { recursive: true });
  return shimNames(shimDir).map((name) => {
    const shim = path.join(shimDir, name);
    if (foreignShim(shim)) return `left ${shim}, which Svall did not write: move it away and run setup again to have ${name} run Svall`;
    if (runtime.release) {
      const tmp = `${shim}.${process.pid}.tmp`;
      fs.rmSync(tmp, { force: true });
      fs.symlinkSync(releaseLink(runtime.release), tmp);
      fs.renameSync(tmp, shim);
    } else writeDurable(shim, Buffer.from(shimText(runtime)), { mode: 0o755 });
    return `shim -> ${shim}`;
  });
}

export function setupUser(o: { home: string; settings?: JsonSettings; codexHooks?: JsonSettings; shimDir: string; runtime: Runtime; replaceSettings: boolean }): string[] {
  const paths = resolvePaths(o.home);
  // a first install runs from a staging copy that is deleted after it, so the hooks name the installed node
  const done = installClaudeHooks(o.home, o.settings, o.runtime.release && path.join(o.runtime.release, 'node', 'bin', 'node'));
  done.push(...installCodexHooks(paths.hookScript, o.codexHooks));
  done.push(...writeShims(o.shimDir, o.runtime));

  // the home folder comes last and never fails the run: an unreadable config or an unwritable cwd
  // must not cost the user the hooks, the plist and the shim
  try {
    done.push(...installHomeTemplate(loadConfig(paths).home.cwd, { replaceSettings: o.replaceSettings }));
  } catch (e) {
    done.push(`home folder skipped: ${(e as Error).message}`);
  }
  for (const r of reservedProfileHomes(path.dirname(o.home))) {
    const to = path.join(path.dirname(r.home), `${homePrefix}${r.rename}`);
    let cwd: string | undefined;
    try { cwd = expandHome(peekConfig(resolvePaths(r.home)).home.cwd, path.dirname(r.home)); } catch { /* a config this cannot read is that fleet's own start to report */ }
    const also = cwd?.startsWith(`${r.home}/`) ? `, set home.cwd in ${path.join(to, 'fleet.json')} to ${path.join(to, path.relative(r.home, cwd))}` : '';
    done.push(`${r.home} holds a fleet named ${r.name}, a name ${SHIM} now keeps for its own command, so no -p reaches it: mv ${r.home} ${to}${also}, then ${SHIM} ${r.rename}`);
  }
  for (const r of reservedFleetNames(path.dirname(o.home))) {
    done.push(`${r.home} holds a fleet named ${r.name}, a name ${SHIM} now keeps for its own command, so the fleet goes without it; give it another in Settings`);
  }
  return done;
}

export type SetupOptions = {
  home: string; settingsPath: string; codex: CodexPaths; opencode: OpencodePaths; launchAgentsDir: string; shimDir: string; runtime: Runtime;
  // the agent CLIs on PATH; absent, Claude counts as installed
  agents?: AgentKind[]; integrations?: AgentKind[];
  pathFile?: string; pathFish?: boolean; svallPermissions?: boolean;
};

export type SetupState = { settings?: JsonSettings; codexHooks?: JsonSettings; opencodeWanted: boolean; removals: Removal[]; hooksStale: boolean; shimsStale: boolean; plistStale: boolean; permissionsStale: boolean };

const wants = (o: { integrations?: AgentKind[] }, k: AgentKind): boolean => !o.integrations || o.integrations.includes(k);

/** The Claude settings and Codex hooks setup writes, for the agents found here and left on, and what it takes out of the
 *  others' files, each read and checked first; throws on one it could not write back. */
export function hookFiles(o: Pick<SetupOptions, 'home' | 'settingsPath' | 'codex' | 'agents' | 'integrations'>): { settings?: JsonSettings; codexHooks?: JsonSettings; removals: Removal[] } {
  const claudeWanted = wants(o, 'claude') && (!o.agents || o.agents.includes('claude') || fs.existsSync(path.dirname(o.settingsPath)));
  const codexWanted = wants(o, 'codex') && (!!o.agents?.includes('codex') || fs.existsSync(o.codex.dir));
  const settings = claudeWanted ? readJsonSettings(o.settingsPath) : undefined;
  const codexHooks = readCodexHooks(o.codex, codexWanted);
  requireWritableHooks(o.home, settings, codexHooks);
  return { settings, codexHooks, removals: hookRemovals({ ...o, claudeWanted, codexWanted }) };
}

/** What setup finds for the private fleet at `o.home`: the agent files it would write, read and checked before anything
 *  is written, and which of the hooks, the shims, the plist and the svall permissions it would change. Throws on a file it could not write back. */
export function setupState(o: SetupOptions): SetupState {
  const { settings, codexHooks, removals } = hookFiles(o);
  const opencodeWanted = wants(o, 'opencode') && (!!o.agents?.includes('opencode') || fs.existsSync(o.opencode.dir));
  const opencodeStale = opencodeWanted ? !opencodePluginCurrent(readOrUndefined(o.opencode.plugin)) : fs.existsSync(o.opencode.plugin);
  const agents = [...(settings ? ['claude'] : []), ...(codexHooks ? ['codex'] : [])];
  if (o.svallPermissions !== undefined) requireSvallPermissions(o.settingsPath, o.codex.dir, o.svallPermissions, agents);
  return {
    settings, codexHooks, opencodeWanted, removals,
    hooksStale: !!settings && !claudeHooksCurrent(settings.settings, o.home)
      || !!codexHooks && !codexHooksCurrent(codexHooks.settings, resolvePaths(o.home).hookScript) || removals.length > 0 || opencodeStale,
    shimsStale: shimNames(o.shimDir).map((name) => path.join(o.shimDir, name)).some((shim) => !shimCurrent(shim, o.runtime) && !foreignShim(shim)),
    plistStale: !plistCurrent({ home: o.home, label: LAUNCHD_LABEL, launchAgentsDir: o.launchAgentsDir, runtime: o.runtime }),
    permissionsStale: !!o.svallPermissions && svallPermissionsStale(o.settingsPath, o.codex.dir, agents),
  };
}

export async function runSetup(o: SetupOptions & { launchctl: boolean; replaceSettings?: boolean }): Promise<string[]> {
  // read again here, as a run decides what to do seconds before it writes, and an agent may have changed its file since
  const state = setupState(o);
  const home = await setupHome({ ...o, label: LAUNCHD_LABEL });
  const user = setupUser({ ...o, settings: state.settings, codexHooks: state.codexHooks, replaceSettings: o.replaceSettings ?? true });
  for (const [current, next, what] of state.removals) user.push(...writeJsonSettings(current, next, what));
  user.push(...(state.opencodeWanted ? installOpencodePlugin(o.opencode) : removeOpencodePlugin(o.opencode)));
  if (o.pathFile) user.push(...setupPath(o.pathFile, o.shimDir, o.pathFish, false, pathRecordFile(o.home)));
  if (o.svallPermissions !== undefined) user.push(...setSvallPermissions(o.settingsPath, o.codex.dir, o.svallPermissions, [...(state.settings ? ['claude'] : []), ...(state.codexHooks ? ['codex'] : [])]));
  if (!o.launchctl) return [...home, ...user];
  return [...home, ...user, await bootstrapAgent(o.launchAgentsDir, LAUNCHD_LABEL)];
}
