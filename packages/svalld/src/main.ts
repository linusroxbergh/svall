import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { HomeReach, HomeWorker, LimitHit, Limits, MachineId, SpendSpan, type HomeFacts, type HomeMoving, type ParsedParams, type Robot } from '@svall/protocol';
import { installCodexHooks, readCodexHooks } from './agent-hooks.js';
import { systemInfo } from './api/methods.js';
import { startApi } from './api/server.js';
import { findAgents } from './agents.js';
import { diagnostics, macos } from './feedback.js';
import { codexPaths } from './codex/install.js';
import { configRelinked, fleetMainAgent, keptPorts, loadConfig, readFleetConfig, saveConfig } from './config.js';
import { liftRobotDocs } from './docs.js';
import { Fleet } from './fleet.js';
import { fleetControl, realFleetDeps } from './fleets.js';
import { homeCheck, homeFacts, HomeFreeze } from './fleet/home-freeze.js';
import { askAcross, factsAcross, phoneWithReason, startDeliveries } from './fleet/home-far.js';
import { carriedWorkers, driverKey, homeGate, landed, oldHomeName, owedWorkers, readOwed } from './fleet/home-move.js';
import { reachWorkers, settleOwed, startRejoins, type Rejoins } from './fleet/home-workers.js';
import { workerProfile } from './placement/workers.js';
import { bootId } from './processes.js';
import { agentProber, realProbeDeps } from './sessions/registry.js';
import { startHookReceiver } from './hooks/receiver.js';
import { readText } from './jsonfile.js';
import { HomeApi } from './link/home-api.js';
import { HomeDial } from './link/dialout.js';
import { HomeLinks, socketTransport, sshTransport, UnknownEvent } from './link/home.js';
import { daemonLock, lockPhonePorts } from './kernel-lock.js';
import { HomeConnection } from './link/worker.js';
import { readLimits, setLimits, watchMemoryHits } from './linux/limits.js';
import { lingerState, realRun } from './linux/service.js';
import { unitDirOf } from './linux/setup.js';
import { hooklessGit } from './links/git.js';
import { createLogger, rotateLog, type Logger } from './log.js';
import { configDir, homeWord, homeWordOnWorker, listsWorker, machineId, machineIdentity, machineIdFailure, ownName, readRegistry, rebindMachine, type HardwareReader } from './machine.js';
import { mobileControl, phoneKey, realDeps, watchServed } from './mobile.js';
import { installOpencodePlugin, opencodePaths } from './opencode/install.js';
import { claudePaths, fleetRefused, resolvePaths } from './paths.js';
import { Phones } from './phones.js';
import { Placement } from './placement/move.js';
import { HomeDocs, WorkerDocs, noteConflict } from './placement/docs-sync.js';
import { FarViewers, RemoteWatches, ViewerNotice } from './placement/far-viewers.js';
import { Drops, dropCalls } from './drops.js';
import { backupsHere, Mirror, mirrorCalls } from './placement/mirror.js';
import { SetupCopy, workerSetup } from './placement/mirror-copy.js';
import { PhoneFallbacks } from './placement/phone.js';
import { readMirrorVars } from './placement/mirror-config.js';
import { PrepareService } from './placement/prepare.js';
import { homeRootOf } from './placement/repo-key.js';
import { Replay } from './placement/replay.js';
import { Router, fileCalls, forgetRobot, workerCalls } from './placement/router.js';
import { DEFAULT_PORT, isProfileName, PRIVATE, profileOf, variantOf } from './profile.js';
import { releaseVersion } from './release.js';
import { Retro } from './retro/service.js';
import { runtimeVersion, variant } from './runtime.js';
import { startPusher, webPushSender, type Send } from './push/pusher.js';
import { startRelay } from './fleet/relay.js';
import { failHeldAsks, startAskReplies } from './fleet/asks.js';
import { PushStore } from './push/store.js';
import { readOrCreateVapid } from './push/vapid.js';
import { repoSources, rootHere, workspaceRoot } from './resources/scan.js';
import { readOrUndefined } from './settings-file.js';
import { installHookScripts } from './setup.js';
import { Store } from './store.js';
import { TerminalHub } from './terminals.js';
import { shq } from './text.js';
import { tmuxConfText, tmuxTooOld } from './tmux/conf.js';
import { resolveTmux, servingTmux, Tmux } from './tmux/tmux.js';
import { LoadSampler } from './load/sampler.js';
import { readProcs } from './load/procs.js';
import { pricesFetcher } from './usage/prices.js';
import { spendReader } from './usage/spend.js';
import { cachedUsage, fleetUsage, usageFetcher } from './usage/usage.js';
import { readWorkerFile, workerOptions, workerStubs, type Off } from './worker/mode.js';
import { WorkerMutations } from './worker/mutations.js';
import { WorkerPhone } from './worker/phone.js';
import { Outbox } from './worker/outbox.js';
import { homeScreenCall, homeTails, relayScreen, ScreenNotice, ScreenTails, sendHomeTails } from './worker/screens.js';
import { applyReport, type RobotSync } from './worker/snapshot.js';
import { fleetConfigFile } from './workspace/fleet-config.js';
import { Workspace } from './workspace/workspace.js';

export type Daemon = { port: number; token: string; store: Store; fleet: Fleet; stop(): Promise<void>;
  /** Runs `then` once this daemon's fleet has stopped, at once if it stopped while the daemon was starting. */
  whenStopped(then: () => void): void };

// how long a usage reading stands before the panel's next open pays for another
const USAGE_TTL_MS = 60_000;
// a worker's login and its answer, each worker at once, as the sheet's check waits
const REACH_MS = 60_000;
const LOOK_AGAIN_MS = 30_000;

export function readOrCreateToken(file: string): string {
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
  if (existing) { fs.chmodSync(file, 0o600); return existing; }
  const token = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, token, { mode: 0o600 });
  return token;
}

export class AlreadyRunning extends Error {}
const alreadyRunning = (home: string): Error => new AlreadyRunning(`svalld is already running for ${home}`);

// a kernel lock, on Linux named after the home's real path
async function lockHome(home: string): Promise<() => void> {
  const unlock = await daemonLock(home);
  if (!unlock) throw alreadyRunning(home);
  return unlock;
}

/** `hardware`, for the reader of this machine's hardware id; `worker`, to run as a worker of the home worker.json names;
 *  `phoneOn`, for a home to turn its phone link on unless its switch last turned it off. */
type Options = { home: string; port?: number; host?: string; log?: Logger; hardware?: HardwareReader; worker?: true | (() => true | undefined); frozen?: HomeMoving; phoneOn?: true };

export class OtherBuildHome extends Error {}

// the lock comes before anything in the home is read or written, so a second start leaves the running one be
export async function startDaemon(opts: Options): Promise<Daemon> {
  // a checkout's daemon on the release's home, or the reverse, would run it on the other build's ports and folders
  const owner = variantOf(opts.home);
  if (owner && owner !== variant) throw new OtherBuildHome(`${opts.home} belongs to ${owner === 'dev' ? 'Svall Dev' : 'Svall'}, not to this build`);
  fs.mkdirSync(opts.home, { recursive: true, mode: 0o700 });
  const unlock = await lockHome(opts.home);
  const daemon = await (async () => {
    // an install a crash cut short, or a join it was told of, is settled before anything reads the fleet home, and the role read after
    const { frozen } = homeGate(resolvePaths(opts.home));
    return start({ ...opts, worker: typeof opts.worker === 'function' ? opts.worker() : opts.worker, frozen });
  })().catch((e: unknown) => { unlock(); throw e; });
  return { ...daemon, stop: async () => { await daemon.stop(); unlock(); } };
}

// every fleet home in this account's home, set up or not
const fleetHomes = (home: string): string[] => [home, ...fs.readdirSync(os.homedir()).filter((f) => f.startsWith('.svall')).map((f) => path.join(os.homedir(), f))];

// each worker, reached over ssh or dialing in, knows a home by its id, so one that cannot be read stops svalld while any
// worker is listed, and with none it runs as a fresh id. A machine.json made on other hardware becomes this machine's
function ownMachineId(log: Logger, hardware?: HardwareReader): MachineId {
  let identity: ReturnType<typeof machineIdentity>;
  try {
    identity = machineIdentity(configDir(), hardware);
  } catch (e) {
    let listed: boolean;
    try { listed = listsWorker(); } catch { listed = true; }
    if (listed) throw new Error(machineIdFailure(e, { workers: true }), { cause: e });
    const id = MachineId.parse(crypto.randomUUID());
    log.error(`${machineIdFailure(e)}; no worker knows ${homeWord()}, so it runs as ${id}`);
    return id;
  }
  const { id, hardware: seen } = identity;
  if (!seen) return id;
  const made = `${path.join(configDir(), 'machine.json')} was made on hardware ${seen.stored}, and this machine is ${seen.actual}`;
  try {
    rebindMachine(seen.actual);
    log.error(`${made}; the file is this machine's from now on`);
  } catch (e) {
    log.error(`${made}; the file could not be bound to this machine: ${(e as Error).message}`);
  }
  return id;
}

// the home knows a worker by this id, so one that cannot be read stops the worker rather than start it as another machine
function workerMachineId(hardware?: HardwareReader): MachineId {
  try {
    return machineId(configDir(), hardware);
  } catch (e) {
    throw new Error(machineIdFailure(e), { cause: e });
  }
}

async function start(opts: Omit<Options, 'worker'> & { worker?: true }): Promise<Daemon> {
  const paths = resolvePaths(opts.home);
  fs.chmodSync(paths.home, 0o700);
  rotateLog(paths.log);
  const log = opts.log ?? createLogger();
  const config = loadConfig(paths, log.info);
  if (configRelinked(paths)) log.info(`${paths.legacyConfig} is not read: it links to the file ${paths.legacyConfig}.bak does, which ${paths.fleetConfig} and ${paths.nodeConfig} were split out of; link those instead`);
  const worker = opts.worker ? workerOptions(paths) : undefined;
  // this machine's registry names the home wherever it holds a record, as every window and command here does, read each time; the home's own name only where it holds none
  const registeredName = (id: string): string | undefined => { try { return readRegistry().find((m) => m.id === id)?.record.name; } catch { return undefined; } };
  // a worker's docs are its home's, as the home last sent them
  if (worker) paths.docs = path.join(paths.cache, 'docs');
  const off = new Set<Off>(worker?.off ?? []);
  // a state.json this svalld refuses stops it before the hooks, tmux.conf and Codex's trust are touched
  const store = Store.load(paths.state, log.error);
  // nor is anything written while a file read further down would refuse the start
  for (const file of [paths.push, worker ? paths.phone : paths.phoneFallbacks]) readText(file);
  const homeLabel = (): string => registeredName(worker!.worker.homeMachineId) ?? store.state.machines?.[worker!.worker.homeMachineId]?.name ?? worker!.worker.homeName;
  if (off.has('scribe')) store.update((d) => { d.scribeOff = true; });
  // a home holds its fleet as its own, so what said it was a worker's goes, and heldAsHome counts it again
  const wasWorker = !worker && Object.values(store.state.machines ?? {}).some((m) => m.snapshot);
  if (!worker) fs.rmSync(paths.epoch, { force: true });
  if (wasWorker) store.update((d) => { for (const m of Object.values(d.machines ?? {})) delete m.snapshot; });
  liftRobotDocs(paths.docs, log);
  installHookScripts(paths);
  const token = readOrCreateToken(paths.token);
  const key = phoneKey(paths.mobileKey, readOrCreateToken(paths.mobileKey));
  // what a phone proves itself by, handed over in the QR code and never in a command line
  const pass = readOrCreateToken(paths.mobilePass);
  const push = new PushStore(paths.push, log.error);
  const vapid = readOrCreateVapid(paths.vapid);
  const profile = profileOf(paths.home);
  // the fleet's profile on worker `m`, as its link dials it
  const profileOn = (m: string): string => workerProfile(paths, m) ?? profile;
  config.mainAgent = fleetMainAgent(paths.home, config.mainAgent);
  // launchd's PATH, which setup built to include where the shell found claude and codex
  const agentsFound = findAgents(process.env.PATH ?? '');
  // a Codex installed after `svall setup` still gets its hooks. Only the private fleet writes them:
  // the command names this fleet's script, and a second fleet rewriting it would reset its trust
  if (profile === PRIVATE && (config.integrations?.includes('codex') ?? true)) {
    const codex = codexPaths();
    try { for (const line of installCodexHooks(paths.hookScript, readCodexHooks(codex, agentsFound.includes('codex') || fs.existsSync(codex.dir)))) log.info(line); }
    catch (e) { log.error(`codex hooks: ${(e as Error).message}`); }
  }
  // an OpenCode installed after `svall setup` still gets the plugin; only the private fleet writes it, as it serves every fleet
  const opencode = opencodePaths();
  if (profile === PRIVATE && (config.integrations?.includes('opencode') ?? true) && (agentsFound.includes('opencode') || fs.existsSync(opencode.dir))) {
    try { for (const line of installOpencodePlugin(opencode)) log.info(line); }
    catch (e) { log.error(`opencode plugin: ${(e as Error).message}`); }
  }

  // a server an earlier release started, such as one on Ubuntu's own tmux before an upgrade, is reached with a client of
  // its version; with no robot in it, it starts over on this release's, as an older companion's sends the Mac no copy
  const own = resolveTmux();
  const serving = new Tmux(paths.tmuxSock, paths.tmuxConf, await servingTmux(paths.tmuxSock, readOrUndefined(path.join(paths.home, 'tmux-binary')), own));
  const stale = await serving.startOverStale(own);
  const tmux = stale && !stale.kept ? new Tmux(paths.tmuxSock, paths.tmuxConf, own) : serving;
  if (stale?.kept) {
    const why = { robots: 'runs the robots here', unlisted: 'did not list its windows' }[stale.kept];
    log.error(`tmux ${stale.running}, not this release's, ${why}, so a copy or link in a robot's terminal may not reach the Mac; it starts over on ${own} at a daemon start with no robot here`);
  }
  // the conf leaves out what this tmux would refuse, so the version is read before it is written
  const tmuxVersion = await tmux.version();
  fs.writeFileSync(paths.tmuxConf, tmuxConfText(config, { tmuxVersion }));
  if (tmuxTooOld(tmuxVersion)) log.error(`${tmuxVersion} is older than 3.5: Shift+Enter will not reach Claude Code; ${process.platform === 'linux' ? 'Ubuntu 24.04 ships 3.4' : 'brew upgrade tmux'}`);
  // the app attaches its terminals with this tmux, which an app opened from Finder may not find on its own PATH
  fs.writeFileSync(path.join(paths.home, 'tmux-binary'), tmux.binary);
  // a pane kept through an upgrade may come from a release that did not mark it
  await tmux.preferPanes();
  fs.writeFileSync(path.join(paths.home, 'version'), `${runtimeVersion()}\n${process.pid}\n`);
  const me = worker ? workerMachineId(opts.hardware) : ownMachineId(log, opts.hardware);
  store.batchWrites();
  // the home's links to its workers, or a worker's to its home, for the fleet to route through; each starts once the
  // fleet it carries is served, the API that answers what a worker sends on included, and stops before any of it
  let answer: ((method: string, params: unknown, caller: MachineId) => Promise<unknown>) | undefined;
  // rises across restarts, so no worker holds a version newer than the home's next
  let version = Date.now();
  const homeDocs = worker ? undefined : new HomeDocs(paths.docs, log, (m) => store.state.machines?.[m]?.name ?? m, (id) => Object.hasOwn(store.state.robots, id) || !!store.state.archived?.[id]);
  // what a worker did while this Mac slept, applied once each
  const replay = worker ? undefined : new Replay({ store, paths, log, synced: (m): boolean => links?.for(m)?.synced === true, homedir: os.homedir() });
  // the home's agent configuration, which each worker takes
  const agentHomes = {
    claudeDir: claudePaths().dir, codexDir: codexPaths().dir, homedir: os.homedir(), claudeJson: claudePaths().json, opencodeDir: opencodePaths().dir, agentProfiles: paths.agentProfiles,
  };
  // what a push lands in here, whichever way it comes
  const mirrorPlace = { ...agentHomes, overrides: paths.mirrorOverrides, stage: paths.cache, stateFile: paths.mirrorState, varsFile: paths.mirrorVars, envFile: paths.env, log };
  const homeMirror = worker ? undefined : new Mirror({
    ...agentHomes,
    consent: paths.mirrorConsent, stage: paths.cache, log, envFile: paths.env,
    // a worker runs the release, whose fleet homes are ~/.svall and ~/.svall-<name>
    overridesThere: (m) => `~/${profileOn(m) === PRIVATE ? '.svall' : `.svall-${profileOn(m)}`}/mirror-overrides`,
  });
  // while the fleet moves, what a worker sends but its running fields stays in its outbox
  let holding = false;
  let rejoins: Rejoins | undefined;
  // the windows this daemon serves, once its API is up
  let tellWindows: (hit: LimitHit) => void = () => {};
  const limitHit = (hit: LimitHit): void => tellWindows(hit);
  const links = worker ? undefined : new HomeLinks({
    paths, store, log, release: releaseVersion(), machines: () => readRegistry(), connect: sshTransport({ profile, log, profileOf: profileOn }), dialIn: socketTransport({ paths }),
    onReport: (r, machine) => { if (applyReport(store, r, machine) === 'applied') replay?.reported(r.robotId); },
    onEvent: async (kind, data, machine) => {
      if (replay && kind === 'mutation') return replay.prepare(data, machine);
      if (!homeDocs || (kind !== 'docs.write' && kind !== 'docs.delete')) throw new UnknownEvent();
      const conflict = homeDocs.apply(kind, data, machine);
      return conflict && { change: () => noteConflict(store, machine, conflict, os.homedir()), docs: true as const };
    },
    onInventory: (inv, machine) => router.reconcileWorker(inv, machine),
    onCall: (method, params, machine) => answer!(method, params, machine),
    onNotify: (kind, data, machine) => {
      // the link says which machine it is; the worker says only how often
      if (kind === 'limit.hit') return limitHit({ ...LimitHit.pick({ hits: true, at: true }).parse(data), machine, name: store.state.machines?.[machine]?.name ?? machine });
      if (kind === 'screen') {
        const s = ScreenNotice.parse(data);
        if (terminals.sawScreen(s.id, s.text, s.at, machine)) relayScreen(links!, s, machine);
        return;
      }
      if (kind !== 'viewer') return;
      const { key, ev } = ViewerNotice.parse(data);
      if (ev.event === 'repo.changed') remoteWatches?.farEvent(key, ev, machine);
      else terminals.farEvent(key, ev, machine);
    },
    // a worker linked anew holds none of the home's watches and terminals
    onSynced: (machine) => {
      for (const again of [remoteWatches?.reopen(machine), terminals.reopen(machine)]) again?.catch((e: Error) => log.error(`${machine}: ${e.message}`));
      void phone?.sync(machine);
      void sendHomeTails({ store, tmux, links: links!, runsHere: (c) => router.runsHere(c), held: () => terminals.heldScreens() }, machine);
      void landed({ paths }, machine).catch((e: Error) => log.error(`${machine}: ${e.message}`));
    },
    onGreeted: (machine) => settleOwed(paths, machine),
    onLost: (machine) => terminals.lostMachine(machine),
    snapshot: () => ({ version: ++version, state: store.state, agentHomes: { claude: claude.dir, codex: codex.dir, opencode: opencode.dir }, home: os.homedir() }),
    mirror: homeMirror,
    ...(homeDocs && { docs: homeDocs }),
    held: () => holding,
  });
  // the one copy of a worker's agent setup this home takes, when a person asks for it
  const setupCopy = links && new SetupCopy({ ...mirrorPlace, backups: paths.mirrorBackup, links });
  const calls: Record<string, (params: unknown) => Promise<unknown>> = {};
  const outbox = worker && Outbox.open(paths, log);
  // a worker that opens the link itself: its tunnel to the home, which the home's link connects through
  const dial = worker?.worker.homeSsh ? new HomeDial({ paths, log, me, linked: (): boolean => connection?.connected() ?? false }) : undefined;
  const homeApi = worker && new HomeApi({ log, worker: () => ({ ...readWorkerFile(paths), homeName: homeLabel() }), dial, linked: (): boolean => connection?.connected() ?? false });
  const workerHomeWord = () => (worker ? homeWordOnWorker(homeLabel(), !!worker.worker.homeSsh, worker.worker.homePlatform) : 'this Mac');
  const connection = worker && outbox && new HomeConnection({
    paths, worker: { ...worker.worker, get homeName() { return homeLabel(); } }, me, store, outbox, log, release: releaseVersion(), bootId: bootId() ?? crypto.randomUUID(), handlers: calls,
    names: () => ({ home: workerHomeWord(), ...(process.platform === 'darwin' && { me }) }),
    onAcked: (dropped) => mutations?.acked(dropped),
    // the home's viewers watch and hold terminals here only while it is linked, and the mirror it sent waits for no other link
    onLink: (live) => {
      if (live) return;
      mutations?.setFrozen(false);
      workerDocs?.setPaused(false);
      dial?.check();
      for (const v of farViewers?.dropAll() ?? []) { workspace.unwatchAll(v); terminals.closeAll(v); }
      workerMirror?.linkLost();
      workerDrops?.linkLost();
    },
  });
  // what a drop's refusal calls this machine: the home's registry names a worker
  const machineName = () => store.state.machines?.[me]?.name ?? os.hostname().split('.')[0];
  const workerDrops = connection && dropCalls({ connection, machine: machineName });
  const farViewers = connection && new FarViewers({ connection });
  const backups = worker && backupsHere(paths.mirrorBackup, worker.worker);
  const workerMirror = connection && mirrorCalls({ ...mirrorPlace, connection, ...(backups && { backups }) });
  // this worker's own agent setup, which its home asks for once when a person copies it there; the keys it ticks stay on this machine
  const ownSetup = connection && worker && workerSetup({
    mirror: new Mirror({ ...agentHomes, consent: paths.mirrorConsent, stage: paths.cache, log, envFile: paths.env }), connection, home: worker.worker.homeMachineId,
    homeName: () => homeLabel(), stateFile: paths.mirrorState, pushFailed: () => workerMirror?.failed(),
  });
  const workerDocs = connection ? new WorkerDocs({ dir: paths.docs, file: paths.docsSynced, stage: paths.cache, connection, log }) : undefined;
  const router = new Router({
    store, me, log, links, ...(replay && { replay, homedir: os.homedir() }), ...(worker && connection && { home: { id: worker.worker.homeMachineId, connection, word: workerHomeWord } }),
  });
  const remoteWatches = links && new RemoteWatches({ links, router });
  // a worker names a clone as the home does once a snapshot has said where the home's user folder is
  const docsRoot = (c: Robot) => homeRootOf(c, store.state.machines, worker ? store.state.machines?.[worker.worker.homeMachineId]?.home : os.homedir());
  const fleet = new Fleet({
    store, tmux, paths, config, log, agentsFound, remote: router, repoRoot: docsRoot,
    extraKeys: () => readMirrorVars(paths.mirrorVars),
    ...(connection && { report: (r: RobotSync) => connection.report(r), created: (c: Robot, p: ParsedParams<'robot.create'>) => mutations?.created(c, p) }),
  });
  // what the CLI in a worker's panes starts there, and changes there while its home is away
  const mutations = connection && outbox && new WorkerMutations({
    store, fleet, connection, outbox, me, paths, log, forget: (id) => forgetRobot({ fleet, store, me, log }, id),
    homeWord: workerHomeWord,
  });
  const terminals = new TerminalHub(fleet, tmux, store, log, links && { router, links }, worker && me);
  // the last lines of each robot's pane here, which the home shows while this worker is out of its reach
  const screens = connection && new ScreenTails({ fleet, store, tmux, connection, runsHere: (c) => router.runsHere(c) });
  // and of each robot on this home, which a worker that dials in shows while this home is out of its reach
  const homeScreens = links && homeTails({ fleet, store, tmux, links, runsHere: (c) => router.runsHere(c) });
  // what this machine's agent CLIs are: a move and system.info read them
  const agents = agentProber(realProbeDeps(paths.env));
  if (worker) calls['screen.home'] = homeScreenCall(terminals, worker.worker.homeMachineId);
  // the home is moving here: nothing new goes in the outbox while its archive is cut
  if (mutations && workerDocs) {
    calls['home.freeze'] = () => { mutations.setFrozen(true); workerDocs.setPaused(true); return Promise.resolve({}); };
    calls['home.thaw'] = () => { mutations.setFrozen(false); workerDocs.setPaused(false); return Promise.resolve({}); };
  }
  if (worker) calls['home.facts'] = (p) => homeFacts(paths, { paths: (p as { paths?: string[] }).paths, me, role: 'worker', fleetId: worker.worker.fleetId });
  // the home asks before a move here: this daemon is what would dial each of its workers afterwards. A worker that dials out is never asked: it probes in its own process
  if (worker && !worker.worker.homeSsh) calls['home.reach'] = (p) => reachWorkers(z.array(HomeWorker).parse(p), { fleetId: worker.worker.fleetId, release: releaseVersion(), held: registered() });
  if (connection && worker && workerDocs && farViewers && workerMirror && workerDrops) {
    const prepare = new PrepareService({
      store, fleet, tmux, viewers: terminals, connection, me, get homeName() { return homeLabel(); }, homeWord: workerHomeWord, paths, git: hooklessGit, agents, homedir: os.homedir(), log,
    });
    Object.assign(calls, workerCalls({ fleet, store, me, log, terminals, viewers: farViewers, refuses: (p) => workspace.refuses(p) }), prepare.handlers, workerMirror.calls, workerDocs.handlers, workerDrops.calls);
    if (ownSetup) calls['config.copyToHome'] = () => ownSetup.push();
  }
  const placement = links && new Placement({
    store, fleet, links, me, paths, git: hooklessGit, agents, release: releaseVersion(), homedir: os.homedir(), tmux, viewers: terminals, log,
  });
  const info = () => systemInfo({
    machineId: me, agents, ...(process.platform === 'linux' && { linger: () => lingerState(realRun, os.userInfo().username).then((l) => ({ user: l.user, on: l.linger })) }),
  });
  // what a worker's agent CLIs are, which the home reads before it moves a robot there
  if (connection) calls['system.info'] = info;
  const memoryHits = process.platform === 'linux' ? watchMemoryHits({
    onHit: (hits) => {
      log.error(`the fleet reached its memory limit: the kernel stopped one of its processes (${hits} since this daemon started)`);
      // a worker's home tells the windows; a home tells its own
      if (connection) connection.notify('limit.hit', { hits, at: Date.now() });
      else limitHit({ machine: me, name: ownName(), hits, at: Date.now() });
    },
  }) : undefined;
  const limitsTarget = { fleet: profile, home: paths.home, unitDir: unitDirOf(os.homedir()), run: realRun, tmuxPid: () => tmux.serverPid() };
  const limits = memoryHits && {
    read: async () => ({ ...await readLimits(limitsTarget), ...memoryHits.hits() }),
    // a pane split in a terminal since the start is tmux's child, unmarked
    set: async (l: Limits) => { await tmux.preferPanes(); return { ...await setLimits(l, limitsTarget), ...memoryHits.hits() }; },
  };
  if (connection && limits) {
    calls['limits.get'] = () => limits.read();
    calls['limits.set'] = (p) => limits.set(Limits.parse(p));
  }
  const claude = claudePaths();
  const codex = codexPaths();
  // looked up on every call, so a fleet made while this one runs is kept out too; any folder named like a fleet home
  // counts, set up or not
  const homes = () => fleetHomes(paths.home);
  const refused = () => [claude.json, path.join(claude.dir, '.credentials.json'), path.join(codex.dir, 'auth.json'),
    path.join(opencode.data, 'auth.json'), path.join(opencode.data, 'mcp-auth.json'),
    ...homes().flatMap((h) => fleetRefused(resolvePaths(h)))];
  // a robot's folders are on the machine it runs on
  const rootOf = rootHere((c) => router.runsHere(c));
  const workspace = new Workspace((id) => workspaceRoot(id, store.state, claude, codex, paths.docs, paths.agentProfiles, (c) => router.runsHere(c), rootOf, docsRoot), log, refused, [paths.docs, paths.agentProfiles], paths.trash,
    () => homes().map((h) => resolvePaths(h).mirrorBackup));
  if (farViewers) Object.assign(calls, fileCalls({ workspace, viewers: farViewers, terminals, resources: () => repoSources(store.state, claude, paths.docs, rootOf) }));
  const phones = new Phones();
  const phoneLink = (logins: () => string[]) => mobileControl(realDeps(), {
    home: paths.home, profile, logins, phones, httpsPort: config.mobile.httpsPort, rotateKey: key.rotate, pass,
    kept: () => keptPorts(homes().filter((h) => h !== paths.home)), lock: () => lockPhonePorts(os.homedir(), log),
    savePort: (httpsPort) => {
      try { saveConfig(paths, { mobile: { httpsPort } }, log.info); return true; } catch (e) { log.error(`phone port ${httpsPort} not saved: ${(e as Error).message}`); return false; }
    },
  });
  const mobile = off.has('mobile') ? workerStubs.mobile : phoneLink(() => config.mobile.logins);
  // a worker's own link, which serves the home's phone while the home has sent phone.json, with the home's logins
  const workerPhone = worker && new WorkerPhone({ file: paths.phone, link: phoneLink, pass, log: log.error });
  if (workerPhone) calls['phone.set'] = (p) => workerPhone.set(p);
  const phone = links && new PhoneFallbacks({
    me, file: paths.phoneFallbacks, consent: paths.mirrorConsent, store, links, mobile, vapid, push, contact: config.mobile.pushContact, log,
  });
  const claudeUsage = cachedUsage(usageFetcher({ cwd: path.join(paths.home, 'usage'), envFile: paths.env }), USAGE_TTL_MS);
  const usage = fleetUsage({ state: () => store.state, claude: claudeUsage, runsHere: (c) => router.runsHere(c) });
  // the home's usage panel counts a worker's robots as the worker reads them
  if (connection) calls['usage.get'] = () => usage();
  const spend = spendReader({ projects: path.join(claude.dir, 'projects'), prices: pricesFetcher({ file: path.join(paths.cache, 'model-prices.json') }), plan: async () => (await claudeUsage()).available });
  if (connection) calls['spend.get'] = (p) => spend(SpendSpan.optional().parse((p as { span?: unknown } | undefined)?.span));

  // what only a home runs, each off while the fleet moves and on again if it stays: set as the daemon starts
  const held: { start(): () => void; stop?: () => void }[] = [];
  const background = {
    on: false,
    pause() { if (!this.on) return; this.on = false; fleet.holdForMove(true); retro?.stop(); for (const h of held) { h.stop?.(); h.stop = undefined; } },
    resume() { if (this.on) return; this.on = true; fleet.holdForMove(false); retro?.start(); for (const h of held) h.stop ??= h.start(); },
  };
  // an outcome told as this daemon starts ends it too, before whoever runs it has asked to hear
  let fleetStopped = false;
  fleet.once('stopped', () => { fleetStopped = true; });
  const freeze = links && new HomeFreeze({
    paths, store, me, log,
    links: {
      barrier: (m, ms) => links.barrier(m, ms),
      hold: (on) => { holding = on; if (!on) links.released(); },
      quiet: () => links.quiet(),
      call: (m, method, params) => links.call(m, method, params),
    },
    background,
    phone: mobile,
    ask: (marker, op) => askAcross(marker, op),
    // the supervisor starts it again, or the app within seconds of opening; a start finishes the join
    restart: () => { setImmediate(() => fleet.emit('stopped')); },
  }, opts.frozen);
  const platformOf = (id: string): string | undefined => { try { return readRegistry().find((m) => m.id === id)?.record.platform; } catch { return undefined; } };
  const homeChecks = async (to: MachineId) => {
    const worker_ = worker?.worker;
    const fleetId = readFleetConfig(paths).id;
    if (worker_) {
      // the way back: this machine takes the fleet, and the home answers over this daemon's own connection to it, naming the paths this machine is asked of
      const far = await factsAcross(dial, worker_).catch(() => undefined);
      const here = await homeFacts(paths, { paths: far?.rewrites?.map((r) => r.to) ?? [], me, role: 'worker', fleetId });
      const toName = ownName();
      const from = far ?? { ...here, machineId: worker_.homeMachineId, tailscale: {} };
      const back = homeLabel();
      const reach = far ? await reachWorkers((far.carried ?? []).filter((w) => w.id !== me), { fleetId: worker_.fleetId, release: here.release, held: registered() }) : null;
      return homeCheck({ state: store.state, from, to: here, toName, back, linked: far !== undefined && router.homeConnected, synced: (connection?.connected() ?? false) && (mutations?.drained() ?? true), fromIsHome: to === me, platformOf, reach, linkedTo: (m) => store.state.machines?.[m as MachineId]?.reachable === true, ...(worker_.homeSsh && { farSsh: worker_.homeSsh }) });
    }
    const here = await homeFacts(paths, { me, role: 'home', fleetId, ...(freeze?.movingId && { moving: freeze.movingId }) });
    const link = links?.for(to);
    const name = store.state.machines?.[to]?.name ?? to;
    const far = await links!.call<HomeFacts>(to, 'home.facts', { paths: here.rewrites?.map((r) => r.to) ?? [] }).catch(() => undefined);
    // homeCheck refuses a workers.json that cannot be read
    const carried = (carriedWorkers(paths, registered(), profile) ?? []).filter((w) => w.id !== to);
    const reach = !far ? null : !carried.length ? {} : await links!.call<unknown>(to, 'home.reach', carried, { timeoutMs: REACH_MS }).then((r) => z.record(z.string(), HomeReach).safeParse(r).data ?? null, () => null);
    const farSsh = registered().find((m) => m.id === to)?.record.ssh;
    return homeCheck({ state: store.state, from: here, to: far ?? { ...here, machineId: to, tailscale: {} }, toName: name, linked: far !== undefined, synced: link?.synced ?? false, fromIsHome: true, platformOf, reach, carried: carried.map((w) => w.id), linkedTo: (m) => links?.for(m as MachineId)?.connected() ?? false, ...(farSsh && { farSsh }) });
  };
  // a move coming here that its driver left, or an outcome the old home has yet to hear. `unmarked`: its driver writes the key before the mark, so with none no mark can stand
  const homeWaits = () => {
    const owed = readOwed(paths);
    const from = owed && oldHomeName(paths, owed.id);
    return owed ? { moving: { id: owed.id, to: me, name: ownName(), asks: false, ...(from && { from }), ...(!driverKey(paths, owed.id) && { unmarked: true }) } } : {};
  };
  const registered = () => { try { return readRegistry(); } catch { return []; } };
  const fleetHome = () => (worker
    ? { machine: worker.worker.homeMachineId, name: homeLabel(), mine: false, me, fleetId: worker.worker.fleetId }
    : { machine: me, name: ownName(), mine: true, me, fleetId: config.id });

  const load = new LoadSampler({
    read: () => readProcs(fs.existsSync(paths.hookHelper) ? paths.hookHelper : undefined),
    scope: (p) => fleet.loadScope(p),
    sleepable: (id, p) => fleet.sleepable(id, p),
  });
  const loadHere = async () => ({ machine: me, load: await load.get() });
  // the home's load panel shows a worker's robots as the worker reads them
  if (connection) calls['load.get'] = async () => ({ machines: [await loadHere()] });

  // run in reverse on stop, and on a failed start for whatever had already started
  const teardown: (() => unknown)[] = [() => load.stop(), () => fleet.stop(), store.subscribe(() => workspace.retarget()), () => workspace.close(), () => memoryHits?.stop()];
  // a second stop, as a second signal sends, waits for the first to have the fleet on disk
  let stopping: Promise<void> | undefined;
  // the retro reads this machine's agent stores for the fleet it owns; fleet.json is read at each call
  const retro = worker ? undefined : new Retro({
    paths, store, log, claudeDir: claude.dir, codexDir: codexPaths().dir, homedir: os.homedir(),
    config: () => { try { return readFleetConfig(paths); } catch { return config; } },
    createRobot: (p) => fleet.createRobot(p),
  });
  if (retro) teardown.push(() => retro.stop());
  // one that fails keeps none of the rest from stopping, the fleet's last write among them
  const stop = () => (stopping ??= (async () => {
    for (const fn of teardown.splice(0).reverse()) {
      try { await fn(); } catch (e) { log.error(`stop: ${(e as Error).stack ?? String(e)}`); }
    }
  })());
  try {
    await fleet.start();
    background.on = true;
    retro?.start();
    // the home holds every robot's report and the lines each is owed, wherever it runs
    if (!worker) held.push({ start: () => startRelay({ store, notify: (id, text) => fleet.notify(id, text), log, here: (c) => router.runsHere(c) }) });
    // the home records each message on a robot's asks going in and the answer to it, wherever the robot runs
    const readLast = async (id: string) => (await router.forward(id, 'robot.read', { id, source: 'last' }))?.text ?? fleet.readLast(id);
    if (!worker) failHeldAsks(store, (c) => router.runsHere(c));
    if (!worker) held.push({ start: () => startAskReplies({ store, read: readLast, log, here: (c) => router.runsHere(c) }) });
    // each daemon pushes for the robots that run on it; the home also for those on a worker that does not serve the phone
    if (!off.has('push')) {
      held.push({ start: () => startPusher({
        store, push, send: webPushSender(vapid), log, logins: mobile.logins, served: mobile.served, contact: () => config.mobile.pushContact,
        viewing: (login, id) => phones.viewing(login, id), ...(phone && { owns: (c: Robot) => phone.pushesFor(c) }),
      }) });
    }
    teardown.push(() => { for (const h of held) { h.stop?.(); h.stop = undefined; } });
    if (workerPhone) {
      const send: Send = (sub, payload, subject) => { const v = workerPhone.vapid(); return v ? webPushSender(v)(sub, payload, subject) : Promise.resolve(); };
      teardown.push(startPusher({
        store, push: workerPhone, send, log, logins: () => workerPhone.logins(), served: () => workerPhone.served(), contact: () => workerPhone.contact(),
        owns: (c) => router.runsHere(c), machine: me, viewing: (login, id) => phones.viewing(login, id),
      }));
    }
    // a daemon that starts under a marker holds still from the first
    if (freeze) {
      freeze.start();
      teardown.push(() => freeze.stop());
    }
    if (background.on) for (const h of held) h.stop = h.start();
    if (phone) teardown.push(phone.start());
    // a running server keeps its old options if the new conf has a line this tmux rejects
    await tmux.sourceConf().catch((e: Error) => log.error(`tmux source-file: ${e.message}`));
    const port = opts.port ?? config.port;
    const listen = (at: number) => startApi({
      host: opts.host ?? config.host, port: at, token, store, fleet, fleets: off.has('fleets') ? workerStubs.fleets : fleetControl(paths.home, realFleetDeps()), terminals, workspace, usage, spend, load: loadHere, mobileControl: off.has('mobile') ? mobile : phoneWithReason(mobile, paths), log,
      origins: () => [...config.mobile.origins, ...workerPhone?.origins() ?? []], logins: workerPhone ? () => workerPhone.logins() : mobile.logins, key: key.get, pass, push, vapidPublicKey: vapid.publicKey, phones, claude, codex, docs: paths.docs, agentProfiles: paths.agentProfiles, systemInfo: info,
      // diagnostics read the last minute's agent probe
      diagnostics: () => diagnostics({ info: () => systemInfo({ machineId: me, agents: () => agents() }), log: paths.log, home: os.homedir(), macos }),
      fleetName: () => store.state.name ?? (profile !== PRIVATE && isProfileName(profile) ? profile : undefined), router, placement, links, remoteWatches,
      mirror: homeMirror, drops: new Drops({ dir: path.join(paths.cache, 'drops'), store, router, links, machine: machineName }), fleetFlag: (m) => (profileOn(m) === PRIVATE ? '' : `-p ${isProfileName(profileOn(m)) ? profileOn(m) : shq(profileOn(m))} `),
      ...(mutations && { mutations }), ...(retro && { retro }), ...(phone && { phone }), ...(homeApi && { homeApi }), ...(setupCopy && { setupCopy }), ...(limits && { limits }), onLimitHit: (tell: (hit: LimitHit) => void) => { tellWindows = tell; return () => { tellWindows = () => {}; }; }, ...(ownSetup && { workerSetup: ownSetup }), fleetHome, workersOwed: () => (worker ? {} : owedWorkers(paths)), rejoinsAgain: () => rejoins?.again(),
      ...(!worker && { fleetConfig: fleetConfigFile(paths, log, refused) }), freeze, homeChecks, homeWaits,
      registered: () => new Map(registered().map((m) => [m.id, m.record])),
    });
    // clients find the daemon by its port file, so one that names no port takes a free one while its default is held
    const api = await listen(port ?? DEFAULT_PORT).catch((e: NodeJS.ErrnoException) => {
      if (port !== undefined || e.code !== 'EADDRINUSE') throw e;
      log.info(`port ${DEFAULT_PORT} is taken: listening on a free one`);
      return listen(0);
    });
    teardown.push(() => api.close());
    answer = api.answer;
    const hooks = await startHookReceiver(paths.hooksSock, (e) => fleet.onSocketEvent(e), log);
    teardown.push(() => hooks.close());
    await fleet.resumeInterrupted();
    // a worker's copy holds its old home's robots as awake, which never ran here, so none of it resumes on its own
    if (wasWorker) store.update((d) => { for (const c of Object.values(d.robots)) delete c.agent?.restingSince; });
    else fleet.resumeResting();
    fs.writeFileSync(paths.port, String(api.port));
    freeze?.phoneBack();
    // gone last: whoever waits for it to go may read state.json next
    teardown.unshift(() => fs.rmSync(paths.port, { force: true }));
    // pushes go out only over a link seen served: it is looked at once the port it proxies to is known,
    // and again while a device waits and tailscale has not answered; a home turns it on itself
    const onByDefault = opts.phoneOn && !off.has('mobile') ? phone?.serveMac(() => freeze?.active ?? false, LOOK_AGAIN_MS) : undefined;
    if (onByDefault) teardown.push(onByDefault);
    else if (!off.has('mobile')) teardown.push(watchServed(mobile, () => push.list().length > 0, LOOK_AGAIN_MS));
    if (workerPhone) teardown.push(workerPhone.watch(LOOK_AGAIN_MS));
    if (connection) {
      await connection.start();
      teardown.push(() => connection.stop());
    }
    if (dial) {
      dial.start();
      teardown.push(() => dial.stop());
    }
    if (homeApi) teardown.push(() => homeApi.stop());
    teardown.push(startDeliveries(paths, log, undefined, worker ? undefined : () => mobile.set(true)));
    for (const tails of [screens, homeScreens]) {
      if (!tails) continue;
      tails.start();
      teardown.push(() => tails.stop());
    }
    if (workerDocs) {
      workerDocs.start();
      teardown.push(() => workerDocs.stop());
    }
    if (links && placement) {
      links.start();
      teardown.push(() => links.stop(), () => placement.stop());
      rejoins = startRejoins({ paths, me, name: ownName, platform: process.platform, fleetId: () => readFleetConfig(paths).id, log, records: registered, refresh: () => links.refresh(), frozen: () => freeze?.active ?? false });
      teardown.push(() => rejoins?.stop());
      // a move a stop left unfinished: undone before its commit, run on after it; one whose worker is down waits for it
      await placement.recoverMoves().catch((e: Error) => log.error(`moves: ${e.message}`));
    }
    log.info(`svalld started: home=${paths.home} port=${api.port}`);
    return {
      port: api.port, token, store, fleet,
      stop: async () => { await stop(); log.info('svalld stopped'); },
      whenStopped: (then) => { if (fleetStopped) then(); else fleet.once('stopped', then); },
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
