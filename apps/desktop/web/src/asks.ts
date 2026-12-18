import type { Ask, Asks } from '@svall/protocol';

/** The four states of a robot's Asks pane: nothing open nor sent, a draft, a message sent, and its reply. */
export type AsksView = 'empty' | 'drafting' | 'sent' | 'replied';

// a failed send has its text back in the box
export const asksView = (a?: Asks): AsksView =>
  !a || (!a.open.length && !a.sent) ? 'empty' : a.sent?.reply ? 'replied' : a.sent && a.sent.delivery !== 'failed' ? 'sent' : 'drafting';

export type AskRow = { kind: 'raised'; at: number } | { kind: 'open'; ask: Ask } | { kind: 'settled'; n: number; label: string };

/** The pane's list by number, settled asks among the open, each run raised in one minute, as the line shows it, under one line above its first row. */
export function askRows(a: Asks): AskRow[] {
  const all = [
    ...a.open.map((ask) => ({ n: ask.n, at: ask.at, row: { kind: 'open', ask } as const })),
    ...(a.settled ?? []).map(({ n, label, at }) => ({ n, at, row: { kind: 'settled', n, label } as const })),
  ].sort((x, y) => x.n - y.n);
  const rows: AskRow[] = [];
  let minute: number | undefined;
  for (const r of all) {
    const m = Math.floor(r.at / 60_000);
    if (m !== minute) rows.push({ kind: 'raised', at: r.at });
    minute = m;
    rows.push(r.row);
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
