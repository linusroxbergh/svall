import fs from 'node:fs';
import path from 'node:path';
import { writeDurable } from './durable.js';

export const readOrUndefined = (file: string): string | undefined => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
};

export type JsonSettings = { file: string; text?: string; settings: Record<string, unknown> };

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `next`, whose keys keep the order the file's had, as JSON written the way `text` is: its indent, line endings and trailing newline, and only ASCII if it held only ASCII. */
export function formatJsonSettings(text: string | undefined, next: Record<string, unknown>): string {
  if (text === undefined) return `${JSON.stringify(next, null, 2)}\n`;
  const lead = /^[ \t]+(?=")/m.exec(text)?.[0];
  // a file written on one line stays on one; one with nothing nested to tell by gets two spaces
  const indent = lead ?? (/^\{\s*"/.test(text.trim()) && !text.trim().includes('\n') ? undefined : 2);
  let out = JSON.stringify(next, null, indent);
  if (!/[^\x00-\x7f]/.test(text)) out = out.replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  if (text.endsWith('\n')) out += '\n';
  return text.includes('\r\n') ? out.replace(/\n/g, '\r\n') : out;
}

export function readJsonSettings(file: string): JsonSettings {
  if (!fs.existsSync(file)) return { file, settings: {} };
  const text = fs.readFileSync(file, 'utf8');
  try {
    return { file, text, settings: JSON.parse(text) };
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${(e as Error).message}), so nothing was changed; fix it and run again`);
  }
}

/** Throws when `next` changes a file that links to one that is gone or into a folder that cannot be written, such as
 *  home-manager's store, or, unless the file is to be removed, a file that is read-only. */
export function requireWritable(current: JsonSettings, next: Record<string, unknown>, removing = false): void {
  if (same(current.settings, next)) return;
  if (current.text === undefined) {
    if (!fs.lstatSync(current.file, { throwIfNoEntry: false })?.isSymbolicLink()) return;
    throw new Error(`${current.file} links to ${fs.readlinkSync(current.file)}, which does not exist, so nothing was changed; create that file or remove the link, then run again`);
  }
  const real = fs.realpathSync(current.file);
  try {
    fs.accessSync(path.dirname(real), fs.constants.W_OK);
  } catch {
    throw new Error(`${current.file} links to ${real}, whose folder is not writable; make the change in ${real} or replace the link with a regular file, then run again`);
  }
  if (removing) return;
  try {
    fs.accessSync(real, fs.constants.W_OK);
  } catch {
    throw new Error(`${current.file} is read-only, so nothing was changed; make it writable and run again`);
  }
}

const BACKUPS_KEPT = 3;

// setup runs again on every update, so only the newest backups it stamped stay, the one just written among them
function pruneBackups(file: string, backup: string): void {
  const prefix = `${path.basename(file)}.bak-`;
  const old = fs.readdirSync(path.dirname(file))
    .filter((f) => f.startsWith(prefix) && /^\d{13}$/.test(f.slice(prefix.length)) && f !== path.basename(backup))
    .sort().slice(0, -(BACKUPS_KEPT - 1));
  for (const f of old) fs.rmSync(path.join(path.dirname(file), f), { force: true });
}

// an unchanged file is left as it is, so repeated runs leave no pile of backups
export function writeJsonSettings(current: JsonSettings, next: Record<string, unknown>, what: string): string[] {
  if (same(current.settings, next)) return [];
  requireWritable(current, next);
  const done: string[] = [];
  // a linked file (stow, home-manager) is written where it points, with the mode it had
  let file = current.file;
  let mode: number | undefined;
  if (current.text !== undefined) {
    file = fs.realpathSync(current.file);
    mode = fs.statSync(file).mode & 0o777;
    const backup = `${current.file}.bak-${Date.now()}`;
    fs.writeFileSync(backup, current.text, { mode });
    fs.chmodSync(backup, mode);
    pruneBackups(current.file, backup);
    done.push(`backup -> ${backup}`);
  }
  fs.mkdirSync(path.dirname(current.file), { recursive: true });
  writeDurable(file, Buffer.from(formatJsonSettings(current.text, next)), { mode: mode ?? 0o644 });
  // the umask narrows the mode a file is created with, so the one it had is set again
  if (mode !== undefined) fs.chmodSync(file, mode);
  done.push(`${what} -> ${current.file}`);
  return done;
}
