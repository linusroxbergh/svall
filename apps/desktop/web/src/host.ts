import { aside, MachineRecord, notNeeded, tierOf, type FleetAgents, type MachineId, type SetupRow, type Tier } from '@svall/protocol';
import type { Bridge, HostArgs, HostOp, HostStep, MachineRow } from './bridge.js';
import type { AppState, AppStore } from './store/index.js';

export { keyLabel, keyMask } from '@svall/protocol';

// a value the shell said was a token is never shown, kept or logged, whatever step carried it
const TOKEN = /(token["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi;
const TOKEN_FLAG = /(--token[ =])[^\s"']+/gi;

export function withoutTokens(text: string): string {
  return text.replace(TOKEN, '$1…').replace(TOKEN_FLAG, '$1…');
}

// where a sentence ends and what a tool said of it begins
// what the CLI said apart comes on an indented next line; an unindented one is still its own words
const RAW_AT = /: Command failed:|Command failed:| exited \d+:|: ssh could not reach|\bssh: |within \d+ms:|\n(?=[ \t]+\S)/;

/** A text that carries no `raw` of its own, cut where a tool's words begin: the sentence before them, and them behind it. */
export function splitRaw(text: string): { line: string; raw?: string } {
  const at = RAW_AT.exec(text);
  if (!at) return { line: withoutTokens(text) };
  const line = text.slice(0, at.index).replace(/[\s:]+$/, '');
  return { line: line ? withoutTokens(line) : 'Something went wrong on the machine', raw: withoutTokens(text.slice(at.index).replace(/^[\s:]+/, '')) };
}

/** A refusal as `Said` takes it: the sentence before a `; ` its line, what follows its fix, and a tool's words its raw. */
export const splitSaid = (text: string, raw?: string): { line: string; fix?: string; raw?: string } => {
  const { line: said, raw: told } = splitRaw(text);
  const at = said.indexOf('; ');
  const fix = at < 0 ? '' : said.slice(at + 2);
  return { line: at < 0 ? said : said.slice(0, at), ...(fix && { fix: fix[0].toUpperCase() + fix.slice(1) }), raw: raw ? withoutTokens(raw) : told };
};

/** The machines this Mac knows: each one's name by its id. */
export type MachineNames = Record<string, string>;

export const machineNames = (machines: MachineRow[] = []): MachineNames => Object.fromEntries(machines.map((m) => [m.id, m.name]));

// an id says nothing to a person; one inside a path names a file, and stays
const UUID = '(?<!/)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?!\\.\\w|/)';
const ids = (pattern: string) => new RegExp(pattern.replaceAll('UUID', UUID), 'gi');

/** A step's words with a machine this Mac knows by its name, any other as another machine, and no other id. */
function withoutIds(text: string, names: MachineNames): string {
  const machine = (id: string) => names[id] ?? 'another machine';
  return text
    .replace(ids(' \\(UUID\\)'), '')
    .replace(ids('\\banswered with fleetId UUID, not UUID'), 'answered for another fleet')
    .replace(ids('\\banswered with machineId (UUID), not UUID'), (_, id: string) => `answered as ${machine(id)}`)
    .replace(ids('\\bmachine (UUID)'), (_, id: string) => machine(id))
    // an id said anywhere else is a known machine's name, or nothing
    .replace(ids('\\s?(UUID)'), (all: string, id: string) => (names[id] ? all.replace(id, names[id]) : ''));
}

export const plainStep = (text: string, names: MachineNames): string => withoutIds(withoutTokens(text), names);

/** What the CLI says of this machine, as a window on it says it. */
export const onThisMac = (text: string): string => text.replace(/\bthis machine\b/g, 'this Mac').replace(/\bThis machine\b/g, 'This Mac');

export const cdLine = (dir: string): string => `cd '${dir.replaceAll("'", "'\\''")}'`;
/** The folder a `cd` line goes to, as `cdLine` quotes it; none for any other command. */
export const cdDir = (run: string): string | undefined => /^cd '((?:[^']|'\\'')*)'$/.exec(run)?.[1].replaceAll("'\\''", "'");

/** Whether this Mac has an ssh route to the machine `name`, as far as its list says: a list not read, or not readable, says nothing against one. */
export const hasRoute = (s: Pick<AppState, 'machines' | 'machinesError'>, name: string): boolean =>
  s.machines === undefined || !!s.machinesError || !!s.machines.find((m) => m.name === name)?.ssh;

const plainRow = (event: HostStep, names: MachineNames): HostStep => ({
  step: event.step, status: event.status,
  ...(event.detail ? { detail: plainStep(event.detail, names) } : {}),
  ...(event.action ? { action: plainStep(event.action, names) } : {}),
  ...(event.run ? { run: event.run } : {}),
  ...(event.say ? { say: plainStep(event.say, names) } : {}),
  ...(event.forward ? { forward: event.forward } : {}),
  ...(event.tick ? { tick: event.tick } : {}),
  ...(event.gap ? { gap: event.gap } : {}),
  ...(event.here ? { here: event.here } : {}),
  ...(event.raw ? { raw: withoutTokens(event.raw) } : {}),
  ...(event.offer ? { offer: event.offer } : {}),
});

/** The sections the fine checks are listed under, in the sheet's order, and the steps `svall host …` and a machine's own doctor emit inside each; `on`, named for the machine. */
const PHASES = [
  { phase: 'connect', label: 'Connection', steps: ['name', 'machine', 'ssh', 'master'] },
  { phase: 'prerequisites', label: 'System', steps: ['os', 'home', 'tools', 'space', 'linger', 'git'] },
  {
    phase: 'svall', label: 'Svall', on: true, steps: [
      'release', 'relay', 'upload', 'install', 'tmux', 'uninstall', 'keys', 'service', 'identity', 'enrol', 'systemd', 'launchd', 'launchd plist', 'worker',
      'daemon env', 'daemon node', 'daemon path', 'svalld', 'node', 'path', 'hooks', 'codex hooks', 'codex sandbox', 'opencode plugin', 'hook receiver',
      'config', 'machine id', 'doctor', 'svall',
    ],
  },
  { phase: 'agents', label: 'Agents', on: true, steps: ['claude', 'codex', 'opencode', 'gh', 'versions', 'agents'] },
  // the mirror's report, each row a `mirror:<key>` step
  { phase: 'mirror', label: 'Your agent setup', steps: [] },
  // an upgrade puts the release before back when its probe fails; an add writes the registry after its final probe
  { phase: 'probe', label: 'Final check', steps: ['probe', 'rollback', 'registry'] },
] as const;

export type Phase = (typeof PHASES)[number]['phase'] | 'other';
export type PhaseRows = { phase: Phase; label: string; rows: HostStep[] };

// the checks a machine's own doctor adds that no phase names
const OTHER = { phase: 'other' as const, label: 'Other checks' };

const MIRROR = 'mirror:';
const phaseOf = (step: string): Phase => (step.startsWith(MIRROR) ? 'mirror' : PHASES.find((p) => (p.steps as readonly string[]).includes(step))?.phase ?? 'other');

// the parts of a check or an add in the order svall runs them, each by the steps it reports; a check reads the machine's own
// doctor before its release, agents and system, which an add sets up in that order. `lead`: the part begins with its first step,
// as the machine's own doctor may report a row of a later part, as linger, while it runs
type PlanPart = { label: string; on?: true; lead?: true; steps: readonly string[] };
const stepsOf = (phase: Phase) => PHASES.find((p) => p.phase === phase)!.steps;
const PLAN: Partial<Record<HostOp, PlanPart[]>> = {
  doctor: [
    { label: 'Connection', lead: true, steps: ['master'] },
    { label: 'Svall', on: true, lead: true, steps: ['doctor', 'release', 'worker'] },
    { label: 'Agents', on: true, lead: true, steps: ['versions'] },
    { label: 'System', lead: true, steps: ['space', 'home', 'linger'] },
  ],
  add: [
    { label: 'Connection', steps: stepsOf('connect') }, { label: 'System', steps: stepsOf('prerequisites') }, { label: 'Svall', on: true, steps: stepsOf('svall') },
    { label: 'Agents', on: true, steps: stepsOf('agents') }, { label: 'Final check', steps: stepsOf('probe') },
  ],
};
export type PlanStep = { label: string; state: 'done' | 'fail' | 'now' | 'next' };

/** A running check's or add's parts from the start: one is done, or failed, only once svall has reported it and a later part has
 * begun; until then the part with a step under way, or the last one reported, is under way. None for any other run. */
export function planOf(run: HostRun, machine: string): PlanStep[] {
  const parts = PLAN[run.op];
  if (!parts || !run.running) return [];
  const rows = parts.map((p) => {
    const from = p.lead ? run.steps.findIndex((s) => s.step === p.steps[0]) : 0;
    return from < 0 ? [] : run.steps.slice(from).filter((s) => p.steps.includes(s.step));
  });
  return parts.map((p, i) => {
    const label = p.on ? `${p.label} on ${machine}` : p.label;
    const later = rows.slice(i + 1).some((r) => r.length > 0);
    const mine = rows[i];
    if (mine.some((s) => s.status === 'start') || (mine.length > 0 && !later)) return { label, state: 'now' };
    if (mine.length > 0) return { label, state: mine.some((s) => s.status === 'fail') ? 'fail' : 'done' };
    return { label, state: i === 0 && !rows.some((r) => r.length) ? 'now' : 'next' };
  });
}

/** Each phase once, in the sheet's order with the unknown checks last, its steps in the order they arrived; `machine` names the sections about it. */
export function groupSteps(steps: HostStep[], machine: string): PhaseRows[] {
  return [...PHASES, OTHER].flatMap((p) => {
    const rows = steps.filter((s) => phaseOf(s.step) === p.phase);
    return rows.length ? [{ phase: p.phase, label: 'on' in p ? `${p.label} on ${machine}` : p.label, rows }] : [];
  });
}

/**
 * One `svall host <op>` the page is watching: its steps so far, and the code it ended with. `panel`: the machines panel started
 * it, so no sheet or banner says how it ends; `stopped`: Stop was pressed while it ran; `setup`: no check was made, its steps
 * are that machine's agent setup as svalld answers it.
 */
export type HostRun = { op: HostOp; args: HostArgs; steps: HostStep[]; running: boolean; code?: number; panel?: true; stopped?: true; setup?: MachineId };

export const beginRun = (op: HostOp, args: HostArgs): HostRun => ({ op, args, steps: [], running: true });

/** A step is announced before it runs and named again when it ends: the row is the same row. */
export function applyStep(run: HostRun, event: HostStep, names: MachineNames = {}): HostRun {
  const row = plainRow(event, names);
  if (event.status === 'start' && run.steps.some((s) => s.step === event.step)) return run;
  const at = run.steps.findIndex((s) => s.step === event.step && s.status === 'start');
  const steps = at < 0 ? [...run.steps, row] : run.steps.map((s, i) => (i === at ? row : s));
  return { ...run, steps };
}

export const endRun = (run: HostRun, code: number): HostRun => ({ ...run, running: false, code });

export const rowToStep = ({ key, ...row }: SetupRow): HostStep => ({ step: `${MIRROR}${key}`, ...row });
/** A setup step by what the protocol asks of a row: its key, tick and gap. */
const stepToRow = (s: HostStep): Pick<SetupRow, 'key' | 'tick' | 'gap'> => ({ key: s.step.slice(MIRROR.length), tick: s.tick, gap: s.gap });
/** Whether a setup step stands aside: it runs only on a Mac, or is ticked as not needed there. */
export const asideStep = (s: HostStep): boolean => s.step.startsWith(MIRROR) && aside(stepToRow(s));

/** The run with its mirror rows swapped for `rows`, worded as a step is, where they stood, or added at its end when it had none. */
export function replaceRows(run: HostRun, rows: HostStep[], names: MachineNames = {}): HostRun {
  const at = run.steps.findIndex((s) => s.step.startsWith(MIRROR));
  const rest = run.steps.filter((s) => !s.step.startsWith(MIRROR));
  const plain = rows.map((r) => plainRow(r, names));
  return { ...run, steps: at < 0 ? [...rest, ...plain] : [...rest.slice(0, at), ...plain, ...rest.slice(at)] };
}

export const PHONE = 'mirror:phone';
// the machine's own setup, which installing this Mac's release there runs again
const SETUP = /^svall(-dev)? setup$/;
const FORGET = /\bhost remove \S+ --forget\b/;
const UPGRADE = /\bhost upgrade\b/;
// what a failed row runs again as it ran; an add goes back to its form, a remove to its foot, a home move through its sheet
const RUN_AGAIN = new Set<HostOp>(['upgrade', 'rollback']);

/** Whether a row's box copies a key; a program's box says the machine does not need it. */
export const copiesKey = (row: HostStep): boolean => !!row.tick && !notNeeded(row) && row.step !== PHONE;

export type RowControl = 'tick' | 'update' | 'upgrade' | 'worker' | 'repair' | 'var' | 'forget' | 'terminal' | 'again';

/** The one control a row of `run` offers. `id`: the machine's, once known; `terminal`: one can open for the row; `update`: the row names agents to update. */
export function rowControl(row: HostStep, run: HostRun, { id, terminal, update }: { id?: string; terminal: boolean; update: boolean }): RowControl | undefined {
  // a key the machine has its own of, with none of its keys ticked, is nothing to copy over
  const own = copiesKey(row) && row.status === 'ok' && !row.tick?.on && !row.tick?.ticked?.length;
  if (row.tick && !own) return 'tick';
  if (run.running) return undefined;
  if (update) return 'update';
  const failed = row.status === 'fail';
  if (run.op === 'doctor') {
    // no upgrade from a row while the machine runs a newer release or serves another Mac: a fix that is not an upgrade
    const noUpgrade = run.steps.some((s) => (s.step === 'release' || s.step === 'worker') && s.action && !UPGRADE.test(s.action));
    // setup there puts it right: this fleet's, or a named fleet's, which an upgrade from here writes again
    const bySetup = row.run ? SETUP.test(row.run) : !!row.action && UPGRADE.test(row.action);
    if (row.step === 'release' && failed && !(row.action && !UPGRADE.test(row.action))) return 'upgrade';
    if (row.step === 'worker' && failed && !noUpgrade) return 'worker';
    if (bySetup && run.steps.some((s) => s.step === 'release' && s.status === 'ok') && !noUpgrade) return 'repair';
  }
  if (row.step.startsWith('mirror:var:') && row.status === 'warn' && row.action && id) return 'var';
  // a remove that did not finish offers Forget in its ⋯ menu
  if (run.op !== 'remove' && failed && row.action && FORGET.test(row.action) && id) return 'forget';
  if (row.run && terminal) return 'terminal';
  if (RUN_AGAIN.has(run.op) && !row.action && failed) return 'again';
  return undefined;
}

const STEP_LABEL: Record<string, string> = {
  name: 'Name', machine: 'Machine', relay: 'The home', ssh: 'Login', master: 'Connection', os: 'System', home: 'Home folder', tools: 'Tools',
  space: 'Free space', linger: 'After logout', release: 'Release', upload: 'Upload', install: 'Install', uninstall: 'Uninstall',
  service: 'Services', identity: 'Release there', enrol: 'Worker', seed: 'Your agent setup', claude: 'Claude Code',
  codex: 'Codex', opencode: 'OpenCode', versions: 'Agent versions', probe: 'Final check', rollback: 'Rollback', registry: 'Listed here',
  systemd: 'Background service', launchd: 'Background service', 'launchd plist': 'Service file', worker: 'Worker', 'daemon env': 'Service environment',
  'daemon path': 'Service path', 'daemon node': "Service's Node", svalld: 'Service port', node: 'Node', path: 'PATH',
  gh: 'GitHub CLI', git: 'Git', hooks: 'Agent hooks', 'codex hooks': 'Codex hooks', 'codex sandbox': 'Codex sandbox', 'opencode plugin': 'OpenCode plugin',
  'hook receiver': 'Hook receiver', config: 'Fleet config', agents: 'Agents', doctor: 'Checks there', svall: 'Svall', keys: 'Keys',
  mark: 'Move the home', crew: 'Mission control', checks: 'Last check',
  fleet: 'This fleet', tailscale: 'Tailscale', snapshot: 'First copy of the fleet', join: 'This Mac joins', adopt: 'Takes over', pause: 'Pause',
  copy: 'Copy the fleet', mission: 'Mission control', phone: 'Phone link', workers: 'Other workers', abort: 'Cancel the move', check: 'Check',
};

const AGENT_LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
// a mirror row's key: a server, by agent or plugin, with the project it belongs to after an @; its login; a variable,
// command or file by itself; a subagent's file or a marketplace's list; an agent's own config
const MIRROR_LABEL: [RegExp, (...m: string[]) => string][] = [
  [/^claude:plugin:(.+?):mcp:(.+?)(?:@\/.*)?$/, (plugin, name) => `${name} (plugin ${plugin.split('@')[0]})`],
  [/^(\w+):mcp:(.+?)(?:@\/.*)?$/, (agent, name) => `${AGENT_LABEL[agent] ?? agent} MCP ${name}`],
  [/^oauth:.*?:mcp:(.+?)(?:@\/.*)?$/, (name) => name],
  [/^edited:.*?:mcp:(.+?)(?:@\/.*)?$/, (name) => `${name} as it stands`],
  [/^(?:var|runtime|unreadable):(.+)$/, (name) => name],
  [/^maconly:\w+:(.+)$/, (name) => name],
  [/^claude:plugin:(.+)$/, (plugin) => `plugin ${plugin}`],
  [/^claude:agent:(.+)$/, (file) => `subagent ${file}`],
  [/^claude:marketplace:(.+)$/, (market) => `marketplace ${market}`],
];
const MIRROR_NAME: Record<string, (home: string) => string> = {
  'claude:settings': () => 'settings.json', 'codex:config': () => 'Codex config.toml', 'opencode:config': () => 'OpenCode config', unchecked: () => 'Not checked',
  phone: (home) => `Phone while ${home} is off`,
};

function mirrorLabel(key: string, home: string): string {
  for (const [pattern, label] of MIRROR_LABEL) {
    const m = pattern.exec(key);
    if (m) return label(...m.slice(1));
  }
  return MIRROR_NAME[key]?.(home) ?? key;
}

/** What a step is called in the sheet; one it does not know, as a check the machine's doctor added, by its own name. `home`: the window's name for the fleet's home. */
export const stepLabel = (step: string, home = 'this Mac'): string => (step.startsWith(MIRROR) ? mirrorLabel(step.slice(MIRROR.length), home) : STEP_LABEL[step] ?? step);

/** How a step stands, without the machine the sheet already names when the sentence starts with it, and what a tool said after it. */
export function stepSaid(row: HostStep, machine: string): { line?: string; raw?: string } {
  // the agent setup's rows say the machine's name as part of how they stand, as `albumap has its own`
  const whole = !row.step.startsWith(MIRROR) && row.detail?.startsWith(`${machine} `) ? row.detail.slice(machine.length + 1) : row.detail;
  return whole ? splitRaw(whole) : {};
}

export const OP_TITLE: Record<HostOp, string> = {
  add: 'Add machine', doctor: 'Check', upgrade: 'Upgrade', rollback: 'Roll back', remove: 'Remove', home: 'Move the home', 'home-retry': 'Finish the move', 'home-abort': 'Call off the move', 'home-crew': 'Bring mission control back', join: 'Join',
};

/** A run under way, as the sheet's foot says it: `Checking studio…`. */
export const runningLine = ({ op, args }: Pick<HostRun, 'op' | 'args'>): string => {
  const doing: Record<HostOp, string> = {
    add: `Adding ${args.name}`, doctor: `Checking ${args.name}`, upgrade: `Upgrading ${args.name}`, rollback: `Rolling back ${args.name}`,
    remove: `${args.forget ? 'Forgetting' : 'Removing'} ${args.name}`, home: 'Moving the home', 'home-retry': 'Finishing the move',
    'home-abort': 'Calling off the move', 'home-crew': 'Bringing mission control back', join: 'Joining',
  };
  return `${doing[op]}…`;
};

const STOPPABLE = new Set<HostOp>(['add', 'doctor', 'upgrade', 'rollback', 'remove']);

/** Why no other run on a machine starts now, as one runs at a time; nothing while none runs. */
export const busyLine = ({ host, machines }: Pick<AppState, 'host' | 'machines'>): string | undefined => {
  if (!host?.running) return undefined;
  // a home's upgrade names it by its id
  const name = machineNames(machines)[host.args.name] ?? host.args.name;
  const doing = runningLine({ op: host.op, args: { ...host.args, name } }).slice(0, -1);
  return `${doing}; wait for it to end${STOPPABLE.has(host.op) ? ', or stop it' : ''}`;
};

/** Runs one `svall host …` in the shell, and has the panel follow it; none while another runs, as the shell runs one at a time. */
export function runHost(o: { store: AppStore; bridge: Pick<Bridge, 'send'> }, op: HostOp, args: HostArgs): boolean {
  const s = o.store.getState();
  const busy = busyLine(s);
  if (busy) {
    s.showToast(busy);
    return false;
  }
  s.hostStarted(op, args);
  const { id, ...named } = args;
  o.bridge.send({ type: 'host.start', op, args: id ? { ...named, name: id } : named });
  return true;
}

/** `done`: the run did what it was for and left nothing to fix; `failed`: it did not finish; `next`: the one step the sheet offers; `raw`: what the line rests on, behind details. */
export type RunOutcome = { text: string; raw?: string; done?: true; failed?: true; next?: 'rollback' };

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** Where a row of `op` stands for a person: to do, a note, or fine; an add's and a check's rows are the machine's checks, every other op's a step flow's. */
export const stepTier = (s: HostStep, op: HostOp, fleet: FleetAgents | undefined): Tier => tierOf(s, fleet, op !== 'add' && op !== 'doctor');

/** Whether an add put the machine in the registry: it went through, or its last step listed it. */
export const addedBy = (run: HostRun): boolean => run.code === 0 || run.steps.some((s) => s.step === 'registry' && s.status === 'ok');

/** Whether a remove took the machine off the registry, whatever it left there to clean up. */
export const removedBy = (run: HostRun): boolean => run.op === 'remove' && (run.code === 0 || run.steps.some((s) => s.step === 'registry' && s.status === 'ok'));

/** The run's verdict in one line; `fleet`, the agents its rows are tiered by. */
export function outcomeOf(run: HostRun, fleet?: FleetAgents): RunOutcome {
  const name = run.args.name;
  const todo = run.steps.filter((s) => stepTier(s, run.op, fleet) === 'todo').length;
  // an upgrade puts the release before back on its own; only a rollback that failed leaves one to ask for
  const rollback = run.op === 'upgrade' && run.steps.some((s) => s.step === 'rollback' && s.status === 'fail') ? { next: 'rollback' as const } : {};
  // an upgrade that stopped at a step, or put the release before back, did not finish, whatever it left
  const stopped = run.steps.some((s) => s.status === 'fail') || (run.op === 'upgrade' && run.steps.some((s) => s.step === 'rollback'));
  const upgraded = run.op === 'upgrade' && !stopped;
  // svall itself exits 0 or 1, so any other code is Stop's signal; a run that got its work done before it is told by what it did
  const cut = run.stopped && run.code !== 0 && run.code !== 1;
  if (cut && !(run.op === 'add' && addedBy(run)) && !removedBy(run)) return { text: `${OP_TITLE[run.op]} stopped`, failed: true, ...rollback };
  if ((run.op === 'add' && addedBy(run)) || run.op === 'doctor' || upgraded) {
    if (todo) return { text: `${name} has ${plural(todo, 'thing')} to fix` };
    if (run.code === 0) return { text: `${name} is ready`, done: true };
  }
  if (removedBy(run) && todo) return { text: `${name} has ${plural(todo, 'thing')} to fix` };
  if (stopped) return { text: `${OP_TITLE[run.op]} did not finish`, failed: true, ...rollback };
  const removed = `${name} is ${run.args.forget ? 'forgotten' : 'removed'}`;
  if (cut) return { text: run.op === 'add' ? `${name} is added` : removed };
  if (run.code !== 0) return { text: `${OP_TITLE[run.op]} ended without saying why`, raw: `exit ${run.code}`, failed: true };
  const done: Partial<Record<HostOp, string>> = { rollback: `${name} is rolled back`, remove: removed };
  return { text: done[run.op] ?? `${OP_TITLE[run.op]}: done`, done: true };
}

export const machineName = (value: string): boolean => MachineRecord.shape.name.safeParse(value).success;
export const sshDestination = (value: string): boolean => MachineRecord.shape.ssh.safeParse(value).success;

/** What a terminal on a far home types to run `run` on a machine of that home: a login's port comes back over each hop, and a `cd` is left with a shell there. */
export const overHome = (ssh: string, run: string, forward?: number): string => {
  const there = run.startsWith('cd ') ? `${run}; exec "$SHELL" -l` : run;
  return `ssh -t ${forward ? `-L ${forward}:localhost:${forward} ` : ''}${ssh} '${there.replaceAll("'", "'\\''")}'`;
};

/** The port a login there waits for the browser on, which a forward from this Mac reaches: the row's own, or Codex's 1455. */
export const loginForward = (run: string, forward?: number): number | undefined => forward ?? (/^codex login\s*$/.test(run) ? 1455 : undefined);
