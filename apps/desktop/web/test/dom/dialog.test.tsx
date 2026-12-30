// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { ConfirmClose } = await import('../../src/Confirm.js');

beforeEach(() => { freshStore(); });

test('a delete asked by Cmd+W has Delete focused; one asked from a button or menu has Cancel', () => {
  render(<ConfirmClose />);
  act(() => store.getState().setClosingRobot('c0', true));
  expect(document.activeElement).toBe(screen.getByTestId('confirm-close-delete'));
  act(() => store.getState().setClosingRobot(undefined));
  act(() => store.getState().setClosingRobot('c0'));
  expect(document.activeElement).toBe(screen.getByTestId('confirm-close-cancel'));
});

test('the dialog is modal and titled, its delete filled and named for what it deletes', () => {
  render(<ConfirmClose />);
  act(() => store.getState().setClosingRobot('c0'));
  const dialog = screen.getByRole('dialog');
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('Delete robot');
  expect([screen.getByTestId('confirm-close-delete').textContent, screen.getByTestId('confirm-close-delete').className]).toEqual(['Delete robot', 'btn dan']);
});

test('Tab goes round the dialog without leaving it', () => {
  render(<><button data-testid="behind">behind</button><ConfirmClose /></>);
  act(() => store.getState().setClosingRobot('c0'));
  const [x, cancel, del] = ['confirm-close-close', 'confirm-close-cancel', 'confirm-close-delete'].map((id) => screen.getByTestId(id));
  expect(cancel.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  del.focus();
  fireEvent.keyDown(del, { key: 'Tab' });
  expect(document.activeElement).toBe(x);
  fireEvent.keyDown(x, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(del);
  // within the dialog Tab is the page's own
  cancel.focus();
  expect(fireEvent.keyDown(cancel, { key: 'Tab' })).toBe(true);
  // a press on the panel's ground leaves the focus on the panel, where Shift+Tab goes to its last control
  const panel = screen.getByRole('dialog');
  panel.focus();
  fireEvent.keyDown(panel, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(del);
});

test('Tab from outside the topmost dialog, as when what held the focus went away, goes into it', () => {
  render(<><button data-testid="behind">behind</button><ConfirmClose /></>);
  act(() => store.getState().setClosingRobot('c0'));
  screen.getByTestId('behind').focus();
  fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(screen.getByTestId('confirm-close-delete'));
  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(window, { key: 'Tab' });
  expect(document.activeElement).toBe(screen.getByTestId('confirm-close-close'));
});

test('asked by key, Delete leads Tab\'s order so Shift+Tab from it reaches the ×', () => {
  render(<ConfirmClose />);
  act(() => store.getState().setClosingRobot('c0', true));
  const del = screen.getByTestId('confirm-close-delete');
  expect(del.parentElement!.className).toBe('acts lead');
  expect(del.compareDocumentPosition(screen.getByTestId('confirm-close-cancel')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('closed, the dialog gives the focus back to what held it when it opened', async () => {
  render(<><button data-testid="opener">Delete robot</button><ConfirmClose /></>);
  screen.getByTestId('opener').focus();
  act(() => store.getState().setClosingRobot('c0'));
  expect(document.activeElement).toBe(screen.getByTestId('confirm-close-cancel'));
  act(() => store.getState().setClosingRobot(undefined));
  await act(() => new Promise((r) => setTimeout(r)));
  expect(document.activeElement).toBe(screen.getByTestId('opener'));
});
