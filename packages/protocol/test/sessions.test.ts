import { describe, expect, it } from 'vitest';
import { TransferFile, archiveProblem, robotOfKey, contextPctOf, emptyState, isNews, isPushStatus, secondKey, sessionsOf, shownAgent, type Agent, type Robot } from '../src/index.js';

const agent = (status: Agent['status'], extra: Partial<Agent> = {}): Agent => ({ kind: 'claude', sessionId: 's', status, lastActivityAt: 0, ...extra });
const robot = (id: string, extra: Partial<Robot> = {}): Robot =>
  ({ id, islandId: 'i', cell: { x: 0, y: 0 }, name: id, note: '', portrait: 'fox', context: [], cwd: '/tmp', shell: { lastOutputAt: 0 }, unread: false, ...extra });

describe('sessions', () => {
  it('keys a second terminal by its robot, and reads the robot back off either key', () => {
    expect(secondKey('c_1')).toBe('c_1-2');
    expect(robotOfKey(secondKey('c_1'))).toBe('c_1');
    expect(robotOfKey('c_1')).toBe('c_1');
  });

  it('lists a session per terminal, the second under its own key', () => {
    const f = { ...emptyState(), robots: {
      a: robot('a', { agent: agent('working') }),
      b: robot('b', { unread: true, second: { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, unread: false, agent: agent('blocked') } }),
    } };
    expect([...sessionsOf(f).values()]).toEqual([
      { key: 'a', robotId: 'a', agent: agent('working'), unread: false },
      { key: 'b', robotId: 'b', agent: undefined, unread: true },
      { key: 'b-2', robotId: 'b', term: 2, agent: agent('blocked'), unread: false },
    ]);
  });

  it('counts a turn to blocked or done as one a device hears of, and a new question as news', () => {
    expect((['blocked', 'done', 'working', 'idle', undefined] as const).map(isPushStatus)).toEqual([true, true, false, false, false]);
    const s = (a: ReturnType<typeof agent>, unread = false) => ({ key: 'a', robotId: 'a', agent: a, unread });
    expect(isNews(s(agent('working')), s(agent('blocked')))).toBe(true);
    expect(isNews(undefined, s(agent('done')))).toBe(true);
    expect(isNews(s(agent('blocked', { promptId: 'p1' })), s(agent('blocked', { promptId: 'p1' })))).toBe(false);
    expect(isNews(s(agent('blocked', { promptId: 'p1' })), s(agent('blocked', { promptId: 'p2' })))).toBe(true);
  });

  it('counts a finish that turns unread as news, as one a robot was told of that goes to the user after all', () => {
    const s = (status: 'done' | 'idle', unread: boolean) => ({ key: 'a', robotId: 'a', agent: agent(status), unread });
    expect(isNews(s('done', false), s('done', true))).toBe(true);
    expect(isNews(s('done', true), s('done', true))).toBe(false);
    expect(isNews(s('idle', false), s('idle', true))).toBe(false);
  });

  it('shows the user a question while robot messages wait on them', () => {
    const f = { ...emptyState(), robots: { a: robot('a', { agent: agent('idle'), relayed: { n: 200, held: 'h1' } }) } };
    expect(sessionsOf(f).get('a')?.agent).toEqual({ ...agent('idle'), status: 'blocked', prompt: '200 robot messages since your last prompt; let robots carry on?', promptId: 'h1' });
    expect(sessionsOf(f).get('a')?.held).toBe(true);
    expect(shownAgent(robot('a', { agent: agent('idle'), relayed: { n: 3 } }))).toEqual(agent('idle'));
    // the agent's own question comes first, and the held one takes no dialog of the agent's with it
    expect(shownAgent(robot('a', { agent: agent('blocked', { promptId: 'q1' }), relayed: { n: 200, held: 'h1' } }))).toEqual(agent('blocked', { promptId: 'q1' }));
    const held = shownAgent(robot('a', { agent: agent('idle', { askedTool: 'Bash', askedFor: 'npm test' }), relayed: { n: 200, held: 'h1' } }));
    expect(held).not.toHaveProperty('askedTool');
    expect(held).not.toHaveProperty('askedFor');
  });

  it('counts the held question going as news only when the agent behind it asks', () => {
    const held = { key: 'a', robotId: 'a', agent: agent('blocked', { promptId: 'h1' }), unread: true, held: true as const };
    expect(isNews(held, { key: 'a', robotId: 'a', agent: agent('done'), unread: true })).toBe(false);
    expect(isNews(held, { key: 'a', robotId: 'a', agent: agent('blocked', { promptId: 'q1' }), unread: false })).toBe(true);
  });

  it('takes the fuller of the two contexts', () => {
    const second = { cwd: '/tmp', tmux: { windowId: '@2', paneId: '%2' }, unread: false, agent: agent('idle', { contextPct: 80 }) };
    expect(contextPctOf(robot('a'))).toBeUndefined();
    expect(contextPctOf(robot('a', { agent: agent('idle', { contextPct: 12 }), second }))).toBe(80);
  });
});

describe('carried session files', () => {
  const FILE = { type: 'file', path: 'README.md', mode: 0o644, size: 2000, mtimeMs: 1_700_000_000_000, sha256: 'a'.repeat(64) } as const;

  it('holds a file by its hash and a link by its text', () => {
    expect(() => TransferFile.parse({ ...FILE, sha256: 'x' })).toThrow();
    expect(() => TransferFile.parse({ ...FILE, size: -1 })).toThrow();
    expect(() => TransferFile.parse({ type: 'symlink', path: 'a' })).toThrow();
    expect(() => TransferFile.parse({ ...FILE, type: 'fifo' })).toThrow();
  });
});

describe('archiveProblem', () => {
  const agent = { kind: 'claude', sessionId: 's', status: 'idle', lastActivityAt: 1, transcriptPath: '/log' };
  const c = (extra: object = {}, own: object = {}) => ({ id: 'c_a', agent: { ...agent, ...own }, revive: { command: 'claude --resume s' }, ...extra }) as unknown as Robot;
  const problem = (r: Robot, others: Record<string, Robot> = {}) => archiveProblem(r, { [r.id]: r, ...others });

  it('takes a finished conversation, and none that cannot resume', () => {
    for (const status of ['idle', 'done']) expect(problem(c({}, { status }))).toBeUndefined();
    expect(problem(c({}, { transcriptPath: undefined }))).toContain("can't be resumed");
    expect(problem(c({ revive: undefined }))).toContain("can't be resumed");
  });

  it.each([
    [{ moving: { id: 'm' } }, 'Moving'], [{ handover: {} }, 'Handing over'], [{ report: { to: 'c_b' } }, 'messages still to deliver'],
    [{ inbox: [{}] }, 'messages still to deliver'], [{ asks: { sent: { delivery: 'queued' } } }, 'messages still to deliver'],
  ])('waits for %j', (extra, why) => { expect(problem(c(extra))).toContain(why); });

  it.each([
    [{ status: 'working' }, 'Still working'], [{ status: 'blocked' }, 'your answer'], [{ background: true }, 'background work'],
    [{ monitors: ['m'] }, 'background work'], [{ subagents: ['s'] }, 'background work'],
  ])('waits for an agent with %j, in either terminal', (own, why) => {
    expect(problem(c({}, own))).toContain(why);
    expect(problem(c({ second: { agent: { ...agent, ...own } } }))).toContain(why);
  });

  it('waits for a report another robot owes it', () => {
    expect(problem(c(), { c_b: { id: 'c_b', report: { to: 'c_a' } } as unknown as Robot })).toContain('report to this one');
  });
});
