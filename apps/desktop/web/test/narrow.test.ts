import { describe, expect, it } from 'vitest';
import { narrower, sideCardStep } from '../src/narrow.js';

describe('sideCardStep', () => {
  it('puts the side card away as a terminal card opens over a narrow window, or the window narrows under one', () => {
    expect(sideCardStep({ over: true }, { over: true, card: 'c0' })).toBe('stow');
    expect(sideCardStep({ over: true, card: 'c0' }, { over: true, card: 'c1' })).toBe('stow');
    expect(sideCardStep({ over: false, card: 'c0' }, { over: true, card: 'c0' })).toBe('stow');
  });
  it('leaves a side card shown again over the same card where it is', () => {
    expect(sideCardStep({ over: true, card: 'c0' }, { over: true, card: 'c0' })).toBeUndefined();
  });
  it('brings it back as the window widens or the card closes', () => {
    expect(sideCardStep({ over: true, card: 'c0' }, { over: false, card: 'c0' })).toBe('unstow');
    expect(sideCardStep({ over: true, card: 'c0' }, { over: true })).toBe('unstow');
  });
  it('does nothing in a wide window', () => {
    expect(sideCardStep({ over: false }, { over: false, card: 'c0' })).toBeUndefined();
  });
});

describe('narrower', () => {
  it('reads a window without media queries as wide', () => {
    expect(narrower(1100, {} as Window)).toBe(false);
    expect(narrower(1100, { matchMedia: () => ({ matches: true }) } as unknown as Window)).toBe(true);
  });
});
