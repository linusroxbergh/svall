import type { AskRef, Asks, FleetState } from '@svall/protocol';
import type { Logger } from '../log.js';
import type { Store } from '../store.js';

export const REPLY_MAX = 8000;

/** The user's message on a robot's open asks, under the numbers and labels it answers, as typed into the robot's prompt. */
export const askMessage = (open: AskRef[], text: string): string =>
  ['On what you raised for me to decide:', ...open.map((a) => `${a.n} ${a.label}`), '', text].join('\n');

const plain = (s: string): string => s.replace(/\s+/g, ' ').trim();

// a hook clips a long prompt and an agent may wrap a paste, so the message is known by its head
export const carriesAsks = (prompt: string, sent: NonNullable<Asks['sent']>): boolean =>
  plain(prompt).includes(plain(askMessage(sent.labels, sent.text)).slice(0, 1000));

/**
 * Keeps each robot's message on its asks current from its agent: delivered once the agent takes it as its prompt, which a
 * message held on another machine learns no other way, and the agent's answer stored as the reply when the turn it began ends.
 * `read` is the newest answer as `robot.read --last` gives it. The returned function stops it.
 */
export function startAskReplies(o: { store: Store; read: (id: string) => Promise<string>; log: Logger }): () => void {
  let before: FleetState = o.store.state;
  const reading = new Set<string>();
  let queued = false;
  let stopped = false;

  const reply = (id: string, at: number): void => {
    reading.add(id);
    o.read(id).then((text) => o.store.update((d) => {
      const s = Object.hasOwn(d.robots, id) ? d.robots[id].asks?.sent : undefined;
      if (s?.at === at && !s.reply) s.reply = { text: text.slice(0, REPLY_MAX), at: Date.now() };
    }), (e: unknown) => o.log.info(`no reply read for ${id}'s asks: ${String(e)}`)).finally(() => reading.delete(id));
  };

  const pass = (): void => {
    queued = false;
    if (stopped) return;
    const f = o.store.state;
    const took = Object.values(f.robots).filter((c) => {
      const s = c.asks?.sent, p = c.agent?.lastPrompt;
      return s?.delivery === 'queued' && p && carriesAsks(p.text, s);
    });
    if (took.length) {
      o.store.update((d) => {
        for (const { id } of took) {
          const s = d.robots[id].asks!.sent!;
          s.delivery = 'delivered';
          s.deliveredAt = d.robots[id].agent!.lastPrompt!.at;
        }
      });
    }
    for (const c of Object.values(o.store.state.robots)) {
      const s = c.asks?.sent, a = c.agent;
      const was = Object.hasOwn(before.robots, c.id) ? before.robots[c.id].agent?.status : undefined;
      if (s?.delivery !== 'delivered' || s.reply || reading.has(c.id) || !a?.lastPrompt || !carriesAsks(a.lastPrompt.text, s)) continue;
      if (was === 'working' && (a.status === 'done' || a.status === 'idle')) reply(c.id, s.at);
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
