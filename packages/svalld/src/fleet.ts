import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApiError, DORMANT_AFTER_HOURS, HOME_ISLAND, HOME_SEED, RUN_TEXT_MAX, RUN_TIMEOUT_MS, archiveProblem, cellKey, defaultHome, fleetNameProblem, homeSizeFor, isRobotSaid, leadershipOf, randomPortrait, robotMessage, robotSender, says, type Agent, type AgentKind, type AgentStatus, type BrowserTab, type Cell, type Column, type Asks, type Robot, type ContextItem, type Delivery, type FleetConfig, type FleetState, type Island, type ParsedParams, type Result, type SendDelivery, type TerminalSlot } from '@svall/protocol';
import { AGENTS, mainAgent } from './agents.js';
import { listAgentProfiles, readAgentProfile, seedAgentProfiles } from './agent-profiles.js';
import { markSeen as markSeenPure, settle } from './agent/reducer.js';
import { readTranscriptPage } from './agent/transcript-page.js';
import { condenseTurns, lastMessage, readTail, recordedCwd, userPrompts } from './agent/transcript.js';
import { addColumn, checkCapacity, checkCell, deleteColumn, moveRobot, placeOn, placeRobot, releaseRobot, renameColumn, reorderColumn, reorderRobot, starRobot, unstarRobot } from './arrange.js';
import { robotKeyEnv, rendererEnv } from './claude.js';
import { codexModelList, codexPaths } from './codex/install.js';
import { codexBashEnv, codexZshEnv } from './codex/zsh.js';
import { initConfig, modelPicks, patchFleetConfig, readFleetConfig, saveConfig, saveMainAgent, type Config } from './config.js';
import { renderBrief } from './context/brief.js';
import { expandTranscript, isAgentCommand, promptText, withAddDirs, withoutV1Flags, withPromptFile, withStandalone } from './context/launch.js';
import { setContext, settleItems } from './context/items.js';
import { docFolders, removeDocs } from './docs.js';
import { agentProc, endAll, endIdleAgents, exited, freshCommand, keepResting, loseSecond, markDormant, processes, rememberFlags, restFrom, resumeHere, resumeNote, sleepFlags, startFlags, unsaved, type Proc, type Sleep } from './dormancy.js';
import { Blocked, Dormant, Invalid, NotAFolder, NotFound } from './errors.js';
import { attribute, type Scope } from './load/attribute.js';
import { endProcs } from './load/end.js';
import { readProcs, type LiveProc } from './load/procs.js';
import { takenNames } from './fleets.js';
import { AgentEvents } from './fleet/agent-events.js';
import { ControlLink, type PaneEvents } from './fleet/control.js';
import { Poll, resumeOf, type Resume } from './fleet/poll.js';
import { Handovers, prepareHandover } from './fleet/handover.js';
import { Prompts, type WaitResult } from './fleet/prompts.js';
import { askMessage } from './fleet/asks.js';
import { countRelayed, dropInbox, holdRelayed } from './fleet/relay.js';
import { repairBrief } from './sessions/repair.js';
import type { SocketEvent } from './hooks/receiver.js';
import { newId } from './ids.js';
import { arrangeIslands, createIsland, deleteIsland, reorderIsland, updateIsland, type IslandPatch, type NewIsland } from './islands.js';
import { blockedCells, defaultPosition, freePosition, occupiedCells, placeOnIsland, settleHome, unfold, uniqueName } from './layout.js';
import type { GitRunner } from './links/git.js';
import { refreshLinks, type Deps as LinkDeps } from './links/refresh.js';
import type { Logger } from './log.js';
import { homeWord, machineWord } from './machine.js';
import { randomName } from './names.js';
import { cloneHere, isFolder } from './workspace/clones.js';
import { linkOpencodeConfig, opencodePaths } from './opencode/install.js';
import { claudePaths, expandHome, userPaths, type Paths } from './paths.js';
import { seedTrust, trustRecordFile } from './placement/trust.js';
import { setSvallPermissions, opencodeSvallRules } from './svall-permissions.js';
import type { Router } from './placement/router.js';
import { SHIM } from './profile.js';
import { reconcile, secondName, snapshot } from './reconcile.js';
import { codexRunner } from './scribe/codex.js';
import { opencodeRunner } from './scribe/opencode.js';
import { claudeRunner, perPass, scribeOf, type RunScribe } from './scribe/run.js';
import { Archive, capture, checkReadable } from './archive.js';
import { Scribe, type FarPass, type Only, type SweepOptions } from './scribe/scribe.js';
import { fullWake } from './scribe/wake.js';
import { installHomeTemplate } from './setup.js';
import type { Store } from './store.js';
import { activateTab, closeTab, openTab, updateTab } from './tabs.js';
import type { LiveWindow, Tmux } from './tmux/tmux.js';
import { appPid } from './uninstall.js';
import { watchOwned, type RobotSync } from './worker/snapshot.js';

// `hook`: a hook of a robot here, once the fleet has taken it
type Events = PaneEvents & { stopped: []; 'session-start': [robotId: string, term: 2 | undefined, sessionId: string]; hook: [robotId: string, name: string] };

// text a person writes stays theirs until they clear it; cleared, the scribe may write it again
export function setNote(c: Robot, note: string): void {
  c.note = note;
  if (note) c.noteSource = 'manual'; else delete c.noteSource;
}

export type RefreshLinks = (store: Store, config: Config, robotId: string) => Promise<void>;
type Deps = {
  store: Store; tmux: Tmux; paths: Paths; config: Config; log: Logger; pollMs?: number; staleSessionMs?: number; runTimeoutMs?: number; resumeMs?: number; resumeGapMs?: number;
  runScribe?: RunScribe; linkDeps?: Partial<LinkDeps>; refreshLinks?: RefreshLinks; processes?: () => Promise<Proc[]>; readProcs?: () => Promise<LiveProc[]>;
  endOpts?: Parameters<typeof endProcs>[2]; agentsFound?: AgentKind[]; platform?: NodeJS.Platform;
  // the machines robots placed elsewhere run on; on a worker, what it tells its home of each change to a robot placed here
  remote?: Router; report?: (r: RobotSync) => void;
  // a robot made here and the params createRobot was given, once its record is written and its start line sent
  created?: (c: Robot, p: ParsedParams<'robot.create'>) => void;
  // the main root a robot's repository docs hang off, as the home names it
  repoRoot?: (c: Robot) => string | undefined;
  // variable names beyond the agent keys that robots here get from the fleet's .env
  extraKeys?: () => string[];
  cloneGit?: GitRunner;
};
// a note given at the start is the user's; report, robot `startedBy` is owed a report on `run`
type NewRobot = { islandId: string; cwd: string; name?: string; command?: string; cell?: Cell; run?: string; agentProfile?: string; leader?: true; note?: string; startedBy?: string; report?: boolean; remote?: string };
const STALE_SNAPSHOT_MS = 3_600_000;
const RESUME_GAP_MS = 2000;
const isDir = (p: string) => !!fs.statSync(p, { throwIfNoEntry: false })?.isDirectory();
const TRANSCRIPT_TAIL = 4 * 1024 * 1024;
// the robot messages one robot holds for the user, which state.json keeps and each snapshot to a worker carries, on a
// line of at most 2 MiB; enough for one message of the longest a robot may send
const HELD_MAX = 20;
const HELD_BYTES = RUN_TEXT_MAX;
const OPEN_ASKS_MAX = 50;
// as many settled asks as the pane shows above the open ones
const SETTLED_ASKS_MAX = 10;
type LiveRobot = Robot & { tmux: NonNullable<Robot['tmux']> };
// a revive onto a window still alive sends its prompt as any send goes, which a draft there can hold
type Revived = Robot & { delivery?: Delivery };

const UNAGREED = 'The user has not agreed to leaders yet. Enable Leader in the app or run svall robot leadership --agree outside a robot.';

/** Refuses a leader nobody agreed to, one a robot may not start, and a robot past the leaders' cap; answers whether a leader is behind this one. */
function checkDelegation(d: FleetState, p: Pick<NewRobot, 'islandId' | 'leader' | 'startedBy'>, pending = 0): boolean {
  const l = leadershipOf(d);
  const by = p.startedBy !== undefined && Object.hasOwn(d.robots, p.startedBy) ? d.robots[p.startedBy] : undefined;
  if (p.startedBy !== undefined && !by) throw new NotFound(`no robot ${p.startedBy}`);
  if (p.leader && !l.agreed) throw new Invalid(UNAGREED);
  if (p.leader && by && !(by.leader && l.subleaders)) {
    throw new Invalid(by.leader ? 'Leaders may not start leaders. The user can allow this in Leader settings.' : 'Only the user or a leader with permission can start a leader.');
  }
  if (!by?.leader && !by?.delegated) return false;
  checkCapacity(d, p.islandId, pending);
  return true;
}

export class Fleet extends EventEmitter<Events> {
  private reviving = new Map<string, Promise<Revived>>();
  // the windows of agents ended for idleness or put to sleep, or of a revive or second terminal that failed, until tmux
  // has closed them, the agent has exited and a sleep has ended what it started
  private ending = new Map<string, Promise<void>>();
  // the window names of robots being closed, which a listing meanwhile must not adopt
  private closing = new Set<string>();
  // when the user last looked at each robot's main terminal, or a daemon start gave it a whole rest
  private seen = new Map<string, number>();
  // the looks alone: a quit leaves the rest counted from these, and a start's grace ends with that daemon
  private looked = new Map<string, number>();
  private openingSecond = new Map<string, Promise<Robot>>();
  // new robots between opening their window and typing their start command
  private creating = new Set<Promise<unknown>>();
  // The home counts a delegation sent to another machine until that machine's journal brings the robot back.
  private remoteStarts = new Map<string, number>();
  // each revived terminal's resume, by window name, until its session starts
  private resuming = new Map<string, Resume>();
  private stopped = false;
  // robots a message on their asks is being typed into, so a second is refused before the first is recorded
  private sendingAsks = new Set<string>();
  private held = false;
  private activated?: Promise<void>;
  // the background writes in flight, which a settle waits for
  private background = new Set<Promise<unknown>>();
  private unwatch?: () => void;

  readonly archive: Archive;
  private archiving = new Set<string>();
  private scribe: Scribe;
  private sleep: Sleep;
  private link: ControlLink;
  private poll: Poll;
  private agentEvents: AgentEvents;
  private prompts: Prompts;
  private handovers: Handovers;
  // a new server comes up only as the control client attaches afresh
  private tmuxPid?: number;

  constructor(private deps: Deps) {
    super();
    const { store, log, config, remote } = deps;
    const run = deps.runScribe ?? perPass(() => this.scribeRunner());
    const runsHere = (c: Robot) => this.runsHere(c);
    const far = remote && ((id: string, only?: Only, columns?: Column[], sweep?: true) => remote.scribe(id, only, columns, sweep));
    this.archive = new Archive(store, deps.paths.home, log, remote, this.remoteStarts);
    this.scribe = new Scribe({ store, log, run, awake: fullWake, brief: (island, c) => this.render(island, c), runsHere, far, tasks: deps.paths.tasks });
    this.sleep = { store, tmux: deps.tmux, log, processes: deps.processes ?? processes, ending: this.ending, runsHere };
    const track = (work: Promise<unknown>, what: string) => this.track(work, what);
    this.link = new ControlLink({ store, tmux: deps.tmux, log, events: this, reconcile: () => this.reconcileNow(), track, atShell: (key) => this.poll.atShell(key), runsHere });
    this.poll = new Poll({
      ...deps, refreshModels: () => this.refreshCodexModels(), scribe: this.scribe, listWindows: () => this.listWindows(), endIdleAgents: () => this.endIdleAgents(),
      resuming: this.resuming, ending: this.ending, track, processes: this.sleep.processes, runsHere,
      pollMonitors: () => this.agentEvents.pollMonitors(runsHere),
    });
    this.agentEvents = new AgentEvents({
      store, config, log, render: (island, c, term) => this.render(island, c, term), refreshLinks: deps.refreshLinks ?? refreshLinks,
      track, processes: this.sleep.processes, sessions: deps.paths.retroSessions, tasks: deps.paths.tasks,
    });
    this.prompts = new Prompts({ fleet: this, store, tmux: deps.tmux, config, log, reviving: this.reviving });
    this.handovers = new Handovers({
      ...deps, open: c => deps.tmux.newWindow(c.id, c.cwd, this.robotEnv(c.id), this.robotKeys()),
      line: (c, cmd, prompt) => this.launchLine(c.id, withAddDirs(cmd, [...store.state.islands[c.islandId].context, ...c.context], config.svallPermissions), prompt),
      available: id => {
        const c = store.state.robots[id];
        return !!c && !this.stopped && !this.held && !c.moving && runsHere(c) && !this.archiving.has(id)
          && !this.reviving.has(id) && !this.ending.has(id) && !this.openingSecond.has(id) && !this.prompts.busy(id)
          && !this.sendingAsks.has(id) && !(c.second?.tmux && c.second.agent) && !c.report?.queued && c.asks?.sent?.delivery !== 'queued';
      },
    });
    this.on('control-reset', () => { this.tmuxPid = undefined; });
    if (deps.report) this.unwatch = watchOwned(store, runsHere, deps.report);
  }

  async start(): Promise<void> {
    await this.activate();
  }

  /** Reconciles, adopts the tmux windows and starts the poll. Calling it again changes nothing, unless the last attempt failed. */
  activate(): Promise<void> {
    this.activated ??= this.begin().catch((e) => { this.activated = undefined; throw e; });
    return this.activated;
  }

  private async begin(): Promise<void> {
    await this.deps.tmux.ensureServer();
    // the agents a reboot or crash ended are the ones on record as awake that the listing no longer shows
    const awake = Object.values(this.deps.store.state.robots).flatMap((c) => (c.tmux && c.agent && !c.handover && this.runsHere(c) ? [[c.id, restFrom(c.agent)] as const] : []));
    await this.reconcileNow();
    for (const c of Object.values(this.deps.store.state.robots)) {
      if (c.handover && this.runsHere(c)) await this.handovers.recover(c.id).catch(e => this.deps.log.error(`handover ${c.id}: ${String(e)}`));
    }
    this.deps.store.update((d) => { for (const [id, since] of awake) if (d.robots[id] && !d.robots[id].tmux) keepResting(d.robots[id], since); });
    // when the user last looked is not kept across a restart, so every agent awake now gets a whole rest from here
    const now = Date.now();
    for (const c of Object.values(this.deps.store.state.robots)) if (c.tmux) this.seen.set(c.id, now);
    const opening = this.ensureHome();
    this.syncAgents();
    this.refreshCodexModels();
    this.agentEvents.recordCurrent((c) => this.runsHere(c));
    // The Mac opens on its first robot; a companion on Linux stays unused until work is placed there.
    if (opening && (this.deps.platform ?? process.platform) === 'darwin') {
      const agent = mainAgent(this.deps.config.mainAgent, this.deps.agentsFound ?? []);
      const cwd = this.deps.config.onboarding?.firstProject ?? this.deps.config.defaultCwd;
      if (this.deps.config.onboarding) {
        // Seed at launch, after the user chose these folders; placement keeps its running-agent guard.
        for (const [index, dir] of [this.deps.config.home.cwd, cwd].entries()) {
          await seedTrust(agent, expandHome(dir), { agentHome: agent === 'claude' ? claudePaths().dir : codexPaths().dir,
            homedir: os.homedir(), agentRunning: async () => false, waitMs: 5000, create: true,
            ...(index === 0 ? { recordFile: trustRecordFile(this.deps.paths.home) } : {}),
          }).catch((e) => this.deps.log.error(`first robot trust: ${String(e)}`));
        }
        this.setScribe(this.deps.config.onboarding.scribe);
      }
      await this.createRobot({ islandId: opening, cwd, ...(this.deps.config.onboarding ? { command: AGENTS[agent].bin } : {}) })
        .catch((e) => this.deps.log.error(`first robot: ${String(e)}`));
    }
    this.deps.store.update((d) => { if (this.deps.config.name) d.name = this.deps.config.name; else delete d.name; });
    try { if (seedAgentProfiles(this.deps.paths.agentProfiles)) this.deps.log.info(`agent profiles -> ${this.deps.paths.agentProfiles}`); }
    catch (e) { this.deps.log.error(`agent profiles: ${String(e)}`); }
    await this.link.start();
    this.poll.start();
  }

  private track(work: Promise<unknown>, what: string): void {
    const done = work.catch((e) => this.deps.log.error(`${what}: ${String(e)}`));
    this.background.add(done);
    void done.then(() => this.background.delete(done));
  }

  /** Resolves once the background writes and every window opening in flight have landed, and the fleet is on disk. */
  async settle(): Promise<void> {
    const inFlight = () => [...this.background, ...this.creating, ...this.reviving.values(), ...this.openingSecond.values()];
    while (inFlight().length) await Promise.allSettled(inFlight());
    await this.scribe.settled();
    await this.deps.store.flush();
  }

  // the links a robot's cwd implies, rebuilt off the critical path
  private refresh(robotId: string): void {
    this.track((this.deps.refreshLinks ?? refreshLinks)(this.deps.store, this.deps.config, robotId), `links ${robotId}`);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.handovers.shutdown();
    this.unwatch?.();
    this.scribe.stop();
    this.prompts.stop();
    await this.link.stop();
    await this.poll.stop();
    await this.deps.store.flush();
  }

  robot(id: string): Robot {
    const c = this.deps.store.state.robots[id];
    if (!Object.hasOwn(this.deps.store.state.robots, id)) throw new NotFound(`no robot ${id}`);
    return c;
  }

  island(id: string): Island {
    const i = this.deps.store.state.islands[id];
    if (!Object.hasOwn(this.deps.store.state.islands, id)) throw new NotFound(`no island ${id}`);
    return i;
  }

  // a profile that is missing or cannot be used is left out, and the side card says why
  private render(island: Island, c?: Robot, term?: 2): string {
    const p = c?.agentProfile ? readAgentProfile(this.deps.paths.agentProfiles, c.agentProfile) : undefined;
    return renderBrief(island, c, docFolders(this.deps.paths.docs, island, c, c && this.deps.repoRoot?.(c)), p && !('error' in p) ? p : undefined, !this.deps.store.state.worktreesOff, this.asOf(), term, leadershipOf(this.deps.store.state));
  }

  // on a worker whose home is away, the snapshot the brief is rendered from, once it is over an hour old
  private asOf(): { at: number; home: string } | undefined {
    const { remote } = this.deps;
    if (!remote?.onWorker || remote.homeConnected) return undefined;
    const home = this.deps.store.state.machines?.[remote.homeId!];
    const at = home?.snapshot?.at;
    return home && at !== undefined && Date.now() - at > STALE_SNAPSHOT_MS ? { at, home: home.name } : undefined;
  }

  // a profile given by name must be one that can be used now; one that goes later is shown as missing
  private checkAgentProfile(name: string): void {
    const found = listAgentProfiles(this.deps.paths.agentProfiles);
    const p = found.find((x) => x.name === name);
    if (!p) throw new Invalid(`no agent profile ${name}; there are: ${found.map((x) => x.name).join(', ') || 'none'}`);
    if ('error' in p) throw new Invalid(`agent profile ${name} ${p.error}`);
  }

  brief(id: string): string {
    const c = this.robot(id);
    const island = this.deps.store.state.islands[c.islandId];
    return island ? this.render(island, c) : '';
  }

  islandBrief(id: string): string {
    return this.render(this.island(id));
  }

  live(id: string): LiveRobot {
    const c = this.local(id);
    // An unverified agent can need a user to inspect it. Automation still goes through still() in run and notify.
    if (!c.handover || (!c.handoverError && c.handover.phase !== 'waiting')) this.still(id);
    if (!c.tmux) throw new Dormant(`${c.name} is dormant; revive it first`);
    return c as LiveRobot;
  }

  terminal(id: string, term?: 2): { tmux: NonNullable<Robot['tmux']>; agent?: Agent } {
    if (term !== 2) return this.live(id);
    const c = this.local(id);
    this.still(id);
    if (!c.second) throw new Invalid(`${c.name} has no second terminal`);
    if (!c.second.tmux) throw new Dormant(`the second terminal of ${c.name} is dormant; revive it first`);
    return { tmux: c.second.tmux, agent: c.second.agent };
  }

  // a robot placed on another machine has its windows, processes and files there, which nothing here looks at
  private runsHere(c: Robot): boolean {
    return this.deps.remote?.runsHere(c) ?? true;
  }

  // a robot on its way to another machine opens no terminal, takes no prompt and is not closed unless its move stalled; only `move`, the move carrying it, revives it
  private still(id: string, move?: string): void {
    if (this.deps.store.state.robots[id]?.handover) throw new ApiError('busy', 'Wait for the handover to finish.');
    if (this.archiving.has(id)) throw new Invalid('This robot is being archived.');
    const { robots, machines } = this.deps.store.state;
    const m = Object.hasOwn(robots, id) ? robots[id].moving : undefined;
    if (m && m.id !== move) throw new ApiError('moving', `moving to ${machineWord(m.to, machines?.[m.to]?.name ?? homeWord())}`);
  }

  // the robot, when it runs here; one placed elsewhere is refused, whatever ids its machine reported for its windows
  private local(id: string): Robot {
    const c = this.robot(id);
    const at = this.deps.remote?.placedAt(id);
    if (at) throw new Invalid(`${c.name} runs on ${this.deps.store.state.machines?.[at]?.name ?? at}`);
    return c;
  }

  setPaneOutput(id: string, on: boolean): void {
    this.link.setPaneOutput(id, on);
  }

  continuePane(id: string): void {
    this.link.continuePane(id);
  }

  // the windows tmux has, less those still closing for idleness, a sleep or a close, which are not to be taken back
  private async listWindows(): Promise<LiveWindow[]> {
    const ending = new Set(this.ending.keys());
    return (await this.deps.tmux.listWindows()).filter((w) => !ending.has(w.name) && !this.ending.has(w.name) && !this.closing.has(w.name));
  }

  /** Each robot's pane pids, the Svall app's pid and svalld's own, for attributing `procs`. */
  async loadScope(procs: LiveProc[]): Promise<Scope> {
    const pids = new Map((await this.listWindows()).map((w) => [w.windowId, w.panePid]));
    const panes = new Map<string, number[]>();
    for (const c of Object.values(this.deps.store.state.robots).filter((r) => this.runsHere(r))) {
      const ids = [c.tmux?.windowId, c.second?.tmux?.windowId];
      panes.set(c.id, ids.flatMap((id) => (id && pids.get(id)) || []));
    }
    const apps = new Set(procs.filter((p) => p.path.endsWith('/Contents/MacOS/Svall')).map((p) => p.pid));
    const server = (this.tmuxPid ??= await this.deps.tmux.serverPid());
    return { home: this.deps.paths.home, panes, appPid: appPid(this.deps.paths.home, { isApp: (pid) => apps.has(pid) }), own: [process.pid, ...(server ? [server] : [])] };
  }

  private readLive(): Promise<LiveProc[]> {
    const { hookHelper } = this.deps.paths;
    return (this.deps.readProcs ?? (() => readProcs(fs.existsSync(hookHelper) ? hookHelper : undefined)))();
  }

  // `c` is already out of the state, or closing, so its windows' panes join the scope by hand
  private async owned(c: Robot, procs: LiveProc[]): Promise<LiveProc[]> {
    const scope = await this.loadScope(procs);
    const ids = new Set([c.tmux?.windowId, c.second?.tmux?.windowId]);
    scope.panes.set(c.id, (await this.deps.tmux.listWindows()).filter((w) => ids.has(w.windowId)).map((w) => w.panePid));
    // svalld, its tmux server and the app may carry a robot's marks but are never the robot's to end
    const keep = new Set([...scope.own, scope.appPid]);
    return (attribute(procs, scope).robots.get(c.id) ?? []).filter((p) => !keep.has(p.pid));
  }

  sleepable(id: string, procs: LiveProc[]): boolean {
    const c = this.deps.store.state.robots[id];
    return !!c?.tmux && this.runsHere(c) && sleepFlags(c, procs) !== undefined;
  }

  async reconcileNow(): Promise<void> {
    const before = snapshot(this.deps.store.state);
    const live = await this.listWindows();
    if (this.stopped) return;
    const { mutate, renames, unplaced } = reconcile(this.deps.store.state, live, Date.now(), before, (c) => this.runsHere(c));
    this.deps.store.update(mutate);
    for (const line of unplaced) this.deps.log.error(line);
    for (const r of renames) {
      // a stray window that died since the listing must not abort startup.
      await this.deps.tmux.renameWindow(r.windowId, r.name)
        .catch((e) => this.deps.log.error(`rename ${r.windowId} -> ${r.name}: ${String(e)}`));
    }
  }

  // one home island per fleet; its cwd, command and buttons, and the fleet's default cwd, come from config on every start
  private ensureHome(): string | undefined {
    let offer: Partial<FleetConfig['home']> | undefined;
    try { offer = this.retroOffer(); } catch (e) { this.deps.log.error(`retro button: ${String(e)}`); }
    // a robot is refused a cwd that is not a directory, so mission control's crew needs this one;
    // make the folder the buttons promise, holding the skills they call
    const { cwd: homeCwd } = this.deps.config.home;
    try {
      for (const l of installHomeTemplate(homeCwd, { replaceSettings: false, addRetro: !!offer })) this.deps.log.info(l);
      // the offer is kept once its rules are in place, so a start that couldn't place them offers it again
      if (offer) {
        patchFleetConfig(this.deps.paths.fleetConfig, { home: offer });
        Object.assign(this.deps.config.home, offer);
      }
    } catch (e) { this.deps.log.error(`home cwd ${homeCwd}: ${String(e)}`); }
    // the crew's model is the one syncAgents picks for the main agent's CLI
    const { model: _picks, offered: _offered, ...home } = this.deps.config.home;
    // the directory a crewless island starts in; it is the user's folder, so never create it
    const cwd = this.deps.config.defaultCwd;
    if (!fs.statSync(expandHome(cwd), { throwIfNoEntry: false })?.isDirectory()) {
      this.deps.log.error(`default cwd ${cwd} is not a directory: robots cannot start there`);
    }
    // a fleet with no islands at all is new; a recovered or salvaged one already has some by now
    const first = Object.keys(this.deps.store.state.islands).length === 0;
    this.deps.store.update((d) => {
      d.home = { ...home, command: this.crewCommand() };
      d.defaultCwd = this.deps.config.defaultCwd;
      if (!d.islands[HOME_ISLAND]) {
        const size = homeSizeFor(2);
        const home: Island = {
          id: HOME_ISLAND, kind: 'home', name: 'mission control', description: '', instructions: '', context: [],
          position: defaultPosition(d), size, seed: HOME_SEED,
        };
        home.position = freePosition(d, home);
        d.islands[HOME_ISLAND] = home;
      }
      // a start is the one moment mission control comes back up to the fleet; from here it only follows it down
      settleHome(d);
    });
    // A new fleet opens with one island for its first robot; a later start leaves a deleted island gone. A worker's come from its home.
    const project = this.deps.config.onboarding?.firstProject;
    return first && !this.deps.remote?.onWorker ? this.createIsland({ name: project ? path.basename(expandHome(project)) || '/' : 'Island 1' }).id : undefined;
  }

  // the fleet.json patch offering the retro button and its rules once, recorded there so a button the user deletes
  // stays deleted; none once offered
  private retroOffer(): Partial<FleetConfig['home']> | undefined {
    let home: FleetConfig['home'];
    try { home = readFleetConfig({ fleetConfig: this.deps.paths.fleetConfig }).home; } catch { return undefined; }
    if (home.offered?.includes('retro')) return undefined;
    const retro = defaultHome().actions.find((a) => a.label === 'retro')!;
    return { ...(!home.actions.some((a) => a.prompt === retro.prompt) && { actions: [...home.actions, retro] }), offered: [...home.offered ?? [], 'retro'] };
  }

  private endIdleAgents(): Promise<void> {
    // a stop while ps ran or an earlier agent closed leaves every agent be
    return endIdleAgents(this.sleep, this.seen, () => this.stopped, (id) => this.prompts.holds(id) || !!this.deps.store.state.robots[id]?.handover);
  }

  /** While the fleet moves to another home, its scribe holds still. */
  holdForMove(on: boolean): void {
    this.scribe.hold(on);
    this.held = on;
  }

  /** Ends every terminal as the app quits: each robot goes dormant with the revive that resumes it, then the
   * tmux server goes, and nothing runs again until the next start resumes what it may, or a robot is opened. */
  async stopAll(): Promise<void> {
    try {
      // the control client's exit would otherwise start a server again, and a poll under way write back what this ends
      await this.stop();
      await endAll(this.sleep, this.reviving, this.looked);
    } finally {
      setImmediate(() => this.emit('stopped'));
    }
  }

  setWorktrees(enabled: boolean): void {
    this.deps.store.update((d) => { if (enabled) delete d.worktreesOff; else d.worktreesOff = true; });
  }

  setLeadership(p: ParsedParams<'robot.leadership.set'>): void {
    this.deps.store.update((d) => {
      const l = (d.leadership ??= {});
      if (p.agreed) l.agreed = true;
      if (p.builtin !== undefined) { if (p.builtin) delete l.builtinOff; else l.builtinOff = true; }
      if (p.personal !== undefined) { if (p.personal.trim()) l.personal = p.personal; else delete l.personal; }
      if (p.subleaders !== undefined) { if (p.subleaders) l.subleaders = true; else delete l.subleaders; }
      if (p.cap !== undefined) l.cap = p.cap;
    });
  }

  setContextNotice(pct: number): void {
    this.deps.store.update((d) => { d.contextNoticePct = pct; });
  }

  setDormancy(hours: number): void {
    this.deps.store.update((d) => { d.dormantAfterHours = hours; });
  }

  private scribeRunner(): RunScribe {
    const { paths, store } = this.deps;
    const agent = store.state.scribeAgent ?? 'claude';
    const cwd = path.join(paths.home, 'scribe');
    // a worker passes its robots for its home, on the home's model
    const model = this.deps.remote?.onWorker ? store.state.scribeModel : this.model('scribe', agent);
    const runner = agent === 'claude' ? claudeRunner({ cwd, envFile: paths.env }) : agent === 'codex' ? codexRunner({ cwd }) : opencodeRunner({ cwd });
    // codex's own default effort is more than a pass needs
    return scribeOf(runner, { model, ...(agent === 'codex' && { effort: 'low' as const }) });
  }

  private model(of: 'scribe' | 'home', agent: AgentKind): string | undefined {
    return modelPicks(this.deps.config, of)[agent] ?? (of === 'scribe' ? AGENTS[agent].scribeModel : AGENTS[agent].crewModel);
  }

  private crewCommand(): string {
    const agent = mainAgent(this.deps.config.mainAgent, this.deps.agentsFound ?? []);
    return this.deps.config.home.command ?? AGENTS[agent].crewCommand(this.model('home', agent));
  }

  private codexModelsStamp?: string;

  // Codex refreshes this catalog itself as account access and available models change.
  private refreshCodexModels(): void {
    if (this.deps.remote?.onWorker) return;
    try {
      const file = path.join(codexPaths().dir, 'models_cache.json');
      const stat = fs.statSync(file);
      const stamp = `${file}:${stat.mtimeMs}:${stat.size}`;
      if (stamp === this.codexModelsStamp) return;
      const models = codexModelList(JSON.parse(fs.readFileSync(file, 'utf8')));
      this.codexModelsStamp = stamp;
      if (!models.length || JSON.stringify(models) === JSON.stringify(this.deps.store.state.codexModels)) return;
      this.deps.store.update((d) => { d.codexModels = models; });
    } catch { /* Keep the last catalog until Codex writes a usable one. */ }
  }

  // fleet.json holds the choice; the fleet carries it, and what svalld finds, to the app
  private syncAgents(): void {
    const found = this.deps.agentsFound ?? [];
    this.deps.store.update((d) => {
      d.mainAgent = mainAgent(this.deps.config.mainAgent, found);
      d.agentsFound = found;
      d.newRobotStart = this.deps.config.newRobotStart;
      d.svallPermissions = this.deps.config.svallPermissions;
      d.scribeAgent = this.deps.config.scribe.agent ?? d.mainAgent;
      d.scribeAgentPinned = this.deps.config.scribe.agent !== undefined;
      d.scribeModel = this.model('scribe', d.scribeAgent);
      d.home.command = this.crewCommand();
      d.home.model = this.model('home', d.mainAgent);
    });
  }

  // `agent`'s pick, kept beside the other CLIs'; with no model, that CLI's default
  setModel(of: 'scribe' | 'home', agent: AgentKind, model: string | undefined): void {
    const picks = { ...modelPicks(this.deps.config, of), [agent]: model };
    saveConfig(this.deps.paths, of === 'home' ? { home: { model: picks } } : { scribe: { model: picks } }, this.deps.log.info);
    this.deps.config[of].model = picks;
    this.syncAgents();
  }

  private requireAgent(agent: AgentKind): void {
    if (!(this.deps.agentsFound ?? []).includes(agent)) {
      throw new Invalid(`svalld doesn't find ${AGENTS[agent].bin}; install ${AGENTS[agent].label}, then run ${SHIM} setup`);
    }
  }

  setScribeAgent(agent: AgentKind | undefined): void {
    if (agent) this.requireAgent(agent);
    const { config, paths, log } = this.deps;
    // A legacy single model belongs to the old agent. Give it a key before changing that agent.
    const scribe = { agent, ...(typeof config.scribe.model === 'string' && { model: modelPicks(config, 'scribe') }) };
    saveConfig(paths, { scribe }, log.info);
    Object.assign(config.scribe, scribe);
    this.syncAgents();
  }

  setMainAgent(agent: AgentKind): void {
    this.requireAgent(agent);
    saveMainAgent(this.deps.paths, agent, this.deps.log.info);
    this.deps.config.mainAgent = agent;
    this.syncAgents();
  }

  // only the label changes: the directory, launchd label, tmux socket and ports stay
  renameFleet(name: string): void {
    const problem = fleetNameProblem(name, takenNames(os.homedir(), this.deps.paths.home));
    if (problem) throw new Invalid(problem);
    initConfig(this.deps.paths, {}, this.deps.log.info);
    patchFleetConfig(this.deps.paths.fleetConfig, { name });
    this.deps.config.name = name;
    this.deps.store.update((d) => { d.name = name; });
  }

  // names, notes, links and island descriptions for the whole fleet, now; one line per change
  sweep(o: SweepOptions): Promise<string[]> {
    return this.scribe.sweep(o);
  }

  /** The pass a robot's home asked for over its transcript here, which writes nothing. */
  scribeRead(id: string, only?: Only, columns?: Column[], sweep?: true): Promise<FarPass | undefined> {
    return this.scribe.readRobot(id, only, columns, sweep);
  }

  setRobotPreferences(p: { newRobotStart?: 'agent' | 'shell'; svallPermissions?: boolean }): void {
    if (p.svallPermissions !== undefined) setSvallPermissions(path.join(claudePaths().dir, 'settings.json'), codexPaths().dir,
      p.svallPermissions, (this.deps.agentsFound ?? []).filter((k) => this.deps.config.integrations?.includes(k) ?? true));
    saveConfig(this.deps.paths, p);
    Object.assign(this.deps.config, p);
    this.syncAgents();
  }

  setScribe(enabled: boolean): void {
    this.deps.store.update((d) => { delete d.scribeAsk; if (enabled) delete d.scribeOff; else d.scribeOff = true; });
  }

  setPlacing(enabled: boolean): void {
    this.deps.store.update((d) => { delete d.placingAsk; if (enabled) delete d.placingOff; else d.placingOff = true; });
  }

  createIsland(p: NewIsland): Island {
    return createIsland(this.deps, p);
  }

  updateIsland(id: string, patch: IslandPatch): Island {
    return updateIsland(this.deps, id, patch);
  }

  arrangeIslands(aspect?: number, homeRoom?: number): void {
    arrangeIslands(this.deps, aspect, homeRoom);
  }

  reorderIsland(id: string, targetId: string, after: boolean): Island {
    return reorderIsland(this.deps, id, targetId, after);
  }

  deleteIsland(id: string): void {
    deleteIsland(this.deps, id);
  }

  /** Reserve a place while the worker starts the robot and journals it back. */
  async startRemote<T extends Pick<Robot, 'id'>>(
    p: NewRobot,
    start: (dispatch?: () => string) => Promise<T>,
    status: (id: string) => Promise<'pending' | 'created' | 'absent'>,
  ): Promise<T> {
    const pending = this.remoteStarts.get(p.islandId) ?? 0;
    if (!checkDelegation(this.deps.store.state, p, pending)) return start();
    this.remoteStarts.set(p.islandId, pending + 1);
    const release = () => {
      const left = this.remoteStarts.get(p.islandId)! - 1;
      if (left) this.remoteStarts.set(p.islandId, left);
      else this.remoteStarts.delete(p.islandId);
    };
    const { store } = this.deps;
    let dispatched: string | undefined;
    const hold = (id: string, uncertain: boolean) => {
      const landed = () => Object.hasOwn(store.state.robots, id) || Object.hasOwn(store.state.archived ?? {}, id);
      if (landed()) return release();
      let timer: NodeJS.Timeout | undefined;
      const finish = () => {
        stop();
        clearTimeout(timer);
        release();
      };
      const stop = store.subscribe(() => { if (landed()) finish(); });
      // A missing journal entry alone cannot rule out a slow clone or a disconnected worker.
      const reconcile = async () => {
        if (landed() || this.stopped) return;
        const answer = await status(id).catch(() => 'pending');
        if (landed() || this.stopped) return;
        if (answer === 'absent') finish();
        else if (answer === 'pending') timer = setTimeout(reconcile, 5_000).unref();
      };
      if (uncertain) void reconcile();
    };
    try {
      const made = await start(() => (dispatched = newId('c')));
      hold(made.id, false);
      return made;
    } catch (error) {
      if (dispatched && error instanceof ApiError && (error.code === 'timeout' || error.code === 'not_reachable')) {
        hold(dispatched, true);
      } else release();
      throw error;
    }
  }

  async createRobot(p: NewRobot, reservedId?: string): Promise<Robot & { runSent?: boolean }> {
    if (p.run && !p.command) throw new Invalid('run needs a command to start the agent');
    if (p.report && !(p.run && p.startedBy)) throw new Invalid('a report needs the robot starting it and a run to report on');
    this.island(p.islandId);
    if (p.agentProfile) this.checkAgentProfile(p.agentProfile);
    checkDelegation(this.deps.store.state, p, this.remoteStarts.get(p.islandId));
    if (p.cell) {
      checkCell(this.island(p.islandId), p.cell);
      if (occupiedCells(this.deps.store.state, p.islandId).has(cellKey(p.cell))) throw new Invalid(`cell ${cellKey(p.cell)} is occupied`);
      if (blockedCells(this.deps.store.state, p.islandId).has(cellKey(p.cell))) throw new Invalid(`cell ${cellKey(p.cell)} touches another robot`);
    } else {
      // probe the real placement (including any grow) on a clone: a full island must fail before the tmux window exists
      placeOnIsland(structuredClone(this.deps.store.state), p.islandId);
    }
    const cwd = expandHome(p.cwd);
    // tmux would start the window in the daemon's own directory, or in $HOME
    if (!path.isAbsolute(cwd)) throw new NotAFolder(`cwd ${p.cwd} is not an absolute path`);
    if (p.remote) await cloneHere(p.remote, cwd, this.deps.cloneGit);
    if (!isFolder(cwd)) throw new NotAFolder(`cwd ${p.cwd} is not a directory`, { kind: fs.existsSync(cwd) ? 'file' : 'missing' });
    const id = reservedId ?? newId('c');
    // the path tmux reports for a pane started here, as for /tmp, so a poll moves the robot only once the pane moves
    const panePath = fs.realpathSync(cwd);
    const prompt = p.command && isAgentCommand(p.command) ? p.run : undefined;
    const opening = this.openRobot(id, cwd, panePath, p, prompt);
    this.creating.add(opening);
    const done = () => { this.creating.delete(opening); };
    void opening.then(done, done);
    await opening;
    this.refresh(id);
    if (!p.run) return this.robot(id);
    const timeoutMs = this.deps.runTimeoutMs ?? RUN_TIMEOUT_MS;
    // an agent has its prompt already, and submits it once it is up
    if (prompt) {
      this.prompts.boot(id, timeoutMs);
      return { ...this.robot(id), runSent: true };
    }
    let runSent = await this.prompts.waitForAgent(id, timeoutMs);
    if (runSent) {
      // the window can die between the agent attaching and the send; the robot stays, without its prompt
      try { await this.run(id, p.run, true); } catch { runSent = false; }
    }
    // an agent started some other way, as Claude Code by a wrapper, reports in only once its trust question for an
    // unfamiliar directory is answered, so the wait can lapse with the pane sitting on that question
    if (!runSent) this.deps.log.error(`robot ${id}: no agent reported in within ${timeoutMs}ms, prompt not sent`);
    // a report waits on the run; the user's own first prompt is not it
    if (!runSent && p.report) this.deps.store.update((d) => { if (d.robots[id]) delete d.robots[id].report; });
    return { ...this.robot(id), runSent };
  }

  // the window, the record and the start command of a new robot; neither an orphan window nor a half-made robot outlives a failure
  private async openRobot(id: string, cwd: string, panePath: string, p: NewRobot, prompt: string | undefined): Promise<void> {
    const w = await this.deps.tmux.newWindow(id, cwd, this.robotEnv(id), this.robotKeys());
    try {
      this.deps.store.update((d) => {
        // the island can have gone while the window opened
        if (!Object.hasOwn(d.islands, p.islandId)) throw new NotFound(`no island ${p.islandId}`);
        // as can the last place under the cap
        const delegated = checkDelegation(d, p, this.remoteStarts.get(p.islandId));
        // a name asked for twice, as a button pressed twice does, gets a number
        const names = Object.values(d.robots).map((c) => c.name);
        d.robots[id] = {
          id, islandId: p.islandId, cell: p.cell ?? placeOnIsland(d, p.islandId, undefined, this.deps.log),
          name: uniqueName(names, p.name ?? randomName(new Set(names))),
          portrait: randomPortrait(new Set(Object.values(d.robots).map((c) => c.portrait))),
          note: p.note ?? '', ...(p.note && { noteSource: 'manual' as const }), instructions: '', ...(p.agentProfile && { agentProfile: p.agentProfile }), cwd, panePath, context: [],
          ...(p.leader && { leader: true as const }), ...(delegated && { delegated: true as const }),
          ...(p.startedBy && { startedBy: p.startedBy }), ...(p.report && p.startedBy && p.run && { report: { to: p.startedBy, says: says(p.run) } }),
          tmux: { windowId: w.windowId, paneId: w.paneId },
          shell: { lastOutputAt: Date.now() }, unread: false,
          // on a worker the robot is its own from the first write, so its first hook is answered here
          ...(this.deps.remote?.onWorker && { machine: this.deps.remote.me, placement: { generation: 0 } }),
        };
        // a hidden island comes back to take the robot, as one placed there for it does
        if (p.cell && d.islands[p.islandId].collapsed) unfold(d, p.islandId, this.deps.log);
      });
      if (p.command) await this.deps.tmux.sendLine(w.paneId, this.launchLine(id, withAddDirs(p.command, this.deps.store.state.islands[p.islandId].context, this.deps.config.svallPermissions), prompt), true);
      this.deps.created?.(this.deps.store.state.robots[id], p);
    } catch (e) {
      // the island filled up while the window was being created, or the start command never reached the pane
      if (prompt) { fs.rmSync(this.promptFile(id), { force: true }); this.removeTasks(id); }
      this.deps.store.update((d) => { delete d.robots[id]; });
      await this.deps.tmux.killWindow(w.windowId);
      throw e;
    }
  }

  private robotEnv(id: string, extra: Record<string, string> = {}): Record<string, string> {
    return { ...rendererEnv(userPaths().claudeSettings), SVALL_ROBOT_ID: id, SVALL_HOME: this.deps.paths.home, ...this.codexEnv(), ...this.opencodeEnv(), ...extra };
  }

  private robotKeys(): Record<string, string> {
    return robotKeyEnv(this.deps.paths.env, this.deps.extraKeys?.() ?? []);
  }

  private codexEnv(): Record<string, string> {
    if (!(this.deps.config.integrations?.includes('codex') ?? true) || !(this.deps.agentsFound?.includes('codex') || fs.existsSync(codexPaths().dir))) return {};
    try {
      return { ...codexBashEnv, ...codexZshEnv(this.deps.paths.zdotdir) };
    } catch (e) {
      this.deps.log.error(`codex zsh: ${(e as Error).message}`);
      return {};
    }
  }

  private opencodeEnv(): Record<string, string> {
    const o = opencodePaths();
    // only where OpenCode is, as for the plugin: a config folder made here would pass for an install
    if (!(this.deps.config.integrations?.includes('opencode') ?? true) || !(this.deps.agentsFound?.includes('opencode') || fs.existsSync(o.dir))) return {};
    const { opencodeConfig, opencodeReplaced } = this.deps.paths;
    // every TUI in a directory shares one live tab strip, so a robot's OpenCode shows only its own session. The
    // highlights dialog after an update hides the cursor, which holds safe send; ctrl+z undoes instead of suspending
    const cli = { ...(this.deps.config.svallPermissions ? { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permissions: opencodeSvallRules() }) } : {}), OPENCODE_CLI_CONFIG_CONTENT: JSON.stringify({ tabs: { mode: 'off' }, highlights: false, keybinds: { 'terminal.suspend': 'none', 'input.undo': 'ctrl+z,ctrl+-,super+z' } }) };
    try {
      for (const f of linkOpencodeConfig(opencodeConfig, o, opencodeReplaced)) this.deps.log.error(`opencode config: ${f}`);
      return { ...cli, OPENCODE_CONFIG_DIR: opencodeConfig };
    } catch (e) {
      this.deps.log.error(`opencode config: ${(e as Error).message}`);
      return cli;
    }
  }

  private promptFile(id: string): string {
    return path.join(this.deps.paths.home, `${id}.prompt`);
  }

  // an agent takes a first prompt as its argument, which the shell reads from a file: typed into a composer
  // that is still booting, a long prompt can arrive in pieces that swallow the Enter
  private launchLine(id: string, launch: string, prompt?: string): string {
    const command = withStandalone(launch);
    // a prompt file an OpenCode plugin never took must not reach the next resume
    if (!prompt) fs.rmSync(this.promptFile(id), { force: true });
    if (!prompt || !isAgentCommand(command)) return command;
    // a file of its own each launch, so each pointer in a transcript reads back its own prompt
    const taskFile = path.join(this.deps.paths.tasks, `${id}-${Date.now().toString(36)}.md`);
    const { text, line, task } = withPromptFile(command, promptText(command, prompt), this.promptFile(id), taskFile);
    if (task !== undefined) {
      fs.mkdirSync(this.deps.paths.tasks, { recursive: true, mode: 0o700 });
      fs.writeFileSync(taskFile, task, { mode: 0o600 });
    }
    fs.writeFileSync(this.promptFile(id), text, { mode: 0o600 });
    return line;
  }

  // the task files of a robot's launches, its second terminal's too, kept while their transcripts may be read
  private removeTasks(id: string): void {
    let names: string[];
    try { names = fs.readdirSync(this.deps.paths.tasks); } catch { return; }
    for (const n of names) if (n.startsWith(`${id}-`)) fs.rmSync(path.join(this.deps.paths.tasks, n), { force: true });
  }

  renameAgentProfile(from: string, to: string): void {
    this.deps.store.update((d) => { for (const c of [...Object.values(d.robots), ...Object.values(d.archived ?? {})]) if (c.agentProfile === from) c.agentProfile = to; });
  }

  /** `settled`: the context as the robot's own machine settled it, when that is another one. */
  updateRobot(id: string, patch: {
    name?: string; note?: string; instructions?: string; agentProfile?: string; islandId?: string; context?: ContextItem[]; removed?: string[]; figure?: number; leader?: boolean;
  }, settled?: ContextItem[]): Robot {
    const current = this.robot(id);
    if (patch.islandId) this.island(patch.islandId);
    if (patch.agentProfile) this.checkAgentProfile(patch.agentProfile);
    if (patch.leader && !leadershipOf(this.deps.store.state).agreed) throw new Invalid(UNAGREED);
    // names resolve without regard to case, so a twin would leave both robots unreachable by name
    const clash = patch.name !== undefined && Object.values(this.deps.store.state.robots)
      .find((c) => c.id !== id && c.name.toLowerCase() === patch.name!.toLowerCase());
    if (clash) throw new Invalid(`another robot is already called ${clash.name}`);
    const context = patch.context && (settled ?? settleItems(patch.context, current.context));
    this.deps.store.update((d) => {
      const c = d.robots[id];
      if (patch.name !== undefined) c.name = patch.name;
      if (patch.figure !== undefined) c.figure = patch.figure;
      if (patch.note !== undefined) setNote(c, patch.note);
      if (patch.instructions !== undefined) c.instructions = patch.instructions;
      if (patch.agentProfile) c.agentProfile = patch.agentProfile;
      else if (patch.agentProfile === '') delete c.agentProfile;
      if (patch.leader) c.leader = true;
      else if (patch.leader === false) delete c.leader;
      if (context) setContext(c, context, patch.removed);
      if (patch.islandId && patch.islandId !== c.islandId) placeOn(d, id, patch.islandId, this.deps.log, this.remoteStarts);
    });
    return this.robot(id);
  }

  moveRobot(id: string, islandId: string, cell?: Cell): Robot {
    return moveRobot(this.deps, id, islandId, cell, this.remoteStarts);
  }

  reorderRobot(id: string, targetId: string, after: boolean): Robot {
    return reorderRobot(this.deps, id, targetId, after, this.remoteStarts);
  }

  starRobot(id: string, targetId?: string, after = false): Robot {
    return starRobot(this.deps, id, targetId, after);
  }

  unstarRobot(id: string): Robot {
    return unstarRobot(this.deps, id);
  }

  placeRobot(id: string, columnId: string): Robot {
    return placeRobot(this.deps, id, columnId);
  }

  releaseRobot(id: string): Robot {
    return releaseRobot(this.deps, id);
  }

  addColumn(name: string, afterId?: string): Column[] {
    return addColumn(this.deps, name, afterId);
  }

  renameColumn(id: string, name: string): Column[] {
    return renameColumn(this.deps, id, name);
  }

  reorderColumn(id: string, targetId: string, after: boolean): Column[] {
    return reorderColumn(this.deps, id, targetId, after);
  }

  deleteColumn(id: string, moveTo: string): Column[] {
    return deleteColumn(this.deps, id, moveTo);
  }

  /** `told`: the home closed it, whose word stands over a move this machine still marks it with. */
  async closeRobot(id: string, told = false): Promise<void> {
    // out of the state before any await, so a revive or second terminal opening meanwhile kills its own window
    const c = this.robot(id);
    // a move that stalled past its commit may never end, as when its worker is gone
    if (c.handover || (!told && !c.moving?.error)) this.still(id);
    const far = this.deps.remote?.forward(id, 'robot.close', { id });
    if (far) {
      this.deps.store.update((d) => { delete d.robots[id]; });
      // a machine that is down is told again once it is back, by the robot it still holds
      await far.catch((e: Error) => this.deps.log.error(`close ${id}: ${e.message}`));
      return this.forgetRobot(id);
    }
    for (const name of [id, secondName(id)]) this.closing.add(name);
    this.deps.store.update((d) => { delete d.robots[id]; });
    const killed = this.readLive().then((procs) => this.owned(c, procs)).catch((e) => { this.deps.log.error(`close ${id}: ${String(e)}`); return []; })
      .then(async (victims) => {
        if (c.tmux) await this.deps.tmux.killWindow(c.tmux.windowId);
        if (c.second?.tmux) await this.deps.tmux.killWindow(c.second.tmux.windowId);
        return victims;
      })
      .finally(() => { for (const name of [id, secondName(id)]) this.closing.delete(name); });
    // a settle waits for the windows to close and what the robot started to end
    this.track(killed.then((victims) => endProcs(victims, () => this.readLive(), this.deps.endOpts)), `end ${id}`);
    await killed;
    this.forgetRobot(id);
  }

  // nothing the fleet keeps outside the state outlives the robot
  private forgetTracking(id: string): void {
    this.seen.delete(id);
    this.looked.delete(id);
    for (const m of [this.link, this.poll, this.agentEvents, this.prompts, this.scribe]) m.forget(id);
  }

  private forgetRobot(id: string): void {
    this.forgetTracking(id);
    removeDocs(this.deps.paths.docs, 'robot', id, this.deps.log);
    this.removeTasks(id);
  }

  async archiveRobot(id: string, signal?: AbortSignal): Promise<void> {
    this.still(id);
    const before = this.robot(id);
    const problem = archiveProblem(before, this.deps.store.state.robots);
    if (problem) throw new Invalid(problem);
    if (this.reviving.has(id) || this.openingSecond.has(id)) throw new Invalid('Wait for the robot to finish opening.');
    this.archiving.add(id);
    try {
      const read = (p: ParsedParams<'robot.transcript'>) => this.deps.remote?.forward(id, 'robot.transcript', p, signal) ?? this.readPage(p, signal);
      await checkReadable(before, read);
      if (before.tmux || before.second?.tmux) await this.sleepRobot(id, true);
      await Promise.all([this.ending.get(id), this.ending.get(secondName(id))]);
      const sleeping = this.robot(id);
      if (sleeping.tmux || sleeping.second?.tmux) throw new Invalid('Wait for the robot to finish sleeping.');
      const data = await capture(sleeping, read);
      signal?.throwIfAborted();
      const c = this.robot(id);
      const changed = archiveProblem(c, this.deps.store.state.robots);
      if (changed) throw new Invalid(changed);
      if (c.machine !== before.machine || c.agent?.sessionId !== before.agent?.sessionId || c.second?.agent?.sessionId !== before.second?.agent?.sessionId)
        throw new Invalid('The robot changed while archiving. Try again.');
      const a = this.archive.save(c, data);
      this.forgetTracking(id);
      await this.deps.store.flush();
      if (a.source !== 'manual') this.track(this.scribe.summarize(id, a.key,
        data.messages.map(m => m.role + ': ' + m.text).join('\n')), 'archive summary');
    } finally {
      this.archiving.delete(id);
    }
  }

  async deleteArchived(p: ParsedParams<'robot.archiveDelete'>): Promise<void> {
    const machine = this.deps.store.state.archived?.[p.id]?.machine;
    await this.archive.delete(p);
    this.forgetArchived(p.id);
    if (machine) await this.deps.remote?.forgetArchived(machine, p.id);
  }

  /** The files an archived robot left here, unless it is active again. */
  forgetArchived(id: string): void {
    if (!Object.hasOwn(this.deps.store.state.robots, id)) this.forgetRobot(id);
  }

  /** Ends the agent and everything it started, closes the second terminal, dormant if it ran an agent, and leaves the
   * robot dormant without a carry-on note; the session resumes on the next open. */
  async sleepRobot(id: string, archiving = false): Promise<void> {
    if (!archiving) this.still(id);
    const far = this.deps.remote?.forward(id, 'robot.sleep', { id, ...(archiving && { archiving: true }) });
    if (far) { await far; return; }
    await Promise.all([this.reviving.get(id), this.ending.get(id)].map((p) => p?.catch(() => {})));
    const c = this.robot(id);
    const procs = await this.readLive();
    const flags = c.tmux && sleepFlags(c, procs);
    // an archive also closes a second terminal left open beside a dormant main one
    if (c.tmux ? !flags : !(archiving && c.second?.tmux)) throw new Invalid(`${c.name} can't be put to sleep`);
    const victims = await this.owned(c, procs);
    // only a process still running its agent is waited on, and killed if it outstays the wait; a dormant second's is stale
    const second = c.second?.tmux ? agentProc(c.second.agent, procs) : undefined;
    const secondFlags = second && c.second?.agent && startFlags(second.args, c.second.agent.kind);
    const pids = [agentProc(c.agent, procs), second].flatMap((p) => (p ? [p.pid] : []));
    const windows = c.tmux ? [c.tmux.windowId] : [];
    const keys = c.tmux ? [id] : [];
    // dormant before the kill: the SessionEnd the kill sends then finds no live robot to clear. A close, another
    // sleep or an idle ending meanwhile leaves nothing to put to sleep
    this.deps.store.update((d) => {
      const cur = d.robots[id];
      if (!cur) throw new NotFound(`no robot ${id}`);
      if (cur.handover) throw new Invalid('Wait for the handover to finish.');
      if (archiving) {
        const problem = archiveProblem(cur, d.robots);
        if (problem) throw new Invalid(problem);
        if (cur.second?.tmux?.windowId !== c.second?.tmux?.windowId) throw new Invalid('The second terminal changed.');
      }
      if (cur.tmux?.windowId !== c.tmux?.windowId) throw new Invalid(`${c.name} can't be put to sleep`);
      if (c.tmux) {
        markDormant(cur, flags);
        delete cur.revive?.interrupted;
      }
      // the second terminal goes with the rest, even one opened while the processes were read
      if (cur.second?.tmux) {
        windows.push(cur.second.tmux.windowId);
        keys.push(secondName(id));
        loseSecond(cur, cur.second.tmux.windowId === c.second?.tmux?.windowId ? secondFlags : undefined);
      }
    });
    // registered under both windows' names, so a revive or a poll waits for the windows, agents and what they started
    const killed = Promise.all(windows.map((w) => this.deps.tmux.killWindow(w)));
    const closing: Promise<void> = killed
      .then(() => Promise.all(pids.map((pid) => exited(pid))))
      .then(() => endProcs(victims, () => this.readLive(), this.deps.endOpts))
      .catch((e) => this.deps.log.error(`sleep ${id}: ${String(e)}`))
      .finally(() => { for (const k of keys) if (this.ending.get(k) === closing) this.ending.delete(k); });
    for (const k of keys) this.ending.set(k, closing);
    this.track(closing, `sleep ${id}`);
    await killed;
  }

  /** Revives every robot whose agent a quit, reboot or crash ended mid-turn; called once hooks can reach the fleet. */
  async resumeInterrupted(): Promise<void> {
    const ids = Object.values(this.deps.store.state.robots).filter((c) => c.revive?.interrupted && !c.moving && this.runsHere(c)).map((c) => c.id);
    await Promise.all(ids.map((id) => this.reviveRobot(id).catch((e) => this.deps.log.error(`resume ${id}: ${String(e)}`))));
  }

  /** Revives, the latest rest first and a little apart so their starts don't pile up, every robot a quit, reboot or crash
   *  ended at rest with its idle limit still to run; any other stays dormant. */
  resumeResting(): void {
    this.track(this.reviveResting(), 'resume');
  }

  private async reviveResting(): Promise<void> {
    const { store, log } = this.deps;
    const hours = store.state.dormantAfterHours ?? DORMANT_AFTER_HOURS;
    const since = (id: string) => store.state.robots[id]?.agent?.restingSince;
    const forget = (id: string) => store.update((d) => { delete d.robots[id]?.agent?.restingSince; });
    const ids = Object.values(store.state.robots).filter((c) => !c.tmux && !c.moving && this.runsHere(c) && since(c.id) !== undefined).map((c) => c.id);
    for (const id of ids.sort((a, b) => since(b)! - since(a)!)) {
      if (this.stopped) return;
      // opened, closed or put to sleep while the ones before came up
      const from = since(id);
      const c = store.state.robots[id];
      if (from === undefined || c.tmux) continue;
      // past its limit, or with no conversation to bring back, it waits to be opened
      if ((hours && Date.now() - from >= hours * 3_600_000) || unsaved(c) !== undefined) { forget(id); continue; }
      // a folder gone, as a volume not yet mounted: only someone opening it can judge another folder in its place
      if (!isDir(c.cwd)) { log.error(`resume ${id}: its folder ${c.cwd} is gone`); forget(id); continue; }
      try {
        await this.reviveRobot(id, undefined, undefined, undefined, true);
      } catch (e) {
        log.error(`resume ${id}: ${String(e)}`);
        // a resume the fleet's own stop cut short is for the next start
        if (!this.stopped) forget(id);
      }
      await new Promise((r) => setTimeout(r, this.deps.resumeGapMs ?? RESUME_GAP_MS));
    }
  }

  // concurrent revives would each spawn a window and orphan all but the last. `fresh` starts a new session with it in place
  // of the resume; `move` is the move a moving robot is revived by; `asLeft`, a resume at a start, with nobody looking
  reviveRobot(id: string, prompt?: string, fresh?: string, move?: string, asLeft = false): Promise<Revived> {
    this.still(id, move);
    // the protocol's revive carries neither, so a robot placed elsewhere is refused one
    if ((prompt !== undefined || fresh !== undefined) && this.deps.remote?.placedAt(id)) this.local(id);
    const far = this.deps.remote?.forward(id, 'robot.revive', { id });
    if (far) return far;
    // a page still open on a robot that the stop has just put to sleep would wake it again
    if (this.stopped) return Promise.reject(new Invalid('the fleet is stopping'));
    const inFlight = this.reviving.get(id);
    if (inFlight) return inFlight;
    const p = this.doRevive(id, prompt, fresh, move !== undefined, asLeft).finally(() => this.reviving.delete(id));
    this.reviving.set(id, p);
    return p;
  }

  private async doRevive(id: string, prompt: string | undefined, fresh: string | undefined, byMove: boolean, asLeft: boolean): Promise<Revived> {
    // a window still closing for idleness or a sleep is not one to go back to
    await this.ending.get(id);
    const c = this.robot(id);
    if (c.tmux) return c;
    // a robot marked dormant while its window lived goes back to that window; a new one would run the resume twice
    const alive = (await this.deps.tmux.listWindows()).find((w) => w.name === id && !w.dead);
    if (alive) {
      this.deps.store.update((d) => {
        const cur = d.robots[id];
        if (cur) { cur.tmux = { windowId: alive.windowId, paneId: alive.paneId }; delete cur.revive; delete cur.resumeError; }
      });
      const delivery = prompt ? await this.run(id, prompt, true) : undefined;
      return { ...this.robot(id), ...(delivery && { delivery }) };
    }
    const cwd = this.reviveCwd(c);
    const w = await this.deps.tmux.newWindow(id, cwd, this.robotEnv(id), this.robotKeys());
    if (!this.deps.store.state.robots[id]) {
      await this.deps.tmux.killWindow(w.windowId);
      throw new NotFound(`no robot ${id}`);
    }
    const island = this.deps.store.state.islands[c.islandId];
    fresh ??= unsaved(c);
    const gone = fresh === undefined && (c.revive?.interrupted || c.agent?.kind === 'codex') ? this.goneFolder(c) : undefined;
    const moved = gone ? { from: gone, to: cwd } : undefined;
    // a robot's message or svalld's line keeps its header first
    if (c.revive?.interrupted && fresh === undefined) prompt = !prompt ? resumeNote(moved) : isRobotSaid(prompt) ? `${prompt}\n\n${resumeNote(moved)}` : `${resumeNote(moved)}\n\n${prompt}`;
    // A poll can already have attached the shell and cleared revive. Watch the same snapshot we launch.
    const resuming = fresh === undefined ? resumeOf(c, byMove || asLeft, id) : undefined;
    try {
      const command = this.launchLine(id, withAddDirs(withoutV1Flags(fresh ?? resumeHere(c.revive?.command ?? '', !!gone)), [...(island?.context ?? []), ...c.context], this.deps.config.svallPermissions), prompt);
      this.deps.store.update((d) => {
        const cur = d.robots[id];
        cur.tmux = { windowId: w.windowId, paneId: w.paneId };
        delete cur.revive;
        delete cur.resumeError;
        // a new session reports itself as it starts
        if (fresh !== undefined) delete cur.agent;
        // Two shell polls before newWindow returns can retire the agent before its resume is registered.
        else if (resuming && !cur.agent) cur.agent = structuredClone(c.agent);
        // a resumed session keeps its old agent record; its stale status must not answer the next wait,
        // nor its old activity have it ended again as idle before it is up. One resumed at a start, with nobody looking, is as it was left
        if (cur.agent) {
          if (!asLeft) {
            settle(cur.agent, 'idle');
            delete cur.agent.restingSince;
            cur.unread = false;
          }
          cur.agent.lastActivityAt = Date.now();
        }
      });
      if (resuming && command) this.resuming.set(id, { ...resuming, atStart: asLeft }); else this.resuming.delete(id);
      if (command) await this.deps.tmux.sendLine(w.paneId, command, true);
    } catch (e) {
      // the prompt file could not be written, or the resume never reached the pane: the window goes, or a poll would
      // take it as the robot's and drop the revive. A failed resume and its session stay, for a fresh start to retry
      this.resuming.delete(id);
      this.deps.store.update((d) => {
        const cur = d.robots[id];
        if (cur?.tmux?.windowId !== w.windowId) return;
        delete cur.tmux;
        if (c.revive) cur.revive = c.revive;
        if (c.resumeError) cur.resumeError = c.resumeError;
        if (c.agent && !cur.agent) cur.agent = c.agent;
      });
      await this.closeFailed(id, w.windowId, `revive ${id}`);
      throw e;
    }
    return this.robot(id);
  }

  async handover(p: ParsedParams<'robot.handover'>): Promise<Result<'robot.handover'>> {
    const { id, note, self, recover } = p;
    const c = this.robot(id);
    if (!recover) this.still(id);
    if (c.moving || this.held || this.stopped) throw new Invalid('The fleet or robot is moving or stopping.');
    if (!recover && (!c.agent || (p.sessionId && c.agent.sessionId !== p.sessionId))) throw new Invalid('The robot has no matching agent session.');
    if (c.asks?.sent?.delivery === 'queued' || this.sendingAsks.has(id) || c.report?.queued) throw new Invalid('A message is still being delivered.');
    const far = this.deps.remote?.forward(id, 'robot.handover', p);
    if (far) return far;
    if (!this.runsHere(c)) throw new Invalid('The robot is on another machine.');
    if (recover) {
      if (!c.handover?.original || !c.handoverError) throw new Invalid('No stalled handover to recover.');
      await this.handovers.recover(id);
      return { status: 'recovered' };
    }
    if (note === undefined) return { status: await this.run(id, prepareHandover(c), true, undefined, undefined, true) };
    const working = c.agent?.status === 'working';
    if (working && !self) throw new Invalid('This agent is working. Ask it to prepare a handover without --note.');
    const run = this.handovers.begin(c, note);
    if (working) {
      this.track(run, `handover ${id}`);
      return { status: 'waiting' };
    }
    await run;
    return { status: 'started', sessionId: this.robot(id).agent?.sessionId };
  }

  /** Starts a new session of a dormant terminal's agent with its resume's launch flags and, as its first prompt, a
   * summary of the session it could not resume. */
  async startFresh(id: string, term?: 2): Promise<Robot> {
    // the session's transcript is on the machine the robot runs on
    const far = this.deps.remote?.forward(id, 'robot.fresh', { id, term });
    if (far) return far;
    const c = this.robot(id);
    const slot = term === 2 ? c.second : c;
    const which = term === 2 ? `${c.name}'s second terminal` : c.name;
    if (!slot?.agent || slot.tmux) throw new Invalid(`${which} has no dormant session to start afresh from`);
    if (!slot.resumeError) throw new Invalid(`${which} has no failed resume to start afresh from; revive it`);
    const { kind, sessionId, transcriptPath } = slot.agent;
    const prompt = repairBrief(kind, transcriptPath ? readTail(transcriptPath, TRANSCRIPT_TAIL) : '', { sessionId });
    const command = freshCommand(slot.revive?.command ?? '', kind, sessionId);
    return term === 2 ? this.openSecond(id, { command, prompt }) : this.reviveRobot(id, prompt, command);
  }

  // the folder a dormant terminal's transcript last records its session working in, when this machine lacks it, as a
  // move between homes leaves it
  private goneFolder(t: TerminalSlot): string | undefined {
    const recorded = t.agent?.transcriptPath && t.revive?.command ? recordedCwd(t.agent.kind, t.agent.transcriptPath) : undefined;
    return recorded && !fs.existsSync(recorded) ? recorded : undefined;
  }

  // tmux starts a window whose folder is gone in $HOME. Claude resumes a session from any folder: a removed worktree's robot
  // goes back to its main checkout, any other to the nearest folder left. Codex resumes into the gone folder; OpenCode stops to ask
  private reviveCwd(c: Robot, term?: 2): string {
    const t = term === 2 ? c.second : c;
    const cwd = t?.cwd ?? c.cwd;
    if (isDir(cwd)) return cwd;
    const kind = t?.revive?.command && t.agent?.kind;
    if (kind === 'codex' || kind === 'opencode') {
      const whose = term === 2 ? `${c.name}'s second terminal's` : `${c.name}'s`;
      throw new Invalid(`${whose} folder ${cwd} is gone, and ${AGENTS[kind].label} resumes its session only there; recreate the folder, or close ${c.name}`);
    }
    if (c.repo?.isWorktree && isDir(c.repo.mainRoot)) return c.repo.mainRoot;
    let dir = path.dirname(cwd);
    while (!isDir(dir)) dir = path.dirname(dir);
    return dir;
  }

  // the window, named `name`, of a revive or second terminal that failed: no listing takes it back until tmux has closed it
  // and a poll that listed it meanwhile has applied that listing
  private async closeFailed(name: string, windowId: string, what: string): Promise<void> {
    const killed = this.deps.tmux.killWindow(windowId).catch((k) => this.deps.log.error(`${what}: ${String(k)}`));
    const ended: Promise<void> = killed.then(() => this.poll.settled()).finally(() => { if (this.ending.get(name) === ended) this.ending.delete(name); });
    this.ending.set(name, ended);
    await killed;
  }

  // concurrent opens would each spawn a window and orphan all but the last; a dormant second is revived here too, or
  // started `fresh` with that command and its prompt. `move` is the move a moving robot opens it by
  openSecond(id: string, fresh?: { command: string; prompt: string }, move?: string): Promise<Robot> {
    this.still(id, move);
    if (fresh && this.deps.remote?.placedAt(id)) this.local(id);
    const far = this.deps.remote?.forward(id, 'robot.second', { id });
    if (far) return far;
    const inFlight = this.openingSecond.get(id);
    if (inFlight) return inFlight;
    const p = this.doOpenSecond(id, fresh, move !== undefined).finally(() => this.openingSecond.delete(id));
    this.openingSecond.set(id, p);
    return p;
  }

  private async doOpenSecond(id: string, fresh: { command: string; prompt: string } | undefined, byMove: boolean): Promise<Robot> {
    // a second window still closing is not one to open beside
    await this.ending.get(secondName(id));
    const c = this.robot(id);
    if (c.second?.tmux) return c;
    const cwd = c.second ? this.reviveCwd(c, 2) : c.cwd;
    const island = this.deps.store.state.islands[c.islandId];
    const unprompted = c.second ? unsaved(c.second) : undefined;
    if (unprompted !== undefined) fresh ??= { command: unprompted, prompt: '' };
    const revive = fresh || !c.second?.revive ? '' : resumeHere(c.second.revive.command, c.second.agent?.kind === 'codex' && !!this.goneFolder(c.second));
    const launch = withAddDirs(withoutV1Flags(fresh?.command ?? revive), [...(island?.context ?? []), ...c.context], this.deps.config.svallPermissions);
    const command = fresh ? this.launchLine(secondName(id), launch, fresh.prompt) : withStandalone(launch);
    const w = await this.deps.tmux.newWindow(secondName(id), cwd, this.robotEnv(id, { SVALL_TERM: '2' }), this.robotKeys());
    if (!this.deps.store.state.robots[id]) {
      await this.deps.tmux.killWindow(w.windowId);
      throw new NotFound(`no robot ${id}`);
    }
    const resuming = fresh ? undefined : resumeOf(c.second, byMove, id, 2);
    this.deps.store.update((d) => {
      const cur = d.robots[id];
      const second = { unread: false, ...cur.second, cwd, tmux: { windowId: w.windowId, paneId: w.paneId } };
      delete second.revive;
      delete second.resumeError;
      if (fresh) delete second.agent;
      else if (resuming && !second.agent) second.agent = structuredClone(c.second?.agent);
      // a resumed session keeps its old agent record; its stale status must not answer the next wait.
      if (second.agent) { settle(second.agent, 'idle'); second.unread = false; }
      cur.second = second;
    });
    try {
      if (resuming && command) this.resuming.set(secondName(id), resuming); else this.resuming.delete(secondName(id));
      if (command) await this.deps.tmux.sendLine(w.paneId, command, true);
    } catch (e) {
      // as a revive's: the window goes, and a failed resume and its session stay, for a fresh start to retry
      this.resuming.delete(secondName(id));
      this.deps.store.update((d) => {
        const second = d.robots[id]?.second;
        if (second?.tmux?.windowId !== w.windowId) return;
        delete second.tmux;
        if (c.second?.revive) second.revive = c.second.revive;
        if (c.second?.resumeError) second.resumeError = c.second.resumeError;
        if (c.second?.agent && !second.agent) second.agent = c.second.agent;
      });
      await this.closeFailed(secondName(id), w.windowId, `open ${secondName(id)}`);
      throw e;
    }
    return this.robot(id);
  }

  // only the terminal the viewer is looking at: a surface that cannot show the second one must not clear it
  markSeen(id: string, term?: 2): Robot {
    this.local(id);
    if (term !== 2) {
      const now = Date.now();
      this.seen.set(id, now);
      this.looked.set(id, now);
    }
    this.deps.store.update((d) => {
      if (term === 2) {
        const second = d.robots[id].second;
        if (second) d.robots[id].second = markSeenPure(second);
        return;
      }
      d.robots[id] = markSeenPure(d.robots[id]);
    });
    return this.robot(id);
  }

  openTab(id: string, url: string, tab?: string): BrowserTab {
    return openTab(this.deps.store, this.robot(id), url, tab);
  }

  closeTab(id: string, tab: string): void {
    closeTab(this.deps.store, this.robot(id), tab);
  }

  activateTab(id: string, tab: string): void {
    activateTab(this.deps.store, this.robot(id), tab);
  }

  updateTab(id: string, tab: string, patch: { url?: string; title?: string }): void {
    updateTab(this.deps.store, this.robot(id), tab, patch);
  }

  // `sent` hears whether a held text went in, here; a worker's tells nobody
  run(id: string, text: string, enter: boolean, term?: 2, sent?: (ok: boolean) => void, agentOnly?: boolean): Promise<Delivery> {
    this.still(id);
    return this.deps.remote?.forward(id, 'robot.run', { id, text, enter, term, ...(agentOnly && { agentOnly }) })?.then((r) => r.delivery)
      ?? this.prompts.run(id, text, enter, term, sent, agentOnly);
  }

  // The home allocates numbers even for a robot on a worker. Retrying a save while the
  // question is open returns its number without changing its timestamp or the user's reply.
  addAsk(id: string, label: string, text: string): number {
    const asks = this.robot(id).asks;
    const existing = asks?.open.find((q) => q.label === label && q.text === text);
    if (existing) return existing.n;
    // the state goes whole to every worker, over a link that refuses one past its limit
    if ((asks?.open.length ?? 0) >= OPEN_ASKS_MAX) throw new Blocked(`${this.robot(id).name} already has ${OPEN_ASKS_MAX} open asks, the most a robot may have; ask the user in chat`);
    const n = asks?.next ?? 1;
    this.deps.store.update((d) => {
      const a = d.robots[id].asks ??= { next: 1, open: [] };
      a.open.push({ n, label, text, at: Date.now() });
      a.next = n + 1;
    });
    return n;
  }

  resolveAsk(id: string, n: number): boolean {
    const ask = this.robot(id).asks?.open.find((q) => q.n === n);
    if (!ask) return false;
    this.deps.store.update((d) => {
      const a = d.robots[id].asks!;
      a.open = a.open.filter((q) => q.n !== n);
      a.settled = [...(a.settled ?? []), { n, label: ask.label, at: ask.at }].slice(-SETTLED_ASKS_MAX);
    });
    return true;
  }

  /** Types the user's message on robot `id`'s open asks into its prompt, under their numbers and labels; refused with none
   *  open, with one not yet gone in, or with no agent to take it. */
  async sendAsks(id: string, text: string): Promise<Delivery> {
    const c = this.robot(id);
    if (!c.asks?.open.length) throw new Invalid(`${c.name} has no open asks`);
    if (c.asks.sent?.delivery === 'queued' || this.sendingAsks.has(id)) throw new Invalid(`your last message to ${c.name} has not gone in yet; take it back or wait for it`);
    if (!c.agent && !isAgentCommand(c.revive?.command ?? '')) throw new Invalid(`${c.name} runs no agent to take it`);
    const labels = c.asks.open.map(({ n, label }) => ({ n, label }));
    const at = Date.now();
    const error = `${c.name}'s terminal or agent went before it went in`;
    const settled = (ok: boolean): Pick<NonNullable<Asks['sent']>, 'delivery' | 'deliveredAt' | 'error'> =>
      (ok ? { delivery: 'delivered', deliveredAt: Date.now() } : { delivery: 'failed', error });
    let went: boolean | undefined;
    let delivery: Delivery;
    this.sendingAsks.add(id);
    try {
      delivery = await this.run(id, askMessage(labels, text), true, undefined, (ok) => {
        went = ok;
        this.deps.store.update((d) => {
          const s = Object.hasOwn(d.robots, id) ? d.robots[id].asks?.sent : undefined;
          if (s?.at === at) Object.assign(s, settled(ok));
        });
      }, true);
    } finally {
      this.sendingAsks.delete(id);
    }
    this.deps.store.update((d) => {
      const asks = Object.hasOwn(d.robots, id) ? d.robots[id].asks : undefined;
      if (!asks) return;
      // a held text can go in, or be dropped, before the send has answered
      asks.sent = {
        text, labels, at, ...(c.tmux && { paneId: c.tmux.paneId }), ...(c.agent && { sessionId: c.agent.sessionId }),
        ...(c.agent?.lastPrompt && { lastPromptId: c.agent.lastPrompt.id }),
        ...(went !== undefined ? settled(went) : delivery === 'delivered' ? settled(true) : { delivery }),
      };
      delete asks.settled;
    });
    return delivery;
  }

  /** Takes back the user's message on robot `id`'s asks while it waits to go in here, and answers its text. */
  async unsendAsks(id: string): Promise<string> {
    const c = this.robot(id);
    const s = c.asks?.sent;
    if (s?.delivery !== 'queued') throw new Invalid(`${c.name} holds no message of yours on its asks to take back`);
    if (this.deps.remote?.placedAt(id)) throw new Invalid(`${c.name}'s machine holds your message; it goes in when its prompt line frees`);
    const held = await this.prompts.unhold(id, askMessage(s.labels, s.text));
    const now = this.robot(id).asks?.sent;
    // still queued with nothing held, it went with a restart and is taken back
    if (!held && (now?.at !== s.at || now.delivery !== 'queued')) {
      throw new Invalid(`your message to ${c.name} ${now?.at === s.at && now.delivery === 'delivered' ? 'has gone in' : 'did not go in and is no longer held'}`);
    }
    this.deps.store.update((d) => { const a = Object.hasOwn(d.robots, id) ? d.robots[id].asks : undefined; if (a?.sent?.at === s.at) delete a.sent; });
    return s.text;
  }

  /** Drops the named open asks; their numbers are not used again. */
  dismissAsks(id: string, numbers: number[]): void {
    const dismiss = new Set(numbers);
    if (!this.robot(id).asks?.open.some((q) => dismiss.has(q.n))) return;
    this.deps.store.update((d) => {
      const asks = d.robots[id].asks!;
      asks.open = asks.open.filter((q) => !dismiss.has(q.n));
    });
  }

  /** Drops robot `id`'s open and settled asks and the message on them, taking it back while it waits to go in here, and
   *  answers its text then; one another machine holds may go in still. Their numbers are not used again. */
  async clearAsks(id: string): Promise<string | undefined> {
    const queued = this.robot(id).asks?.sent?.delivery === 'queued';
    const text = queued && !this.deps.remote?.placedAt(id) ? await this.unsendAsks(id).catch(() => undefined) : undefined;
    this.deps.store.update((d) => {
      const a = Object.hasOwn(d.robots, id) ? d.robots[id].asks : undefined;
      if (a) d.robots[id].asks = { next: a.next, open: [], ...(a.lifted && { lifted: a.lifted }) };
    });
    return text;
  }

  /** `text` as robot `from`'s message to robot `id`, for `run` to type; refused to itself. */
  message(id: string, from: string, text: string): string {
    if (from === id) throw new Invalid('a robot cannot message itself');
    return robotMessage(this.robot(from), text);
  }

  /** Robot `from`'s message to robot `id`, held for the user once `id` has taken RELAY_LIMIT since their last prompt;
   *  `report`, `from` is owed a report on it. */
  async send(id: string, from: string, text: string, report?: boolean): Promise<SendDelivery> {
    const message = this.message(id, from, text);
    const head = says(text);
    // a working agent takes a message into its turn, Claude Code and Codex under that turn's id, so the prompt before it marks
    // nothing then
    const before = this.robot(id).agent;
    const after = before?.status === 'working' ? undefined : before?.lastPrompt?.id;
    const ours = (r: Robot['report']) => r?.to === from && !r.prompt && r.says === head;
    // the report is taken before the message goes in, so a second sender meanwhile is refused; a message dropped before it
    // went in, or refused, leaves nothing to report on
    const unowe = () => this.deps.store.update((d) => { if (ours(d.robots[id]?.report)) delete d.robots[id].report; });
    let waits = false;
    this.deps.store.update((d) => {
      const c = this.robot(id) && d.robots[id];
      const owed = c.report && (c.report.to !== from || c.report.prompt) && Object.hasOwn(d.robots, c.report.to) ? d.robots[c.report.to] : undefined;
      if (report && owed) throw new Invalid(`${c.name} owes ${owed.id === from ? 'you' : owed.name} a report; send without --report, or once it is done`);
      if (report) c.report = { to: from, tagged: true, sender: robotSender(message), says: head, ...(after && { after }) };
      if (!holdRelayed(c) && !c.handover) return;
      const held = (c.inbox ?? []).filter((m) => robotSender(m.text));
      const bytes = Buffer.byteLength(message);
      if (bytes > HELD_BYTES) throw new ApiError('too_large', `the message is too large to hold for the user: ${bytes} bytes, and ${c.name} holds at most ${HELD_BYTES}`);
      if (held.length >= HELD_MAX || held.reduce((n, m) => n + Buffer.byteLength(m.text), bytes) > HELD_BYTES) {
        throw new Blocked(`${c.name} already holds ${held.length} robot messages for the user, the most it holds`);
      }
      waits = true;
      (c.inbox ??= []).push({ from, text: message });
    });
    if (waits) return this.robot(id).relayed?.held ? 'held' : 'queued';
    const here = !this.deps.remote?.placedAt(id);
    let delivery: Delivery;
    try {
      // A worker on an older release may not recognize a name-only header. Still require an agent.
      delivery = await this.run(id, message, true, undefined, (ok) => {
        if (!ok && report) unowe();
        else this.deps.store.update((d) => { const r = d.robots[id]?.report; if (r?.queued && r.says === head) delete r.queued; });
      }, true);
    } catch (e) {
      if (report) unowe();
      throw e;
    }
    this.deps.store.update((d) => {
      const c = Object.hasOwn(d.robots, id) ? d.robots[id] : undefined;
      if (!c) return;
      countRelayed(c);
      // held here in memory, which a restart loses
      if (report && delivery === 'queued' && here && ours(c.report)) c.report!.queued = true;
    });
    return delivery;
  }

  /** Types svalld's line, or a robot message held for the user, into robot `id`; `retry` when the terminal or session it
   *  waited for went first. A worker holding it counts it sent. */
  async notify(id: string, text: string): Promise<'sent' | 'retry'> {
    // kept for the next start, which a revive now would refuse
    if (this.stopped) throw new ApiError('stopping', 'the fleet is stopping');
    this.still(id);
    const far = this.deps.remote?.forward(id, 'robot.run', { id, text, enter: true, agentOnly: true });
    if (far) { await far; return 'sent'; }
    return new Promise((resolve, reject) => {
      this.prompts.run(id, text, true, undefined, (ok) => resolve(ok ? 'sent' : 'retry'), true)
        .then((d) => { if (d === 'delivered') resolve('sent'); }, reject);
    });
  }

  answerPrompt(id: string, answer: 'approve' | 'deny', promptId?: string): Promise<void> {
    // the question robot messages held for the user ask is svalld's own: carry on lets them in afresh; deny drops them, tells
    // their senders and holds the next
    const held = this.robot(id).relayed?.held;
    if (held && (promptId === undefined || promptId === held)) {
      // the home holds them
      if (this.deps.remote?.onWorker) return Promise.reject(new ApiError('not_reachable', `robot messages wait on ${this.deps.remote.homeWord}; answer there`));
      // past the archive's cut, an answer is undone on the new home, which asks again
      if (this.held) return Promise.reject(new ApiError('frozen', 'the fleet is moving; answer once it has'));
      this.deps.store.update((d) => {
        const c = d.robots[id];
        if (answer === 'approve') { delete c.relayed; return; }
        dropInbox(d, c, (x) => this.runsHere(x), this.deps.log, true);
      });
      return Promise.resolve();
    }
    return this.deps.remote?.forward(id, 'robot.answer', { id, answer, promptId })?.then(() => {}) ?? this.prompts.answer(id, answer, promptId);
  }

  typedAnswer(id: string, data: Buffer, asked: string | undefined): void {
    this.prompts.typed(id, data, asked);
  }

  async readScreen(id: string, lines: number, term?: 2): Promise<string> {
    const far = this.deps.remote?.forward(id, 'robot.read', { id, source: 'screen', lines, term });
    if (far) return (await far).text;
    return (await this.deps.tmux.capture(this.terminal(id, term).tmux.paneId, lines)).toString('utf8');
  }

  async readPage(p: ParsedParams<'robot.transcript'>, signal?: AbortSignal) {
    const robot = this.robot(p.id);
    const select = (r: Robot) => {
      if (p.view !== 'page' || !p.previous) return p.term === 2 ? r.second?.agent : r.agent;
      if (p.term || p.archive) throw new Invalid('Previous sessions can only be read from the main terminal.');
      const old = [r.checkpoint, ...(r.history ?? [])].find(a => a?.sessionId === p.previous);
      if (!old) throw new Invalid('No such handover session on this robot.');
      if (old.machine !== r.machine) throw new Invalid('That transcript is on the previous machine. See handover --history for its path.');
      return old;
    };
    const agent = select(robot);
    if (!agent) throw new Invalid(`${robot.name} has no agent${p.term === 2 ? ' in its second terminal' : ''}`);
    const result = await readTranscriptPage(agent, this.deps.paths.tasks, p, signal);
    const current = this.robot(p.id);
    if (current.machine !== robot.machine || select(current)?.sessionId !== agent.sessionId)
      throw new Invalid('robot session changed, read again');
    return result;
  }

  readTranscript(id: string, turns: number, term?: 2): string {
    const c = this.robot(id);
    const agent = term === 2 ? c.second?.agent : c.agent;
    if (!agent) throw new Invalid(`${c.name} has no agent${term === 2 ? ' in its second terminal' : ''}`);
    if (!agent.transcriptPath) return '';
    return condenseTurns(agent.kind, expandTranscript(readTail(agent.transcriptPath, TRANSCRIPT_TAIL), this.deps.paths.tasks), turns);
  }

  /** What the agent said last, in full, or why its turn has nothing to show. */
  readLast(id: string, term?: 2): string {
    const c = this.robot(id);
    const agent = term === 2 ? c.second?.agent : c.agent;
    if (!agent) throw new Invalid(`${c.name} has no agent${term === 2 ? ' in its second terminal' : ''}`);
    // what a turn under way says is said on its way, not its answer
    if (agent.status === 'working' && !agent.background) return `[${c.name} is still working]`;
    if (agent.status === 'blocked') return `[${c.name} is waiting on an answer${agent.prompt ? `: ${agent.prompt}` : ''}]`;
    // StopFailure leaves the API error that ended the turn in prompt; what the turn said before it was said on its way
    if (agent.prompt) return `[its last turn ended on an error: ${agent.prompt}]`;
    const said = agent.transcriptPath ? lastMessage(agent.kind, readTail(agent.transcriptPath, TRANSCRIPT_TAIL)) : undefined;
    return said ?? '[no final message: its last turn was interrupted or ended after a tool call, or it has not had one]';
  }

  readPrompts(id: string, limit: number): string[] {
    const c = this.robot(id);
    if (!c.agent) return [];
    const text = c.agent.transcriptPath ? expandTranscript(readTail(c.agent.transcriptPath, TRANSCRIPT_TAIL), this.deps.paths.tasks) : '';
    return userPrompts(c.agent.kind, text, limit, c.agent.lastPrompt);
  }

  waitFor(id: string, until: AgentStatus[], timeoutMs: number, signal?: AbortSignal, term?: 2): Promise<WaitResult> {
    return this.deps.remote?.forward(id, 'robot.wait', { id, until, timeoutMs, term }, signal)?.then((r) => r.status) ?? this.prompts.waitFor(id, until, timeoutMs, signal, term);
  }

  /** Hears each session that starts in a terminal, once its SessionStart has landed there. */
  onSessionStart(fn: (robotId: string, term: 2 | undefined, sessionId: string) => void): () => void {
    this.on('session-start', fn);
    return () => { this.off('session-start', fn); };
  }

  async onSocketEvent(e: SocketEvent): Promise<string | undefined> {
    // a placed robot's agents belong to its machine
    const target = this.deps.store.state.robots[('hook' in e ? e.hook : e.status).robotId];
    if (target && !this.runsHere(target)) return undefined;
    const reply = await this.agentEvents.apply(e);
    if ('hook' in e && target && e.hook.name !== 'Context') this.emit('hook', e.hook.robotId, e.hook.name);
    if ('hook' in e && e.hook.name === 'SessionStart') {
      const { robotId, term, sessionId, pid } = e.hook;
      this.resuming.delete(term === 2 ? secondName(robotId) : robotId);
      const c = this.deps.store.state.robots[robotId];
      if (sessionId && (term === 2 ? c?.second : c)?.agent?.sessionId === sessionId) this.emit('session-start', robotId, term, sessionId);
      // only a start the robot took: one dropped as a server's or a nested run's reads nothing
      if (pid && (term === 2 ? c?.second : c)?.agent?.pid === pid) this.track(this.rememberFlags(robotId, term, pid), `flags ${robotId}`);
    }
    return reply;
  }

  // the flags a quit resumes the agent with when ps fails it, read while the process that started the session is known
  private async rememberFlags(id: string, term: 2 | undefined, pid: number): Promise<void> {
    const procs = await this.sleep.processes().catch((e) => { this.deps.log.error(`flags ${id}: ${String(e)}`); return undefined; });
    if (!procs || this.stopped) return;
    this.deps.store.update((d) => {
      const t = term === 2 ? d.robots[id]?.second : d.robots[id];
      if (t?.agent?.pid === pid) rememberFlags(t, procs);
    });
  }
}
