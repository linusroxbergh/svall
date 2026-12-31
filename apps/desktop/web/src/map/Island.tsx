import { type Island as IslandModel } from '@svall/protocol';
import { useMemo } from 'react';
import { memoByValue } from '../hooks.js';
import { Caret } from '../icons.js';
import { theme } from '../theme.js';
import { coastPath } from './coast.js';
import { GrassTexture } from './GrassTexture.js';
import { LandTexture } from './LandTexture.js';
import { Seabed, Waterline } from './Relief.js';
import type { HoldHandlers, PointerHandlers } from './types.js';

// the pill sits at the top of the reserved band, clearing a selected card on the top row
const LABEL_OFFSET = theme.bounds.top * theme.cell;

export const Island = memoByValue(function Island({
  island, count, hot, selected, dragging, settling, hover, offset, gripOffset, onNew, onToggle, onMenu, onSelect, land, label, handle, hold,
}: {
  island: IslandModel;
  count: number;
  hot: boolean;
  selected: boolean;
  dragging: boolean;
  settling: boolean;
  hover: boolean;
  offset?: { x: number; y: number };
  gripOffset?: { x: number; y: number };
  onNew(): void;
  onToggle(): void;
  onMenu(e: React.MouseEvent): void;
  onSelect?: () => void;
  land: PointerHandlers;
  label: PointerHandlers;
  handle: PointerHandlers;
  hold: HoldHandlers;
}) {
  const { cell, pad } = theme;
  const fw = island.size.w * cell, fh = island.size.h * cell;
  const bw = fw + pad * 2, bh = fh + pad * 2;
  const cx = bw / 2, cy = bh / 2;
  const seed = String(island.seed);
  const sand = useMemo(() => coastPath(island.size.w * cell, island.size.h * cell, seed, 0), [island.size.w, island.size.h, seed]);
  const grass = useMemo(() => coastPath(island.size.w * cell, island.size.h * cell, seed, -4), [island.size.w, island.size.h, seed]);
  const gid = `g-${island.id}`, sid = `s-${island.id}`;

  return (
    <div
      className="island"
      data-hot={hot}
      data-selected={selected}
      data-dragging={dragging}
      data-settling={settling}
      data-drop={`island:${island.id}`}
      data-drop-hover={hover}
      onContextMenu={onMenu}
      style={{ left: `calc(${island.position.x * cell - pad}px * var(--ms))`, top: `calc(${island.position.y * cell - pad}px * var(--ms))`, width: bw, height: bh,
        '--ox': offset && `${offset.x}px`, '--oy': offset && `${offset.y}px` } as React.CSSProperties}
    >
      <svg data-testid={`island-${island.id}`} width={bw} height={bh} viewBox={`0 0 ${bw} ${bh}`}>
        <defs>
          <radialGradient id={gid} cx="40%" cy="30%" r="76%">
            <stop offset="0" stopColor="var(--grass-hi)" />
            <stop offset="1" stopColor="var(--grass)" />
          </radialGradient>
          <linearGradient id={sid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--sand-lite)" />
            <stop offset="1" stopColor="var(--sand-deep)" />
          </linearGradient>
        </defs>
        <Seabed sand={sand} cx={cx} cy={cy} bank="var(--bank)" />
        <g {...land} {...hold} style={{ pointerEvents: 'visiblePainted' }}>
          <path className="land" d={sand} fill={`url(#${sid})`} />
          <path className="land grass" d={grass} fill={`url(#${gid})`} stroke="var(--shore)" strokeWidth="1" />
        </g>
      </svg>
      <GrassTexture seed={seed} shape={grass} w={fw} h={fh} />
      <LandTexture shape={sand} />
      <svg className="waterline" width={bw} height={bh} viewBox={`0 0 ${bw} ${bh}`}><Waterline sand={sand} /></svg>
      {/* a hidden island leaves the map; the sidebar is where it comes back */}
      <div className="ilabel" data-testid={`island-label-${island.id}`} style={{ top: pad - LABEL_OFFSET }} {...label} {...hold}>
        <button className="ib xs itog" data-testid={`island-toggle-${island.id}`} data-tip="Collapse island" aria-label={`Collapse ${island.name}`}
          onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onClick={onToggle}><Caret dir="up" /></button>
        {/* the pointer picks the island through the label, the keys through its name */}
        <b {...(onSelect && { tabIndex: 0, role: 'button', 'aria-label': `Select ${island.name}`, 'data-testid': `island-pick-${island.id}`,
          onKeyDown: (e: React.KeyboardEvent) => { if ((e.key === 'Enter' || e.key === ' ') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); onSelect(); } } })}>{island.name}</b>
        <span className="ct">{count}</span>
      </div>
      <button
        className="inew"
        data-testid={`island-new-${island.id}`}
        data-empty={count === 0}
        aria-label={`New robot on ${island.name}`}
        style={count === 0 ? { left: pad + fw / 2, top: pad + fh / 2 } : { left: pad + fw - 8, top: pad - 4 }}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={onNew}
        {...hold}
      >
        + New robot
      </button>
      <div
        className="ihandle"
        data-testid={`handle-${island.id}`}
        data-tip="Resize"
        style={{ left: pad + fw - 6, top: pad + fh - 6,
          translate: gripOffset ? `${gripOffset.x}px ${gripOffset.y}px` : undefined }}
        {...handle}
        {...hold}
      />
    </div>
  );
});
