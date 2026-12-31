import { describe, expect, it } from 'vitest';
import { cardRect, halfCardBy } from '../src/map/card.js';

const win = { w: 1200, h: 800 };

describe('cardRect', () => {
  it('half card fills most of the map on first use, centred', () => {
    expect(cardRect({ size: 'half', win })).toEqual({ x: 36, y: 32, width: 1128, height: 736 });
  });
  it('full card is the whole map, edge to edge', () => {
    expect(cardRect({ size: 'full', win })).toEqual({ x: 0, y: 0, width: 1200, height: 800 });
  });
  it('a remembered half size is centred too, and an out-of-range one is clamped', () => {
    expect(cardRect({ size: 'half', win, half: { w: 0.75, h: 0.25 } })).toEqual({ x: 150, y: 300, width: 900, height: 200 });
    expect(cardRect({ size: 'half', win, half: { w: 4, h: 0 } })).toMatchObject({ width: 1176, height: 176 });
  });
  it('a half card is never narrower than its head needs, nor wider than the map', () => {
    expect(cardRect({ size: 'half', win: { w: 640, h: 800 }, half: { w: 0.22, h: 0.5 } }).width).toBe(260);
    expect(cardRect({ size: 'half', win: { w: 200, h: 800 }, half: { w: 0.5, h: 0.5 } })).toMatchObject({ x: 0, width: 200 });
  });
  it('a row kept above the card: full stops under it, half keeps clear of it with its bottom edge where it was', () => {
    expect(cardRect({ size: 'full', win, top: 52 })).toEqual({ x: 0, y: 52, width: 1200, height: 748 });
    expect(cardRect({ size: 'half', win, top: 52 })).toEqual({ x: 36, y: 60, width: 1128, height: 708 });
    expect(cardRect({ size: 'half', win, top: 52, half: { w: 0.5, h: 0.5 } })).toEqual({ x: 300, y: 200, width: 600, height: 400 });
  });
  it('keeps off the strip the dock rail lies over: full starts past it, half stays centred where it clears it', () => {
    expect(cardRect({ size: 'full', win, left: 44 })).toEqual({ x: 44, y: 0, width: 1156, height: 800 });
    expect(cardRect({ size: 'half', win, left: 44 })).toMatchObject({ x: 44, width: 1128 });
    expect(cardRect({ size: 'half', win, left: 44, half: { w: 0.5, h: 0.5 } })).toMatchObject({ x: 300, width: 600 });
    expect(cardRect({ size: 'half', win: { w: 600, h: 700 }, left: 44 })).toMatchObject({ x: 44, width: 556 });
  });
});

describe('halfCardBy', () => {
  it('grows the card by twice the pointer travel, and not at all when it has not moved', () => {
    expect(halfCardBy({ w: 0.5, h: 0.5 }, { x: 0, y: 0 }, win)).toEqual({ w: 0.5, h: 0.5 });
    const half = halfCardBy({ w: 0.5, h: 0.5 }, { x: 60, y: 40 }, win);
    expect(half).toEqual({ w: 0.6, h: 0.6 });
    expect(cardRect({ size: 'half', win, half })).toMatchObject({ width: 720, height: 480 });
  });
  it('clamps a drag past the edges of the map', () => {
    expect(halfCardBy({ w: 0.5, h: 0.5 }, { x: 2400, y: -600 }, win)).toEqual({ w: 0.98, h: 0.22 });
  });
});
