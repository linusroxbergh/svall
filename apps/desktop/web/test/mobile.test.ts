import { afterEach, describe, expect, it, vi } from 'vitest';
import { needingUser, type Event, type MachineId, type PushStatus, type Robot } from '@svall/protocol';
import type { Api } from '../src/api.js';
import { encode } from '../src/base64.js';
import { answersInline, blockedAsk, nextWaiting, sections, subtitle, waiting, waitingOn } from '../src/mobile/list.js';
import { linkText } from '../src/mobile/urls.js';
import { linkTerminal, type Screen } from '../src/mobile/term.js';
import { parseRoute, routePath } from '../src/mobile/route.js';
import { NO_PAGE, phonesHere } from '../src/phoneText.js';
import { chr, fleet, isl } from './fixtures.js';
import { cwdChoices } from '../src/mobile/choices.js';
import { islandCwd } from '../src/selectors.js';
import { disablePush, enablePush, keyBytes, needsInstall, readPush, sameApplicationServerKey, setPushStatuses, subscriptionParams } from '../src/mobile/push.js';
import { dragOffset, isSwipe, REVEAL, settle } from '../src/mobile/swipe.js';
import { dragToScroll, holdScroll, lineSteps, onHold, scrollTerm, withoutClicks, type TouchSurface } from '../src/mobile/scroll.js';
import { KEY_ROW, keyGroups } from '../src/mobile/keys.js';
import { startMission } from '../src/mobile/mission.js';

type TermEvent = Extract<Event, { event: `term.${string}` }>;

const b64 = (s: string) => encode(new TextEncoder().encode(s));

function harness() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const sent: string[][] = [];
  const handlers = new Set<(e: TermEvent) => void>();
  let painted = '';
  const screen = {
    cols: 41, rows: 24,
    write: (b: Uint8Array) => { painted += new TextDecoder().decode(b); },
    reset: () => { painted = ''; },
  } satisfies Screen;
  // the source the page has the fleet from, which it can leave for another
  let on = 'mac';
  // each api speaks for the source it was asked of, so one held across a switch still reaches the old source
  const api = () => {
    const at = on;
    return {
      call: (method: string, params: Record<string, unknown>) => { calls.push({ method, params }); sent.push([method, at]); return Promise.resolve({ screen: b64(at === 'mac' ? 'seed' : `seed ${at}`) }); },
      fire: (method: string, params: Record<string, unknown>) => { calls.push({ method, params }); sent.push([method, at]); },
    } as unknown as Api;
  };
  const link = linkTerminal({ api, subscribe: (h) => { handlers.add(h); return () => handlers.delete(h); } }, 'c1', screen);
  const emit = (e: TermEvent) => { for (const h of [...handlers]) h(e); };
  return { link, calls, sent, emit, size: screen, screen: () => painted, viewers: () => handlers.size, switchTo: (to: string) => { on = to; } };
}

describe('phone terminal', () => {
  it('opens at the screen size, then streams output onto it', async () => {
    const h = harness();
    await h.link.open();
    expect(h.calls[0]).toEqual({ method: 'term.open', params: { id: 'c1', cols: 41, rows: 24, lines: 2000 } });
    expect(h.screen()).toBe('seed');
    h.emit({ event: 'term.output', data: { id: 'c1', data: b64('+more') } });
    expect(h.screen()).toBe('seed+more');
  });

  it('sends a size the screen settled on while the open ran, and none when it held still', async () => {
    const h = harness();
    const opening = h.link.open();
    h.size.cols = 50;
    await opening;
    expect(h.calls.slice(1)).toEqual([{ method: 'term.resize', params: { id: 'c1', cols: 50, rows: 24 } }]);
    const still = harness();
    await still.link.open();
    expect(still.calls.map((c) => c.method)).toEqual(['term.open']);
  });

  it('ignores frames for another robot', async () => {
    const h = harness();
    await h.link.open();
    h.emit({ event: 'term.output', data: { id: 'c9', data: b64('elsewhere') } });
    expect(h.screen()).toBe('seed');
  });

  it('repaints from scratch on resync', async () => {
    const h = harness();
    await h.link.open();
    h.emit({ event: 'term.output', data: { id: 'c1', data: b64('stale') } });
    h.emit({ event: 'term.resync', data: { id: 'c1', screen: b64('fresh') } });
    expect(h.screen()).toBe('fresh');
  });

  it('reopening after a reconnect repaints and leaves one subscription behind', async () => {
    const h = harness();
    await h.link.open();
    h.emit({ event: 'term.output', data: { id: 'c1', data: b64('before lock') } });
    await h.link.open();
    expect(h.screen()).toBe('seed');
    expect(h.viewers()).toBe(1);
  });

  it('an open that fails after a newer one leaves the newer one streaming', async () => {
    const handlers = new Set<(e: TermEvent) => void>();
    const answers: { resolve(v: unknown): void; reject(e: Error): void }[] = [];
    let painted = '';
    const link = linkTerminal({
      api: () => ({ call: () => new Promise((resolve, reject) => { answers.push({ resolve, reject }); }), fire: () => {} }) as unknown as Api,
      subscribe: (h) => { handlers.add(h); return () => { handlers.delete(h); }; },
    }, 'c1', { cols: 41, rows: 24, write: (b) => { painted += new TextDecoder().decode(b); }, reset: () => { painted = ''; } });
    const first = link.open();
    const second = link.open();
    answers[0].reject(new Error('gone'));
    await expect(first).rejects.toThrow('gone');
    answers[1].resolve({ screen: b64('seed') });
    await second;
    for (const h of handlers) h({ event: 'term.output', data: { id: 'c1', data: b64('+more') } });
    expect(painted).toBe('seed+more');

    const third = link.open();
    answers[2].reject(new Error('gone'));
    await expect(third).rejects.toThrow('gone');
    expect(handlers.size).toBe(0);
  });

  it('opens again, and types, on the source the page has turned to', async () => {
    const h = harness();
    await h.link.open();
    h.switchTo('linus-vault');
    await h.link.open();
    h.link.input('y');
    expect(h.screen()).toBe('seed linus-vault');
    expect(h.sent).toEqual([['term.open', 'mac'], ['term.open', 'linus-vault'], ['term.input', 'linus-vault']]);
  });

  it('sends keys and sizes as the daemon expects, and stops on close', async () => {
    const h = harness();
    await h.link.open();
    h.link.input('\x03');
    h.link.resize();
    h.link.close();
    expect(h.calls.slice(1)).toEqual([
      { method: 'term.input', params: { id: 'c1', data: b64('\x03') } },
      { method: 'term.resize', params: { id: 'c1', cols: 41, rows: 24 } },
      { method: 'term.close', params: { id: 'c1' } },
    ]);
    h.emit({ event: 'term.output', data: { id: 'c1', data: b64('after') } });
    expect(h.screen()).toBe('seed');
  });
});

describe('phone fleet list', () => {
  it('leads with the island whose crew needs the user, and lists empty islands last', () => {
    const f = fleet();
    f.islands.i_z = isl('i_z', 'zulu', 24);
    f.robots.c3 = chr('c3', 'i_z', { x: 1, y: 1 }, { agent: { kind: 'claude', sessionId: 's', transcriptPath: '/t', status: 'blocked', lastActivityAt: 0 } });
    const groups = sections(f);
    expect(groups.map((g) => g.island.name)).toEqual(['zulu', 'alpha', 'beta', 'empty', 'mission control']);
    expect(groups[3].robots).toEqual([]);
    expect(groups[0].robots.map((c) => c.id)).toEqual(['c3']);
    expect(waiting(f)).toBe(1);
  });

  // a push carries the daemon's count for the Home Screen icon, and the open page sets its own: the two agree
  it('counts the robots that need the user as the daemon counts them for the Home Screen icon', () => {
    const agent = (status: 'working' | 'idle' | 'blocked' | 'done') => ({ kind: 'claude' as const, sessionId: 's', transcriptPath: '/t', status, lastActivityAt: 0 });
    const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
    const term2 = { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, unread: false };
    const cases: [Partial<Robot>, number][] = [
      [{ agent: agent('idle') }, 0],
      [{ agent: agent('done'), unread: true }, 1],
      [{ agent: agent('idle'), second: { ...term2, unread: true } }, 1],
      [{ agent: agent('blocked') }, 1],
      [{ agent: agent('blocked'), tmux: undefined }, 0],
      [{ agent: agent('blocked'), moving: { id: 'mv_0123456789', to: vault, phase: 'bundle' } }, 0],
      [{ agent: agent('blocked'), machine: vault }, 0],
      [{ agent: agent('idle'), second: { ...term2, agent: agent('blocked') } }, 1],
      [{ agent: agent('idle'), second: { ...term2, tmux: undefined, agent: agent('blocked') } }, 0],
      [{ agent: agent('idle'), relayed: { n: 200, held: 'h1' } }, 1],
    ];
    for (const [extra, want] of cases) {
      const f = { ...fleet(), robots: { c0: chr('c0', 'i_b', { x: 1, y: 1 }, extra) }, machines: { [vault]: { name: 'linus-vault', reachable: false, since: 0 } } };
      expect([needingUser(f), waiting(f)]).toEqual([want, want]);
    }
  });

  it("puts a robot's own note under its name, on one line, and nothing when there is none", () => {
    expect(subtitle(chr('c', 'i_b', { x: 0, y: 0 }, { note: 'fix the login\n\nsee the PR ' }))).toBe('fix the login · see the PR');
    const noteless = chr('c', 'i_b', { x: 0, y: 0 }, {
      agent: { kind: 'claude', sessionId: 's', transcriptPath: '/t', status: 'idle', brief: '# Svall context', lastActivityAt: 0 },
      repo: { root: '/r', mainRoot: '/r', branch: 'main', isWorktree: false },
    });
    expect(subtitle(noteless)).toBe('');
  });

  it('puts what a blocked robot asks in place of its note, and the note back once it asks nothing', () => {
    const asking = chr('c', 'i_b', { x: 0, y: 0 }, {
      note: 'fix the login', agent: { kind: 'claude', sessionId: 's', transcriptPath: '/t', status: 'blocked', prompt: 'Allow Bash:\nrm -rf dist?', lastActivityAt: 0 },
    });
    expect(subtitle(asking, true)).toBe('Allow Bash: · rm -rf dist?');
    expect(subtitle({ ...asking, agent: { ...asking.agent!, prompt: undefined } }, true)).toBe('fix the login');
    expect(subtitle(asking)).toBe('fix the login');
    const stale = { ...asking.agent!, status: 'done' as const, prompt: 'API Error: overloaded' };
    const second = { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, agent: { ...asking.agent!, prompt: 'Allow Edit?' }, unread: false };
    expect(subtitle({ ...asking, agent: stale, second }, true)).toBe('Allow Edit?');
  });

  it('finds the next robot waiting on the user in the list\'s order, coming round from the top, and none when only this one waits', () => {
    const f = fleet();
    const agent = (status: 'blocked' | 'done') => ({ kind: 'claude' as const, sessionId: 's', transcriptPath: '/t', status, lastActivityAt: 0 });
    f.islands.i_z = isl('i_z', 'zulu', 24);
    f.robots.c3 = chr('c3', 'i_z', { x: 1, y: 1 }, { agent: agent('blocked') });
    f.robots.c4 = chr('c4', 'i_z', { x: 2, y: 1 }, { agent: agent('done'), unread: true });
    // done and read waits on nobody
    f.robots.c5 = chr('c5', 'i_a', { x: 2, y: 1 }, { agent: agent('done') });
    f.robots.c6 = chr('c6', 'i_b', { x: 2, y: 2 }, { agent: agent('blocked') });
    // island by island, as the list draws them
    expect(sections(f).flatMap((s) => s.robots.map((c) => c.id))).toEqual(['c6', 'c0', 'c1', 'c3', 'c4', 'c5', 'c2']);
    expect(nextWaiting(f, 'c6')?.id).toBe('c3');
    expect(nextWaiting(f, 'c3')?.id).toBe('c4');
    expect(nextWaiting(f, 'c4')?.id).toBe('c6');
    expect(nextWaiting(f, 'c1')?.id).toBe('c3');
    const alone = fleet();
    alone.robots.c3 = chr('c3', 'i_a', { x: 2, y: 1 }, { agent: agent('blocked') });
    expect(nextWaiting(alone, 'c3')).toBeUndefined();
    // unread in one terminal while the other works still counts as waiting, as in the list's count
    const both = fleet();
    both.robots.c3 = alone.robots.c3;
    both.robots.c0 = chr('c0', 'i_b', { x: 1, y: 1 }, { agent: agent('done'), unread: true,
      second: { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, agent: { ...agent('done'), status: 'working' }, unread: false } });
    expect(waiting(both)).toBe(2);
    expect(nextWaiting(both, 'c3')?.id).toBe('c0');
  });
});

describe('phone waiting page', () => {
  const agent = (status: 'working' | 'idle' | 'blocked' | 'done', extra = {}) => ({ kind: 'claude' as const, sessionId: 's', transcriptPath: '/t', status, lastActivityAt: 0, ...extra });
  const term2 = { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, unread: false };

  it('lists robots blocked on an answer apart from those with unread work, in the list\'s order', () => {
    const f = fleet();
    f.islands.i_z = isl('i_z', 'zulu', 24);
    f.robots.c3 = chr('c3', 'i_z', { x: 1, y: 1 }, { agent: agent('blocked') });
    f.robots.c4 = chr('c4', 'i_z', { x: 2, y: 1 }, { agent: agent('done'), unread: true });
    f.robots.c5 = chr('c5', 'i_a', { x: 2, y: 1 }, { agent: agent('done') });
    f.robots.c6 = chr('c6', 'i_b', { x: 2, y: 2 }, { agent: agent('blocked') });
    // its window gone, nothing waits on the user, whatever the agent last said
    f.robots.c7 = chr('c7', 'i_b', { x: 3, y: 2 }, { agent: agent('blocked'), tmux: undefined });
    f.robots.c8 = chr('c8', 'i_b', { x: 4, y: 2 }, { agent: agent('working'), second: { ...term2, agent: agent('blocked') } });
    const { asks, unread } = waitingOn(f);
    expect(asks.map((c) => c.id)).toEqual(['c6', 'c8', 'c3']);
    expect(unread.map((c) => c.id)).toEqual(['c4']);
    expect(asks.length + unread.length).toBe(waiting(f));
  });

  it('leaves out a robot whose only need is the asks it saved', () => {
    const f = fleet();
    f.robots.c3 = chr('c3', 'i_b', { x: 1, y: 1 }, { agent: agent('working'), asks: { next: 2, open: [{ n: 1, label: 'a', text: 'A?', at: 0 }] } });
    expect(waiting(f)).toBe(0);
    expect(waitingOn(f)).toEqual({ asks: [], unread: [] });
    expect(nextWaiting(f, 'c0')).toBeUndefined();
  });

  it('reads the ask from the terminal that is blocked, the main one first', () => {
    const main = agent('blocked', { prompt: 'Allow Bash?', askedTool: 'Bash', askedFor: 'pnpm test', promptId: 'p1' });
    const second = agent('blocked', { prompt: 'Allow Edit?', askedTool: 'Edit', askedFor: 'a.ts', promptId: 'p2' });
    expect(blockedAsk(chr('c', 'i_b', { x: 0, y: 0 }, { agent: main, second: { ...term2, agent: second } }))).toEqual({ term: 1, agent: main });
    expect(blockedAsk(chr('c', 'i_b', { x: 0, y: 0 }, { agent: agent('working'), second: { ...term2, agent: second } }))).toEqual({ term: 2, agent: second });
    expect(blockedAsk(chr('c', 'i_b', { x: 0, y: 0 }, { agent: agent('done') }))).toBeUndefined();
  });

  it('answers on the card only a yes or no the main terminal asks, which the machine the page reaches takes', () => {
    const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
    const mac = '11111111-1111-4111-8111-111111111111' as MachineId;
    const via = { machine: vault, home: mac };
    const ask = (c: Robot) => blockedAsk(c)!;
    const permission = chr('c', 'i_b', { x: 0, y: 0 }, { agent: agent('blocked', { askedTool: 'Bash', promptId: 'p1' }) });
    expect(answersInline(permission, ask(permission))).toBe(true);
    for (const tool of ['AskUserQuestion', 'request_user_input']) {
      const question = { ...permission, agent: agent('blocked', { askedTool: tool }) };
      expect(answersInline(question, ask(question))).toBe(false);
    }
    const unnamed = { ...permission, agent: agent('blocked', { promptId: 'p2' }) };
    expect(answersInline(unnamed, ask(unnamed))).toBe(false);
    const second = chr('c', 'i_b', { x: 0, y: 0 }, { agent: agent('working'), second: { ...term2, agent: agent('blocked', { askedTool: 'Bash' }) } });
    expect(answersInline(second, ask(second))).toBe(false);
    // through a worker, a robot on another machine takes no answer, and held robot messages only the home's
    expect(answersInline(permission, ask(permission), via)).toBe(false);
    const own = { ...permission, machine: vault };
    expect(answersInline(own, ask(own), via)).toBe(true);
    const held = chr('c', 'i_b', { x: 0, y: 0 }, { machine: vault, agent: agent('idle'), relayed: { n: 3, held: 'h1' } });
    expect(answersInline(held, ask(held))).toBe(true);
    expect(answersInline(held, ask(held), via)).toBe(false);
  });
});

describe('links in the long-press text', () => {
  it('links each URL, leaving its closing punctuation out, and merges the plain text between', () => {
    expect(linkText([
      { text: 'see https://svall.dev/a?b=1.', wrapped: false },
      { text: '(http://x.io) done', wrapped: false },
    ])).toEqual([
      'see ', { href: 'https://svall.dev/a?b=1', text: 'https://svall.dev/a?b=1' }, '.\n(',
      { href: 'http://x.io', text: 'http://x.io' }, ') done',
    ]);
  });

  it('links each row a wrapped URL crosses to the whole URL, keeping the rows apart', () => {
    expect(linkText([
      { text: 'PR https://github.com/o/r', wrapped: false },
      { text: '/pull/7 is up', wrapped: true },
      { text: 'https://github.com/o/r', wrapped: false },
    ])).toEqual([
      'PR ', { href: 'https://github.com/o/r/pull/7', text: 'https://github.com/o/r' }, '\n',
      { href: 'https://github.com/o/r/pull/7', text: '/pull/7' }, ' is up\n',
      { href: 'https://github.com/o/r', text: 'https://github.com/o/r' },
    ]);
  });

  it('keeps an empty row as a line of its own', () => {
    expect(linkText([{ text: 'a', wrapped: false }, { text: '', wrapped: false }, { text: 'b', wrapped: false }])).toEqual(['a\n\nb']);
  });
});

describe('phone routes', () => {
  it('reads a robot out of the path and writes it back', () => {
    expect(parseRoute('/')).toEqual({ view: 'fleet' });
    expect(parseRoute('/robot/c_ab12')).toEqual({ view: 'robot', id: 'c_ab12' });
    expect(parseRoute('/robot/c_ab12/')).toEqual({ view: 'robot', id: 'c_ab12' });
    expect(parseRoute('/settings')).toEqual({ view: 'fleet' });
    expect(parseRoute('/robot/%')).toEqual({ view: 'fleet' });
    expect(routePath({ view: 'robot', id: 'c_ab12' })).toBe('/robot/c_ab12');
    expect(routePath({ view: 'fleet' })).toBe('/');
    expect(parseRoute('/waiting')).toEqual({ view: 'waiting' });
    expect(routePath({ view: 'waiting' })).toBe('/waiting');
  });
});

describe('phone cwd choices', () => {
  it("offers the island's own directories first, then the fleet's, then the default, once each", () => {
    const f = fleet();
    f.robots.c0.cwd = '/Users/me/a';
    f.robots.c1.cwd = '/Users/me/a-wt';
    f.robots.c1.repo = { root: '/Users/me/a-wt', mainRoot: '/Users/me/a', branch: 'x', isWorktree: true };
    f.robots.c2.cwd = '/Users/me/b';
    expect(cwdChoices(f, 'i_b').map((c) => c.path)).toEqual(['/Users/me/a', '/Users/me/b', '~', '/mc']);
    expect(cwdChoices(f, 'i_b')[0].label).toBe('~/a');
    expect(cwdChoices(f, 'home').map((c) => c.path)).toEqual(['/mc', '/Users/me/a', '/Users/me/b', '~']);
    expect(cwdChoices(f, 'i_e').map((c) => c.path)).toEqual(['/Users/me/a', '/Users/me/b', '~', '/mc']);
  });

  it("offers the island's folder first", () => {
    const f = fleet();
    f.islands.i_b.folder = '~/code/x';
    expect(cwdChoices(f, 'i_b').map((c) => c.path)).toEqual(['~/code/x', '/tmp', '~', '/mc']);
  });

  it("on a worker, offers only the folders of the robots running there, the island's own first", () => {
    const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
    const f = fleet();
    Object.assign(f.robots.c0, { machine: vault, cwd: '/home/me/a' });
    Object.assign(f.robots.c2, { machine: vault, cwd: '/home/me/b-wt', repo: { root: '/home/me/b-wt', mainRoot: '/home/me/b', branch: 'x', isWorktree: true } });
    f.robots.c1.cwd = '/Users/me/on-the-mac';
    expect(cwdChoices(f, 'i_a', vault).map((c) => c.path)).toEqual(['/home/me/b', '/home/me/a']);
    expect(cwdChoices(f, 'home', vault).map((c) => c.path)).toEqual(['/home/me/a', '/home/me/b']);
    expect(cwdChoices(f, 'i_b', '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a' as MachineId)).toEqual([]);
    f.islands.i_b.folder = '~/code/x';
    expect(cwdChoices(f, 'i_b', '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a' as MachineId).map((c) => c.path)).toEqual(['~/code/x']);
    f.islands.i_b.folder = '/Users/me/x';
    expect(cwdChoices(f, 'i_b', '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a' as MachineId)).toEqual([]);
  });

  it("starts a one-tap robot in its island's repo, the home cwd, or the fleet default", () => {
    const f = fleet();
    f.robots.c0.cwd = '/Users/me/a-wt';
    f.robots.c0.repo = { root: '/Users/me/a-wt', mainRoot: '/Users/me/a', branch: 'x', isWorktree: true };
    f.robots.c1.cwd = '/Users/me/b';
    expect(islandCwd(f, 'i_b')).toBe('/Users/me/a');
    expect(islandCwd(f, 'home')).toBe('/mc');
    expect(islandCwd(f, 'i_e')).toBe('~');
  });
});

describe('phone push helpers', () => {
  it("turns the daemon's base64url key into bytes", () => {
    expect(Array.from(keyBytes('AQID'))).toEqual([1, 2, 3]);
    expect(Array.from(keyBytes('_-8'))).toEqual([255, 239]);
  });

  it('asks an iPhone or an iPad to install first, and nobody else', () => {
    const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
    expect(needsInstall({ userAgent: ios })).toBe(true);
    expect(needsInstall({ userAgent: ios, standalone: true })).toBe(false);
    expect(needsInstall({ userAgent: mac, maxTouchPoints: 5 })).toBe(true);
    expect(needsInstall({ userAgent: mac, maxTouchPoints: 0 })).toBe(false);
    expect(needsInstall({ userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120' })).toBe(false);
  });

  it('keeps of a subscription only what the daemon encrypts for', () => {
    const sub = { toJSON: () => ({ endpoint: 'https://push.example/a', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } }) };
    expect(subscriptionParams(sub, ['blocked'])).toEqual({ endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' }, statuses: ['blocked'] });
    expect(() => subscriptionParams({ toJSON: () => ({ endpoint: 'x' }) }, [])).toThrow(/incomplete/);
  });

  it('trusts a subscription only against the current daemon key', () => {
    expect(sameApplicationServerKey(keyBytes('AQID').buffer, 'AQID')).toBe(true);
    expect(sameApplicationServerKey(keyBytes('BAUG').buffer, 'AQID')).toBe(false);
    expect(sameApplicationServerKey(null, 'AQID')).toBe(false);
  });
});

type FakeSub = { endpoint: string; options: { applicationServerKey: ArrayBuffer | null }; toJSON(): { endpoint: string; keys: Record<string, string> }; unsubscribe(): Promise<boolean> };
const fakeSub = (endpoint: string, key: string): FakeSub => ({
  endpoint, options: { applicationServerKey: keyBytes(key).buffer as ArrayBuffer },
  toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
  unsubscribe: vi.fn(() => Promise.resolve(true)),
});

// a browser with a service worker ready and a daemon whose key is AQID; `known` is what the daemon holds for the endpoint
function pushEnv(o: { sub?: FakeSub; known?: PushStatus[]; permission?: string } = {}) {
  let sub: FakeSub | null = o.sub ?? null;
  const subscribe = vi.fn((_opts: { applicationServerKey: Uint8Array }) => Promise.resolve(sub = fakeSub('https://push.example/new', 'AQID')));
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14)', serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: () => Promise.resolve(sub), subscribe } }) } });
  vi.stubGlobal('window', { PushManager: class {}, Notification: class {} });
  vi.stubGlobal('Notification', { permission: o.permission ?? 'default' });
  const calls: [string, Record<string, unknown>][] = [];
  const api = {
    call: (method: string, params: Record<string, unknown>) => {
      calls.push([method, params]);
      if (method === 'push.key') return Promise.resolve({ publicKey: 'AQID' });
      if (method === 'push.get') return Promise.resolve({ statuses: o.known });
      return Promise.resolve({});
    },
  } as unknown as Api;
  return { api, calls, subscribe };
}

describe('phone push', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reads a phone with no subscription as off, holding the key a tap will need', async () => {
    const { api } = pushEnv();
    expect(await readPush(api)).toEqual({ kind: 'off', publicKey: 'AQID' });
  });

  it('reads a subscription the daemon holds as on, and one it forgot as off', async () => {
    expect(await readPush(pushEnv({ sub: fakeSub('https://push.example/a', 'AQID'), known: ['done'] }).api))
      .toEqual({ kind: 'on', endpoint: 'https://push.example/a', statuses: ['done'] });
    expect(await readPush(pushEnv({ sub: fakeSub('https://push.example/a', 'AQID') }).api)).toEqual({ kind: 'off', publicKey: 'AQID' });
  });

  it('says when the phone has refused notifications', async () => {
    expect(await readPush(pushEnv({ permission: 'denied' }).api)).toEqual({ kind: 'denied' });
  });

  // a round trip before the prompt can outlast the tap's activation, and the prompt is then refused
  it('subscribes with the key it already holds, asking the daemon nothing first', async () => {
    const { api, calls, subscribe } = pushEnv();
    expect(await enablePush(api, 'AQID')).toEqual({ kind: 'on', endpoint: 'https://push.example/new', statuses: ['blocked', 'done'] });
    expect(Array.from(subscribe.mock.calls[0][0].applicationServerKey)).toEqual([1, 2, 3]);
    expect(calls.map(([m]) => m)).toEqual(['push.subscribe']);
  });

  it('replaces a subscription made against an older key', async () => {
    const old = fakeSub('https://push.example/old', 'BAUG');
    const { api, subscribe } = pushEnv({ sub: old });
    await enablePush(api, 'AQID');
    expect(old.unsubscribe).toHaveBeenCalled();
    expect(subscribe).toHaveBeenCalled();
  });

  it('changes which turns it hears about, and reads a lost subscription as off', async () => {
    const { api, calls } = pushEnv({ sub: fakeSub('https://push.example/a', 'AQID') });
    expect(await setPushStatuses(api, ['blocked'])).toEqual({ kind: 'on', endpoint: 'https://push.example/a', statuses: ['blocked'] });
    expect(calls[0]).toEqual(['push.subscribe', { endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' }, statuses: ['blocked'] }]);
    expect(await setPushStatuses(pushEnv().api, ['blocked'])).toEqual({ kind: 'off', publicKey: 'AQID' });
  });

  it('turning it off forgets the phone on both sides', async () => {
    const sub = fakeSub('https://push.example/a', 'AQID');
    const { api, calls } = pushEnv({ sub });
    expect(await disablePush(api)).toEqual({ kind: 'off', publicKey: 'AQID' });
    expect(calls).toEqual([['push.key', {}], ['push.unsubscribe', { endpoint: 'https://push.example/a' }]]);
    expect(sub.unsubscribe).toHaveBeenCalled();
  });

  it('turning it off without the daemon leaves the phone subscribed', async () => {
    const sub = fakeSub('https://push.example/a', 'AQID');
    const { api, calls } = pushEnv({ sub });
    const away = { call: (m: string, p: object) => (m === 'push.key' ? Promise.reject(new Error('svalld offline')) : api.call(m as 'push.unsubscribe', p as never)) } as unknown as Api;
    await expect(disablePush(away)).rejects.toThrow('svalld offline');
    expect(calls).toEqual([]);
    expect(sub.unsubscribe).not.toHaveBeenCalled();
  });
});

describe('the phones on the page', () => {
  const at = (hh: number, mm: number) => new Date(2026, 8, 19, hh, mm).getTime();

  it('names each login, that it is connected and the minute it arrived, and says so when there is none; a labelled row leaves the what to its label', () => {
    expect(phonesHere([])).toBe('nobody has this open');
    expect(phonesHere()).toBe('nobody has this open');
    expect(phonesHere([], true)).toBe('nobody');
    // the time as the window says one beside a date
    const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    expect(phonesHere([{ login: 'me@example.com', since: at(14, 2) }])).toBe(`me@example.com connected since ${clock(at(14, 2))}`);
    expect(phonesHere([{ login: 'me@example.com', since: at(14, 2) }], true)).toBe(`me@example.com since ${clock(at(14, 2))}`);
    expect(phonesHere([{ login: 'me@example.com', since: at(9, 5) }, { login: 'you@example.com', since: at(14, 30) }]))
      .toBe(`me@example.com connected since ${clock(at(9, 5))} · you@example.com connected since ${clock(at(14, 30))}`);
    // the same time as a date beside it gives, in whatever locale
    expect(new Date(at(14, 2)).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })).toContain(clock(at(14, 2)));
  });

  // an off forgets every phone's notifications, so the remedy that turns it off and on says so
  it('tells whoever turns the link off and on that each phone turns notifications on again', () => {
    expect(NO_PAGE).toMatch(/re-enable notifications on each phone/);
  });
});

describe('phone row swipe', () => {
  it('follows the finger only between shut and fully revealed', () => {
    expect(dragOffset(0, -30)).toBe(-30);
    expect(dragOffset(0, 40)).toBe(0);
    expect(dragOffset(0, -500)).toBe(-REVEAL);
    expect(dragOffset(-REVEAL, 20)).toBe(-REVEAL + 20);
    expect(dragOffset(-REVEAL, 500)).toBe(0);
  });

  it('rests open past half the action, and shut otherwise', () => {
    expect(settle(-REVEAL / 2 - 1)).toBe(-REVEAL);
    expect(settle(-REVEAL / 2 + 1)).toBe(0);
    expect(settle(0)).toBe(0);
    expect(settle(-REVEAL / 2)).toBe(0);
  });

  it('takes a drag for a swipe only when it is clearly sideways', () => {
    expect(isSwipe(-12, 2)).toBe(true);
    expect(isSwipe(-6, 0)).toBe(false);
    expect(isSwipe(-12, 10)).toBe(false);
    expect(isSwipe(12, 2)).toBe(true);
  });
});

function touchHarness() {
  const handlers = new Map<string, (e: unknown) => void>();
  const surface = {
    addEventListener: (type: string, h: (e: unknown) => void) => { handlers.set(type, h); },
    removeEventListener: (type: string) => { handlers.delete(type); },
  } as unknown as TouchSurface;
  const touch = (y: number, timeStamp: number, preventDefault = () => {}) => ({ touches: [{ clientY: y }], timeStamp, preventDefault });
  const fire = (type: string, e: unknown) => handlers.get(type)!(e);
  return { handlers, surface, touch, fire };
}

describe('phone terminal scrolling', () => {
  it('turns pixels into whole lines and carries what is left over', () => {
    const step = lineSteps(8);
    expect(step(20)).toBe(2);
    expect(step(2)).toBe(0);
    expect(step(2)).toBe(1);
    expect(step(-24)).toBe(-3);
  });

  it('scrolls back as one finger drags down, and lets go of the surface when disposed', () => {
    const { handlers, surface, touch, fire } = touchHarness();
    const scrolled: number[] = [];
    const dispose = dragToScroll(surface, (n) => scrolled.push(n), () => 10);

    fire('touchstart', touch(100, 0));
    fire('touchmove', touch(130, 16));
    fire('touchmove', touch(134, 32));
    fire('touchmove', touch(141, 48));
    expect(scrolled).toEqual([-3, -1]);

    fire('touchmove', { touches: [{ clientY: 0 }, { clientY: 9 }], timeStamp: 64, preventDefault: () => {} });
    expect(scrolled).toEqual([-3, -1]);

    fire('touchmove', touch(400, 80));
    expect(scrolled).toEqual([-3, -1]);
    fire('touchmove', touch(420, 96));
    expect(scrolled).toEqual([-3, -1, -2]);

    expect([...handlers.keys()].sort()).toEqual(['touchcancel', 'touchend', 'touchmove', 'touchstart']);
    dispose();
    expect(handlers.size).toBe(0);
  });

  it('leaves a drifting tap to the browser, and claims the gesture once it is a drag', () => {
    const { surface, touch, fire } = touchHarness();
    dragToScroll(surface, () => {}, () => 10);
    let claimed = 0;
    const drag = (y: number, t: number) => touch(y, t, () => { claimed += 1; });

    fire('touchstart', drag(100, 0));
    fire('touchmove', drag(103, 16));
    expect(claimed).toBe(0);
    fire('touchmove', drag(112, 32));
    expect(claimed).toBe(1);
  });

  it('re-anchors when a gesture starts with more than one finger down', () => {
    const { surface, touch, fire } = touchHarness();
    const scrolled: number[] = [];
    dragToScroll(surface, (n) => scrolled.push(n), () => 10);

    fire('touchstart', touch(100, 0));
    fire('touchmove', touch(140, 16));
    fire('touchend', { touches: [], timeStamp: 300 }); // rested too long to be a flick
    scrolled.length = 0;

    // both fingers land in one event, then one lifts and the other barely moves
    fire('touchstart', { touches: [{ clientY: 400 }, { clientY: 420 }], timeStamp: 100, preventDefault: () => {} });
    fire('touchmove', touch(398, 116));
    expect(scrolled).toEqual([]);
  });

  it('coasts once the last finger lifts, and a cancelled gesture stops instead', () => {
    const { surface, touch, fire } = touchHarness();
    let next = 1;
    const live = new Set<number>();
    vi.stubGlobal('requestAnimationFrame', () => { const id = next++; live.add(id); return id; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { live.delete(id); });
    try {
      const dispose = dragToScroll(surface, () => {}, () => 10);

      fire('touchstart', touch(100, 0));
      fire('touchmove', touch(103, 16));
      fire('touchend', { touches: [], timeStamp: 20 });
      expect(live.size).toBe(0);

      // a finger still down is the rest of the gesture, not a flick
      fire('touchstart', touch(100, 100));
      fire('touchmove', touch(140, 116));
      fire('touchend', { touches: [{ clientY: 140 }], timeStamp: 120 });
      expect(live.size).toBe(0);
      fire('touchend', { touches: [], timeStamp: 124 });
      expect(live.size).toBe(1);

      fire('touchstart', touch(100, 200));
      fire('touchmove', touch(140, 216));
      fire('touchcancel', { touches: [], timeStamp: 220 });
      expect(live.size).toBe(0);

      fire('touchstart', touch(100, 300));
      fire('touchmove', touch(140, 316));
      fire('touchend', { touches: [], timeStamp: 320 });
      expect(live.size).toBe(1);
      dispose();
      expect(live.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a long press on the phone terminal', () => {
  const at = (...points: [number, number][]) => ({ touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) });

  it('fires once a still finger rests, and not for a drift, a lift or a second finger', () => {
    vi.useFakeTimers();
    try {
      const { handlers, surface, fire } = touchHarness();
      let held = 0;
      const dispose = onHold(surface, () => { held += 1; });

      fire('touchstart', at([10, 10]));
      fire('touchmove', at([13, 13]));
      vi.advanceTimersByTime(400);
      expect(held).toBe(1);

      fire('touchstart', at([10, 10]));
      fire('touchmove', at([10, 20]));
      fire('touchstart', at([50, 50]));
      fire('touchend', at());
      fire('touchstart', at([10, 10], [40, 40]));
      vi.advanceTimersByTime(400);
      expect(held).toBe(1);

      fire('touchstart', at([10, 10]));
      dispose();
      vi.advanceTimersByTime(400);
      expect(held).toBe(1);
      expect(handlers.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a drag on either screen', () => {
  function term(type: 'normal' | 'alternate', mouseTrackingMode: 'none' | 'x10' | 'vt200' | 'drag' | 'any' = 'any') {
    const wheels: { deltaY: number; deltaMode: number; clientX: number; clientY: number }[] = [];
    const scrolled: number[] = [];
    const element = {
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }) as DOMRect,
      dispatchEvent: (e: unknown) => { wheels.push(e as (typeof wheels)[number]); return true; },
    };
    const t = { element, buffer: { active: { type } }, modes: { mouseTrackingMode }, scrollLines: (n: number) => { scrolled.push(n); } };
    return { t, wheels, scrolled };
  }
  class FakeWheel {
    static DOM_DELTA_LINE = 1;
    constructor(readonly type: string, init: Record<string, number>) { Object.assign(this, init); }
  }

  it('scrolls the normal screen through its own scrollback', () => {
    const { t, wheels, scrolled } = term('normal');
    scrollTerm(t, -3);
    expect(scrolled).toEqual([-3]);
    expect(wheels).toEqual([]);
  });

  it("hands the alternate screen's app one wheel step per line, at the middle of the terminal", () => {
    vi.stubGlobal('WheelEvent', FakeWheel);
    try {
      const { t, wheels, scrolled } = term('alternate');
      scrollTerm(t, -2);
      scrollTerm(t, 1);
      expect(scrolled).toEqual([]);
      expect(wheels.map((w) => [w.deltaY, w.deltaMode, w.clientX, w.clientY])).toEqual([[-1, 1, 110, 70], [-1, 1, 110, 70], [1, 1, 110, 70]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves an alternate-screen app that takes no wheel alone, where xterm would type arrow keys into it', () => {
    vi.stubGlobal('WheelEvent', FakeWheel);
    try {
      for (const mode of ['none', 'x10'] as const) {
        const { t, wheels, scrolled } = term('alternate', mode);
        scrollTerm(t, -2);
        expect(wheels).toEqual([]);
        expect(scrolled).toEqual([]);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a tap on a terminal tracking the mouse', () => {
  it('reaches the app as nothing, while wheel steps and keys go through', () => {
    const wheel = '\x1b[<64;10;5M\x1b[<65;10;5M\x1b[<81;10;5M';
    expect(withoutClicks(`\x1b[<0;10;5M\x1b[<0;10;5m${wheel}\x1b[<35;11;5M\x1b[<2;1;1M`)).toBe(wheel);
    expect(withoutClicks('\x1b[Aa\r')).toBe('\x1b[Aa\r');
  });
});

describe('holding the place across a repaint', () => {
  function term() {
    let baseY = 0;
    let viewportY = 0;
    const queued: (() => void)[] = [];
    const scrolled: number[] = [];
    const written: (Uint8Array | string)[] = [];
    const t = {
      buffer: { active: { get baseY() { return baseY; }, get viewportY() { return viewportY; } } },
      write: (data: Uint8Array | string, done?: () => void) => { written.push(data); if (done) queued.push(done); },
      scrollLines: (n: number) => { scrolled.push(n); viewportY += n; },
    };
    return { t, scrolled, written, at: (b: number, v: number) => { baseY = b; viewportY = v; }, flush: () => { for (const d of queued.splice(0)) d(); } };
  }
  const bytes = new Uint8Array();

  it('puts a reader back the same distance from the bottom once the repaint is parsed', () => {
    const { t, scrolled, written, at, flush } = term();
    const screen = holdScroll(t);
    at(100, 95);
    screen.reset();
    screen.write(bytes);
    // the reset goes in the write queue, behind output still waiting to be parsed
    expect(written).toEqual(['\x1bc', bytes]);
    expect(scrolled).toEqual([]);
    flush();
    expect(scrolled).toEqual([-5]);
  });

  it('leaves a reader at the bottom where they were already at the bottom', () => {
    const { t, scrolled, at, flush } = term();
    const screen = holdScroll(t);
    at(100, 100);
    screen.reset();
    screen.write(bytes);
    flush();
    expect(scrolled).toEqual([]);
  });

  it('restores once, not on the output that follows the repaint', () => {
    const { t, scrolled, at, flush } = term();
    const screen = holdScroll(t);
    at(100, 95);
    screen.reset();
    screen.write(bytes);
    screen.write(bytes);
    flush();
    expect(scrolled).toEqual([-5]);
  });
});

describe('phone keys', () => {
  it('keeps shift+tab, the mode key of every agent, on the row', () => {
    expect(KEY_ROW.find((k) => k.label === '⇧tab')?.seq).toBe('\x1b[Z');
    expect(KEY_ROW.map((k) => k.label)).toEqual(['esc', '^C', 'tab', '⇧tab', '↑', '↓', '⌫', '↩']);
  });

  it("lists the agent's own keys and commands first, and only terminal keys for a shell", () => {
    const claude = keyGroups('claude');
    expect(claude[0].title).toBe('Claude Code');
    const compact = claude.flatMap((g) => g.keys).find((k) => k.label === '/compact');
    expect(compact?.seq).toBe('/compact\r');
    expect(keyGroups('codex')[0].keys.some((k) => k.label === '/model')).toBe(true);
    expect(keyGroups(undefined).map((g) => g.title)).toEqual(['Terminal']);
    expect(keyGroups(undefined)[0].keys.find((k) => k.label === '^L')?.hint).toBe('clear the screen');
  });
});

describe('mission control from the phone', () => {
  const api = (runSent?: boolean) => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const call = (method: string, params: Record<string, unknown>) => { calls.push({ method, params }); return Promise.resolve({ id: 'n1', runSent }); };
    return { calls, api: { call } as unknown as Pick<Api, 'call'> };
  };

  it('starts a home robot on the prompt, with the home command and cwd', async () => {
    const { calls, api: a } = api();
    const f = fleet();
    await expect(startMission(a, f, 'plan the day')).resolves.toEqual({ id: 'n1', sent: true });
    expect(calls).toEqual([{ method: 'robot.create', params: { islandId: 'home', cwd: '/mc', command: f.home.command, run: 'plan the day' } }]);
  });

  it('names the robot after its button, as a skill in the home command\'s own form, and says when the prompt was not sent', async () => {
    const { calls, api: a } = api(false);
    const f = fleet();
    f.home.command = 'codex';
    await expect(startMission(a, f, '/svall-retro', 'retro')).resolves.toEqual({ id: 'n1', sent: false });
    expect(calls[0].params).toMatchObject({ name: 'retro', command: 'codex', run: '$svall-retro' });
  });
});
