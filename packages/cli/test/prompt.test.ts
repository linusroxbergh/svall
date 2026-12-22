import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ask } from '../src/prompt.js';

describe('ask', () => {
  it('answers with the line typed', async () => {
    const input = new PassThrough();
    const answer = ask('go? ', input, new PassThrough());
    input.end('y\n');
    await expect(answer).resolves.toBe('y');
  });

  it('answers empty when input ends first', async () => {
    const input = new PassThrough();
    const answer = ask('go? ', input, new PassThrough());
    input.end();
    await expect(answer).resolves.toBe('');
  });

  it('answers what it is told to when input ends first', async () => {
    const input = new PassThrough();
    const answer = ask('go? ', input, new PassThrough(), 'n');
    input.end();
    await expect(answer).resolves.toBe('n');
  });

  it('stops the command on Ctrl-C, and answers nothing', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const input = new PassThrough();
    const answered = vi.fn();
    void ask('go? ', input, Object.assign(new PassThrough(), { isTTY: true }), 'n').then(answered);
    input.write('\x03');
    await vi.waitFor(() => expect(kill).toHaveBeenCalledWith(process.pid, 'SIGINT'));
    expect(answered).not.toHaveBeenCalled();
    kill.mockRestore();
    input.end();
  });
});
