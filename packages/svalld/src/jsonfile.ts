import fs from 'node:fs';
import path from 'node:path';
import { InvalidConfig } from './config.js';

/** A file that is there and that the disk will not give up, which may pass without the file changing. */
export class Unreadable extends InvalidConfig {
  constructor(public file: string, cause: unknown) { super(`${file} cannot be read: ${(cause as Error).message}`, { cause }); }
}

/** The text of `file`, or undefined when there is none; throws Unreadable. */
export function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Unreadable(file, e);
  }
}

/** What `file` holds, read through `parse`; one that does not parse is moved aside and nothing comes back. One the
 *  disk will not give up, or an error `rethrow` accepts, is the caller's to answer, and the file stays where it is. */
export function readJsonOrQuarantine<T>(
  file: string,
  log: (msg: string) => void,
  parse: (raw: unknown) => T,
  rethrow: (e: unknown) => boolean = () => false,
): T | undefined {
  const text = readText(file);
  if (text === undefined) return undefined;
  try {
    return parse(JSON.parse(text));
  } catch (e) {
    if (rethrow(e)) throw e;
    const broken = `${file}.broken-${Date.now()}`;
    fs.renameSync(file, broken);
    log(`${path.basename(file)} unreadable (${String(e)}); moved to ${broken}`);
    return undefined;
  }
}
