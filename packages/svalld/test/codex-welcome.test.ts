import { expect, it } from 'vitest';
import { onWelcome } from '../src/fleet/poll.js';

it('recognizes an untouched welcome screen when the cursor is on another row', () => {
  expect(onWelcome({ command: 'codex', shown: true, cursor: 0, rows: ['Codex', '› Ask Codex to do anything'] })).toBe(true);
  expect(onWelcome({ command: 'codex', shown: true, cursor: 2, rows: ['OpenAI Codex', '› Hello', '› '] })).toBe(false);
});
