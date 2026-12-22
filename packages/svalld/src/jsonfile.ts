import fs from 'node:fs';
import path from 'node:path';
import { InvalidConfig } from './config.js';

/** What `file` holds, read through `parse`; one that does not parse is moved aside and nothing comes back. One the
 *  disk will not give up, or an error `rethrow` accepts, is the caller's to answer, and the file stays where it is. */
export function readJsonOrQuarantine<T>(
  file: string,
  log: (msg: string) => void,
  parse: (raw: unknown) => T,
  rethrow: (e: unknown) => boolean = () => false,
): T | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new InvalidConfig(`${file} cannot be read: ${(e as Error).message}`, { cause: e });
  }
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
