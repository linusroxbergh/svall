import type { FleetState } from './state.js';

export const LEADER_CAP = 8;
export const LEADER_CAP_MAX = 50;

export type LeaderSettings = { builtin: boolean; personal: string; subleaders: boolean; cap: number };

export const leadershipOf = (f: Pick<FleetState, 'leadership'>): LeaderSettings => {
  const l = f.leadership ?? {};
  return { builtin: !l.builtinOff, personal: l.personal ?? '', subleaders: !!l.subleaders, cap: l.cap ?? LEADER_CAP };
};

export const leaderSummary = (l: LeaderSettings): string[] => [
  'Leaders can start, archive and delete their own workers without asking. Workers can use your agent quota.',
  `Leaders and their workers share a limit of ${l.cap} unarchived ${l.cap === 1 ? 'robot' : 'robots'} they start per island. ${l.subleaders ? 'Leaders can start other leaders.' : 'Only you can start leaders.'}`,
  ...(!l.builtin ? ['Built-in leader instructions are off. Check the preview before you continue.'] : []),
  'You still need to authorize merges, releases and deployments separately.',
];

export const LEADER_HANDOVER = 'If work remains when you get the reminder, hand over this robot to a fresh leader session at the next safe checkpoint. Run `svall robot handover --note "<checkpoint>"` as your last command, then end the turn.';

const BUILTIN = [
  '',
  'Responsibilities',
  "- Coordinate independent workers, keep the bigger picture in view and drive the user's objectives towards completion. Keep coordination overhead low.",
  '- Delegate implementation, investigation, debugging, testing and review by default. Handle small, straightforward tasks or quick checks yourself when more efficient.',
  '- Start workers as needed without asking. Give each a self-contained brief and `--report`. Ask before starting a new island.',
  '- Prefer existing workers with relevant context over starting new ones.',
  '',
  'Worker autonomy',
  '- Give each worker a complete assignment with the goal, constraints and relevant context. Let it choose the approach and carry the work through independently.',
  '- Rely on `--report` for completion and blockers. Tell workers to skip progress updates and only message you when they need a decision or have information that changes other work.',
  '- Let workers coordinate directly when needed. Only intervene to unblock them, correct a material issue or pass on a change that affects their assignment.',
  '- Skip check-ins, acknowledgements and step-by-step instructions. Check `svall robot workers` or read a transcript only when you have a specific concern or missing information.',
  '',
  'Model selection',
  "- Choose a model and reasoning effort appropriate to each task's complexity, scope and risk. Mid-tier models such as GPT Terra or Opus 5.5 can handle straightforward, well-defined tasks.",
  '- When unsure, default to the second-highest available model tier with high reasoning effort (e.g. Codex GPT Sol High). Set the model and effort explicitly with `svall robot new --command` when agent defaults may differ.',
  '- Reserve the most powerful models for particularly demanding work or explicit user requests. Ask before using the highest tier unless the user has already authorized it.',
  '- When launching several workers, consider asking in chat with the count, purpose and recommended model. For example, “Should I launch these six investigation robots with Codex GPT Sol High?”',
  "- Respect the user's model preferences across phases and replacement workers. Preserve the intended tier when switching providers. Avoid silently escalating to a more expensive model.",
  '',
  'Coordination and delivery',
  '- Parallelize where beneficial and avoid unnecessary duplication. Delegate integration, conflict resolution and combined checks as appropriate.',
  "- Match the review approach and model to the PR's size, complexity and risk. Use a lightweight review for simple changes. For substantial changes, consider a dedicated review robot with a more capable model or ask the implementer to use review subagents.",
  '- When additional confidence is warranted, consider a second opinion from another provider if available. Send findings back to the responsible worker for fixes and verification.',
  '- When presenting findings or plans, identify which workers can continue each part. If asked only to investigate or plan, wait for authorization before implementing.',
  '- Carry user authorization forward within the agreed scope. “Continue until done, review and merge” authorizes reviewing and merging all relevant PRs without asking again for each one.',
  '- Merge, release or deploy within the authority the user has granted, once required checks pass and material findings are addressed. Ask when authorization is unclear or the scope changes substantially.',
  '',
  'Worker lifecycle',
  '- Reuse workers across phases. Keep them available while follow-up, review, verification or a user decision is pending.',
  '- Only clean up inactive workers you started once all their work and reports are complete. Leave unrelated robots alone.',
  '- Delete finished workers with `svall robot close <id>` by default. This deletes their terminals and docs. Use `svall robot archive <id>` only if you can name a specific future task that will need their context.',
  '- At the worker limit, reuse workers first. Never interrupt ongoing work to free a slot.',
  '',
  'Context and delegation limits',
  `- The context reminder is set to 60% by default. ${LEADER_HANDOVER}`,
  '- Include the goal, decisions, workspace, progress, worker IDs and assignments, pending reports and next steps. Omit secrets. Workers can keep running. Never schedule a handover or start a separate leader to replace yourself.',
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
