import crypto from 'node:crypto';
import type { Agent } from '@svall/protocol';
import type { HookEvent, StatusEvent } from '../hooks/receiver.js';

// what a terminal's hooks act on: the robot itself for the main terminal, its `second` for the other
export type Slot = { agent?: Agent; unread: boolean };

const BLOCKING = new Set(['permission_prompt', 'worker_permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog']);
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);
const TOOL_ACTIVITY_MS = 10_000;
// a statusline comes with most API calls, and each moves the cost by cents
const COST_STEP_CENTS = 10;

const unask = (agent: Agent): void => { delete agent.askedTool; delete agent.askedFor; };

export function settle(agent: Agent, status: Agent['status']): void {
  agent.status = status;
  delete agent.prompt;
  delete agent.promptId;
  delete agent.background;
  delete agent.shellsOnly;
}

// a process of another user still counts as running
export const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

export function applyHook<T extends Slot>(c: T, e: HookEvent, now: number, alive: (pid: number) => boolean = running): T {
  const next = structuredClone(c);
  if (e.name === 'SessionStart') {
    if (!e.sessionId) return c;
    // the process resuming the session on record holds the slot from now on, as a revive's does
    if (next.agent?.sessionId === e.sessionId) {
      if (e.transcriptPath) next.agent.transcriptPath = e.transcriptPath;
      if (e.model) next.agent.model = e.model;
      // a resumed session's subagents died with the process before it
      if (e.pid && next.agent.pid && e.pid !== next.agent.pid) delete next.agent.subagents;
      if (e.pid) next.agent.pid = e.pid;
      next.agent.lastActivityAt = now;
      return next;
    }
    // a `claude -p` or `codex exec` run inside the agent inherits its robot; a new session takes the
    // slot only from the process that holds it (clear, resume, compact) or once that process is gone
    const held = next.agent?.pid;
    if (held && e.pid && e.pid !== held && alive(held)) return c;
    next.agent = {
      kind: e.backend, sessionId: e.sessionId, status: 'idle', lastActivityAt: now,
      ...(e.transcriptPath && { transcriptPath: e.transcriptPath }), ...(e.model && { model: e.model }), ...(e.pid && { pid: e.pid }),
    };
    next.unread = false;
    return next;
  }
  if (e.name === 'SessionEnd') {
    // a late end from a session the robot has already left must not clear the new one
    if (e.sessionId && next.agent && next.agent.sessionId !== e.sessionId) return c;
    // nor may the end of a process that lost the slot, as a revive resuming its session while it still closes
    if (e.pid && next.agent?.pid && next.agent.pid !== e.pid) return c;
    delete next.agent;
    return next;
  }
  if (!next.agent) {
    // a window taken back without its SessionStart reports its agent with the next prompt
    if (e.name !== 'UserPromptSubmit' || !e.sessionId) return c;
    next.agent = { kind: e.backend, sessionId: e.sessionId, status: 'working', lastActivityAt: now, ...(e.pid && { pid: e.pid }) };
  }
  // another session's events come from a run nested inside the agent, or one turned away while its holder lived:
  // taken up once the holder is gone, or from the holder's own prompt there, as after a start the daemon missed
  if (e.sessionId && e.sessionId !== next.agent.sessionId) {
    const held = next.agent.pid;
    const moved = e.pid === held && e.name === 'UserPromptSubmit';
    if (!e.pid || !held || (!moved && (e.pid === held || alive(held)))) return c;
    next.agent = { kind: e.backend, sessionId: e.sessionId, status: 'idle', lastActivityAt: now, pid: e.pid };
    next.unread = false;
  }
  // OpenCode's plugin lists every shell it watches with at the end of a run, a subagent's too
  if (e.backend === 'opencode' && e.backgroundShells) {
    if (e.backgroundShells.length) next.agent.monitors = [...e.backgroundShells]; else delete next.agent.monitors;
  }
  const agent = next.agent;
  const ask = () => {
    agent.status = 'blocked';
    agent.promptId = crypto.randomUUID();
    if (e.message) agent.prompt = e.message; else delete agent.prompt;
  };
  // a subagent's question blocks on Claude Code's notification, at once on Codex's and OpenCode's request, and a later event
  // on its thread answers it. a subagent can stop and start again under its id when a shell it left running ends
  if (e.agentId) {
    const counted = agent.subagents ?? [];
    const was = counted.includes(e.agentId);
    const started = e.name === 'SubagentStart' && !was;
    const stopped = e.name === 'SubagentStop' && was;
    if (started) agent.subagents = [...counted, e.agentId].slice(-20);
    if (stopped) {
      const rest = counted.filter((a) => a !== e.agentId);
      if (rest.length) agent.subagents = rest; else delete agent.subagents;
    }
    const asks = e.name === 'PermissionRequest';
    const answers = Boolean(agent.asking?.includes(e.agentId)) && !(e.backend === 'codex' && e.name === 'PreToolUse');
    if (e.name === 'SubagentStart' || (!asks && !answers)) return started || stopped ? next : c;
    const others = (agent.asking ?? []).filter((a) => a !== e.agentId);
    const asking = asks ? [...others, e.agentId] : others;
    if (asking.length) agent.asking = asking; else delete agent.asking;
    if (asks && (e.backend === 'codex' || e.backend === 'opencode')) {
      ask();
      // the line goes with the prompt; askedTool stays the main thread's, whose run answers it
      if (e.backend === 'codex' && e.askedFor) agent.askedFor = e.askedFor; else delete agent.askedFor;
    }
    // the main thread's own question stays up; the poll clears a stale one
    else if (!asking.length && agent.status === 'blocked' && !(e.backend === 'codex' && agent.askedTool)) {
      agent.status = 'working';
      delete agent.prompt;
      delete agent.promptId;
    }
    return next;
  }
  // a session started before its hooks named their process learns it from its own events
  if (e.pid && !next.agent.pid && e.sessionId === next.agent.sessionId) next.agent.pid = e.pid;
  if (e.name === 'UserPromptSubmit') delete next.agent.restingSince;
  // a tool call's hooks come several to a second, and each new mark is a patch the app redraws for
  if (!TOOL_EVENTS.has(e.name) || now - next.agent.lastActivityAt >= TOOL_ACTIVITY_MS) next.agent.lastActivityAt = now;
  // Claude Code moves the transcript when a session enters or leaves a worktree; Codex names it only once it exists
  if (e.transcriptPath && e.sessionId === next.agent.sessionId) next.agent.transcriptPath = e.transcriptPath;
  if (e.model && e.sessionId === next.agent.sessionId) next.agent.model = e.model;
  // the hook carries the prompt before the transcript holds it, so this is the newest one there is
  if (e.prompt && (!e.sessionId || e.sessionId === next.agent.sessionId)) next.agent.lastPrompt = { ...e.prompt, at: now };
  if (e.monitor) agent.monitors = [...(agent.monitors ?? []), e.monitor].slice(-20);
  // the session's monitors are listed among its shells but watch on without a turn; one the list lacks is over
  let tasks = e.backgroundTasks;
  if (tasks !== undefined && e.backgroundShells && agent.monitors) {
    const live = agent.monitors.filter((m) => e.backgroundShells!.includes(m));
    tasks -= live.length;
    if (live.length) agent.monitors = live; else delete agent.monitors;
  }
  // background agents or shells that never re-invoke the session, killed or crashed, are over once a hook lists none
  if (tasks === 0) { delete agent.background; delete agent.shellsOnly; }
  // a killed Claude Code subagent sends no SubagentStop. The main thread waits out one in the foreground, so at its Stop only
  // the background ones listed run on
  if (e.backend === 'claude' && (e.name === 'Stop' || e.name === 'StopFailure') && e.backgroundAgentIds && agent.subagents) {
    const live = agent.subagents.filter((a) => e.backgroundAgentIds!.includes(a));
    if (live.length) agent.subagents = live; else delete agent.subagents;
  }
  // the main thread moving on leaves a question a subagent still has open, unless the user typed a prompt past it; its
  // own question comes through, and its asked tool's run answers that one
  if (agent.asking) {
    const stop = e.name === 'Stop' || e.name === 'StopFailure';
    const over = e.prompt || (stop && !e.backgroundAgents) || e.name === 'Interrupt' || (e.name === 'Notification' && e.notificationType === 'idle_prompt');
    const asksOwn = e.backend === 'codex' && (e.name === 'PermissionRequest' || (e.name === 'PreToolUse' && e.toolName === 'request_user_input'));
    if (over) delete agent.asking;
    else if (agent.status === 'blocked' && e.name !== 'Notification' && !asksOwn) {
      if (stop) agent.background = true;
      if ((e.name === 'PostToolUse' || e.name === 'PostToolUseFailure') && e.toolName === agent.askedTool) unask(agent);
      return next;
    }
  }
  if (e.name === 'UserPromptSubmit' || e.name === 'Stop' || e.name === 'StopFailure' || e.name === 'Interrupt') unask(agent);
  switch (e.name) {
    case 'UserPromptSubmit':
    case 'PreToolUse':
      // Codex asks its own questions with a tool, which no permission request comes before; its run is the answer
      if (e.name === 'PreToolUse' && e.backend === 'codex' && e.toolName === 'request_user_input') {
        ask();
        agent.askedTool = e.toolName;
        delete agent.askedFor;
      } else {
        settle(agent, 'working');
      }
      next.unread = false;
      break;
    // a tool is asked about between the two, so the answer it waited for is its run; another tool of the same batch
    // finishing leaves the question open
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const other = Boolean(agent.askedTool && e.toolName && e.toolName !== agent.askedTool);
      if (other && agent.status === 'blocked') break;
      if (!other) unask(agent);
      settle(agent, 'working');
      next.unread = false;
      break;
    }
    case 'Stop':
    case 'StopFailure':
      // the turn ended but background agents or shells are still going; their completion starts a new turn
      if (tasks) {
        settle(agent, 'working');
        agent.background = true;
        if (e.backgroundAgents === 0) agent.shellsOnly = true;
        break;
      }
      settle(agent, 'done');
      // an API error ended the turn, and its message says which
      if (e.name === 'StopFailure' && e.message) agent.prompt = e.message;
      next.unread = true;
      break;
    // Codex's and OpenCode's word that an Esc ended the turn; for Claude Code, the poll's, which reads it off the transcript
    case 'Interrupt':
      settle(agent, 'idle');
      break;
    // Claude Code shows its question first and notifies of it only if it is still up a few seconds on, naming no tool;
    // Codex and OpenCode ask at once
    case 'PermissionRequest':
      if (e.backend !== 'claude') ask();
      // OpenCode names the permission, not the tool whose run answers
      if (e.backend !== 'opencode') {
        unask(agent);
        if (e.toolName) agent.askedTool = e.toolName;
        if (e.askedFor) agent.askedFor = e.askedFor;
      }
      break;
    case 'Notification':
      if (e.notificationType && BLOCKING.has(e.notificationType)) {
        ask();
        // it does not say whose question it is, so the main thread's line is left out while a subagent asks
        if (agent.asking || e.notificationType === 'worker_permission_prompt') delete agent.askedFor;
      }
      // a minute after a turn ends, Claude Code says it sits at its prompt, background work or not. With background
      // work out, the question is gone but the work goes on; shells alone may run for good, so their turn is done
      else if (e.notificationType === 'idle_prompt' && (agent.status === 'blocked' || agent.status === 'working')) {
        const { background, shellsOnly } = agent;
        settle(agent, shellsOnly ? 'done' : background ? 'working' : 'idle');
        if (background) agent.background = true;
        if (shellsOnly) { agent.shellsOnly = true; next.unread = true; }
      }
      break;
  }
  return next;
}

// Claude Code's own context and cost readings; a statusline from a session the robot has moved on from is stale.
// Cost is held to the cent, and a reading that moves only the cost, by less than a step, changes nothing
export function applyStatus<T extends Slot>(c: T, e: StatusEvent): T {
  if (!c.agent) return c;
  if (e.sessionId && c.agent.sessionId !== e.sessionId) return c;
  const pct = Math.round(e.contextPct);
  const model = e.model ?? c.agent.model;
  const was = c.agent.costUsd;
  const costUsd = e.costUsd === undefined ? was : Math.round(e.costUsd * 100) / 100;
  const costMoved = costUsd !== undefined && (was === undefined || Math.abs(Math.round((costUsd - was) * 100)) >= COST_STEP_CENTS);
  if (c.agent.contextPct === pct && c.agent.model === model && !costMoved) return c;
  const next = structuredClone(c);
  next.agent = { ...next.agent!, contextPct: pct, model, ...(costUsd !== undefined && { costUsd }) };
  return next;
}

export function markSeen<T extends Slot>(c: T): T {
  const next = structuredClone(c);
  if (next.agent?.status === 'done') next.agent.status = 'idle';
  next.unread = false;
  return next;
}
