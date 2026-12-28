import type { Agent, FleetState, Robot, TerminalSlot } from '@svall/protocol';
import { shownAgent } from '@svall/protocol/robot-message';
import { contextPctOf } from '@svall/protocol/sessions';
import { reportLine } from '@svall/svalld/text';

const sessionState = (s: TerminalSlot, agent: Agent | undefined = s.agent): string =>
  (!s.tmux ? 'dormant' : agent ? agent.status + (s.unread ? '*' : '') : 'shell');

// robot messages held for the user have the main terminal ask the user
export function stateOf(c: Robot): string {
  const main = sessionState(c, shownAgent(c));
  return c.second ? `${main} +${sessionState(c.second)}` : main;
}

/** Why each of a robot's dormant terminals did not resume, where it holds why. */
export function resumeFailures(c: Robot): string[] {
  return ([[c, ''], [c.second, ' (second terminal)']] as const)
    .flatMap(([t, which]) => (t && !t.tmux && t.resumeError ? [`${c.name}${which}: resume failed: ${t.resumeError}`] : []));
}

export function contextOf(c: Robot): string {
  const pct = contextPctOf(c);
  return pct === undefined ? '' : `${pct}%`;
}

/** One terminal's last known state. Asks belong to the whole robot. */
export function readStatus(state: Pick<FleetState, 'machines'>, robot: Robot, term?: 2) {
  const slot = term ? robot.second : robot;
  if (!slot) throw new Error(robot.name + ' has no second terminal');
  const agent = term ? slot.agent : shownAgent(robot);
  const reachable = !robot.machine || state.machines?.[robot.machine]?.reachable !== false;
  const status = !slot.tmux ? 'dormant' : !agent ? 'shell' : agent.asking?.length ? 'blocked' : agent.status;
  const asks = robot.asks?.open ?? [];
  return {
    id: robot.id, name: reportLine(robot.name), term: term ?? 1, state: status, reachable, moving: !!robot.moving,
    lastActivityAt: agent ? agent.restingSince ?? agent.lastActivityAt : term ? undefined : robot.shell.lastOutputAt,
    contextPct: slot.agent?.contextPct,
    unread: slot.unread, background: !!agent?.background, shellsOnly: !!agent?.shellsOnly,
    askCount: asks.length, asks: asks.slice(0, 3).map(a => reportLine(a.label)), note: reportLine(robot.note),
    reason: agent?.prompt ? reportLine(agent.prompt) : agent?.asking?.length ? 'subagent needs permission' : undefined,
  };
}

// Pick fields explicitly. A fleet snapshot also contains prompts, notes, asks and terminal paths.
export function workerStatus(state: Pick<FleetState, 'machines'>, c: Robot) {
  const first = readStatus(state, c);
  const terminal = (s: typeof first) => ({
    state: s.state, contextPct: s.contextPct, unread: s.unread, lastActivityAt: s.lastActivityAt,
    background: s.background, shellsOnly: s.shellsOnly, error: s.state === 'done' && !!s.reason,
  });
  const { id, name, reachable, moving, askCount } = first;
  return {
    id, name, startedBy: c.startedBy, reportTo: c.report?.to, reportQueued: c.report?.queued,
    reachable, moving, askCount, ...terminal(first), ...(c.second && { second: terminal(readStatus(state, c, 2)) }),
  };
}

export function workerRow(s: ReturnType<typeof workerStatus>) {
  const label = (t: typeof s.second) => t ? [
    t.error ? 'error' : t.state + (t.unread ? '*' : ''), t.shellsOnly ? 'shells' : t.background && 'background',
  ].filter(Boolean).join(' ') : '';
  const ctx = (pct?: number) => pct === undefined ? '' : pct + '%';
  return {
    id: s.id, name: s.name, state: [!s.reachable && 'offline', s.moving && 'moving', label(s)].filter(Boolean).join(' '),
    ctx: ctx(s.contextPct), asks: String(s.askCount), startedBy: s.startedBy ?? '-',
    reportTo: (s.reportTo ?? '-') + (s.reportQueued ? ' queued' : ''),
    term2: s.second ? [label(s.second), ctx(s.second.contextPct)].filter(Boolean).join(' ') : '',
  };
}

export function statusText(s: ReturnType<typeof readStatus>): string {
  const flags = [s.moving && 'moving', s.unread && 'unread', s.shellsOnly ? 'shells running' : s.background && 'background work',
    s.contextPct !== undefined && 'ctx ' + s.contextPct + '%', s.askCount && s.askCount + ' open asks', s.lastActivityAt && 'active ' + new Date(s.lastActivityAt).toISOString()].filter(Boolean);
  const context = [s.reason, ...s.asks, s.note && 'note: ' + s.note].filter(Boolean);
  return [s.name + ' (' + s.id + ', term ' + s.term + ') ' + (s.reachable ? '' : 'offline, last known ') + s.state, ...flags].join(' · ') +
    (context.length ? '\n' + context.join(' · ') : '');
}
