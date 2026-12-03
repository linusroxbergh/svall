// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { bridge, freshStore, sent, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { LinkAsk } = await import('../../src/LinkAsk.js');

beforeEach(() => {
  freshStore();
  bridge.present = true;
});
afterEach(() => { bridge.present = false; });

test('Copy puts the link on the clipboard, opens nothing, and hands the terminal its keys back', () => {
  render(<LinkAsk />);
  act(() => store.getState().askLink({ url: 'https://example.com/a', robotId: 'c0', x: 0, y: 0, surface: 'c0-2' }));
  sent.length = 0;
  fireEvent.click(screen.getByTestId('link-ask-copy'));
  expect(sent).toEqual(expect.arrayContaining([{ type: 'copy', text: 'https://example.com/a' }, { type: 'term.focus', id: 'c0-2' }]));
  expect(sent.some((m) => m.type === 'openUrl')).toBe(false);
  expect(store.getState().linkAsk).toBeUndefined();
  expect(store.getState().toast).toMatchObject({ text: 'Copied', tone: 'ok' });
  expect(store.getState().fleet.robots.c0.browser).toBeUndefined();
});

test('a bare host is copied as the URL Open outside would open', () => {
  render(<LinkAsk />);
  act(() => store.getState().askLink({ url: ' github.com/org/repo/pull/5', robotId: 'c0', x: 0, y: 0 }));
  fireEvent.click(screen.getByTestId('link-ask-copy'));
  expect(sent).toContainEqual({ type: 'copy', text: 'https://github.com/org/repo/pull/5' });
});
