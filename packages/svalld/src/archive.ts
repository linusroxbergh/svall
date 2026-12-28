import { checkCapacity } from './arrange.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ArchiveMessage, Robot, type Archived, type ParsedParams, type Result } from '@svall/protocol';
import { z } from 'zod';
import { repoRootOf } from './docs.js';
import { createDurable } from './durable.js';
import { Invalid, NotFound } from './errors.js';
import { addIsland } from './islands.js';
import { placeOnIsland, uniqueName } from './layout.js';
import type { Router } from './placement/router.js';
import type { Logger } from './log.js';
import type { Store } from './store.js';

const Snapshot = z.object({ robot: Robot, messages: z.array(ArchiveMessage), files: z.array(z.string()), partial: z.boolean() });
type Snapshot = z.infer<typeof Snapshot>;
const NO_CONVERSATION = 'No conversation was found. The robot is still on its island.';
type Ref = { id: string; key: string };
type Read = (p: ParsedParams<'robot.transcript'>) => Promise<Result<'robot.transcript'>>;

// Reuse the redacted reader on the machine with the session. A long message can span several pages.
export async function capture(c: Robot, read: Read) {
  const messages: ArchiveMessage[] = [];
  const files = new Set(c.context.filter((i) => i.kind === 'file').map((i) => i.ref));
  let partial = false;
  for (const term of c.second?.agent ? [undefined, 2] as const : [undefined]) {
    let before: string | undefined;
    const entries: ArchiveMessage[] = [];
    do {
      const page = await read({ id: c.id, term, before, view: 'page', chars: 100000, detail: 'messages', includeLatestUser: false, archive: true });
      if (!('archive' in page) || !page.archive) throw new Invalid('Update the machine running this robot to archive its conversation.');
      if (page.warnings?.some(w => w !== 'fragment')) partial = true;
      for (const file of page.archive.files) files.add(file);
      entries.push(...page.archive.entries);
      before = page.before ?? undefined;
    } while (before);
    if (!entries.length && !term) throw new Invalid(NO_CONVERSATION);
    if (!entries.length) partial = true;
    for (const entry of entries.reverse()) messages.push(entry);
  }
  if (c.second?.agent) messages.sort((a, b) => a.at.localeCompare(b.at));
  // Include paths linked in replies, even when the file was made outside a recognized tool.
  for (const m of messages) {
    for (const hit of m.text.matchAll(/`([\w.-]{1,240}\.[a-zA-Z0-9]{1,10})`/g)) files.add(hit[1]);
    for (const hit of m.text.matchAll(/(?:^|[\s(`"'])([~.\w-]*\/[\w./-]+\.[a-zA-Z0-9]{1,10})(?=$|[\s)`"',:])/g)) {
      if (!hit[1].startsWith('//') && hit[1].length <= 1024) files.add(hit[1]);
    }
  }
  return { messages, files: [...files], partial };
}

/** Fails before anything is closed if a terminal cannot be read or the main one holds no conversation. */
export async function checkReadable(c: Robot, read: Read): Promise<void> {
  for (const term of c.second?.agent ? [undefined, 2] as const : [undefined]) {
    const page = await read({ id: c.id, term, view: 'page', chars: 1000, detail: 'messages', includeLatestUser: false, archive: true });
    if (!term && 'archive' in page && !page.archive?.entries.length) throw new Invalid(NO_CONVERSATION);
  }
}

export function available(file: string): boolean {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size > 0;
  } catch { return false; }
}

export class Archive {
  // the latest search of each connection, which a newer one ends
  private searches = new WeakMap<AbortSignal, AbortController>();

  constructor(private store: Store, private home: string, private log: Logger, private remote?: Router, private starts?: ReadonlyMap<string, number>) {}

  private file(key: string) {
    return path.join(this.home, 'archive', key + '.json');
  }

  private entry({ id, key }: Ref): Archived {
    const a = this.store.state.archived?.[id];
    if (!a || a.key !== key) throw new NotFound('This conversation is no longer archived.');
    return a;
  }

  private async load(ref: Ref): Promise<Snapshot> {
    const file = this.file(this.entry(ref).key);
    const data = Snapshot.parse(JSON.parse(await fs.promises.readFile(file, 'utf8')));
    if (data.robot.id !== ref.id) throw new Invalid('This snapshot belongs to another robot.');
    return data;
  }

  save(c: Robot, data: Omit<Snapshot, 'robot'>): Archived {
    const { id, name, islandId, machine, portrait, figure, agentProfile } = c;
    const island = this.store.state.islands[islandId];
    if (!island || !c.agent || !c.revive?.command || c.tmux || c.second?.tmux || c.moving)
      throw new Invalid('The robot must be asleep with a resumable conversation.');
    const key = randomUUID();
    const entry: Archived = {
      id, key, name, portrait, figure, machine, agentProfile, repoRoot: repoRootOf(c), kind: c.agent.kind, files: data.files.length,
      origin: { id: island.id, name: island.name }, at: Date.now(),
      summary: c.archiveSummary ?? c.note.slice(0, 1200), source: c.archiveSummary ? 'manual' : 'note',
    };
    // Commit the private file before switching membership in one state update. A failed write leaves the robot in place.
    const file = this.file(key);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    createDurable(file, { robot: c, ...data }, { mode: 0o600 });
    this.store.update(d => {
      (d.archived ??= {})[id] = entry;
      delete d.robots[id];
    });
    return entry;
  }

  async read(p: ParsedParams<'robot.archiveRead'>): Promise<Result<'robot.archiveRead'>> {
    const { messages: all, files, partial } = await this.load(p);
    const words = p.query?.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = words?.length ? all.filter(m => {
      const text = m.text.toLowerCase();
      return words.some(w => text.includes(w));
    }) : [];
    const messages = matches.length ? matches : all;
    const end = Math.min(p.before ?? messages.length, messages.length);
    let start = end, chars = 0;
    while (start && chars < 100000 && end - start < 100) chars += messages[--start].text.length;
    return { messages: messages.slice(start, end), ...(matches.length > 0 && { matching: true as const }), before: start || null, files: p.before ? [] : files, partial };
  }

  async search(query: string, signal?: AbortSignal): Promise<string[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found: string[] = [];
    const latest = new AbortController();
    if (signal) {
      this.searches.get(signal)?.abort();
      this.searches.set(signal, latest);
    }
    for (const a of Object.values(this.store.state.archived ?? {})) {
      signal?.throwIfAborted();
      latest.signal.throwIfAborted();
      const meta = [a.name, a.origin.name, a.summary, a.kind].join('\n').toLowerCase();
      const other = words.filter(w => !meta.includes(w));
      if (other.length) {
        try {
          const data = await this.load(a);
          const text = [...data.files, ...data.messages.map(m => m.text)].join('\n').toLowerCase();
          if (!other.every(w => text.includes(w))) continue;
        } catch { continue; } // a simultaneous restore or a missing snapshot needn't hide other results
      }
      found.push(a.id);
    }
    return found;
  }

  edit(p: ParsedParams<'robot.archiveEdit'>): void {
    this.entry(p);
    this.store.update(d => {
      const entry = d.archived![p.id];
      entry.summary = p.summary;
      entry.source = 'manual';
    });
  }

  /** Needs neither the session nor its machine, so a conversation that cannot be restored can still go. */
  async delete(p: Ref): Promise<void> {
    const { key } = this.entry(p);
    this.store.update(d => { delete d.archived![p.id]; });
    await this.removeFile(key);
  }

  // a crash before the state write must still leave a readable archive on disk
  private async removeFile(key: string): Promise<void> {
    if (await this.store.flush()) await fs.promises.rm(this.file(key), { force: true }).catch(e => this.log.error(String(e)));
  }

  async restore(p: ParsedParams<'robot.restore'>): Promise<Robot> {
    const { robot } = await this.load(p);
    const { id, machine, origin } = this.entry(p);
    if (!p.recreate && !Object.hasOwn(this.store.state.islands, p.islandId ?? origin.id)) throw new NotFound('Choose a destination island.');
    if (machine && !this.store.state.machines?.[machine]?.reachable) throw new Invalid('Reconnect the original machine to restore this robot.');
    // The archive may outlive the agent's history. Keep the readable copy if the original log has gone.
    // A second terminal whose log has gone says so itself when it is opened.
    const file = robot.agent?.transcriptPath;
    const present = file && (machine ? await this.remote?.archiveAvailable(machine, file) : available(file));
    if (!present) throw new Invalid('The original session is unavailable. You can still read the archived conversation.');
    const a = this.entry(p);
    if (a.machine !== machine) throw new Invalid('The machine changed. Try again.');
    this.store.update(d => {
      if (Object.hasOwn(d.robots, id)) throw new Invalid('This robot is already active.');
      if (machine && !d.machines?.[machine]?.reachable) throw new Invalid('Reconnect the original machine to restore this robot.');
      let target = p.islandId ?? a.origin.id;
      if (p.recreate) {
        if (p.islandId || d.islands[a.origin.id] || Object.values(d.islands).some(i => i.name.toLowerCase() === a.origin.name.toLowerCase()))
          throw new Invalid('That island already exists. Choose a destination instead.');
        target = addIsland(d, { name: a.origin.name }).id;
      }
      if (!Object.hasOwn(d.islands, target)) throw new NotFound('Choose a destination island.');
      if (robot.delegated) checkCapacity(d, target, this.starts?.get(target));
      robot.name = uniqueName(Object.values(d.robots).map(r => r.name), robot.name);
      if (a.agentProfile) robot.agentProfile = a.agentProfile;
      robot.cell = placeOnIsland(d, target, undefined, this.log);
      robot.islandId = target;
      if (a.source === 'manual') robot.archiveSummary = a.summary;
      if (machine) robot.machine = machine; else delete robot.machine;
      for (const slot of [robot, robot.second]) {
        delete slot?.agent?.restingSince;
        delete slot?.revive?.interrupted;
      }
      if (machine || robot.placement) robot.placement = { generation: (robot.placement?.generation ?? 0) + 1 };
      delete robot.star;
      delete robot.sentAhead;
      if (!d.columns.some(col => col.id === robot.column)) { delete robot.column; delete robot.columnSource; }
      d.robots[id] = robot;
      delete d.archived![id];
    });
    await this.removeFile(a.key);
    return robot;
  }
}
