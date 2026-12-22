import { afterEach, describe, expect, it, vi } from 'vitest';
import { lockPhonePorts } from '../src/kernel-lock.js';
import { cleanHomes, makeHome } from './helpers.js';

afterEach(() => { vi.restoreAllMocks(); cleanHomes(); });

describe('a lock waited for', () => {
  it('is named in the log once, past five seconds, and taken when it is let go', async () => {
    const homedir = makeHome();
    const unlock = await lockPhonePorts(homedir);
    const said: string[] = [];
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const waiting = lockPhonePorts(homedir, { info: (l) => said.push(l) });
    await new Promise((r) => setTimeout(r, 250));
    expect(said).toEqual([]);
    now += 5_000;
    await vi.waitFor(() => expect(said).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 250));
    expect(said).toEqual([expect.stringMatching(/svall-phone/)]);
    unlock();
    (await waiting)();
  });
});
