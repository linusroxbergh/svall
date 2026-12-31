import type { Cell, Robot, ContextItem } from '@svall/protocol';
import { memoByValue } from '../hooks.js';
import { Ask, Crown, Bot, Eye, Pr, Shell } from '../icons.js';
import { asksText, MachineLine, MONITORING, reviewText, SHELL_RUNNING, subagentsText } from '../indicators.js';
import { contextPctOf, inReview, isMonitoring, isShellRunning, isUnread, mainPr, subagentCount, type DisplayStatus } from '../selectors.js';
import { LinkIcon } from './LinkIcon.js';
import { Figure } from './Figure.js';
import { figureOf } from '../portraits.js';
import { theme, tokenPx } from '../theme.js';
import { TIPPED } from '../tipped.js';
import { seedNum } from './coast.js';
import { HINT_LABEL, hintText, statusWord } from './tokenText.js';
import type { PointerHandlers } from './types.js';

const RAIL_MAX = 3;

function footInner(c: Robot, status: DisplayStatus, word: string | undefined, failed: string | undefined) {
  return (
    <>
      {word && <span className="sw" data-status={status}>{word}</span>}
      {failed && <span className="sw" data-testid={`token-resume-error-${c.id}`} data-tip={failed} style={{ background: 'var(--blocked)', color: 'var(--ink-on-blocked)' }}>resume failed</span>}
      {c.hint && <span className="sw" data-testid={`token-hint-${c.id}`} data-tip={hintText(c)} style={{ background: 'var(--blocked)', color: 'var(--ink-on-blocked)' }}>{HINT_LABEL}</span>}
    </>
  );
}

export const Token = memoByValue(function Token({
  c, status, world, links, selected, dragging, settling, hover, offset, failed, machine, pointer, onHoverStart, onHoverEnd, onOpen, onLink, onMenu,
}: {
  c: Robot;
  status: DisplayStatus;
  // the link chips on the card's right edge
  links?: boolean;
  world: Cell;
  selected: boolean;
  dragging: boolean;
  settling?: boolean;
  hover: boolean;
  offset?: { x: number; y: number };
  // why this robot could not resume, from the app's store; the landing page has none
  failed?: string;
  // the worker a placed robot runs on
  machine?: string;
  pointer: PointerHandlers;
  onHoverStart(): void;
  onHoverEnd(): void;
  onOpen(): void;
  onLink(item: ContextItem, robotId: string, at: { x: number; y: number }): void;
  onMenu(e: React.MouseEvent): void;
}) {
  const word = statusWord(status);
  // the rail holds RAIL_MAX chips; past that the last one counts the rest
  const shown = c.context.length > RAIL_MAX ? c.context.slice(0, RAIL_MAX - 1) : c.context;
  const hidden = c.context.slice(shown.length);
  const cls = dragging ? 'tok drag' : 'tok';
  const review = inReview(c) ? mainPr(c) : undefined;
  const monitor = isMonitoring(c);
  const shell = isShellRunning(c);
  const subs = subagentCount(c);
  const asks = c.asks?.open.length ?? 0;
  const pct = contextPctOf(c);
  const figure = figureOf(c);
  return (
    <div
      className={cls}
      data-testid={`token-${c.id}`}
      data-status={status}
      data-selected={selected}
      data-unread={isUnread(c)}
      data-drop={`robot:${c.id}`}
      data-drop-hover={hover}
      data-settling={settling}
      style={{
        left: `calc(${(world.x + 0.5) * theme.cell}px * var(--ms))`,
        top: `calc(${(world.y + 0.5) * theme.cell}px * var(--ms))`,
        ['--ox' as string]: offset && `${offset.x}px`,
        ['--oy' as string]: offset && `${offset.y}px`,
        ['--tok' as string]: `${theme.token.unit}px`,
        ['--card-w' as string]: `${tokenPx.w}px`,
        ['--card-h' as string]: `${tokenPx.h}px`,
        ['--grain' as string]: `${Math.round(seedNum(c.id) * 96)}px ${Math.round(seedNum(c.id + '~') * 96)}px`,
      }}
      {...pointer}
      // a control with a tip of its own shows the tip alone
      onPointerEnter={(e) => { if (!(e.target as Element).closest(TIPPED)) onHoverStart(); }}
      onPointerOver={(e) => { if ((e.target as Element).closest(TIPPED)) onHoverEnd(); }}
      onPointerLeave={onHoverEnd}
      onContextMenu={onMenu}
    >
      <div className="card">
        {machine && <MachineLine name={machine} short className="mach" testid={`token-machine-${c.id}`} />}
        <div className="edge">{pct !== undefined && <i style={{ width: `${pct}%` }} />}</div>
        <div className="nm"><span>{c.leader && <Crown />}{c.name}</span></div>
        <Figure n={figure} />
        <button
          type="button"
          className="foot"
          data-testid={`token-term-${c.id}`}
          data-tip="Open terminal"
          aria-label={`Open ${c.name}'s terminal`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); onOpen(); }}
        >
          {footInner(c, status, word, failed)}
          <svg className="tg" viewBox="0 0 10 9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M1.4 1.6 4 4.4 1.4 7.2" />
            <path d="M5.8 7.2h2.8" />
          </svg>
        </button>
      </div>
      {(review || monitor || shell || subs > 0 || asks > 0) && (
        <span className="corner">
          <span className="marks">
            {asks > 0 && <span className="mark ask" role="img" data-tip={asksText(asks)} aria-label={asksText(asks)} data-testid={`token-asks-${c.id}`}><Ask /><b>{asks}</b></span>}
            {review && (
              <button
                type="button"
                className="mark review"
                data-testid={`token-review-${c.id}`}
                data-tip={reviewText(review)}
                aria-label={reviewText(review)}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onLink(review, c.id, { x: e.clientX, y: e.clientY });
                }}
              >
                <Pr />
              </button>
            )}
            {monitor && <span className="mark monitor" role="img" aria-label={MONITORING} data-tip={MONITORING} data-testid={`token-monitor-${c.id}`}><Eye /></span>}
            {shell && <span className="mark shell" role="img" aria-label={SHELL_RUNNING} data-tip={SHELL_RUNNING} data-testid={`token-shell-${c.id}`}><Shell /></span>}
          </span>
          {subs > 0 && (
            <span className="marks left">
              <span className="mark subs" role="img" data-tip={subagentsText(subs)} aria-label={subagentsText(subs)} data-testid={`token-subs-${c.id}`}>
                <Bot /><b>{subs}</b>
              </span>
            </span>
          )}
        </span>
      )}
      {links && c.context.length > 0 && (
        <div className="rail">
          {shown.map((l, i) => (
            <button
              key={`${l.ref}-${i}`}
              type="button"
              className="chip lk"
              data-tip={l.ref}
              aria-label={l.label || l.ref}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onLink(l, c.id, { x: e.clientX, y: e.clientY });
              }}
            >
              <LinkIcon item={l} />
            </button>
          ))}
          {hidden.length > 0 && (
            <span className="chip more" data-tip={hidden.map((l) => `• ${l.label || l.ref}`).join('\n')} data-testid={`token-more-${c.id}`}>
              +{hidden.length}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
