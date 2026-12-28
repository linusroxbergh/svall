import { stripVTControlCharacters } from 'node:util';
import { redact } from './retro/redact.js';

/** One short line for a report. Redact before clipping, omit pasted code and mask credential-like prose too. */
export function reportLine(text: string): string {
  const plain = stripVTControlCharacters(text).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\ud800-\udfff]/gu, '\ufffd');
  const line = oneLine(redact(plain)
    .replace(/(?:```|~~~)[\s\S]*/g, '[code omitted]')
    .replace(/\b(?:bearer|Basic(?=\s+[\w+/]{12,}))\s+\S+/gi, value => {
      // Ordinary prose can look like Basic auth. A decoded Basic credential always contains a colon.
      if (/^basic [a-z]+$/i.test(value) && !Buffer.from(value.slice(6), 'base64').includes(58)) return value;
      return '[redacted]';
    })
    // A value in Markdown backticks, on the next line or inside an unfinished quote may have
    // escaped the assignment matcher. Give up the remaining preview when in doubt.
    .replace(/\b(?![\w-]+\.(?:[jt]sx?|go|py|rs)\b)(?:[\w-]{0,64}[_-])?(?:password|passwd|passphrase|api[ _-]?key|token|secret|credential|cookie|authorization)\b(?=\s*\S)(?![ \t]*[:=][ \t]*\[redacted\])[\s\S]*/i, '[redacted]')
    .replace(/\b[a-z][\w+.-]*:\/\/\S*[?@#]\S*/gi, '[redacted]'));
  return line.length <= 240 ? line : line.slice(0, 239).replace(/[\ud800-\udbff]$/, '') + '…';
}

/** A string as one shell word, whatever it holds. */
export const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The string a single-quoted shell word stands for; any other word as it is. */
export const unshq = (s: string): string =>
  (s.startsWith("'") && s.endsWith("'") ? s.slice(1, -1).replace(/'\\''/g, "'") : s);

export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
