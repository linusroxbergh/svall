import type { Ask, Asks } from '@svall/protocol';

/** The four states of a robot's Asks pane: nothing open nor sent, a draft, a message sent, and its reply. */
export type AsksView = 'empty' | 'drafting' | 'sent' | 'replied';

// a failed send has its text back in the box
export const asksView = (a?: Asks): AsksView =>
  !a || (!a.open.length && !a.sent) ? 'empty' : a.sent?.reply ? 'replied' : a.sent && a.sent.delivery !== 'failed' ? 'sent' : 'drafting';

export type AskRow = { kind: 'raised'; at: number } | { kind: 'open'; ask: Ask } | { kind: 'settled'; n: number; label: string };

/** The pane's list by number, settled asks among the open, each run of open asks raised at one time under one line. */
export function askRows(a: Asks): AskRow[] {
  const n = (r: Exclude<AskRow, { kind: 'raised' }>) => (r.kind === 'open' ? r.ask.n : r.n);
  const all = [
    ...a.open.map((ask) => ({ kind: 'open', ask }) as const),
    ...(a.settled ?? []).map(({ n: num, label }) => ({ kind: 'settled', n: num, label }) as const),
  ].sort((x, y) => n(x) - n(y));
  const rows: AskRow[] = [];
  let at: number | undefined;
  for (const r of all) {
    if (r.kind === 'open' && r.ask.at !== at) rows.push({ kind: 'raised', at: (at = r.ask.at) });
    rows.push(r);
  }
  return rows;
}

/** Text with what backticks hold marked as code; an unpaired backtick stays as it is. */
export function codeSpans(text: string): { text: string; code: boolean }[] {
  const parts = text.split('`');
  if (parts.length % 2 === 0) parts.splice(-2, 2, `${parts.at(-2)}\`${parts.at(-1)}`);
  return parts.map((t, i) => ({ text: t, code: i % 2 === 1 })).filter((p) => p.text);
}

export function sinceWords(at: number, now = Date.now()): string {
  const m = Math.floor(Math.max(0, now - at) / 60_000);
  const say = (k: number, unit: string) => `${k} ${unit}${k === 1 ? '' : 's'} ago`;
  return m < 1 ? 'just now' : m < 60 ? say(m, 'minute') : m < 1440 ? say(Math.floor(m / 60), 'hour') : say(Math.floor(m / 1440), 'day');
}
