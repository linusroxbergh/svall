import fs from 'node:fs';
import os from 'node:os';
import { ApiError, ISLAND_FIELDS, Mutation, UPDATE_FIELDS, type Island, type MachineId, type MethodName, type ParsedParams, type Result, type Robot } from '@svall/protocol';
import { Invalid } from '../errors.js';
import type { Fleet } from '../fleet.js';
import { writeDurable } from '../durable.js';
import { newMutationId } from '../ids.js';
import { addIsland, dropIsland } from '../islands.js';
import type { HomeConnection } from '../link/worker.js';
import { resolveRepo } from '../links/git.js';
import type { Logger } from '../log.js';
import { expandHome, type Paths } from '../paths.js';
import { unreachableLine } from '../placement/router.js';
import { settleItems } from '../context/items.js';
import type { Store } from '../store.js';
import type { Entry, Outbox } from './outbox.js';

/** How many robots a worker starts between two of its home's acks. */
const OFFLINE_QUOTA = 5;
const quotaLine = (worker: string, n: number, home: string) => `${worker} has started ${n} robots since ${home} last answered; wait for it`;
const outsideClones = (worker: string, cwd: string, home: string) => `${cwd} is not in a clone on ${worker}; while ${home} is away a new robot starts in one`;
export const SLEPT_NOTE = (worker: string, home: string) => `started on ${worker} while ${home} was away`;
export const notHome = (home: string) => `mission control stays on ${home}; start it on another island`;

// the acknowledged mutations applied.ndjson keeps
const APPLIED_KEPT = 500;

type Served = 'robot.create' | 'robot.update' | 'robot.close' | 'robot.run' | 'robot.send' | 'robot.seen' | 'island.create' | 'island.update' | 'island.delete';

/** What a worker serves from its own store for the CLI in its panes, its home linked or not, and journals for the home to apply. */
export class WorkerMutations {
  private handlers: { [M in Served]: (p: ParsedParams<M>, where: string) => Promise<Result<M>> } = {
    'robot.create': (p, where) => this.create(p, where),
    'robot.update': (p) => this.update(p),
    // journaled first, so a crash before the forget leaves a close the home applies and reconcile forgets here
    'robot.close': async (p) => {
      this.journal({ method: 'robot.close', params: p });
      await this.o.forget(p.id);
      return {};
    },
    'robot.run': async (p) => {
      const delivery = await this.o.fleet.run(p.id, p.text, p.enter, p.term, undefined, p.agentOnly);
      this.journal({ method: 'robot.run', params: p, delivery });
      return { delivery };
    },
    // journaled as the run it types, which the home applies as any other; the home keeps reports
    'robot.send': async (p, where) => {
      if (p.report) throw new ApiError('not_reachable', `${unreachableLine(this.name, this.o.homeWord())}, and it keeps the report`);
      return this.handlers['robot.run']({ id: p.id, text: this.o.fleet.message(p.id, p.from, p.text), enter: true, agentOnly: true }, where);
    },
    // `unread` is this machine's, which its report carries
    'robot.seen': async (p) => this.o.fleet.markSeen(p.id, p.term),
    'island.create': async (p) => this.createIsland(p),
    'island.update': async (p) => this.updateIsland(p),
    // the docs stay until the home takes the delete: a removal here would go home as its own change, even where the home refuses the delete
    'island.delete': async (p) => {
      dropIsland(this.o.store, p.id);
      this.journal({ method: 'island.delete', params: p });
      return {};
    },
  };
  // the starts the quota let through that are not journaled yet, by the params the fleet hands back to `created`
  private starting = new Set<object>();
  // the home is moving here: nothing new goes in an outbox it would not take
  private frozen = false;

  constructor(private o: {
    store: Store; fleet: Fleet; connection: Pick<HomeConnection, 'journal' | 'fits' | 'connected' | 'snapshotVersion'>; outbox: Pick<Outbox, 'after' | 'acked'>;
    me: MachineId; paths: Pick<Paths, 'applied'>; log: Logger; forget: (id: string) => Promise<void>; homeWord: () => string;
  }) {}

  /** While the fleet moves, for as long as the home's stream lasts: this worker refuses what it would journal. */
  setFrozen(on: boolean): void {
    this.frozen = on;
  }

  /** Whether the home has acknowledged every mutation this worker has journaled; its reports change nothing it could lack. */
  drained(): boolean {
    return !this.o.outbox.after(this.o.outbox.acked()).some((e) => e.kind === 'mutation');
  }

  // until the home has taken the mutations, a change to a robot here goes after them
  private away(): boolean {
    return !this.o.connection.connected() || !this.drained();
  }

  /**
   * Whether this worker answers the call itself: a new robot always but one for another machine, and while the home is away or has yet to take a mutation,
   * a change to one of its robots, a new island, or a change to an island other than mission control. A change of those from
   * a phone, or a window standing in for its home, never waits on a link that may be half open, but for one the journal cannot
   * carry. A close of a robot moving away is the home's, which holds the move.
   */
  serves(method: MethodName, params: unknown, phone = false): boolean {
    if (method === 'robot.create') return ((params as ParsedParams<'robot.create'>).machine ?? this.o.me) === this.o.me;
    if (method === 'island.create') return this.away() || (phone && !(params as ParsedParams<'island.create'>).context?.length);
    const id = (params as { id?: unknown }).id;
    const { robots, islands } = this.o.store.state;
    if (method === 'island.update' || method === 'island.delete') {
      if (typeof id !== 'string' || !Object.hasOwn(islands, id) || islands[id].kind === 'home') return false;
      return this.away() || (phone && (method === 'island.delete' || journaled(params, ISLAND_FIELDS)));
    }
    if (typeof id !== 'string' || !Object.hasOwn(robots, id) || robots[id].machine !== this.o.me) return false;
    if (method === 'robot.seen') return true;
    if (method === 'robot.close' && (robots[id].moving || robots[id].handover)) return false;
    if (method !== 'robot.update' && method !== 'robot.close' && method !== 'robot.run' && method !== 'robot.send') return false;
    return this.away() || (phone && (method !== 'robot.update' || journaled(params)));
  }

  /** `inWindow`: the person asking sits at this machine's window, which calls it this Mac; anyone else knows it by name. */
  serve<M extends MethodName>(method: M, params: ParsedParams<M>, inWindow = false): Promise<Result<M>> {
    if (!Object.hasOwn(this.handlers, method)) throw new Error(`${method} is not served on a worker`);
    if (this.frozen && method !== 'robot.seen') throw new ApiError('frozen', `the fleet is moving here from ${this.o.homeWord()}; try again once it has`);
    return (this.handlers[method as Served] as unknown as (p: ParsedParams<M>, where: string) => Promise<Result<M>>)(params, inWindow ? 'this Mac' : this.name);
  }

  /** Journals a robot made here, as the fleet has written it. */
  created(c: Robot, p: ParsedParams<'robot.create'>): void {
    this.starting.delete(p);
    this.journal({ method: 'robot.create', params: p, robot: c });
  }

  /** The robots started here, or being started, that the home has yet to acknowledge. */
  started(): number {
    const journaled = this.o.outbox.after(this.o.outbox.acked()).filter((e) => e.kind === 'mutation' && (e.data as Mutation).method === 'robot.create');
    return journaled.length + this.starting.size;
  }

  /** Records each mutation the home acknowledged, with what it changed, before the outbox drops it. */
  acked(dropped: Entry[]): void {
    const lines = dropped.flatMap((e) => {
      const m = e.kind === 'mutation' ? Mutation.safeParse(e.data) : undefined;
      return m?.success ? [JSON.stringify({ id: m.data.id, seq: e.seq, method: m.data.method, at: m.data.at, changed: changed(m.data) })] : [];
    });
    if (!lines.length) return;
    try {
      const held = fs.existsSync(this.o.paths.applied) ? fs.readFileSync(this.o.paths.applied, 'utf8').split('\n').filter(Boolean) : [];
      writeDurable(this.o.paths.applied, Buffer.from([...held, ...lines].slice(-APPLIED_KEPT).map((l) => `${l}\n`).join('')));
    } catch (e) {
      this.o.log.error(`journal: ${lines.length} acknowledged mutations not recorded: ${(e as Error).message}`);
    }
  }

  // the name the home's registry gives this worker, which its snapshot carries
  private get name(): string {
    return this.o.store.state.machines?.[this.o.me]?.name ?? os.hostname().split('.')[0];
  }

  private async create(p: ParsedParams<'robot.create'>, where: string): Promise<Result<'robot.create'>> {
    if (this.o.store.state.islands[p.islandId]?.kind === 'home') throw new Invalid(notHome(this.o.homeWord()));
    // the quota, the clone and the note are for a robot started while the home cannot be reached
    if (this.o.connection.connected()) return this.o.fleet.createRobot(p);
    if (p.report) throw new ApiError('not_reachable', `${unreachableLine(this.name, this.o.homeWord())}, and it keeps the report`);
    if (this.started() >= OFFLINE_QUOTA) throw new Invalid(quotaLine(where, OFFLINE_QUOTA, this.o.homeWord()));
    const q = { ...p, note: SLEPT_NOTE(this.name, this.o.homeWord()) };
    this.starting.add(q);
    try {
      if (!(await resolveRepo(expandHome(p.cwd)))) throw new Invalid(outsideClones(where, p.cwd, this.o.homeWord()));
      return await this.o.fleet.createRobot(q);
    } finally {
      this.starting.delete(q);
    }
  }

  private async update(p: ParsedParams<'robot.update'>): Promise<Result<'robot.update'>> {
    const named = Object.keys(p).filter((k) => k !== 'id' && p[k as keyof typeof p] !== undefined);
    if (named.some((k) => !(UPDATE_FIELDS as readonly string[]).includes(k))) throw new ApiError('not_reachable', unreachableLine(this.name, this.o.homeWord()));
    const held = this.o.fleet.robot(p.id);
    const base = Object.fromEntries(named.map((k) => [k, held[k as keyof Robot]]));
    // a robot of this machine's has its context paths settled here, where its files are, and journaled so
    const context = p.context && held.machine === this.o.me ? settleItems(p.context, held.context) : undefined;
    const q = context ? { ...p, context } : p;
    const mutation = this.stamp({ method: 'robot.update', params: q, base });
    // refused before the change is made here, as the home could never take it
    this.o.connection.fits('mutation', mutation);
    const robot = this.o.fleet.updateRobot(p.id, q, context);
    this.o.connection.journal('mutation', mutation);
    return robot;
  }

  // context names paths as this machine has them
  private createIsland(p: ParsedParams<'island.create'>): Island {
    if (p.context?.length) throw new ApiError('not_reachable', unreachableLine(this.name, this.o.homeWord()));
    let mutation!: Mutation;
    // refused before the island is made here, as the home could never take it
    this.o.store.update((d) => {
      mutation = this.stamp({ method: 'island.create', params: p, island: structuredClone(addIsland(d, p)) });
      this.o.connection.fits('mutation', mutation);
    });
    this.o.connection.journal('mutation', mutation);
    return this.o.store.state.islands[mutation.island!.id];
  }

  private updateIsland(p: ParsedParams<'island.update'>): Island {
    const named = Object.keys(p).filter((k) => k !== 'id' && p[k as keyof typeof p] !== undefined);
    if (named.some((k) => !(ISLAND_FIELDS as readonly string[]).includes(k))) throw new ApiError('not_reachable', unreachableLine(this.name, this.o.homeWord()));
    const held = this.o.store.state.islands[p.id];
    const base = Object.fromEntries(named.map((k) => [k, k === 'collapsed' ? Boolean(held.collapsed) : held[k as keyof Island]]));
    const mutation = this.stamp({ method: 'island.update', params: p, base });
    this.o.connection.fits('mutation', mutation);
    const island = this.o.fleet.updateIsland(p.id, p);
    this.o.connection.journal('mutation', mutation);
    return island;
  }

  private journal(m: Pick<Mutation, 'method' | 'params' | 'robot' | 'island' | 'base' | 'delivery'>): void {
    this.o.connection.journal('mutation', this.stamp(m));
  }

  private stamp(m: Pick<Mutation, 'method' | 'params' | 'robot' | 'island' | 'base' | 'delivery'>): Mutation {
    return { id: newMutationId(), ...m, snapshotVersion: this.o.connection.snapshotVersion(), at: Date.now() };
  }
}

// an update that names only the fields a mutation carries home
const journaled = (params: unknown, fields: readonly string[] = UPDATE_FIELDS): boolean =>
  Object.entries(params as Record<string, unknown>).every(([k, v]) => k === 'id' || v === undefined || fields.includes(k));

// what an acknowledged mutation changed, as applied.ndjson records it
function changed(m: Mutation): Record<string, unknown> {
  const p = m.params as Record<string, unknown>;
  if (m.method === 'robot.create') return { robotId: m.robot?.id, islandId: m.robot?.islandId, cell: m.robot?.cell };
  if (m.method === 'robot.update') return { robotId: p.id, ...Object.fromEntries(UPDATE_FIELDS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) };
  if (m.method === 'robot.run') return { robotId: p.id, delivery: m.delivery };
  if (m.method === 'island.create') return { islandId: m.island?.id, name: m.island?.name, position: m.island?.position };
  if (m.method === 'island.update') return { islandId: p.id, ...Object.fromEntries(ISLAND_FIELDS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) };
  if (m.method === 'island.delete') return { islandId: p.id };
  return { robotId: p.id };
}
