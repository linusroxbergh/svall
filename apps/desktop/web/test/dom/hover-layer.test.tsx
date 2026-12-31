// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import { chr, isl } from '../fixtures.js';
import { freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { HoverLayer } = await import('../../src/map/hover.js');
const { sharedCardScale } = await import('../../src/map/layout.js');
const { theme } = await import('../../src/theme.js');

const hov = { cut: { current: false }, hold() {}, end() {}, leave() {} };

beforeEach(() => freshStore());

test('the hover card over a robot on a worker clears the band above its card', () => {
  const island = isl('i_a', 'alpha', 0, { position: { x: 0, y: 20 } });
  const layout = { scale: 1, tile: theme.cell, ox: 0, oy: 0 };
  const place = { mode: 'pair' as const, homeShift: 0, cx: 0, scale: 1, homeScale: 1 };
  const host = { w: 2000, h: 4000 };
  const c = chr('c0', 'i_a', { x: 2, y: 2 });
  const { rerender } = render(<HoverLayer c={c} island={island} layout={layout} place={place} host={host} hov={hov} />);
  const top = () => parseFloat(screen.getByTestId('hover-card').style.top);
  const here = top();
  rerender(<HoverLayer c={{ ...c, machine: '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId }} island={island} layout={layout} place={place} host={host} hov={hov} />);
  expect(here - top()).toBeCloseTo(theme.token.band * theme.token.unit * sharedCardScale(1, 1));
});

test('the hover card clears the band of a robot not here on a far home, and no band of one here', () => {
  const ME = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
  const island = isl('i_a', 'alpha', 0, { position: { x: 0, y: 20 } });
  const layout = { scale: 1, tile: theme.cell, ox: 0, oy: 0 };
  const place = { mode: 'pair' as const, homeShift: 0, cx: 0, scale: 1, homeScale: 1 };
  const host = { w: 2000, h: 4000 };
  const c = chr('c0', 'i_a', { x: 2, y: 2 });
  const { rerender } = render(<HoverLayer c={c} island={island} layout={layout} place={place} host={host} hov={hov} />);
  const top = () => parseFloat(screen.getByTestId('hover-card').style.top);
  const plain = top();
  act(() => store.getState().setVia({ machine: ME, home: '5b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId, name: 'studio' }));
  rerender(<HoverLayer c={c} island={island} layout={layout} place={place} host={host} hov={hov} />);
  expect(top()).toBeLessThan(plain);
  rerender(<HoverLayer c={{ ...c, machine: ME }} island={island} layout={layout} place={place} host={host} hov={hov} />);
  expect(top()).toBe(plain);
});

test('the board\'s compact hover card leaves out what the card shows, caps its height and shows three links and a count', async () => {
  const { HoverCard } = await import('../../src/map/HoverCard.js');
  const links = ['a', 'b', 'c', 'd', 'e'].map((n) => ({ kind: 'linear' as const, ref: `https://example.com/${n}`, label: '', source: 'manual' as const }));
  const c = { ...chr('c0', 'i_a', { x: 0, y: 0 }), note: 'what it does', context: links };
  render(<HoverCard c={c} x={0} y={0} flip compact />);
  const card = screen.getByTestId('hover-card');
  expect(card.dataset.compact).toBe('true');
  expect(card.style.maxHeight).toBe(`${theme.hoverCardMaxH}px`);
  expect(card.querySelector('.hst')).toBeNull();
  expect(card.querySelector('.hint')).toBeNull();
  expect(card.querySelectorAll('.lp')).toHaveLength(3);
  expect(screen.getByTestId('hover-card-more').textContent).toBe('+2');
});

test('the map\'s hover card keeps every link and its hint, with no fixed height cap', async () => {
  const { HoverCard } = await import('../../src/map/HoverCard.js');
  const links = ['a', 'b', 'c', 'd', 'e'].map((n) => ({ kind: 'linear' as const, ref: `https://example.com/${n}`, label: '', source: 'manual' as const }));
  render(<HoverCard c={{ ...chr('c0', 'i_a', { x: 0, y: 0 }), context: links }} x={0} y={0} flip />);
  const card = screen.getByTestId('hover-card');
  expect(card.style.maxHeight).toBe('');
  expect(card.querySelectorAll('.lp')).toHaveLength(5);
  expect(card.querySelector('.hint')).not.toBeNull();
});
