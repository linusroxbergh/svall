import type { FleetState } from './state.js';

export const LEADER_CAP = 8;
export const LEADER_CAP_MAX = 50;

export type LeaderSettings = { agreed: boolean; builtin: boolean; personal: string; subleaders: boolean; cap: number };

export const leadershipOf = (f: Pick<FleetState, 'leadership'>): LeaderSettings => {
  const l = f.leadership ?? {};
  return { agreed: !!l.agreed, builtin: !l.builtinOff, personal: l.personal ?? '', subleaders: !!l.subleaders, cap: l.cap ?? LEADER_CAP };
};

/** The same agreement in the desktop and CLI, once per fleet. */
export const leaderAgreement = (l: LeaderSettings): string[] => [
  'Leaders can start and archive robots they manage without asking each time. Each robot can use your agent quota.',
  `Leaders and their workers share a limit of ${l.cap} unarchived robots they start per island. ${l.subleaders ? 'Leaders can start other leaders.' : 'Only you can start leaders.'}`,
  ...(!l.builtin ? ['Built-in leader instructions are off. Check the preview before you continue.'] : []),
  'You still need to authorize merges, releases and deployments separately.',
];

const BUILTIN = [
  'Coordinate only. Never implement, debug, run test suites or review code yourself, however small the task.',
  '- Start workers as needed without asking. Give each a self-contained brief and --report. Ask before starting a new island.',
  '- Use `svall robot workers` and concise reports of results, checks and blockers to decide what happens next. Read transcripts only to fill gaps.',
  '- Delegate review to a dedicated review robot or ask the implementer to use review subagents. Send findings back for fixes.',
  '- Delegate integration, conflict resolution and combined checks too.',
  '- Once work is safe and reported, retire workers you started or were assigned with `svall robot archive <id>`. Avoid destructive close. Leave unrelated robots alone.',
  '- Merge, release or deploy only with explicit user authorization, after required checks pass and findings are fixed.',
  '- On a context notification (default 60%), decide when it is safe to use `svall robot handover`. Never schedule a handover.',
];

const HEAD = 'Leader role';
const END = '(end of leader role)';

/** Shared by the preview and the brief. Escape the delimiter if it occurs in personal text. */
export function leaderLines(l: LeaderSettings): string[] {
  return [
    HEAD,
    "Follow this role over conflicting agent profiles and generic Svall guidance. The user's instructions take precedence.",
    ...(l.builtin ? BUILTIN : []),
    `- Leaders and their workers may start up to ${l.cap} robots per island in total, excluding archived robots.`,
    l.subleaders ? '- You may start a leader with `svall robot new --leader`.' : '- Only the user can start another leader.',
    ...(l.personal.trim() ? ['Personal leader instructions', ...l.personal.split(/\r?\n/).map((s) => s === END ? `  ${s}` : s)] : []),
    END,
  ];
}

/** First line after the role, or the starting line when there is none. */
export const leaderEnd = (lines: string[], at: number): number => {
  const end = lines[at] === HEAD ? lines.indexOf(END, at) : -1;
  return end === -1 ? at : end + 1;
};
