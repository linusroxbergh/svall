import fs from 'node:fs';
import { Command } from 'commander';
import { SHIM } from '@svall/svalld/profile';
import { agentCommand } from './definitions/agent.js';
import { appCommands } from './definitions/app.js';
import { browserCommands } from './definitions/browser.js';
import { retroCommands } from './definitions/retro.js';
import { robotCommands } from './definitions/robot.js';
import { connectionInfoCommand } from './definitions/connection.js';
import { doctorCommand } from './definitions/doctor.js';
import { fleetCommands } from './definitions/fleet.js';
import { hostCommands } from './definitions/host.js';
import { islandCommands } from './definitions/island.js';
import { mobileCommand } from './definitions/mobile.js';
import { scribeCommands } from './definitions/scribe.js';
import { setupCommand } from './definitions/setup.js';
import { statusCommand } from './definitions/status.js';
import { uninstallCommand } from './definitions/uninstall.js';
import { versionCommand } from './definitions/version.js';
import { workerCommands } from './definitions/worker.js';
import { closeMastersOnSignal } from './controller/ssh.js';
import { farProfile, resolveTarget, targetFor } from './target.js';
import { checkoutVersion } from './version.js';

/** What `svall <word>` answers for a command that is gone. */
const RETIRED: Record<'handover' | 'gateway' | 'connect', string> = {
  handover: 'svall handover is gone: svall robot move <id> --machine <name> moves one robot to another machine',
  gateway: 'svall gateway is gone with the fleet handover',
  connect: 'svall connect is gone with the fleet handover',
};

/** Whether `word` is `name` with one letter added, dropped, changed, or two neighbours swapped. */
export function typo(word: string, name: string): boolean {
  if (word === name || Math.abs(word.length - name.length) > 1) return false;
  let i = 0;
  while (word[i] === name[i]) i++;
  const [a, b] = [word.slice(i), name.slice(i)];
  return a.slice(1) === b.slice(1) || a.slice(1) === b || a === b.slice(1) || (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2));
}

/** The `svall host` command that does for a named machine what this one does here. */
const FOR_HOST: Record<string, string> = { doctor: 'doctor', version: 'doctor', uninstall: 'remove' };

export function buildProgram(platform: NodeJS.Platform = process.platform): Command {
  const program = new Command('svall')
    .description('Svall fleet control; with no command it opens the app')
    .option('--json', 'machine-readable output')
    .option('-p, --profile <name>', 'the fleet to work on (default: $SVALL_HOME, else private)')
    .option('--host <name|local>', 'the machine to reach (default: this one)')
    // commander's own .version() wants the string up front, which would run git on every command
    .option('-V, --version', 'print the app version, the release installed, or the commit a checkout is on')
    .on('option:version', () => {
      process.stdout.write(`${checkoutVersion()}\n`);
      process.exit(0);
    })
    .argument('[profile]', 'open this profile, offering to create it if missing')
    // a root action would otherwise swallow `svall help` and any stray argument after the profile
    .helpCommand(true)
    .allowExcessArguments(false);
  const json = () => Boolean(program.opts().json);
  const target = () => resolveTarget({ profile: program.opts().profile, env: process.env.SVALL_HOME });
  const home = () => target().home;
  const profile = () => farProfile(target());
  const connect = async () => {
    // a command routed to another machine holds a master there, which must not outlive it
    closeMastersOnSignal();
    const { connectFor } = await import('./client.js');
    return connectFor({ home: home(), host: program.opts().host, profile: profile() });
  };

  const onlyHere = (cmd: Command) => {
    const { host } = program.opts<{ host?: string }>();
    if (host === undefined || host === 'local') return;
    const name = cmd === program ? SHIM : `${SHIM} ${cmd.name()}`;
    const there = FOR_HOST[cmd.name()];
    throw new Error(`${name} works on this machine only, not on --host ${host}${there ? `; run ${SHIM} host ${there} ${host}` : ''}`);
  };

  program.action(async (profile?: string) => {
    if (profile !== undefined && Object.hasOwn(RETIRED, profile)) throw new Error(RETIRED[profile as keyof typeof RETIRED]);
    const t = profile === undefined ? target() : targetFor(profile);
    // a mistyped command arrives as a profile name, and must not be offered as a new fleet
    const meant = profile !== undefined && !fs.existsSync(t.home)
      ? [...program.commands.map((c) => c.name()), 'help'].find((c) => typo(profile, c)) : undefined;
    if (meant) throw new Error(`unknown command ${profile}; did you mean ${meant}? (${SHIM} -p ${profile} makes a fleet by that name)`);
    onlyHere(program);
    if (platform !== 'darwin') throw new Error(`the Svall app opens on a Mac only; here, run ${SHIM} status or ${SHIM} doctor`);
    const { launch, realDeps } = await import('./launch.js');
    await launch(t, realDeps());
  });
  program.addCommand(statusCommand(connect, json, home));
  program.addCommand(islandCommands(connect, json));
  program.addCommand(robotCommands(connect, json, async (name) => {
    const [{ thereOf }, { configDir }] = await Promise.all([import('./commands/host.js'), import('@svall/svalld/machine')]);
    return thereOf(name, configDir(), target());
  }));
  program.addCommand(scribeCommands(connect, json));
  program.addCommand(retroCommands(connect, json, home));
  program.addCommand(browserCommands(connect, json));
  program.addCommand(appCommands(connect, json));
  program.addCommand(mobileCommand(connect, json));
  // these reach no daemon through `connect`, so --host cannot route them
  for (const c of [
    setupCommand(target, json),
    agentCommand(target, json),
    doctorCommand(target, json),
    hostCommands(json, target),
    workerCommands(target),
    fleetCommands(target, json),
    uninstallCommand(json),
    connectionInfoCommand(home, json),
    versionCommand(json, home),
  ]) program.addCommand(c.hook('preAction', onlyHere));

  return program;
}
