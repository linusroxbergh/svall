import { existsSync } from 'node:fs';
import { ApiError, type Agent, type ParsedParams, type Result } from '@svall/protocol';
import { MAX_PROMPT } from '../hooks/receiver.js';
import { Invalid } from '../errors.js';
import { compare, digest, snapshot, stale, type Cut } from './reverse-jsonl.js';
import { clean, expandTask, input, recordEvents, type Entry } from './transcript-events.js';
import { carries } from './turns.js';

type Request = ParsedParams<'robot.transcript'>;
type Reply = Result<'robot.transcript'>;
type Page = Extract<Reply, { start: string }>;
type Source = Awaited<ReturnType<typeof snapshot>>;
type Found = { text: string; meta: NonNullable<Page['latestUserMeta']> };
type Item = { entry: Entry; at?: string; byte: number; block: number; last: boolean };
type Session = Pick<Agent, 'kind' | 'sessionId' | 'lastPrompt' | 'transcriptPath'>;

const length = (s: string) => Array.from(s).length;
function preview(s: string, n: number): string {
  if (s.length <= n || (s.length <= n * 2 && length(s) <= n)) return s;
  const head = Math.floor(n / 2);
  const tail = n - head - 1;
  return Array.from(s.slice(0, head * 2)).slice(0, head).join('') + '…' +
    (tail ? Array.from(s.slice(-tail * 2)).slice(-tail).join('') : '');
}

async function* items(source: Source, a: Session, end: number, stop: number, messages: boolean, warnings: Set<string>) {
  // Pair adjacent dual-format Codex messages in forward order. A run of
  // old/new/old/new represents two submissions, even across an append cut.
  const run: Item[] = [];
  function* flush() {
    for (let i = run.length % 2 ? 0 : 1; i < run.length; i += 2) yield run[i];
    run.length = 0;
  }
  if (end <= stop) return;
  for await (const { byte, line } of source.records(end, a.kind === 'codex' ? 0 : stop)) {
    if (byte <= stop && !run.length) break;
    let row;
    try { row = recordEvents(a.kind, line, messages); }
    catch {
      yield* flush();
      if (byte <= stop) break;
      warnings.add('malformed_record');
      continue;
    }
    for (let block = row.entries.length - 1; block >= 0; block--) {
      const entry = row.entries[block];
      // This session is a read-local copy. A landed machine prompt must
      // never be offered as provisional human input by latest().
      if (entry.role === 'NOTICE' && a.lastPrompt && row.promptId === a.lastPrompt.id &&
          carries(entry.body, a.lastPrompt.text)) a.lastPrompt = undefined;
      const item = { entry, at: row.at, byte, block, last: block === row.entries.length - 1 };
      const prev = run.at(-1)?.entry;
      if (prev && (entry.legacy === undefined || entry.legacy === prev.legacy ||
          entry.role !== prev.role || entry.body !== prev.body)) yield* flush();
      if (byte <= stop && !run.length) return;
      if (entry.legacy !== undefined) {
        if (run.length) entry.body = run[0].entry.body;
        run.push(item);
      } else yield item;
    }
  }
  yield* flush();
}

// tools whose path is a folder to look in
const SEARCHES = /^(?:grep|glob|ls|list)\b/i;

// A hook can beat the log. Compare the original prompt before expanding launch files or redacting its text.
async function latest(a: Session, p: Request, tasks: string, logged: Item | undefined, gap: boolean): Promise<Found> {
  const hook = a.lastPrompt;
  const landed = logged && hook && carries(logged.entry.body, hook.text);
  const useHook = hook && !landed && input(hook.text).role === 'USER' &&
    (!logged?.at || hook.at >= Date.parse(logged.at));
  const at = useHook ? new Date(hook.at).toISOString() : logged?.at;
  const raw = useHook ? hook.text : logged?.entry.body;
  if (!raw || (gap && !useHook)) return { text: '', meta: { source: gap ? 'unknown' : 'none' } };
  const expanded = await expandTask(raw, tasks, p.id);
  if (expanded === undefined) return { text: '', meta: { source: 'unknown' } };
  const body = clean(expanded);
  const text = preview(body, p.view === 'last-user' ? p.chars : 5000);
  const truncated = text !== body || (useHook && raw.length >= MAX_PROMPT);
  return { text, meta: { source: useHook ? 'hook' : 'log', at, ...(truncated && { truncated: true as const }) } };
}

function offset(cut: Cut, body: string, detail: string, warnings: Set<string>, fallback: number) {
  const split = cut.split;
  if (!split) return fallback;
  if (split.body !== digest(body)) {
    if (split.detail === detail) throw stale();
    warnings.add('boundary_expanded');
    return fallback;
  }
  if (split.offset >= body.length) throw stale();
  return split.offset;
}

// Offsets are into the sanitized body, never the timestamp or repeated continuation header.
// Slice at most 2 UTF-16 units per requested code point, even for a multi-megabyte result.
function fit(body: string, role: string, at: string, n: number, continued: boolean) {
  if (n <= 0) return { text: '', skipped: body.length, fragment: true };
  const header = '[' + at + '] ' + role + ': ';
  const whole = header + body + (continued ? ' …' : '') + '\n';
  if (whole.length <= 2 * n && length(whole) <= n) return { text: whole, skipped: 0, fragment: continued };
  const prefix = header + '… ';
  const room = n - length(prefix) - 1;
  const count = room > 0 ? room : n;
  const tail = Array.from(body.slice(-count * 2)).slice(-count).join('');
  return { text: room > 0 ? prefix + tail + '\n' : tail, skipped: body.length - tail.length, fragment: true };
}

async function read(source: Source, a: Session, tasks: string, p: Request): Promise<Reply> {
  const page = p.view === 'page' ? p : undefined;
  const high: Cut = page?.before ? await source.decode(page.before) : { byte: source.size };
  const low: Cut = page?.after ? await source.decode(page.after) : { byte: 0 };
  if (compare(low, high) > 0) throw new Invalid('after must precede before');
  const warnings = new Set<string>();
  if (!a.transcriptPath) warnings.add('no_transcript');
  const wantUser = !page || page.includeLatestUser;
  let user: Found | undefined;
  let start: Cut | undefined;
  let fragment: Page['fragment'];
  const lines: string[] = [];
  let remaining = p.chars;
  const detail = page?.detail ?? 'messages';
  const archive: Page['archive'] = page?.archive ? { entries: [], files: [] } : undefined;
  const stop = wantUser ? 0 : low.block === undefined ? low.byte : low.byte - 1;
  for await (const item of items(source, a, wantUser ? source.size : high.byte, stop, !archive && detail === 'messages', warnings)) {
    const { byte, block, entry: e, at } = item;
    const found = wantUser && !user && e.role === 'USER';
    if (found) user = await latest(a, p, tasks, item, warnings.has('malformed_record'));
    if (!page || start || byte < low.byte || (byte === low.byte && block < (low.block ?? Infinity))) {
      if (!wantUser || user) break;
      continue;
    }
    if (byte > high.byte || (byte === high.byte && block > (high.block ?? Infinity))) continue;
    const upper = byte === high.byte && block === high.block;
    const lower = byte === low.byte && block === low.block;
    if (upper && !high.split) continue;
    const tool = e.role === 'TOOL' || e.role === 'RESULT';
    if (archive && e.role === 'TOOL' && !SEARCHES.test(e.label ?? '') && archive.files.length < 128) {
      // Only explicit path arguments and patch headers. Never follow a path supplied by a transcript.
      for (const m of e.body.matchAll(/"(?:file_path|filePath|notebook_path|path)"\s*:\s*"([^"\n]{1,1024})"|\*\*\* (?:Add|Update|Delete) File: ([^\n\\]{1,1024})/g)) {
        const file = clean(m[1] ?? m[2]).trim();
        if (file && !archive.files.includes(file)) archive.files.push(file);
        if (archive.files.length === 128) break;
      }
    }
    if ((tool && detail === 'messages') || (e.role === 'NOTICE' && detail !== 'full')) continue;
    // The previous complete entry belongs entirely to the next page. Avoid
    // sanitizing a large result twice when this page is already full.
    if (lines.length && remaining === 0 && !lower) {
      start = item.last ? { byte } : { byte, block: block + 1 };
      if (!wantUser || user) break;
      continue;
    }
    const expanded = e.role === 'USER' ? await expandTask(e.body, tasks, p.id) : e.body;
    let body = clean(expanded ?? '[launch task unavailable]');
    if (tool && detail === 'tools') body = preview(body, e.role === 'TOOL' ? 500 : 240);
    if (e.clipped) body += ' [source clipped]';
    if (!archive) body = body.replaceAll('\n', '\n  ');
    if (!body) body = '(empty)';
    const from = lower ? offset(low, body, detail, warnings, 0) : 0;
    const to = upper ? offset(high, body, detail, warnings, body.length) : body.length;
    if (from >= to) continue;
    const role = e.role + (e.label ? ' ' + preview(clean(e.label).replace(/\s+/g, ' '), 120) : '');
    const time = at ?? 'time unknown';
    const part = fit(body.slice(from, to), role, time, remaining, from > 0 || to < body.length);
    if (lines.length && part.fragment) {
      start = item.last ? { byte } : { byte, block: block + 1 };
    } else {
      if (expanded === undefined) warnings.add('task_unavailable');
      if (e.clipped) warnings.add('source_clipped');
      if (part.fragment) {
        fragment = { role, at: time };
        warnings.add('fragment');
      }
      if (part.skipped) start = { byte, block, split: { offset: from + part.skipped, detail, body: digest(body) } };
      if (found && user?.meta.source === 'log' && !part.fragment && !user.meta.truncated) user.meta.inPage = true;
      if (archive && (e.role === 'USER' || e.role === 'ROBOT' || e.role === 'AGENT')) {
        archive.entries.push({ role: e.role, at: time, text: body.slice(from + part.skipped, to), ...(p.term && { second: true }) });
      }
      lines.push(part.text);
      remaining -= length(part.text);
    }
    if (start && (!wantUser || user)) break;
  }
  if (wantUser && !user) user = await latest(a, p, tasks, undefined, warnings.has('malformed_record') || !a.transcriptPath);
  if (!page && user) return { text: user.text, latestUserMeta: user.meta };
  if (user?.meta.source === 'hook') warnings.add('pending_input');
  const first = await source.token(start ?? low);
  return {
    ...(archive && { archive }),
    text: archive ? '' : lines.reverse().join(''), start: first, end: await source.token(high), before: start ? first : null,
    ...(user && { latestUser: user.text || null, latestUserMeta: user.meta }),
    ...(fragment && { fragment }), ...(warnings.size && { partial: true as const, warnings: [...warnings] }),
  };
}

// Share a small scan budget across simultaneous fleet reads. A disconnected caller
// and a worker whose home stopped waiting must both release their file handles.
let active = 0;
const queue: (() => void)[] = [];
export async function readTranscriptPage(a: Session, tasks: string, p: Request, signal?: AbortSignal): Promise<Reply> {
  const timeout = AbortSignal.timeout(20_000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (active >= 4) {
    if (queue.length >= 64) throw new ApiError('busy', 'too many transcript reads');
    await new Promise<void>(resolve => queue.push(resolve));
  } else active++;
  try {
    stop.throwIfAborted();
    // an agent never prompted in the second terminal has written no transcript
    if (p.view === 'page' && p.archive && p.term && a.transcriptPath && !existsSync(a.transcriptPath)) a = { ...a, transcriptPath: undefined };
    const source = await snapshot(a.transcriptPath, JSON.stringify([p.id, p.term, a.kind, a.sessionId]), stop);
    try { return await read(source, { ...a }, tasks, p); }
    finally { await source.close(); }
  } catch (e) {
    if (stop.aborted) throw new ApiError('timeout', 'transcript read cancelled or timed out');
    if (e instanceof ApiError || e instanceof Invalid) throw e;
    throw new ApiError('unavailable', 'could not read the transcript on its machine');
  } finally {
    const next = queue.shift();
    if (next) next();
    else active--;
  }
}
