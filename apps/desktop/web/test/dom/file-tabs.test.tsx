// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { FileTabs } = await import('../../src/ide/FileTabs.js');

beforeEach(() => {
  freshStore();
  act(() => { store.getState().openFile('c0', 'src/a.ts'); store.getState().openFile('c0', 'src/b.ts'); });
});

test('the file tabs name the open file\'s panel, leave their closes out of Tab, and Delete closes the tab the keys are on', () => {
  render(<FileTabs id="c0" strip="f" />);
  expect(screen.getByRole('tablist', { name: 'Files' })).toBeTruthy();
  const open = screen.getByRole('tab', { selected: true });
  expect([open.textContent, open.getAttribute('aria-controls')]).toEqual(['b.ts', 'f-panel']);
  expect(screen.getByTestId('file-close-src/a.ts').tabIndex).toBe(-1);
  fireEvent.keyDown(open, { key: 'Delete' });
  expect(store.getState().ide.c0!.open).toEqual(['src/a.ts']);
});

test('Delete on an unsaved file asks before it discards', () => {
  act(() => store.getState().markFile('c0', 'src/b.ts', { dirty: true }));
  render(<FileTabs id="c0" strip="f" />);
  fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'Delete' });
  expect(screen.getByTestId('discard-ask')).toBeTruthy();
  expect(store.getState().ide.c0!.open).toEqual(['src/a.ts', 'src/b.ts']);
});
