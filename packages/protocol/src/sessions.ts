import { z } from 'zod';
import { Sha256 } from './ids.js';
import { PUSH_STATUSES } from './enums.js';
import type { PushStatus } from './messages.js';
import { shownAgent } from './robot-message.js';
import { AgentKind, type Agent, type AgentStatus, type Robot, type FleetState } from './state.js';

// A robot's second terminal goes by its id and this suffix: its surface and its notification tag.
// Notifier.swift and sw.js spell it out themselves; web test/bridge-swift.test.ts holds them to it
const SECOND = '-2';
export const secondKey = (id: string): string => `${id}${SECOND}`;
export const robotOfKey = (key: string): string => (key.endsWith(SECOND) ? key.slice(0, -SECOND.length) : key);

export const isPushStatus = (s: AgentStatus | undefined): s is PushStatus => (PUSH_STATUSES as readonly string[]).includes(s ?? '');

/** The same guard in the menu, on the home, and just before a worker ends the live agent. */
export function archiveProblem(c: Robot, robots: Record<string, Robot>): string | undefined {
  if (!c.agent?.transcriptPath || (!c.tmux && !c.revive?.command)) return "Nothing to archive: its conversation can't be resumed. Delete it instead.";
  if (Object.values(robots).some(r => r.report?.to === c.id)) return 'Another robot still has to report to this one.';
  const agents = [c, c.second].flatMap(t => (t?.agent ? [t.agent] : []));
  if (c.moving) return 'Moving to another machine.';
  if (c.handover) return 'Handing over.';
  if (agents.some(a => a.status === 'blocked')) return 'Waiting on your answer.';
  if (agents.some(a => a.status === 'working')) return 'Still working. Archive it when it is idle or done.';
  if (agents.some(a => a.background || a.monitors?.length || a.subagents?.length)) return 'Has background work running.';
  if (c.report || c.inbox?.length || c.asks?.sent?.delivery === 'queued') return 'Has messages still to deliver.';
}

// one agent session: a robot's main terminal, or its second one, keyed as above; held, its agent shows the question robot
// messages waiting on the user ask
export type Session = { key: string; robotId: string; term?: 2; agent?: Agent; unread: boolean; held?: true };

export const sessionsOf = (f: FleetState): Map<string, Session> =>
  new Map(Object.values(f.robots).flatMap((c): [string, Session][] => [
    [c.id, { key: c.id, robotId: c.id, agent: shownAgent(c), unread: c.unread, ...(shownAgent(c) !== c.agent && { held: true as const }) }],
    ...(c.second ? [[secondKey(c.id), { key: secondKey(c.id), robotId: c.id, term: 2, agent: c.second.agent, unread: c.second.unread }] as [string, Session]] : []),
  ]));

// a question in a window that is gone waits on nobody
const blockedIn = (slot: { tmux?: unknown } | undefined, agent: Agent | undefined): boolean => Boolean(slot?.tmux) && agent?.status === 'blocked';

/** The robots that need the user, as the phone's list on the home counts them: unread, or asking in a live window while neither moving nor out of reach. */
export const needingUser = (f: FleetState): number => Object.values(f.robots).filter((c) => c.unread || c.second?.unread
  || (!c.moving && (c.machine === undefined || f.machines?.[c.machine]?.reachable !== false) && (blockedIn(c, shownAgent(c)) || blockedIn(c.second, c.second?.agent)))).length;

/** Whether a session has something new to tell: another status, a new question while it stays blocked, or a finish now unread. */
export const isNews = (was: Session | undefined, now: Session): boolean => {
  // the held question going says nothing new of the agent behind it, unless that agent asks
  if (was?.held && !now.held) return now.agent?.status === 'blocked';
  return now.agent?.status !== was?.agent?.status || now.agent?.promptId !== was?.agent?.promptId || (now.agent?.status === 'done' && now.unread && !was?.unread);
};

// the fuller of the robot's contexts: the one nearer to trouble
export const contextPctOf = (c: Robot): number | undefined => {
  const all = [c.agent?.contextPct, c.second?.agent?.contextPct].filter((n): n is number => n !== undefined);
  return all.length ? Math.max(...all) : undefined;
};

/** One file of a carried session as the source read it, by its path under its agent home. */
export const TransferFile = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('file'), path: z.string(),
    mode: z.number().int().nonnegative(), size: z.number().int().nonnegative(), mtimeMs: z.number().int(), sha256: Sha256,
  }),
  z.object({ type: z.literal('symlink'), path: z.string(), target: z.string() }),
]);
export type TransferFile = z.infer<typeof TransferFile>;

/** One agent session, copied exactly: the transcript its terminal recorded and the files its adapter found with it. */
export const TransferSession = z.object({
  robotId: z.string().min(1),
  term: z.literal(2).optional(),
  agent: AgentKind,
  sessionId: z.string().min(1),
  sourcePath: z.string(),
  // the transcript on the destination: the same path under that machine's agent home
  destinationPath: z.string().optional(),
  // the agent home each machine keeps the session under, and the adapter that reads it; `files` are named under the source home
  sourceHome: z.string().optional(),
  destinationHome: z.string().optional(),
  adapter: z.number().int().positive().optional(),
  files: z.array(TransferFile),
});
export type TransferSession = z.infer<typeof TransferSession>;
