import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { ApiError } from '@svall/protocol';
import { z } from 'zod';
import { Invalid } from '../errors.js';

const CHUNK = 64 * 1024;
const MAX_RECORD = 16 * 1024 * 1024;
const index = z.number().int().nonnegative();
// byte is just past a newline. A cut inside that record names the block and the
// number of sanitized UTF-16 units to its left. Otherwise the whole record is to its left.
const Cut = z.object({
  byte: index, block: index.optional(),
  split: z.object({ offset: index.positive(), detail: z.enum(['messages', 'tools', 'full']), body: z.string() }).optional(),
});
export type Cut = z.infer<typeof Cut>;
export const digest = (s: string) => createHash('sha256').update(s).digest('base64url').slice(0, 22);
export const stale = () => new Invalid('invalid or stale transcript cursor, read again without cursors');
export const compare = (a: Cut, b: Cut) => a.byte - b.byte ||
  (a.block ?? Infinity) - (b.block ?? Infinity) || (a.split?.offset ?? 0) - (b.split?.offset ?? 0);

async function bytes(file: FileHandle, start: number, end: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(end - start);
  let n = 0;
  while (n < buf.length) {
    const { bytesRead } = await file.read(buf, n, buf.length - n, start + n);
    if (!bytesRead) throw stale();
    n += bytesRead;
  }
  return buf;
}

export async function snapshot(path: string | undefined, session: string, signal: AbortSignal) {
  const file = path ? await open(path, constants.O_RDONLY | constants.O_NONBLOCK) : undefined;
  try {
    const stat = await file?.stat();
    if (stat && !stat.isFile()) throw new ApiError('unavailable', 'no regular transcript file');
    let size = stat?.size ?? 0;
    // A partial final record belongs to the next read, even if its JSON already parses.
    while (file && size) {
      signal.throwIfAborted();
      const start = Math.max(0, size - CHUNK);
      const tail = await bytes(file, start, size);
      const newline = tail.lastIndexOf(10);
      size = start + newline + 1;
      if (newline >= 0) break;
    }

    async function token(cut: Cut) {
      if (cut.byte > size || (cut.split && cut.block === undefined)) throw stale();
      const anchor = file && cut.byte ? await bytes(file, Math.max(0, cut.byte - 128), cut.byte) : undefined;
      if (anchor && anchor.at(-1) !== 10) throw stale();
      const identity = anchor ? [stat?.dev, stat?.ino, stat?.birthtimeMs, anchor.toString('base64')] : [];
      const fingerprint = digest(JSON.stringify([1, session, identity, cut]));
      return Buffer.from(JSON.stringify([cut, fingerprint])).toString('base64url');
    }
    async function decode(cursor: string): Promise<Cut> {
      try {
        const [raw] = JSON.parse(Buffer.from(cursor, 'base64url').toString());
        const cut = Cut.parse(raw);
        if (await token(cut) === cursor) return cut;
      } catch { /* all bad cursors have the same public error */ }
      throw stale();
    }

    async function* records(end: number, stop: number) {
      if (!file || end <= stop) return;
      let parts: Buffer[] = [];
      let length = 0;
      let until = end - 1;
      let yielded = performance.now();
      while (until > 0) {
        signal.throwIfAborted();
        const start = Math.max(0, until - CHUNK);
        const buf = await bytes(file, start, until);
        let i = buf.length;
        while (i > 0) {
          const prev = buf.lastIndexOf(10, i - 1);
          const chunk = buf.subarray(prev + 1, i);
          length += chunk.length;
          if (length > MAX_RECORD) throw new ApiError('too_large', 'transcript record exceeds 16 MiB');
          parts.push(chunk);
          if (prev < 0 && start) break;
          if (performance.now() - yielded > 8) {
            await setImmediate();
            signal.throwIfAborted();
            yielded = performance.now();
          }
          const line = parts.length === 1 ? chunk : Buffer.concat(parts.reverse(), length);
          if (line.length) yield { byte: end, line: line.toString('utf8') };
          end = start + prev + 1;
          if (end <= stop) return;
          length = 0;
          parts = [];
          i = prev;
        }
        until = start;
      }
    }
    return { size, token, decode, records, close: () => file?.close() };
  } catch (e) {
    await file?.close();
    throw e;
  }
}
