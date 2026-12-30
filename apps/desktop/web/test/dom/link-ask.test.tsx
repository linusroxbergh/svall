// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { bridge, call, freshStore, sent, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { LinkAsk } = await import('../../src/LinkAsk.js');

beforeEach(() => {
  freshStore();
  bridge.present = true;
});
afterEach(() => { bridge.present = false; });

test('Copy puts the link on the clipboard, opens nothing, and hands the terminal its keys back', async () => {
  render(<LinkAsk />);
  act(() => store.getState().askLink({ url: 'https://example.com/a', robotId: 'c0', x: 0, y: 0, surface: 'c0-2' }));
  sent.length = 0;
  await act(async () => { fireEvent.click(screen.getByTestId('link-ask-copy')); });
  expect(sent).toEqual(expect.arrayContaining([{ type: 'copy', text: 'https://example.com/a' }, { type: 'term.focus', id: 'c0-2' }]));
  expect(sent.some((m) => m.type === 'openUrl')).toBe(false);
  expect(store.getState().linkAsk).toBeUndefined();
  expect(store.getState().toast).toMatchObject({ text: 'Copied', tone: 'ok' });
  expect(store.getState().fleet.robots.c0.browser).toBeUndefined();
});

const refusing = () => Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('Write permission denied.')) }, configurable: true });
const noClipboard = () => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });

test('a Copy the clipboard refuses says why, never Copied', async () => {
  bridge.present = false;
  refusing();
  try {
    render(<LinkAsk />);
    act(() => store.getState().askLink({ url: 'https://example.com/a', robotId: 'c0', x: 0, y: 0, surface: 'c0-2' }));
    await act(async () => { fireEvent.click(screen.getByTestId('link-ask-copy')); });
    expect(store.getState().toast).toMatchObject({ text: 'Not copied: Write permission denied.', tone: 'error' });
  } finally { noClipboard(); }
});

const page = { url: 'file:///tmp/mock.html', page: '/tmp/mock.html', robotId: 'c0', x: 0, y: 0, surface: 'c0-2' };

test('a page offers the editor in place of Copy, and Open outside hands its path to the default browser', () => {
  render(<LinkAsk />);
  act(() => store.getState().askLink(page));
  expect(screen.queryByTestId('link-ask-copy')).toBeNull();
  sent.length = 0;
  fireEvent.click(screen.getByTestId('link-ask-outside'));
  expect(sent).toContainEqual(expect.objectContaining({ type: 'openInBrowser', path: '/tmp/mock.html' }));
  expect(sent.some((m) => m.type === 'openUrl')).toBe(false);
  expect(store.getState().linkAsk).toBeUndefined();
});

test('Open in editor reads the page into Files beside the terminal that named it', async () => {
  render(<LinkAsk />);
  act(() => store.getState().askLink(page));
  fireEvent.click(screen.getByTestId('link-ask-edit'));
  await act(() => Promise.resolve());
  expect(call).toHaveBeenCalledWith('fs.read', { id: 'c0', path: 'mock.html' });
  expect(store.getState().linkAsk).toBeUndefined();
  expect(sent).toContainEqual({ type: 'term.focus', id: 'c0-2' });
});

test('a bare host is copied as the URL Open outside would open', () => {
  render(<LinkAsk />);
  act(() => store.getState().askLink({ url: ' github.com/org/repo/pull/5', robotId: 'c0', x: 0, y: 0 }));
  fireEvent.click(screen.getByTestId('link-ask-copy'));
  expect(sent).toContainEqual({ type: 'copy', text: 'https://github.com/org/repo/pull/5' });
});
