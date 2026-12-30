// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { freshStore, store } from './harness.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const { Section } = await import('../../src/Section.js');

beforeEach(() => { freshStore(); });

test('a section folds from its title and keeps the fold, and one shut until opened starts folded', () => {
  render(<><Section name="robot.note" title="Note"><p>body</p></Section><Section name="robot.started" title="Started" shut><p>later</p></Section></>);
  expect(screen.getByText('body')).toBeTruthy();
  expect(screen.queryByText('later')).toBeNull();
  fireEvent.click(screen.getByTestId('sec-fold-robot.note'));
  expect(screen.queryByText('body')).toBeNull();
  expect(screen.getByTestId('sec-fold-robot.note').getAttribute('aria-expanded')).toBe('false');
  expect(store.getState().sections['robot.note']).toEqual({ shut: true });
  fireEvent.click(screen.getByTestId('sec-fold-robot.started'));
  expect(screen.getByText('later')).toBeTruthy();
});
