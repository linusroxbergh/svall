import fs from 'node:fs';
import { CONTEXT_NOTICE_PCT, LEADER_HANDOVER, leadershipOf, owedTo, reportBegan, type Agent, type FleetState, type Robot, type Island, type TerminalSlot } from '@svall/protocol';
import { rolloutContext } from '../agent/codex-transcript.js';
import { followRollout, type RolloutMark } from '../agent/codex-workdir.js';
import { applyHook, applyStatus, type Slot } from '../agent/reducer.js';
import { readTail } from '../agent/transcript.js';
import { underCodexServer } from '../codex/server.js';
import type { Config } from '../config.js';
import { asksReminder, briefReply } from '../context/brief.js';
import { expandPointers } from '../context/launch.js';
import type { Proc } from '../dormancy.js';
import type { RefreshLinks } from '../fleet.js';
import { MAX_PROMPT, type HookEvent, type SocketEvent } from '../hooks/receiver.js';
import { resolveRepo } from '../links/git.js';
import type { Logger } from '../log.js';
import { appendSessions, currentLines, readSessions, sessionLines, type SessionLine } from '../retro/sessions.js';
import type { Store } from '../store.js';
import { userSaid } from './relay.js';

type Deps = {
  store: Store; config: Config; log: Logger; render: (island: Island, c?: Robot, term?: 2) => string; refreshLinks: RefreshLinks;
  track: (work: Promise<unknown>, what: string) => void; processes: () => Promise<Proc[]>;
  // the retro's record of each session a robot takes; absent, none is kept
  sessions?: string;
  // where svalld leaves the prompts agents read from a file
  tasks?: string;
};

// a pid is looked at again after this long, as one an ended server freed may come back as an agent
const SERVER_CHECK_MS = 60_000;

const ownHook = (a: Agent, hook: HookEvent) => hook.term !== 2 && !hook.agentId && hook.sessionId === a.sessionId
  && hook.backend === a.kind && (!a.pid || hook.pid === a.pid);

// OpenCode asks at model request time, as it caches the prompt brief. Native helpers can take a
// reminder mid-turn after a tool, or on the next prompt if a turn ended before the reading arrived.
function contextNotice(a: Agent, hook: HookEvent, c: Robot, fleet: FleetState): string | undefined {
  const threshold = fleet.contextNoticePct ?? CONTEXT_NOTICE_PCT;
  if (!threshold || a.contextTold || a.contextPct === undefined || a.contextPct < threshold || a.status !== 'working') return;
  if (!ownHook(a, hook)) return;
  const advice = c.leader && leadershipOf(fleet).builtin ? LEADER_HANDOVER
    : 'If work remains, decide whether to run `svall robot handover` at a safe stopping point.';
  return `[Svall context reminder] ${a.contextPct}% used. ${advice}`;
}

/** The agents' hooks and statuslines landing on their robots, the brief each gets back, and the checkout a hook
 *  says its agent has moved to. */
export class AgentEvents {
  private hookCwd = new Map<string, string>();
  private rolloutMark = new Map<string, RolloutMark>();
  private monitorMark = new Map<string, RolloutMark>();
  private servers = new Map<number, { server: Promise<boolean>; at: number }>();
  private listing?: Promise<Proc[]>;
  private chains = new Map<string, Promise<unknown>>();
  private named?: Set<string>;

  constructor(private deps: Deps) {}

  // a robot's events land in the order they arrived, however long the server check on one of them takes
  apply(e: SocketEvent): Promise<string | undefined> {
    const id = ('hook' in e ? e.hook : e.status).robotId;
    const run = (this.chains.get(id) ?? Promise.resolve()).then(() => this.run(e));
    const tail = run.catch(() => {});
    this.chains.set(id, tail);
    tail.then(() => { if (this.chains.get(id) === tail) this.chains.delete(id); });
    return run;
  }

  private async run(e: SocketEvent): Promise<string | undefined> {
    if ('hook' in e && e.hook.pid && await this.fromServer(e.hook.pid)) { this.letGo(e.hook.robotId, e.hook.pid); return undefined; }
    // a prompt the agent was pointed to is the one svalld sent, which reports and relays match on
    const { tasks } = this.deps;
    if ('hook' in e && e.hook.prompt && tasks) e = { hook: { ...e.hook, prompt: { ...e.hook.prompt, text: expandPointers(e.hook.prompt.text, tasks).trim().slice(0, MAX_PROMPT) } } };
    const ev = 'hook' in e ? e.hook : e.status;
    const before = this.deps.store.state.robots[ev.robotId];
    // An unidentifiable status line may have come from an old or nested session. It cannot
    // supply the main terminal's reading used for handover reminders.
    if ('status' in e && ev.term !== 2 && !e.status.sessionId) return;
    // OpenCode's system text is built on every model request. Never cache this in the brief or
    // turn a request into a prompt, activity, a session change or a screen capture.
    if ('hook' in e && e.hook.name === 'Context') {
      if (!before?.tmux || !before.agent) return;
      const notice = contextNotice(before.agent, e.hook, before, this.deps.store.state);
      if (notice) this.deps.store.update((d) => { d.robots[ev.robotId].agent!.contextTold = true; });
      return notice;
    }
    let reply: string | undefined;
    this.deps.store.update((d) => {
      const c = d.robots[ev.robotId];
      if (!Object.hasOwn(d.robots, ev.robotId)) return;
      const apply = <T extends Slot>(slot: T): T => {
        let next = 'hook' in e ? applyHook(slot, e.hook, Date.now()) : applyStatus(slot, e.status);
        // Codex reports both usage and yielded commands in the rollout. Follow each terminal
        // separately and never let a nested run change the holder's indicators.
        if ('hook' in e && e.hook.backend === 'codex' && !e.hook.agentId && next.agent?.kind === 'codex'
          && (!e.hook.sessionId || e.hook.sessionId === next.agent.sessionId)
          && (!e.hook.pid || !next.agent.pid || e.hook.pid === next.agent.pid)) {
          const key = `${ev.robotId}:${ev.term ?? 1}`;
          const file = next.agent.transcriptPath;
          if (file) {
            const pct = rolloutContext(readTail(file, 64 * 1024));
            if (pct === null) delete next.agent.contextPct;
            else if (pct !== undefined) next = applyStatus(next, { robotId: ev.robotId, sessionId: next.agent.sessionId, contextPct: pct });
          }
          if (e.hook.name === 'SessionStart') {
            this.monitorMark.delete(key);
            next = structuredClone(next);
            delete next.agent?.monitors;
            if (file) {
              try { this.monitorMark.set(key, { file, offset: fs.statSync(file).size }); } catch { /* rollout not written yet */ }
            }
          } else if (file) {
            const mark = followRollout(file, e.hook.cwd ?? '/', this.monitorMark.get(key));
            this.monitorMark.set(key, mark);
            if (mark.monitors) {
              next = structuredClone(next);
              if (mark.monitors.length) next.agent!.monitors = mark.monitors; else delete next.agent!.monitors;
            }
          }
        }
        // the brief is the agent's own: a run nested inside it neither gets it nor takes its changes
        if ('hook' in e && next.agent && (e.hook.name === 'SessionStart' || e.hook.name === 'UserPromptSubmit')
          && (!e.hook.sessionId || e.hook.sessionId === next.agent.sessionId)) {
          const island = d.islands[c.islandId];
          const resuming = e.hook.name === 'SessionStart' && !!e.hook.sessionId && slot.agent?.sessionId === e.hook.sessionId;
          const r = briefReply(e.hook.name, island ? this.deps.render(island, c, ev.term) : '', next.agent.brief, e.hook.backend === 'opencode', resuming);
          if (r.delivered !== undefined) next.agent.brief = r.delivered;
          reply = r.reply;
          // the second terminal's agent saves no asks and cannot resolve them
          const open = c.asks?.open ?? [];
          const asks = e.hook.name === 'UserPromptSubmit' && ev.term !== 2 && e.hook.prompt && userSaid(e.hook.prompt.text) ? asksReminder(open, next.agent.asksTold) : '';
          if (asks) {
            reply = reply ? `${reply}\n\n${asks}` : asks;
            next.agent.asksTold = Math.max(...open.map((a) => a.n));
          }
        }
        return next;
      };
      // a dormant terminal keeps the agent its revive resumes; the end its closing window sends does not clear it
      const slot = ev.term === 2 ? c.second : c;
      if (slot && !slot.tmux && 'hook' in e && e.hook.name === 'SessionEnd') return;
      // an event from a second terminal that has already gone has nowhere to land
      if (ev.term === 2) { if (c.second) c.second = apply(c.second); }
      else {
        const next = apply(c);
        const a = next.agent;
        if ('hook' in e && a && c.tmux && next !== c) {
          const h = e.hook;
          if (h.backend !== 'opencode' && (h.name === 'UserPromptSubmit' || (h.contextReply && (c.agent?.status === 'working' || c.agent?.status === 'blocked')))) {
            const notice = contextNotice(a, h, c, d);
            if (notice) {
              a.contextTold = true;
              reply = reply ? `${reply}\n\n${notice}` : notice;
            }
          }
          // Only a requested finish needs to travel with the agent to the home relay.
          if (h.name === 'Stop' && h.outcome && a.status === 'done' && ownHook(a, h) && reportBegan(next)) a.outcome = h.outcome;
        }
        if (next.agent) delete next.hint;
        // the shell's activity shows again once the agent has gone, and its end is that activity
        else if (c.agent) next.shell.lastOutputAt = Date.now();
        // a finish a robot asked for reaches that robot alone, so it comes in seen
        if (next.agent?.status === 'done' && c.agent?.status !== 'done' && owedTo(d, next)) next.unread = false;
        d.robots[ev.robotId] = next;
      }
    });
    this.record(sessionLines(before, this.deps.store.state.robots[ev.robotId], Date.now(), (s) => this.recorded().has(s)));
    if ('hook' in e) this.record(this.nestedLines(e.hook));
    // the second terminal is a side shell, and a run nested inside the agent or a subagent works where it likes; none moves the robot
    const agent = this.deps.store.state.robots[ev.robotId]?.agent;
    const nested = 'hook' in e && !!agent && !!e.hook.sessionId && e.hook.sessionId !== agent.sessionId;
    if ('hook' in e && e.hook.cwd && e.hook.term !== 2 && !nested && !e.hook.agentId) {
      const cwd = agent?.kind === 'codex' ? this.codexCwd(ev.robotId, agent.transcriptPath, e.hook.cwd) : e.hook.cwd;
      this.deps.track(this.followCwd(ev.robotId, cwd), `follow ${ev.robotId} to ${cwd}`);
    }
    return reply;
  }

  /** Follow Codex rollouts on the fleet poll too: a yielded command needs no further hook to appear. */
  pollMonitors(runsHere: (c: Robot) => boolean): void {
    const changes: { id: string; term: 1 | 2; session: string; file: string; monitors: string[] }[] = [];
    for (const c of Object.values(this.deps.store.state.robots).filter(runsHere)) {
      for (const [term, slot] of [[1, c], [2, c.second]] as const) {
        const agent = slot?.tmux && slot.agent;
        if (agent?.kind !== 'codex' || !agent.transcriptPath) continue;
        const key = `${c.id}:${term}`;
        const mark = followRollout(agent.transcriptPath, c.cwd, this.monitorMark.get(key));
        this.monitorMark.set(key, mark);
        if (mark.monitors && JSON.stringify(mark.monitors) !== JSON.stringify(agent.monitors ?? [])) {
          changes.push({ id: c.id, term, session: agent.sessionId, file: agent.transcriptPath, monitors: mark.monitors });
        }
      }
    }
    if (!changes.length) return;
    this.deps.store.update((d) => {
      for (const change of changes) {
        const c = d.robots[change.id];
        const agent = (change.term === 1 ? c : c?.second)?.agent;
        if (!agent || agent.kind !== 'codex' || agent.sessionId !== change.session || agent.transcriptPath !== change.file) continue;
        if (change.monitors.length) agent.monitors = change.monitors; else delete agent.monitors;
      }
    });
  }

  /** Records each session a robot running `here` holds now that the record doesn't name yet, such as one held before the
   *  record was kept. A robot on another machine is recorded when it comes here, with the paths it has then. */
  recordCurrent(here: (c: Robot) => boolean): void {
    if (!this.deps.sessions) return;
    this.record(currentLines(Object.values(this.deps.store.state.robots).filter(here), Date.now()).filter((l) => !this.recorded().has(l.session)));
  }

  // a run the agent started, as a `claude -p`, `codex exec` or `opencode run` in its shell is, inherits the robot and is
  // recorded as the robot's once, though it never takes the slot
  private nestedLines(h: HookEvent): SessionLine[] {
    const c = this.deps.store.state.robots[h.robotId];
    const held = (h.term === 2 ? c?.second : c)?.agent;
    if (!c || !held || !h.sessionId || h.sessionId === held.sessionId || this.recorded().has(h.sessionId)) return [];
    return [{ at: Date.now(), session: h.sessionId, robot: c.id, island: c.islandId, ...(h.cwd && { cwd: h.cwd }), agent: h.backend, ...(h.transcriptPath && { transcript: h.transcriptPath }) }];
  }

  private recorded(): Set<string> {
    return this.named ??= new Set(this.deps.sessions ? readSessions(this.deps.sessions).keys() : []);
  }

  // a record that can't be written loses the retro a session's attribution, never the hook
  private record(lines: SessionLine[]): void {
    if (!this.deps.sessions || !lines.length) return;
    try {
      appendSessions(this.deps.sessions, lines);
      for (const l of lines) this.recorded().add(l.session);
    } catch (e) { this.deps.log.error(`retro sessions: ${String(e)}`); }
  }

  forget(id: string): void {
    this.hookCwd.delete(id);
    this.rolloutMark.delete(id);
    this.monitorMark.delete(`${id}:1`);
    this.monitorMark.delete(`${id}:2`);
  }

  // a plain `codex` runs its hooks inside Codex's shared server, with the environment of whichever terminal started
  // it, and so does every run its sessions start: they name that terminal's robot, or none
  private fromServer(pid: number): Promise<boolean> {
    const seen = this.servers.get(pid);
    if (seen && Date.now() - seen.at < SERVER_CHECK_MS) return seen.server;
    const server = this.check(pid, seen?.server);
    if (this.servers.size > 100) this.servers.clear();
    this.servers.set(pid, { server, at: Date.now() });
    // a ps read that failed is no verdict: the pid's next event asks again
    server.catch(() => { if (this.servers.get(pid)?.server === server) this.servers.delete(pid); });
    return server;
  }

  private async check(pid: number, before?: Promise<boolean>): Promise<boolean> {
    const server = underCodexServer(pid, await this.processes(pid));
    if (server && !(await before?.catch(() => false))) this.deps.log.info(`hooks from Codex's shared server (pid ${pid}) ignored: they name no terminal of their own`);
    return server;
  }

  // one ps read serves every event that arrives while it runs; a pid it lacks started after it, and gets a fresh one
  private async processes(pid: number): Promise<Proc[]> {
    const shared = this.listing;
    const procs = await (shared ?? this.list());
    if (!shared || procs.some((p) => p.pid === pid)) return procs;
    return this.listing ?? this.list();
  }

  private list(): Promise<Proc[]> {
    this.listing = this.deps.processes().finally(() => { this.listing = undefined; });
    return this.listing;
  }

  // a slot a server's events took before svalld dropped them would never hear its end; a dormant one keeps the agent its revive resumes
  private letGo(robotId: string, pid: number): void {
    const took = (t?: TerminalSlot) => !!t?.tmux && t.agent?.pid === pid;
    const c = this.deps.store.state.robots[robotId];
    if (!took(c) && !took(c?.second)) return;
    this.deps.store.update((d) => {
      const held = d.robots[robotId];
      if (took(held)) delete held.agent;
      if (held.second && took(held.second)) delete held.second.agent;
    });
  }

  // codex runs each command in the directory its call names and tells its hooks only the one the session began in;
  // the newest command that ran elsewhere says where the agent works, until that directory is gone
  private codexCwd(robotId: string, transcript: string | undefined, home: string): string {
    if (!transcript) return home;
    const mark = followRollout(transcript, home, this.rolloutMark.get(robotId));
    this.rolloutMark.set(robotId, mark);
    return mark.dir && fs.existsSync(mark.dir) ? mark.dir : home;
  }

  // an agent that cds into another checkout from its shell leaves the pane's path behind; its hooks say where it went
  private async followCwd(robotId: string, cwd: string): Promise<void> {
    const from = this.deps.store.state.robots[robotId]?.cwd;
    if (!from || this.hookCwd.get(robotId) === cwd) return;
    this.hookCwd.set(robotId, cwd);
    const [to, now] = await Promise.all([resolveRepo(cwd), resolveRepo(from)]);
    // a report that came in while git answered is the newer one
    if (this.hookCwd.get(robotId) !== cwd || !to || to.root === now?.root) return;
    try { this.deps.store.update((d) => { if (d.robots[robotId]) d.robots[robotId].cwd = to.root; }); }
    // a write that fails leaves the directory for the next hook that reports it
    catch (e) { this.hookCwd.delete(robotId); throw e; }
    await this.deps.refreshLinks(this.deps.store, this.deps.config, robotId);
  }
}
