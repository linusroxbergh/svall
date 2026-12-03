import fs from 'node:fs';
import { writeDurable } from '../durable.js';

/** USD per token: input, 5-minute cache write, 1-hour cache write, cache read, output. */
export type Rates = [number, number, number, number, number];
/** A model's rates, the dearer rates a request pays once its input passes `above` tokens, and the multipliers for fast
 *  mode and US-only inference. */
export type ModelPrice = { rates: Rates; tiers?: { above: number; rates: Rates }[]; fast?: number; us?: number };
export type Prices = Record<string, ModelPrice>;
export type FetchPrices = () => Promise<Prices | undefined>;

// LiteLLM's public list, which ccusage also prices Claude Code with
const PRICES_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const FRESH_MS = 24 * 3_600_000;
const TIMEOUT_MS = 15_000;
const RETRY_MS = 3_600_000;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

function ratesOf(e: Record<string, unknown>, suffix: string): Rates | undefined {
  const input = num(e[`input_cost_per_token${suffix}`]);
  const output = num(e[`output_cost_per_token${suffix}`]);
  if (input === undefined || output === undefined) return undefined;
  const write5m = num(e[`cache_creation_input_token_cost${suffix}`]) ?? input * 1.25;
  const write1h = num(e[`cache_creation_input_token_cost_above_1hr${suffix}`]) ?? input * 2;
  return [input, write5m, write1h, num(e[`cache_read_input_token_cost${suffix}`]) ?? input * 0.1, output];
}

/** The Anthropic models of LiteLLM's list, by the name Claude Code writes in its transcripts. */
export function parsePrices(raw: unknown): Prices {
  const out: Prices = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [name, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!name.startsWith('claude-') || !entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    if (e.litellm_provider !== 'anthropic') continue;
    const rates = ratesOf(e, '');
    if (!rates) continue;
    const tiers = Object.keys(e).flatMap((k) => {
      const m = /^input_cost_per_token_above_(\d+)k_tokens$/.exec(k);
      const tier = m && ratesOf(e, `_above_${m[1]}k_tokens`);
      return tier ? [{ above: Number(m[1]) * 1000, rates: tier }] : [];
    }).sort((a, b) => a.above - b.above);
    const extra = (e.provider_specific_entry ?? {}) as Record<string, unknown>;
    const fast = num(extra.fast), us = num(extra.us);
    out[name] = { rates, ...(tiers.length ? { tiers } : {}), ...(fast ? { fast } : {}), ...(us ? { us } : {}) };
  }
  return out;
}

/** The price list held in `file`, fetched again once a day. A stale copy answers at once while the fetch runs, and a
 *  fetch that fails keeps it and waits an hour to try again; with no copy, the first fetch is waited on and a failed one
 *  answers no prices. */
export function pricesFetcher(o: { file: string; url?: string; now?: () => number; fetch?: typeof fetch }): FetchPrices {
  const now = o.now ?? Date.now;
  const get = o.fetch ?? fetch;
  let held: { at: number; prices: Prices } | undefined;
  let pending: Promise<Prices | undefined> | undefined;
  let failed = -Infinity;
  const read = (): typeof held => {
    try {
      const j = JSON.parse(fs.readFileSync(o.file, 'utf8')) as { at?: unknown; prices?: unknown };
      return typeof j.at === 'number' && j.prices && typeof j.prices === 'object' ? { at: j.at, prices: j.prices as Prices } : undefined;
    } catch { return undefined; }
  };
  const refresh = async (): Promise<Prices | undefined> => {
    try {
      const res = await get(o.url ?? PRICES_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const prices = parsePrices(await res.json());
      if (!Object.keys(prices).length) throw new Error('no Claude prices in the list');
      held = { at: now(), prices };
      try { writeDurable(o.file, held); } catch { /* held in memory until the next day's fetch */ }
    } catch { failed = now(); }
    return held?.prices;
  };
  return () => {
    held ??= read();
    const age = held ? now() - held.at : Infinity;
    if (held && age >= 0 && age < FRESH_MS) return Promise.resolve(held.prices);
    if (!pending && now() - failed >= RETRY_MS) pending = refresh().finally(() => { pending = undefined; });
    return held || !pending ? Promise.resolve(held?.prices) : pending;
  };
}

/** The price `model` goes by: its own, else that of its name without a trailing date. */
export function priceOf(prices: Prices, model: string): ModelPrice | undefined {
  return prices[model] ?? prices[model.replace(/-\d{8}$/, '')];
}
