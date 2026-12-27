import type { Agent, FleetState, Robot, TerminalSlot } from '@svall/protocol';
import { shownAgent } from '@svall/protocol/robot-message';
import { contextPctOf } from '@svall/protocol/sessions';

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

const compact = (s: string) => {
  const line = s.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length <= 240 ? line : chars.slice(0, 239).join('') + '…';
};

/** One terminal's last known state. Asks belong to the whole robot. */
export function readStatus(state: Pick<FleetState, 'machines'>, robot: Robot, term?: 2) {
  const slot = term ? robot.second : robot;
  if (!slot) throw new Error(robot.name + ' has no second terminal');
  const agent = term ? slot.agent : shownAgent(robot);
  const reachable = !robot.machine || state.machines?.[robot.machine]?.reachable !== false;
  const status = !slot.tmux ? 'dormant' : !agent ? 'shell' : agent.asking?.length ? 'blocked' : agent.status;
  const asks = robot.asks?.open ?? [];
  return {
    id: robot.id, name: compact(robot.name), term: term ?? 1, state: status, reachable, moving: !!robot.moving,
    lastActivityAt: agent ? agent.restingSince ?? agent.lastActivityAt : term ? undefined : robot.shell.lastOutputAt,
    unread: slot.unread, background: !!agent?.background, shellsOnly: !!agent?.shellsOnly,
    askCount: asks.length, asks: asks.slice(0, 3).map(a => compact(a.label)), note: compact(robot.note),
    reason: agent?.prompt ? compact(agent.prompt) : agent?.asking?.length ? 'subagent needs permission' : undefined,
  };
}

export function statusText(s: ReturnType<typeof readStatus>): string {
  const flags = [s.moving && 'moving', s.unread && 'unread', s.shellsOnly ? 'shells running' : s.background && 'background work',
    s.askCount && s.askCount + ' open asks', s.lastActivityAt && 'active ' + new Date(s.lastActivityAt).toISOString()].filter(Boolean);
  const context = [s.reason, ...s.asks, s.note && 'note: ' + s.note].filter(Boolean);
  return [s.name + ' (' + s.id + ', term ' + s.term + ') ' + (s.reachable ? '' : 'offline, last known ') + s.state, ...flags].join(' · ') +
    (context.length ? '\n' + context.join(' · ') : '');
}
