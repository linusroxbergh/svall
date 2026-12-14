import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isRobotSaid, type Asks, type Robot } from '@svall/protocol';
import { askMessage, failHeldAsks, startAskReplies } from '../src/fleet/asks.js';
import { silentLogger } from '../src/log.js';
import { Store } from '../src/store.js';
import { cleanHomes, makeHome, waitFor } from './helpers.js';

const labels = [{ n: 1, label: 'User-level install' }, { n: 2, label: 'Agent tool lists' }];

describe('askMessage', () => {
  it('askMessage puts the numbered labels above the text', () => {
    expect(askMessage(labels, '1 yes\n2 merge them')).toBe('On what you raised for me to decide:\n1 User-level install\n2 Agent tool lists\n\n1 yes\n2 merge them');
  });

  it("the message reads as the user's prompt", () => {
    expect(isRobotSaid(askMessage(labels, '[svall] 3 skip'))).toBe(false);
  });
});

describe('startAskReplies', () => {
  afterEach(() => cleanHomes());

  function world(read: (id: string) => Promise<string>, here = true, before?: Asks['sent']) {
    const store = Store.load(path.join(makeHome(), 'state.json'), () => {});
    const sent: Asks['sent'] = { text: '1 yes', labels, at: 10, delivery: 'delivered', deliveredAt: 11 };
    store.update((d) => {
      d.robots.c_a = {
        id: 'c_a', islandId: 'i', cell: { x: 0, y: 0 }, name: 'kit', portrait: 'fox', note: '', instructions: '', cwd: '/tmp', context: [],
        tmux: { windowId: '@1', paneId: '%1' }, shell: { lastOutputAt: 0 }, unread: false,
        agent: { kind: 'claude', sessionId: 's', status: 'working', lastActivityAt: 11, lastPrompt: { id: 'p1', text: askMessage(labels, '1 yes'), at: 11 } },
        asks: { next: 3, open: [], sent: before ?? sent },
      } as Robot;
    });
    const status = (s: 'working' | 'done' | 'idle') => store.update((d) => { d.robots.c_a.agent!.status = s; });
    const stop = startAskReplies({ store, read, log: silentLogger, here: () => here, retryMs: 5 });
    return { store, status, stop };
  }

  it('the reply is stored once for the turn that answered it', async () => {
    let reads = 0;
    const w = world(async () => { reads++; return `Done: ${'x'.repeat(9000)}`; });
    w.status('done');
    await waitFor(() => !!w.store.state.robots.c_a.asks?.sent?.reply);
    expect(w.store.state.robots.c_a.asks!.sent!.reply!.text).toHaveLength(8000);
    w.status('working');
    w.status('done');
    await new Promise((r) => setTimeout(r, 20));
    expect(reads).toBe(1);
    w.stop();
  });

  it('stores no placeholder as the reply, and reads again shortly for the answer', async () => {
    const said = ['[no final message: its last turn was interrupted or ended after a tool call, or it has not had one]', 'Done.'];
    const w = world(async () => said.shift()!);
    w.status('done');
    await waitFor(() => !!w.store.state.robots.c_a.asks?.sent?.reply);
    expect(w.store.state.robots.c_a.asks!.sent!.reply!.text).toBe('Done.');
    w.stop();
  });

  it('fails a message held here before a restart, which went with it', () => {
    const w = world(async () => 'x', true, { text: '1 yes', labels, at: 10, delivery: 'queued' });
    failHeldAsks(w.store, () => true);
    expect(w.store.state.robots.c_a.asks!.sent).toMatchObject({ delivery: 'failed', error: expect.any(String) });
    w.stop();
  });

  it('starting again after a pause fails no message still held here', () => {
    const w = world(async () => 'x', true, { text: '1 yes', labels, at: 10, delivery: 'queued' });
    w.stop();
    const again = startAskReplies({ store: w.store, read: async () => 'x', log: silentLogger, here: () => true });
    expect(w.store.state.robots.c_a.asks!.sent!.delivery).toBe('queued');
    again();
  });

  it('fails a message held on another machine once its terminal is gone, though its agent is kept', async () => {
    const w = world(async () => 'x', false, { text: '1 yes', labels, at: 10, delivery: 'queued' });
    w.store.update((d) => { d.robots.c_a.agent!.lastPrompt = { id: 'p0', text: 'before', at: 9 }; delete d.robots.c_a.tmux; });
    await waitFor(() => w.store.state.robots.c_a.asks?.sent?.delivery === 'failed');
    w.stop();
  });

  it('fails a message held on another machine once its pane or agent session is not the one it was sent to', async () => {
    for (const change of [(c: Robot) => { c.agent!.sessionId = 's2'; }, (c: Robot) => { c.tmux!.paneId = '%2'; }]) {
      const w = world(async () => 'x', false, { text: '1 yes', labels, at: 10, delivery: 'queued', paneId: '%1', sessionId: 's' });
      w.store.update((d) => { d.robots.c_a.agent!.lastPrompt = { id: 'p0', text: 'before', at: 9 }; });
      await new Promise((r) => setTimeout(r, 10));
      expect(w.store.state.robots.c_a.asks!.sent!.delivery).toBe('queued');
      w.store.update((d) => change(d.robots.c_a));
      await waitFor(() => w.store.state.robots.c_a.asks?.sent?.delivery === 'failed');
      w.stop();
    }
  });

  it('stores the reply of a turn that ends idle', async () => {
    const w = world(async () => 'Done.');
    w.status('idle');
    await waitFor(() => !!w.store.state.robots.c_a.asks?.sent?.reply);
    w.stop();
  });

  it('reads no reply for a turn that was over before the message was known', async () => {
    let reads = 0;
    const w = world(async () => { reads++; return 'old'; });
    w.stop();
    w.status('done');
    const again = startAskReplies({ store: w.store, read: async () => { reads++; return 'old'; }, log: silentLogger, here: () => true });
    w.store.update((d) => { d.robots.c_a.note = 'unrelated'; });
    await new Promise((r) => setTimeout(r, 20));
    expect(reads).toBe(0);
    again();
  });

  it('stores a reply in brackets that is the answer, not a placeholder', async () => {
    const w = world(async () => '[x] install done\n[ ] lists: merged, as you said]');
    w.status('done');
    await waitFor(() => !!w.store.state.robots.c_a.asks?.sent?.reply);
    w.stop();
  });

  it('fails a message held on another machine once the robot has no agent to take it', async () => {
    const w = world(async () => 'x', false, { text: '1 yes', labels, at: 10, delivery: 'queued' });
    w.store.update((d) => { d.robots.c_a.agent!.lastPrompt = { id: 'p0', text: 'before', at: 9 }; });
    await new Promise((r) => setTimeout(r, 10));
    expect(w.store.state.robots.c_a.asks!.sent!.delivery).toBe('queued');
    w.store.update((d) => { delete d.robots.c_a.agent; });
    await waitFor(() => w.store.state.robots.c_a.asks?.sent?.delivery === 'failed');
    w.stop();
  });

  it('stores no reply for a turn that some other prompt began', async () => {
    let reads = 0;
    const w = world(async () => { reads++; return 'other'; });
    w.store.update((d) => { d.robots.c_a.agent!.lastPrompt = { id: 'p2', text: 'something else', at: 12 }; });
    w.status('done');
    await new Promise((r) => setTimeout(r, 20));
    expect(reads).toBe(0);
    expect(w.store.state.robots.c_a.asks!.sent!.reply).toBeUndefined();
    w.stop();
  });

  it('does not take the prompt before a message on another machine, though it reads the same, for that message going in', async () => {
    const w = world(async () => 'ok', false);
    w.store.update((d) => { d.robots.c_a.asks!.sent = { text: '1 yes', labels, at: 12, delivery: 'queued', lastPromptId: 'p1' }; });
    await new Promise((r) => setTimeout(r, 10));
    expect(w.store.state.robots.c_a.asks!.sent!.delivery).toBe('queued');
    w.store.update((d) => { d.robots.c_a.agent!.lastPrompt = { id: 'p2', text: askMessage(labels, '1 yes'), at: 13 }; });
    await waitFor(() => w.store.state.robots.c_a.asks?.sent?.delivery === 'delivered');
    w.stop();
  });

  it('marks a message queued on another machine delivered once the robot takes it as its prompt', async () => {
    const w = world(async () => 'ok', false);
    w.store.update((d) => { d.robots.c_a.asks!.sent = { text: '1 yes', labels, at: 10, delivery: 'queued' }; });
    await waitFor(() => w.store.state.robots.c_a.asks?.sent?.delivery === 'delivered');
    expect(w.store.state.robots.c_a.asks!.sent!.deliveredAt).toBe(11);
    w.stop();
  });
});
