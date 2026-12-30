import { expect, test } from 'vitest';
import { panelPx } from '../src/hooks.js';

test('a side panel holds its width on screen as the page zooms, and never narrows past its least', () => {
  expect(panelPx('sidebar', 258, 0.9)).toBe(258);
  expect(panelPx('sidebar', 258, 1)).toBe(232);
  expect(panelPx('card', 320, 1.25)).toBe(240);
  expect(panelPx('sidebar', 258, 1.5)).toBe(180);
  expect(panelPx('card', 320, 0.7)).toBe(411);
});
