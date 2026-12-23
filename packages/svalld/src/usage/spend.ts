import fs from 'node:fs';
import path from 'node:path';
import type { SpendPeriod, SpendSnapshot, SpendSpan } from '@svall/protocol';
import { priceOf, type FetchPrices, type ModelPrice, type Prices } from './prices.js';

export type FetchSpend = (span?: SpendSpan) => Promise<SpendSnapshot>;

// one API request: when, on which model, its tokens in the order Rates prices them, and how it was served
type Request = { at: number; model: string; tokens: [input: number, write5m: number, write1h: number, cacheRead: number, output: number]; fast: boolean; us: boolean };
// a transcript read up to offset, the end of its last whole line
type Scanned = { ino: number; size: number; mtimeMs: number; offset: number; fingerprint: Buffer; nextId: number; requests: Map<string, Request> };

const CHUNK = 4 * 1024 * 1024;
const FINGERPRINT_BYTES = 512;
// a login seldom changes plan, and an open panel asks for spend every minute
const PLAN_MS = 15 * 60_000;
const STAMP = '"timestamp":"';

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** Local midnight `days` days before the day `t` falls on. */
export const midnight = (t: number, days = 0): number => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d.getTime();
};

/** The span this machine's clock gives. */
export const localSpan = (t: number): SpendSpan => ({ today: midnight(t), week: midnight(t, 6) });

// every content block of a reply is a line of its own carrying the reply's usage, so a request is keyed by its ids
function readLines(file: string, text: string, since: number, s: Scanned): void {
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
    // the timestamp comes after the message, so a line older than the span is passed over without parsing it
    const at = line.lastIndexOf(STAMP);
    if (at === -1 || !(Date.parse(line.slice(at + STAMP.length, line.indexOf('"', at + STAMP.length))) >= since)) continue;
    let e: { type?: unknown; timestamp?: unknown; requestId?: unknown; message?: { id?: unknown; model?: unknown; usage?: Record<string, unknown> } };
    try { e = JSON.parse(line); } catch { continue; }
    const m = e.message, u = m?.usage;
    const when = Date.parse(String(e.timestamp));
    if (e.type !== 'assistant' || !u || typeof m?.model !== 'string' || m.model === '<synthetic>' || !(when >= since)) continue;
    const cache = (u.cache_creation ?? {}) as Record<string, unknown>;
    const write1h = count(cache.ephemeral_1h_input_tokens);
    const write5m = cache.ephemeral_5m_input_tokens === undefined ? Math.max(0, count(u.cache_creation_input_tokens) - write1h) : count(cache.ephemeral_5m_input_tokens);
    // a line without a message id has nothing to match a copy by, so it counts on its own
    s.requests.set(typeof m.id === 'string' ? `${m.id}:${String(e.requestId)}` : `${file}#${s.nextId++}`, {
      at: when, model: m.model,
      tokens: [count(u.input_tokens), write5m, write1h, count(u.cache_read_input_tokens), count(u.output_tokens)],
      fast: u.speed === 'fast', us: u.inference_geo === 'us',
    });
  }
}

async function fingerprint(fh: fs.promises.FileHandle, offset: number): Promise<Buffer> {
  const buf = Buffer.alloc(Math.min(FINGERPRINT_BYTES, offset));
  const { bytesRead } = await fh.read(buf, 0, buf.length, offset - buf.length);
  return buf.subarray(0, bytesRead);
}

// read in chunks, each split at its last newline, so a long transcript never sits whole in memory
async function scanFile(file: string, s: Scanned, size: number, since: number): Promise<void> {
  const fh = await fs.promises.open(file, 'r');
  try {
    if (s.offset && !(await fingerprint(fh, s.offset)).equals(s.fingerprint)) {
      s.offset = 0;
      s.requests.clear();
      s.nextId = 0;
    }
    const buf = Buffer.allocUnsafe(CHUNK);
    let pos = s.offset, carry = Buffer.alloc(0);
    while (pos < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const last = data.lastIndexOf(10);
      if (last !== -1) readLines(file, data.subarray(0, last + 1).toString('utf8'), since, s);
      carry = Buffer.from(data.subarray(last + 1));
    }
    s.offset = pos - carry.length;
    s.fingerprint = await fingerprint(fh, s.offset);
  } finally {
    await fh.close();
  }
}

function costOf(p: ModelPrice, r: Request): number {
  const input = r.tokens[0] + r.tokens[1] + r.tokens[2] + r.tokens[3];
  const rates = p.tiers?.filter((t) => input > t.above).at(-1)?.rates ?? p.rates;
  const times = (r.fast ? p.fast ?? 1 : 1) * (r.us ? p.us ?? 1 : 1);
  return times * r.tokens.reduce((sum, n, i) => sum + n * rates[i], 0);
}

const period = (): SpendPeriod & { missing: Set<string> } =>
  ({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, unpriced: [], missing: new Set() });
const out = ({ missing, ...p }: ReturnType<typeof period>): SpendPeriod => ({ ...p, unpriced: [...missing].sort() });

/** Claude Code's tokens over a span, today's and the week's, from every transcript under `projects`, priced by the list
 *  `prices` gives, or none while `plan` says the login is on a subscription. A transcript is read once, then only what is added to it. */
export function spendReader(o: { projects: string; prices: FetchPrices; plan?: () => Promise<boolean>; now?: () => number }): FetchSpend {
  const now = o.now ?? Date.now;
  const scanned = new Map<string, Scanned>();
  let pending: Promise<{ requests: Map<string, Request>; list: Prices | undefined }> | undefined;
  let plan: { at: number; on: boolean } | undefined;

  // a plan that could not be read stands as last read, and a login never read is counted
  const onPlan = async (): Promise<boolean> => {
    if (!o.plan) return false;
    const t = now(), age = plan ? t - plan.at : Infinity;
    if (plan && age >= 0 && age < PLAN_MS) return plan.on;
    plan = { at: t, on: await o.plan().catch(() => plan?.on ?? false) };
    return plan.on;
  };

  const scan = async () => {
    // two days before this machine's week, so the span of a home in any other timezone falls inside it
    const since = midnight(now(), 8);
    const prices = o.prices();
    let names: string[];
    try { names = (await fs.promises.readdir(o.projects, { recursive: true })).filter((n) => n.endsWith('.jsonl')); } catch { names = []; }
    const files = new Set(names.map((n) => path.join(o.projects, n)));
    for (const f of scanned.keys()) if (!files.has(f)) scanned.delete(f);
    for (const file of files) {
      let st: fs.Stats;
      // a session can remove its transcript while this reads
      try { st = await fs.promises.stat(file); } catch { scanned.delete(file); continue; }
      if (st.mtimeMs < since) { scanned.delete(file); continue; }
      let s = scanned.get(file);
      if (s) for (const [k, r] of s.requests) if (r.at < since) s.requests.delete(k);
      if (s && s.ino === st.ino && s.size === st.size && s.mtimeMs === st.mtimeMs) continue;
      if (!s || s.ino !== st.ino || st.size <= s.size) s = { ino: st.ino, size: 0, mtimeMs: 0, offset: 0, fingerprint: Buffer.alloc(0), nextId: 0, requests: new Map() };
      try { await scanFile(file, s, st.size, since); } catch { scanned.delete(file); continue; }
      s.size = st.size;
      s.mtimeMs = st.mtimeMs;
      scanned.set(file, s);
    }
    // a request copied into a second transcript, as by a fork, counts once
    const requests = new Map<string, Request>();
    for (const s of scanned.values()) for (const [k, r] of s.requests) requests.set(k, r);
    return { requests, list: await prices };
  };

  return async ({ today, week } = localSpan(now())) => {
    if (await onPlan()) return { today: out(period()), week: out(period()), priced: true, plan: true };
    pending ??= scan().finally(() => { pending = undefined; });
    const { requests, list } = await pending;
    const spans = { today: period(), week: period() };
    for (const r of requests.values()) {
      if (r.at < week) continue;
      for (const span of r.at >= today ? [spans.today, spans.week] : [spans.week]) {
        span.tokens.input += r.tokens[0];
        span.tokens.cacheWrite += r.tokens[1] + r.tokens[2];
        span.tokens.cacheRead += r.tokens[3];
        span.tokens.output += r.tokens[4];
        const price = list && priceOf(list, r.model);
        if (price) span.costUsd += costOf(price, r);
        else span.missing.add(r.model);
      }
    }
    return { today: out(spans.today), week: out(spans.week), priced: list !== undefined };
  };
}
