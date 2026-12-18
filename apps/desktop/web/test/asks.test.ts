import { describe, expect, it } from 'vitest';
import type { Asks } from '@svall/protocol';
import { askRows, asksView, codeSpans, sinceWords } from '../src/asks.js';

const ask = (n: number, at: number) => ({ n, label: `L${n}`, text: `T${n}`, at });

const MIN = 60_000;

describe('askRows', () => {
  it('puts the asks in number order, open and settled alike, each run raised in one minute under one line', () => {
    const a: Asks = { next: 5, open: [ask(2, MIN + 900), ask(3, 2 * MIN), ask(4, 2 * MIN + 9000)], settled: [{ n: 1, label: 'L1', at: MIN }] };
    expect(askRows(a)).toEqual([
      { kind: 'raised', at: MIN }, { kind: 'settled', n: 1, label: 'L1' }, { kind: 'open', ask: ask(2, MIN + 900) },
      { kind: 'raised', at: 2 * MIN }, { kind: 'open', ask: ask(3, 2 * MIN) }, { kind: 'open', ask: ask(4, 2 * MIN + 9000) },
    ]);
  });

  it('raises a run once, above its first row, though settled asks sit among its open ones', () => {
    const a: Asks = { next: 4, open: [ask(2, 10)], settled: [{ n: 1, label: 'L1', at: 10 }, { n: 3, label: 'L3', at: 10 }] };
    expect(askRows(a)).toEqual([
      { kind: 'raised', at: 10 }, { kind: 'settled', n: 1, label: 'L1' }, { kind: 'open', ask: ask(2, 10) }, { kind: 'settled', n: 3, label: 'L3' },
    ]);
  });
});

describe('asksView', () => {
  const sent = { text: 'x', labels: [], at: 1, delivery: 'delivered' as const };
  it('says which of its four states the pane is in', () => {
    expect(asksView(undefined)).toBe('empty');
    expect(asksView({ next: 2, open: [], settled: [{ n: 1, label: 'a', at: 1 }] })).toBe('empty');
    expect(asksView({ next: 2, open: [ask(1, 1)] })).toBe('drafting');
    expect(asksView({ next: 2, open: [ask(1, 1)], sent: { ...sent, delivery: 'queued' } })).toBe('sent');
    expect(asksView({ next: 2, open: [], sent })).toBe('sent');
    expect(asksView({ next: 2, open: [ask(1, 1)], sent: { ...sent, reply: { text: 'ok', at: 2 } } })).toBe('replied');
    expect(asksView({ next: 2, open: [ask(1, 1)], sent: { ...sent, delivery: 'failed', error: 'gone' } })).toBe('drafting');
  });
});

describe('codeSpans', () => {
  it('marks what backticks hold as code, and leaves an unpaired one as it is', () => {
    expect(codeSpans('run `npx x` now')).toEqual([{ text: 'run ', code: false }, { text: 'npx x', code: true }, { text: ' now', code: false }]);
    expect(codeSpans('a `b')).toEqual([{ text: 'a `b', code: false }]);
  });
});

describe('sinceWords', () => {
  it('says how long ago in words', () => {
    expect(sinceWords(0, 30_000)).toBe('just now');
    expect(sinceWords(0, 60_000)).toBe('1 minute ago');
    expect(sinceWords(0, 24 * 60_000)).toBe('24 minutes ago');
    expect(sinceWords(0, 3 * 3_600_000)).toBe('3 hours ago');
    expect(sinceWords(0, 2 * 86_400_000)).toBe('2 days ago');
  });
});
