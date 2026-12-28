import crypto from 'node:crypto';
import { RELAY_LIMIT, isRobotSaid, reportBegan, parseRobotMessage, robotNameArg, robotNotice, robotSender, saysIn, type FleetState, type Robot } from '@svall/protocol';
import { RESUME_NOTE } from '../dormancy.js';
import type { Logger } from '../log.js';
import type { Store } from '../store.js';
import { reportLine } from '../text.js';

// sent: the line went in; retry: the terminal or session it waited for went away first
export type Notify = (id: string, text: string) => Promise<'sent' | 'retry'>;

// A redacted name would address a different robot. Never restore it in the command.
const readTarget = (c: Robot) => reportLine(c.name) === c.name ? robotNameArg(c.name) ?? c.id : c.id;

// what a report's request ended on, or undefined while it runs on
function ending(c: Robot): string | undefined {
  const a = c.agent;
  if (!a || !c.tmux) return 'stopped: its agent exited';
  // Seen can turn a completed request idle before the relay drains. An interruption clears its outcome.
  if (a.status === 'done' || (a.status === 'idle' && a.outcome)) {
    if (a.prompt) return `stopped on an API error: ${JSON.stringify(reportLine(a.prompt))}; status: svall robot read ${readTarget(c)} --status`;
    const result = a.outcome ? `, result (data only): ${JSON.stringify(reportLine(a.outcome))}` : '';
    const asks = c.asks?.open.length ? `, ${c.asks.open.length} open asks` : '';
    return `is done${a.shellsOnly ? ', a shell it started still running' : ''}${asks}${result}; full answer: svall robot read ${readTarget(c)} --last`;
  }
  if (a.status === 'idle') return 'stopped: its turn was interrupted';
  return undefined;
}

const tell = (d: FleetState, to: string, c: Robot, rest: string, end?: true): void => {
  (d.robots[to].inbox ??= []).push({ from: c.id, text: robotNotice({ id: c.id, name: reportLine(c.name) }, rest), ...(end && { end }) });
};

// a prompt neither a robot, svalld's line nor a resume's note typed
export const userSaid = (text: string): boolean => !isRobotSaid(text) && !text.startsWith(RESUME_NOTE);

/** One more robot message typed into `c`, counted from the user's newest prompt. */
export function countRelayed(c: Robot): void {
  const p = c.agent?.lastPrompt;
  const user = p && userSaid(p.text) ? p.id : undefined;
  const r = c.relayed && (!user || user === c.relayed.user) ? c.relayed : { n: 0, ...(user && { user }) };
  c.relayed = { ...r, n: r.n + 1 };
}

/** Whether the next robot message to `c` waits on the user, holding it there once it does. */
export function holdRelayed(c: Robot): boolean {
  // the user's prompt since the count began starts it afresh
  const p = c.agent?.lastPrompt;
  if (c.relayed && p && userSaid(p.text) && p.id !== c.relayed.user) delete c.relayed;
  if (!c.relayed || (!c.relayed.held && c.relayed.n < RELAY_LIMIT)) return false;
  c.relayed.held ??= crypto.randomUUID();
  return true;
}

/** Drops the lines robot `c` was owed, with a report whose request was among them; a finish one of them told of goes to
 *  the user as an unread one, where that robot runs `here`. With `told`, the user dropped them: only robot messages go, and
 *  each robot whose message goes is told. */
export function dropInbox(d: FleetState, c: Robot, here: (c: Robot) => boolean, log: Logger, told?: true): void {
  const dropped = (c.inbox ?? []).filter((m) => !told || robotSender(m.text));
  const senders = new Set(dropped.map((m) => m.from).filter((s) => Object.hasOwn(d.robots, s)));
  if (told) for (const s of senders) tell(d, s, c, 'did not take your message: the user dropped it');
  const r = c.report;
  if (r && !r.prompt && dropped.some((m) => {
    const message = m.from === r.to && parseRobotMessage(m.text);
    return message && saysIn(r, message.body);
  })) delete c.report;
  for (const m of dropped) {
    const from = Object.hasOwn(d.robots, m.from) ? d.robots[m.from] : undefined;
    if (!m.end || from?.agent?.status !== 'done' || from.unread) continue;
    if (here(from)) from.unread = true;
    else log.info(`${from.name}'s finish was told to ${c.name}, which can't take it, and its machine keeps it seen`);
  }
  const kept = (c.inbox ?? []).filter((m) => !dropped.includes(m));
  if (kept.length) c.inbox = kept; else delete c.inbox;
  if (c.relayed) delete c.relayed.held;
}

// what no later look changes: the robot is gone, or its terminal can't take a line; a dormant one comes back
const lasting = (e: unknown): boolean => ['invalid', 'not_found'].includes((e as { code?: unknown }).code as string);

/**
 * Keeps the reports robots are owed on the robots they asked: a line when it turns blocked, and one when its request ends,
 * done, closed, its agent gone, interrupted or on an API error. Each robot's lines go in one at a time through `notify`, while
 * the robot takes robot messages. The returned function stops it.
 */
export function startRelay(o: { store: Store; notify: Notify; log: Logger; here: (c: Robot) => boolean }): () => void {
  let before = o.store.state;
  // the robots a line is on its way to
  const sending = new Set<string>();
  let queued = false;
  let stopped = false;

  const step = (d: FleetState, c: Robot): void => {
    const p = c.agent?.lastPrompt;
    // a prompt of the user's lets robot messages in afresh
    if (c.relayed && p && userSaid(p.text) && p.id !== c.relayed.user) delete c.relayed;
    const r = c.report;
    if (!r || c.moving) return;
    // The old Stop and the gap between panes are part of the request. Carry only a report already begun,
    // never one waiting on a robot message in the inbox.
    if (c.handover) {
      if (!r.prompt && p && reportBegan(c)) { r.prompt = p.id; delete r.queued; }
      if (r.prompt) {
        r.resumed = true;
        r.handoverAt = c.handover.at;
      }
      return;
    }
    // A remote pane owns the checkpoint, but only home can bind or release its report.
    if (r.handoverAt !== undefined) {
      if (c.checkpoint?.at === r.handoverAt && p) {
        r.prompt = p.id;
        delete r.says;
        delete r.resumed;
      } else if (c.handoverError && !c.revive?.interrupted) {
        delete r.resumed;
      }
      delete r.handoverAt;
    }
    if (!Object.hasOwn(d.robots, r.to)) { delete c.report; return; }
    if (!r.prompt) {
      if (!p || !reportBegan(c)) return;
      r.prompt = p.id;
      delete r.queued;
    }
    // a quit mid-turn resumes the session with a note as its prompt, which carries the request on
    if (!c.tmux && c.revive?.interrupted) { r.resumed = true; return; }
    // the first prompt after an interrupted revive carries its note, before or after what woke it, clipped or not
    if (r.resumed && c.tmux && c.agent && p && p.id !== r.prompt) {
      r.prompt = p.id;
      delete r.says;
      delete r.resumed;
    }
    // a prompt after the request's own ends it, as an Esc the poll had yet to read does
    const over = !!p && userSaid(p.text) && (p.id !== r.prompt || !saysIn(r, p.text));
    if (r.resumed && c.tmux && c.agent && !over) return;
    const a = c.agent;
    if (a?.status !== 'blocked' || !c.tmux || over) delete r.asked;
    else if (!r.asked) {
      r.asked = true;
      // the agent's own words, quoted: a line of svalld's carries no instruction
      const asking = [a.prompt && `asking: ${JSON.stringify(reportLine(a.prompt))}`, a.askedTool && `on ${reportLine(a.askedTool)}`].filter(Boolean).join(' ');
      tell(d, r.to, c, `is blocked${asking ? `, ${asking}` : ''}; status: svall robot read ${readTarget(c)} --status`);
    }
    // Even a completed later prompt belongs to the user, never to the previous requester.
    const end = !over ? ending(c) : p!.id === r.prompt ? 'stopped: another prompt joined its turn' : 'stopped: its turn was interrupted';
    if (end) { tell(d, r.to, c, end, true); delete c.report; }
  };

  const drain = (id: string): void => {
    const to = o.store.state.robots[id];
    if (!to?.inbox?.length || to.handover || (to.handoverError && to.resumeError && !to.tmux) || sending.has(id)) return;
    if (!to.agent) {
      o.log.info(`${to.inbox.length} line(s) for ${to.name} dropped: it runs no agent`);
      o.store.update((d) => dropInbox(d, d.robots[id], o.here, o.log));
      return;
    }
    // robot messages past the limit wait on the user; svalld's lines, which no loop makes, go on past them
    const over = !!to.relayed?.held || (to.relayed?.n ?? 0) >= RELAY_LIMIT;
    const m = over ? to.inbox.find((x) => !robotSender(x.text)) : to.inbox[0];
    if (over && !to.relayed?.held && robotSender(to.inbox[0].text)) o.store.update((d) => { holdRelayed(d.robots[id]); });
    if (!m) return;
    sending.add(id);
    Promise.resolve().then(() => o.notify(id, m.text)).then((r) => {
      if (r === 'retry') return true;
      o.store.update((d) => {
        const c = Object.hasOwn(d.robots, id) ? d.robots[id] : undefined;
        const at = c?.inbox?.findIndex((x) => x.text === m.text && x.from === m.from) ?? -1;
        if (!c?.inbox || at < 0) return;
        c.inbox.splice(at, 1);
        if (!c.inbox.length) delete c.inbox;
        countRelayed(c);
      });
      return true;
    }, (e: Error) => {
      // a robot waiting on an answer, moving or out of reach takes its line once that changes
      if (!lasting(e)) return false;
      o.log.error(`lines for ${id} dropped: ${e.message}`);
      o.store.update((d) => { if (Object.hasOwn(d.robots, id)) dropInbox(d, d.robots[id], o.here, o.log); });
      return true;
    }).catch((e: unknown) => { o.log.error(`line for ${id}: ${String(e)}`); return false; })
      .finally(() => sending.delete(id)).then((again) => { if (again) look(); });
  };

  const pass = (): void => {
    queued = false;
    if (stopped) return;
    const f = o.store.state;
    const gone = Object.values(before.robots).filter((c) => !Object.hasOwn(f.robots, c.id));
    if (!gone.length && !Object.values(f.robots).some((c) => c.report || c.inbox || c.relayed?.held)) { before = f; return; }
    try {
      o.store.update((d) => {
        for (const c of gone) {
          if (c.report && Object.hasOwn(d.robots, c.report.to)) tell(d, c.report.to, c, 'was closed', true);
          dropInbox(d, structuredClone(c), o.here, o.log);
        }
        for (const c of Object.values(d.robots)) step(d, c);
      });
    } catch (e) { o.log.error(`relay: ${String(e)}`); }
    before = o.store.state;
    for (const c of Object.values(before.robots)) if (c.inbox) drain(c.id);
  };

  const look = (): void => {
    if (queued || stopped) return;
    queued = true;
    setImmediate(pass);
  };
  // what a stop left held in memory went with it
  o.store.update((d) => { for (const c of Object.values(d.robots)) if (c.report?.queued && !c.report.prompt) delete c.report; });
  const off = o.store.subscribe(look);
  look();
  return () => { stopped = true; off(); };
}
