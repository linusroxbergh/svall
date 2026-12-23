import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChangedFile, DiffBase, Event, FsEntry } from '@svall/protocol';
import type { Logger } from '../log.js';
import type { Viewer } from '../terminals.js';
import { inStagedMove } from '../paths.js';
import { WorkspaceError } from './errors.js';
import { baseRef, branchOf, changedFiles, fileAt, ignoredNames, isTop, sizeAt } from './git.js';
import { anywhere, inside, realPathOrAncestor, within } from './paths.js';

const MAX_FILE = 2 * 1024 * 1024;
const PROBE = 8 * 1024;
const DEBOUNCE_MS = 200;
const DOC_FILE = /^[^/\\\x00-\x1f]+\.md$/;

const isBinary = (buf: Buffer): boolean => buf.subarray(0, PROBE).includes(0);

const byKindThenName = (a: FsEntry, b: FsEntry): number =>
  a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1;

// root is what rootOf answered when the watch began, '' while it has no watcher; deep says the watch reaches below the top;
// touched holds the burst's paths, '' for one that always counts
type Watch = { root: string; watcher?: fs.FSWatcher; deep?: boolean; viewers: Set<Viewer>; touched: Set<string>; timer?: NodeJS.Timeout };

type Status = { branch?: string; files: ChangedFile[] };

const REFLOG = path.join('.git', 'logs', 'HEAD');
const INDEX = path.join('.git', 'index');

// an errno has no place in the refusal contract: a path that is not there is not_found, anything else invalid
const refuse = (rel: string, verb: string, e: unknown): WorkspaceError => {
  const errno = (e as { code?: string }).code;
  return errno === 'ENOENT' || errno === 'ENOTDIR'
    ? new WorkspaceError('not_found', `${rel} is not there`)
    : new WorkspaceError('invalid', `${rel} cannot ${verb}`);
};

// throwIfNoEntry covers a path that is not there; a folder on the way that cannot be searched still throws
const statOf = (rel: string, abs: string): fs.Stats | undefined => {
  try { return fs.statSync(abs, { throwIfNoEntry: false }); } catch (e) { throw refuse(rel, 'be used', e); }
};

const changed = (id: string): Event => ({ event: 'repo.changed', data: { id } });

// a rename, or across volumes a copy and then a removal
function move(from: string, to: string): void {
  try { fs.renameSync(from, to); return; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e; }
  fs.cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  fs.rmSync(from, { recursive: true });
}

// a name as a folding volume takes it: any case, and past ASCII's, as ſ onto s and K onto k
const folded = (name: string): string => name.normalize('NFKC').toLowerCase();

// what another name, case or link of a file shares with it
const idOf = (p: string): string | undefined => {
  try { const s = fs.statSync(p, { throwIfNoEntry: false }); return s && `${s.dev}:${s.ino}`; } catch { return undefined; }
};

export class Workspace {
  /** `refused` names the files no root reaches: Claude Code's and Codex's logins, every fleet's keys.
   *  `trees` are the folders whose files may be created, renamed and deleted: the docs and the agent profiles.
   *  `trash` holds what setAside took until putBack; what a past run left there cannot be put back, so it goes. */
  constructor(private rootOf: (id: string) => string, private log: Logger, private refused: () => string[] = () => [], private trees: string[] = [], private trash?: string, private sealed: () => string[] = () => []) {
    if (trash) fs.rmSync(trash, { recursive: true, force: true });
  }

  // another name, another case on a folding volume, a symlink, a hard link: only identity tells them apart.
  // The spelling is compared first, for a path that is not on disk yet
  private sameFile(a: string, b: string): boolean {
    if (a === b) return true;
    try { const x = fs.statSync(a), y = fs.statSync(b); return x.dev === y.dev && x.ino === y.ino; } catch { return false; }
  }

  // a copy of a refused dotfile keeps its name in front: .claude.json.backup, backups/.claude.json.backup.<ts>.
  // A plain name like auth.json or .env is too common for that: a repository's auth.json.example or .env.local is its own
  private isCopy(name: string, refused: string[]): boolean {
    const n = folded(name);
    return refused.some((r) => { const b = folded(path.basename(r)); return b.startsWith('.') && path.extname(b) !== '' && n.startsWith(`${b}.`); });
  }

  // the refused paths once a call, each on disk by its identity; one not on disk yet is matched by its folder and
  // its name as a folding volume would take it, since one would create it under another spelling
  private refusal(): { refused: string[]; is: (abs: string) => boolean } {
    const refused = this.refused();
    const ids = new Set(refused.map(idOf).filter((i) => i !== undefined));
    // a sealed or refused folder on disk goes by its identity, against each folder that leads to the path, as spelled and where it really
    // is; one not on disk yet is matched as it is spelled, as `realPathOrAncestor` would answer the folder it is to lie in
    const sealedNames = this.sealed();
    const isFolder = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
    const sealedIds = new Set([...sealedNames, ...refused.filter(isFolder)].map(idOf).filter((i) => i !== undefined));
    const leadsThrough = (p: string): boolean => {
      for (let at = p; ; at = path.dirname(at)) {
        const id = idOf(at);
        if (id !== undefined && sealedIds.has(id)) return true;
        if (at === path.dirname(at)) return false;
      }
    };
    const is = (abs: string): boolean => {
      // on a folding volume a file in the sealed folder's place, in any case, would keep the folder from being made
      if (sealedNames.some((s) => within(abs, s) || (folded(path.basename(abs)) === folded(path.basename(s)) && this.sameFile(path.dirname(abs), path.dirname(s))))) return true;
      if (sealedIds.size && [abs, realPathOrAncestor(abs) ?? abs].some(leadsThrough)) return true;
      if ([abs, realPathOrAncestor(abs) ?? abs].some((p) => inStagedMove(p) || this.isCopy(path.basename(p), refused))) return true;
      const own = idOf(abs);
      if (own !== undefined) return ids.has(own);
      const name = folded(path.basename(abs));
      return refused.some((r) => folded(path.basename(r)) === name && this.sameFile(path.dirname(abs), path.dirname(r)));
    };
    return { refused, is };
  }

  /** Whether no root reaches the absolute path `abs`. */
  refuses(abs: string): boolean {
    return this.refusal().is(path.resolve(abs));
  }

  // with `absolute`, an absolute path may lead anywhere; the robot's root is still asked for, so one on another machine stays refused
  private at(id: string, rel: string, refusal = this.refusal(), absolute = false): string {
    const root = this.rootOf(id);
    const abs = absolute && path.isAbsolute(rel) ? anywhere(rel) : inside(root, rel);
    if (refusal.is(abs)) throw new WorkspaceError('invalid', `${rel} is not the fleet's to open`);
    return abs;
  }

  // the folder a path is read and written under: the robot's root, which moves with it, and for an absolute path the disk's
  private base(id: string, rel: string): string {
    return path.isAbsolute(rel) ? path.parse(rel).root : this.rootOf(id);
  }

  async list(id: string, rel: string): Promise<FsEntry[]> {
    const refusal = this.refusal();
    const abs = this.at(id, rel, refusal, true);
    let dirents: fs.Dirent[];
    try { dirents = fs.readdirSync(abs, { withFileTypes: true }); }
    catch { throw new WorkspaceError('not_found', `${rel || '.'} is not a folder`); }
    // only a folder that holds a refused file pays for the identity test, and only over its own entries
    const holder = refusal.refused.some((r) => this.sameFile(abs, path.dirname(r))) || this.sealed().some((s) => this.sameFile(abs, path.dirname(s)));
    const named = dirents.filter((d) => d.name !== '.git' && !this.isCopy(d.name, refusal.refused) && !(holder && refusal.is(path.join(abs, d.name))));
    const ignored = await ignoredNames(abs, named.map((d) => d.name));
    // a name git ignores is still the user's to open, so the listing marks it rather than dropping it
    return named
      .map((d): FsEntry => ({ name: d.name, kind: d.isDirectory() ? 'dir' : 'file', ...(ignored.has(d.name) && { ignored: true }) }))
      .sort(byKindThenName);
  }

  read(id: string, rel: string): { text: string; mtimeMs: number; root: string } {
    const abs = this.at(id, rel, undefined, true);
    const st = statOf(rel, abs);
    if (!st?.isFile()) throw new WorkspaceError('not_found', `${rel} is not a file`);
    if (st.size > MAX_FILE) throw new WorkspaceError('too_large', `${rel} is over 2 MB`);
    let buf: Buffer;
    try { buf = fs.readFileSync(abs); } catch (e) { throw refuse(rel, 'be read', e); }
    if (isBinary(buf)) throw new WorkspaceError('binary', `${rel} is not text`);
    return { text: buf.toString('utf8'), mtimeMs: st.mtimeMs, root: this.base(id, rel) };
  }

  // root is the one the file was read under: the text never lands in another checkout the robot has moved to since
  write(id: string, rel: string, text: string, mtimeMs: number, root?: string): { mtimeMs: number; conflict?: true } {
    const now = this.base(id, rel);
    if (root !== undefined && root !== now) throw new WorkspaceError('invalid', `${rel} was opened in ${root}; the robot is now in ${now}`);
    const abs = this.at(id, rel, undefined, true);
    const st = statOf(rel, abs);
    // a rename would put a file in place of a socket or a pipe
    if (st && !st.isFile()) throw new WorkspaceError('invalid', `${rel} cannot be written`);
    // mtime 0 says there was no file to read, so one gone since it was read is a conflict too
    if (st ? st.mtimeMs !== mtimeMs : mtimeMs !== 0) return { conflict: true, mtimeMs: st?.mtimeMs ?? 0 };
    try {
      // the text goes to a file beside the target and one rename swaps it in, so a write cut short leaves the old text whole;
      // a link stays a link, the mode stays, and a read-only file stays refused
      const dest = st ? fs.realpathSync(abs) : abs;
      if (st) fs.accessSync(dest, fs.constants.W_OK);
      const tmp = path.join(path.dirname(dest), `.svall-${crypto.randomBytes(6).toString('hex')}.tmp`);
      let fd: number;
      try { fd = fs.openSync(tmp, 'wx', st ? st.mode & 0o777 : 0o666); }
      catch (e) {
        // a folder the user cannot write can still hold a file they can, and that one is written in place
        if (!st || !['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
        fs.writeFileSync(dest, text);
        return { mtimeMs: fs.statSync(abs).mtimeMs };
      }
      try {
        try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        if (st) fs.chmodSync(tmp, st.mode & 0o7777);
        fs.renameSync(tmp, dest);
      } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
      return { mtimeMs: fs.statSync(abs).mtimeMs };
    } catch (e) { throw refuse(rel, 'be written', e); }
  }

  // a folder of a tree by its spelling and by where it really is: the spelling keeps out a sibling of a tree
  // that is not on disk yet, the real path a folder that is a link away
  private isDocs(root: string): boolean {
    return this.trees.some((tree) => {
      if (!within(path.resolve(root), path.resolve(tree))) return false;
      const real = realPathOrAncestor(root), realTree = realPathOrAncestor(tree);
      return real !== undefined && realTree !== undefined && within(real, realTree);
    });
  }

  // a doc's path under a docs folder; every other root stays read-and-write only, and a nested doc would never be listed
  private docAt(id: string, rel: string, make = false): string {
    const root = this.rootOf(id);
    if (!this.isDocs(root)) throw new WorkspaceError('invalid', 'files can only be created, renamed or deleted in a docs or agent profiles folder');
    if (!DOC_FILE.test(rel)) throw new WorkspaceError('invalid', `${rel || 'that'} is not a .md file directly in the folder`);
    if (make) fs.mkdirSync(root, { recursive: true });
    return this.at(id, rel);
  }

  create(id: string, rel: string, text: string): { mtimeMs: number } {
    const abs = this.docAt(id, rel, true);
    try { fs.writeFileSync(abs, text, { flag: 'wx' }); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new WorkspaceError('exists', `${rel} is already there`);
      throw refuse(rel, 'be written', e);
    }
    return { mtimeMs: fs.statSync(abs).mtimeMs };
  }

  rename(id: string, rel: string, to: string): void {
    const from = this.docAt(id, rel), dest = this.docAt(id, to);
    if (!statOf(rel, from)?.isFile()) throw new WorkspaceError('not_found', `${rel} is not a file`);
    // a change of case names the same file on a folding volume, and is a rename like any other
    if (fs.existsSync(dest) && !this.sameFile(from, dest)) throw new WorkspaceError('exists', `${to} is already there`);
    try { fs.renameSync(from, dest); } catch (e) { throw refuse(rel, 'be renamed', e); }
  }

  remove(id: string, rel: string, expectedText?: string): void {
    const abs = this.docAt(id, rel);
    if (expectedText !== undefined) {
      const expected = Buffer.from(expectedText);
      const st = statOf(rel, abs);
      if (!st?.isFile()) throw new WorkspaceError('not_found', `${rel} is not a file`);
      if (st.size !== expected.length) throw new WorkspaceError('invalid', `${rel} changed on disk`);
      let text: Buffer;
      try { text = fs.readFileSync(abs); } catch (e) { throw refuse(rel, 'be read', e); }
      if (!text.equals(expected)) throw new WorkspaceError('invalid', `${rel} changed on disk`);
    }
    try { fs.unlinkSync(abs); } catch (e) { throw refuse(rel, 'be deleted', e); }
  }

  // each token's place in the trash, and the path it came from
  private aside = new Map<string, string>();

  /** Moves a file or a folder into the trash and answers the token that puts it back. */
  setAside(id: string, rel: string): string {
    const abs = this.at(id, rel);
    if (!this.trash) throw new WorkspaceError('invalid', 'nothing can be deleted here');
    if (!statOf(rel, abs)) throw new WorkspaceError('not_found', `${rel} is not there`);
    const token = crypto.randomUUID();
    try { fs.mkdirSync(this.trash, { recursive: true }); move(abs, path.join(this.trash, token)); } catch (e) { throw refuse(rel, 'be deleted', e); }
    this.aside.set(token, abs);
    return token;
  }

  /** Moves what setAside took back to where it was, unless something stands there now. */
  putBack(token: string): void {
    const abs = this.aside.get(token);
    if (abs === undefined || !this.trash) throw new WorkspaceError('not_found', 'it is gone for good');
    const name = path.basename(abs);
    if (fs.lstatSync(abs, { throwIfNoEntry: false })) throw new WorkspaceError('exists', `${name} is there again`);
    try { fs.mkdirSync(path.dirname(abs), { recursive: true }); move(path.join(this.trash, token), abs); } catch (e) { throw refuse(name, 'be put back', e); }
    this.aside.delete(token);
  }

  private async repoRoot(root: string): Promise<string> {
    if (!(await isTop(root))) throw new WorkspaceError('no_repo', `${root} is not a git working tree`);
    return root;
  }

  // one status per root and base runs at a time, and the calls made during it share the run after it:
  // a burst of changes on a loaded machine never stacks diffs that each run into the timeout
  private queued = new Map<string, Promise<Status>>();
  private running = new Map<string, Promise<Status>>();

  async status(id: string, base: DiffBase): Promise<Status> {
    const top = inside(this.rootOf(id), '');
    const key = `${base}\0${top}`;
    const queued = this.queued.get(key);
    if (queued) return queued;
    const run: Promise<Status> = (this.running.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      this.queued.delete(key);
      this.running.set(key, run);
      const root = await this.repoRoot(top);
      const [branch, files] = await Promise.all([branchOf(root), changedFiles(root, await baseRef(root, base))]);
      return { branch, files };
    }).finally(() => { if (this.running.get(key) === run) this.running.delete(key); });
    this.queued.set(key, run);
    return run;
  }

  async file(id: string, rel: string, base: DiffBase, from?: string): Promise<{ before?: string; after?: string; binary?: true }> {
    const root = await this.repoRoot(inside(this.rootOf(id), ''));
    const abs = this.at(id, rel);
    if (from) this.at(id, from);
    const ref = await baseRef(root, base);
    const was = from ?? rel;
    const st = statOf(rel, abs);
    // sizes first: neither side is read into memory only to be refused
    const sizes = [await sizeAt(root, ref, was), st?.isFile() ? st.size : undefined];
    if (sizes.some((n) => n !== undefined && n > MAX_FILE)) throw new WorkspaceError('too_large', `${rel} is over 2 MB`);
    const before = sizes[0] === undefined ? undefined : await fileAt(root, ref, was);
    let after: Buffer | undefined;
    try { after = st?.isFile() ? fs.readFileSync(abs) : undefined; } catch (e) { throw refuse(rel, 'be read', e); }
    if ([before, after].some((side) => side && isBinary(side))) return { binary: true };
    return { ...(before && { before: before.toString('utf8') }), ...(after && { after: after.toString('utf8') }) };
  }

  private watches = new Map<string, Watch>();

  watch(id: string, viewer: Viewer): void {
    // ~/.claude holds every session's transcript: a recursive watch there never rests
    if (id.startsWith('r:')) throw new WorkspaceError('invalid', 'a resource root is not watched');
    let w = this.watches.get(id);
    if (!w) {
      w = { root: '', viewers: new Set(), touched: new Set() };
      this.watches.set(id, w);
      this.startWatch(id, w);
    }
    w.viewers.add(viewer);
  }

  /** After the fleet changed: a watch follows its robot to a new root, and ends with a robot that is gone. */
  retarget(): void {
    for (const [id, w] of [...this.watches]) {
      let root: string | undefined;
      try { root = this.rootOf(id); } catch { /* the robot is gone */ }
      if (root === undefined) { this.stopWatch(id); continue; }
      if (root === w.root) continue;
      this.parkWatch(w);
      this.startWatch(id, w);
      if (!w.watcher) continue;
      for (const v of w.viewers) v.send(changed(id));
    }
  }

  private startWatch(id: string, w: Watch): void {
    let root = '';
    try {
      root = this.rootOf(id);
      const top = inside(root, '');
      // outside git nothing quiets what churns below, ~/.claude's transcripts above all, so only the top is watched
      w.deep = fs.existsSync(path.join(top, '.git'));
      const watcher = fs.watch(top, { recursive: w.deep }, (_ev, file) => {
        if (w.watcher === watcher) this.touch(id, file);
      });
      w.watcher = watcher;
      w.root = root;
      watcher.on('error', (e) => {
        if (w.watcher !== watcher) return;
        this.log.error(`watch ${root}: ${String(e)}`); this.parkWatch(w);
      });
    } catch (e) {
      this.log.error(`watch ${root || id}: ${String(e)}`);
      this.parkWatch(w);
    }
  }

  // a watch whose root it cannot reach keeps its viewers and waits, root '', for the next retarget to try again
  private parkWatch(w: Watch): void {
    clearTimeout(w.timer);
    w.timer = undefined;
    w.touched.clear();
    w.watcher?.close();
    w.watcher = undefined;
    w.root = '';
  }

  unwatch(id: string, viewer: Viewer): void {
    const w = this.watches.get(id);
    if (!w) return;
    w.viewers.delete(viewer);
    if (w.viewers.size === 0) this.stopWatch(id);
  }

  unwatchAll(viewer: Viewer): void {
    for (const id of [...this.watches.keys()]) this.unwatch(id, viewer);
  }

  close(): void {
    for (const id of [...this.watches.keys()]) this.stopWatch(id);
  }

  // one event per burst: the first change starts the clock, everything within it rides along.
  // .git churns with every git command; only its reflog says the history moved, and its index that something was staged
  private touch(id: string, file: string | null): void {
    const w = this.watches.get(id);
    if (!w) return;
    // a git init or a removed .git changes how deep the watch goes, and whether Changes has a repository
    if (file === '.git' && w.deep !== fs.existsSync(path.join(w.root, '.git'))) { this.parkWatch(w); this.startWatch(id, w); file = null; }
    const inGit = file !== null && (file === '.git' || file.startsWith(`.git${path.sep}`));
    if (inGit && file !== REFLOG && file !== INDEX) return;
    w.touched.add(inGit || file === null ? '' : file);
    w.timer ??= setTimeout(() => { void this.flush(id, w); }, DEBOUNCE_MS);
  }

  // a burst of nothing but ignored paths (node_modules, build output) is no news
  private async flush(id: string, w: Watch): Promise<void> {
    w.timer = undefined;
    const root = w.root;
    const watcher = w.watcher;
    const touched = [...w.touched];
    w.touched.clear();
    const counts = touched.includes('');
    // a git that cannot run ignores nothing
    const ignored = counts ? 0 : (await ignoredNames(root, touched).catch(() => new Set<string>())).size;
    if (!counts && ignored === touched.length) return;
    if (this.watches.get(id) !== w || w.watcher !== watcher) return;
    for (const v of w.viewers) v.send(changed(id));
  }

  private stopWatch(id: string): void {
    const w = this.watches.get(id);
    if (!w) return;
    clearTimeout(w.timer);
    w.watcher?.close();
    this.watches.delete(id);
  }
}
