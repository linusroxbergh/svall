import fs from 'node:fs';
import os from 'node:os';
import { z, type ZodTypeAny } from 'zod';
import { ApiError, PROTOCOL_VERSION, STATE_SCHEMA_VERSION, methods, serverWait, type AppShow, type Limits, LimitsReport, type LoadMachine, type MachineId, type MachineRecord, type MethodName, type ParsedParams, type Request, type Response, type Result, type SetupRow, type SystemInfo } from '@svall/protocol';
import type { Fleet } from '../fleet.js';
import type { Fleets } from '../fleets.js';
import type { HomeFreeze } from '../fleet/home-freeze.js';
import { owedWhy, type WorkersOwed } from '../fleet/home-move.js';
import { gitVersion, hooklessGit } from '../links/git.js';
import type { HomeApi } from '../link/home-api.js';
import { askWorkers, type HomeLinks } from '../link/home.js';
import { inFull } from '../link/ssh.js';
import { homeWord } from '../machine.js';
import type { Mobile } from '../mobile.js';
import type { PushStore } from '../push/store.js';
import type { CodexPaths } from '../codex/install.js';
import { envValueFault } from '../env-file.js';
import { Invalid, errorFrame } from '../errors.js';
import type { ClaudePaths } from '../paths.js';
import { mergeSources } from '../resources/merge.js';
import { listsDeletable, rootHere, rootIdOf, scanResources } from '../resources/scan.js';
import { probeRepo, type RepoProbe } from '../placement/checks.js';
import type { RemoteWatches } from '../placement/far-viewers.js';
import type { Mirror } from '../placement/mirror.js';
import type { SetupCopy, WorkerSetup } from '../placement/mirror-copy.js';
import type { Placement } from '../placement/move.js';
import { PHONE_ITEM, type PhoneFallbacks } from '../placement/phone.js';
import { updateAgents, type Router } from '../placement/router.js';
import { releaseVersion } from '../release.js';
import type { Retro } from '../retro/service.js';
import { agentAdapters, type AgentProber } from '../sessions/registry.js';
import { awaits, type Store } from '../store.js';
import { elsewhere, type TerminalHub, type Viewer } from '../terminals.js';
import { mergeSpend, mergeUsage } from '../usage/merge.js';
import { localSpan, type FetchSpend } from '../usage/spend.js';
import type { FetchUsage } from '../usage/usage.js';
import { notHome, type WorkerMutations } from '../worker/mutations.js';
import type { Drops } from '../drops.js';
import { cloneOffers, startFolders, type Probe } from '../workspace/clones.js';
import type { fleetConfigFile } from '../workspace/fleet-config.js';
import { WorkspaceError } from '../workspace/errors.js';
import type { Workspace } from '../workspace/workspace.js';
import { classification } from './classify.js';

export type Ctx = { store: Store; fleet: Fleet; fleets: Fleets; systemInfo: () => Promise<SystemInfo>; diagnostics?: () => Promise<string>; terminals: TerminalHub; workspace: Workspace; usage: FetchUsage; spend?: FetchSpend; load: () => Promise<LoadMachine>; mobile: Mobile; push: PushStore; vapidPublicKey: string; viewer: Viewer; claude: ClaudePaths; codex?: CodexPaths; docs?: string; router?: Router; placement?: Placement; links?: Pick<HomeLinks, 'refresh' | 'call' | 'connectedWorkers' | 'for' | 'pushSnapshot' | 'forget'>; mirror?: Mirror; drops?: Drops; fleetFlag?: (machine: MachineId) => string; mutations?: WorkerMutations; remoteWatches?: RemoteWatches; retro?: Retro; apps?: AppWindows; signal?: AbortSignal;
  // the home's: each worker's phone link
  phone?: PhoneFallbacks;
  // on Linux: what this fleet may use of this machine
  limits?: { read(): Promise<LimitsReport>; set(limits: Limits): Promise<LimitsReport> };
  // the fleet's home, what this machine's registry says of each machine, and on a worker, how a window reaches its home
  fleetHome?: () => Result<'fleet.home'>; registered?: () => Map<string, MachineRecord>; homeApi?: Pick<HomeApi, 'answer'>;
  // this machine's registry as it reads now, throwing where it cannot be read, for what must not take an unread one for empty
  registry?: () => Map<string, MachineRecord>;
  // the home's: the one copy of a worker's agent setup it takes; a worker's: that setup, and what its first push from the home kept
  setupCopy?: SetupCopy; workerSetup?: WorkerSetup;
  // the home's
  fleetConfig?: ReturnType<typeof fleetConfigFile>;
  // a move of the home as this daemon holds it, and what its check asks both machines
  workersOwed?: () => WorkersOwed['workers']; rejoinsAgain?: () => void; freeze?: HomeFreeze; homeChecks?: (to: MachineId) => Promise<Result<'fleet.homeCheck'>>; homeWaits?: () => Result<'fleet.homeMove'> };
// the app windows on this fleet, each told what to show; show answers how many were
export type AppWindows = { show(p: AppShow): number };

// how long New robot waits on a machine to name an island repo's remote
const PROBE_MS = 5_000;
// how long the home waits on a worker to list its folders, and on a robot a worker made to come home by its journal
const LIST_MS = 10_000;
const LANDS_MS = 10_000;
const SPEND_ASK_MS = 30_000;

// what starts launchd agents and names fleets stays with the Mac, and so does what its window shows
const DESKTOP_ONLY = new Set<string>(['robot.leadership.set', 'fleets.list', 'fleets.create', 'fleets.start', 'fleet.rename', 'fleet.stop', 'machines.forget', 'machines.setup', 'machines.consent', 'machines.updateAgents', 'machines.setVar', 'machines.limits', 'machines.setLimits', 'machines.copySetupFrom', 'machines.holdsSetup', 'home.setup', 'home.setupConsent', 'app.show', 'feedback.preview', 'drop.part', 'robot.drop', 'fleet.home', 'home.connection', 'home.fallback', 'fleet.config', 'workspace.clones', 'fleet.freeze', 'fleet.thaw', 'fleet.homeCheck', 'fleet.homeMove'] satisfies MethodName[]);
// what hands over the home's token never leaves this machine, whatever node.json's host says
const LOOPBACK_ONLY = new Set<string>(['home.connection', 'fleet.homeMove', 'fleet.freeze', 'fleet.thaw'] satisfies MethodName[]);
// the fleets beside this one are a Mac's: a Linux daemon has no launchd to start them with
const MAC_ONLY = new Set<string>(['fleets.list', 'fleets.create', 'fleets.start'] satisfies MethodName[]);

type Handlers = { [M in MethodName]: (p: ParsedParams<M>, ctx: Ctx) => Promise<Result<M>> | Result<M> };

// moves are the home's: a worker sends them on before they reach a handler
const placementOf = ({ placement }: Ctx): Placement => {
  if (!placement) throw new ApiError('not_on_worker', 'not on a worker');
  return placement;
};

// the retro reads the agents' stores where the fleet runs
const retroOf = ({ retro }: Ctx): Retro => {
  if (!retro) throw new ApiError('not_on_worker', 'the retro runs on the fleet\'s home');
  return retro;
};

const dropsOf = ({ drops }: Ctx): Drops => {
  if (!drops) throw new ApiError('not_found', 'this daemon takes no drops');
  return drops;
};

// the agent configuration a worker takes is its home's
const mirrorOf = ({ mirror }: Ctx): Mirror => {
  if (!mirror) throw new ApiError('not_on_worker', 'not on a worker');
  return mirror;
};

const workerSetupOf = ({ workerSetup }: Ctx): WorkerSetup => {
  if (!workerSetup) throw new ApiError('not_found', 'the agent setup here is the fleet\'s own');
  return workerSetup;
};

// the setup rows of `machine`, asked of its worker once the link is up or `waitMs` has passed; `recheck` tells a worker
// that last did not serve the phone again first
async function setupOf(ctx: Ctx, machine: MachineId, waitMs: number, robot?: string, recheck = false): Promise<{ rows: SetupRow[] }> {
  const mirror = mirrorOf(ctx);
  if (robot !== undefined && !Object.hasOwn(ctx.store.state.robots, robot)) throw new ApiError('not_found', `no robot ${robot}`);
  const link = ctx.links?.for(machine);
  await link?.linked(waitMs);
  if (recheck && robot === undefined) await ctx.phone?.recheck(machine);
  const { machines, robots } = ctx.store.state;
  const c = robot === undefined ? undefined : robots[robot];
  // a robot's folders, where it runs on a worker, under that worker's home
  const far = c?.machine && machines?.[c.machine]?.home;
  const only = c && {
    agents: [c.agent?.kind, c.second?.agent?.kind].filter((k) => k !== undefined), folders: [c.cwd, c.repo?.mainRoot, c.second?.cwd].filter((f) => f !== undefined),
    ...(far && { home: far }),
  };
  const rows = await mirror.report(link, machine, { name: machines?.[machine]?.name ?? machine, fleetFlag: ctx.fleetFlag?.(machine) ?? '', ...(only && { robot: only }) });
  return { rows: ctx.phone && !only ? [...rows, ctx.phone.row(machine)] : rows };
}

// the folders a scan here lists are those of the robots that run here
const roots = ({ router }: Pick<Ctx, 'router'>) => router && rootHere((c) => router.runsHere(c));

// a placed robot's files are read where it runs and changed in its terminal there
function refuseRemote({ router, store }: Pick<Ctx, 'router' | 'store'>, id: string, rel: string): void {
  const at = router?.rootPlacedAt(id);
  if (at) throw new ApiError('read_only', `${rel} is on ${store.state.machines?.[at]?.name ?? at}; edit it in the robot's terminal`);
}

const FLEET_CONFIG = 'fleet.json';

// that one file, for a desktop window: what it holds decides who reaches the phone link. Any other path under its root is an unknown root's
function configFor({ fleetConfig, viewer }: Pick<Ctx, 'fleetConfig' | 'viewer'>, id: string, rel: string): NonNullable<Ctx['fleetConfig']> | undefined {
  if (id !== fleetConfig?.rootId || rel !== FLEET_CONFIG) return undefined;
  if (viewer.kind === 'phone') throw new ApiError('forbidden', `${FLEET_CONFIG} is not open to a phone`);
  return fleetConfig;
}

const freezeOf = (freeze: Ctx['freeze']): HomeFreeze => {
  if (!freeze) throw new ApiError('not_on_worker', 'only the fleet\'s home freezes');
  return freeze;
};

// svalld runs on macOS and Linux alone; nothing else gets this far
const platform = (): 'darwin' | 'linux' => (process.platform === 'linux' ? 'linux' : 'darwin');

const handlers: Handlers = {
  'state.get': (_p, { store }) => store.state,
  'island.create': (p, { fleet }) => fleet.createIsland(p),
  'island.update': (p, { fleet }) => fleet.updateIsland(p.id, p),
  'island.delete': (p, { fleet }) => { fleet.deleteIsland(p.id); return {}; },
  'island.arrange': (p, { fleet }) => { fleet.arrangeIslands(p.aspect, p.homeRoom); return {}; },
  'island.show': (p, { fleet }) => ({ text: fleet.islandBrief(p.id) }),
  'island.reorder': (p, { fleet }) => fleet.reorderIsland(p.id, p.targetId, p.after),
  'robot.create': ({ machine, ...p }, ctx) => (machine && machine !== ctx.fleetHome?.().me ? startOn(ctx, machine, p) : ctx.fleet.createRobot(p)),
  'robot.update': async (p, { fleet, router }) => fleet.updateRobot(p.id, p, p.context && await router?.settleContext(p.id, p.context, fleet.robot(p.id).context)),
  'robot.leadership.set': (p, { fleet }) => { fleet.setLeadership(p); return {}; },
  'robot.move': (p, { fleet }) => fleet.moveRobot(p.id, p.islandId, p.cell),
  'robot.reorder': (p, { fleet }) => fleet.reorderRobot(p.id, p.targetId, p.after),
  'robot.star': (p, { fleet }) => fleet.starRobot(p.id, p.targetId, p.after),
  'robot.unstar': (p, { fleet }) => fleet.unstarRobot(p.id),
  'robot.place': (p, { fleet }) => fleet.placeRobot(p.id, p.columnId),
  'robot.release': (p, { fleet }) => fleet.releaseRobot(p.id),
  'robot.close': async (p, { fleet, store, placement }) => {
    const move = store.state.robots[p.id]?.moving?.id;
    await fleet.closeRobot(p.id);
    // a stalled move ends with its robot; what fails here is journaled, and taken up when the worker links or svalld starts
    if (move) await placement?.retry(move).catch(() => {});
    return {};
  },
  'robot.archive': async (p, { fleet, signal }) => { await fleet.archiveRobot(p.id, signal); return {}; },
  'robot.archiveRead': (p, { fleet }) => fleet.archive.read(p),
  'robot.archiveSearch': (p, { fleet, signal }) => fleet.archive.search(p.query, signal),
  'robot.archiveEdit': (p, { fleet }) => { fleet.archive.edit(p); return {}; },
  'robot.archiveDelete': async (p, { fleet }) => { await fleet.deleteArchived(p); return {}; },
  'robot.restore': (p, { fleet }) => fleet.archive.restore(p),
  'robot.sleep': async (p, { fleet }) => { await fleet.sleepRobot(p.id, p.archiving); return {}; },
  'robot.revive': (p, { fleet }) => fleet.reviveRobot(p.id),
  'robot.handover': (p, { fleet }) => fleet.handover(p),
  'robot.fresh': (p, { fleet }) => fleet.startFresh(p.id, p.term),
  // `unread` is the machine's the robot runs on
  'robot.seen': (p, { fleet, router }) => router?.forward(p.id, 'robot.seen', p) ?? fleet.markSeen(p.id, p.term),
  'robot.second': (p, { fleet }) => fleet.openSecond(p.id),
  'robot.run': async (p, { fleet }) => ({ delivery: await fleet.run(p.id, p.text, p.enter, p.term, undefined, p.agentOnly) }),
  // run goes on to the machine the robot runs on
  'robot.send': async (p, { fleet }) => ({ delivery: await fleet.send(p.id, p.from, p.text, p.report) }),
  // a placed robot's transcript is on the machine it runs on
  'robot.read': async (p, { fleet, router }) => router?.forward(p.id, 'robot.read', p) ?? {
    text: p.source === 'screen' ? await fleet.readScreen(p.id, p.lines, p.term) : p.source === 'last' ? fleet.readLast(p.id, p.term) : fleet.readTranscript(p.id, p.lines, p.term),
  },
  'robot.asks.add': (p, { fleet }) => ({ n: fleet.addAsk(p.id, p.label, p.text) }),
  'robot.asks.resolve': (p, { fleet }) => ({ resolved: fleet.resolveAsk(p.id, p.n) }),
  'robot.asks.send': async (p, { fleet }) => ({ delivery: await fleet.sendAsks(p.id, p.text) }),
  'robot.asks.unsend': async (p, { fleet }) => ({ text: await fleet.unsendAsks(p.id) }),
  'robot.asks.dismiss': (p, { fleet }) => { fleet.dismissAsks(p.id, p.numbers); return {}; },
  'robot.asks.clear': async (p, { fleet }) => ({ text: await fleet.clearAsks(p.id) }),
  'robot.transcript': (p, { fleet, router, signal }) =>
    router?.forward(p.id, 'robot.transcript', p, signal) ?? fleet.readPage(p, signal),
  'robot.prompts': (p, { fleet, router }) => router?.forward(p.id, 'robot.prompts', p) ?? { prompts: fleet.readPrompts(p.id, p.limit) },
  'robot.show': (p, { fleet }) => ({ text: fleet.brief(p.id) }),
  'robot.wait': async (p, { fleet, signal }) => ({ status: await fleet.waitFor(p.id, p.until, p.timeoutMs, signal, p.term) }),
  'robot.answer': async (p, { fleet }) => { await fleet.answerPrompt(p.id, p.answer, p.promptId); return {}; },
  // the plan stays with the move that builds it
  'robot.moveCheck': async (p, ctx) => {
    const r = await placementOf(ctx).check(p.id, p.machine, p);
    return r.ok ? { ok: true, sheet: r.sheet } : { ok: false, refusal: r.refusal };
  },
  'robot.moveTo': async ({ homeMove, ...p }, ctx) => ({ moveId: await placementOf(ctx).start(p.id, p.machine, { ...p, ...(homeMove && ctx.freeze?.mayMoveCrew(homeMove, ctx.viewer) && { homeMove }) }) }),
  'robot.moveRetry': async (p, ctx) => { await placementOf(ctx).retry(p.moveId); return {}; },
  // the home first, whichever machine answers; a home holds no record of itself, and a worker's copy holds the home's
  'machines.list': (_p, { store, fleetHome, registered, router, workersOwed }) => {
    const robots = Object.values(store.state.robots);
    const owed = workersOwed?.() ?? {};
    const home = fleetHome?.();
    const known = registered?.();
    const workers = Object.entries(store.state.machines ?? {}).filter(([id]) => id !== home?.machine).map(([id, m]) => ({
      id: id as MachineId, name: m.name, role: 'worker' as const, platform: known?.get(id)?.platform, ...(known?.get(id)?.dial === 'worker' && { dialsIn: true as const }), reachable: m.reachable, since: m.since, release: m.release, ...(owed[id] && { joining: owedWhy(owed[id], m.name) }), ...(owed[id]?.tried !== undefined && { joinTried: owed[id].tried }), ...(owed[id]?.raw && { raw: owed[id].raw }),
      robots: robots.filter((r) => r.machine === id).length,
    }));
    if (!home) return { machines: workers };
    const held = store.state.machines?.[home.machine];
    return { machines: [{
      id: home.machine, name: home.name, role: 'home' as const, platform: known?.get(home.machine)?.platform ?? (home.mine ? platform() : undefined),
      reachable: home.mine || (router?.homeConnected ?? false), ...(!home.mine && held && { since: held.since }), release: home.mine ? releaseVersion() : held?.release, robots: robots.filter((r) => r.machine === undefined || r.machine === home.machine).length,
    }, ...workers] };
  },
  'machines.refresh': (_p, { links, rejoinsAgain }) => { links?.refresh(); rejoinsAgain?.(); return {}; },
  // a robot still recorded there would name a machine the fleet no longer has, and one the registry lists would link again
  'machines.forget': (p, { store, links, registry, fleetHome }) => {
    if (!links || !registry) throw new ApiError('not_on_worker', 'only the fleet\'s home forgets a machine');
    const name = store.state.machines?.[p.machine]?.name;
    if (name === undefined) return {};
    if (p.machine === fleetHome?.().machine) throw new Invalid(`${name} is this fleet's home`);
    let listed: boolean;
    try { listed = registry().has(p.machine); } catch (e) {
      throw new Invalid(`this machine's list of machines cannot be read (${(e as Error).message}), and may name ${name}; fix it, then forget ${name} again`);
    }
    if (listed) throw new Invalid(`${name} is still listed on this machine; svall host remove ${name} takes it off`);
    const placed = Object.values(store.state.robots).filter((r) => r.machine === p.machine || r.moving?.to === p.machine);
    if (placed.length) {
      const n = placed.length;
      throw new Invalid(`${n === 1 ? '1 robot is' : `${n} robots are`} recorded on ${name}: ${placed.map((r) => r.name).join(', ')}; delete ${n === 1 ? 'it' : 'them'} first`);
    }
    if (p.check) return {};
    links.forget(p.machine);
    store.update((d) => { delete d.machines![p.machine]; });
    return {};
  },
  'machines.setup': (p, ctx) => setupOf(ctx, p.machine, p.waitMs ?? 0, p.robot, true),
  // the push goes after any under way and carries only what changed; one that fails leaves the tick saved for the next
  'machines.consent': async (p, ctx) => {
    const mirror = mirrorOf(ctx);
    const name = ctx.store.state.machines?.[p.machine]?.name;
    if (name === undefined) throw new ApiError('not_found', `no machine ${p.machine}`);
    if (p.item === PHONE_ITEM && ctx.phone) {
      ctx.phone.consent(p.machine, p.on);
      await ctx.phone.sync(p.machine);
      return setupOf(ctx, p.machine, 0);
    }
    mirror.consent(p.machine, p.item, p.fields, p.on);
    const link = ctx.links?.for(p.machine);
    if (link?.connected()) {
      await mirror.push(link).catch((e: Error) => { throw new ApiError('not_mirrored', `Saved; ${name} has not taken it yet`, { raw: inFull(e) }); });
    }
    // the worker keeps the item as the mirror last wrote it while this Mac cannot read it
    const unread = mirror.unreadFile(p.item);
    if (unread) throw new ApiError('not_mirrored', `${homeWord()} cannot read ${unread}; ${name} keeps its copy`);
    return setupOf(ctx, p.machine, 0);
  },
  'machines.updateAgents': async (p, { store, links }) => {
    if (!p.machine) { await updateAgents(p.kinds); return {}; }
    if (!store.state.machines?.[p.machine]) throw new ApiError('not_found', `no machine ${p.machine}`);
    if (!links) throw new ApiError('not_on_worker', 'not on a worker');
    await links.call(p.machine, 'agents.update', { kinds: p.kinds }, { timeoutMs: serverWait('machines.updateAgents', p) });
    return {};
  },
  'machines.copySetupFrom': async (p, ctx) => {
    if (!ctx.setupCopy || !ctx.links) throw new ApiError('not_on_worker', 'A copy goes to the fleet\'s home only');
    if (!ctx.store.state.machines?.[p.machine]) throw new ApiError('not_found', `no machine ${p.machine}`);
    const { links, setupCopy } = ctx;
    const mirror = mirrorOf(ctx);
    // no push of the home's lands on the worker while it reads what it sends
    return mirror.inTurn(p.machine, () => {
      if (p.seed && mirror.holdsSetup()) throw new ApiError('refused', `${homeWord()} already has an agent setup`);
      return setupCopy.from(p.machine, () => links.call(p.machine, 'config.copyToHome', {}, { timeoutMs: serverWait('machines.copySetupFrom', p) }));
    });
  },
  'machines.holdsSetup': (_p, ctx) => ({ holds: ctx.workerSetup ? ctx.workerSetup.holds() : mirrorOf(ctx).holdsSetup() }),
  // the value goes to the worker's .env and nowhere else on the home; no error names it
  'machines.setVar': async (p, ctx) => {
    const name = ctx.store.state.machines?.[p.machine]?.name;
    if (name === undefined) throw new ApiError('not_found', `no machine ${p.machine}`);
    if (!ctx.links) throw new ApiError('not_on_worker', 'not on a worker');
    const value = p.fromMac ? mirrorOf(ctx).hereValue(p.name) : p.value;
    if (!value) throw new ApiError('invalid_params', p.fromMac ? `${homeWord()} has no ${p.name}` : 'no value given');
    const fault = envValueFault(value);
    if (fault) throw new ApiError('invalid_params', fault);
    await ctx.links.call(p.machine, 'env.set', { name: p.name, value }, { timeoutMs: serverWait('machines.setVar', p) }).catch((e: Error) => {
      if (e instanceof ApiError && e.code === 'unknown_method') throw new ApiError('not_mirrored', `${name} runs a release that cannot take a variable from here; upgrade it under Machines`);
      throw e;
    });
    return setupOf(ctx, p.machine, 0);
  },
  'machines.limits': (p, ctx) => limitsOf(ctx, p.machine, 'limits.get', {}),
  'machines.setLimits': (p, ctx) => limitsOf(ctx, p.machine, 'limits.set', { ...(p.cpus && { cpus: p.cpus }), ...(p.memoryMb && { memoryMb: p.memoryMb }) }),
  'column.add': (p, { fleet }) => fleet.addColumn(p.name, p.afterId),
  'column.rename': (p, { fleet }) => fleet.renameColumn(p.id, p.name),
  'column.reorder': (p, { fleet }) => fleet.reorderColumn(p.id, p.targetId, p.after),
  'column.delete': (p, { fleet }) => fleet.deleteColumn(p.id, p.moveTo),
  'scribe.sweep': async (p, { fleet }) => ({ lines: await fleet.sweep(p) }),
  'scribe.set': (p, { fleet }) => { fleet.setScribe(p.enabled); return {}; },
  'retro.plan': (p, ctx) => retroOf(ctx).plan(p),
  'retro.run': (p, ctx) => retroOf(ctx).run(p),
  'retro.status': (p, ctx) => retroOf(ctx).status(p.run),
  'retro.findings': (p, ctx) => retroOf(ctx).findings(p.run),
  'retro.show': (p, ctx) => retroOf(ctx).show(p.n, p.run),
  'retro.mark': (p, ctx) => retroOf(ctx).mark(p),
  'retro.apply': (p, ctx) => retroOf(ctx).apply(p.id),
  'placing.set': (p, { fleet }) => { fleet.setPlacing(p.enabled); return {}; },
  'worktrees.set': (p, { fleet }) => { fleet.setWorktrees(p.enabled); return {}; },
  'contextNotice.set': (p, { fleet }) => { fleet.setContextNotice(p.pct); return {}; },
  'dormancy.set': (p, { fleet }) => { fleet.setDormancy(p.hours); return {}; },
  'robotPreferences.set': (p, { fleet }) => { fleet.setRobotPreferences(p); return {}; },
  'mainAgent.set': (p, { fleet }) => { fleet.setMainAgent(p.agent); return {}; },
  'scribeAgent.set': (p, { fleet }) => { fleet.setScribeAgent(p.agent ?? undefined); return {}; },
  'model.set': (p, { fleet }) => { fleet.setModel(p.of, p.agent, p.model); return {}; },
  'fleets.list': async (_p, { fleets }) => ({ fleets: await fleets.list() }),
  'fleets.create': async (p, { fleets }) => ({ home: await fleets.create(p.name) }),
  'fleets.start': async (p, { fleets }) => ({ home: await fleets.start(p.home) }),
  'fleet.rename': (p, { fleet }) => { fleet.renameFleet(p.name); return {}; },
  'fleet.stop': async (_p, { fleet }) => { await fleet.stopAll(); return {}; },
  'fleet.home': (_p, { fleetHome }) => {
    if (!fleetHome) throw new ApiError('not_found', 'this daemon names no home');
    return fleetHome();
  },
  'fleet.freeze': (p, { freeze, viewer }) => freezeOf(freeze).freeze(p.id, p.to, viewer),
  'fleet.thaw': async (p, { freeze }) => { await freezeOf(freeze).thaw(p.id); return {}; },
  'fleet.homeCheck': (p, { homeChecks }) => {
    if (!homeChecks) throw new ApiError('not_found', 'this daemon checks no move of the home');
    return homeChecks(p.to);
  },
  'fleet.homeMove': async (p, { freeze, homeWaits, viewer }) => {
    if (!freeze && p.op === 'status') return homeWaits?.() ?? {};
    const held = freezeOf(freeze);
    if (p.op === 'open') held.open(p.id, viewer);
    if (p.op === 'mark') held.mark(p.marker);
    if (p.op === 'join') held.join(p.id, p.enrol, p.key);
    if (p.op === 'told') await held.told(p.id, p.key);
    if (p.op === 'abort') await held.settle('abort');
    const said = held.status();
    return said.moving ? said : homeWaits?.() ?? said;
  },
  // a home is reached at the socket this window already holds
  'home.connection': async (p, { fleetHome, homeApi }) => {
    if (homeApi) return homeApi.answer(p.retry);
    if (!fleetHome) throw new ApiError('not_found', 'this daemon names no home');
    const { machine, name } = fleetHome();
    return { machine, name, state: 'connected' };
  },
  'home.fallback': (p, { viewer }) => { viewer.fallback = p.on; return {}; },
  'home.setup': (_p, ctx) => workerSetupOf(ctx).get(),
  'home.setupConsent': (p, ctx) => {
    workerSetupOf(ctx).consent(p.item, p.fields, p.on);
    return workerSetupOf(ctx).get();
  },
  'fleet.config': (_p, { fleetConfig }) => {
    if (!fleetConfig) throw new ApiError('not_on_worker', 'the fleet\'s config is on its home');
    return { rootId: fleetConfig.rootId, path: FLEET_CONFIG };
  },
  // the home asks the machine an island's repo is on for its remote, so that a clone of it can be offered here
  'workspace.clones': async (p, { store, router, fleetHome, links }) => {
    if (!fleetHome) throw new ApiError('not_found', 'this daemon names no home');
    const { me } = fleetHome();
    const remote = (r: RepoProbe) => (r.state === 'clone' ? r.remote : undefined);
    const probe: Probe | undefined = links && ((m, path) => links.call<RepoProbe>(m, 'repo.probe', { path }, { timeoutMs: PROBE_MS }).then(remote, () => undefined));
    if (p.machine && p.machine !== me) {
      if (!links || !probe) throw new ApiError('not_found', 'only the home lists another machine\'s folders');
      const local = (path: string) => {
        const late = new Promise<undefined>((r) => { setTimeout(() => r(undefined), PROBE_MS).unref(); });
        return Promise.race([probeRepo({ path }, hooklessGit).then(remote, () => undefined), late]);
      };
      const offers = await cloneOffers(store.state, p.islandId, p.machine, { me, homedir: os.homedir(), beside: p.beside, probe: (m, path) => (m === me ? local(path) : probe(m, path)) });
      return links.call<Result<'workspace.clones'>>(p.machine, 'workspace.clones', { islandId: p.islandId, beside: p.beside, offers }, { timeoutMs: LIST_MS });
    }
    return { machine: me, ...await startFolders(store.state, (c) => router?.runsHere(c) ?? c.machine === undefined, { islandId: p.islandId, beside: p.beside, probe }) };
  },
  // each worker reads its own robots' usage, where their transcripts are
  'usage.get': async (_p, { usage, links }) => {
    if (!links) return usage();
    const [home, workers] = await Promise.all([usage(), askWorkers(links, 'usage.get')]);
    return mergeUsage(home, workers.map((w) => w.answer));
  },
  // each machine reads the transcripts on it over the home's days, and a worker's first read of a week of them takes seconds
  'spend.get': async ({ span }, { spend, links }) => {
    if (!spend) throw new ApiError('not_found', 'this daemon reads no spend');
    if (!links) return spend(span);
    const days = span ?? localSpan(Date.now());
    const asked = links.connectedWorkers();
    const [home, workers] = await Promise.all([spend(days), askWorkers(links, 'spend.get', { params: { span: days }, timeoutMs: SPEND_ASK_MS })]);
    const unread = asked.filter((m) => !workers.some((w) => w.machine === m));
    return { ...mergeSpend(home, workers.map((w) => w.answer)), ...(unread.length && { unread }) };
  },
  // each worker reads its own robots' load, and one that gives none still has its column
  'load.get': async (_p, { load, links, store }) => {
    if (!links) return { machines: [await load()] };
    const [here, far] = await Promise.all([load(), askWorkers(links, 'load.get')]);
    const read = new Map(far.map((w) => [w.machine, w.answer.machines.find((m) => m.machine === w.machine)?.load]));
    const workers = new Set([...Object.keys(store.state.machines ?? {}) as MachineId[], ...read.keys()]);
    workers.delete(here.machine);
    return { machines: [here, ...[...workers].map((machine) => { const load = read.get(machine); return { machine, ...(load && { load }) }; })] };
  },
  'mobile.get': (_p, { mobile }) => mobile.get(),
  // an off revokes every device, even one tailscale refused, since the key has turned over: one that asks again has to reach the page first
  'mobile.set': async (p, { mobile, push, phone }) => {
    // an off is recorded first, which an on the daemon's start queued and the sync the devices' clearing starts both find
    if (!p.enabled) void phone?.macSet(false);
    const status = await mobile.set(p.enabled);
    if (p.enabled) void phone?.macSet(true);
    if (!p.enabled) push.clear();
    return status;
  },
  // a worker's pass is the phone's alone: never in the fleet's state or a log
  'mobile.fallbacks': (_p, { phone }) => {
    if (!phone) throw new ApiError('not_on_worker', 'the phone links are the home\'s');
    return phone.fallbacks();
  },
  // each worker lists the clones its robots work in, read there
  'resources.get': async (_p, ctx) => {
    const { store, claude, codex, docs, links, router } = ctx;
    const sources = scanResources(store.state, claude, codex, docs, roots(ctx));
    if (!links || docs === undefined) return { sources };
    const far = (await askWorkers(links, 'resources.get')).map((w) => ({ machine: w.machine, sources: w.answer.sources }));
    return { sources: mergeSources(sources, far, { docs, machines: store.state.machines, homedir: router?.homedir ?? os.homedir() }) };
  },
  'fs.list': async (p, { workspace, router, signal }) => router?.forwardRoot(p.id, 'fs.list', p, signal) ?? { entries: await workspace.list(p.id, p.path) },
  'fs.read': (p, ctx) => {
    const config = configFor(ctx, p.id, p.path);
    if (config) return config.read();
    return ctx.router?.forwardRoot(p.id, 'fs.read', p, ctx.signal) ?? ctx.workspace.read(p.id, p.path);
  },
  'fs.write': (p, ctx) => {
    const config = configFor(ctx, p.id, p.path);
    if (config) return config.write(p.text, p.mtimeMs, p.root);
    refuseRemote(ctx, p.id, p.path);
    // a home with no agent setup yet has no folder for Claude's files until the first is saved
    if (p.mtimeMs === 0 && ctx.claude && p.id === rootIdOf(ctx.claude.dir)) fs.mkdirSync(ctx.claude.dir, { recursive: true });
    return ctx.workspace.write(p.id, p.path, p.text, p.mtimeMs, p.root);
  },
  'docs.create': (p, { workspace }) => workspace.create(p.id, p.path, p.text),
  'docs.rename': (p, { workspace }) => {
    workspace.rename(p.id, p.path, p.to);
    return {};
  },
  'docs.delete': (p, { workspace }) => { workspace.remove(p.id, p.path); return {}; },
  'docs.discard': (p, { workspace }) => { workspace.remove(p.id, p.path, p.expectedText); return {}; },
  'resources.delete': (p, ctx) => {
    const { store, claude, codex, docs, workspace } = ctx;
    refuseRemote(ctx, p.id, p.path);
    if (!listsDeletable(scanResources(store.state, claude, codex, docs, roots(ctx)), p.id, p.path)) throw new WorkspaceError('invalid', `${p.path} is not a skill, agent, command or memory file the shelf lists`);
    return { token: workspace.setAside(p.id, p.path) };
  },
  'resources.restore': (p, { workspace }) => { workspace.putBack(p.token); return {}; },
  'repo.status': (p, { workspace, router, signal }) => router?.forwardRoot(p.id, 'repo.status', p, signal) ?? workspace.status(p.id, p.base),
  'repo.file': (p, { workspace, router, signal }) => router?.forwardRoot(p.id, 'repo.file', p, signal) ?? workspace.file(p.id, p.path, p.base, p.from),
  'repo.watch': async (p, { workspace, viewer, router, remoteWatches }) => {
    if (remoteWatches && router?.rootPlacedAt(p.id)) await remoteWatches.watch(p.id, viewer);
    else workspace.watch(p.id, viewer);
    return {};
  },
  // a robot moved since its watch began may hold it on either side
  'repo.unwatch': async (p, { workspace, viewer, remoteWatches }) => { workspace.unwatch(p.id, viewer); await remoteWatches?.unwatch(p.id, viewer); return {}; },
  'push.key': (_p, { vapidPublicKey }) => ({ publicKey: vapidPublicKey }),
  'push.subscribe': (p, { push, viewer }) => { push.upsert({ ...p, login: viewer.login ?? 'local', addedAt: Date.now() }); return {}; },
  'push.unsubscribe': (p, { push }) => { push.remove(p.endpoint); return {}; },
  'push.get': (p, { push }) => ({ statuses: push.get(p.endpoint)?.statuses }),
  'mobile.viewing': (p, { viewer }) => { viewer.view?.(p.robot); return {}; },
  'browser.open': (p, { fleet }) => fleet.openTab(p.id, p.url, p.tab),
  'browser.close': (p, { fleet }) => { fleet.closeTab(p.id, p.tab); return {}; },
  'browser.activate': (p, { fleet }) => { fleet.activateTab(p.id, p.tab); return {}; },
  'browser.update': (p, { fleet }) => { fleet.updateTab(p.id, p.tab, { url: p.url, title: p.title }); return {}; },
  'term.open': async (p, { terminals, viewer }) => ({ screen: await terminals.open(p.id, p.cols, p.rows, p.lines, viewer) }),
  'term.input': async (p, { terminals }) => { await terminals.input(p.id, Buffer.from(p.data, 'base64')); return {}; },
  'term.resize': async (p, { terminals, viewer }) => { await terminals.resize(p.id, p.cols, p.rows, viewer); return {}; },
  'term.close': (p, { terminals, viewer }) => { terminals.close(p.id, viewer); return {}; },
  'term.lastScreen': (p, { terminals }) => terminals.lastScreen(p.id) ?? { text: '' },
  'term.attach': (p, { terminals, router, store }) => {
    const at = router?.onWorker ? router.placedAt(p.id) : undefined;
    if (at) throw elsewhere(store, p.id, at);
    return terminals.attach(p.id, p.term);
  },
  'drop.part': (p, ctx) => { dropsOf(ctx).part(p.upload, p.index, Buffer.from(p.data, 'base64'), ctx.signal); return {}; },
  'robot.drop': (p, ctx) => dropsOf(ctx).land(p.id, p.upload, p.name, ctx.signal),
  'system.info': (_p, { systemInfo }) => systemInfo(),
  'app.show': (p, { store, apps }) => {
    if (p.id !== undefined && !Object.hasOwn(store.state.robots, p.id)) throw new ApiError('not_found', `no robot ${p.id}`);
    return { apps: apps?.show(p) ?? 0 };
  },
  'feedback.preview': async (_p, { diagnostics }) => ({ text: await diagnostics!() }),
};

// this machine answers for itself, and the home asks a worker over its link
async function limitsOf(ctx: Ctx, machine: MachineId | undefined, call: 'limits.get' | 'limits.set', limits: Limits): Promise<LimitsReport> {
  const home = ctx.fleetHome?.();
  if (machine === undefined || machine === home?.me) {
    if (!ctx.limits) throw new ApiError('not_supported', 'a limit is for a Linux machine');
    return call === 'limits.get' ? ctx.limits.read() : ctx.limits.set(limits);
  }
  const name = ctx.store.state.machines?.[machine]?.name;
  if (name === undefined || !ctx.links) throw new ApiError('not_found', `no machine ${machine}`);
  if (ctx.registered?.().get(machine)?.platform === 'darwin') throw new ApiError('not_supported', 'a limit is for a Linux machine');
  return LimitsReport.parse(await ctx.links.call(machine, call, limits, { timeoutMs: 30_000 }).catch((e: Error) => {
    if (e instanceof ApiError && e.code === 'unknown_method') throw new ApiError('not_supported', `${name}'s release has no limits yet; upgrade it from its ⋯ menu`);
    throw e;
  }));
}

/** Starts a robot on worker `machine`, which makes it and journals it home; the answer is the robot as this store holds it. */
async function startOn(ctx: Ctx, machine: MachineId, p: Omit<ParsedParams<'robot.create'>, 'machine'>): Promise<Result<'robot.create'>> {
  if (!ctx.links) throw new ApiError('not_found', 'only the home starts a robot on another machine');
  if (ctx.fleet.island(p.islandId).kind === 'home') throw new Invalid(notHome(ctx.fleetHome?.().name ?? 'its home'));
  const links = ctx.links;
  const start = async (dispatch?: () => string) => {
    // A role or limit just changed at home must reach the worker before it launches the agent.
    const by = p.startedBy && ctx.store.state.robots[p.startedBy];
    if (p.leader || (by && (by.leader || by.delegated))) {
      const link = links.for(machine);
      if (!link?.connected()) throw new ApiError('not_reachable', 'Reconnect the worker to start a leader or delegate work.');
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ApiError('not_reachable', 'The worker has not received the Leader settings. Try again.')), LANDS_MS);
      });
      try { await Promise.race([links.pushSnapshot().then((v) => link.took(v)), late]); }
      finally { clearTimeout(timer); }
    }
    // The snapshot wait can outlive the link. Before dispatch no creation can land.
    if (dispatch && !links.for(machine)?.connected()) throw new ApiError('not_reachable', 'Reconnect the worker to delegate work.');
    const id = dispatch?.();
    const options = { timeoutMs: 30_000 + serverWait('robot.create', p) };
    const made = id
      ? await links.call<Result<'robot.create'>>(machine, 'robot.createDelegated', { id, params: p }, options)
      : await links.call<Result<'robot.create'>>(machine, 'robot.create', p, options);
    // it reaches this store by the worker's journal, a moment after the worker's answer
    await awaits(ctx.store, (s) => Object.hasOwn(s.robots, made.id), LANDS_MS);
    const { robots } = ctx.store.state;
    return { ...(Object.hasOwn(robots, made.id) ? robots[made.id] : made), ...(made.runSent !== undefined && { runSent: made.runSent }) };
  };
  return p.leader || p.startedBy ? ctx.fleet.startRemote(p, start,
    id => links.call(machine, 'robot.creationStatus', { id }, { timeoutMs: LANDS_MS })) : start();
}

/** What this machine is and runs, as system.info answers here and a worker answers its home. */
export async function systemInfo(o: { machineId: MachineId; agents: AgentProber; linger?: () => Promise<NonNullable<SystemInfo['linger']>> }): Promise<SystemInfo> {
  const git = await gitVersion();
  const linger = await o.linger?.().catch(() => undefined);
  return {
    machineId: o.machineId, release: releaseVersion(), protocol: PROTOCOL_VERSION, stateSchema: STATE_SCHEMA_VERSION,
    platform: platform(), arch: process.arch, agentAdapters: agentAdapters(await o.agents(true)), ...(git && { git }), ...(linger && { linger }),
  };
}

// what a worker answers for a robot that runs on it, its home linked or not, so a phone there never waits on the link
const LOCAL = new Set<MethodName>(['term.open', 'term.input', 'term.resize', 'robot.answer', 'robot.revive', 'fs.write']);
// a drop's parts are staged on the daemon they were sent to, which lands them
const STAGED = new Set<MethodName>(['drop.part', 'robot.drop']);

// a worker answers a read of the fleet, or of a robot placed on it, from its mirror; any other call is its home's
function homeAnswers(ctx: Ctx, method: MethodName, params: unknown): boolean {
  if (!ctx.router?.onWorker || STAGED.has(method)) return false;
  if (method === 'robot.archiveRead' || method === 'robot.archiveSearch') return true;
  const id = (params as { id?: unknown }).id;
  const { robots } = ctx.store.state;
  if (LOCAL.has(method) && typeof id === 'string' && Object.hasOwn(robots, id) && ctx.router.runsHere(robots[id])) return false;
  // a terminal attaches only to this machine's tmux: no route from here reaches another's, whatever the home would answer
  if (method === 'term.attach') return false;
  // the screens the home sent are held here, and the home takes no terminal call from a worker
  if (method === 'term.lastScreen') return false;
  return classification[method] !== 'read' || (typeof id === 'string' && ctx.router.placedAt(id) !== undefined);
}

export async function dispatch(req: Request, ctx: Ctx): Promise<Response> {
  const def = Object.hasOwn(methods, req.method) ? (methods as Record<string, { params: ZodTypeAny }>)[req.method] : undefined;
  if (!def) return { id: req.id, error: { code: 'unknown_method', message: `unknown method ${req.method}` } };
  if (DESKTOP_ONLY.has(req.method) && ctx.viewer.kind === 'phone') return { id: req.id, error: { code: 'forbidden', message: `${req.method} is not open to a phone` } };
  if (LOOPBACK_ONLY.has(req.method) && !ctx.viewer.loopback) return { id: req.id, error: { code: 'forbidden', message: `${req.method} answers only on this machine` } };
  if (MAC_ONLY.has(req.method) && process.platform !== 'darwin') return { id: req.id, error: { code: 'forbidden', message: `${req.method} answers only on a Mac` } };
  let admitted: (() => void) | undefined;
  try {
    const parsed = def.params.safeParse(req.params ?? {});
    if (!parsed.success) return { id: req.id, error: { code: 'invalid_params', message: z.prettifyError(parsed.error) } };
    const frozen = ctx.freeze?.refusal(req.method as MethodName);
    if (frozen) throw frozen;
    admitted = ctx.freeze?.admit(req.method as MethodName);
    // A worker can start ordinary robots offline. A leader needs the home's current settings and
    // a place under the island-wide limit, even when its new robot runs on the same worker.
    if (req.method === 'robot.create' && ctx.router?.onWorker) {
      const p = parsed.data as ParsedParams<'robot.create'>;
      const by = p.startedBy && ctx.store.state.robots[p.startedBy];
      if (p.leader || (by && (by.leader || by.delegated)) || (p.startedBy && ctx.router.homeConnected)) {
        return { id: req.id, result: await ctx.router.toHome('robot.create', { machine: ctx.router.me, ...p }, ctx.signal) };
      }
    }
    if (ctx.mutations?.serves(req.method as MethodName, parsed.data, ctx.viewer.kind === 'phone' || ctx.viewer.fallback === true)) return { id: req.id, result: await ctx.mutations.serve(req.method as MethodName, parsed.data as ParsedParams<MethodName>, ctx.viewer.fallback === true) };
    if (homeAnswers(ctx, req.method as MethodName, parsed.data)) return { id: req.id, result: await ctx.router!.toHome(req.method as MethodName, parsed.data, ctx.signal) };
    const handler = handlers[req.method as MethodName] as (p: unknown, ctx: Ctx) => unknown;
    return { id: req.id, result: await handler(parsed.data, ctx) };
  } catch (e) {
    return { id: req.id, error: errorFrame(e) };
  } finally {
    admitted?.();
  }
}

// what a worker sends on from a CLI in one of its panes: never the machines, the fleets beside this one or the phone link
const FROM_WORKER = new Set(['state', 'island', 'robot', 'browser', 'scribe', 'app']);

/** The result of a call a worker sends on, or its error thrown as the client would read it; `caller` the worker that sent it. */
export async function answer(method: string, params: unknown, ctx: Ctx, caller: MachineId): Promise<unknown> {
  if (ctx.setupCopy?.takes(method)) return ctx.setupCopy.take(caller, method, params);
  if (!FROM_WORKER.has(method.split('.')[0])) throw new ApiError('unauthorized', `${method} is not taken from a worker`);
  const res = await dispatch({ id: 0, method, params }, ctx);
  if ('error' in res) throw new ApiError(res.error.code, res.error.message, res.error.data);
  return res.result;
}
