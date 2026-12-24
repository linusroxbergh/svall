import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { Agent, AgentKind, Robot, TerminalSlot } from '@svall/protocol';
import { interruptedAt } from '../agent/claude-transcript.js';
import { turnErrorCodex } from '../agent/codex-transcript.js';
import { readComposer } from '../agent/composer.js';
import { applyHook } from '../agent/reducer.js';
import { readTail } from '../agent/transcript.js';
import { onSharedServer } from '../codex/server.js';
import type { Config } from '../config.js';
import type { Proc } from '../dormancy.js';
import type { HookEvent } from '../hooks/receiver.js';
import { refreshMany, slice, type Deps as LinkDeps } from '../links/refresh.js';
import type { Logger } from '../log.js';
import { secondName, snapshot, syncWindow } from '../reconcile.js';
import type { Scribe } from '../scribe/scribe.js';
import type { Store } from '../store.js';
import { isShellCommand, type LiveWindow, type Screen, type Tmux } from '../tmux/tmux.js';

// the ticks between looks for agents idle long enough to end
const DORMANCY_EVERY = 20;
// how long a resumed agent has to come up in its pane
const RESUME_MS = 60_000;

/** A resume typed into a revived terminal: the session it resumes and the command that resumes it again. */
export type Resume = { robotId: string; term?: 2; sessionId: string; kind: AgentKind; revive: { command: string }; at: number; ran: boolean; atStart?: boolean };

// the resume a revive types, when it brings back the session of a terminal a move carries, a start resumes or that could
// not resume it; any other resume that fails leaves its terminal at the shell
export function resumeOf(slot: TerminalSlot | undefined, watched: boolean, robotId: string, term?: 2): Resume | undefined {
  const { agent, revive } = slot ?? {};
  if (!agent || !revive?.command.includes(agent.sessionId) || (!watched && slot?.resumeError === undefined)) return undefined;
  return { robotId, ...(term && { term }), sessionId: agent.sessionId, kind: agent.kind, revive: { ...revive }, at: Date.now(), ran: false };
}

const exec = promisify(execFile);

// the pids among `pids` that job control has stopped, as ctrl+z does; ps fails when none of them runs
async function stoppedPids(pids: number[]): Promise<Set<number>> {
  if (!pids.length) return new Set();
  const out = await exec('ps', ['-o', 'pid=,stat=', '-p', pids.join(',')], { timeout: 2000 }).then((r) => r.stdout, () => '');
  return new Set(out.split('\n').flatMap((line) => { const m = /^\s*(\d+)\s+\S*T/.exec(line); return m ? [Number(m[1])] : []; }));
}

// Codex delays SessionStart until the first prompt. A scrolled welcome can have a draft but no banner.
export const onWelcome = (screen: Screen | undefined): boolean => {
  if (!screen || screen.command !== 'codex' || !screen.shown) return false;
  const rows = screen.rows.map((row) => row.replace(/\x1b\[[0-9;:]*m/g, ''));
  const markers = rows.flatMap((row, i) => /^\s*›/.test(row) ? [i] : []);
  if (markers.length !== 1) return false;
  const marker = markers[0];
  // A lone marker under visible conversation output is not evidence of a fresh screen: earlier prompts can scroll away.
  // The cursor may be on a wrapped draft or elsewhere while the placeholder is showing.
  if (rows.slice(0, marker).every((row) => !row.trim())) return screen.cursor >= marker;
  return rows.some((row) => row.includes('OpenAI Codex')) && screen.cursor >= marker ||
    rows[marker].includes('Ask Codex to do anything') && rows.slice(0, marker).every((row) => !row.trim() || /^\s*(?:>_\s*)?(?:OpenAI )?Codex\b/.test(row));
};

type Deps = {
  refreshModels?: () => void;
  store: Store; tmux: Tmux; config: Config; log: Logger; scribe: Scribe; pollMs?: number; staleSessionMs?: number; resumeMs?: number; linkDeps?: Partial<LinkDeps>;
  // the windows tmux has, less those still closing for idleness or a sleep
  listWindows: () => Promise<LiveWindow[]>;
  endIdleAgents: () => Promise<void>;
  pollMonitors?: () => void;
  // each revived terminal's resume, by window name, until its session starts
  resuming: Map<string, Resume>;
  // the windows closing, by name, until tmux has closed them
  ending: Map<string, Promise<void>>;
  track: (work: Promise<unknown>, what: string) => void;
  processes: () => Promise<Proc[]>;
  // a robot placed on another machine has its windows and processes there
  runsHere: (c: Robot) => boolean;
};

/** The fleet's poll: robots matched to tmux's windows, agents that ended without a word let go, a slice of the
 *  links looked at, and now and then stale viewer sessions swept and idle agents ended. */
export class Poll {
  private timer?: NodeJS.Timeout;
  private ticking?: Promise<void>;
  private stopped = false;
  private ticks = 0;
  private shellStreak = new Map<string, number>();
  private codexStreak = new Map<string, number>();
  // the Codex questions whose prompt line read empty on the last tick
  private emptyOnce = new Set<string>();
  private transcriptSize = new Map<string, number>();
  // one link sweep at a time, so the cap on robots out asking holds across ticks; the robots a
  // tick found moved wait in `pendingLinks` for the sweep that follows the one running
  private sweeping = false;
  private pendingLinks = new Set<string>();

  constructor(private deps: Deps) {}

  start(): void {
    this.stopped = false;
    this.schedule();
  }

  // the next poll waits for the last, so a slow tmux never has two listings out
  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.ticking = this.tick()
        .catch((e) => this.deps.log.error(`poll: ${String(e)}`))
        .finally(() => { this.ticking = undefined; this.schedule(); });
      this.deps.track(this.ticking, 'poll');
    }, this.deps.pollMs ?? 3000);
  }

  /** Settles once the poll running now, if any, has applied its listing. */
  settled(): Promise<void> {
    return this.ticking ?? Promise.resolve();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.ticking;
  }

  forget(id: string): void {
    for (const key of [id, secondName(id)]) { this.shellStreak.delete(key); this.transcriptSize.delete(key); this.deps.resuming.delete(key); }
    this.codexStreak.delete(id);
  }

  /** Whether the last poll saw the agent in window `key` quit to its shell's prompt, with no resume there waiting on its session. */
  atShell(key: string): boolean {
    return this.shellStreak.has(key) && !this.deps.resuming.has(key);
  }

  // Claude Code fires no hook when an Esc or a "No" ends its turn, nor Codex when an API error or a usage limit does, so a
  // waiting or working agent's transcript is read for the mark it leaves, each time it grows; an Esc older than the last
  // hook was already answered
  private turnEnd(robotId: string, key: string, agent: Agent | undefined): HookEvent | undefined {
    const claude = agent?.kind === 'claude' && (agent.status === 'blocked' || agent.status === 'working');
    const turn = agent?.kind === 'codex' && agent.status === 'working' && !agent.background ? agent.lastPrompt?.id : undefined;
    if (!agent?.transcriptPath || (!claude && !turn)) {
      this.transcriptSize.delete(key);
      return undefined;
    }
    let size: number;
    try { size = fs.statSync(agent.transcriptPath).size; } catch { return undefined; }
    if (size === this.transcriptSize.get(key)) return undefined;
    this.transcriptSize.set(key, size);
    const tail = readTail(agent.transcriptPath, 64 * 1024);
    if (turn) {
      const error = turnErrorCodex(tail, turn);
      return error === undefined ? undefined : { robotId, backend: 'codex', name: 'StopFailure', ...(error && { message: error.slice(0, 500) }) };
    }
    const at = interruptedAt(tail);
    return at !== undefined && at > agent.lastActivityAt ? { robotId, backend: 'claude', name: 'Interrupt' } : undefined;
  }

  private async tick(): Promise<void> {
    this.deps.refreshModels?.();
    const before = snapshot(this.deps.store.state);
    const activeAt = new Map(Object.values(this.deps.store.state.robots)
      .flatMap((c) => [[c.id, c.agent?.lastActivityAt], [secondName(c.id), c.second?.agent?.lastActivityAt]]));
    const live = await this.deps.listWindows();
    // a stop while tmux answered has ended what the listing shows
    if (this.stopped) return;
    const byName = new Map(live.map((w) => [w.name, w]));
    const atShell = (key: string, agent?: Agent) => (agent?.pid && isShellCommand(byName.get(key)?.command ?? '', this.deps.config.shell) ? [agent.pid] : []);
    // an agent ctrl+z stopped leaves its shell in front until `fg` brings it back
    const suspended = await stoppedPids(Object.values(this.deps.store.state.robots).filter(this.deps.runsHere)
      .flatMap((c) => [...atShell(c.id, c.agent), ...atShell(secondName(c.id), c.second?.agent)]));
    if (this.stopped) return;
    // a window that began closing while tmux answered was listed all the same, and is not one to take back
    for (const name of this.deps.ending.keys()) byName.delete(name);
    const cwdChanged: string[] = [];
    const silent: { id: string; pid: number; paneId: string }[] = [];
    const closing: { key: string; windowId: string; error: string }[] = [];
    const { resuming } = this.deps;
    const resumeMs = this.deps.resumeMs ?? RESUME_MS;
    // an agent whose pane is back at a shell prompt for two polls has ended without a SessionEnd, and one resumed that
    // never started its session goes dormant again
    const settleAgent = (key: string, slot: TerminalSlot, command: string, dormant: (s: TerminalSlot) => void) => {
      const resume = resuming.get(key);
      const shell = isShellCommand(command, this.deps.config.shell);
      if (resume && !shell) {
        resume.ran = true;
        // Codex names no session start until its first prompt, so a resume at a start that stays up this long has come up
        if (resume.atStart && Date.now() - resume.at >= resumeMs) resuming.delete(key);
      }
      // an agent that reported in while tmux answered is not the one the listing shows at a shell
      if (slot.agent && slot.agent.lastActivityAt !== activeAt.get(key)) { this.shellStreak.delete(key); return; }
      if (slot.agent && shell && !suspended.has(slot.agent.pid ?? 0)) {
        const n = (this.shellStreak.get(key) ?? 0) + 1;
        this.shellStreak.set(key, n);
        if (n < 2) return;
        this.shellStreak.delete(key);
        if (!resume) { delete slot.agent; return; }
        if (!resume.ran && Date.now() - resume.at < resumeMs) return;
        const which = `${this.deps.store.state.robots[resume.robotId]?.name}'s ${resume.term === 2 ? 'second ' : ''}terminal`;
        const left = resume.ran ? `${resume.kind} exited back to its shell` : `${resume.kind} did not come up within ${Math.round(resumeMs / 1000)} s`;
        const error = `${which} resumed ${resume.kind} session ${resume.sessionId}, but ${left} before that session started, so it is dormant again with that session; revive it to see`;
        closing.push({ key, windowId: slot.tmux!.windowId, error });
        dormant(slot);
        slot.revive = { ...resume.revive };
        slot.resumeError = error;
        resuming.delete(key);
      } else {
        this.shellStreak.delete(key);
      }
    };
    this.deps.store.update((d) => {
      for (const c of Object.values(d.robots).filter(this.deps.runsHere)) {
        const cwd = c.cwd;
        const w = syncWindow(c, byName, before, { settle: settleAgent, atShell: (key) => this.atShell(key) });
        if (c.cwd !== cwd) cwdChanged.push(c.id);
        if (!w) continue;
        // Codex should report promptly; three polls without an event means delivery needs attention.
        if (!c.agent && w.command === 'codex') {
          const n = (this.codexStreak.get(c.id) ?? 0) + 1;
          this.codexStreak.set(c.id, n);
          if (n >= 3) silent.push({ id: c.id, pid: w.panePid, paneId: w.paneId });
        } else {
          this.codexStreak.delete(c.id);
          delete c.hint;
          delete c.codexDaemon;
        }
        const ended = this.turnEnd(c.id, c.id, c.agent);
        if (ended) d.robots[c.id] = applyHook(c, ended, Date.now());
        const second = d.robots[c.id].second;
        const secondEnded = second && this.turnEnd(c.id, secondName(c.id), second.agent);
        if (second && secondEnded) d.robots[c.id].second = applyHook(second, secondEnded, Date.now());
      }
    });
    this.deps.pollMonitors?.();
    // what a poll saw in a window says nothing of the next window opened under its name
    for (const key of this.shellStreak.keys()) if (!byName.has(key)) this.shellStreak.delete(key);
    for (const { key, windowId, error } of closing) {
      this.deps.log.error(error);
      const done: Promise<void> = this.deps.tmux.killWindow(windowId).finally(() => { if (this.deps.ending.get(key) === done) this.deps.ending.delete(key); });
      this.deps.ending.set(key, done);
      this.deps.track(done, `dormant ${key}`);
    }
    // a terminal gone dormant by any other way has no resume left to wait on
    for (const [key, r] of resuming) {
      const c = this.deps.store.state.robots[r.robotId];
      if (!(r.term === 2 ? c?.second : c)?.tmux) resuming.delete(key);
    }
    if (silent.length) await this.markSilent(silent);
    await this.dialogsGone();
    this.ticks++;
    // the fleet's links are looked at a slice per tick, so the whole crew never spawns git and gh in the same breath
    const awake = Object.values(this.deps.store.state.robots).filter((c) => c.tmux && this.deps.runsHere(c)).map((c) => c.id);
    for (const id of cwdChanged) this.pendingLinks.add(id);
    if (!this.sweeping) {
      const toRefresh = [...new Set([...this.pendingLinks, ...slice(awake, this.ticks)])];
      this.pendingLinks.clear();
      this.sweeping = true;
      this.deps.track(refreshMany(this.deps.store, this.deps.config, toRefresh, this.deps.linkDeps).finally(() => { this.sweeping = false; }), 'links');
    }
    this.deps.scribe.tick();
    if (this.ticks % 10 === 0) await this.sweepViewerSessions();
    // ending an agent waits up to a minute for it to exit, which the next poll does not
    if (this.ticks % DORMANCY_EVERY === 0) this.deps.track(this.deps.endIdleAgents(), 'dormancy');
  }

  // a dialog answered, or a Codex subagent's dismissed, fires no hook until its tool ends; the prompt line back in view and
  // empty says it is gone. Codex shows every thread's dialog; Claude Code may not show a subagent's, or one about no tool
  private async dialogsGone(): Promise<void> {
    const watched = (a?: Agent): a is Agent => a?.status === 'blocked' && (a.kind === 'codex' || (a.kind === 'claude' && !!a.askedTool && !a.asking));
    const asking = Object.values(this.deps.store.state.robots).filter(this.deps.runsHere).flatMap((c) => [c, c.second].flatMap((t, i) => {
      const a = t?.agent;
      return t?.tmux && watched(a) ? [{ id: c.id, second: i === 1, paneId: t.tmux.paneId, promptId: a.promptId, kind: a.kind }] : [];
    }));
    // Codex blocks on the hook itself, before its dialog is drawn, so one empty read may be the frame before it
    const once = this.emptyOnce;
    this.emptyOnce = new Set();
    for (const q of asking) {
      const screen = await this.deps.tmux.screen(q.paneId).catch(() => undefined);
      if (!screen || isShellCommand(screen.command, this.deps.config.shell) || readComposer(q.kind, screen) !== 'empty') continue;
      const key = q.promptId ?? q.paneId;
      if (q.kind === 'codex' && !once.has(key)) { this.emptyOnce.add(key); continue; }
      this.deps.store.update((d) => {
        const t = q.second ? d.robots[q.id]?.second : d.robots[q.id];
        const a = t?.agent;
        if (t?.tmux?.paneId !== q.paneId || !watched(a) || a.promptId !== q.promptId) return;
        a.status = 'working';
        delete a.prompt;
        delete a.promptId;
        delete a.asking;
      });
    }
  }

  // a plain `codex` on Codex's shared server is heard as the terminal that started the server, so its events are
  // dropped; any other codex is silent for its hooks' sake
  private async markSilent(silent: { id: string; pid: number; paneId: string }[]): Promise<void> {
    const screens = await Promise.all(silent.map(({ paneId }) => this.deps.tmux.screen(paneId).catch(() => undefined)));
    if (this.stopped) return;
    const welcome = screens.map(onWelcome);
    // ps runs only for a robot yet to be hinted; one on its welcome screen or already hinted needs none
    const judge = silent.map(({ id }, i) => !welcome[i] && !this.deps.store.state.robots[id]?.hint);
    const procs = judge.includes(true) ? await this.deps.processes().catch((e) => { this.deps.log.error(`codex silent: ${String(e)}`); return undefined; }) : [];
    if (!procs || this.stopped) return;
    this.deps.store.update((d) => {
      for (const [i, { id, pid, paneId }] of silent.entries()) {
        const c = d.robots[id];
        if (!c || c.tmux?.paneId !== paneId || c.agent || !this.codexStreak.has(id)) continue;
        if (welcome[i]) {
          delete c.hint;
          delete c.codexDaemon;
          continue;
        }
        if (!judge[i]) continue;
        c.hint = 'codex-silent';
        if (onSharedServer(pid, procs)) c.codexDaemon = true; else delete c.codexDaemon;
      }
    });
  }

  // a desktop terminal that never attached leaves its v-<robotId> session behind
  private async sweepViewerSessions(): Promise<void> {
    const staleMs = this.deps.staleSessionMs ?? 60_000;
    for (const s of await this.deps.tmux.listSessions()) {
      if (s.name.startsWith('v-') && s.attached === 0 && Date.now() - s.created > staleMs) await this.deps.tmux.killSession(s.name);
    }
  }
}
