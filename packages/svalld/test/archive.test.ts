import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { type Robot, type MachineId } from '@svall/protocol';
import { Config } from '../src/config.js';
import { Fleet } from '../src/fleet.js';
import { silentLogger } from '../src/log.js';
import { resolvePaths } from '../src/paths.js';
import { Store } from '../src/store.js';
import { Tmux } from '../src/tmux/tmux.js';
import { cleanHomes, makeHome } from './helpers.js';

afterEach(cleanHomes);
const id = 'c_abc123';
const machine = '22222222-2222-4222-8222-222222222222' as MachineId;

function fixture(runScribe?: () => Promise<string>) {
  const paths = resolvePaths(makeHome());
  const load = () => {
    const store = Store.load(paths.state, () => {});
    const tmux = new Tmux(paths.tmuxSock, paths.tmuxConf, 'unused');
    const fleet = new Fleet({ store, paths, config: Config.parse({}), tmux, log: silentLogger, runScribe });
    return { store, fleet };
  };
  const { fleet, store } = load();
  const island = fleet.createIsland({ name: 'Ferry' });
  const file = path.join(paths.home, 'session.jsonl');
  fs.writeFileSync(file, [
    { kind: 'user', text: 'Try a travel poster.' },
    { kind: 'tool', name: 'write', given: { file_path: 'design/ferry.svg' } },
    { kind: 'output', printed: 'private tool output' },
    { kind: 'agent', text: 'Done. See /tmp/route.html' },
  ].map(o => JSON.stringify(o) + '\n').join(''));
  const robot: Robot = {
    id, islandId: island.id, name: 'Mockups', portrait: 'fox', note: 'A handwritten note', noteSource: 'manual',
    instructions: '', context: [], cwd: '/tmp', unread: false, cell: { x: 1, y: 1 }, shell: { lastOutputAt: 1 }, star: 2,
    agent: { kind: 'opencode', sessionId: 'session', transcriptPath: file, status: 'idle', lastActivityAt: 1 },
    revive: { command: 'opencode -s session' },
  };
  store.update(d => { d.robots[id] = robot; if (runScribe) delete d.scribeAsk; });
  return { store, fleet, island, file, load, paths };
}

it('moves an idle session out of its island, searches messages and file paths and reads without the original log', async () => {
  const { fleet, store, island, load, file } = fixture();
  await fleet.archiveRobot(id);
  const ref = store.state.archived![id];
  expect(store.state.robots[id]).toBeUndefined();
  expect(ref).toMatchObject({ origin: { id: island.id, name: 'Ferry' }, source: 'note', summary: 'A handwritten note' });
  fleet.deleteIsland(island.id);
  fs.renameSync(file, file + '.away');
  const { fleet: reopened } = load();
  const result = await reopened.archive.read(ref);
  expect(result.messages.map(m => m.text)).toEqual(['Try a travel poster.', 'Done. See /tmp/route.html']);
  expect(result.files).toEqual(['design/ferry.svg', '/tmp/route.html']);
  expect(await reopened.archive.search('ferry POSTER')).toEqual([id]);
  expect(await reopened.archive.search('design/ferry.svg')).toEqual([id]);
  expect(await reopened.archive.search('private tool output')).toEqual([]);
  await expect(reopened.archive.restore(ref)).rejects.toThrow('destination');
  await expect(reopened.archive.restore({ ...ref, recreate: true })).rejects.toThrow('still read');
  expect((await reopened.archive.read(ref)).messages).toHaveLength(2);
  fs.renameSync(file + '.away', file);
  const restored = await reopened.archive.restore({ ...ref, recreate: true });
  expect(restored.islandId).not.toBe(island.id);
  expect(reopened.island(restored.islandId).name).toBe('Ferry');
  expect(restored.revive?.command).toBe('opencode -s session');
  expect(restored.star).toBeUndefined();
  expect(restored.tmux).toBeUndefined();
  expect(load().store.state.archived?.[id]).toBeUndefined();
});

it('restores by stable island ID despite a rename and permits a different destination', async () => {
  const { fleet, store, island } = fixture();
  store.update(d => { d.robots[id].agent!.restingSince = 1; });
  await fleet.archiveRobot(id);
  const ref = store.state.archived![id];
  fleet.updateIsland(island.id, { name: 'Renamed' });
  const restored = await fleet.archive.restore(ref);
  expect(restored.islandId).toBe(island.id);
  expect(restored.agent?.restingSince).toBeUndefined();
  await fleet.archiveRobot(id);
  const next = store.state.archived![id];
  expect(next.origin.name).toBe('Renamed');
  expect(() => fleet.archive.edit({ ...ref, summary: 'late' })).toThrow('no longer archived');
  const other = fleet.createIsland({ name: 'Other' });
  expect((await fleet.archive.restore({ ...next, islandId: other.id })).islandId).toBe(other.id);
});

it('uses Scribe once, falls back on failure and never overwrites a manual summary or robot note', async () => {
  let resolve!: (answer: string) => void;
  const run = vi.fn().mockResolvedValueOnce('{"summary":"Compared two routes."}').mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce(() => new Promise<string>(r => { resolve = r; }));
  const { fleet, store } = fixture(run);
  await fleet.archiveRobot(id);
  await fleet.settle();
  expect(store.state.archived![id]).toMatchObject({ source: 'scribe', summary: 'Compared two routes.' });
  expect(run.mock.calls[0][1]).toContain('Try a travel poster.');
  await fleet.archive.restore(store.state.archived![id]);
  await fleet.archiveRobot(id);
  await fleet.settle();
  expect(store.state.archived![id].source).toBe('note');
  await fleet.archive.restore(store.state.archived![id]);
  await fleet.archiveRobot(id);
  const ref = store.state.archived![id];
  fleet.archive.edit({ ...ref, summary: 'Keep the boat.' });
  resolve('{"summary":"This arrived late."}');
  await fleet.settle();
  expect(store.state.archived![id].summary).toBe('Keep the boat.');
  expect((await fleet.archive.restore(ref)).note).toBe('A handwritten note');
  await fleet.archiveRobot(id);
  expect(store.state.archived![id].summary).toBe('Keep the boat.');
  expect(run).toHaveBeenCalledTimes(3);
});

it('keeps the active record on a failed write, refuses a working robot and guards offline restores', async () => {
  const { fleet, store, paths } = fixture();
  store.update(d => { d.robots[id].agent!.status = 'working'; });
  await expect(fleet.archiveRobot(id)).rejects.toThrow('idle');
  store.update(d => { d.robots[id].agent!.status = 'idle'; });
  const dir = path.join(paths.home, 'archive');
  fs.writeFileSync(dir, 'occupied');
  await expect(fleet.archiveRobot(id)).rejects.toThrow();
  expect(fleet.robot(id).id).toBe(id);
  fs.unlinkSync(dir);
  await fleet.archiveRobot(id);
  store.update(d => { d.archived![id].machine = machine; });
  const ref = store.state.archived![id];
  await expect(fleet.archive.restore(ref)).rejects.toThrow('Reconnect');
  expect((await fleet.archive.read(ref)).messages).toHaveLength(2);
});

it('pages a long session in order and searches beyond the latest page', async () => {
  const { fleet, store, file } = fixture();
  const rows = Array.from({ length: 250 }, (_, i) => ({ kind: 'agent', text: i + ' ' + 'x'.repeat(1024) }));
  fs.appendFileSync(file, rows.map(row => JSON.stringify(row) + '\n').join(''));
  await fleet.archiveRobot(id);
  const ref = store.state.archived![id];
  let page = await fleet.archive.read(ref);
  expect(page.before).toBeGreaterThan(0);
  const messages = page.messages.slice();
  while (page.before) {
    page = await fleet.archive.read({ id, key: ref.key, before: page.before });
    messages.unshift(...page.messages);
  }
  expect(messages.slice(2).map(m => m.text)).toEqual(rows.map(r => r.text));
  expect(await fleet.archive.search('poster')).toEqual([id]);
  const matching = await fleet.archive.read({ id, key: ref.key, query: 'poster' });
  expect(matching.matching).toBe(true);
  expect(matching.messages.map(m => m.text)).toEqual(['Try a travel poster.']);
});

it('keeps both conversations, including a reply that spans multiple transcript pages', async () => {
  const { fleet, store, file } = fixture();
  const text = ('  First line\n    Second line\n').repeat(5200);
  fs.writeFileSync(file + '.second', JSON.stringify({ kind: 'agent', text }) + '\n');
  store.update(d => {
    d.robots[id].second = {
      cwd: '/tmp', unread: false,
      agent: { kind: 'opencode', sessionId: 'other', transcriptPath: file + '.second', status: 'done', lastActivityAt: 1 },
      revive: { command: 'opencode -s other' },
    };
  });
  await fleet.archiveRobot(id);
  const ref = store.state.archived![id];
  const page = await fleet.archive.read(ref);
  const earlier = page.before ? await fleet.archive.read({ id, key: ref.key, before: page.before }) : undefined;
  const messages = [...(earlier?.messages ?? []), ...page.messages];
  expect(messages.filter(m => !m.second)).toHaveLength(2);
  expect(messages.filter(m => m.second).map(m => m.text).join('')).toBe(text);
  expect((await fleet.archive.restore(ref)).second?.revive?.command).toBe('opencode -s other');
});
