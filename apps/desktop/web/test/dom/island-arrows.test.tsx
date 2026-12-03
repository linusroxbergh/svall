// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { bridge, call, freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { IslandCard } = await import('../../src/IslandCard.js');
const { installKeyHandlers } = await import('../../src/keyboard.js');

let off: () => void;
beforeEach(() => {
  freshStore();
  off = installKeyHandlers({ store, api: { call } as never, bridge });
});
afterEach(() => off());

test('an arrow on the open island card picks its robots in turn, and one typed in its fields stays there', () => {
  store.getState().selectIsland('i_b');
  render(<IslandCard id="i_b" />);
  expect(fireEvent.keyDown(screen.getByTestId('side-island-description'), { key: 'ArrowRight' })).toBe(true);
  expect(store.getState()).toMatchObject({ selectedIslandId: 'i_b', selectedId: undefined });

  expect(fireEvent.keyDown(document.body, { key: 'ArrowRight' })).toBe(false);
  expect(store.getState()).toMatchObject({ selectedIslandId: undefined, selectedId: 'c0', sideCardOpen: true });
  fireEvent.keyDown(document.body, { key: 'ArrowRight' });
  expect(store.getState().selectedId).toBe('c1');
  fireEvent.keyDown(document.body, { key: 'ArrowLeft', metaKey: true });
  expect(store.getState().selectedId).toBe('c1');
});
