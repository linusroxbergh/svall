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
import { heldAsHome } from '../src/worker/mode.js';
import { cleanHomes, makeHome } from './helpers.js';

afterEach(cleanHomes);
const id = 'c_abc123';
const machine = '22222222-2222-4222-8222-222222222222' as MachineId;

function fixture(runScribe?: () => Promise<string>) {
  const paths = resolvePaths(makeHome());
  const load = () => {
    const store = Store.load(paths.state, () => {});
    const tmux = new Tmux(paths.tmuxSock, paths.tmuxConf, 'unused');
    const fleet = new Fleet({ store, paths, config: Config.parse({}), tmux, log: silentLogger, runScribe, processes: async () => [] });
    return { store, fleet, tmux };
  };
  const { fleet, store, tmux } = load();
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
    context: [], cwd: '/tmp', unread: false, cell: { x: 1, y: 1 }, shell: { lastOutputAt: 1 }, star: 2,
    agent: { kind: 'opencode', sessionId: 'session', transcriptPath: file, status: 'idle', lastActivityAt: 1 },
    revive: { command: 'opencode -s session' },
  };
  store.update(d => { d.robots[id] = robot; if (runScribe) delete d.scribeAsk; });
  return { store, fleet, tmux, island, file, load, paths };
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

const second = (transcriptPath: string) => ({
  cwd: '/tmp', unread: false,
  agent: { kind: 'opencode' as const, sessionId: 'other', transcriptPath, status: 'done' as const, lastActivityAt: 1 },
  revive: { command: 'opencode -s other' },
});

it('archives beside a second agent that never wrote a transcript, and restores while only the main log remains', async () => {
  const { fleet, store, file } = fixture();
  store.update(d => { d.robots[id].second = second(file + '.never'); });
  await fleet.archiveRobot(id);
  const ref = store.state.archived![id];
  const page = await fleet.archive.read(ref);
  expect(page.partial).toBe(true);
  expect(page.messages).toHaveLength(2);
  expect((await fleet.archive.restore(ref)).second?.revive?.command).toBe('opencode -s other');
  fs.writeFileSync(file, '');
  await expect(fleet.archiveRobot(id)).rejects.toThrow('No conversation');
});

it('checks the conversation before it closes a terminal', async () => {
  const { fleet, store, file } = fixture();
  store.update(d => { d.robots[id].tmux = { windowId: '@1', paneId: '%1' }; });
  const sleep = vi.spyOn(fleet, 'sleepRobot');
  fs.writeFileSync(file, '');
  await expect(fleet.archiveRobot(id)).rejects.toThrow('No conversation');
  expect(sleep).not.toHaveBeenCalled();
  expect(fleet.robot(id).tmux).toBeDefined();
});

it('says an archive, not a sleep, was refused when the live terminal runs no resumable agent', async () => {
  const { fleet, store } = fixture();
  store.update(d => { d.robots[id].tmux = { windowId: '@1', paneId: '%1' }; });
  await expect(fleet.archiveRobot(id)).rejects.toThrow("can't be archived: its conversation can't be resumed. Delete it instead.");
  expect(fleet.robot(id).tmux).toBeDefined();
});

it('closes a second terminal left open beside a sleeping main one', async () => {
  const { fleet, store, file, tmux } = fixture();
  const other = 'ses_0f3a5b7c9d1eAbCdEfGhIjKlMn';
  fs.writeFileSync(file + '.second', JSON.stringify({ kind: 'agent', text: 'Beside' }) + '\n');
  store.update(d => { d.robots[id].second = { ...second(file + '.second'), tmux: { windowId: '@2', paneId: '%2' } }; d.robots[id].second!.agent!.sessionId = other; });
  vi.spyOn(tmux, 'listWindows').mockResolvedValue([]);
  const kill = vi.spyOn(tmux, 'killWindow').mockResolvedValue(undefined);
  await expect(fleet.sleepRobot(id)).rejects.toThrow("can't be put to sleep");
  await fleet.archiveRobot(id);
  expect(kill.mock.calls).toEqual([['@2']]);
  const restored = await fleet.archive.restore(store.state.archived![id]);
  expect(restored.revive?.command).toBe('opencode -s session');
  expect(restored.second).toMatchObject({ revive: { command: expect.stringContaining(other) } });
  expect(restored.second?.tmux).toBeUndefined();
});

it('waits while another robot still has to report to it', async () => {
  const { fleet, store } = fixture();
  store.update(d => { d.robots.c_kid = { ...structuredClone(d.robots[id]), id: 'c_kid', name: 'Kid', cell: { x: 2, y: 1 }, report: { to: id, prompt: 'p' } }; });
  await expect(fleet.archiveRobot(id)).rejects.toThrow('report to this one');
  store.update(d => { delete d.robots.c_kid.report; });
  await fleet.archiveRobot(id);
  expect(store.state.archived![id]).toBeDefined();
});

it('restores under a free name', async () => {
  const { fleet, store } = fixture();
  store.update(d => {
    d.robots.c_other = { ...structuredClone(d.robots[id]), id: 'c_other', name: 'Other', cell: { x: 2, y: 1 } };
  });
  await fleet.archiveRobot(id);
  fleet.updateRobot('c_other', { name: 'mockups' });
  const restored = await fleet.archive.restore(store.state.archived![id]);
  expect(restored.name.toLowerCase()).not.toBe('mockups');
  expect(restored.name).toContain('Mockups');
});

it('deletes a conversation that cannot be restored, with its notes and task files', async () => {
  const { fleet, store, file, paths } = fixture();
  const docs = path.join(paths.docs, 'robots', id);
  const task = path.join(paths.tasks, `${id}-1.md`);
  for (const f of [path.join(docs, 'note.md'), task]) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, 'x');
  }
  await fleet.archiveRobot(id);
  const ref = store.state.archived![id];
  expect(fs.existsSync(docs) && fs.existsSync(task)).toBe(true);
  fs.unlinkSync(file);
  await expect(fleet.deleteArchived({ ...ref, key: '99999999-9999-4999-8999-999999999999' })).rejects.toThrow('no longer archived');
  await fleet.deleteArchived(ref);
  expect(store.state.archived![id]).toBeUndefined();
  expect(fs.readdirSync(path.join(paths.home, 'archive'))).toEqual([]);
  expect(fs.existsSync(docs) || fs.existsSync(task)).toBe(false);
});

it('counts an archived robot as something a fleet home would lose to a worker\'s first snapshot', async () => {
  const { fleet, store, paths } = fixture();
  await fleet.archiveRobot(id);
  await store.flush();
  expect(heldAsHome(paths, machine)).toBe('1 archived robot');
});

it('lists files the agent opened, not folders it searched', async () => {
  const { fleet, store, file } = fixture();
  const tools = [['Grep', { path: '/repo/src' }], ['Glob', { path: '/repo' }], ['NotebookEdit', { notebook_path: '/repo/n.ipynb' }], ['Read', { file_path: '/repo/a.ts' }]] as const;
  fs.appendFileSync(file, tools.map(([name, given]) => JSON.stringify({ kind: 'tool', name, given }) + '\n').join(''));
  await fleet.archiveRobot(id);
  const { files } = await fleet.archive.read(store.state.archived![id]);
  expect(files).toEqual(expect.arrayContaining(['/repo/n.ipynb', '/repo/a.ts']));
  expect(files).not.toContain('/repo/src');
  expect(files).not.toContain('/repo');
});

it('ends a connection\'s earlier search when it starts another', async () => {
  const { fleet, store } = fixture();
  store.update(d => { d.robots.c_two = { ...structuredClone(d.robots[id]), id: 'c_two', name: 'Two', cell: { x: 2, y: 1 } }; });
  for (const r of [id, 'c_two']) await fleet.archiveRobot(r);
  const viewer = new AbortController().signal;
  const other = fleet.archive.search('poster', new AbortController().signal);
  const first = fleet.archive.search('private tool', viewer);
  const ended = expect(first).rejects.toThrow();
  expect(await fleet.archive.search('poster', viewer)).toEqual([id, 'c_two']);
  await ended;
  expect(await other).toEqual([id, 'c_two']);
});

it('summarizes one archived robot at a time', async () => {
  let running = 0, most = 0;
  const { fleet, store } = fixture(async () => {
    most = Math.max(most, ++running);
    await new Promise(r => setTimeout(r, 20));
    running--;
    return '{"summary":"Short."}';
  });
  store.update(d => { for (const n of [2, 3]) d.robots[`c_${n}`] = { ...structuredClone(d.robots[id]), id: `c_${n}`, name: `R${n}`, cell: { x: n, y: 1 } }; });
  for (const r of [id, 'c_2', 'c_3']) await fleet.archiveRobot(r);
  await fleet.settle();
  expect(most).toBe(1);
  expect(Object.values(store.state.archived!).map(a => a.source)).toEqual(['scribe', 'scribe', 'scribe']);
});

it('keeps the snapshot until the state without it is on disk', async () => {
  for (const act of ['restore', 'delete'] as const) {
    const { fleet, store, paths } = fixture();
    await fleet.archiveRobot(id);
    const ref = store.state.archived![id];
    const file = path.join(paths.home, 'archive', ref.key + '.json');
    vi.spyOn(store, 'flush').mockResolvedValueOnce(false);
    await fleet.archive[act](ref);
    expect(fs.existsSync(file)).toBe(true);
    if (act === 'restore') {
      await fleet.archiveRobot(id);
      const next = store.state.archived![id];
      await fleet.archive.restore(next);
      expect(fs.existsSync(path.join(paths.home, 'archive', next.key + '.json'))).toBe(false);
    }
  }
});

it('takes no prompt or revive while archiving, and stays active if its session changed meanwhile', async () => {
  const { fleet, store } = fixture();
  const read = fleet.readPage.bind(fleet);
  let reads = 0;
  vi.spyOn(fleet, 'readPage').mockImplementation(async (p, signal) => {
    const page = await read(p, signal);
    if (++reads === 2) {
      await expect((async () => fleet.reviveRobot(id))()).rejects.toThrow('being archived');
      await expect((async () => fleet.run(id, 'hello', true))()).rejects.toThrow('being archived');
      store.update(d => { d.robots[id].agent!.sessionId = 'another'; });
    }
    return page;
  });
  await expect(fleet.archiveRobot(id)).rejects.toThrow('changed while archiving');
  expect(fleet.robot(id).agent!.sessionId).toBe('another');
  expect(store.state.archived?.[id]).toBeUndefined();
});

it('restores asleep, never over an active robot of the same id', async () => {
  const { fleet, store } = fixture();
  store.update(d => { d.robots[id].revive!.interrupted = true; });
  const active = structuredClone(fleet.robot(id));
  await fleet.archiveRobot(id);
  const ref = store.state.archived![id];
  store.update(d => { d.robots[id] = active; });
  await expect(fleet.archive.restore(ref)).rejects.toThrow('already active');
  store.update(d => { delete d.robots[id]; });
  expect((await fleet.archive.restore(ref)).revive).toEqual({ command: 'opencode -s session' });
});

it('offers an earlier page down to the first message', async () => {
  const { fleet, store, file } = fixture();
  fs.writeFileSync(file, Array.from({ length: 101 }, (_, i) => JSON.stringify({ kind: 'user', text: `m${i}` }) + '\n').join(''));
  await fleet.archiveRobot(id);
  const ref = store.state.archived![id];
  const { before } = await fleet.archive.read(ref);
  expect(before).toBe(1);
  expect((await fleet.archive.read({ ...ref, before: 1 })).messages.map(m => m.text)).toEqual(['m0']);
});
