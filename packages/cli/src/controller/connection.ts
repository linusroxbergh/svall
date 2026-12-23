import fs from 'node:fs';
import path from 'node:path';
import { PROTOCOL_VERSION, type FleetId } from '@svall/protocol';
import { peekConfig, readFleetConfig } from '@svall/svalld/config';
import { FleetMismatch, MachineMismatch, remoteConnectionInfo, type ConnectionInfo } from '@svall/svalld/link/connection-info';
import { homeWord, machineId, versionMachineId } from '@svall/svalld/machine';
import { resolvePaths } from '@svall/svalld/paths';
import { svalldUnitName } from '@svall/svalld/linux/setup';
import { PRIVATE, profileOf, SHIM } from '@svall/svalld/profile';
import { workerProfile } from '@svall/svalld/placement/workers';
import { svallExe, releaseVersion } from '@svall/svalld/release';
import { shq } from '@svall/svalld/text';
import { Client } from '../client.js';
import { svallOf } from '../target.js';
import { redact } from './process.js';
import type { MachineEntry, MachineRegistry } from './registry.js';
import { SshError, SshMaster, type SshErrorKind } from './ssh.js';

export { FleetMismatch, MachineMismatch, remoteConnectionInfo };

const MAX_ATTEMPTS = 5;
const FIRST_DELAY = 1000;
const MAX_DELAY = 16_000;
/** The two failures a transport comes back from on its own; every other kind waits for a person. */
const RETRIED: SshErrorKind[] = ['unreachable', 'daemon_down'];

/**
 * Refuses a far machine whose `svall version --json` names another machine id than the registry, or none, and hands back
 * its answer; one whose svall exits nonzero is left to the call that needs it.
 */
export async function identify(master: Pick<SshMaster, 'run'>, machine: MachineEntry): Promise<string | undefined> {
  const r = await master.run([shq(svallExe(machine.record.svallBase)), 'version', '--json']);
  if (r.code !== 0) return undefined;
  const where = machine.record.ssh ?? machine.record.name;
  const id = versionMachineId(r.stdout);
  if (id === undefined) throw new MachineMismatch(`${where} answered svall version --json without a machine id, so it cannot be told from another machine than ${machine.record.name} (${machine.id})`);
  if (id !== machine.id) throw new MachineMismatch(`${where} now reaches machine ${id}, not ${machine.record.name} (${machine.id})`);
  return r.stdout;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

const daemonPid = (home: string): number => {
  try { return Number(fs.readFileSync(path.join(home, 'version'), 'utf8').split('\n')[1]); } catch { return 0; }
};

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
};

/**
 * That this machine's daemon is not running, and what to do about it: start it here, or on a server, which no one sits at, the
 * check the Mac runs on it; the files and the unit behind it as what was said.
 */
function notRunning(paths: ReturnType<typeof resolvePaths>, platform: NodeJS.Platform, raw: string): SshError {
  // on Linux the daemon is a systemd unit, which says why it is down
  const unit = platform === 'linux' ? `; systemctl --user status ${svalldUnitName(profileOf(paths.home))}` : '';
  const said = platform === 'linux'
    ? ` on ${homeWord()}; svall host doctor <this machine>, on the machine that added it, says why`
    : `; start it: ${SHIM} setup${SHIM === 'svall-dev' ? ' or pnpm svalld' : ''}`;
  return new SshError('daemon_down', `Svall's background service is not running${said}`, `${raw}${unit}`);
}

/** What this machine's own daemon answers about the fleet it runs. */
export function localConnectionInfo(fleetHome: string, platform: NodeJS.Platform = process.platform): ConnectionInfo {
  const paths = resolvePaths(fleetHome);
  if (!fs.existsSync(paths.port) || !fs.existsSync(paths.token)) throw notRunning(paths, platform, `no ${paths.port}`);
  // a daemon killed leaves its port file, and whoever holds that port by now must not be offered the token
  const pid = daemonPid(paths.home);
  if (pid > 0 && !alive(pid)) throw notRunning(paths, platform, `process ${pid} in ${paths.home}/version is gone`);
  const config = peekConfig(paths);
  return {
    fleetId: config.id,
    machineId: machineId(),
    release: releaseVersion(),
    protocol: PROTOCOL_VERSION,
    host: config.host,
    port: Number(fs.readFileSync(paths.port, 'utf8')),
    token: fs.readFileSync(paths.token, 'utf8').trim(),
    fleetHome: paths.home,
  };
}

function localFleetId(fleetHome: string): FleetId {
  const file = resolvePaths(fleetHome).fleetConfig;
  try {
    return readFleetConfig({ fleetConfig: file }).id;
  } catch {
    throw new Error(`no fleet id in ${file}: there is no fleet here to reach another machine's copy of`);
  }
}

/** The far daemon of `machine` over a forward on `master`, which a failed connection takes back; its error holds no token. */
export async function connectForwarded(master: SshMaster, machine: Parameters<typeof remoteConnectionInfo>[1], o: Parameters<typeof remoteConnectionInfo>[2]) {
  const info = await remoteConnectionInfo(master, machine, o);
  const forward = await master.forward(info.port);
  try {
    return { client: await Client.connectEndpoint({ url: `ws://127.0.0.1:${forward.localPort}`, token: info.token }), info, forward };
  } catch (err) {
    // an attempt takes its forward with it, so a retry does not leave one behind on the master
    await forward.cancel().catch(() => { /* the master may be gone too */ });
    throw new Error(`${machine.record.name}: ${redact((err as Error).message, [info.token])}`);
  }
}

/** Retries a transport that may come back, and never one that will not without a person. */
export async function withReconnect<T>(attempt: () => Promise<T>): Promise<T> {
  let delay = FIRST_DELAY;
  for (let n = 1; ; n++) {
    try {
      return await attempt();
    } catch (err) {
      const kind = err instanceof SshError ? err.kind : undefined;
      if (n >= MAX_ATTEMPTS || !kind || !RETRIED.includes(kind)) throw err;
      await sleep(delay);
      delay = Math.min(delay * 2, MAX_DELAY);
    }
  }
}

/** A client on a daemon another machine runs: one control master, one forward, and a token kept in memory. */
export async function connectRemote(o: { registry: MachineRegistry; machine: string; fleetHome: string; profile?: string }): Promise<Client> {
  const machine = o.registry.get(o.machine);
  if (!machine) throw new Error(`no machine ${o.machine} in this list${o.registry.setAside()}`);
  const destination = machine.record.ssh;
  if (!destination) throw new Error(noSshHint(o.registry, machine, o.fleetHome, o.profile));
  const fleetId = localFleetId(o.fleetHome);
  // the fleet there by the profile its link dials, which a move may have named apart from this one's
  const there = workerProfile(resolvePaths(o.fleetHome), machine.id) ?? o.profile;
  const profile = there === PRIVATE ? undefined : there;
  return withReconnect(async () => {
    const master = await SshMaster.open({ destination });
    // an attempt that fails takes its master with it, so a retry does not leave one open
    const { client, forward } = await connectForwarded(master, machine, { fleetId, profile, here: { profile: o.profile } }).catch(async (err: Error) => {
      await master.close().catch(() => undefined);
      throw err instanceof SshError ? err : new SshError(/not reachable|did not accept/.test(err.message) ? 'daemon_down' : 'other', err.message);
    });
    client.via = machine.record.name;
    client.onClose(() => { void forward.cancel().catch(() => undefined).then(() => master.close()).catch(() => undefined); });
    return client;
  });
}

export function noSshHint(registry: MachineRegistry, machine: MachineEntry, fleetHome: string, profile?: string): string {
  const name = machine.record.name;
  if (machine.id === registry.localId) return `${name} is this machine; run ${svallOf(profile, 'doctor')}`;
  const there = workerProfile(resolvePaths(fleetHome), machine.id) ?? profile;
  return `${name} dials in; run ${svallOf(there === PRIVATE ? undefined : there, 'doctor')} on it`;
}
