import { useEffect, useRef } from 'react';
import type { Robot } from '@svall/protocol';
import { memoByValue, stop } from './hooks.js';
import { Ask, Crown, Eye, Hand, More, Pr, Shell } from './icons.js';
import { asksText, MachineLine, MONITORING, reviewText, SHELL_RUNNING } from './indicators.js';
import { figureOf, figureUrl } from './portraits.js';
import { contextPctOf, inReview, isMonitoring, isShellRunning, isUnread, mainPr, statusName, type DisplayStatus } from './selectors.js';

// the context ring's circumference, at the radius its SVG draws
const RING = 2 * Math.PI * 5;

// Return or a click away saves a changed name, Escape keeps the old one
export function NameInput({ name, className, testid, onSave, onDone }: { name: string; className: string; testid: string; onSave(name: string): void; onDone(): void }) {
  return (
    <input className={className} autoFocus defaultValue={name} aria-label={`Rename ${name}`} data-testid={testid}
      onFocus={(e) => e.currentTarget.select()} onClick={stop} onDoubleClick={stop} onPointerDown={stop}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); onDone(); } }}
      onBlur={(e) => {
        const next = e.currentTarget.value.trim();
        if (next && next !== name) onSave(next);
        onDone();
      }} />
  );
}

/** A robot on the board: two lines kept for the name and two for the note, so every card is one size, but one on a worker is a band taller. */
export const BoardCard = memoByValue(function BoardCard({ c, status, machine, island, placing, selected, arrived, dragging, lifted, fileHover, renaming, onRename, onRenamed, onMore, on }: {
  c: Robot;
  status: DisplayStatus;
  // the worker a placed robot runs on
  machine?: string;
  // the robot's island, left out while the board shows a single island
  island?: string;
  // the scribe places robots, so a card placed by hand is one it leaves be
  placing?: boolean;
  selected: boolean;
  arrived: boolean;
  // the card's place in its column while it is dragged, and the copy that follows the pointer
  dragging?: boolean;
  lifted?: boolean;
  // a file from Finder over it
  fileHover?: boolean;
  // the name is a field while the menu's Rename edits it
  renaming?: boolean;
  onRename?(name: string): void;
  onRenamed?(): void;
  // the card's ⋯, which opens its menu at the button
  onMore?(button: Element): void;
  on?: Pick<React.HTMLAttributes<HTMLElement>, 'onPointerDown' | 'onClick' | 'onDoubleClick' | 'onContextMenu' | 'onPointerEnter' | 'onPointerLeave' | 'onPointerOver'>;
}) {
  const pct = contextPctOf(c);
  const pr = inReview(c) ? mainPr(c) : undefined;
  const unread = isUnread(c);
  const asks = c.asks?.open.length ?? 0;
  const ref = useRef<HTMLElement>(null);
  // a card the keys or the sidebar select comes into its column's view; one under the pointer stays put, so a double click lands twice
  useEffect(() => { if (selected && !ref.current?.matches(':hover')) ref.current?.scrollIntoView({ block: 'nearest' }); }, [selected]);
  // the keys that move the selection move the focus with it while it is on the board's cards
  useEffect(() => { if (selected && document.activeElement?.closest('.kc') && document.activeElement !== ref.current) ref.current?.focus({ preventScroll: true }); }, [selected]);
  return (
    <article ref={ref} className="kc" aria-label={`${c.name}, ${statusName(status)}`} tabIndex={selected && !lifted ? 0 : -1} data-testid={lifted ? 'kc-lifted' : `kc-${c.id}`} data-status={status}
      data-selected={selected} data-need={status === 'blocked'} data-unread={unread} data-asks={asks > 0} data-arrived={arrived}
      data-dragging={dragging} data-lifted={lifted}
      {...(!lifted && { 'data-drop': `robot:${c.id}`, 'data-drop-hover': fileHover })} {...on}>
      {machine && <MachineLine name={machine} short className="kc-on" testid={`kc-machine-${c.id}`} />}
      <span className="kc-av"><img src={figureUrl(figureOf(c))} alt="" draggable={false} /></span>
      {renaming
        ? <NameInput name={c.name} className="kb-ren kc-ren" testid={`kc-name-input-${c.id}`} onSave={(name) => onRename?.(name)} onDone={() => onRenamed?.()} />
        : <span className="kc-nm">{c.leader && <Crown />}{c.name}</span>}
      <span className="kc-note">{c.note}</span>
      <span className="kc-ft">
        <span className="kc-st"><i />{statusName(status)}</span>
        {unread && <span className="kc-un">unread</span>}
        {asks > 0 && <span className="kc-ask tnum" data-tip={asksText(asks)} data-testid={`kc-asks-${c.id}`}><Ask size="xs" />{asks}</span>}
        <span className="kc-sp" />
        {island && <span className="kc-isl" data-tip={island} data-testid={`kc-island-${c.id}`}>{island}</span>}
        {pr && <span className="kc-mk" data-kind="review" role="img" aria-label={reviewText(pr)} data-tip={reviewText(pr)} data-testid={`kc-review-${c.id}`}><Pr size="xs" /></span>}
        {isMonitoring(c) && <span className="kc-mk" data-kind="monitor" role="img" aria-label={MONITORING} data-tip={MONITORING} data-testid={`kc-monitor-${c.id}`}><Eye size="xs" /></span>}
        {isShellRunning(c) && <span className="kc-mk" data-kind="shell" role="img" aria-label={SHELL_RUNNING} data-tip={SHELL_RUNNING} data-testid={`kc-shell-${c.id}`}><Shell size="xs" /></span>}
        {placing && c.columnSource === 'manual' && <span className="kc-hand" role="img" aria-label="Placed by hand" data-tip={"Placed by hand\nThe scribe leaves it in this column"} data-testid={`kc-hand-${c.id}`}><Hand /></span>}
        {pct !== undefined && (
          <span className="kc-ring tnum">
            <svg viewBox="0 0 14 14" aria-hidden="true">
              <circle className="kc-track" cx="7" cy="7" r="5" />
              <circle className="kc-fill" cx="7" cy="7" r="5" strokeDasharray={`${(RING * Math.min(100, Math.max(pct, 2))) / 100} ${RING}`} transform="rotate(-90 7 7)" />
            </svg>
            {Math.round(pct)}%
          </span>
        )}
      </span>
      {onMore && <button type="button" className="ib xs kc-more" data-testid={`kc-more-${c.id}`} aria-label={`More actions for ${c.name}`} aria-haspopup="menu" data-tip="More actions"
        onPointerDown={stop} onDoubleClick={stop} onClick={(e) => { e.stopPropagation(); onMore(e.currentTarget); }}><More size="sm" /></button>}
    </article>
  );
});
