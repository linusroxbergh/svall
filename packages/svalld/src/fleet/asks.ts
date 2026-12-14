import type { AskRef, Asks, FleetState, Robot } from '@svall/protocol';
import type { Logger } from '../log.js';
import type { Store } from '../store.js';

const REPLY_MAX = 8000;
const RETRY_MS = 2000;

/** The user's message on a robot's open asks, under the numbers and labels it answers, as typed into the robot's prompt. */
export const askMessage = (open: AskRef[], text: string): string =>
  ['On what you raised for me to decide:', ...open.map((a) => `${a.n} ${a.label}`), '', text].join('\n');

const plain = (s: string): string => s.replace(/\s+/g, ' ').trim();

// a hook clips a long prompt and an agent may wrap a paste, so the message is known by its head
const carriesAsks = (prompt: string, sent: NonNullable<Asks['sent']>): boolean =>
  plain(prompt).includes(plain(askMessage(sent.labels, sent.text)).slice(0, 1000));

// what robot.read --last says in brackets when a turn has no answer to give
const placeholder = (text: string): boolean =>
  /^\[(?:no final message: |its last turn ended on an error: |[^\n]* is still working\]$|[^\n]* is waiting on an answer)/.test(text.trim());

const failed = (s: NonNullable<Asks['sent']>, error: string): void => { s.delivery = 'failed'; s.error = error; };

const moved = (c: Robot, s: NonNullable<Asks['sent']>): boolean =>
  (!!s.paneId && c.tmux?.paneId !== s.paneId) || (!!s.sessionId && c.agent?.sessionId !== s.sessionId);

/** Fails each message on the asks of a robot `here` that was still held when svalld started, as only svalld's memory held it. */
export function failHeldAsks(store: Store, here: (c: Robot) => boolean): void {
  store.update((d) => {
    for (const c of Object.values(d.robots)) {
      if (c.asks?.sent?.delivery === 'queued' && here(c)) failed(c.asks.sent, 'svalld restarted before it went in');
    }
  });
}

/**
 * Keeps each robot's message on its asks current from its agent: delivered once the agent takes it as its prompt, which a
 * message held on another machine learns no other way, failed once nothing is left to take it, and the agent's answer stored as
 * the reply when the turn it began ends. `read` is the newest answer as `robot.read --last` gives it. The returned function stops it.
 */
export function startAskReplies(o: { store: Store; read: (id: string) => Promise<string>; log: Logger; here: (c: Robot) => boolean; retryMs?: number }): () => void {
  let before: FleetState = o.store.state;
  const reading = new Set<string>();
  let queued = false;
  let stopped = false;

  // the turn the message began has ended and nothing answered it yet
  const owed = (c: Robot | undefined, at: number): boolean => {
    const s = c?.asks?.sent, a = c?.agent;
    return s?.at === at && s.delivery === 'delivered' && !s.reply && (a?.status === 'done' || a?.status === 'idle') && !!a.lastPrompt && carriesAsks(a.lastPrompt.text, s);
  };
  // a transcript can land after the turn's end is heard, so a turn with nothing to show yet is read once more
  const reply = (id: string, at: number, again = true): void => {
    reading.add(id);
    o.read(id).then((text) => {
      if (placeholder(text)) throw new Error(text);
      o.store.update((d) => {
        const s = Object.hasOwn(d.robots, id) ? d.robots[id].asks?.sent : undefined;
        if (s?.at === at && !s.reply) s.reply = { text: text.slice(0, REPLY_MAX), at: Date.now() };
      });
    }).catch((e: unknown) => {
      o.log.info(`no reply read for ${id}'s asks: ${String(e)}`);
      if (again && !stopped) setTimeout(() => { if (!stopped && owed(o.store.state.robots[id], at)) reply(id, at, false); }, o.retryMs ?? RETRY_MS).unref?.();
    }).finally(() => reading.delete(id));
  };

  const pass = (): void => {
    queued = false;
    if (stopped) return;
    const f = o.store.state;
    const queuedOn = Object.values(f.robots).filter((c) => c.asks?.sent?.delivery === 'queued');
    const took = queuedOn.filter((c) => c.agent?.lastPrompt && c.agent.lastPrompt.id !== c.asks!.sent!.lastPromptId
      && carriesAsks(c.agent.lastPrompt.text, c.asks!.sent!));
    // another machine drops a held message, untold, once the pane or agent session it was sent to is gone
    const lost = queuedOn.filter((c) => !took.includes(c) && !o.here(c) && (!c.tmux || !c.agent || moved(c, c.asks!.sent!)));
    if (took.length || lost.length) {
      o.store.update((d) => {
        for (const { id } of took) {
          const s = d.robots[id].asks!.sent!;
          s.delivery = 'delivered';
          s.deliveredAt = d.robots[id].agent!.lastPrompt!.at;
        }
        for (const { id, name } of lost) failed(d.robots[id].asks!.sent!, `${name}'s terminal or agent went before it went in`);
      });
    }
    for (const c of Object.values(o.store.state.robots)) {
      const s = c.asks?.sent;
      const was = Object.hasOwn(before.robots, c.id) ? before.robots[c.id].agent?.status : undefined;
      if (s && !reading.has(c.id) && was === 'working' && owed(c, s.at)) reply(c.id, s.at);
    }
    before = o.store.state;
  };

  const look = (): void => {
    if (queued || stopped) return;
    queued = true;
    setImmediate(pass);
  };
  const off = o.store.subscribe(look);
  return () => { stopped = true; off(); };
}
