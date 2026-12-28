import crypto from 'node:crypto';
import { isRobotSaid, shownAgent, type Agent, type AgentStatus, type Delivery } from '@svall/protocol';
import { agentInFront, readComposer } from '../agent/composer.js';
import { settle } from '../agent/reducer.js';
import type { Config } from '../config.js';
import { isAgentCommand } from '../context/launch.js';
import { Blocked, Invalid } from '../errors.js';
import type { Fleet } from '../fleet.js';
import type { Logger } from '../log.js';
import type { Store } from '../store.js';
import { isShellCommand, type Tmux } from '../tmux/tmux.js';

export type WaitResult = AgentStatus | 'timeout' | 'gone';

const STEP_MS = 1000;
// how often a held prompt looks again at its agent's prompt line
const HOLD_MS = 1000;

type Deps = { fleet: Fleet; store: Store; tmux: Tmux; config: Config; log: Logger; reviving: ReadonlyMap<string, unknown> };
// the pane and the agent session a prompt was sent to, which alone may take it; sent hears whether it went in or was dropped
type Held = { text: string; enter: boolean; paneId: string; sessionId?: string; sent?: (ok: boolean) => void };

const laneOf = (id: string, term?: 2) => (term === 2 ? `${id}/2` : id);

/** What is typed into a robot's terminals, the answers to its agent's questions, and waits on that agent. */
export class Prompts {
  // the question each robot's answer is being typed for, so a second answer to it is refused rather than typed too
  private answering = new Map<string, string | undefined>();
  // the prompts each terminal holds until its agent's prompt line is free, oldest first
  private held = new Map<string, Held[]>();
  // one send at a time per terminal, so no paste lands between a look at the prompt line and the paste it allowed
  private lanes = new Map<string, Promise<unknown>>();
  // the waits under way, which look again when a terminal's held prompts run out, as no change to the fleet says so
  private waiters = new Set<() => void>();
  // robots launched with their first prompt whose agent has not reported in yet
  private booting = new Set<string>();

  constructor(private deps: Deps) {}

  // Text goes into an agent's prompt line only while it shows empty: a draft or a dialog the agent did not report holds it,
  // a question it reported refuses it. Each agent queues a prompt sent mid-turn itself. Keys typed into the terminal pass no gate
  // agentOnly refuses a terminal with no agent, as a robot's message is refused
  async run(id: string, text: string, enter: boolean, term?: 2, sent?: (ok: boolean) => void, agentOnly?: boolean): Promise<Delivery> {
    const { fleet } = this.deps;
    const c = fleet.robot(id);
    // a dormant agent wakes with the text as its launch prompt; typed while it boots, a prompt can lose its Enter.
    // A window still alive takes it as a send of its own
    if (!term && enter && !c.tmux && !this.deps.reviving.has(id) && isAgentCommand(c.revive?.command ?? '')) {
      const delivery = (await fleet.reviveRobot(id, text)).delivery ?? 'delivered';
      // a window still alive holds it as a send of its own, which tells nobody when it goes in
      sent?.(true);
      return delivery;
    }
    const lane = laneOf(id, term);
    return this.inLane(lane, async () => {
      const t = fleet.terminal(id, term);
      const free = await this.free(c.name, id, term, t.tmux.paneId);
      // a shell would run a robot's message as commands, its lines one by one
      if (free === undefined && (agentOnly || isRobotSaid(text))) throw new Invalid(`${c.name} runs no agent; svall robot run types into its terminal`);
      // a shell, or a program other than an agent, takes the text as it comes
      if (free === undefined || (free && !this.held.has(lane))) {
        await this.send(id, text, enter, term);
        return 'delivered';
      }
      this.hold(lane, id, term, { text, enter, paneId: t.tmux.paneId, sessionId: t.agent?.sessionId, ...(sent && { sent }) });
      return 'queued';
    });
  }

  // whether the agent's prompt line is in view and empty, or undefined with no agent there; throws while the agent waits on
  // an answer, which a paste could give. the agent is looked at again once the screen is in, as a hook may have come meanwhile
  private async free(name: string, id: string, term: 2 | undefined, paneId: string): Promise<boolean | undefined> {
    const live = () => (term === 2 ? this.deps.store.state.robots[id]?.second : this.deps.store.state.robots[id]);
    const asked = (a?: Agent) => {
      if (a?.status === 'blocked') throw new Blocked(`${name} is waiting on an answer${a.prompt ? ` (${a.prompt})` : ''}; answer it, then send again`);
    };
    const before = live()?.agent;
    asked(before);
    // an agent launched with its first prompt takes nothing typed while it boots; what comes is held for the session it reports
    if (!before && !term && this.booting.has(id)) return false;
    const screen = await this.deps.tmux.screen(paneId);
    const t = live();
    if (!t || t.tmux?.paneId !== paneId || !t.agent !== !before) return false;
    const a = t.agent;
    asked(a);
    // with an agent on record, a shell means it has not started yet, or has exited
    const kind = isShellCommand(screen.command, this.deps.config.shell) ? undefined : a?.kind ?? agentInFront(screen.command);
    if (!kind) return a ? false : undefined;
    const composer = readComposer(kind, screen);
    // Claude Code notifies of its dialog seconds after it shows it; a tool asked about with no prompt line in view is that
    // dialog, which until then only its terminal can answer
    if (composer === 'hidden' && a?.kind === 'claude' && a.askedTool) {
      throw new Blocked(`${name} is waiting on an answer (${a.askedTool}); answer it in its terminal, then send again`);
    }
    return composer === 'empty';
  }

  private hold(lane: string, id: string, term: 2 | undefined, p: Held): void {
    const queue = this.held.get(lane);
    if (queue) { queue.push(p); return; }
    const mine = [p];
    this.held.set(lane, mine);
    const look = (): void => {
      this.inLane(lane, () => this.deliverHeld(lane, id, term))
        .catch((e) => this.deps.log.error(`held prompt ${id}: ${String(e)}`))
        .finally(() => { if (this.held.get(lane) === mine) setTimeout(look, HOLD_MS).unref(); });
    };
    setTimeout(look, HOLD_MS).unref();
  }

  // the oldest held prompt goes in once the agent is between turns with its prompt line free, so a wait takes the end of its
  // turn, not the user's; a pane or agent session other than the one they were sent to drops them all
  private async deliverHeld(lane: string, id: string, term?: 2): Promise<void> {
    const queue = this.held.get(lane);
    if (!queue) return;
    const c = this.deps.store.state.robots[id];
    const t = term === 2 ? c?.second : c;
    // prompts held before the agent reported in are for the first session it reports
    if (t?.agent) for (const p of queue) p.sessionId ??= t.agent.sessionId;
    const gone = () => {
      this.deps.log.info(`${queue.length} held prompt(s) for ${id} dropped: the terminal or its agent they were sent to is gone`);
      this.drop(lane);
    };
    if (!c || !t?.tmux || t.tmux.paneId !== queue[0].paneId || t.agent?.sessionId !== queue[0].sessionId) return gone();
    if (t.agent?.status === 'working') return;
    const free = await this.free(c.name, id, term, t.tmux.paneId).catch((e: unknown) => { if (e instanceof Blocked) return false; throw e; });
    if (free === undefined) return gone();
    if (!free) return;
    await this.send(id, queue[0].text, queue[0].enter, term);
    queue.shift()!.sent?.(true);
    if (!queue.length) this.drop(lane);
  }

  private drop(lane: string): void {
    for (const p of this.held.get(lane) ?? []) p.sent?.(false);
    this.held.delete(lane);
    for (const look of this.waiters) look();
  }

  private inLane<T>(lane: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.lanes.get(lane) ?? Promise.resolve()).then(fn);
    const done = run.catch(() => {});
    this.lanes.set(lane, done);
    void done.then(() => { if (this.lanes.get(lane) === done) this.lanes.delete(lane); });
    return run;
  }

  private async send(id: string, text: string, enter: boolean, term?: 2): Promise<void> {
    const t = this.deps.fleet.terminal(id, term);
    const before = t.agent?.status;
    const asked = t.agent?.promptId;
    const heard = t.agent?.lastActivityAt;
    await this.deps.tmux.sendLine(t.tmux.paneId, text, enter);
    // a submitted prompt makes the agent busy right away; the UserPromptSubmit hook only confirms it.
    // A hook heard while the send was in flight wins, unread included: the turn may have begun, or begun and ended.
    if (enter && t.agent) {
      this.deps.store.update((d) => {
        const slot = term === 2 ? d.robots[id]?.second : d.robots[id];
        const a = slot?.agent;
        if (!slot || !a || a.status !== before || a.promptId !== asked || a.lastActivityAt !== heard) return;
        settle(a, 'working');
        slot.unread = false;
      });
    }
  }

  async answer(id: string, answer: 'approve' | 'deny', promptId?: string): Promise<void> {
    const c = this.deps.fleet.live(id);
    const asked = c.agent?.promptId;
    if (c.agent?.status !== 'blocked') throw new Invalid(`${c.name} is not waiting on an answer`);
    if (promptId !== undefined && promptId !== asked) throw new Invalid(`${c.name} has moved on from that question`);
    if (this.answering.has(id) && this.answering.get(id) === asked) throw new Invalid(`${c.name}'s answer is already in`);
    this.answering.set(id, asked);
    // an answer to a newer question may have been typed meanwhile; its hold stays
    const release = () => { if (this.answering.get(id) === asked) this.answering.delete(id); };
    try { await this.deps.tmux.sendBytes(c.tmux.paneId, Buffer.from(answer === 'approve' ? '\r' : '\x1b')); }
    catch (e) { release(); throw e; }
    // OpenCode's plugin reports each answer, and a key may only open a further step: Esc's hold stays until the plugin moves
    // the card on, Enter's lifts after a step, as a question's next part takes an Enter of its own
    if (c.agent.kind === 'opencode') {
      if (answer === 'approve') setTimeout(release, STEP_MS).unref();
      return;
    }
    release();
    this.settleAnswer(id, asked, answer);
  }

  // Enter typed into the terminal takes the question's highlighted option and Esc or ^C turns it down, as the
  // keys `answer` sends do; only the keys a viewer sends through the daemon are seen here
  typed(id: string, data: Buffer, asked: string | undefined): void {
    const key = data.toString('latin1');
    const answer = key === '\r' ? 'approve' : key === '\x1b' || key === '\x03' ? 'deny' : undefined;
    if (answer && asked) this.settleAnswer(id, asked, answer);
  }

  waitFor(id: string, until: AgentStatus[], timeoutMs: number, signal?: AbortSignal, term?: 2): Promise<WaitResult> {
    return this.until<WaitResult>(() => {
      const c = this.deps.store.state.robots[id];
      const t = term === 2 ? c?.second : c;
      if (!term && c?.handover) return undefined;
      if (!t?.tmux) return 'gone';
      // robot messages held for the user have the main terminal ask the user
      const a = term === 2 ? t.agent : shownAgent(c);
      // the turn of a prompt still held has not begun, so the end of the turn before it does not count
      const ended = a?.status === 'done' || a?.status === 'idle';
      if (a && until.includes(a.status) && !(ended && this.held.has(laneOf(id, term)))) return a.status;
      return undefined;
    }, timeoutMs, 'timeout', signal);
  }

  // true once the SessionStart hook has attached an agent; false when the window dies or the wait runs out
  waitForAgent(id: string, timeoutMs: number): Promise<boolean> {
    return this.until(() => {
      const c = this.deps.store.state.robots[id];
      if (!c || !c.tmux) return false;
      return c.agent ? true : undefined;
    }, timeoutMs, false);
  }

  // a robot boots until its agent reports in, its window goes or the wait runs out
  boot(id: string, timeoutMs: number): void {
    this.booting.add(id);
    void this.waitForAgent(id, timeoutMs).then(() => this.booting.delete(id));
  }

  /** Takes back a prompt held for a robot's main terminal, by its text; false once it has gone in or when none is held. */
  unhold(id: string, text: string): Promise<boolean> {
    const lane = laneOf(id);
    return this.inLane(lane, async () => {
      const queue = this.held.get(lane);
      const at = queue?.findIndex((p) => p.text === text) ?? -1;
      if (!queue || at < 0) return false;
      queue.splice(at, 1);
      if (!queue.length) {
        this.held.delete(lane);
        for (const look of this.waiters) look();
      }
      return true;
    });
  }

  busy(id: string): boolean {
    return this.held.has(id) || this.lanes.has(id) || this.answering.has(id) || this.booting.has(id);
  }

  holds(id: string): boolean {
    return this.held.has(laneOf(id)) || this.held.has(laneOf(id, 2));
  }

  forget(id: string): void {
    this.answering.delete(id);
    this.drop(laneOf(id));
    this.drop(laneOf(id, 2));
  }

  stop(): void {
    for (const lane of [...this.held.keys()]) this.drop(lane);
  }

  // Claude Code fires no hook when Esc ends the turn, though Esc on a question asked while background agents
  // run ends no turn; a hook that moved the agent on while the key was sent wins
  private settleAnswer(id: string, asked: string | undefined, answer: 'approve' | 'deny'): void {
    this.deps.store.update((d) => {
      const a = d.robots[id]?.agent;
      if (a?.status !== 'blocked' || a.promptId !== asked || a.kind === 'opencode') return;
      // Claude Code's question dialog takes an Enter per question and one to submit, with no hook between: each Enter
      // moves it to a question of its own id, and the tool's run ends it
      if (answer === 'approve' && a.kind === 'claude' && a.askedTool === 'AskUserQuestion') { a.promptId = crypto.randomUUID(); return; }
      a.status = answer === 'approve' || a.background ? 'working' : 'idle';
      delete a.prompt;
      delete a.promptId;
      delete a.asking;
    });
  }

  // the first answer `check` gives, now or after a change to the fleet; `timedOut` once the wait runs out
  private until<T>(check: () => T | undefined, timeoutMs: number, timedOut: T, signal?: AbortSignal): Promise<T> {
    const now = check();
    if (now !== undefined) return Promise.resolve(now);
    return new Promise((resolve, reject) => {
      const finish = (fn: () => void) => { unsub(); this.waiters.delete(look); clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(); };
      const onAbort = () => finish(() => reject(new Error('wait cancelled')));
      const look = () => { const r = check(); if (r !== undefined) finish(() => resolve(r)); };
      const unsub = this.deps.store.subscribe(look);
      this.waiters.add(look);
      const timer = setTimeout(() => finish(() => resolve(timedOut)), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
