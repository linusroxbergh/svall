import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpendSnapshot } from '@svall/protocol';
import { dispatch, type Ctx } from '../src/api/methods.js';
import { mergeSpend } from '../src/usage/merge.js';
import { parsePrices, pricesFetcher, priceOf, type Prices } from '../src/usage/prices.js';
import { midnight, spendReader } from '../src/usage/spend.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svall-spend-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

// an excerpt of LiteLLM's list: an Anthropic model with a long-context tier and fast and US multipliers, a dated
// alias, one with no cache prices, and entries that are not Anthropic's
const LIST = {
  'claude-opus-5-5': {
    litellm_provider: 'anthropic', input_cost_per_token: 4e-6, output_cost_per_token: 2e-5, cache_creation_input_token_cost: 5e-6,
    cache_creation_input_token_cost_above_1hr: 8e-6, cache_read_input_token_cost: 2e-7, provider_specific_entry: { us: 1.1, fast: 2 },
  },
  'claude-haiku-5-5': {
    litellm_provider: 'anthropic', input_cost_per_token: 1e-7, output_cost_per_token: 5e-7, cache_creation_input_token_cost: 1.25e-7,
    cache_creation_input_token_cost_above_1hr: 2e-7, cache_read_input_token_cost: 1e-8,
    input_cost_per_token_above_100k_tokens: 5e-7, output_cost_per_token_above_100k_tokens: 2.5e-6,
    cache_creation_input_token_cost_above_100k_tokens: 6.25e-7, cache_creation_input_token_cost_above_1hr_above_100k_tokens: 1e-6,
    cache_read_input_token_cost_above_100k_tokens: 5e-8, input_cost_per_token_above_100k_tokens_batches: 2.5e-7,
  },
  'claude-sonnet-9': { litellm_provider: 'anthropic', input_cost_per_token: 1e-6, output_cost_per_token: 5e-6 },
  'claude-opus-5-5-bedrock': { litellm_provider: 'bedrock', input_cost_per_token: 9, output_cost_per_token: 9 },
  'gpt-6': { litellm_provider: 'openai', input_cost_per_token: 1, output_cost_per_token: 1 },
  sample_spec: { input_cost_per_token: 0 },
};
const prices = parsePrices(LIST);

describe('parsePrices', () => {
  it('keeps the Anthropic models, with their tiers and multipliers', () => {
    expect(Object.keys(prices).sort()).toEqual(['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-9']);
    expect(prices['claude-opus-5-5']).toEqual({ rates: [4e-6, 5e-6, 8e-6, 2e-7, 2e-5], fast: 2, us: 1.1 });
    expect(prices['claude-haiku-5-5'].tiers).toEqual([{ above: 100_000, rates: [5e-7, 6.25e-7, 1e-6, 5e-8, 2.5e-6] }]);
    // a model the list gives no cache prices takes Anthropic's usual multiples of its input price
    expect(prices['claude-sonnet-9'].rates).toEqual([1e-6, 1.25e-6, 2e-6, 1e-7, 5e-6].map((r) => expect.closeTo(r, 15)));
  });
  it('reads nothing out of what is no price list', () => {
    expect(parsePrices(null)).toEqual({});
    expect(parsePrices({ 'claude-x': { litellm_provider: 'anthropic' } })).toEqual({});
  });
  it('prices a dated name by its undated one', () => {
    expect(priceOf(prices, 'claude-opus-5-5-20261101')).toBe(prices['claude-opus-5-5']);
    expect(priceOf(prices, 'claude-opus-9')).toBeUndefined();
  });
});

describe('pricesFetcher', () => {
  const ok = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body)));
  const file = () => path.join(dir, 'prices.json');

  it('fetches once a day, holding the list on disk for the next start', async () => {
    let t = 1_000_000;
    const fetch = ok(LIST);
    const get = pricesFetcher({ file: file(), now: () => t, fetch });
    expect(Object.keys((await get())!)).toContain('claude-opus-5-5');
    await get();
    expect(fetch).toHaveBeenCalledTimes(1);
    const again = vi.fn();
    expect(await pricesFetcher({ file: file(), now: () => t, fetch: again })()).toEqual(prices);
    expect(again).not.toHaveBeenCalled();
    t += 25 * 3_600_000;
    await get();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('answers a stale list at once while it fetches, and keeps it when the fetch fails', async () => {
    fs.writeFileSync(file(), JSON.stringify({ at: 0, prices }));
    let fail!: (e: Error) => void;
    const fetch = vi.fn(() => new Promise<Response>((_, reject) => { fail = reject; }));
    const get = pricesFetcher({ file: file(), now: () => 30 * 3_600_000, fetch });
    expect(await get()).toEqual(prices);
    fail(new Error('offline'));
    expect(await get()).toEqual(prices);
  });

  it('waits an hour after a failed fetch before it tries again', async () => {
    let t = 0;
    const fetch = vi.fn(async () => new Response('nope', { status: 503 }));
    const get = pricesFetcher({ file: file(), now: () => t, fetch });
    expect(await get()).toBeUndefined();
    expect(await get()).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    t += 3_600_000;
    await get();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('answers no prices with no list held and none fetched', async () => {
    expect(await pricesFetcher({ file: file(), fetch: vi.fn(async () => new Response('nope', { status: 503 })) })()).toBeUndefined();
    expect(await pricesFetcher({ file: file(), fetch: ok({ 'gpt-6': LIST['gpt-6'] }) })()).toBeUndefined();
  });
});

describe('spendReader', () => {
  // noon on a Wednesday, local time
  const NOW = new Date(2026, 11, 2, 12).getTime();
  const at = (daysAgo: number, hour = 10) => new Date(midnight(NOW, daysAgo) + hour * 3_600_000).toISOString();
  type Usage = { input?: number; w5?: number; w1?: number; read?: number; output?: number; speed?: string; geo?: string; creation?: number };
  // one content block of a reply, as Claude Code writes each into the transcript
  const reply = (id: string, when: string, model: string, u: Usage): string => JSON.stringify({
    type: 'assistant', requestId: `req_${id}`,
    message: {
      id: `msg_${id}`, model, content: [{ type: 'text', text: '"timestamp":"1999-01-01T00:00:00Z"' }],
      usage: {
        input_tokens: u.input ?? 0, output_tokens: u.output ?? 0, cache_read_input_tokens: u.read ?? 0,
        cache_creation_input_tokens: u.creation ?? (u.w5 ?? 0) + (u.w1 ?? 0),
        ...(u.creation === undefined && { cache_creation: { ephemeral_5m_input_tokens: u.w5 ?? 0, ephemeral_1h_input_tokens: u.w1 ?? 0 } }),
        ...(u.speed && { speed: u.speed }), ...(u.geo && { inference_geo: u.geo }),
      },
    },
    timestamp: when,
  }) + '\n';
  const write = (rel: string, text: string, mtime = NOW) => {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, text);
    fs.utimesSync(f, mtime / 1000, mtime / 1000);
    return f;
  };
  const reader = (list: Prices | undefined) => spendReader({ projects: dir, prices: async () => list, now: () => NOW });
  const close = (n: number) => expect.closeTo(n, 9);

  it('counts each request once, today and over the seven days to it, and prices it by its model', async () => {
    write('-r/s1.jsonl', [
      reply('a', at(0), 'claude-opus-5-5', { input: 10, w5: 100, w1: 1000, read: 10_000, output: 50 }),
      // the same reply's second content block
      reply('a', at(0), 'claude-opus-5-5', { input: 10, w5: 100, w1: 1000, read: 10_000, output: 50 }),
      reply('b', at(6, 1), 'claude-opus-5-5', { output: 1000 }),
      // before the seven days, and Claude Code's own stand-in replies
      reply('c', at(7, 23), 'claude-opus-5-5', { output: 1_000_000 }),
      reply('d', at(0), '<synthetic>', { output: 1_000_000 }),
      JSON.stringify({ type: 'user', message: { content: 'hi' }, timestamp: at(0) }),
      'not json',
    ].join('') + '\n');
    // a subagent's transcript, and a fork that copied reply a
    write('-r/s1/subagents/agent-1.jsonl', reply('e', at(2), 'claude-opus-5-5-20261101', { input: 5 }));
    write('-r/s2.jsonl', reply('a', at(0), 'claude-opus-5-5', { input: 10, w5: 100, w1: 1000, read: 10_000, output: 50 }));
    const a = 10 * 4e-6 + 100 * 5e-6 + 1000 * 8e-6 + 10_000 * 2e-7 + 50 * 2e-5;
    const s = await reader(prices)();
    expect(s.today).toEqual({ tokens: { input: 10, output: 50, cacheRead: 10_000, cacheWrite: 1100 }, costUsd: close(a), unpriced: [] });
    expect(s.week).toEqual({ tokens: { input: 15, output: 1050, cacheRead: 10_000, cacheWrite: 1100 }, costUsd: close(a + 1000 * 2e-5 + 5 * 4e-6), unpriced: [] });
    expect(s.priced).toBe(true);
  });

  it('prices fast mode, US-only inference and a long-context request at their own rates', async () => {
    write('-r/s.jsonl', [
      reply('f', at(0), 'claude-opus-5-5', { output: 100, speed: 'fast' }),
      reply('u', at(0), 'claude-opus-5-5', { output: 100, geo: 'us' }),
      reply('h', at(0), 'claude-haiku-5-5', { input: 1, read: 100_000, output: 10 }),
      reply('k', at(0), 'claude-haiku-5-5', { input: 1, read: 99_999, output: 10 }),
      // a request that names no cache lifetimes wrote its cache for five minutes
      reply('o', at(0), 'claude-opus-5-5', { creation: 10 }),
    ].join(''));
    const { today } = await reader(prices)();
    const long = 1 * 5e-7 + 100_000 * 5e-8 + 10 * 2.5e-6, short = 1 * 1e-7 + 99_999 * 1e-8 + 10 * 5e-7;
    expect(today.costUsd).toBeCloseTo(100 * 2e-5 * 2 + 100 * 2e-5 * 1.1 + long + short + 10 * 5e-6, 12);
  });

  it('counts the tokens of a model without a price and names it, and prices nothing without a list', async () => {
    write('-r/s.jsonl', reply('a', at(0), 'claude-fable-9', { output: 7 }) + reply('b', at(0), 'claude-opus-5-5', { output: 1 }));
    const s = await reader(prices)();
    expect(s.today).toMatchObject({ tokens: { output: 8 }, costUsd: close(2e-5), unpriced: ['claude-fable-9'] });
    expect(await reader(undefined)()).toMatchObject({ priced: false, today: { tokens: { output: 8 }, costUsd: 0 } });
  });

  it('reads only what a transcript gained since, and again from the start one that shrank or went', async () => {
    const f = write('-r/s.jsonl', reply('a', at(0), 'claude-opus-5-5', { output: 1 }));
    const read = reader(prices);
    expect((await read()).today.tokens.output).toBe(1);
    // a line still being written counts once it is whole
    write('-r/s.jsonl', reply('b', at(0), 'claude-opus-5-5', { output: 2 }) + reply('c', at(0), 'claude-opus-5-5', { output: 4 }).slice(0, 40));
    expect((await read()).today.tokens.output).toBe(3);
    write('-r/s.jsonl', reply('c', at(0), 'claude-opus-5-5', { output: 4 }).slice(40));
    expect((await read()).today.tokens.output).toBe(7);
    fs.writeFileSync(f, reply('z', at(0), 'claude-opus-5-5', { output: 9 }));
    fs.utimesSync(f, NOW / 1000 + 1, NOW / 1000 + 1);
    expect((await read()).today.tokens.output).toBe(9);
    fs.rmSync(f);
    expect((await read()).today.tokens.output).toBe(0);
  });

  it.each([false, true])('reads an in-place replacement of a transcript (growth: %s)', async (grow) => {
    const f = write('-r/s.jsonl', reply('a', at(0), 'claude-opus-5-5', { output: 1 }));
    const read = reader(prices);
    expect((await read()).today.tokens.output).toBe(1);
    fs.writeFileSync(f, reply('b', at(0), 'claude-opus-5-5', { output: 2 }) +
      (grow ? reply('c', at(0), 'claude-opus-5-5', { output: 4 }) : ''));
    fs.utimesSync(f, NOW / 1000 + 1, NOW / 1000 + 1);
    expect((await read()).today.tokens.output).toBe(grow ? 6 : 2);
  });

  it('expires cached requests even in an unchanged transcript and keeps new anonymous requests distinct', async () => {
    let now = NOW;
    const bare = (when: string, output: number) => JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { output_tokens: output } }, timestamp: when }) + '\n';
    const f = write('-r/s.jsonl', bare(at(8), 1) + bare(at(0), 2));
    const read = spendReader({ projects: dir, prices: async () => prices, now: () => now });
    const span = { today: midnight(NOW, 8), week: midnight(NOW, 8) };
    expect((await read(span)).week.tokens.output).toBe(3);
    now += 86_400_000;
    expect((await read(span)).week.tokens.output).toBe(2);
    fs.appendFileSync(f, bare(at(0), 4));
    expect((await read()).week.tokens.output).toBe(6);
  });

  it('counts apart the replies that carry no message id', async () => {
    const bare = (when: string, output: number) => JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { output_tokens: output } }, timestamp: when }) + '\n';
    write('-r/a.jsonl', bare(at(0), 1) + bare(at(0), 2));
    write('-r/b.jsonl', bare(at(0), 4));
    expect((await reader(prices)()).today.tokens.output).toBe(7);
  });

  it('reads again from the start a transcript replaced by another file', async () => {
    const f = write('-r/s.jsonl', reply('a', at(0), 'claude-opus-5-5', { output: 1 }));
    const read = reader(prices);
    expect((await read()).today.tokens.output).toBe(1);
    const tmp = path.join(dir, 'tmp');
    fs.writeFileSync(tmp, reply('y', at(0), 'claude-opus-5-5', { output: 2 }) + reply('z', at(0), 'claude-opus-5-5', { output: 4 }));
    fs.renameSync(tmp, f);
    expect((await read()).today.tokens.output).toBe(6);
  });

  it('counts over the span it is given, as a home in another timezone asks', async () => {
    write('-r/s.jsonl', reply('a', at(7, 20), 'claude-opus-5-5', { output: 1 }) + reply('b', at(0, 1), 'claude-opus-5-5', { output: 2 }));
    const read = reader(prices);
    expect((await read()).week.tokens.output).toBe(2);
    const s = await read({ today: midnight(NOW) + 2 * 3_600_000, week: midnight(NOW, 7) + 18 * 3_600_000 });
    expect([s.today.tokens.output, s.week.tokens.output]).toEqual([0, 3]);
  });

  it('counts nothing for a login on a plan, and counts a login whose plan could not be read', async () => {
    write('-r/s.jsonl', reply('a', at(0), 'claude-opus-5-5', { output: 1 }));
    const prices = vi.fn(async () => undefined);
    const plan = (on: () => Promise<boolean>) => spendReader({ projects: dir, prices, plan: on, now: () => NOW })();
    expect(await plan(async () => true)).toMatchObject({ today: { tokens: { output: 0 }, costUsd: 0 }, week: { tokens: { output: 0 }, costUsd: 0 }, plan: true });
    expect(prices).not.toHaveBeenCalled();
    expect((await plan(async () => false)).today.tokens.output).toBe(1);
    const unread = await plan(async () => { throw new Error('logged out'); });
    expect([unread.today.tokens.output, unread.plan]).toEqual([1, undefined]);
  });

  it('holds the plan a quarter hour, and one that could not be read as it was last read', async () => {
    write('-r/s.jsonl', reply('a', at(0), 'claude-opus-5-5', { output: 1 }));
    let t = NOW, answer = async () => true;
    const asked = vi.fn(() => answer());
    const read = spendReader({ projects: dir, prices: async () => prices, plan: asked, now: () => t });
    expect((await read()).plan).toBe(true);
    answer = async () => { throw new Error('timed out'); };
    t += 14 * 60_000;
    expect((await read()).plan).toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
    t += 2 * 60_000;
    expect((await read()).plan).toBe(true);
    t += 5 * 60_000;
    expect((await read()).plan).toBe(true);
    expect(asked).toHaveBeenCalledTimes(2);
    answer = async () => false;
    t += 15 * 60_000;
    expect(await read()).toMatchObject({ today: { tokens: { output: 1 } } });
    expect(asked).toHaveBeenCalledTimes(3);
  });

  it('skips a transcript untouched since before the seven days, and answers nothing without any', async () => {
    write('-r/old.jsonl', reply('a', at(0), 'claude-opus-5-5', { output: 1 }), midnight(NOW, 9));
    expect((await reader(prices)()).week.tokens.output).toBe(0);
    fs.rmSync(dir, { recursive: true });
    expect(await reader(prices)()).toEqual({
      today: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, unpriced: [] },
      week: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, unpriced: [] },
      priced: true,
    });
  });
});

describe('spend across machines', () => {
  const snap = (cost: number, output: number, unpriced: string[] = [], priced = true): SpendSnapshot => {
    const p = { tokens: { input: output, output, cacheRead: output * 2, cacheWrite: output * 3 }, costUsd: cost, unpriced };
    return { today: p, week: p, priced };
  };

  it('adds each machine\'s tokens and cost, priced while every machine had a price list', () => {
    expect(mergeSpend(snap(1, 10, ['claude-b']), [snap(2, 20, ['claude-a', 'claude-b'])])).toEqual(snap(3, 30, ['claude-a', 'claude-b']));
    expect(mergeSpend(snap(1, 10), [snap(0, 20, ['claude-a'], false)]).priced).toBe(false);
    expect(mergeSpend(snap(1, 10, [], false), [])).toEqual(snap(1, 10, [], false));
  });

  it('is on a plan only while every machine is', () => {
    const plan = { ...snap(0, 0), plan: true as const };
    expect(mergeSpend(plan, [plan]).plan).toBe(true);
    expect(mergeSpend(plan, [snap(2, 20)])).toEqual(snap(2, 20));
    expect(mergeSpend(snap(2, 20), [plan]).plan).toBeUndefined();
  });

  it('spend.get answers this machine\'s reading, and refuses on a daemon that reads none', async () => {
    const s = snap(1, 10);
    expect(await dispatch({ id: 1, method: 'spend.get', params: {} }, { spend: async () => s } as unknown as Ctx)).toEqual({ id: 1, result: s });
    expect(await dispatch({ id: 2, method: 'spend.get', params: {} }, {} as unknown as Ctx)).toMatchObject({ id: 2, error: { code: 'not_found' } });
  });
});
