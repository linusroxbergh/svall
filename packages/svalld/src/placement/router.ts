import os from 'node:os';
import { z } from 'zod';
import { AGENT_LABEL, AGENT_UPDATE, AGENT_UPDATE_MS, AgentKind, ApiError, Column, ContextItem, farRootOf, methods, serverWait, MachineId, type MethodName, type Params, type ParsedParams, type ResourceSource, type Result, type Robot } from '@svall/protocol';
import { available } from '../archive.js';
import { loseSecond, markDormant } from '../dormancy.js';
import type { Fleet } from '../fleet.js';
import type { HomeLinks } from '../link/home.js';
import type { HomeConnection } from '../link/worker.js';
import { hooklessGit } from '../links/git.js';
import { readsDisk, settleItems } from '../context/items.js';
import type { Logger } from '../log.js';
import { cliRunner } from '../sessions/registry.js';
import type { CliRun } from '../sessions/types.js';
import { FarPass, type Only } from '../scribe/scribe.js';
import { awaits, type Store } from '../store.js';
import type { TerminalHub } from '../terminals.js';
import { applyReport, type Inventory } from '../worker/snapshot.js';
import { startFolders } from '../workspace/clones.js';
import type { Workspace } from '../workspace/workspace.js';
import { probeRepo, RepoProbeParams } from './checks.js';
import type { FarViewers } from './far-viewers.js';
import { sharedBranch, withLine, type Replay } from './replay.js';

// a call over the link waits as a client's call to the daemon does: the call's own wait, and 30 s beside it
const callMs = (method: MethodName, params: unknown): number => 30_000 + serverWait(method, params);
const SCRIBE_MS = 10 * 60_000;
const ISLAND_MS = 10_000;
const ScribeRun = z.object({ id: z.string(), only: z.enum(['names', 'columns']).optional(), columns: z.array(Column).optional(), sweep: z.literal(true).optional() });

type Options = {
  store: Store;
  me: MachineId;
  log: Logger;
  /** On the home: its links to the workers. */
  links?: Pick<HomeLinks, 'call'>;
  /** On a worker: the home worker.json names, the link to it, and what its sentences call it. */
  home?: { id: MachineId; connection: Pick<HomeConnection, 'call' | 'connected'>; word: () => string };
  /** On the home: the robots each worker's replay started, and the user folder a worker's paths are compared in. */
  replay?: Pick<Replay, 'created'>;
  homedir?: string;
};

/** Which machine answers a call about a robot: the one it runs on. */
export class Router {
  constructor(private o: Options) {}

  /** Whether this daemon serves its home's fleet as a worker. */
  get onWorker(): boolean {
    return this.o.home !== undefined;
  }

  get me(): MachineId {
    return this.o.me;
  }

  /** On a worker, the home it serves. */
  get homeId(): MachineId | undefined {
    return this.o.home?.id;
  }

  /** On a worker, what its sentences call its home. */
  get homeWord(): string | undefined {
    return this.o.home?.word();
  }

  /** On a worker, whether its home is linked; the home is its own. */
  get homeConnected(): boolean {
    return this.o.home?.connection.connected() ?? true;
  }

  /** Whether a robot runs on this machine; one that names none runs on the home. */
  runsHere(c: Pick<Robot, 'machine'>): boolean {
    return (c.machine ?? this.o.home?.id ?? this.o.me) === this.o.me;
  }

  /** The machine a robot runs on, when that is another one. */
  placedAt(robotId: string): MachineId | undefined {
    const { robots } = this.o.store.state;
    if (!Object.hasOwn(robots, robotId) || this.runsHere(robots[robotId])) return undefined;
    return robots[robotId].machine ?? this.o.home?.id;
  }

  /** On the home, a placed robot's context items settled on the machine it runs on, whose files its paths name; undefined for a robot here, or items that name no new path. */
  async settleContext(robotId: string, items: ContextItem[], current: ContextItem[]): Promise<ContextItem[] | undefined> {
    const at = this.placedAt(robotId);
    if (!at || !this.o.links || !readsDisk(items, current)) return undefined;
    const name = this.o.store.state.machines?.[at]?.name ?? at;
    const raw = await this.o.links.call(at, 'context.settle', { items, current }, { timeoutMs: callMs('robot.update', {}) }).catch((e: Error) => {
      if (e instanceof ApiError && e.code === 'unknown_method') throw new ApiError('invalid', `${name} runs a release that cannot look for its robots' files; upgrade it under Machines`);
      throw e;
    });
    const settled = z.array(ContextItem).length(items.length).safeParse(raw);
    if (!settled.success) throw new ApiError('internal', `${name} answered with a context Svall's background service cannot read`);
    return settled.data;
  }

  /** The machine a workspace id's folder is on, when that is another one: a placed robot's, or the worker a clone's root id names. */
  rootPlacedAt(id: string): MachineId | undefined {
    if (!id.startsWith('r:')) return this.placedAt(id);
    const far = farRootOf(id);
    return far && far.machine !== this.o.me ? far.machine : undefined;
  }

  /** The answer of the machine a workspace id's folder is on to a call about it, a clone named by its path there; undefined for a folder here. */
  forwardRoot<M extends MethodName>(id: string, method: M, params: Params<M>, signal?: AbortSignal): Promise<Result<M>> | undefined {
    const at = this.rootPlacedAt(id);
    if (!at || !this.o.links) return undefined;
    const far = farRootOf(id);
    return this.o.links.call<Result<M>>(at, method, far ? { ...params, id: `r:${far.root}` } : params, { timeoutMs: callMs(method, params), signal });
  }

  /** On the home, the user folder a worker's paths are named from here. */
  get homedir(): string | undefined {
    return this.o.homedir;
  }

  /** The answer of the machine a robot runs on to a call about it; undefined for a robot here. */
  forward<M extends MethodName>(robotId: string, method: M, params: Params<M>, signal?: AbortSignal): Promise<Result<M>> | undefined {
    const at = this.placedAt(robotId);
    if (!at) return undefined;
    // a worker is linked to its home alone, which sends the call on
    if (!this.o.links) return this.toHome(method, params, signal) as Promise<Result<M>>;
    return this.o.links.call<Result<M>>(at, method, params, { timeoutMs: callMs(method, params), signal });
  }

  // An archived robot has no active placement to route by. Only the home supplies this saved path.
  async archiveAvailable(machine: MachineId, file: string): Promise<boolean> {
    return (await this.o.links?.call(machine, 'archive.available', { file })) === true;
  }

  /** On the home: the notes and task files a deleted archived robot left on its machine go too, if that is up. */
  async forgetArchived(machine: MachineId, id: string): Promise<void> {
    await this.o.links?.call(machine, 'archive.forget', { id }).catch((e: Error) => this.o.log.error(`forget ${id}: ${e.message}`));
  }

  /** On the home: the scribe's pass over a placed robot's transcript, made on its machine; undefined when that machine made none. */
  async scribe(id: string, only?: Only, columns?: Column[], sweep?: true): Promise<FarPass | undefined> {
    const at = this.placedAt(id);
    if (!at || !this.o.links) return undefined;
    const raw = await this.o.links.call(at, 'scribe.run', { id, only, columns, sweep }, { timeoutMs: SCRIBE_MS }).catch((e: unknown) => {
      const cause = e instanceof ApiError ? e.data?.cause : undefined;
      throw typeof cause === 'string' ? new Error((e as ApiError).message, { cause }) : e;
    });
    // a pass skipped there, and an answer this Mac cannot read, wait for the robot's next turn
    const r = FarPass.safeParse(raw);
    return r.success ? r.data : undefined;
  }

  /** A worker's call to its home, refused while the home cannot be reached. */
  async toHome(method: MethodName, params: unknown, signal?: AbortSignal): Promise<unknown> {
    const { home } = this.o;
    if (!home) throw new Error(`${method}: this daemon is the home`);
    try {
      return await home.connection.call(method, params, { timeoutMs: callMs(method, params), signal });
    } catch (e) {
      throw e instanceof ApiError && e.code === 'not_reachable' && !home.connection.connected() ? this.unreachable(home.word()) : e;
    }
  }

  /**
   * Takes a worker's inventory on the home: its reports, a note on each robot the replay before it started that shares a branch
   * of its repository, a dormant record for each robot placed there it no longer holds, and a forget for each the home closed.
   */
  async reconcileWorker(inv: Inventory, machine: MachineId): Promise<void> {
    const { links } = this.o;
    if (!links) throw new Error(`${machine}: only the home reconciles a worker`);
    for (const r of inv.robots) applyReport(this.o.store, r, machine);
    // by the repo each robot's report brings
    const shared = new Map<string, string>();
    for (const id of this.o.replay?.created(machine) ?? []) {
      const line = sharedBranch(this.o.store.state, id, this.o.homedir);
      if (line) shared.set(id, line);
    }
    if (shared.size) this.o.store.update((d) => { for (const [id, line] of shared) d.robots[id].note = withLine(d.robots[id].note, line); });
    const held = new Set(inv.robots.map((r) => r.robotId));
    const name = this.o.store.state.machines?.[machine]?.name ?? machine;
    const note = `${name} no longer has this robot's window`;
    this.o.store.update((d) => {
      for (const c of Object.values(d.robots)) {
        if (c.machine !== machine || held.has(c.id)) continue;
        // one already dormant keeps the revive it was given
        if (c.tmux || !c.revive) markDormant(c);
        if (c.second?.tmux) loseSecond(c);
        if (!c.note.includes(note)) c.note = c.note ? `${c.note}\n${note}` : note;
      }
    });
    const closed = inv.robots.filter((r) => !Object.hasOwn(this.o.store.state.robots, r.robotId) && !this.o.store.state.archived?.[r.robotId]);
    await Promise.all(closed.map(({ robotId: id }) => links.call(machine, 'robot.forget', { id })
      .catch((e: Error) => this.o.log.error(`${name}: ${id} was closed here and not forgotten there: ${e.message}`))));
  }

  // the name the home's registry gives this worker, which its snapshot carries
  private unreachable(home: string): ApiError {
    const name = this.o.store.state.machines?.[this.o.me]?.name ?? os.hostname().split('.')[0];
    return new ApiError('not_reachable', unreachableLine(name, home));
  }
}

// a Mac that dials its workers sleeps; a home a worker dials by name is a server, which does not
export const unreachableLine = (worker: string, home: string) => (home === 'this Mac' ? `${worker} cannot reach ${home} right now; try again when it is awake` : `${home} is not reachable`);

type Handlers = Record<string, (params: unknown) => Promise<unknown>>;

/** Ends a robot placed here, its windows and what it started; its worktree stays, locked, for the session it may yet resume. */
export async function forgetRobot(o: { fleet: Fleet; store: Store; me: MachineId; log: Logger }, id: string): Promise<void> {
  const c = o.store.state.robots[id];
  if (!Object.hasOwn(o.store.state.robots, id) || c.machine !== o.me) return;
  await o.fleet.closeRobot(id, true);
  if (c.repo?.isWorktree) {
    const r = await hooklessGit(['worktree', 'lock', '--reason', `closed robot ${id}`, c.repo.root], c.repo.mainRoot);
    if (r.code !== 0) o.log.error(`${id}: ${c.repo.root} was not locked: ${r.stderr.trim()}`);
  }
}

// an agent's update under way here, which a second ask for it waits on rather than running it again
const updating = new Map<AgentKind, Promise<void>>();

/** Runs each agent's own update here, one after another; the first that fails says why. */
export async function updateAgents(kinds: AgentKind[], run: CliRun = cliRunner(process.env, AGENT_UPDATE_MS)): Promise<void> {
  for (const kind of kinds) {
    const going = updating.get(kind) ?? updateAgent(kind, run).finally(() => updating.delete(kind));
    updating.set(kind, going);
    await going;
  }
}

async function updateAgent(kind: AgentKind, run: CliRun): Promise<void> {
  const [bin, ...args] = AGENT_UPDATE[kind].split(' ');
  const r = await run(bin, args);
  const said = (r.stderr.trim() || r.stdout.trim()).split('\n').at(-1);
  if (r.code !== 0) throw new ApiError('internal', `${AGENT_LABEL[kind]} did not update`, { raw: `${AGENT_UPDATE[kind]} exited ${r.code}${said ? `: ${said}` : ''}` });
}

const FarViewer = z.object({ key: z.string(), kind: z.enum(['app', 'phone']) });
const FarOpen = methods['term.open'].params.extend({ viewer: FarViewer });
const FarResize = methods['term.resize'].params.extend({ viewer: z.string() });
const FarClose = z.object({ id: z.string(), viewer: z.string() });
const AgentsUpdate = z.object({ kinds: z.array(AgentKind).min(1) });
const Clones = z.object({ islandId: z.string().optional(), beside: z.string().optional(), offers: z.array(z.object({ path: z.string(), remote: z.string().optional(), from: MachineId })).optional() });

/**
 * What a worker answers the home's calls about its robots with: each runs here, and what it changes goes home as any change
 * does. A home viewer's terminal here is one of `viewers`.
 */
export function workerCalls(o: {
  fleet: Fleet; store: Store; me: MachineId; log: Logger; terminals: Pick<TerminalHub, 'attach' | 'open' | 'input' | 'resize' | 'close'>; viewers: FarViewers; cli?: CliRun;
  /** A path that is not the fleet's to open, as Files refuses it. */
  refuses?: (abs: string) => boolean;
}): Handlers {
  const { fleet, terminals, viewers } = o;
  const creating = new Set<string>();
  const reservation = z.object({ id: z.string().regex(/^c_[a-z0-9]{6}$/) });
  const on = <M extends MethodName>(method: M, run: (p: ParsedParams<M>) => Promise<Result<M>>) => async (raw: unknown) => {
    const p = methods[method].params.safeParse(raw);
    if (!p.success) throw new ApiError('invalid_params', z.prettifyError(p.error));
    return run(p.data as ParsedParams<M>);
  };
  const forget = async (raw: unknown) => {
    await forgetRobot(o, z.object({ id: z.string() }).parse(raw).id);
    return {};
  };
  return {
    'archive.forget': async (raw) => { fleet.forgetArchived(z.object({ id: z.string() }).parse(raw).id); return {}; },
    'archive.available': async (raw) => available(z.object({ file: z.string() }).parse(raw).file),
    'robot.run': on('robot.run', async (p) => ({ delivery: await fleet.run(p.id, p.text, p.enter, p.term, undefined, p.agentOnly) })),
    'robot.read': on('robot.read', async (p) => ({ text: p.source === 'screen' ? await fleet.readScreen(p.id, p.lines, p.term) : p.source === 'last' ? fleet.readLast(p.id, p.term) : fleet.readTranscript(p.id, p.lines, p.term) })),
    'robot.wait': on('robot.wait', async (p) => ({ status: await fleet.waitFor(p.id, p.until, p.timeoutMs, undefined, p.term) })),
    'robot.revive': on('robot.revive', (p) => fleet.reviveRobot(p.id)),
    'robot.handover': on('robot.handover', async (p) => {
      if (o.store.state.robots[p.id]?.machine !== o.me) throw new ApiError('not_found', 'robot is not on this machine');
      return fleet.handover(p);
    }),
    'robot.fresh': on('robot.fresh', (p) => fleet.startFresh(p.id, p.term)),
    'robot.second': on('robot.second', (p) => fleet.openSecond(p.id)),
    'robot.sleep': on('robot.sleep', async (p) => { await fleet.sleepRobot(p.id, p.archiving); return {}; }),
    'robot.seen': on('robot.seen', async (p) => fleet.markSeen(p.id, p.term)),
    'robot.transcript': on('robot.transcript', async (p) => {
      const robot = o.store.state.robots[p.id];
      if (!robot || robot.machine !== o.me) throw new ApiError('not_found', 'robot is not on this machine');
      return fleet.readPage(p);
    }),
    'robot.prompts': on('robot.prompts', async (p) => ({ prompts: fleet.readPrompts(p.id, p.limit) })),
    'robot.answer': on('robot.answer', async (p) => { await fleet.answerPrompt(p.id, p.answer, p.promptId); return {}; }),
    'term.attach': on('term.attach', (p) => terminals.attach(p.id, p.term)),
    'far.term.open': async (raw) => {
      const p = parse(FarOpen, raw);
      return { screen: await terminals.open(p.id, p.cols, p.rows, p.lines, viewers.get(p.viewer.key, p.viewer.kind)) };
    },
    'far.term.input': on('term.input', async (p) => { await terminals.input(p.id, Buffer.from(p.data, 'base64')); return {}; }),
    'far.term.resize': async (raw) => {
      const p = parse(FarResize, raw);
      const v = viewers.find(p.viewer);
      if (v) await terminals.resize(p.id, p.cols, p.rows, v);
      return {};
    },
    'far.term.close': async (raw) => {
      const p = parse(FarClose, raw);
      const v = viewers.find(p.viewer);
      if (v) terminals.close(p.id, v);
      return {};
    },
    // a robot the home starts here: it is this machine's from its first write, and goes home by the journal as one a pane starts does
    // Register before the first await: the next frame can already be a timeout probe.
    'robot.createDelegated': async (raw) => {
      const { id, params } = parse(reservation.extend({ params: methods['robot.create'].params }), raw);
      if (creating.has(id) || Object.hasOwn(o.store.state.robots, id) || Object.hasOwn(o.store.state.archived ?? {}, id)) {
        throw new ApiError('invalid', 'Robot id already in use.');
      }
      creating.add(id);
      try {
        await awaits(o.store, s => Object.hasOwn(s.islands, params.islandId), ISLAND_MS);
        return await fleet.createRobot(params, id);
      } finally { creating.delete(id); }
    },
    'robot.creationStatus': async (raw) => {
      const { id } = parse(reservation, raw);
      if (creating.has(id)) return 'pending';
      return Object.hasOwn(o.store.state.robots, id) || Object.hasOwn(o.store.state.archived ?? {}, id) ? 'created' : 'absent';
    },
    'robot.create': on('robot.create', async (p) => {
      // an island the home has just made comes with its next snapshot
      await awaits(o.store, (s) => Object.hasOwn(s.islands, p.islandId), ISLAND_MS);
      return fleet.createRobot(p);
    }),
    'workspace.clones': async (raw) => {
      const p = parse(Clones, raw);
      return { machine: o.me, ...await startFolders(o.store.state, (c) => c.machine === o.me, p) };
    },
    'robot.close': forget,
    'robot.forget': forget,
    // a robot's context paths name files on this machine, ~ included
    'context.settle': async (raw) => {
      const p = z.object({ items: z.array(ContextItem), current: z.array(ContextItem) }).safeParse(raw);
      if (!p.success) throw new ApiError('invalid_params', z.prettifyError(p.error));
      return settleItems(p.data.items, p.data.current, o.refuses);
    },
    'scribe.run': async (raw) => {
      const p = ScribeRun.safeParse(raw);
      if (!p.success) throw new ApiError('invalid_params', z.prettifyError(p.error));
      try {
        return (await fleet.scribeRead(p.data.id, p.data.only, p.data.columns, p.data.sweep)) ?? { skipped: true };
      } catch (e) {
        // the end of what a failed child printed goes home as its cause, which the scribe shows and keeps out of the log
        const { message, cause } = e as Error;
        throw typeof cause === 'string' ? new ApiError('internal', message, { cause: cause.slice(-500) }) : e;
      }
    },
    'repo.probe': async (raw) => {
      const p = RepoProbeParams.safeParse(raw);
      if (!p.success) throw new ApiError('invalid_params', z.prettifyError(p.error));
      return probeRepo(p.data, hooklessGit);
    },
    'agents.update': async (raw) => { await updateAgents(parse(AgentsUpdate, raw).kinds, o.cli); return {}; },
  };
}

const FarWatch = z.object({ id: z.string(), viewer: FarViewer });
const FarUnwatch = z.object({ id: z.string(), viewer: z.string() });
const FarGone = z.object({ viewer: z.string() });

/** What a worker answers the home's file views of its robots with, read from its own disk, and the watches the home's viewers keep there. */
export function fileCalls(o: { workspace: Workspace; viewers: FarViewers; terminals: Pick<TerminalHub, 'closeAll'>; resources: () => ResourceSource[] }): Handlers {
  const { workspace, viewers, terminals } = o;
  const on = <M extends MethodName>(method: M, run: (p: ParsedParams<M>) => Result<M> | Promise<Result<M>>) => async (raw: unknown) => run(parse(methods[method].params, raw) as ParsedParams<M>);
  return {
    'fs.list': on('fs.list', async (p) => ({ entries: await workspace.list(p.id, p.path) })),
    'fs.read': on('fs.read', (p) => workspace.read(p.id, p.path)),
    'repo.status': on('repo.status', (p) => workspace.status(p.id, p.base)),
    'repo.file': on('repo.file', (p) => workspace.file(p.id, p.path, p.base, p.from)),
    'resources.get': on('resources.get', () => ({ sources: o.resources() })),
    'far.repo.watch': async (raw) => {
      const p = parse(FarWatch, raw);
      workspace.watch(p.id, viewers.get(p.viewer.key, p.viewer.kind));
      return {};
    },
    'far.repo.unwatch': async (raw) => {
      const p = parse(FarUnwatch, raw);
      const v = viewers.find(p.viewer);
      if (v) workspace.unwatch(p.id, v);
      return {};
    },
    'far.viewer.gone': async (raw) => {
      const v = viewers.drop(parse(FarGone, raw).viewer);
      if (v) { workspace.unwatchAll(v); terminals.closeAll(v); }
      return {};
    },
  };
}

export function parse<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const p = schema.safeParse(raw);
  if (!p.success) throw new ApiError('invalid_params', z.prettifyError(p.error));
  return p.data;
}
