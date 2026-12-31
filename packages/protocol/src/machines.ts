import { z } from 'zod';
import { isProfileName } from './names.js';
import { FleetId, MachineId, MachinePath, SshDestination } from './ids.js';
import { AgentKind, DEFAULT_CWD, Home, type FleetState } from './state.js';

// records name machines and fleets by these ids, not by names such as `trift`, so renaming a host leaves every record alone
export { FleetId, MachineId, ObjectName, Sha256 } from './ids.js';

/**
 * One machine in the controller's registry; the local one and a worker that dials in have no `ssh`. Paths may hold
 * anything, and are quoted where a remote command is built. `dial`: who opens the link to a worker, the home over ssh (the
 * default) or the worker itself, into a socket in the home's fleet home.
 */
export const MachineRecord = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'lowercase letters, digits and dashes, starting with a letter'),
  ssh: SshDestination.optional(),
  platform: z.enum(['darwin', 'linux']),
  arch: z.string(),
  home: MachinePath,
  svallBase: MachinePath,
  dial: z.enum(['home', 'worker']).optional(),
});
export type MachineRecord = z.infer<typeof MachineRecord>;

// a model for each CLI it names, picked in Settings or written here
const ModelPicks = z.partialRecord(AgentKind, z.string());

/** fleet.json: the fleet's own settings. */
export const FleetConfig = z.object({
  id: FleetId,
  // what the app and `svall <name>` call the fleet; absent, its directory names it
  name: z.string().refine(isProfileName, 'use lowercase letters, digits and dashes, starting with a letter, and no svall command or dev name, which Svall Dev keeps').optional(),
  // with no command, the crew starts the main agent's crewCommand on that CLI's model in home.model; offered names the
  // buttons svalld has offered once, with their rules in the crew's settings, so one the user deletes stays deleted
  home: Home.extend({ command: z.string().optional(), model: ModelPicks.optional(), offered: z.array(z.string()).optional() }).prefault({}),
  defaultCwd: z.string().default(DEFAULT_CWD),
  newRobotStart: z.enum(['agent', 'shell']).optional(),
  svallPermissions: z.boolean().optional(),
  onboarding: z.object({ firstProject: z.string().optional(), scribe: z.boolean() }).optional(),
  // the agent the scribe, mission control's crew and `svall robot new --run` use by default; absent, the private fleet's, else
  // claude, unless only other agents are installed
  mainAgent: AgentKind.optional(),
  // which plan a scribe pass spends; absent, the main agent's. model is one per CLI, or one of scribe.agent's CLI, else of claude's
  scribe: z.object({ agent: AgentKind.optional(), model: z.union([z.string(), ModelPicks]).optional() }).prefault({}),
  linear: z.object({ workspace: z.string(), teamKeys: z.array(z.string()) }).optional(),
  // what a retro leaves out (repos by path, islands by id or name), the repos whose sessions no fleet recorded it reads,
  // the models it reads, judges and verifies with on each CLI, and the skills it reads as reviews beside those named for one
  retro: z.object({
    exclude: z.object({ repos: z.array(z.string()).default([]), islands: z.array(z.string()).default([]) }).prefault({}),
    unrecorded: z.array(z.string()).default([]),
    model: z.partialRecord(AgentKind, z.object({ read: z.string().optional(), judge: z.string().optional(), verify: z.string().optional() })).optional(),
    reviewSkills: z.array(z.string()).optional(),
  }).prefault({}),
  mobile: z.object({
    // the tailnet logins that may drive the fleet and get its pushes; empty lets in only the Mac's own login
    logins: z.array(z.string()).default([]),
    // page origins allowed to open a socket, beyond the one svalld itself served
    origins: z.array(z.string()).default([]),
    // who a push service may contact about this sender: Apple refuses a push without one; unset, the served page
    pushContact: z.string().regex(/^(https:\/\/|mailto:)./, 'an https: url or mailto: address').optional(),
  }).prefault({}),
});
export type FleetConfig = z.infer<typeof FleetConfig>;

/** What a fleet may use of a Linux machine; a part left out has no limit. */
export const Limits = z.object({ cpus: z.number().int().min(1).optional(), memoryMb: z.number().int().min(512).optional() });
export type Limits = z.infer<typeof Limits>;

export const MachineSize = z.object({ cores: z.number().int().min(1), memoryMb: z.number().int().min(1) });
export type MachineSize = z.infer<typeof MachineSize>;

/** A machine's size, the limits to offer for it, those its fleet's unit is written with and whether they hold: `pending` until the unit runs, `no_cpu`
 *  or `no_memory` where the account is given no such control, `outside` while the fleet's tmux runs outside the unit. `heldMb`:
 *  the memory the fleet's processes hold now; `hits`: the times it reached its memory limit since its daemon started. */
export const LimitsReport = z.object({
  size: MachineSize,
  suggested: Limits,
  limits: Limits,
  state: z.enum(['none', 'applied', 'pending', 'unapplied', 'no_cpu', 'no_memory', 'outside']),
  heldMb: z.number().int().optional(),
  hits: z.number().int().optional(),
  lastHit: z.number().optional(),
});
export type LimitsReport = z.infer<typeof LimitsReport>;
/** MiB as GB, to a tenth. */
export const gb = (mb: number): string => `${Math.round(mb / 102.4) / 10} GB`;

/** What a connect asks a fleet to keep to on a machine that holds no limit yet. */
export type LimitsOffer = Pick<LimitsReport, 'size' | 'suggested'>;

/** Why a limit a report holds does not hold, in the words of systemd and the kernel. */
export const LIMITS_WHY: Record<LimitsReport['state'], string | undefined> = {
  none: undefined,
  applied: undefined,
  pending: 'it holds once the fleet\'s daemon starts',
  unapplied: 'systemd did not put it on the fleet\'s unit',
  no_cpu: 'this account is given no control of cores: as root, put Delegate=cpu cpuset io memory pids under [Service] in /etc/systemd/system/user@.service.d/delegate.conf and reboot',
  no_memory: 'this account is given no control of memory',
  outside: 'the fleet\'s terminals run outside its unit, on a tmux Svall did not bring, until every robot there is closed and the daemon restarts',
};

/** A fleet reached its memory limit on `machine`, where the kernel stopped one of its processes: the `hits`th since that machine's daemon started. */
export const LimitHit = z.object({ machine: MachineId, name: z.string(), hits: z.number().int(), at: z.number() });
export type LimitHit = z.infer<typeof LimitHit>;

/** node.json: what belongs to this machine. */
export const NodeConfig = z.object({
  port: z.number().int().default(47800),
  host: z.string().default('127.0.0.1'),
  shell: z.string().optional(),
  // the agents setup turned off; any other agent found is on
  agentsOff: z.array(AgentKind).optional(),
  // the agents whose hooks setup installs; absent, every agent found. Read from agentsOff, else from an integrations list
  integrations: z.array(AgentKind).optional(),
  // on Linux, what the fleet's systemd unit caps the fleet at
  limits: Limits.optional(),
  mobile: z.object({
    // the https port this fleet is reached on, which svalld saves once it serves there
    httpsPort: z.number().int().min(1).max(65535).optional(),
  }).prefault({}),
});
export type NodeConfig = z.infer<typeof NodeConfig>;

/** An agent CLI as a machine finds it: no `version` means not installed; `sandbox`, why it cannot sandbox its agent's commands, with the fix. */
export const AgentAdapter = z.object({
  kind: AgentKind, version: z.string().optional(), adapter: z.number().int().nonnegative(), home: z.string().optional(),
  loggedIn: z.boolean().optional(), hooks: z.boolean().optional(), sandbox: z.string().optional(),
});
export type AgentAdapter = z.infer<typeof AgentAdapter>;

/** What a machine is, and every version the machines of a fleet have to agree on. */
export const SystemInfo = z.object({
  machineId: MachineId,
  release: z.string(),
  protocol: z.number().int(),
  stateSchema: z.number().int(),
  platform: z.enum(['darwin', 'linux']),
  arch: z.string(),
  agentAdapters: z.array(AgentAdapter),
  // `git --version`'s number; absent where git cannot run
  git: z.string().optional(),
  // whether a Linux account's services run while no one is logged in; absent on a Mac, or where loginctl cannot say
  linger: z.object({ user: z.string(), on: z.boolean() }).optional(),
});
export type SystemInfo = z.infer<typeof SystemInfo>;

/** Where a row of a machine's checks or of a step flow stands for a person: something to do now, worth knowing, or nothing to say. */
export type Tier = 'todo' | 'note' | 'fine';

/** A fleet as far as which agents it runs goes. */
export type FleetAgents = Pick<FleetState, 'mainAgent' | 'scribeAgent' | 'robots'> & Partial<Pick<FleetState, 'scribeOff'>>;

/** The agents a fleet runs: mission control's, the scribe's while it is on, and each robot's. */
export function agentsInUse(fleet: FleetAgents): Set<AgentKind> {
  const kinds = new Set<AgentKind>();
  for (const r of Object.values(fleet.robots)) for (const k of [r.agent?.kind, r.second?.agent?.kind]) if (k) kinds.add(k);
  for (const k of [fleet.mainAgent, fleet.scribeOff ? undefined : fleet.scribeAgent]) if (k) kinds.add(k);
  return kinds;
}

// a warning on these needs a person, whatever the fleet runs
const TODO_WARNS = new Set(['linger', 'release', 'worker', 'service', 'systemd', 'versions', 'hooks', 'codex hooks', 'opencode plugin']);

// a warning in a step flow that needs no one: the join's offer to copy the agent setup, a machine's limits, and an Ubuntu that is not LTS
const FLOW_NOTES = new Set(['seed', 'limits', 'os']);

/**
 * A row's tier: a failure is to do, and so is a warning in a step flow (`flow`) but those of FLOW_NOTES, on a check that needs
 * a person, or on an agent the fleet runs (`fleet` unknown runs every one). A `mirror:` row is the agent setup's, never a thing to do.
 */
export function tierOf(row: { step: string; status: string }, fleet: FleetAgents | undefined, flow = false): Tier {
  if (row.status !== 'fail' && row.status !== 'warn') return 'fine';
  if (row.step.startsWith('mirror:')) return 'note';
  if (row.status === 'fail') return 'todo';
  if (flow) return FLOW_NOTES.has(row.step) ? 'note' : 'todo';
  if (TODO_WARNS.has(row.step)) return 'todo';
  const agent = AgentKind.safeParse(row.step);
  return agent.success && (!fleet || agentsInUse(fleet).has(agent.data)) ? 'todo' : 'note';
}

/** Whether a machine on release `there` runs an older or a newer one than `here`; nothing when they match, either is a
 *  development build, or one cannot be read. */
export function releaseGap(there: string | undefined, here: string | undefined): 'older' | 'newer' | undefined {
  if (!there || !here || there === here || there === 'dev' || here === 'dev') return undefined;
  const [a, b] = [there, here].map((r) => /(\d+)\.(\d+)\.(\d+)/.exec(r)?.slice(1).map(Number));
  const d = a && b ? a.map((n, i) => n - b[i]).find((n) => n !== 0) : undefined;
  return d === undefined ? undefined : d < 0 ? 'older' : 'newer';
}

export type ReleaseGap = { id: string; name: string; home: boolean; release: string; gap: 'older' | 'newer' };

/** The machines on another release than `here`, the home first, as its workers take the home's release. */
export const releaseGaps = (machines: { id: string; name: string; role?: string; release?: string }[], here: string | undefined): ReleaseGap[] =>
  machines.flatMap((m) => {
    const gap = releaseGap(m.release, here);
    return gap ? [{ id: m.id, name: m.name, home: m.role === 'home', release: m.release!, gap }] : [];
  }).sort((x, y) => Number(y.home) - Number(x.home));

/** What a machine on another release is to do about it: `update-here`, run a newer release than `here`, which this machine
 *  updates to first, as an upgrade from here never takes a machine back; `upgrade`, have `svall host upgrade` install `target`,
 *  the home's release for a worker whose home is ahead of `here`; `after-home`, wait for its `home`, which is behind `here` and
 *  whose release a worker takes; `self`, update Svall there to `target`, as it dials in and has no ssh route from here. */
export type ReleaseAdvice = { do: 'update-here'; release: string } | { do: 'upgrade'; target: string } | { do: 'after-home'; home: string } | { do: 'self'; target: string };

/** Each machine's advice by id, none for one on the release it should run or whose release is unknown; the one rule the app,
 *  `svall host list` and `svall doctor` all go by. */
export function releaseAdvice(machines: { id: string; name: string; role?: string; release?: string; dialsIn?: boolean }[], here: string | undefined): Map<string, ReleaseAdvice> {
  const advice = new Map<string, ReleaseAdvice>();
  const home = machines.find((m) => m.role === 'home');
  const homeGap = releaseGap(home?.release, here);
  for (const m of machines) {
    if (releaseGap(m.release, here) === 'newer') { advice.set(m.id, { do: 'update-here', release: m.release! }); continue; }
    const worker = m.role === 'worker' && !!home;
    const target = worker && homeGap === 'newer' ? home.release! : here;
    if (!target || releaseGap(m.release, target) !== 'older') continue;
    advice.set(m.id, worker && homeGap === 'older' ? { do: 'after-home', home: home.name } : m.dialsIn ? { do: 'self', target } : { do: 'upgrade', target });
  }
  return advice;
}
