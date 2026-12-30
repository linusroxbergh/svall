import { z } from 'zod';
import { Portrait } from './portraits.js';
import { MachineId } from './ids.js';
import { LeftBehind, MachineLink, Moving, Placement } from './placement.js';

export const AgentStatus = z.enum(['working', 'idle', 'blocked', 'done']);
export type AgentStatus = z.infer<typeof AgentStatus>;

export const PrState = z.enum(['draft', 'open', 'approved', 'changes', 'merged', 'closed']);
export type PrState = z.infer<typeof PrState>;

export const LinkKind = z.enum([
  'pr', 'issue', 'github', 'gitlab', 'linear', 'jira', 'confluence', 'notion', 'slack',
  'figma', 'sentry', 'datadog', 'vercel', 'gdocs', 'gdrive', 'npm', 'loom',
  'trello', 'asana', 'discord', 'youtube', 'stackoverflow', 'miro', 'dropbox', 'mentimeter', 'claude', 'other',
]);
export type LinkKind = z.infer<typeof LinkKind>;

export const ContextKind = z.enum([...LinkKind.options, 'file', 'folder']);
export type ContextKind = z.infer<typeof ContextKind>;

export const ContextItem = z.object({
  kind: ContextKind,
  ref: z.string(),
  label: z.string(),
  // auto items come from the branch and are rebuilt with it; scribe items come from the transcript
  source: z.enum(['manual', 'auto', 'scribe']),
  pinned: z.literal(true).optional(),
  prState: PrState.optional(),
});
export type ContextItem = z.infer<typeof ContextItem>;

// a revive types the session id into a shell, so only the id shapes the agents make are trusted: Claude Code's and
// Codex's UUIDs, OpenCode's ses_ ids
export const isSessionId = (v: string): boolean =>
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|ses_[0-9a-f]{12}[0-9A-Za-z]{14})$/i.test(v);

/** Whether an agent's record lets it sleep and resume: a session to resume and the transcript it resumes from. The machine
 *  it runs on still checks the agent's process and that the transcript is there. */
export const resumable = (a?: { sessionId: string; transcriptPath?: string }): boolean => !!a && isSessionId(a.sessionId) && !!a.transcriptPath;

export const AgentKind = z.enum(['claude', 'codex', 'opencode']);
export type AgentKind = z.infer<typeof AgentKind>;

export const AGENT_LABEL: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
/** Each agent CLI's own update to its latest release, however it was installed; it runs unattended. */
export const AGENT_UPDATE: Record<AgentKind, string> = { claude: 'claude update', codex: 'codex update', opencode: 'opencode upgrade' };
/** What logs each agent in, in a terminal. */
export const AGENT_LOGIN: Record<AgentKind, string> = { claude: 'claude auth login', codex: 'codex login', opencode: 'opencode auth login' };
/** The agents `run` updates, as their updates joined by &&; none for any other command. */
export function updatesIn(run: string): AgentKind[] | undefined {
  const kinds = run.split(' && ').map((c) => AgentKind.options.find((k) => AGENT_UPDATE[k] === c));
  return kinds.every((k) => k !== undefined) ? kinds : undefined;
}
/** What a check's sentence says before the command it leaves to this Mac; agent updates there are each joined by `, then `. */
export const ON_THIS_MAC = 'on this Mac, run ';
/** The agents a check's sentence leaves to update on this Mac. */
export function updatesHere(said: string): AgentKind[] | undefined {
  const at = said.lastIndexOf(ON_THIS_MAC);
  return at < 0 ? undefined : updatesIn(said.slice(at + ON_THIS_MAC.length).split(';')[0].split(', then ').join(' && '));
}
// the models each CLI's --model takes, that Settings offers; OpenCode's are a provider's, left to its config
export const MODELS: Record<AgentKind, string[]> = { claude: ['haiku', 'sonnet', 'opus', 'fable'], codex: ['gpt-6-luna', 'gpt-6-astra', 'gpt-6-sol'], opencode: [] };

// where a session a fresh start left behind stays: its transcript, or OpenCode's own store, which Svall's log only mirrors
export const keptSession = (a: { kind: AgentKind; sessionId: string; transcriptPath?: string }): string =>
  `old session ${a.sessionId} kept ${a.kind === 'opencode' || !a.transcriptPath ? `in ${AGENT_LABEL[a.kind]}` : `at ${a.transcriptPath}`}`;

export const CONTEXT_NOTICE_PCT = 60;
export const ContextNoticePct = z.number().int().min(0).max(100);

export const Agent = z.object({
  kind: AgentKind,
  sessionId: z.string(),
  // codex names its rollout only once the file exists, so a session can start without one
  transcriptPath: z.string().optional(),
  status: AgentStatus,
  contextPct: z.number().optional(),
  // this session has received its context reminder, even if usage drops again
  contextTold: z.literal(true).optional(),
  // a redacted preview of the latest Stop, cleared when work resumes
  outcome: z.string().max(240).optional(),
  model: z.string().optional(),
  brief: z.string().optional(),
  // what a blocked agent asked, from the notification that blocked it, or why an API error ended its turn
  prompt: z.string().optional(),
  // names the question a blocked agent is on, so an answer meant for an earlier one is refused
  promptId: z.string().optional(),
  // the turn ended with background agents or shells still running, and one ending starts a new turn
  background: z.literal(true).optional(),
  // the background work is shells alone, a server or a watcher that may never end, so the turn reads done once the agent rests
  shellsOnly: z.literal(true).optional(),
  // task ids of the monitors the session started (Claude Code's Monitor, Codex's yielded commands, OpenCode's background shells), which are listed as
  // background shells but watch on without a turn
  monitors: z.array(z.string()).optional(),
  // subagents with a permission request open; Claude Code's notification that blocks never says whose it is
  asking: z.array(z.string()).optional(),
  // the subagents running, by id
  subagents: z.array(z.string()).optional(),
  // the tool the main thread last asked permission for, whose run alone answers the question
  askedTool: z.string().optional(),
  // that request in a line: Bash's command, the file Edit, MultiEdit or Write changes, the URL WebFetch reads, or the tool's name
  askedFor: z.string().optional(),
  // the newest prompt Claude Code accepted, from its UserPromptSubmit hook; the transcript lands after it, so the last
  // command reads this until then
  lastPrompt: z.object({ id: z.string(), text: z.string(), at: z.number() }).optional(),
  // the highest number among the open asks the agent was last reminded of
  asksTold: z.number().int().optional(),
  lastActivityAt: z.number(),
  // the agent process the session runs in; a `claude -p` nested inside it shares the robot, not the process
  pid: z.number().int().optional(),
  // the launch flags a resume repeats, as ps showed the process at its start; what a dormancy without ps resumes with
  flags: z.array(z.string()).optional(),
  // when the rest began of an agent a quit, reboot or crash ended at rest: inside the idle limit it resumes at the next
  // start, and until its next prompt the limit runs from here
  restingSince: z.number().optional(),
});
export type Agent = z.infer<typeof Agent>;

/** When an agent last did anything: a resume that keeps its rest is not something it did. */
export const lastActive = (a: Agent): number => a.restingSince ?? a.lastActivityAt;

export const Repo = z.object({
  root: z.string(),
  mainRoot: z.string(),
  branch: z.string(),
  isWorktree: z.boolean(),
});
export type Repo = z.infer<typeof Repo>;

export const BrowserTab = z.object({ id: z.string().min(1), url: z.string(), title: z.string() });
export type BrowserTab = z.infer<typeof BrowserTab>;

// the tabs of a robot's browser, kept here so they outlive the app; active is the one on screen
export const Browser = z.object({ tabs: z.array(BrowserTab), active: z.string().optional() });
export type Browser = z.infer<typeof Browser>;

export const Cell = z.object({ x: z.number().int(), y: z.number().int() });
export type Cell = z.infer<typeof Cell>;
export const Size = z.object({ w: z.number().int().min(4), h: z.number().int().min(3) });
export type Size = z.infer<typeof Size>;

export const Island = z.object({
  id: z.string(), name: z.string(), description: z.string(), instructions: z.string(), context: z.array(ContextItem),
  // the bare urls of scribe links a person took off, which the scribe leaves off until one is added by hand
  removedLinks: z.array(z.string()).optional(),
  position: Cell, size: Size, seed: z.number().int(),
  // a folded island is off the map and holds no ground; a folded mission control keeps its row
  collapsed: z.boolean().optional(),
  kind: z.literal('home').optional(),
  // set by a person's edit; absent, the scribe may rewrite it
  descriptionSource: z.literal('manual').optional(),
  // its place in the list, set by a sidebar drag or a rename; islands without one follow, by name
  order: z.number().int().optional(),
  // where its new robots start, `~/` for the home of whichever machine starts one
  folder: z.string().optional(),
  // set by a person's edit; absent, the scribe may rewrite it
  folderSource: z.literal('manual').optional(),
});
export type Island = z.infer<typeof Island>;

// the order islands are listed in; home sorts last so the next-island key reaches it after every other island
export const byIslandOrder = (a: Island, b: Island): number =>
  Number(a.kind === 'home') - Number(b.kind === 'home') || (a.order ?? Infinity) - (b.order ?? Infinity)
  || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

export const HomeAction = z.object({ label: z.string().min(1), prompt: z.string().min(1) });
export type HomeAction = z.infer<typeof HomeAction>;

// where a new robot starts when it has no robot beside it to take a directory from
export const DEFAULT_CWD = '~';

// the home island's crew cwd, the command a button types to start an agent, its model, and the buttons themselves
export const Home = z.object({
  cwd: z.string().default('~/.svall/home'),
  command: z.string().default('claude --model opus'),
  // the model the crew runs; absent, the CLI picks its own
  model: z.string().optional(),
  actions: z.array(HomeAction).default([
    { label: 'update info', prompt: '/svall-update-info' },
    { label: 'status', prompt: '/svall-status' },
    { label: 'retro', prompt: '/svall-retro' },
  ]),
});
export type Home = z.infer<typeof Home>;
export const defaultHome = (): Home => Home.parse({});

// why a resume could not bring a terminal back, kept while it lies dormant and cleared once it next comes up
const ResumeError = z.string().optional();

// one terminal of a robot: its directory, its live tmux ids while it has a window, and the
// command that brings its session back once it has none
export const TerminalSlot = z.object({
  cwd: z.string(),
  tmux: z.object({ windowId: z.string(), paneId: z.string() }).optional(),
  agent: Agent.optional(),
  unread: z.boolean(),
  // interrupted: the agent was ended mid-turn or on a question, so it resumes as the fleet starts and is told what was lost
  revive: z.object({ command: z.string(), interrupted: z.literal(true).optional() }).optional(),
  resumeError: ResumeError,
});
export type TerminalSlot = z.infer<typeof TerminalSlot>;

// a question the robot recorded for its user; n is its number for good
export const Ask = z.object({ n: z.number().int().min(1), label: z.string(), text: z.string(), at: z.number() });
export type Ask = z.infer<typeof Ask>;
export const AskRef = z.object({ n: z.number().int().min(1), label: z.string() });
export type AskRef = z.infer<typeof AskRef>;
// next, the number the next ask takes; settled, the newest, shown until the next send; lifted, legacy hashes from the scribe;
// sent, the user's last message on them and the robot's reply to it
export const Asks = z.object({
  next: z.number().int().min(1),
  open: z.array(Ask),
  settled: z.array(Ask.omit({ text: true })).optional(),
  lifted: z.array(z.string()).optional(),
  sent: z.object({
    text: z.string(), labels: z.array(AskRef), at: z.number(),
    delivery: z.enum(['queued', 'delivered', 'failed']), deliveredAt: z.number().optional(), error: z.string().optional(),
    // the pane and agent session it was sent to, without which a held message is dropped; the prompt the agent had then
    paneId: z.string().optional(), sessionId: z.string().optional(), lastPromptId: z.string().optional(),
    reply: z.object({ text: z.string(), at: z.number() }).optional(),
  }).optional(),
});
export type Asks = z.infer<typeof Asks>;

// Only the current checkpoint travels as text. Older notes and transcripts stay on their original machine.
const Checkpoint = z.object({
  at: z.number(), kind: AgentKind, sessionId: z.string(), transcriptPath: z.string(), file: z.string(), machine: MachineId.optional(),
});

// a robot is its main terminal and all it knows beside it; its second terminal is a side shell beside the main one
export const Robot = TerminalSlot.extend({
  id: z.string(),
  islandId: z.string(),
  cell: Cell,
  name: z.string(),
  note: z.string(),
  archiveSummary: z.string().optional(), // a hand-edited summary survives a restore and the next archive
  // set by a person's edit; absent, the scribe may rewrite it
  noteSource: z.literal('manual').optional(),
  portrait: Portrait,
  // the id of its board column; absent, or naming a column since deleted, it sits in the first
  column: z.string().optional(),
  // set by a hand move; absent, the scribe may place it
  columnSource: z.literal('manual').optional(),
  // the number of its robot-NN.svg in the desktop app's public/robots; absent, its portrait picks one
  figure: z.number().int().min(1).optional(),
  // coordinates other robots, by the fleet's leadership settings
  leader: z.literal(true).optional(),
  // started by a leader, or by a robot that was itself delegated, which the leaders' cap counts
  delegated: z.literal(true).optional(),
  // the tmux pane's own path when last read; cwd moves with it only when it changes, so a restart keeps where the hooks put it
  panePath: z.string().optional(),
  repo: Repo.optional(),
  context: z.array(ContextItem),
  // the bare urls of scribe and branch links a person took off, which neither adds back until one is added by hand
  removedLinks: z.array(z.string()).optional(),
  // the pane's last output, kept current only while the robot has no agent
  shell: z.object({ lastOutputAt: z.number() }),
  // the window runs codex and no hook has come from it: codex skips a hook until it is trusted, without a word
  hint: z.enum(['codex-silent']).optional(),
  // that codex runs on Codex's shared server, whose hooks carry whichever terminal started it and are dropped
  codexDaemon: z.literal(true).optional(),
  browser: Browser.optional(),
  second: TerminalSlot.optional(),
  // the machine running it; absent, the one holding the state
  machine: MachineId.optional(),
  placement: Placement.optional(),
  moving: Moving.optional(),
  // the home move that sent this robot of mission control ahead, which only a landed move or a drag clears: one that stopped leaves it away
  sentAhead: z.string().optional(),
  left: LeftBehind.optional(),
  // its place among the starred, lowest first; absent, it is not starred
  star: z.number().int().optional(),
  // the robot that ran `svall robot new` for it
  startedBy: z.string().optional(),
  // a report owed to robot `to` on the request whose text begins as `says`, the first after prompt `after`, robot `to`'s
  // message when tagged. The header's sender is saved at send time in case of a rename. Older headers used the id in `to`.
  // queued, its message waits in svalld's memory to go in; prompt, the one that began it; asked, the
  // robot's blocked spell is reported; resumed, a quit cut the request short and the resume's note carries it on
  report: z.object({
    to: z.string(), after: z.string().optional(), tagged: z.literal(true).optional(), sender: z.string().optional(),
    says: z.string().optional(), queued: z.literal(true).optional(),
    prompt: z.string().optional(), asked: z.literal(true).optional(), resumed: z.literal(true).optional(), handoverAt: z.number().optional(),
  }).optional(),
  // lines owed to this robot, oldest first, which svalld types in as its prompt line frees; end, a line that closes a report
  inbox: z.array(z.object({ from: z.string(), text: z.string(), end: z.literal(true).optional() })).optional(),
  // robot messages typed in since prompt `user`, the user's; held, the question shown while the next ones wait on the user
  relayed: z.object({ n: z.number().int(), user: z.string().optional(), held: z.string().optional() }).optional(),
  asks: Asks.optional(),
  checkpoint: Checkpoint.extend({ note: z.string() }).optional(),
  history: z.array(Checkpoint).optional(),
  // Written before closing the old pane. Until the new session takes the note the old resume is authoritative.
  handover: z.object({
    phase: z.enum(['waiting', 'closing', 'starting']), from: z.string(), note: z.string(), at: z.number(),
    original: TerminalSlot.optional(), pids: z.array(z.number().int().positive()).optional(),
  }).optional(),
  handoverError: z.string().optional(),
});
export type Robot = z.infer<typeof Robot>;

// a column of the board the whole fleet shares; its id outlives a rename
export const Column = z.object({ id: z.string().min(1), name: z.string().min(1) });
export type Column = z.infer<typeof Column>;

export const defaultColumns = (): Column[] => [
  { id: 'todo', name: 'To do' }, { id: 'doing', name: 'In progress' }, { id: 'review', name: 'In review' }, { id: 'done', name: 'Done' },
];

// a retro run's stage; kept here rather than in retro.ts, which imports from this module
export const RetroStage = z.enum(['planned', 'reading', 'judging', 'done', 'failed', 'interrupted']);
export type RetroStage = z.infer<typeof RetroStage>;

/** The state.json schema this release reads and writes, which a worker's link has to share with its home. */
export const STATE_SCHEMA_VERSION = 13;

// Only the index travels in fleet snapshots. The home keeps the private transcript and resume data.
export const Archived = Robot.pick({ id: true, name: true, figure: true, portrait: true, machine: true }).extend({
  key: z.string().uuid(), at: z.number(), origin: z.object({ id: z.string(), name: z.string() }),
  kind: AgentKind, files: z.number(), summary: z.string(), source: z.enum(['note', 'scribe', 'manual']),
  repoRoot: z.string().optional(), // as its machine names it
});
export type Archived = z.infer<typeof Archived>;

// Older clients still read and write agreed and subleaders. The role itself is now enough to enable leadership.
// builtinOff, leaders get no built-in instructions; personal, the user's own for them;
// cap, the most delegated robots an island takes
export const Leadership = z.object({
  agreed: z.literal(true).optional(), builtinOff: z.literal(true).optional(), personal: z.string().optional(),
  subleaders: z.literal(true).optional(), cap: z.number().int().min(1).optional(),
});
export type Leadership = z.infer<typeof Leadership>;

export const FleetState = z.object({
  version: z.literal(STATE_SCHEMA_VERSION),
  // the name fleet.json gives the fleet; absent, its directory names it
  name: z.string().optional(),
  islands: z.record(z.string(), Island),
  robots: z.record(z.string(), Robot),
  archived: z.record(z.string(), Archived).optional(),
  machines: z.record(MachineId, MachineLink).optional(),
  home: Home.prefault({}),
  defaultCwd: z.string().default(DEFAULT_CWD),
  // the scribe is switched off: no automatic pass runs and a sweep is refused
  scribeOff: z.literal(true).optional(),
  // a new fleet's automatic passes wait until the user turns the scribe on or off
  scribeAsk: z.literal(true).optional(),
  // the board's columns, left to right; never empty
  columns: z.array(Column).min(1).default(defaultColumns),
  // the scribe's passes place no robot on the board
  placingOff: z.literal(true).optional(),
  // a fleet's passes place no robot until the user turns placing on or off
  placingAsk: z.literal(true).optional(),
  // the last automatic or swept pass that failed, cleared by the next one that succeeds; `machine`: the worker a robot's pass
  // ran on and failed on, none for the home's own
  scribeError: z.object({ message: z.string(), at: z.number(), machine: MachineId.optional() }).optional(),
  // no robot is told to work in a worktree
  worktreesOff: z.literal(true).optional(),
  leadership: Leadership.optional(),
  // percent used before the main agent gets a reminder. Absent means CONTEXT_NOTICE_PCT, zero disables it
  contextNoticePct: ContextNoticePct.optional(),
  // an agent idle this many hours is ended and its robot left dormant, to be resumed on revive;
  // 0 keeps every agent running, and absent is DORMANT_AFTER_HOURS
  dormantAfterHours: z.number().int().min(0).optional(),
  // the agent mission control's crew and `svall robot new --run` start by default
  mainAgent: AgentKind.optional(),
  newRobotStart: z.enum(['agent', 'shell']).optional(),
  svallPermissions: z.boolean().optional(),
  // the agent CLIs svalld finds on its PATH
  agentsFound: z.array(AgentKind).optional(),
  codexModels: z.array(z.string()).optional(),
  // the agent the scribe runs: fleet.json's scribe.agent, else the main agent
  scribeAgent: AgentKind.optional(),
  // true even when the explicitly chosen agent happens to match the main one
  scribeAgentPinned: z.boolean().optional(),
  // the model the scribe runs; absent, the CLI picks its own
  scribeModel: z.string().optional(),
  // the retro svalld is running or just ran, the tokens it has used, and the robot that started it
  retro: z.object({ run: z.string(), stage: RetroStage, done: z.number().int(), total: z.number().int(), used: z.number().int().optional(), robot: z.string().optional() }).optional(),
});
export type FleetState = z.infer<typeof FleetState>;

export const starredOf = (f: FleetState): Robot[] =>
  Object.values(f.robots).filter((c) => c.star !== undefined).sort((a, b) => a.star! - b.star!);

export const columnOf = (f: Pick<FleetState, 'columns'>, c: Pick<Robot, 'column'>): Column =>
  f.columns.find((k) => k.id === c.column) ?? f.columns[0];

// placing rides the scribe's passes and, like the scribe, waits on the user's first answer
export const placingOn = (f: Pick<FleetState, 'placingOff' | 'placingAsk'>): boolean => !f.placingOff && !f.placingAsk;

export const DORMANT_AFTER_HOURS = 12;

export const emptyState = (): FleetState => ({ version: STATE_SCHEMA_VERSION, islands: {}, robots: {}, home: defaultHome(), defaultCwd: DEFAULT_CWD, scribeAsk: true, columns: defaultColumns(), placingAsk: true });
