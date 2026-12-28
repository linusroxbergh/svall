import type { Operation } from 'fast-json-patch';
import { z } from 'zod';
import { PANE_KINDS, PUSH_STATUSES } from './enums.js';
import { Enrolment, HomeMoveId, HomeMoving, HomeSheet } from './home-move.js';
import { FleetId, LimitsReport, MachineId, SystemInfo, type LimitHit } from './machines.js';
import { HomeState, MoveId, MoveSheet, Refusal, SetupRow } from './placement.js';
import { LEADER_CAP_MAX } from './leadership.js';
import { DismissReason, RetroPlan, RetroReport, RetroSpan, RetroStatus } from './retro.js';
import { AgentKind, AgentStatus, BrowserTab, ContextNoticePct, Cell, Column, Robot, ContextItem, FleetState, Island, Size } from './state.js';
import { WAIT_DEFAULT_MS, WAIT_MAX_MS } from './wire.js';

const Id = z.object({ id: z.string() });
const ArchiveId = Id.extend({ key: z.string().uuid() });
export const ArchiveMessage = z.object({ role: z.enum(['USER', 'AGENT', 'ROBOT']), at: z.string(), text: z.string(), second: z.boolean().optional() });
export type ArchiveMessage = z.infer<typeof ArchiveMessage>;
const TermSize = z.object({ cols: z.number().int().min(2), rows: z.number().int().min(1) });
// which of a robot's terminals a call means; absent, the main one
export const Term = z.literal(2).optional();
export type Term = z.infer<typeof Term>;

// what a request may ask for; the state keeps what it holds, so an island or a tab stored larger still loads
export const MAX_SIDE = 200;
// every tab's url goes in each snapshot to a worker, on a line of at most 2 MiB
export const MAX_URL = 128 * 1024;
const TranscriptBase = { id: z.string().min(1), term: Term, chars: z.number().int().min(1).max(100_000).default(10_000) };
const Cursor = z.string().min(1).max(512);
const LatestUserMeta = z.object({
  source: z.enum(['log', 'hook', 'none', 'unknown']), at: z.string().optional(),
  truncated: z.literal(true).optional(), inPage: z.literal(true).optional(),
});
const TranscriptRequest = z.union([
  z.strictObject({ ...TranscriptBase, view: z.literal('last-user') }),
  z.strictObject({
    ...TranscriptBase, view: z.literal('page').default('page'), detail: z.enum(['messages', 'tools', 'full']).default('messages'),
    previous: z.string().min(1).max(128).optional(), archive: z.literal(true).optional(), before: Cursor.optional(), after: Cursor.optional(), includeLatestUser: z.boolean().default(false),
  }),
]);
const TranscriptResult = z.union([
  z.object({
    text: z.string(), start: Cursor, end: Cursor, before: Cursor.nullable(),
    latestUser: z.string().nullable().optional(), latestUserMeta: LatestUserMeta.optional(),
    partial: z.literal(true).optional(), warnings: z.array(z.string()).optional(),
    archive: z.object({ entries: z.array(ArchiveMessage), files: z.array(z.string()) }).optional(),
    fragment: z.object({ role: z.string(), at: z.string() }).optional(),
  }),
  z.strictObject({ text: z.string(), latestUserMeta: LatestUserMeta }),
]);

const NewSize = z.object({ w: Size.shape.w.max(MAX_SIDE), h: Size.shape.h.max(MAX_SIDE) });
const Url = z.string().max(MAX_URL);
// the brief cuts instructions here, so a request may not store more
export const INSTRUCTIONS_MAX = 2_000;
const Instructions = z.string().max(INSTRUCTIONS_MAX);
// a worker journals both for its home, over a link whose lines stop at 2 MiB, and every robot's note goes in each snapshot
export const ROBOT_NOTE_MAX = 16 * 1024;
export const RUN_TEXT_MAX = 256 * 1024;
const RunText = z.string().max(RUN_TEXT_MAX);
// a file dropped or an image pasted into a robot's terminal, sent to the daemon in parts of DROP_PART bytes
export const DROP_MAX = 100 * 1024 * 1024;
export const DROP_PART = 1024 * 1024;
// the client's name for one drop's parts, which the daemon stages under it
const Upload = z.string().regex(/^[0-9a-f]{32}$/);

// one plan rate-limit window: the five-hour session, the week, or a model the week is scoped by;
// at is when the agent reported a window read off its transcript, in ms, and a window read live has none;
// account, the login it was read under, when known
export const UsageWindow = z.object({
  key: z.string(),
  label: z.string(),
  pct: z.number(),
  resetsAt: z.string().optional(),
  at: z.number().optional(),
  account: z.string().optional(),
});
export type UsageWindow = z.infer<typeof UsageWindow>;

// available is false for logins plan limits do not cover (API key, Bedrock, Vertex); idle, no agent running so no plan is asked
export const UsageSnapshot = z.object({
  available: z.boolean(),
  idle: z.boolean().optional(),
  windows: z.array(UsageWindow),
});
export type UsageSnapshot = z.infer<typeof UsageSnapshot>;

// Claude Code's tokens over a span, read off its transcripts; cacheWrite counts both cache lifetimes
export const TokenCounts = z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() });
export type TokenCounts = z.infer<typeof TokenCounts>;
// costUsd prices the tokens of every model with a known price; unpriced names the models without one
export const SpendPeriod = z.object({ tokens: TokenCounts, costUsd: z.number(), unpriced: z.array(z.string()) });
export type SpendPeriod = z.infer<typeof SpendPeriod>;
// epoch ms: today from the asking machine's local midnight, week from midnight six days before it
export const SpendSpan = z.object({ today: z.number(), week: z.number() });
export type SpendSpan = z.infer<typeof SpendSpan>;
// priced, whether every machine could read a price list; unread, the connected workers that gave no reading;
// plan, every machine's Claude login is on a subscription, which bills no tokens, so none are counted
export const SpendSnapshot = z.object({ today: SpendPeriod, week: SpendPeriod, priced: z.boolean(), unread: z.array(MachineId).optional(), plan: z.literal(true).optional() });
export type SpendSnapshot = z.infer<typeof SpendSnapshot>;

// cpu is a percent of one core; mem is bytes
export const LoadUsage = z.object({ cpu: z.number(), mem: z.number(), procs: z.number() });
export type LoadUsage = z.infer<typeof LoadUsage>;
export const LoadRobot = LoadUsage.extend({ shellOnly: z.boolean(), sleepable: z.boolean() });
export type LoadRobot = z.infer<typeof LoadRobot>;
// cores is the machine's logical cores
export const LoadSnapshot = z.object({ at: z.number(), cores: z.number(), total: LoadUsage, app: LoadUsage, codex: LoadUsage.optional(), robots: z.record(z.string(), LoadRobot) });
export type LoadSnapshot = z.infer<typeof LoadSnapshot>;
// a machine's reading; a worker that gave none has none
export const LoadMachine = z.object({ machine: MachineId, load: LoadSnapshot.optional() });
export type LoadMachine = z.infer<typeof LoadMachine>;

// a phone socket the proxy vouched for, one row per login, timed from the earliest socket that login holds
export const PhoneSession = z.object({ login: z.string(), since: z.number() });
export type PhoneSession = z.infer<typeof PhoneSession>;

// the phone link as the desktop panel drives it: an environment the link cannot be made in
// (no tailscale, signed out, daemon not running) comes back as error rather than a failed call
export const MobileStatus = z.object({
  serving: z.boolean(),
  url: z.string(),
  port: z.number(),
  logins: z.array(z.string()),
  // the phones on the page right now: a serve mapping stands whether or not anyone is on the other end
  phones: z.array(PhoneSession),
  // the mapping points at a checkout with no phone page built, so the phone would get nothing
  pageMissing: z.literal(true).optional(),
  // the address with the pass in its fragment, which the QR encodes: a phone pairs by opening it
  pair: z.string().optional(),
  qr: z.string().optional(),
  error: z.string().optional(),
  // what to do about the error, the command that does it there, and what the tool said, word for word
  fix: z.string().optional(),
  run: z.string().optional(),
  raw: z.string().optional(),
  // why a home move's try left the link off here, until a person's own switch
  reason: z.string().optional(),
});
export type MobileStatus = z.infer<typeof MobileStatus>;

// a worker's own phone link, which the page falls back to while the home does not answer; url is its origin with a trailing slash
export const PhoneFallback = z.object({ machine: MachineId, name: z.string(), url: z.string(), pass: z.string() });
export type PhoneFallback = z.infer<typeof PhoneFallback>;

export const PushStatus = z.enum(PUSH_STATUSES);
export type PushStatus = z.infer<typeof PushStatus>;
const PushKeys = z.object({ p256dh: z.string(), auth: z.string() });

export const DiffBase = z.enum(['head', 'main']);
export type DiffBase = z.infer<typeof DiffBase>;
export const Delivery = z.enum(['delivered', 'queued']);
export type Delivery = z.infer<typeof Delivery>;
// held: the robot has taken RELAY_LIMIT robot messages since the user's last prompt, and this one waits on the user
export const SendDelivery = z.enum([...Delivery.options, 'held']);
export type SendDelivery = z.infer<typeof SendDelivery>;
export const FsEntry = z.object({ name: z.string(), kind: z.enum(['file', 'dir']), ignored: z.boolean().optional() });
export type FsEntry = z.infer<typeof FsEntry>;
// from is the old path of a rename
export const ChangedFile = z.object({ path: z.string(), status: z.enum(['A', 'M', 'D', 'R', '?']), from: z.string().optional() });
export type ChangedFile = z.infer<typeof ChangedFile>;
const RootPath = z.object({ id: z.string(), path: z.string() });
// carry names the credential files ticked to travel; interruptAfterMs, how long a working agent has before it is interrupted;
// ownWorktree, that a robot on a main checkout moves into a new worktree of its own at HEAD, and the checkout keeps its changes
// homeMove: the home move this one goes ahead of, the one thing that moves a mission control robot
const MoveParams = z.object({ id: z.string(), machine: MachineId, carry: z.array(z.string()).optional(), interruptAfterMs: z.number().int().nonnegative().optional(), ownWorktree: z.boolean().optional(), homeMove: HomeMoveId.optional() });
export const ResourceKind = z.enum(['docs', 'agentProfiles', 'instructions', 'skills', 'agents', 'commands', 'plugins', 'mcp', 'hooks', 'settings', 'autoMemory']);
export type ResourceKind = z.infer<typeof ResourceKind>;
// rootId and path are what fs.read takes; find is text to put the cursor on, folder what a skill's row unfolds to
const ResourceOpen = z.object({ rootId: z.string(), path: z.string(), find: z.string().optional(), folder: z.string().optional() });
// id names one row inside its source; rows of a kind can share a file, so the file cannot name them.
// tag is the agent folder a row came from, on a kind that several agents keep side by side
export const ResourceItem = z.object({
  id: z.string(), name: z.string(), detail: z.string().optional(), off: z.literal(true).optional(), error: z.string().optional(), tag: z.string().optional(),
  reveal: z.string(), target: z.enum(['file', 'folder']), open: ResourceOpen.optional(),
});
export type ResourceItem = z.infer<typeof ResourceItem>;
/** Whether resources.delete takes a row: a skill's folder, an agent, a command or a memory file other than the MEMORY.md every session loads. */
export const deletable = (kind: string, item: Pick<ResourceItem, 'name' | 'open'>): boolean =>
  item.open !== undefined && (kind === 'skills' || kind === 'agents' || kind === 'commands' || (kind === 'autoMemory' && item.name !== 'MEMORY.md'));
export const ResourceGroup = z.object({ kind: ResourceKind, items: z.array(ResourceItem) });
export type ResourceGroup = z.infer<typeof ResourceGroup>;
export const ResourceTier = z.enum(['global', 'fleet', 'repo', 'island', 'robot', 'profiles']);
// docs is the root id a new doc goes to, agentProfiles the one a new agent profile goes to; a global source has neither
export const ResourceSource = z.object({
  rootId: z.string(), root: z.string(), name: z.string(), tier: ResourceTier, docs: z.string().optional(), agentProfiles: z.string().optional(),
  islandIds: z.array(z.string()), robotIds: z.array(z.string()), groups: z.array(ResourceGroup),
});
export type ResourceSource = z.infer<typeof ResourceSource>;

export const PaneKind = z.enum(PANE_KINDS);
export type PaneKind = z.infer<typeof PaneKind>;
// what an app showing the fleet is asked to show; a field left out stays as the app has it
export const AppShow = z.object({
  id: z.string().optional(),
  left: PaneKind.optional(),
  right: z.union([PaneKind, z.literal('none')]).optional(),
  ratio: z.number().min(0.25).max(0.75).optional(),
  // a path as a terminal link gives it, opened in the robot's Files; preview shows a markdown file formatted
  file: z.string().min(1).optional(),
  preview: z.boolean().optional(),
  tree: z.boolean().optional(),
  card: z.enum(['half', 'full', 'closed']).optional(),
  sidebar: z.boolean().optional(),
  sideCard: z.boolean().optional(),
  view: z.enum(['map', 'board']).optional(),
  panel: z.enum(['phone', 'usage', 'load', 'none']).optional(),
  // the window's content size in points
  size: z.object({ w: z.number().int().min(400).max(10_000), h: z.number().int().min(300).max(10_000) }).optional(),
  // for a screenshot: the phone panel hides its link and logins and shows this QR instead, until it closes
  redact: z.object({ qr: z.string().max(64 * 1024).regex(/^data:image\/png;base64,/) }).optional(),
});
export type AppShow = z.infer<typeof AppShow>;

/** A worker clone's root id on the home's shelf: the worker and the folder on its disk, as two workers may hold one path. */
export const farRootId = (machine: MachineId, root: string): string => `r:${machine}:${root}`;
const FAR_ROOT = /^r:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(.+)$/i;
/** The worker and folder a root id names, undefined for a root on this machine. */
export function farRootOf(id: string): { machine: MachineId; root: string } | undefined {
  const m = FAR_ROOT.exec(id);
  const machine = m ? MachineId.safeParse(m[1]) : undefined;
  return m && machine?.success ? { machine: machine.data, root: m[2] } : undefined;
}

// a fleet on this Mac: windowOpen when an app instance shows it
export const FleetEntry = z.object({ home: z.string(), name: z.string(), current: z.boolean(), windowOpen: z.boolean() });
export type FleetEntry = z.infer<typeof FleetEntry>;

export const methods = {
  'state.get': { params: z.object({}), result: FleetState },
  'island.create': {
    params: z.object({ name: z.string(), folder: z.string().optional(), position: Cell.optional(), size: NewSize.optional(), seed: z.number().int().optional(), description: z.string().optional(), context: z.array(ContextItem).optional(), instructions: Instructions.optional() }),
    result: Island,
  },
  'island.update': {
    // removed: the refs a person took off context, which the scribe leaves off until they are added again
    params: z.object({ id: z.string(), name: z.string().optional(), description: z.string().optional(), context: z.array(ContextItem).optional(), removed: z.array(z.string()).optional(), instructions: Instructions.optional(), position: Cell.optional(), size: NewSize.optional(), collapsed: z.boolean().optional(),
      // '' clears it
      folder: z.string().optional() }),
    result: Island,
  },
  'island.delete': { params: Id, result: z.object({}) },
  // aspect is the shape of the window the fleet should fill, width over height; homeRoom the widest mission control, in cells, it has room for
  'island.arrange': { params: z.object({ aspect: z.number().min(0.01).max(100).optional(), homeRoom: z.number().int().min(0).max(10_000).optional() }), result: z.object({}) },
  'island.show': { params: Id, result: z.object({ text: z.string() }) },
  'island.reorder': { params: z.object({ id: z.string(), targetId: z.string(), after: z.boolean() }), result: Island },
  'robot.create': {
    params: z.object({
      islandId: z.string(), cwd: z.string(), name: z.string().optional(),
      command: z.string().optional(), cell: Cell.optional(),
      run: RunText.optional(), agentProfile: z.string().optional(), leader: z.literal(true).optional(),
      // the robot starting it; report, that robot is owed a report on the run
      startedBy: z.string().optional(), report: z.boolean().optional(),
      // what to clone into cwd when nothing is there, as workspace.clones names it
      remote: z.string().regex(/^[^-]/).optional(),
      // the machine it starts on, the home when none is named; cwd and remote are that machine's
      machine: MachineId.optional(),
    }),
    result: Robot.extend({ runSent: z.boolean().optional() }),
  },
  'robot.update': {
    params: z.object({
      id: z.string(), name: z.string().optional(), note: z.string().max(ROBOT_NOTE_MAX).optional(),
      islandId: z.string().optional(), context: z.array(ContextItem).optional(), instructions: Instructions.optional(),
      // the refs a person took off context, which the scribe and the branch lookup leave off until they are added again
      removed: z.array(z.string()).optional(),
      // '' clears it
      agentProfile: z.string().optional(), figure: z.number().int().min(1).optional(), leader: z.boolean().optional(),
    }),
    result: Robot,
  },
  // what every leader of the fleet goes by; a field left out stays as it is, and an agreement is never taken back
  'robot.leadership.set': {
    params: z.object({
      agreed: z.literal(true).optional(), builtin: z.boolean().optional(), personal: Instructions.optional(),
      subleaders: z.boolean().optional(), cap: z.number().int().min(1).max(LEADER_CAP_MAX).optional(),
    }),
    result: z.object({}),
  },
  'robot.move': { params: z.object({ id: z.string(), islandId: z.string(), cell: Cell.optional() }), result: Robot },
  'robot.reorder': { params: z.object({ id: z.string(), targetId: z.string(), after: z.boolean() }), result: Robot },
  // without a target the robot goes first among the starred
  'robot.star': { params: z.object({ id: z.string(), targetId: z.string().optional(), after: z.boolean().optional() }), result: Robot },
  'robot.unstar': { params: Id, result: Robot },
  // a robot placed by hand stays in its column until robot.release lets the scribe place it again
  'robot.place': { params: z.object({ id: z.string(), columnId: z.string() }), result: Robot },
  'robot.release': { params: Id, result: Robot },
  'robot.close': { params: Id, result: z.object({}) },
  'robot.archive': { params: Id, result: z.object({}) },
  'robot.archiveRead': {
    params: ArchiveId.extend({ before: z.number().int().positive().optional(), query: z.string().max(256).optional() }),
    result: z.object({ messages: z.array(ArchiveMessage), matching: z.literal(true).optional(), before: z.number().nullable(), files: z.array(z.string()), partial: z.boolean() }),
  },
  'robot.archiveSearch': { params: z.object({ query: z.string().max(256) }), result: z.array(z.string()) },
  'robot.archiveDelete': { params: ArchiveId, result: z.object({}) },
  'robot.archiveEdit': { params: ArchiveId.extend({ summary: z.string().trim().min(1).max(1200) }), result: z.object({}) },
  'robot.restore': { params: ArchiveId.extend({ islandId: z.string().optional(), recreate: z.boolean().optional() }), result: Robot },
  'robot.sleep': { params: Id.extend({ archiving: z.literal(true).optional() }), result: z.object({}) },
  'robot.revive': { params: Id, result: Robot },
  // starts a dormant terminal's agent in a new session, its first prompt a summary of the one it could not resume
  'robot.fresh': { params: Id.extend({ term: Term }), result: Robot },
  // Without a note the current agent prepares one. Only its own caller may defer until the end of a turn.
  'robot.handover': {
    params: Id.extend({ note: z.string().trim().min(1).max(16000).optional(), sessionId: z.string().optional(), self: z.literal(true).optional(), recover: z.literal(true).optional() }),
    result: z.object({ status: z.enum(['delivered', 'queued', 'waiting', 'started', 'recovered']), sessionId: z.string().optional() }),
  },
  'robot.seen': { params: Id.extend({ term: Term }), result: Robot },
  // starts the robot's second terminal when it has none
  'robot.second': { params: Id, result: Robot },
  // an agent waiting on an answer refuses the text with `blocked`; one with a draft or a dialog on screen holds it, queued
  // agentOnly: refused where no agent runs, rather than typed into a shell
  'robot.run': { params: z.object({ id: z.string(), text: RunText, enter: z.boolean().default(true), term: Term, agentOnly: z.boolean().optional() }), result: z.object({ delivery: Delivery }) },
  // robot `from`'s message, typed as robot.run types it after a line naming the sender (robotMessage), which its cap leaves room for
  // report: `from` is owed a report on it
  'robot.send': { params: z.object({ id: z.string(), from: z.string(), text: z.string().max(RUN_TEXT_MAX - 1024), report: z.boolean().optional() }), result: z.object({ delivery: SendDelivery }) },
  // A robot records one request for its user, or marks a specific request answered.
  'robot.asks.add': {
    params: Id.extend({ label: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u), text: z.string().trim().min(1).max(4000) }),
    result: z.object({ n: z.number().int().positive() }),
  },
  'robot.asks.resolve': { params: Id.extend({ n: z.number().int().positive() }), result: z.object({ resolved: z.boolean() }) },
  // types the user's message on the robot's open asks into its prompt, after their numbers and labels (askMessage); refused while one is queued.
  // The state keeps it, so it is bound as a note is
  'robot.asks.send': { params: z.object({ id: z.string(), text: z.string().max(ROBOT_NOTE_MAX) }), result: z.object({ delivery: Delivery }) },
  // takes back a message on the asks that is still queued, and answers its text
  'robot.asks.unsend': { params: Id, result: z.object({ text: z.string() }) },
  // dismisses only the open questions shown when clicked, leaving any message on them alone
  'robot.asks.dismiss': { params: Id.extend({ numbers: z.array(z.number().int().positive()).min(1) }), result: z.object({}) },
  // drops the open and settled asks and the last message on them, answering its text when it was taken back; a worker's may go in still
  'robot.asks.clear': { params: Id, result: z.object({ text: z.string().optional() }) },
  'robot.read': {
    params: z.object({ id: z.string(), source: z.enum(['screen', 'transcript', 'last']).default('screen'), lines: z.number().int().min(1).default(50), term: Term }),
    result: z.object({ text: z.string() }),
  },
  // A separate method so older peers refuse it instead of quietly dropping the bounds.
  'robot.transcript': { params: TranscriptRequest, result: TranscriptResult },
  'robot.prompts': {
    params: z.object({ id: z.string(), limit: z.number().int().min(1).max(200).default(20) }),
    result: z.object({ prompts: z.array(z.string()) }),
  },
  'robot.show': { params: Id, result: z.object({ text: z.string() }) },
  'robot.wait': {
    params: z.object({ id: z.string(), until: z.array(AgentStatus).min(1), timeoutMs: z.number().int().min(0).max(WAIT_MAX_MS).default(WAIT_DEFAULT_MS), term: Term }),
    result: z.object({ status: z.union([AgentStatus, z.enum(['timeout', 'gone'])]) }),
  },
  // Enter takes the permission dialog's highlighted "Yes"; Esc is its "No". promptId is the agent's promptId the answer was
  // shown with; a newer question is not answered by it
  'robot.answer': { params: z.object({ id: z.string(), answer: z.enum(['approve', 'deny']), promptId: z.string().optional() }), result: z.object({}) },
  // what a move to `machine` carries, or the first check that stops it; the home's own id asks about the way back
  'robot.moveCheck': {
    params: MoveParams,
    result: z.union([z.object({ ok: z.literal(true), sheet: MoveSheet }), z.object({ ok: z.literal(false), refusal: Refusal })]),
  },
  // answers once the move has run past its commit; a refusal comes back as `refused`, the refusal in its data
  'robot.moveTo': { params: MoveParams, result: z.object({ moveId: MoveId }) },
  // runs a committed move on from the step it stopped at
  'robot.moveRetry': { params: z.object({ moveId: MoveId }), result: z.object({}) },
  'machines.list': {
    params: z.object({}),
    result: z.object({ machines: z.array(z.object({ id: MachineId, name: z.string(), role: z.enum(['home', 'worker']), platform: z.enum(['darwin', 'linux']).optional(), dialsIn: z.literal(true).optional(), reachable: z.boolean(), since: z.number().optional(), release: z.string().optional(), robots: z.number(),
      // `since`: when its reachability last changed; a move left this home owing it an enrolment, and why the last try failed; `joinTried`: when that try ended; both by the home's clock;
      // `raw`: what ssh or the far svall said of that try
      joining: z.string().optional(), joinTried: z.number().optional(), raw: z.string().optional() })) }),
  },
  // links each machine `svall host add` or `host upgrade` enrolled while the daemon ran, and tries each link that is down again now
  'machines.refresh': { params: z.object({}), result: z.object({}) },
  // the setup rows of a machine's agent configuration, once its link is up or waitMs has passed; with robot, those its agents use
  'machines.setup': {
    params: z.object({ machine: MachineId, waitMs: z.number().int().min(0).max(60_000).optional(), robot: z.string().optional() }),
    result: z.object({ rows: z.array(SetupRow) }),
  },
  // ticks `fields` of `item` for `machine`, or unticks all of them, pushes the change there and answers the setup rows
  'machines.consent': {
    params: z.object({ machine: MachineId, item: z.string(), fields: z.array(z.string()), on: z.boolean() }),
    result: z.object({ rows: z.array(SetupRow) }),
  },
  // runs each agent's own update on `machine`, or on this Mac without one, one after another, and answers once all have ended
  'machines.updateAgents': { params: z.object({ machine: MachineId.optional(), kinds: z.array(AgentKind).min(1) }), result: z.object({}) },
  // has worker `machine` copy its agent setup onto this home, once, by the ticks it holds for this home; answers once it has, with the folder that keeps what this copy replaced, if it kept any
  // whether the daemon asked holds an agent setup of a person's making, past what `svall setup` leaves on every machine
  'machines.holdsSetup': { params: z.object({}), result: z.object({ holds: z.boolean() }) },
  // `seed`: the first copy onto a home with no agent setup yet, which a home that holds one refuses
  'machines.copySetupFrom': { params: z.object({ machine: MachineId, seed: z.literal(true).optional() }), result: z.object({ sent: z.number(), backup: z.string().optional(), replaced: z.array(z.string()).optional(), left: z.array(z.string()).optional() }) },
  // sets a variable for the fleet's robots on `machine`, from `value` or, with fromMac, from the daemon's own environment; answers the setup rows
  'machines.setVar': {
    params: z.object({ machine: MachineId, name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), value: z.string().min(1).max(4096).optional(), fromMac: z.literal(true).optional() }),
    result: z.object({ rows: z.array(SetupRow) }),
  },
  // what the fleet may use of Linux machine `machine`, read there; with none, of the machine the daemon asked runs on
  'machines.limits': { params: z.object({ machine: MachineId.optional() }), result: LimitsReport },
  // sets it there, null for no limit on that part, and answers what then holds
  'machines.setLimits': {
    params: z.object({ machine: MachineId, cpus: z.number().int().min(1).nullable(), memoryMb: z.number().int().min(512).nullable() }),
    result: LimitsReport,
  },
  // each answers the board's columns, left to right. A name is trimmed and unlike every other column's in any case;
  // without afterId the column goes last, and a deleted column's robots go to moveTo
  'column.add': { params: z.object({ name: z.string(), afterId: z.string().optional() }), result: z.array(Column) },
  'column.rename': { params: z.object({ id: z.string(), name: z.string() }), result: z.array(Column) },
  'column.reorder': { params: z.object({ id: z.string(), targetId: z.string(), after: z.boolean() }), result: z.array(Column) },
  'column.delete': { params: z.object({ id: z.string(), moveTo: z.string() }), result: z.array(Column) },
  // names writes only names; columns only moves robots to their columns, Auto-place on or off; islands runs only the island descriptions
  'scribe.sweep': {
    params: z.object({ names: z.boolean().optional(), columns: z.boolean().optional(), islands: z.boolean().optional() }),
    result: z.object({ lines: z.array(z.string()) }),
  },
  'scribe.set': { params: z.object({ enabled: z.boolean() }), result: z.object({}) },
  'placing.set': { params: z.object({ enabled: z.boolean() }), result: z.object({}) },
  'worktrees.set': { params: z.object({ enabled: z.boolean() }), result: z.object({}) },
  'contextNotice.set': { params: z.object({ pct: ContextNoticePct }), result: z.object({}) },
  'dormancy.set': { params: z.object({ hours: z.number().int().min(0) }), result: z.object({}) },
  'robotPreferences.set': { params: z.object({ newRobotStart: z.enum(['agent', 'shell']).optional(), svallPermissions: z.boolean().optional() }), result: z.object({}) },
  'mainAgent.set': { params: z.object({ agent: AgentKind }), result: z.object({}) },
  // null makes the scribe follow the main agent again
  'scribeAgent.set': { params: z.object({ agent: AgentKind.nullable() }), result: z.object({}) },
  // the model the scribe or mission control's crew runs on `agent`'s CLI; with none, that CLI's default
  'model.set': { params: z.object({ of: z.enum(['scribe', 'home']), agent: AgentKind, model: z.string().min(1).optional() }), result: z.object({}) },
  // a retro over what the agents here did: plan reads the stores and sends nothing to a model; given exclusions or picks
  // are saved to fleet.json. run cards the plan's sessions and judges them under the approved budget; mark and apply act on findings
  'retro.plan': {
    params: z.object({
      span: RetroSpan.default('last'),
      exclude: z.object({ repos: z.array(z.string()).optional(), islands: z.array(z.string()).optional() }).optional(),
      unrecorded: z.array(z.string()).optional(),
    }),
    result: RetroPlan,
  },
  // preset is balanced where the plan has it, else its first, when none is named; budget is the tokens the user approved,
  // the preset's upper estimate when none is given; robot is the crew member whose card shows the run
  'retro.run': { params: z.object({ plan: z.string(), preset: z.string().optional(), budget: z.number().int().positive().optional(), robot: z.string().optional() }), result: z.object({ run: z.string() }) },
  'retro.status': { params: z.object({ run: z.string().optional() }), result: RetroStatus },
  'retro.findings': { params: z.object({ run: z.string().optional() }), result: RetroReport },
  // finding n's section of a run's report.md, as numbered in its findings
  'retro.show': { params: z.object({ n: z.number().int().positive(), run: z.string().optional() }), result: z.object({ text: z.string() }) },
  'retro.mark': {
    params: z.object({
      marks: z.array(z.object({ id: z.string(), action: z.enum(['fix', 'dismiss', 'later']), reason: DismissReason.optional() })
        .refine((m) => m.action !== 'dismiss' || m.reason, { message: 'a dismissal says whether it was wrong or not worth it', path: ['reason'] })).min(1),
    }),
    result: z.object({
      results: z.array(z.object({
        // fixed: a robot took the finding before, so none is started again
        id: z.string(), outcome: z.enum(['robot', 'apply', 'proposal', 'dismissed', 'later', 'fixed']),
        robot: z.string().optional(), path: z.string().optional(), diff: z.string().optional(),
      })),
    }),
  },
  'retro.apply': { params: z.object({ id: z.string() }), result: z.object({ path: z.string(), backup: z.string() }) },
  // the fleets beside this one; a phone is refused them
  'fleets.list': { params: z.object({}), result: z.object({ fleets: z.array(FleetEntry) }) },
  'fleets.create': { params: z.object({ name: z.string() }), result: z.object({ home: z.string() }) },
  'fleets.start': { params: z.object({ home: z.string() }), result: z.object({ home: z.string() }) },
  'fleet.rename': { params: z.object({ name: z.string() }), result: z.object({}) },
  // the app quitting: every terminal ends, each robot resumes at the next start or when opened, and the daemon exits once it has answered
  'fleet.stop': { params: z.object({}), result: z.object({}) },
  // the fleet's home, and whether the daemon that answers is that home
  'fleet.home': { params: z.object({}), result: z.object({ machine: MachineId, name: z.string(), mine: z.boolean(), me: MachineId, fleetId: FleetId.optional() }) },
  // a home move: this home takes no more writes, what its workers have sent is in, and the fleet's files are whole. Held by this connection until it is marked, so a driver that dies thaws it
  'fleet.freeze': { params: z.object({ id: HomeMoveId, to: MachineId }), result: z.object({ phone: z.object({ serving: z.boolean(), logins: z.array(z.string()) }) }) },
  'fleet.thaw': { params: z.object({ id: HomeMoveId }), result: z.object({}) },
  // whether the fleet can move to machine `to` now, every reason it cannot with its own action
  'fleet.homeCheck': { params: z.object({ to: MachineId }), result: z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), sheet: HomeSheet }), z.object({ ok: z.literal(false), refusal: Refusal, sheet: HomeSheet.optional() })]) },
  // a move under way as this daemon holds it: `open` makes its id one this caller may move mission control's robots under, `mark` writes the marker past which it never thaws by itself, `abort` calls the move off where that can still be done, `join` records the outcome and ends this daemon, whose next start joins, and `told` takes the outcome not-adopted from the machine holding the fleet; both carry the key of the move's driver
  'fleet.homeMove': {
    params: z.discriminatedUnion('op', [
      z.object({ op: z.literal('status') }), z.object({ op: z.literal('abort') }),
      z.object({ op: z.literal('open'), id: HomeMoveId }),
      z.object({ op: z.literal('mark'), marker: HomeMoving }),
      z.object({ op: z.literal('join'), id: HomeMoveId, enrol: Enrolment, key: z.string() }),
      z.object({ op: z.literal('told'), id: HomeMoveId, key: z.string() }),
    ]),
    // `phase`: where the machine holding the fleet last said the move stands, and `answer` what it said; `from`: the old home's name, on the machine the fleet comes to;
    // `unmarked`: there, no mark key stands, so the old home holds no mark of it and is still the home; an abort only clears it
    result: z.object({ moving: z.object({ id: HomeMoveId, to: MachineId, name: z.string(), asks: z.boolean(), answer: z.string().optional(), phase: z.string().optional(), from: z.string().optional(), unmarked: z.boolean().optional() }).optional() }),
  },
  // the root fs.read and fs.write reach fleet.json through, in the editor of a window on a far home; a worker holds no fleet's config
  'fleet.config': { params: z.object({}), result: z.object({ rootId: z.string(), path: z.string() }) },
  // the folders a new robot can start in on the machine that answers: where its robots work and the clones it holds. `clone`: a worker away from its home starts only in one. `defaults`: the fleet's default and mission control folders there, as state holds them with `~`
  // islandId puts that island's folders first, beside's before its other robots'; start: the one a new robot there starts in;
  // remote: a folder another machine holds as a clone of it, which robot.create makes here; machine: the worker the home asks in its place
  'workspace.clones': {
    params: z.object({ islandId: z.string().optional(), beside: z.string().optional(), machine: MachineId.optional() }),
    result: z.object({
      machine: MachineId, folders: z.array(z.object({ path: z.string(), clone: z.boolean(), remote: z.string().optional(), from: MachineId.optional() })),
      defaults: z.object({ cwd: z.string(), home: z.string() }), start: z.string().optional(),
    }),
  },
  // how a window reaches the fleet's home over this daemon's ssh master: a home answers `connected` and no route. `retry`: a
  // person asks again after `auth`, `version` or a mismatch, which nothing retries by itself. Loopback only, as it hands over the home's token
  'home.connection': {
    params: z.object({ retry: z.boolean().optional() }),
    result: z.object({
      machine: MachineId, name: z.string(), state: HomeState,
      ssh: z.string().optional(), controlSocket: z.string().optional(), port: z.number().int().positive().optional(), token: z.string().optional(),
      release: z.string().optional(), detail: z.string().optional(), newer: z.literal(true).optional(),
    }),
  },
  // this window is standing in for a home it cannot reach, so its changes to robots here wait on no link
  'home.fallback': { params: z.object({ on: z.boolean() }), result: z.object({}) },
  // on a worker: what a copy of this machine's agent setup to its home would ask to tick, and where a push from the home kept what it replaced here
  'home.setup': { params: z.object({}), result: z.object({ rows: z.array(SetupRow), backup: z.string().optional(), replaced: z.array(z.string()).optional(), pushFailed: z.string().optional() }) },
  'home.setupConsent': {
    params: z.object({ item: z.string(), fields: z.array(z.string()), on: z.boolean() }),
    result: z.object({ rows: z.array(SetupRow), backup: z.string().optional(), replaced: z.array(z.string()).optional(), pushFailed: z.string().optional() }),
  },
  'usage.get': { params: z.object({}), result: UsageSnapshot },
  'spend.get': { params: z.object({ span: SpendSpan.optional() }), result: SpendSnapshot },
  'load.get': { params: z.object({}), result: z.object({ machines: z.array(LoadMachine) }) },
  'mobile.get': { params: z.object({}), result: MobileStatus },
  'mobile.set': { params: z.object({ enabled: z.boolean() }), result: MobileStatus },
  // the home's answer only: each worker whose phone link serves; a worker refuses it
  'mobile.fallbacks': { params: z.object({}), result: z.object({ home: MachineId, fallbacks: z.array(PhoneFallback) }) },
  'resources.get': { params: z.object({}), result: z.object({ sources: z.array(ResourceSource) }) },
  // paths are relative to the robot's root: repo.root, else cwd; an absolute one names a file anywhere
  'fs.list': { params: RootPath, result: z.object({ entries: z.array(FsEntry) }) },
  // root is the folder the path was read under, which moves with the robot; the disk's for an absolute path
  'fs.read': { params: RootPath, result: z.object({ text: z.string(), mtimeMs: z.number(), root: z.string() }) },
  // mtimeMs is the one fs.read gave, 0 for no file; a file changed or gone since is left alone and answered with conflict and
  // the disk's mtime, 0 when it is gone. root is the one fs.read gave, and a write after the robot moved away is refused
  'fs.write': { params: RootPath.extend({ text: z.string(), mtimeMs: z.number(), root: z.string().optional() }), result: z.object({ mtimeMs: z.number(), conflict: z.literal(true).optional() }) },
  // a docs folder's own .md files; every other root stays read and write
  'docs.create': { params: RootPath.extend({ text: z.string() }), result: z.object({ mtimeMs: z.number() }) },
  'docs.rename': { params: RootPath.extend({ to: z.string() }), result: z.object({}) },
  'docs.delete': { params: RootPath, result: z.object({}) },
  // Conditional deletion has its own method so an older daemon cannot ignore the condition.
  'docs.discard': { params: RootPath.extend({ expectedText: z.string() }), result: z.object({}) },
  // a row deletable() takes, by its open path or a skill's folder, set aside until resources.restore puts it back or svalld restarts
  'resources.delete': { params: RootPath, result: z.object({ token: z.string() }) },
  'resources.restore': { params: z.object({ token: z.string() }), result: z.object({}) },
  'repo.status': {
    params: z.object({ id: z.string(), base: DiffBase.default('head') }),
    result: z.object({ branch: z.string().optional(), files: z.array(ChangedFile) }),
  },
  'repo.file': {
    params: RootPath.extend({ base: DiffBase.default('head'), from: z.string().optional() }),
    result: z.object({ before: z.string().optional(), after: z.string().optional(), binary: z.literal(true).optional() }),
  },
  'repo.watch': { params: Id, result: z.object({}) },
  'repo.unwatch': { params: Id, result: z.object({}) },
  'push.key': { params: z.object({}), result: z.object({ publicKey: z.string() }) },
  // a device sends its push endpoint and keys once; sending them again with new statuses replaces its choice
  'push.subscribe': { params: z.object({ endpoint: z.string().url(), keys: PushKeys, statuses: z.array(PushStatus) }), result: z.object({}) },
  'push.unsubscribe': { params: z.object({ endpoint: z.string() }), result: z.object({}) },
  'push.get': { params: z.object({ endpoint: z.string() }), result: z.object({ statuses: z.array(PushStatus).optional() }) },
  // the robot a phone page shows while in view, or none; its daemon pushes nothing of that robot's main terminal to that login meanwhile
  'mobile.viewing': { params: z.object({ robot: z.string().optional() }), result: z.object({}) },
  // tab is the id the page or the shell already gave the view; absent, svalld mints one
  'browser.open': { params: z.object({ id: z.string(), url: Url, tab: z.string().min(1).optional() }), result: BrowserTab },
  'browser.close': { params: z.object({ id: z.string(), tab: z.string() }), result: z.object({}) },
  'browser.activate': { params: z.object({ id: z.string(), tab: z.string() }), result: z.object({}) },
  'browser.update': { params: z.object({ id: z.string(), tab: z.string(), url: Url.optional(), title: z.string().optional() }), result: z.object({}) },
  // lines of scrollback the first screen carries; a phone opening cold wants more than one screenful
  'term.open': { params: Id.merge(TermSize).extend({ lines: z.number().int().min(0).max(10_000).default(2000) }), result: z.object({ screen: z.string() }) },
  'term.input': { params: z.object({ id: z.string(), data: z.string().base64() }), result: z.object({}) },
  'term.resize': { params: Id.merge(TermSize), result: z.object({}) },
  'term.close': { params: Id, result: z.object({}) },
  // the last lines a placed robot's worker sent of its pane, and when; empty for one the home has none of
  'term.lastScreen': { params: Id, result: z.object({ text: z.string(), at: z.number().optional() }) },
  // `tmux`: the binary that serves the socket, which a terminal attaching from another machine runs there; `machine`, where
  // the robot runs, `home` for the fleet's home; `via`, for a robot placed on another machine, the ssh destination and
  // master socket that reach it
  'term.attach': {
    params: Id.extend({ term: Term }),
    result: z.object({
      socket: z.string(), session: z.string(), tmux: z.string(), machine: z.union([MachineId, z.literal('home')]),
      via: z.object({ ssh: z.string(), controlSocket: z.string() }).optional(),
    }),
  },
  // `upload`: the client's id for one drop's parts, sent in order; robot.drop lands them on the robot's machine and says where
  'drop.part': {
    params: z.object({ upload: Upload, index: z.number().int().min(0), data: z.base64().max(Math.ceil(DROP_PART / 3) * 4) }),
    result: z.object({}),
  },
  'robot.drop': { params: Id.extend({ upload: Upload, name: z.string().min(1).max(4096) }), result: z.object({ path: z.string() }) },
  'system.info': { params: z.object({}), result: SystemInfo },
  'feedback.preview': { params: z.object({}), result: z.object({ text: z.string() }) },
  // apps is how many app windows on the fleet were told
  'app.show': { params: AppShow, result: z.object({ apps: z.number().int() }) },
} as const;

export type MethodName = keyof typeof methods;
export type Params<M extends MethodName> = z.input<(typeof methods)[M]['params']>;
export type ParsedParams<M extends MethodName> = z.infer<(typeof methods)[M]['params']>;
export type Result<M extends MethodName> = z.infer<(typeof methods)[M]['result']>;

export const Request = z.object({ id: z.number(), method: z.string(), params: z.unknown().optional() });
export type Request = z.infer<typeof Request>;

/** One slice of a request too large for one socket message: the parts of one request arrive in order, and the whole is answered once. */
export const RequestPart = z.object({
  part: z.object({ id: z.number().int(), index: z.number().int().nonnegative(), count: z.number().int().positive(), data: z.string() }),
});
export type RequestPart = z.infer<typeof RequestPart>;

// data carries the structured half of an error: a refused move's refusal, the end of what a failed child printed
export const ErrorFrame = z.object({ code: z.string(), message: z.string(), data: z.record(z.string(), z.unknown()).optional() });
export type ErrorFrame = z.infer<typeof ErrorFrame>;

export type Response =
  | { id: number; result: unknown }
  | { id: number; error: ErrorFrame };

export type Event =
  | { event: 'state.patch'; data: { ops: Operation[] } }
  | { event: 'term.output'; data: { id: string; data: string } }
  | { event: 'term.resync'; data: { id: string; screen: string } }
  | { event: 'repo.changed'; data: { id: string } }
  | { event: 'mobile.phones'; data: { phones: PhoneSession[] } }
  | { event: 'app.show'; data: AppShow }
  | { event: 'machines.limitHit'; data: LimitHit };

// a caller from another machine says what it calls this home and which machine it is on, for the words the daemon makes for its calls
export const Hello = z.object({ token: z.string(), home: z.string().optional(), me: MachineId.optional() });
// the close code for a socket the proxy brought from a tailnet login the fleet does not accept
export const LOGIN_REFUSED = 4403;
// the close code for a phone socket that carries no pass cookie: the page has to be opened from the QR code again
export const UNPAIRED = 4402;

