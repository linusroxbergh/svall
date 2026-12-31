import type { HTMLAttributes, Ref } from 'react';
import { lastActive, type Robot } from '@svall/protocol';
import { useApp } from '../hooks.js';
import { contextPctOf, isUnread, statusName, statusOf } from '../selectors.js';
import { theme } from '../theme.js';
import { ago, linkText } from './tokenText.js';

const accent = (status: string): string => `var(--${status})`;

// compact: the board's, beside a card that already shows the name, status and island; `room` the most height it may take,
// and `body` the pointer handlers of a cut card's body, which alone takes the pointer, to scroll
type Props = { c: Robot; x: number; y: number; flip: boolean; compact?: boolean; room?: number; ref?: Ref<HTMLDivElement>; body?: HTMLAttributes<HTMLDivElement> };

const LINKS = 3;

export function HoverCard({ c, x, y, flip, compact = false, room, ref, body }: Props) {
  const status = useApp((s) => statusOf(c, s.fleet, s.via));
  const pct = contextPctOf(c);
  const at = c.agent ? lastActive(c.agent) : c.shell.lastOutputAt;
  return (
    <div ref={ref} className="hover-card panel" data-testid="hover-card" data-status={status} data-flip={flip} data-compact={compact || undefined} data-cut={room !== undefined || undefined}
      style={{ left: x, top: y, width: theme.hoverCardWidth, ...(compact ? { maxHeight: theme.hoverCardMaxH } : room !== undefined && { maxHeight: room }) }}>
      <div className="top">
        <span className="hname">{c.name}</span>
        {!compact && <span className="hst" style={{ color: accent(status) }}>{statusName(status)}{isUnread(c) ? ' · unread' : ''}</span>}
      </div>
      <div className="hbody" {...body}>
        {c.note && <div className="task">{c.note}</div>}
        {pct !== undefined && (
          <div className="meter"><i style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: accent(status) }} /></div>
        )}
        <div className="rows">
          <div className="row">Context used<b className="tnum">{pct === undefined ? '—' : `${Math.round(pct)}%`}</b></div>
          <div className="row">Branch<b>{c.repo ? <><span className="mono">{c.repo.branch}</span>{c.repo.isWorktree && <span className="badge">Worktree</span>}</> : '—'}</b></div>
          <div className="row">Last activity<b className="tnum">{ago(at)} ago</b></div>
        </div>
        {c.context.length > 0 && (
          <div className="pills">
            {(compact ? c.context.slice(0, LINKS) : c.context).map((l, i) => <span key={`${l.ref}-${i}`} className="pill xs lp"><span className="clip-head">{linkText(l)}</span></span>)}
            {compact && c.context.length > LINKS && <span className="pill xs" data-testid="hover-card-more">+{c.context.length - LINKS}</span>}
          </div>
        )}
      </div>
      {!compact && <div className="hint">Double-click to open</div>}
    </div>
  );
}
