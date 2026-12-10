import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentEvents } from '../src/fleet/agent-events.js';
import { cleanHomes, makeHome } from './helpers.js';

afterEach(cleanHomes);

it('tracks Codex command sessions through hooks and clears them on exit or a new process', async () => {
  const file = path.join(makeHome(), 'rollout.jsonl');
  fs.writeFileSync(file, '');
  const state = { robots: { c: { id: 'c', islandId: 'i', unread: false, shell: {}, agent: undefined as any } }, islands: {} };
  const store = { state, update: (fn: (d: typeof state) => void) => fn(state) };
  const events = new AgentEvents({ store, config: {}, log: {}, render: () => '', refreshLinks: async () => {}, track: () => {}, processes: async () => [] } as never);
  const hook = (name: 'SessionStart' | 'PreToolUse' | 'Stop', sessionId = 's') => events.apply({ hook: { robotId: 'c', backend: 'codex', name, sessionId, transcriptPath: file } });
  const world = (sessions: unknown) => JSON.stringify({ type: 'world_state', payload: { full: false, state: { command_sessions: { sessions } } } }) + '\n';
  await hook('SessionStart');
  fs.appendFileSync(file, world({ '83152': { session_id: 83152, status: 'Running', in_use: false } }));
  await hook('PreToolUse');
  expect(state.robots.c.agent.monitors).toEqual(['83152']);
  fs.appendFileSync(file, world({ '83152': { status: 'Exited' } }));
  await hook('Stop');
  expect(state.robots.c.agent.monitors).toBeUndefined();
  fs.appendFileSync(file, world({ '42': { status: 'Running' } }));
  await hook('PreToolUse');
  expect(state.robots.c.agent.monitors).toEqual(['42']);
  await hook('SessionStart');
  expect(state.robots.c.agent.monitors).toBeUndefined();
  await hook('PreToolUse');
  expect(state.robots.c.agent.monitors).toBeUndefined();
});

it('keeps command sessions separate between the two terminals', async () => {
  const home = makeHome();
  const main = path.join(home, 'main.jsonl');
  const side = path.join(home, 'side.jsonl');
  fs.writeFileSync(main, ''); fs.writeFileSync(side, '');
  const state = { robots: { c: { id: 'c', islandId: 'i', unread: false, shell: {}, agent: undefined as any, second: { unread: false, agent: undefined as any } } }, islands: {} };
  const store = { state, update: (fn: (d: typeof state) => void) => fn(state) };
  const events = new AgentEvents({ store, config: {}, log: {}, render: () => '', refreshLinks: async () => {}, track: () => {}, processes: async () => [] } as never);
  const hook = (name: 'SessionStart' | 'PreToolUse', term?: 2) => events.apply({ hook: { robotId: 'c', backend: 'codex', name, sessionId: term ? 'side' : 'main', transcriptPath: term ? side : main, term } });
  await hook('SessionStart'); await hook('SessionStart', 2);
  fs.appendFileSync(side, JSON.stringify({ type: 'world_state', payload: { full: true, state: { command_sessions: { sessions: { '7': { status: 'Running' } } } } } }) + '\n');
  await hook('PreToolUse', 2);
  expect(state.robots.c.second.agent.monitors).toEqual(['7']);
  expect(state.robots.c.agent.monitors).toBeUndefined();
});

it('detects a yielded command and its recorded exit on polls without another hook', async () => {
  const file = path.join(makeHome(), 'rollout.jsonl');
  fs.writeFileSync(file, '');
  const state = { robots: { c: { id: 'c', islandId: 'i', cwd: '/tmp', tmux: { paneId: '%1', windowId: '@1' }, unread: false, shell: {}, agent: undefined as any } }, islands: {} };
  const store = { state, update: (fn: (d: typeof state) => void) => fn(state) };
  const events = new AgentEvents({ store, config: {}, log: {}, render: () => '', refreshLinks: async () => {}, track: () => {}, processes: async () => [] } as never);
  await events.apply({ hook: { robotId: 'c', backend: 'codex', name: 'SessionStart', sessionId: 's', transcriptPath: file } });
  const world = (sessions: unknown) => JSON.stringify({ type: 'world_state', payload: { full: false, state: { command_sessions: { sessions } } } }) + '\n';
  fs.appendFileSync(file, world({ '42': { status: 'Running' } }));
  events.pollMonitors(() => true);
  expect(state.robots.c.agent.monitors).toEqual(['42']);
  // Codex emits this as soon as the process exits, before the next world-state update.
  fs.appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', process_id: '42', status: 'completed' } } }) + '\n');
  events.pollMonitors(() => true);
  expect(state.robots.c.agent.monitors).toBeUndefined();
});
