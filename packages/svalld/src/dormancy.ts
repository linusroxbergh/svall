import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { DORMANT_AFTER_HOURS, isSessionId, lastActive, type Agent, type AgentKind, type Robot, type TerminalSlot } from '@svall/protocol';
import { running, settle } from './agent/reducer.js';
import { claudeTranscript, hooksFor } from './hooks/receiver.js';
import type { Logger } from './log.js';
import { PRIVATE_SERVER } from './processes.js';
import type { Store } from './store.js';
import { shq } from './text.js';
import type { Tmux } from './tmux/tmux.js';

const exec = promisify(execFile);

// flags are the launch flags to resume with, already quoted
export function reviveCommand(t: TerminalSlot, flags: string[] = []): string {
  if (!t.agent || !isSessionId(t.agent.sessionId)) return '';
  // a codex robot's cwd follows its commands into worktrees; resumed from one, codex would stop to ask which directory
  const words = t.agent.kind === 'codex' ? ['codex', 'resume', '-c', 'tui.resume_cwd=session', ...flags]
    : t.agent.kind === 'opencode' ? ['opencode', ...flags, '-s'] : ['claude', ...flags, '--resume'];
  return [...words, t.agent.sessionId].join(' ');
}

/** `revive` for a session whose recorded folder this machine lacks (`gone`): Codex then takes the folder its window opens
 *  in and records it, so the next revive needs nothing more. */
export const resumeHere = (revive: string, gone: boolean): string =>
  (gone ? revive.replace(/^codex resume -c tui\.resume_cwd=session /, 'codex resume -c tui.resume_cwd=current ') : revive);

/** The command that starts a new session with the launch flags `revive`, as `reviveCommand` built it for `sessionId`, resumes with. */
export function freshCommand(revive: string, kind: AgentKind, sessionId: string): string {
  const resume = kind === 'codex' ? /^codex resume -c tui\.resume_cwd=session(.*) (\S+)$/ : kind === 'opencode' ? /^opencode(.*) -s (\S+)$/ : /^claude(.*) --resume (\S+)$/;
  const m = resume.exec(revive);
  return m?.[2] === sessionId ? `${kind}${m[1]}` : kind;
}

/** The fresh start, with its launch flags, of a dormant terminal whose Claude resume names a session that saved no
 *  transcript, as one never prompted leaves: Claude has nothing to resume it from. */
export function unsaved(t: TerminalSlot): string | undefined {
  const a = t.agent;
  const revive = t.revive?.command;
  if (a?.kind !== 'claude' || !a.transcriptPath || !revive?.startsWith('claude ') || !revive.endsWith(` --resume ${a.sessionId}`)) return undefined;
  return fs.existsSync(claudeTranscript(a.transcriptPath, a.sessionId)) ? undefined : freshCommand(revive, 'claude', a.sessionId);
}

// a terminal without a window keeps its directory and the command that brings its session back. `flags` are the
// launch flags ps showed the agent's process; without them, the ones remembered at its start
export function markSlotDormant(t: TerminalSlot, flags?: string[]): void {
  delete t.tmux;
  dropBrief(t);
  t.revive = { command: reviveCommand(t, flags ?? t.agent?.flags) };
  delete t.agent?.monitors;
  delete t.agent?.subagents;
  delete t.agent?.background;
  delete t.agent?.shellsOnly;
  // nothing runs until the revive, so no question is left open and no turn goes on; a finished result stays
  if (t.agent && (t.agent.status === 'blocked' || t.agent.status === 'working')) {
    settle(t.agent, 'idle');
    delete t.agent.asking;
  }
}

// a resumed session sits at its prompt, and its subagents, background agents and commands died with the process
export const RESUME_NOTE = 'A restart ended this session mid-turn. Subagents, background agents and background commands '
  + 'you had running were stopped and will not report back. Check what they finished, rerun what is still needed, '
  + 'and carry on with the task.';

export const resumeNote = (moved?: { from: string; to: string }): string => (moved
  ? `${RESUME_NOTE} The folder this session last worked in, ${moved.from}, is not on this machine; it works in ${moved.to} now, so check a path from earlier in this conversation before using it.`
  : RESUME_NOTE);

// a revive's SessionStart gets the whole brief, so what the session was told before is never read again
export const dropBrief = (t: TerminalSlot): void => { if (t.agent) delete t.agent.brief; };

export function markDormant(c: Robot, flags?: string[]): void {
  delete c.hint;
  delete c.codexDaemon;
  if (c.agent) c.agent.lastActivityAt = lastActive(c.agent);
  delete c.agent?.restingSince;
  // its monitors, subagents and background shells die with it, which a finished turn says nothing of
  const interrupted = !!c.agent?.monitors || !!c.agent?.subagents || !!c.agent?.background || c.agent?.status === 'blocked' || c.agent?.status === 'working';
  markSlotDormant(c, flags);
  if (interrupted && c.revive?.command) c.revive.interrupted = true;
}

// a plain side shell goes with its window; a second that ran an agent stays behind to be revived, unless the agent
// sends no SessionEnd and the last poll saw it quit `atShell`
export function loseSecond(c: Robot, flags?: string[], atShell = false): void {
  const a = c.second?.agent;
  if (a && !(atShell && !hooksFor(a.kind).includes('SessionEnd'))) markSlotDormant(c.second!, flags);
  else delete c.second;
}

/** When an agent's rest began: its last turn, or the rest it was resumed in, or the user's last look, whichever is latest. */
export const restFrom = (a: Agent, seenAt = 0): number => Math.max(lastActive(a), seenAt);

/** Leaves `c`, just ended by a quit, reboot or crash, to resume at the next start if its agent was at rest since `since`. */
export function keepResting(c: Robot, since: number): void {
  if (c.agent && c.revive?.command && !c.revive.interrupted) c.agent.restingSince = since;
}

// an agent resting this long since its last turn or the user's last look, with nothing running or unseen; a failed or
// usage-limited turn stays up. A second terminal open is the user's own shell, which only a sleep closes
export function drowsy(c: Robot, now: number, afterMs: number, seenAt = 0): boolean {
  const a = c.agent;
  if (!c.tmux || c.second?.tmux || !a || c.unread || a.background || a.monitors || a.prompt || !isSessionId(a.sessionId)) return false;
  return (a.status === 'idle' || a.status === 'done') && now - restFrom(a, seenAt) >= afterMs;
}

// the launch flags a resume repeats, and those it reads past: Claude restores its model, agent and permission mode bar a
// bypass, and only Claude regains --add-dir from context. Any unlisted flag may be lost on resume, so it leaves the agent be
const FLAGS: Record<AgentKind, { kept: string[]; keptSwitches: string[]; dropped: string[]; droppedSwitches: string[] }> = {
  claude: {
    kept: ['--effort'],
    keptSwitches: ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions'],
    dropped: ['-w', '--worktree', '--add-dir', '-r', '--resume', '--model', '--agent', '-n', '--name', '--permission-mode'],
    droppedSwitches: ['-c', '--continue', '--fork-session', '--verbose', '--ide'],
  },
  codex: {
    kept: ['-m', '--model', '-p', '--profile', '-s', '--sandbox', '-a', '--ask-for-approval', '--local-provider'],
    keptSwitches: ['--dangerously-bypass-approvals-and-sandbox', '--yolo', '--oss', '--approve-for-me', '--dangerously-bypass-hook-trust'],
    dropped: ['-c', '--config', '-C', '--cd', '--add-dir'],
    droppedSwitches: ['--no-daemon'],
  },
  opencode: {
    kept: [],
    keptSwitches: ['--auto', '--yolo', '--dangerously-skip-permissions'],
    dropped: ['-s', '--session'],
    droppedSwitches: ['-c', '--continue', '--standalone'],
  },
};
// the flags whose value may be left out
const OPTIONAL = ['-w', '--worktree', '-r', '--resume'];
// a value is typed into a shell on revive, so only a plain word is carried
const PLAIN = /^[\w.:@/[\]-]+$/;

/** The flags a resume needs again from `args`, the command line ps prints for the agent's pid, quoted for a shell;
 * undefined when that process is not the agent or its launch can't be repeated. */
export function startFlags(args: string, kind: AgentKind, fresh = false): string[] | undefined {
  const { kept, keptSwitches, dropped, droppedSwitches } = FLAGS[kind];
  const words = args.trim().split(/\s+/);
  if (!runsAgent(args, kind)) return undefined;
  let i = path.basename(words[0]) === 'node' ? 2 : 1;
  let resume = false;
  const out: string[] = [];
  // ps joins argv with spaces, so a prompt's words can pass for flags and one value can pass for several words: the
  // options end at `--` or the first bare word, past which no word may look like a flag
  for (; i < words.length; i++) {
    const w = words[i];
    // svalld puts an OpenCode prompt last, and its words can pass for flags
    if (w === '--' || (kind === 'opencode' && /^--prompt(=|$)/.test(w))) return out;
    // codex takes resume or fork after its global flags, as the robot's zsh puts --no-daemon first, and the
    // session as a word among the options
    if (kind === 'codex' && !resume && (w === 'resume' || w === 'fork')) { resume = true; continue; }
    if (resume && isSessionId(w)) continue;
    if (!w.startsWith('-')) return words.slice(i).some((x) => x.startsWith('-')) ? undefined : out;
    if (keptSwitches.includes(w)) { out.push(w); continue; }
    if (droppedSwitches.includes(w)) continue;
    const eq = w.indexOf('=');
    const flag = eq > 0 ? w.slice(0, eq) : w;
    if (!kept.includes(flag) && !dropped.includes(flag)) return undefined;
    const next = words[i + 1];
    const value = eq > 0 ? w.slice(eq + 1) : next !== undefined && !next.startsWith('-') ? words[++i] : undefined;
    if (value === undefined) {
      if (OPTIONAL.includes(flag)) continue;
      return undefined;
    }
    // A fresh Claude session cannot recover its role, permissions or model from the old conversation.
    const repeat = fresh && (kind === 'claude' && ['--model', '--agent', '--permission-mode'].includes(flag)
      || kind === 'codex' && ['-c', '--config'].includes(flag) && !/^(tui\.resume_cwd|check_for_update_on_startup)=/.test(value));
    if (repeat && kind === 'codex' && /^[\w.-]+=[\w.:@/\[\]-]+$/.test(value)) { out.push(flag, shq(value)); continue; }
    if (!repeat && !kept.includes(flag) && !(flag === '--permission-mode' && value === 'bypassPermissions')) continue;
    if (!PLAIN.test(value)) return undefined;
    out.push(flag, shq(value));
  }
  return out;
}

/** Whether `args`, as ps prints them, run the agent: its own binary, or node running Claude Code's script. */
export function runsAgent(args: string, kind: AgentKind): boolean {
  const words = args.trim().split(/\s+/);
  const script = kind === 'claude' && path.basename(words[0]) === 'node' && (!!words[1]?.endsWith('/claude-code/cli.js') || path.basename(words[1] ?? '') === 'claude');
  // npm installs OpenCode's binary as opencode.exe
  const bin = path.basename(words[0]);
  return bin === kind || (kind === 'opencode' && bin === 'opencode.exe') || script;
}

/** The process among `procs` running `a`: its pid on record while that runs the agent. A resumed Codex names no process
 *  until its first prompt, so one is known by the session its command line names. */
export function agentProc<P extends Pick<Proc, 'pid' | 'args'>>(a: Agent | undefined, procs: P[]): P | undefined {
  if (!a) return undefined;
  return procs.find((p) => p.pid === a.pid && runsAgent(p.args, a.kind))
    ?? (a.kind === 'codex' ? procs.find((p) => runsAgent(p.args, a.kind) && p.args.split(/\s+/).includes(a.sessionId)) : undefined);
}

/** The launch flags a resume would repeat for `c`'s agent among `procs`; undefined when it can't be resumed. */
export function sleepFlags(c: Robot, procs: Pick<Proc, 'pid' | 'args'>[]): string[] | undefined {
  const a = c.agent;
  const proc = agentProc(a, procs);
  if (!a || !proc || !isSessionId(a.sessionId) || !a.transcriptPath || !fs.existsSync(a.transcriptPath)) return undefined;
  return startFlags(proc.args, a.kind);
}

export type Proc = { pid: number; ppid: number; pgid: number; args: string };

/** Every process, as ps lists them; throws when ps fails or outstays 5 s. */
export async function processes(): Promise<Proc[]> {
  const { stdout } = await exec('ps', ['-axww', '-o', 'pid=,ppid=,pgid=,args='], { timeout: 5_000, maxBuffer: 64 * 1024 * 1024 });
  return stdout.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), args: m[4] }] : [];
  });
}

/** Remembers on `t`'s agent the launch flags a resume repeats, read off its process among `procs`, for a dormancy
 *  that finds no process to read them from. */
export function rememberFlags(t: TerminalSlot, procs: Proc[]): void {
  const a = t.agent;
  const proc = a && procs.find((p) => p.pid === a.pid);
  if (!a || !proc) return;
  const flags = startFlags(proc.args, a.kind);
  if (flags?.length) a.flags = flags; else delete a.flags;
}

// Claude's Bash tool gives each command its own process group while MCP servers share the agent's, so a descendant in
// another group is background work. OpenCode's private server has its own group and gives every shell and MCP or
// language server one too, which ps can't tell apart, so any of them holds off dormancy
export function runsInBackground(pid: number, procs: Proc[]): boolean {
  const own = new Set([procs.find((p) => p.pid === pid)?.pgid]);
  const below = [pid];
  for (let i = 0; i < below.length; i++) {
    for (const p of procs) {
      if (p.ppid !== below[i]) continue;
      if (!own.has(p.pgid)) {
        if (below[i] !== pid || !runsAgent(p.args, 'opencode') || !PRIVATE_SERVER.test(p.args)) return true;
        own.add(p.pgid);
      }
      below.push(p.pid);
    }
  }
  return false;
}

// a hung-up agent runs its SessionEnd hooks, for at most a minute, before it exits; a resume started meanwhile would
// write to the same session
export async function exited(pid: number, waitMs = 60_000): Promise<void> {
  for (let n = 0; n < waitMs / 100 && running(pid); n++) await new Promise((r) => setTimeout(r, 100));
  if (running(pid)) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
}

/** `ending`: the windows of agents ended for idleness or put to sleep, until tmux has closed them and what they ran has
 *  exited. `runsHere` absent means every robot runs on this machine. */
export type Sleep = { store: Store; tmux: Tmux; log: Logger; processes: () => Promise<Proc[]>; ending: Map<string, Promise<void>>; runsHere?: (c: Robot) => boolean };

// ends each agent idle past the fleet's limit to free what it holds, its robot dormant with a revive that resumes it.
// `seen` is when the user last looked at each robot; one `holding` a prompt for its agent has work still to come
export async function endIdleAgents(o: Sleep, seen: ReadonlyMap<string, number>, stopped: () => boolean, holding: (id: string) => boolean): Promise<void> {
  const hours = o.store.state.dormantAfterHours ?? DORMANT_AFTER_HOURS;
  if (!hours) return;
  const afterMs = hours * 3_600_000;
  const due = (c: Robot) => (o.runsHere?.(c) ?? true) && !holding(c.id) && drowsy(c, Date.now(), afterMs, seen.get(c.id));
  const idle = Object.values(o.store.state.robots).filter(due);
  if (!idle.length) return;
  const procs = await o.processes();
  for (const c of idle) {
    // the fleet stopped while ps ran or the last agent exited
    if (stopped()) return;
    const a = c.agent!;
    // a pid gone or now another program, a launch the resume can't repeat, background work or no transcript leaves it be
    const proc = agentProc(a, procs);
    const flags = proc && startFlags(proc.args, a.kind);
    if (!proc || !flags || runsInBackground(proc.pid, procs) || !a.transcriptPath || !fs.existsSync(a.transcriptPath)) continue;
    // a prompt, a close or a revive while ps ran leaves it be
    const cur = o.store.state.robots[c.id];
    if (!cur?.tmux || cur.tmux.windowId !== c.tmux?.windowId || !due(cur)) continue;
    // dormant before the kill: the SessionEnd the kill sends then finds no live robot to clear
    o.store.update((d) => { markDormant(d.robots[c.id], flags); });
    const closing = o.tmux.killWindow(cur.tmux.windowId).then(
      () => exited(proc.pid).then(() => o.log.info(`${cur.name} dormant after ${hours} h idle`)),
      (e) => o.log.error(`dormant ${c.id}: ${String(e)}`),
    );
    o.ending.set(c.id, closing);
    await closing;
    o.ending.delete(c.id);
  }
}

// the quit's own work: every robot dormant with the revive that resumes it, then the tmux server gone
export async function endAll(o: Sleep, reviving: ReadonlyMap<string, Promise<unknown>>, looked: ReadonlyMap<string, number>): Promise<void> {
  // an agent ended for idleness or a sleep can take a minute to exit, and the server's end reaches it anyway
  const settled = Promise.all([...o.ending.values(), ...reviving.values()].map((p) => p.catch(() => {})));
  await Promise.race([settled, new Promise((r) => setTimeout(r, 2000))]);
  // without ps, each agent resumes with the flags remembered at its start, and none is waited on
  const procs = await o.processes().catch((e) => { o.log.error(`quit: ps failed, resuming each agent with the flags it started with: ${String(e)}`); return []; });
  // only a process still running its agent is waited on, and killed if it outstays the wait
  const pids: number[] = [];
  // dormant before the kill: the SessionEnd the kill sends then finds no live robot to clear
  o.store.update((d) => {
    for (const c of Object.values(d.robots)) {
      if (!(o.runsHere?.(c) ?? true)) continue;
      const second = agentProc(c.second?.agent, procs);
      if (second) pids.push(second.pid);
      if (c.second?.tmux) loseSecond(c, second ? startFlags(second.args, c.second.agent!.kind) : undefined);
      if (!c.tmux) continue;
      const proc = agentProc(c.agent, procs);
      if (proc) pids.push(proc.pid);
      const since = c.agent && restFrom(c.agent, looked.get(c.id));
      markDormant(c, proc ? startFlags(proc.args, c.agent!.kind) : undefined);
      if (since !== undefined) keepResting(c, since);
    }
  });
  // written now: what the quit has left to do can take seconds, and the daemon may not outlive them
  await o.store.flush();
  await o.tmux.killServer();
  // a resume opened right after must not write to a session still ending
  await Promise.all(pids.map((pid) => exited(pid, 5000)));
}
