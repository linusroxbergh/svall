import { describe, expect, it } from 'vitest';
import { Agent, Robot, ContextItem, DEFAULT_CWD, FleetState, Home, Island, STATE_SCHEMA_VERSION, TerminalSlot, columnOf, defaultColumns, defaultHome, emptyState, isSessionId, placingOn } from '../src/index.js';

describe('state schemas', () => {
  it("trusts OpenCode's session ids as well as UUIDs, and nothing a shell would read more into", () => {
    expect(isSessionId('ses_0f3a5b7c9d1eAbCdEfGhIjKlMn')).toBe(true);
    expect(isSessionId('3f2b8c1e-6a4d-4e7b-9c21-5d8f0a1b2c3d')).toBe(true);
    expect(isSessionId('ses_0f3a5b7c9d1eAbCdEfGhIjKl;rm')).toBe(false);
    expect(isSessionId('ses_short')).toBe(false);
    expect(Agent.safeParse({ kind: 'opencode', sessionId: 'ses_0f3a5b7c9d1eAbCdEfGhIjKlMn', status: 'idle', lastActivityAt: 1 }).success).toBe(true);
  });

  it('accepts an empty fleet', () => {
    expect(FleetState.parse(emptyState())).toEqual({
      version: 12, islands: {}, robots: {},
      home: {
        cwd: '~/.svall/home', command: 'claude --model opus',
        actions: [
          { label: 'update info', prompt: '/svall-update-info' }, { label: 'status', prompt: '/svall-status' }, { label: 'retro', prompt: '/svall-retro' },
        ],
      },
      defaultCwd: DEFAULT_CWD,
      scribeAsk: true,
      columns: [{ id: 'todo', name: 'To do' }, { id: 'doing', name: 'In progress' }, { id: 'review', name: 'In review' }, { id: 'done', name: 'Done' }],
      placingAsk: true,
    });
  });

  it('fills home and the columns from defaults when a state file has none', () => {
    const s = FleetState.parse({ version: 12, islands: {}, robots: {} });
    expect(s.columns).toEqual(defaultColumns());
    expect(s.home.command).toBe('claude --model opus');
    expect(s.defaultCwd).toBe(DEFAULT_CWD);
    expect(s.home.actions.map((a) => a.label)).toEqual(['update info', 'status', 'retro']);
    expect(Home.parse({ cwd: '/x' })).toEqual({ cwd: '/x', command: 'claude --model opus', actions: defaultHome().actions });
  });

  it('keeps the retro a robot runs, for its card', () => {
    const retro = { run: 'r_1761562980', stage: 'reading', done: 7, total: 18, robot: 'c_abc123' };
    expect(FleetState.parse({ version: 12, islands: {}, robots: {}, retro }).retro).toEqual(retro);
    expect(() => FleetState.parse({ version: 12, islands: {}, robots: {}, retro: { ...retro, stage: 'sleeping' } })).toThrow();
  });

  it('accepts a home island and rejects other kinds', () => {
    const base = { id: 'home', name: 'mission control', description: '', instructions: '', context: [], position: { x: 0, y: 0 }, size: { w: 8, h: 4 }, seed: 7 };
    expect(Island.parse({ ...base, kind: 'home' }).kind).toBe('home');
    expect(Island.parse(base).kind).toBeUndefined();
    expect(() => Island.parse({ ...base, kind: 'boat' })).toThrow();
  });

  it('accepts a plain-shell robot without agent or tmux', () => {
    const c = Robot.parse({
      id: 'c_1', islandId: 'i_1', cell: { x: 0, y: 0 }, name: 'shell', portrait: 'owl', description: '', note: '', instructions: '',
      cwd: '/tmp', context: [], shell: { lastOutputAt: 0 }, unread: false,
    });
    expect(c.agent).toBeUndefined();
    expect(c.tmux).toBeUndefined();
  });

  it('rejects an unknown agent status', () => {
    expect(() => Robot.parse({
      id: 'c_1', islandId: 'i_1', cell: { x: 0, y: 0 }, name: 'x', portrait: 'owl', description: '', note: '', instructions: '', cwd: '/tmp', context: [],
      shell: { lastOutputAt: 0 }, unread: false,
      agent: { kind: 'claude', sessionId: 's', transcriptPath: '/t', status: 'sleeping', lastActivityAt: 0 },
    })).toThrow();
  });

  it('accepts a context item that is a pinned folder and an island with instructions', () => {
    const item = { kind: 'folder', ref: '/Users/x/notes', label: '', source: 'manual', pinned: true };
    expect(ContextItem.parse(item)).toEqual(item);
    expect(Island.parse({ id: 'i', name: 'n', description: '', instructions: 'never touch src/legacy', context: [item], position: { x: 0, y: 0 }, size: { w: 6, h: 4 }, seed: 1 }).instructions)
      .toBe('never touch src/legacy');
    expect(emptyState().version).toBe(12);
    expect(STATE_SCHEMA_VERSION).toBe(12);
  });

  it('keeps both terminals of an imported state that carries no tmux ids', () => {
    const c = Robot.parse({
      id: 'c', islandId: 'i', cell: { x: 1, y: 1 }, name: 'n', portrait: 'fox', note: '', instructions: '', context: [],
      cwd: '/work', shell: { lastOutputAt: 0 }, unread: false, revive: { command: 'claude --resume a' },
      second: { cwd: '/work/side', unread: false, revive: { command: 'codex resume b' } },
    });
    const s = FleetState.parse({ version: 12, islands: {}, robots: { c } });
    expect(s.robots.c.revive).toEqual({ command: 'claude --resume a' });
    expect(s.robots.c.second).toEqual({ cwd: '/work/side', unread: false, revive: { command: 'codex resume b' } });
  });

  it('reads a terminal slot that still carries restedBy, and drops it', () => {
    const slot = { cwd: '/work/side', unread: false, revive: { command: 'codex resume b' } };
    expect(TerminalSlot.parse({ ...slot, restedBy: 'tx-old' })).toEqual(TerminalSlot.parse(slot));
  });

  it('puts a robot with no column, or one since deleted, in the first column', () => {
    const f = emptyState();
    expect(columnOf(f, {}).id).toBe('todo');
    expect(columnOf(f, { column: 'gone' }).id).toBe('todo');
    expect(columnOf(f, { column: 'review' }).name).toBe('In review');
  });

  it('places robots only once the user has answered the ask with on', () => {
    expect(placingOn(emptyState())).toBe(false);
    expect(placingOn({ placingOff: true })).toBe(false);
    expect(placingOn({})).toBe(true);
  });

  it('a robot may carry browser tabs and which one is active', () => {
    const base = { id: 'c', islandId: 'i', cell: { x: 1, y: 1 }, name: 'n', portrait: 'fox', note: '', instructions: '', context: [], cwd: '/tmp', shell: { lastOutputAt: 0 }, unread: false };
    expect(Robot.parse(base).browser).toBeUndefined();
    const c = Robot.parse({ ...base, browser: { tabs: [{ id: 't_abcd1234', url: 'https://example.com/', title: 'Example' }], active: 't_abcd1234' } });
    expect(c.browser?.tabs[0].title).toBe('Example');
    expect(() => Robot.parse({ ...base, browser: { tabs: [{ id: '', url: 'x', title: '' }] } })).toThrow();
  });

  it('a robot may carry the asks the scribe lifted, each numbered from 1', () => {
    const base = { id: 'c', islandId: 'i', cell: { x: 1, y: 1 }, name: 'n', portrait: 'fox', note: '', instructions: '', context: [], cwd: '/tmp', shell: { lastOutputAt: 0 }, unread: false };
    expect(Robot.parse(base).asks).toBeUndefined();
    const asks = {
      next: 3, open: [{ n: 2, label: 'Agent tool lists', text: 'Keep both lists?', at: 5 }], settled: [{ n: 1, label: 'User-level install', at: 5 }], lifted: ['ab12'],
      sent: { text: '1 yes', labels: [{ n: 1, label: 'User-level install' }], at: 6, delivery: 'delivered', deliveredAt: 7, reply: { text: 'Done.', at: 8 } },
    };
    expect(Robot.parse({ ...base, asks }).asks).toEqual(asks);
    expect(() => Robot.parse({ ...base, asks: { next: 1, open: [{ n: 0, label: 'x', text: 'y', at: 1 }] } })).toThrow();
  });
});

describe('Agent', () => {
  it('accepts a codex agent', () => {
    expect(Agent.safeParse({ kind: 'codex', sessionId: 'a', transcriptPath: '/x.jsonl', status: 'idle', lastActivityAt: 1 }).success).toBe(true);
  });

  it('accepts an agent with no transcript path yet', () => {
    expect(Agent.safeParse({ kind: 'codex', sessionId: 'a', status: 'idle', lastActivityAt: 1 }).success).toBe(true);
  });

  it('rejects an unknown kind', () => {
    expect(Agent.safeParse({ kind: 'cursor', sessionId: 'a', status: 'idle', lastActivityAt: 1 }).success).toBe(false);
  });
});
