// @vitest-environment jsdom
import './setup.js';
import { expect, it } from 'vitest';
import type { Api } from '../../src/api.js';
import { getBuffer, mountView } from '../../src/ide/buffers.js';
import { openFile } from '../../src/ide/files.js';
import { renameDoc } from '../../src/resources/docs.js';
import { createAppStore } from '../../src/store/index.js';

const ROOT = 'r:/d/islands/i1';

it('a renamed doc takes the keyboard as it opens, and can be typed in while the listing is read again', async () => {
  let listing!: () => void;
  const api = {
    call: (m: string) => {
      if (m === 'fs.read') return Promise.resolve({ text: 'text', mtimeMs: 1 });
      if (m === 'resources.get') return new Promise((r) => { listing = () => r({ sources: [] }); });
      return Promise.resolve({});
    },
  } as unknown as Pick<Api, 'call'>;
  const d = { api, store: createAppStore() };
  await openFile(d, ROOT, 'old.md');
  const host = document.body.appendChild(document.createElement('div'));
  let editable: string | null = null;
  const stop = d.store.subscribe((s) => {
    if (!s.ide[ROOT].open.includes('new.md')) return;
    stop();
    mountView(ROOT, 'new.md', host, () => {}).focus();
    // a browser gives no focus to contenteditable="false", though jsdom does
    editable = host.querySelector('.cm-content')!.getAttribute('contenteditable');
  });
  const renaming = renameDoc(d, ROOT, 'old.md', 'new');
  await expect.poll(() => listing).toBeDefined();
  expect(editable).toBe('true');
  expect(getBuffer(ROOT, 'new.md')!.state.readOnly).toBe(false);
  listing();
  expect(await renaming).toBe(true);
});
