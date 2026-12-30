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
  const [x, del, cancel] = ['confirm-close-close', 'confirm-close-delete', 'confirm-close-cancel'].map((id) => screen.getByTestId(id));
  cancel.focus();
  fireEvent.keyDown(cancel, { key: 'Tab' });
  expect(document.activeElement).toBe(x);
  fireEvent.keyDown(x, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(cancel);
  // within the dialog Tab is the page's own
  del.focus();
  expect(fireEvent.keyDown(del, { key: 'Tab' })).toBe(true);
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
