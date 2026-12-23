import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyState, type FleetState } from '@svall/protocol';
import { repoSlug } from '../../src/docs.js';
import { sha256Hex } from '../../src/hash.js';
import { newMutationId } from '../../src/ids.js';
import { silentLogger } from '../../src/log.js';
import { resolvePaths } from '../../src/paths.js';
import { ustarFits } from '../../src/placement/bundle.js';
import { concerns, docsTar, filesIn, HomeDocs, noteConflict, WorkerDocs } from '../../src/placement/docs-sync.js';
import { Store } from '../../src/store.js';
import { cleanHomes, makeHome } from '../helpers.js';
import { W, placed, robot, until, world } from './world.js';

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
  cleanHomes();
});

const put = (file: string, data: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
};
const read = (file: string): string => fs.readFileSync(file, 'utf8');
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const NOTE = 'robots/c_1/notes.md';
const conflicts = (dir: string): string[] => fs.readdirSync(dir).filter((f) => f.endsWith('.conflict.md'));

// a home and its worker w1 that both last held `text` as c_1's note, the link not up yet
function apart(text: string) {
  const w = world({ docs: true, home: { robots: { c_1: placed({ id: 'c_1' }) } }, worker: { robots: { c_1: placed({ id: 'c_1' }) } } });
  stops.push(() => w.stop());
  const dir = path.join(w.home.paths.docs, 'robots/c_1');
  const farDir = path.join(w.worker.paths.cache, 'docs/robots/c_1');
  put(path.join(dir, 'notes.md'), text);
  put(path.join(farDir, 'notes.md'), text);
  put(w.worker.paths.docsSynced, JSON.stringify({ [NOTE]: sha256Hex(Buffer.from(text)) }));
  return { w, dir, farDir };
}

type DocsEvent = { kind: 'docs.write' | 'docs.delete'; data: unknown };

// the worker's docs, last given `text` as c_1's note by the home, journaling into `events` with no home to send them to
async function journaling(text: string) {
  const base = makeHome();
  const home = path.join(base, 'home-docs');
  const dir = path.join(base, 'cache/docs');
  const file = path.join(base, 'cache/docs-synced.json');
  put(path.join(home, NOTE), text);
  put(path.join(dir, NOTE), text);
  put(file, JSON.stringify({ [NOTE]: sha256Hex(Buffer.from(text)) }));
  const events: DocsEvent[] = [];
  const docs = new WorkerDocs({
    dir, file, stage: path.join(base, 'cache'), log: silentLogger, quietMs: 50,
    connection: { journal: (kind, data) => events.push({ kind: kind as DocsEvent['kind'], data }), receiveBlob: () => Promise.reject(new Error('no tar here')) },
  });
  docs.start();
  stops.push(() => docs.stop());
  // macOS may miss a write made as a watch starts
  await nap(500);
  // does `act` and waits for the change it journals
  const next = async (act: () => void) => {
    const n = events.length;
    act();
    await until(() => expect(events).toHaveLength(n + 1));
  };
  return { home, note: path.join(dir, NOTE), events, next };
}

// the home's fleet with c_1 on w1, to hold the note lines conflicts leave
function homeStore(): Store {
  const store = Store.load(resolvePaths(makeHome()).state, () => {});
  store.update((d) => { Object.assign(d, { ...emptyState(), machines: { [W]: { name: 'w1', reachable: true, since: 1 } }, robots: { c_1: placed({ id: 'c_1' }) } }); });
  return store;
}

describe('docs between the home and a worker', () => {
  it('a note written under the worker\'s docs reaches the home\'s docs folder once and is not echoed back', async () => {
    const w = world({ docs: true, home: { robots: { c_1: placed({ id: 'c_1' }) } } });
    stops.push(() => w.stop());
    const homeDocs = w.home.docs!;
    put(path.join(w.home.paths.docs, 'fleet/plan.md'), 'the plan\n');
    const pushes = vi.spyOn(homeDocs, 'push');
    const applied = vi.spyOn(homeDocs, 'apply');
    await w.link();
    const farDocs = path.join(w.worker.paths.cache, 'docs');
    await until(() => expect(read(path.join(farDocs, 'fleet/plan.md'))).toBe('the plan\n'));
    // macOS also reports a write made just before a watch starts
    await nap(600);
    const sent = pushes.mock.calls.length;

    put(path.join(farDocs, 'robots/c_1/notes.md'), 'found the bug\n');
    const note = path.join(w.home.paths.docs, 'robots/c_1/notes.md');
    await until(() => expect(read(note)).toBe('found the bug\n'));
    // both watchers have seen the other side's write by now
    await nap(600);
    expect(applied.mock.calls.map(([kind, data]) => [kind, (data as { path: string }).path])).toEqual([['docs.write', 'robots/c_1/notes.md']]);
    expect(pushes).toHaveBeenCalledTimes(sent);

    // a replay after a lost ack writes nothing
    const before = fs.statSync(note);
    homeDocs.apply('docs.write', applied.mock.calls[0][1], W);
    expect(fs.statSync(note)).toMatchObject({ ino: before.ino, mtimeMs: before.mtimeMs });

    // a change of the home's own goes out
    put(path.join(w.home.paths.docs, 'fleet/plan.md'), 'the new plan\n');
    await until(() => expect(read(path.join(farDocs, 'fleet/plan.md'))).toBe('the new plan\n'));
    expect(pushes.mock.calls.length).toBeGreaterThan(sent);
    expect(applied).toHaveBeenCalledTimes(2);
  });

  it('a note the home has no space to write stays unacked and on the worker, and lands once the home can write it', async () => {
    const w = world({ docs: true, home: { robots: { c_1: placed({ id: 'c_1' }) } } });
    stops.push(() => w.stop());
    await w.link();
    const note = path.join(w.home.paths.docs, 'robots/c_1/notes.md');
    const temp = (file: fs.PathLike): boolean => String(file).startsWith(`${note}.durable-`);
    let full = true;
    const open = fs.openSync.bind(fs) as (...a: unknown[]) => number;
    const opens = vi.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, ...rest: unknown[]) => {
      if (full && temp(file)) throw Object.assign(new Error(`ENOSPC: no space left on device, open '${String(file)}'`), { code: 'ENOSPC' });
      return open(file, ...rest);
    }) as typeof fs.openSync);
    stops.push(() => opens.mockRestore());

    const farNote = path.join(w.worker.paths.cache, 'docs/robots/c_1/notes.md');
    put(farNote, 'found the bug\n');
    await until(() => expect(opens.mock.calls.some(([file]) => temp(file))).toBe(true));
    // the link closed on the failed write: the event is in the outbox past the home's ack, and the note is on the worker
    const entry = read(w.worker.paths.outbox).trim().split('\n').map((l) => JSON.parse(l) as { seq: number; kind: string; data: { path: string } })
      .find((e) => e.kind === 'docs.write' && e.data.path === 'robots/c_1/notes.md');
    const acked = fs.existsSync(w.worker.paths.acked) ? Number(read(w.worker.paths.acked)) : 0;
    expect(entry?.seq).toBeGreaterThan(acked);
    expect(fs.existsSync(note)).toBe(false);
    expect(read(farNote)).toBe('found the bug\n');

    full = false;
    await until(() => expect(read(note)).toBe('found the bug\n'));
    // and the docs the home sends once synced again hold it
    await nap(300);
    expect(read(farNote)).toBe('found the bug\n');
  });

  it('a tar the home packed before it took the worker\'s note leaves the note, and one packed after takes the home\'s copy', async () => {
    const base = makeHome();
    const dir = path.join(base, 'cache/docs');
    const home = path.join(base, 'home-docs');
    const journaled: { kind: string; data: unknown }[] = [];
    let tar: Buffer = Buffer.alloc(0);
    const docs = new WorkerDocs({
      dir, file: path.join(base, 'cache/docs-synced.json'), stage: path.join(base, 'cache'), log: silentLogger, quietMs: 50,
      connection: {
        journal: (kind, data) => journaled.push({ kind, data }),
        receiveBlob: async (_id, into) => { fs.writeFileSync(into, tar); return { sha256: sha256Hex(tar) }; },
      },
    });
    docs.start();
    stops.push(() => docs.stop());
    // the home's docs as packed when it had taken the worker's events up to `seq`
    const send = async (seq: number) => {
      tar = await docsTar(home);
      await docs.handlers['docs.blob']({ id: `docs_${seq}`, sha256: sha256Hex(tar), seq });
    };

    put(path.join(home, 'fleet/plan.md'), 'v1\n');
    await send(0);
    await until(() => expect(read(path.join(dir, 'fleet/plan.md'))).toBe('v1\n'));
    put(path.join(dir, 'robots/c_1/notes.md'), 'mine\n');
    await until(() => expect(journaled.map((j) => j.kind)).toEqual(['docs.write']));

    put(path.join(home, 'fleet/plan.md'), 'v2\n');
    await send(0);
    await until(() => expect(read(path.join(dir, 'fleet/plan.md'))).toBe('v2\n'));
    expect(read(path.join(dir, 'robots/c_1/notes.md'))).toBe('mine\n');

    put(path.join(home, 'robots/c_1/notes.md'), 'mine, edited at home\n');
    fs.rmSync(path.join(home, 'fleet/plan.md'));
    await send(1);
    await until(() => expect(read(path.join(dir, 'robots/c_1/notes.md'))).toBe('mine, edited at home\n'));
    expect(fs.existsSync(path.join(dir, 'fleet/plan.md'))).toBe(false);
    await nap(300);
    expect(journaled).toHaveLength(1);
  });
});

describe('a doc changed on both machines', () => {
  it('a note changed on both sides lands at home as the home\'s text plus <name>.w1.<id>.conflict.md, named in the robot\'s note, and both files reach the worker', async () => {
    const { w, dir, farDir } = apart('v1\n');
    const journal = vi.spyOn(w.worker.connection, 'journal');
    put(path.join(farDir, 'notes.md'), 'theirs\n');
    put(path.join(dir, 'notes.md'), 'ours\n');
    await w.link();
    const { id } = journal.mock.calls.find(([kind]) => kind === 'docs.write')![1] as { id: string };
    expect(id).toMatch(/^mu_[0-9a-z]{10}$/);
    await until(() => expect(fs.readdirSync(dir).sort()).toEqual(['notes.md', `notes.w1.${id}.conflict.md`]));
    expect(read(path.join(dir, 'notes.md'))).toBe('ours\n');
    expect(read(path.join(dir, `notes.w1.${id}.conflict.md`))).toBe('theirs\n');
    expect(w.home.store.state.robots.c_1).toMatchObject({
      note: `robots/c_1/notes.md changed on both w1 and this Mac; w1's version is kept as notes.w1.${id}.conflict.md`, noteSource: 'manual',
    });
    await until(() => expect(read(path.join(farDir, 'notes.md'))).toBe('ours\n'));
    await until(() => expect(read(path.join(farDir, `notes.w1.${id}.conflict.md`))).toBe('theirs\n'));
  });

  it('after a conflict the worker\'s next edit builds on the home\'s text and applies without another conflict file', async () => {
    const { w, dir, farDir } = apart('v1\n');
    put(path.join(farDir, 'notes.md'), 'theirs\n');
    put(path.join(dir, 'notes.md'), 'ours\n');
    await w.link();
    await until(() => expect(read(path.join(farDir, 'notes.md'))).toBe('ours\n'));
    put(path.join(farDir, 'notes.md'), 'ours, and mine\n');
    await until(() => expect(read(path.join(dir, 'notes.md'))).toBe('ours, and mine\n'));
    expect(conflicts(dir)).toHaveLength(1);
  });

  it('a delete whose base differs keeps the home\'s file and says so in the note', async () => {
    const { w, dir, farDir } = apart('v1\n');
    fs.rmSync(path.join(farDir, 'notes.md'));
    put(path.join(dir, 'notes.md'), 'v2, changed here\n');
    await w.link();
    expect(fs.readdirSync(dir)).toEqual(['notes.md']);
    expect(read(path.join(dir, 'notes.md'))).toBe('v2, changed here\n');
    expect(w.home.store.state.robots.c_1.note).toBe('w1 deleted robots/c_1/notes.md, which changed here since; it stays');
    // and the worker has it back
    await until(() => expect(read(path.join(farDir, 'notes.md'))).toBe('v2, changed here\n'));
  });

  it('a delete refused while linked brings this Mac\'s copy back to the worker at once, and a mutation\'s ack sends no docs', async () => {
    const { w, dir, farDir } = apart('v1\n');
    // a change here sends no docs, so only the refusal can
    vi.spyOn(w.home.docs!, 'watch').mockReturnValue(() => {});
    const pushes = vi.spyOn(w.home.docs!, 'push');
    await w.link();
    await until(() => { if (!w.worker.connection.connected()) throw new Error('not live yet'); });
    await until(() => expect(pushes).toHaveBeenCalledTimes(1));
    const update = { id: newMutationId(), method: 'robot.update', params: { id: 'c_1', note: 'from w1' }, snapshotVersion: 0, at: Date.now(), base: { note: '' } };
    w.worker.connection.journal('mutation', update);
    await until(() => expect(w.home.store.state.robots.c_1.note).toBe('from w1'));
    await nap(300);
    expect(pushes).toHaveBeenCalledTimes(1);
    put(path.join(dir, 'notes.md'), 'v2, changed here\n');
    fs.rmSync(path.join(farDir, 'notes.md'));
    await until(() => expect(w.home.store.state.robots.c_1.note).toBe('from w1\nw1 deleted robots/c_1/notes.md, which changed here since; it stays'));
    await until(() => expect(read(path.join(farDir, 'notes.md'))).toBe('v2, changed here\n'));
    expect(pushes).toHaveBeenCalledTimes(2);
  });

  it('a doc whose name a docs tar cannot carry stays on the worker, never journaled, through the tars after it', async () => {
    const { w, dir, farDir } = apart('v1\n');
    const long = `${'n'.repeat(130)}.md`;
    put(path.join(farDir, long), 'only here\n');
    await w.link();
    await until(() => { if (!w.worker.connection.connected()) throw new Error('not live yet'); });
    put(path.join(dir, 'notes.md'), 'v2 from this Mac\n');
    await until(() => expect(read(path.join(farDir, 'notes.md'))).toBe('v2 from this Mac\n'));
    expect(read(path.join(farDir, long))).toBe('only here\n');
    expect(fs.existsSync(path.join(dir, long))).toBe(false);
    expect(w.worker.outbox.after(0).filter((e) => (e.data as { path?: string }).path?.endsWith(long))).toEqual([]);
  });

  it('a write whose base is the home\'s current content applies, and a replay of it is nothing', async () => {
    const { w, dir, farDir } = apart('v1\n');
    const applied = vi.spyOn(w.home.docs!, 'apply');
    put(path.join(farDir, 'notes.md'), 'v2\n');
    await w.link();
    expect(read(path.join(dir, 'notes.md'))).toBe('v2\n');
    expect(fs.readdirSync(dir)).toEqual(['notes.md']);
    const [kind, data] = applied.mock.calls[0];
    expect(kind).toBe('docs.write');
    expect(w.home.docs!.apply(kind, data, W)).toBeUndefined();
    expect(fs.readdirSync(dir)).toEqual(['notes.md']);
    expect(w.home.store.state.robots.c_1.note).toBe('');
  });

  it('a change in the folder of a robot closed here is logged and acked, and nothing is written', async () => {
    const errors: string[] = [];
    const w = world({ docs: true, home: { robots: { c_1: placed({ id: 'c_1' }) } }, homeLog: { info() {}, error: (m) => { errors.push(m); } } });
    stops.push(() => w.stop());
    const data = Buffer.from('a closed robot\'s note\n');
    w.worker.connection.journal('docs.write', { path: 'robots/c_gone/notes.md', data: data.toString('base64'), sha256: sha256Hex(data), id: newMutationId() });
    w.worker.connection.journal('docs.delete', { path: 'robots/c_gone/plan.md', id: newMutationId() });
    await w.link();
    await until(() => expect(w.worker.outbox.acked()).toBe(w.worker.outbox.last()));
    expect(fs.existsSync(path.join(w.home.paths.docs, 'robots/c_gone'))).toBe(false);
    expect(errors).toEqual([`docs: docs.write from ${W} dropped: c_gone is closed here`, `docs: docs.delete from ${W} dropped: c_gone is closed here`]);
  });

  it('a docs.write without an id, as an older release journaled it, is still taken', async () => {
    const errors: string[] = [];
    const w = world({
      docs: true, home: { robots: { c_1: placed({ id: 'c_1' }) } }, worker: { robots: { c_1: placed({ id: 'c_1' }) } }, homeLog: { info() {}, error: (m) => { errors.push(m); } },
    });
    stops.push(() => w.stop());
    const data = Buffer.from('from an older release\n');
    w.worker.connection.journal('docs.write', { path: NOTE, data: data.toString('base64'), sha256: sha256Hex(data) });
    await w.link();
    expect(read(path.join(w.home.paths.docs, NOTE))).toBe('from an older release\n');
    expect(errors).toEqual([]);
  });

  it('an older release\'s change, with no id or base, to a doc this Mac has is kept as a copy or refused, and said in the log and the note', () => {
    const home = path.join(makeHome(), 'docs');
    put(path.join(home, NOTE), 'here\n');
    put(path.join(home, 'robots/c_1/plan.md'), 'plan\n');
    const infos: string[] = [];
    const docs = new HomeDocs(home, { info: (m) => { infos.push(m); }, error: () => {} }, () => 'w1', () => true);
    const store = homeStore();
    const old = (text: string) => ({ data: Buffer.from(text).toString('base64'), sha256: sha256Hex(Buffer.from(text)) });
    const written = docs.apply('docs.write', { path: NOTE, ...old('old\n') }, W)!;
    expect(written).toEqual({ file: NOTE, kept: expect.stringMatching(/^robots\/c_1\/notes\.w1\.mu_[0-9a-z]{10}\.conflict\.md$/) });
    const deleted = docs.apply('docs.delete', { path: 'robots/c_1/plan.md' }, W)!;
    expect(deleted).toEqual({ file: 'robots/c_1/plan.md' });
    for (const c of [written, deleted]) noteConflict(store, W, c, '/Users/ada');
    expect(read(path.join(home, NOTE))).toBe('here\n');
    expect(read(path.join(home, written.kept!))).toBe('old\n');
    expect(read(path.join(home, 'robots/c_1/plan.md'))).toBe('plan\n');
    expect(store.state.robots.c_1.note).toBe([
      `robots/c_1/notes.md changed on both w1 and this Mac; w1's version is kept as ${path.basename(written.kept!)}`,
      'w1 deleted robots/c_1/plan.md, which changed here since; it stays',
    ].join('\n'));
    expect(infos.filter((l) => l.endsWith('carries no id, as an older release journaled it'))).toHaveLength(2);
  });

  it('changes made one after another on the worker apply at home in turn, across restarts of the home, a delete and a new file at that path included', async () => {
    const { home, note, events, next } = await journaling('v1\n');
    await next(() => put(note, 'v2\n'));
    await next(() => put(note, 'v3\n'));
    await next(() => fs.rmSync(note));
    await next(() => put(note, 'v4\n'));
    // a home started afresh for each, as after a restart, so it holds no record of what it took
    for (const e of events) expect(new HomeDocs(home, silentLogger, () => 'w1', () => true).apply(e.kind, e.data, W)).toBeUndefined();
    expect(fs.readdirSync(path.join(home, 'robots/c_1'))).toEqual(['notes.md']);
    expect(read(path.join(home, NOTE))).toBe('v4\n');
  });

  it('changes made there to a note this Mac changed too keep one conflict file beside it, holding the last, named for the machine', async () => {
    const { home, note, events, next } = await journaling('v1\n');
    put(path.join(home, NOTE), 'ours\n');
    await next(() => put(note, 'theirs\n'));
    await next(() => put(note, 'theirs, again\n'));
    const docs = new HomeDocs(home, silentLogger, () => "ada's box", () => true);
    const { id } = events[0].data as { id: string };
    const kept = { file: NOTE, kept: `robots/c_1/notes.ada-s-box.${id}.conflict.md` };
    expect(events.map((e) => docs.apply(e.kind, e.data, W))).toEqual([kept, kept]);
    // and once more, as after a lost ack
    expect(docs.apply(events[1].kind, events[1].data, W)).toEqual(kept);
    expect(fs.readdirSync(path.join(home, 'robots/c_1')).sort()).toEqual([`notes.ada-s-box.${id}.conflict.md`, 'notes.md']);
    expect(read(path.join(home, NOTE))).toBe('ours\n');
    expect(read(path.join(home, kept.kept))).toBe('theirs, again\n');
  });

  it('a conflict copy edited here is left as it is, and the next change there starts another, named in the note too', async () => {
    const { home, note, events, next } = await journaling('v1\n');
    put(path.join(home, NOTE), 'ours\n');
    const docs = new HomeDocs(home, silentLogger, () => 'w1', () => true);
    const store = homeStore();
    await next(() => put(note, 'theirs\n'));
    const first = docs.apply(events[0].kind, events[0].data, W)!;
    noteConflict(store, W, first, '/Users/ada');
    put(path.join(home, first.kept!), 'theirs, merged by hand\n');
    await next(() => put(note, 'theirs, again\n'));
    const second = docs.apply(events[1].kind, events[1].data, W)!;
    noteConflict(store, W, second, '/Users/ada');
    expect(second.kept).toBe(`robots/c_1/notes.w1.${(events[1].data as { id: string }).id}.conflict.md`);
    expect(read(path.join(home, first.kept!))).toBe('theirs, merged by hand\n');
    expect(read(path.join(home, second.kept!))).toBe('theirs, again\n');
    expect(store.state.robots.c_1.note.split('\n')).toEqual([first, second].map((c) => `robots/c_1/notes.md changed on both w1 and this Mac; w1's version is kept as ${path.basename(c.kept!)}`));
  });

  it('a change made on the worker\'s last one is kept beside a note this Mac deleted or set back to the base text since', async () => {
    const { home, note, events, next } = await journaling('v1\n');
    const plan = path.join(path.dirname(note), 'plan.md');
    const docs = new HomeDocs(home, silentLogger, () => 'w1', () => true);
    const store = homeStore();
    const take = (e: DocsEvent) => {
      const c = docs.apply(e.kind, e.data, W);
      if (c) noteConflict(store, W, c, '/Users/ada');
      return c;
    };
    // made there, taken here, deleted here, then changed there
    await next(() => put(plan, 'one\n'));
    expect(take(events[0])).toBeUndefined();
    fs.rmSync(path.join(home, 'robots/c_1/plan.md'));
    await next(() => put(plan, 'two\n'));
    const planId = (events[1].data as { id: string }).id;
    expect(take(events[1])).toEqual({ file: 'robots/c_1/plan.md', kept: `robots/c_1/plan.w1.${planId}.conflict.md` });
    // changed there, taken here, set back here, then changed there again
    await next(() => put(note, 'v2\n'));
    expect(take(events[2])).toBeUndefined();
    put(path.join(home, NOTE), 'v1\n');
    await next(() => put(note, 'v3\n'));
    const noteId = (events[3].data as { id: string }).id;
    expect(take(events[3])).toEqual({ file: NOTE, kept: `robots/c_1/notes.w1.${noteId}.conflict.md` });
    expect(fs.readdirSync(path.join(home, 'robots/c_1')).sort()).toEqual(['notes.md', `notes.w1.${noteId}.conflict.md`, `plan.w1.${planId}.conflict.md`]);
    expect(read(path.join(home, NOTE))).toBe('v1\n');
    expect(store.state.robots.c_1.note).toBe([
      `robots/c_1/plan.md changed on both w1 and this Mac; w1's version is kept as plan.w1.${planId}.conflict.md`,
      `robots/c_1/notes.md changed on both w1 and this Mac; w1's version is kept as notes.w1.${noteId}.conflict.md`,
    ].join('\n'));
  });

  it('a conflict concerns the robot whose folder it is in, the worker\'s robots on an island or in a repository by this Mac\'s root, or all of them for the fleet\'s', () => {
    const root = '/home/ada/code/app';
    const state: FleetState = {
      ...emptyState(), machines: { [W]: { name: 'w1', reachable: true, since: 1, home: '/home/ada' } },
      robots: {
        c_1: placed({ id: 'c_1', repo: { root, mainRoot: root, branch: 'main', isWorktree: false } }),
        c_2: placed({ id: 'c_2', islandId: 'i_2' }),
        c_h: robot({ id: 'c_h' }),
      },
    };
    expect(concerns('robots/c_h/notes.md', state, W, '/Users/ada')).toEqual(['c_h']);
    expect(concerns('islands/i_1/plan.md', state, W, '/Users/ada')).toEqual(['c_1']);
    expect(concerns(`repos/${repoSlug('/Users/ada/code/app')}/style.md`, state, W, '/Users/ada')).toEqual(['c_1']);
    expect(concerns(`repos/${repoSlug(root)}/style.md`, state, W, '/Users/ada')).toEqual([]);
    expect(concerns('fleet/tone.md', state, W, '/Users/ada')).toEqual(['c_1', 'c_2']);
  });
});

// each doc under `dir` by its path there, with its text
const tree = (dir: string): Record<string, string> => Object.fromEntries(filesIn(dir).map((rel) => [rel, read(path.join(dir, rel))]));
type Docs = Record<string, string>;
const write = (rel: string, text: string, more: object = {}) => ({ path: rel, data: Buffer.from(text).toString('base64'), sha256: sha256Hex(Buffer.from(text)), id: newMutationId(), ...more });

// a home and its worker w1 that both last held `docs` in c_1's folder, the link not up yet
function both(docs: Record<string, string>) {
  const w = world({ docs: true, home: { robots: { c_1: placed({ id: 'c_1' }) } }, worker: { robots: { c_1: placed({ id: 'c_1' }) } } });
  stops.push(() => w.stop());
  const dir = path.join(w.home.paths.docs, 'robots/c_1');
  const farDir = path.join(w.worker.paths.docs, 'robots/c_1');
  for (const [rel, text] of Object.entries(docs)) {
    put(path.join(dir, rel), text);
    put(path.join(farDir, rel), text);
  }
  put(w.worker.paths.docsSynced, JSON.stringify(Object.fromEntries(Object.entries(docs).map(([rel, text]) => [`robots/c_1/${rel}`, sha256Hex(Buffer.from(text))]))));
  let n = 0;
  // a doc this Mac writes once the two folders match, and its arrival on the worker, so the worker took the docs after
  const settled = async () => {
    await until(() => expect(tree(farDir)).toEqual(tree(dir)));
    const fleet = `fleet/${++n}.md`;
    put(path.join(w.home.paths.docs, fleet), `${n}\n`);
    await until(() => expect(fs.existsSync(path.join(w.worker.paths.docs, fleet))).toBe(true));
    expect(tree(farDir)).toEqual(tree(dir));
    await until(() => expect(w.worker.outbox.acked()).toBe(w.worker.outbox.last()));
  };
  return { w, dir, farDir, settled };
}

// the worker's docs, journaling into `journaled`, and the home's docs in `home` sent to it as a tar
function tars() {
  const base = makeHome();
  const dir = path.join(base, 'cache/docs');
  const home = path.join(base, 'home-docs');
  const journaled: [string, string][] = [];
  const errors: string[] = [];
  const infos: string[] = [];
  let tar: Buffer = Buffer.alloc(0);
  const docs = new WorkerDocs({
    dir, file: path.join(base, 'cache/docs-synced.json'), stage: path.join(base, 'cache'), log: { info: (m) => { infos.push(m); }, error: (m) => { errors.push(m); } }, quietMs: 50,
    connection: {
      journal: (kind, data) => journaled.push([kind, (data as { path: string }).path]),
      receiveBlob: async (_id, into) => { fs.writeFileSync(into, tar); return { sha256: sha256Hex(tar) }; },
    },
  });
  docs.start();
  stops.push(() => docs.stop());
  let n = 0;
  return {
    journaled, errors, infos,
    here: (rel: string) => path.join(dir, 'robots/c_1', rel),
    there: (rel: string) => path.join(home, 'robots/c_1', rel),
    ours: () => tree(path.join(dir, 'robots/c_1')),
    // the home's docs as packed when it had taken the worker's events up to `seq`, with a doc of its own that shows they were taken
    async send(seq: number) {
      put(path.join(home, 'fleet/n.md'), `${++n}\n`);
      tar = await docsTar(home);
      await docs.handlers['docs.blob']({ id: `docs_${n}`, sha256: sha256Hex(tar), seq });
      await until(() => expect(read(path.join(dir, 'fleet/n.md'))).toBe(`${n}\n`));
    },
  };
}

describe('a path that is a file on one machine and a folder on the other', () => {
  it('a doc w1 wrote under a file this Mac changed is kept beside that file, named in the note, and the link stays up', async () => {
    const { w, dir, farDir, settled } = both({ a: 'v1\n' });
    put(path.join(dir, 'a'), 'v2, changed here\n');
    fs.rmSync(path.join(farDir, 'a'));
    put(path.join(farDir, 'a/b.md'), 'b from w1\n');
    await w.link();
    await until(() => expect(conflicts(dir)).toHaveLength(1));
    const [copy] = conflicts(dir);
    expect(copy).toMatch(/^a-b\.[0-9a-f]{6}\.w1\.mu_[0-9a-z]{10}\.conflict\.md$/);
    expect(tree(dir)).toEqual({ a: 'v2, changed here\n', [copy]: 'b from w1\n' });
    expect(w.home.store.state.robots.c_1.note).toBe([
      'w1 deleted robots/c_1/a, which changed here since; it stays',
      `w1 wrote robots/c_1/a/b.md, but robots/c_1/a is a file on this Mac; w1's version is kept as robots/c_1/${copy}`,
    ].join('\n'));
    await settled();
    // and both ways go on
    put(path.join(farDir, 'c.md'), 'c from w1\n');
    await until(() => expect(read(path.join(dir, 'c.md'))).toBe('c from w1\n'));
    await settled();
    expect(w.home.links.for(W)?.synced).toBe(true);
  });

  it('a file w1 made of a folder where this Mac changed a doc is kept beside the folder, which stays', async () => {
    const { w, dir, farDir, settled } = both({ 'x/y.md': 'y1\n' });
    put(path.join(dir, 'x/y.md'), 'y2, changed here\n');
    fs.rmSync(path.join(farDir, 'x'), { recursive: true });
    put(path.join(farDir, 'x'), 'x from w1\n');
    await w.link();
    await until(() => expect(conflicts(dir)).toHaveLength(1));
    const [copy] = conflicts(dir);
    expect(copy).toMatch(/^x\.w1\.mu_[0-9a-z]{10}\.conflict\.md$/);
    expect(tree(dir)).toEqual({ 'x/y.md': 'y2, changed here\n', [copy]: 'x from w1\n' });
    expect(w.home.store.state.robots.c_1.note).toBe([
      'w1 deleted robots/c_1/x/y.md, which changed here since; it stays',
      `w1 wrote robots/c_1/x, but robots/c_1/x is a folder on this Mac; w1's version is kept as ${copy}`,
    ].join('\n'));
    await settled();
  });

  const clashes: { what: string; at: string; synced: Docs; mac: Docs; far: Docs; ends: Record<string, Docs> }[] = [
    {
      what: 'a doc w1 wrote under a file this Mac changed', at: 'a', synced: { a: 'v1\n' }, mac: { a: 'v2, changed here\n' }, far: { 'a/b.md': 'b from w1\n' },
      ends: { 'deletes the file': {}, 'makes it a folder with its own b.md': { 'a/b.md': 'b from this Mac\n' } },
    },
    {
      what: 'a file w1 made of a folder where this Mac changed a doc', at: 'x', synced: { 'x/y.md': 'y1\n' }, mac: { 'x/y.md': 'y2, changed here\n' }, far: { x: 'x from w1\n' },
      ends: { 'deletes the folder': {}, 'makes it a file of its own': { x: 'x from this Mac\n' } },
    },
  ];
  for (const clash of clashes) {
    for (const [how, end] of Object.entries(clash.ends)) {
      for (const when of ['before', 'after'] as const) {
        it(`${clash.what} is kept when this Mac then ${how}, ${when} w1 takes the docs`, async () => {
          const { w, dir, farDir, settled } = both(clash.synced);
          // no docs go out until this Mac acts, as over a link that dropped
          let held = when === 'before';
          const push = w.home.docs!.push.bind(w.home.docs!);
          vi.spyOn(w.home.docs!, 'push').mockImplementation(async (link, seq) => { if (!held) await push(link, seq); });
          for (const [rel, text] of Object.entries(clash.mac)) put(path.join(dir, rel), text);
          fs.rmSync(path.join(farDir, clash.at), { recursive: true });
          for (const [rel, text] of Object.entries(clash.far)) put(path.join(farDir, rel), text);
          await w.link();
          await until(() => expect(conflicts(dir)).toHaveLength(1));
          const [copy] = conflicts(dir);
          const theirs = Object.values(clash.far)[0];
          if (when === 'after') await settled();
          expect(read(path.join(farDir, when === 'after' ? copy : Object.keys(clash.far)[0]))).toBe(theirs);

          fs.rmSync(path.join(dir, clash.at), { recursive: true });
          for (const [rel, text] of Object.entries(end)) put(path.join(dir, rel), text);
          held = false;
          await settled();
          expect(tree(dir)).toEqual({ [copy]: theirs, ...end });
        });
      }
    }
  }

  for (const [who, how, before, after] of [
    ['w1', 'a file a folder', { a: 'v1\n' }, { 'a/b.md': 'b\n' }],
    ['w1', 'a folder a file', { 'a/b.md': 'b\n', 'a/c/d.md': 'd\n' }, { a: 'a\n' }],
    ['this Mac', 'a file a folder', { a: 'v1\n' }, { 'a/b.md': 'b\n' }],
    ['this Mac', 'a folder a file', { 'a/b.md': 'b\n', 'a/c/d.md': 'd\n' }, { a: 'a\n' }],
  ] as const) {
    it(`${who} alone making ${how} is followed on the other machine, with no conflict`, async () => {
      const { w, dir, farDir, settled } = both(before);
      await w.link();
      // macOS may miss a write made as a watch starts
      await nap(600);
      const at = who === 'w1' ? farDir : dir;
      fs.rmSync(path.join(at, 'a'), { recursive: true });
      for (const [rel, text] of Object.entries(after)) put(path.join(at, rel), text);
      await settled();
      expect(tree(dir)).toEqual(after);
      expect(w.home.store.state.robots.c_1.note).toBe('');
    });
  }

  for (const removed of [true, false]) {
    it(`a write under a doc journaled before the doc's delete, as the previous release did, drains where this Mac ${removed ? 'has removed the doc' : 'still has the doc, leaving a copy and a note'}`, async () => {
      const { w, dir, farDir, settled } = both({ a: 'v1\n' });
      if (removed) fs.rmSync(path.join(dir, 'a'));
      fs.rmSync(path.join(farDir, 'a'));
      put(path.join(farDir, 'a/b.md'), 'b from w1\n');
      w.worker.connection.journal('docs.write', write('robots/c_1/a/b.md', 'b from w1\n'));
      w.worker.connection.journal('docs.delete', { path: 'robots/c_1/a', id: newMutationId(), base: sha256Hex(Buffer.from('v1\n')) });
      await w.link();
      await settled();
      const [copy] = conflicts(dir);
      expect(tree(dir)).toEqual({ 'a/b.md': 'b from w1\n', ...(!removed && { [copy]: 'b from w1\n' }) });
      expect(w.home.store.state.robots.c_1.note).toBe(removed ? '' : `w1 wrote robots/c_1/a/b.md, but robots/c_1/a is a file on this Mac; w1's version is kept as robots/c_1/${copy}`);
    });
  }

  it('a conflict copy of a doc with a long name has a name a tar carries, and reaches the worker', async () => {
    const name = `${'k'.repeat(77)}.md`;
    const { w, dir, farDir, settled } = both({ [name]: 'v1\n' });
    put(path.join(farDir, name), 'theirs\n');
    put(path.join(dir, name), 'ours\n');
    await w.link();
    await until(() => expect(conflicts(dir)).toHaveLength(1));
    const [copy] = conflicts(dir);
    expect(Buffer.byteLength(copy)).toBe(100);
    expect(copy).toMatch(/^k{64}\.[0-9a-f]{6}\.w1\.mu_[0-9a-z]{10}\.conflict\.md$/);
    await settled();
    expect(read(path.join(farDir, copy))).toBe('theirs\n');
  });

  it('one tar makes a file here a folder and a folder a file, and a link here at a doc of the home\'s that doc', async () => {
    const { journaled, errors, here, there, ours, send } = tars();
    put(there('x'), 'x1\n');
    put(there('z/y.md'), 'y1\n');
    put(there('z/c/d.md'), 'd1\n');
    await send(0);
    fs.rmSync(there('x'));
    put(there('x/y.md'), 'xy\n');
    fs.rmSync(there('z'), { recursive: true });
    put(there('z'), 'z1\n');
    const outside = path.join(makeHome(), 'mine.md');
    put(outside, 'not a doc\n');
    fs.symlinkSync(outside, here('l'));
    put(there('l'), 'l from home\n');
    await send(0);
    expect(ours()).toEqual({ 'x/y.md': 'xy\n', z: 'z1\n', l: 'l from home\n' });
    expect(fs.lstatSync(here('l')).isFile()).toBe(true);
    expect(read(outside)).toBe('not a doc\n');
    await nap(300);
    expect(journaled).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('a file or folder of the worker\'s the home has yet to take holds its place against the home\'s, until the home has taken it', async () => {
    const { journaled, errors, here, there, ours, send } = tars();
    put(there('z'), 'z1\n');
    put(there('x/y.md'), 'y1\n');
    await send(0);

    // a folder made here while the home changed the file
    fs.rmSync(here('z'));
    fs.mkdirSync(here('z/aaa/b'), { recursive: true });
    put(here('z/w.md'), 'w from here\n');
    await until(() => expect(journaled).toEqual([['docs.delete', 'robots/c_1/z'], ['docs.write', 'robots/c_1/z/w.md']]));
    put(there('z'), 'z2, changed at home\n');
    await send(1);
    expect(ours()).toEqual({ 'x/y.md': 'y1\n', 'z/w.md': 'w from here\n' });
    expect(fs.existsSync(here('z/aaa/b'))).toBe(true);
    put(there('z-w.w1.mu_0000000000.conflict.md'), 'w from here\n');
    await send(2);
    expect(ours()).toEqual({ 'x/y.md': 'y1\n', z: 'z2, changed at home\n', 'z-w.w1.mu_0000000000.conflict.md': 'w from here\n' });

    // a file made here while the home changed a doc in the folder
    fs.rmSync(here('x'), { recursive: true });
    put(here('x'), 'x from here\n');
    await until(() => expect(journaled.slice(2)).toEqual([['docs.delete', 'robots/c_1/x/y.md'], ['docs.write', 'robots/c_1/x']]));
    put(there('x/y.md'), 'y2, changed at home\n');
    await send(3);
    expect(ours()).toMatchObject({ x: 'x from here\n' });
    put(there('x.w1.mu_1111111111.conflict.md'), 'x from here\n');
    await send(4);
    expect(ours()).toMatchObject({ 'x/y.md': 'y2, changed at home\n', 'x.w1.mu_1111111111.conflict.md': 'x from here\n' });
    await nap(300);
    expect(journaled).toHaveLength(4);
    expect(errors).toEqual([]);
  });

  it('a file made in an empty folder here as the home\'s doc clears it holds the place', async () => {
    const { errors, infos, here, there, ours, send } = tars();
    fs.mkdirSync(here('e/f'), { recursive: true });
    put(there('e'), 'e from home\n');
    madeMeanwhile(here('e'));
    await send(0);
    expect(ours()).toEqual({ 'e/new.md': 'made meanwhile\n' });
    expect(infos).toEqual(['docs: the home\'s robots/c_1/e is not taken while a doc of this machine\'s holds its place']);
    expect(errors).toEqual([]);
  });

  // the worker's docs with no watcher event but those `changed` gives
  function told() {
    const watch = fs.watch.bind(fs);
    let changed!: fs.WatchListener<string>;
    const spy = vi.spyOn(fs, 'watch').mockImplementationOnce(((dir: string, options: fs.WatchOptionsWithStringEncoding, listener: typeof changed) => {
      changed = listener;
      return watch(dir, options);
    }) as typeof fs.watch);
    stops.push(() => spy.mockRestore());
    return { ...tars(), changed: (rel: string) => changed('rename', rel) };
  }

  it('journals a delete when only the new parent folder was reported by the watcher', async () => {
    const { journaled, here, there, send, changed } = told();
    put(there('gone.md'), 'g\n');
    put(there('stays.md'), 's\n');
    await send(0);
    fs.rmSync(here('gone.md'));
    changed('robots');
    await until(() => expect(journaled).toEqual([['docs.delete', 'robots/c_1/gone.md']]));
  });

  it('journals no delete for a doc its folder\'s event finds missing that is back before it rested', async () => {
    const { journaled, here, there, send, changed } = told();
    put(there('a.md'), 'a\n');
    await send(0);
    const lstat = fs.lstatSync.bind(fs);
    fs.rmSync(here('a.md'));
    // back right after the folder's event has settled
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike) => {
      if (String(file) === path.dirname(path.dirname(here('a.md')))) setImmediate(() => put(here('a.md'), 'a\n'));
      return lstat(file);
    }) as typeof fs.lstatSync);
    stops.push(() => spy.mockRestore());
    changed('robots');
    await until(() => expect(fs.existsSync(here('a.md'))).toBe(true));
    await nap(200);
    expect(journaled).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)('journals no delete for the docs of a folder that cannot be read', async () => {
    const { journaled, errors, here, there, send, changed } = told();
    put(there('a.md'), 'a\n');
    await send(0);
    fs.chmodSync(here(''), 0);
    stops.push(() => fs.chmodSync(here(''), 0o755));
    changed('robots');
    await until(() => expect(errors.some((e) => e.startsWith(`docs: ${path.dirname(here(''))}: EACCES`))).toBe(true));
    await nap(200);
    expect(journaled).toEqual([]);
  });

  it('a doc too large to send stays on the worker and holds its place, said once, and a delete the home took is journaled once', async () => {
    const { journaled, errors, infos, here, there, ours, send } = tars();
    put(there('gone.md'), 'g\n');
    await send(0);
    put(here('big'), 'b'.repeat(1024 * 1024 + 1));
    fs.rmSync(here('gone.md'));
    await until(() => expect(journaled).toEqual([['docs.delete', 'robots/c_1/gone.md']]));
    fs.rmSync(there('gone.md'));
    put(there('big/x.md'), 'a folder at home\n');
    await send(1);
    await send(1);
    expect(Object.keys(ours())).toEqual(['big']);
    await nap(300);
    expect(journaled).toEqual([['docs.delete', 'robots/c_1/gone.md']]);
    expect(errors).toEqual([`docs: ${here('big')} is over 1 MB and stays on this machine`]);
    expect(infos).toEqual(['docs: the home\'s robots/c_1/big/x.md is not taken while a doc of this machine\'s holds its place']);
  });

  it('a conflict copy in a folder too deep for a tar to carry it with its name is kept a folder up, named in the note by its path', () => {
    const home = path.join(makeHome(), 'docs');
    const deep = `robots/c_1/${'d'.repeat(90)}/${'e'.repeat(90)}`;
    put(path.join(home, deep, 'n.md'), 'ours\n');
    const docs = new HomeDocs(home, silentLogger, () => 'w1', () => true);
    const store = homeStore();
    const c = docs.apply('docs.write', write(`${deep}/n.md`, 'theirs\n', { base: sha256Hex(Buffer.from('v1\n')) }), W)!;
    expect(c.kept).toMatch(new RegExp(`^robots/c_1/${'d'.repeat(90)}/${'e'.repeat(64)}\\.[0-9a-f]{6}\\.w1\\.mu_[0-9a-z]{10}\\.conflict\\.md$`));
    expect(ustarFits(Buffer.from(`./${c.kept}`))).toBe(true);
    expect(read(path.join(home, c.kept!))).toBe('theirs\n');
    noteConflict(store, W, c, '/Users/ada');
    expect(store.state.robots.c_1.note).toBe(`${deep}/n.md changed on both w1 and this Mac; w1's version is kept as ${c.kept}`);
  });

  it('this Mac takes a write where it holds only folders and a crashed write\'s temp, removing them, keeps one where a folder holds a doc at any depth, leaving its folders, and finds nothing to delete at a folder or under a file', () => {
    const home = path.join(makeHome(), 'docs');
    const at = (rel: string) => path.join(home, 'robots/c_1', rel);
    fs.mkdirSync(at('a/b/c'), { recursive: true });
    put(at('a/b/y.md.durable-1-0123abcd.tmp'), 'half a write\n');
    for (const f of ['aaa', 'bbb/ccc', 'mmm', 'spec/drafts']) fs.mkdirSync(at(f), { recursive: true });
    put(at('plan/zzz.md'), 'z\n');
    for (const f of ['aaa', 'bbb/ccc', 'mmm']) fs.mkdirSync(at(`plan/${f}`), { recursive: true });
    put(at('x/c/y.md'), 'y\n');
    put(at('f'), 'f\n');
    const docs = new HomeDocs(home, silentLogger, () => 'w1', () => true);
    expect(docs.apply('docs.write', write('robots/c_1/a', 'a from w1\n'), W)).toBeUndefined();
    const ids = [newMutationId(), newMutationId(), newMutationId()];
    expect(docs.apply('docs.write', write('robots/c_1/x', 'x from w1\n', { id: ids[0] }), W)).toEqual({ file: 'robots/c_1/x', kept: `robots/c_1/x.w1.${ids[0]}.conflict.md`, under: 'robots/c_1/x' });
    expect(docs.apply('docs.write', write('robots/c_1/plan', 'plan from w1\n', { id: ids[1] }), W)).toEqual({ file: 'robots/c_1/plan', kept: `robots/c_1/plan.w1.${ids[1]}.conflict.md`, under: 'robots/c_1/plan' });
    // made on a doc this Mac removed since, leaving only folders
    expect(docs.apply('docs.write', write('robots/c_1/spec', 'spec from w1\n', { id: ids[2], base: sha256Hex(Buffer.from('v1\n')) }), W)).toEqual({ file: 'robots/c_1/spec', kept: `robots/c_1/spec.w1.${ids[2]}.conflict.md` });
    expect(docs.apply('docs.delete', { path: 'robots/c_1/x', id: newMutationId(), base: sha256Hex(Buffer.from('x\n')) }, W)).toBeUndefined();
    expect(docs.apply('docs.delete', { path: 'robots/c_1/mmm', id: newMutationId(), base: sha256Hex(Buffer.from('m\n')) }, W)).toBeUndefined();
    expect(docs.apply('docs.delete', { path: 'robots/c_1/f/g.md', id: newMutationId(), base: sha256Hex(Buffer.from('g\n')) }, W)).toBeUndefined();
    expect(tree(path.join(home, 'robots/c_1'))).toEqual({
      a: 'a from w1\n', 'x/c/y.md': 'y\n', 'plan/zzz.md': 'z\n', f: 'f\n',
      [`x.w1.${ids[0]}.conflict.md`]: 'x from w1\n', [`plan.w1.${ids[1]}.conflict.md`]: 'plan from w1\n', [`spec.w1.${ids[2]}.conflict.md`]: 'spec from w1\n',
    });
    for (const f of ['plan/aaa', 'plan/bbb/ccc', 'plan/mmm', 'spec/drafts', 'aaa', 'bbb/ccc', 'mmm']) expect(fs.statSync(at(f)).isDirectory()).toBe(true);
  });

  // a file made in `dir` as it is removed, as by an agent writing there meanwhile
  const madeMeanwhile = (dir: string) => {
    const rmdir = fs.rmdirSync.bind(fs) as (...a: unknown[]) => void;
    const spy = vi.spyOn(fs, 'rmdirSync').mockImplementation(((f: fs.PathLike, ...rest: unknown[]) => {
      if (String(f) === dir) put(path.join(dir, 'new.md'), 'made meanwhile\n');
      rmdir(f, ...rest);
    }) as typeof fs.rmdirSync);
    stops.push(() => spy.mockRestore());
  };

  it('this Mac keeps a write beside a folder whose doc is in a folder named like a write\'s temp, or one a file is made in as it is cleared', () => {
    const home = path.join(makeHome(), 'docs');
    const at = (rel: string) => path.join(home, 'robots/c_1', rel);
    put(at('p/q.durable-1-abcdef12.tmp/y.md'), 'y\n');
    for (const f of ['p/aaa', 'p/zzz', 'e/f']) fs.mkdirSync(at(f), { recursive: true });
    madeMeanwhile(at('e'));
    const docs = new HomeDocs(home, silentLogger, () => 'w1', () => true);
    expect(docs.apply('docs.write', write('robots/c_1/p', 'p from w1\n'), W)).toMatchObject({ under: 'robots/c_1/p' });
    expect(docs.apply('docs.write', write('robots/c_1/e', 'e from w1\n'), W)).toMatchObject({ under: 'robots/c_1/e' });
    expect(tree(at('.'))).toMatchObject({ 'p/q.durable-1-abcdef12.tmp/y.md': 'y\n', 'e/new.md': 'made meanwhile\n' });
    expect(conflicts(at('.'))).toHaveLength(2);
    for (const f of ['p/aaa', 'p/zzz']) expect(fs.statSync(at(f)).isDirectory()).toBe(true);
  });

  it('this Mac follows a link: one to a file is that file, one to a folder holds its place, and a dangling one is nothing', () => {
    const home = path.join(makeHome(), 'docs');
    const at = (rel: string) => path.join(home, 'robots/c_1', rel);
    const outside = makeHome();
    put(path.join(outside, 'f.md'), 'v1\n');
    fs.mkdirSync(path.join(outside, 'Projects/2026/q4'), { recursive: true });
    put(at('x/c/y.md'), 'y\n');
    fs.mkdirSync(at('.'), { recursive: true });
    fs.symlinkSync(path.join(outside, 'f.md'), at('lf'));
    fs.symlinkSync(at('x'), at('l'));
    fs.symlinkSync(path.join(outside, 'gone'), at('dl'));
    fs.symlinkSync(outside, at('ext'));
    const docs = new HomeDocs(home, silentLogger, () => 'w1', () => true);
    expect(docs.apply('docs.write', write('robots/c_1/lf', 'lf from w1\n', { base: sha256Hex(Buffer.from('v1\n')) }), W)).toBeUndefined();
    expect(docs.apply('docs.write', write('robots/c_1/dl', 'dl from w1\n'), W)).toBeUndefined();
    const ids = [newMutationId(), newMutationId()];
    expect(docs.apply('docs.write', write('robots/c_1/l', 'l from w1\n', { id: ids[0] }), W)).toEqual({ file: 'robots/c_1/l', kept: `robots/c_1/l.w1.${ids[0]}.conflict.md`, under: 'robots/c_1/l' });
    // a doc in a linked folder is one there, as the tar has it
    expect(docs.apply('docs.write', write('robots/c_1/l/c/z.md', 'z from w1\n'), W)).toBeUndefined();
    expect(docs.apply('docs.write', write('robots/c_1/ext', 'e from w1\n', { id: ids[1] }), W)).toMatchObject({ under: 'robots/c_1/ext' });
    expect(fs.statSync(path.join(outside, 'Projects/2026/q4')).isDirectory()).toBe(true);
    expect(read(path.join(outside, 'f.md'))).toBe('v1\n');
    expect(fs.lstatSync(at('lf')).isFile()).toBe(true);
    expect(fs.lstatSync(at('l')).isSymbolicLink()).toBe(true);
    expect(tree(path.join(home, 'robots/c_1'))).toMatchObject({
      lf: 'lf from w1\n', dl: 'dl from w1\n', 'x/c/z.md': 'z from w1\n', 'l/c/z.md': 'z from w1\n', [`l.w1.${ids[0]}.conflict.md`]: 'l from w1\n',
    });
  });

  it('this Mac keeps a write through a linked folder that leads outside the docs beside the link, one copy a doc, and changes nothing outside', () => {
    const home = path.join(makeHome(), 'docs');
    const outside = makeHome();
    put(path.join(outside, 'f.md'), 'v1\n');
    fs.mkdirSync(path.join(outside, 'empty'));
    fs.mkdirSync(path.join(home, 'fleet'), { recursive: true });
    fs.symlinkSync(outside, path.join(home, 'fleet/ext'));
    fs.symlinkSync(path.join(outside, 'gone'), path.join(home, 'fleet/dangling'));
    const said: string[] = [];
    const docs = new HomeDocs(home, { ...silentLogger, info: (m) => said.push(m) }, () => 'w1', () => true);
    const base = { base: sha256Hex(Buffer.from('v1\n')) };
    const id = newMutationId();
    // a copy's name outside, which no later change is written into
    put(path.join(outside, `f.w1.${id}.conflict.md`), 'one\n');
    const before = tree(outside);
    const kept = (rel: string) => {
      const c = docs.apply('docs.write', write(`fleet/${rel}`, `${rel} from w1\n`), W);
      expect(c).toMatchObject({ file: `fleet/${rel}`, under: `fleet/${rel.split('/')[0]}`, out: true });
      expect(path.dirname(c!.kept!)).toBe('fleet');
      expect(read(path.join(home, c!.kept!))).toBe(`${rel} from w1\n`);
    };
    for (const rel of ['ext/new.md', 'ext/sub/new.md', 'ext/empty', 'dangling/new.md']) kept(rel);
    const first = docs.apply('docs.write', write('fleet/ext/f.md', 'one\n', { id, ...base }), W);
    const second = docs.apply('docs.write', write('fleet/ext/f.md', 'two\n', { ...base, prev: sha256Hex(Buffer.from('one\n')) }), W);
    expect(second?.kept).toBe(first?.kept);
    expect(read(path.join(home, second!.kept!))).toBe('two\n');
    expect(said.at(-1)).toContain('w1 wrote fleet/ext/f.md, but fleet/ext is a link out of the docs on');
    expect(docs.apply('docs.delete', { path: 'fleet/ext/f.md', id: newMutationId(), ...base }, W)).toBeUndefined();
    expect(conflicts(path.join(home, 'fleet'))).toHaveLength(5);
    expect(tree(outside)).toEqual(before);
    expect(fs.existsSync(path.join(outside, 'gone'))).toBe(false);
  });

  it('changes w1 made under a file here keep one copy, and no other doc\'s copy, a cut name\'s or a path\'s, is taken for theirs', () => {
    const home = path.join(makeHome(), 'docs');
    const long = (n: number) => `robots/c_1/${'k'.repeat(75)}${n}.md`;
    for (const rel of ['robots/c_1/f', 'robots/c_1/f-g.md', long(1), long(2)]) put(path.join(home, rel), 'here\n');
    const docs = new HomeDocs(home, silentLogger, () => 'w1', () => true);
    const base = { base: sha256Hex(Buffer.from('v1\n')) };
    const sha = (text: string) => sha256Hex(Buffer.from(text));
    const g = docs.apply('docs.write', write('robots/c_1/f/g.md', 'X\n'), W)!;
    expect(docs.apply('docs.write', write('robots/c_1/f/g.md', 'Y\n', { prev: sha('X\n') }), W)).toEqual(g);
    // the same text, then a change to it, at a doc whose own copies' names start as those
    const fg = docs.apply('docs.write', write('robots/c_1/f-g.md', 'Y\n', base), W)!;
    docs.apply('docs.write', write('robots/c_1/f-g.md', 'Z\n', { ...base, prev: sha('Y\n') }), W);
    const one = docs.apply('docs.write', write(long(1), 'X\n', base), W)!;
    docs.apply('docs.write', write(long(2), 'X\n', base), W);
    docs.apply('docs.write', write(long(2), 'W\n', { ...base, prev: sha('X\n') }), W);
    expect(read(path.join(home, g.kept!))).toBe('Y\n');
    expect(read(path.join(home, fg.kept!))).toBe('Z\n');
    expect(read(path.join(home, one.kept!))).toBe('X\n');
    expect(conflicts(path.join(home, 'robots/c_1'))).toHaveLength(4);
    // this Mac removed the file in its place, and the next change there goes into the same copy
    fs.rmSync(path.join(home, 'robots/c_1/f'));
    expect(docs.apply('docs.write', write('robots/c_1/f/g.md', 'V\n', { prev: sha('Y\n') }), W)).toEqual({ file: 'robots/c_1/f/g.md', kept: g.kept });
    expect(read(path.join(home, g.kept!))).toBe('V\n');
    expect(fs.existsSync(path.join(home, 'robots/c_1/f'))).toBe(false);
    expect(conflicts(path.join(home, 'robots/c_1'))).toHaveLength(4);
  });
});

describe('repo docs of a placed robot', () => {
  it('its brief names the repo folder by this Mac\'s main root, on the worker and on the home', async () => {
    const mainRoot = path.join(os.homedir(), 'code/app');
    const c_1 = placed({ id: 'c_1', cwd: mainRoot, repo: { root: mainRoot, mainRoot, branch: 'main', isWorktree: false } });
    const w = world({ docs: true, home: { robots: { c_1 } }, worker: { robots: { c_1 } } });
    stops.push(() => w.stop());
    await w.link();
    const slug = repoSlug('/Users/ada/code/app');
    await until(() => expect(w.worker.fleet.brief('c_1')).toContain(`- repo: ${path.join(w.worker.paths.docs, 'repos', slug)}\n`));
    expect(w.home.fleet.brief('c_1')).toContain(`- repo: ${path.join(w.home.paths.docs, 'repos', slug)}\n`);
  });
});
