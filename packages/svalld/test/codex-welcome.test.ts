import { expect, it } from 'vitest';
import { onWelcome } from '../src/fleet/poll.js';

it('recognizes an untouched welcome screen when the cursor is on another row', () => {
  expect(onWelcome({ command: 'codex', shown: true, cursor: 0, rows: ['Codex', '› Ask Codex to do anything'] })).toBe(true);
  expect(onWelcome({ command: 'codex', shown: true, cursor: 2, rows: ['OpenAI Codex', '› Hello', '› '] })).toBe(false);
});

it('allows a draft with a scrolled banner, hidden placeholder and wrapped cursor', () => {
  const screen = { command: 'codex', shown: true, cursor: 1, rows: ['\x1b[1m› Draft', '  continued', '  GPT-6.3 Astra xhigh'] };
  expect(onWelcome(screen)).toBe(true);
  expect(onWelcome({ ...screen, rows: ['› Earlier', ...screen.rows] })).toBe(false);
  expect(onWelcome({ ...screen, shown: false })).toBe(false);
});
