import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Robot, Island } from '@svall/protocol';
import { app } from '../boot.js';
import { useApp } from '../hooks.js';
import { isPlaced } from '../placement.js';
import { theme, tokenPx } from '../theme.js';
import { homeBox, homeCellToScreen } from './home.js';
import { HoverCard } from './HoverCard.js';
import { cellSize, sharedCardScale, worldCell, worldToScreen, type Layout } from './layout.js';
import type { Placement } from './resources.js';

// how far a hovered card rises, matching `.tok:hover .card` in map.css
const HOVER_LIFT = 6;

/** The robot whose hover card shows, after a moment over its token, and the island hot under the pointer. */
export function useHover(delayMs: number = theme.hoverDelayMs) {
  const [hover, setHover] = useState<string>();
  const [hotIsland, setHotIsland] = useState<string>();
  const hotRef = useRef<string>(undefined);
  hotRef.current = hotIsland;
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hotTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // an island is hot under the pointer (footprint plus its coast) and stays hot for a grace period, so the pointer can cross water to its label or grip
  const holdIsland = (id: string) => { clearTimeout(hotTimer.current); setHotIsland(id); };
  const releaseIsland = (id: string) => {
    clearTimeout(hotTimer.current);
    hotTimer.current = setTimeout(() => setHotIsland((h) => (h === id ? undefined : h)), theme.islandHotGraceMs);
  };
  useEffect(() => () => { clearTimeout(hotTimer.current); clearTimeout(hoverTimer.current); }, []);

  const start = (id: string) => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setHover(id), delayMs);
  };
  // a card cut to the view scrolls, so it stays a moment for the pointer to cross to it, and while the pointer is on it
  const cut = useRef(false);
  const end = () => {
    clearTimeout(hoverTimer.current);
    if (cut.current) hoverTimer.current = setTimeout(() => setHover(undefined), theme.islandHotGraceMs);
    else setHover(undefined);
  };
  const hold = () => clearTimeout(hoverTimer.current);
  // one overlay at a time: a menu sends the hover card away and keeps it away while it stands
  const menu = useApp((s) => s.menu !== undefined);
  useEffect(() => { if (menu) end(); }, [menu]);
  return { hover: menu ? undefined : hover, hotIsland, hotRef, holdIsland, releaseIsland, start, end, cut, hold };
}

type Hold = Pick<ReturnType<typeof useHover>, 'cut' | 'hold' | 'end'>;

export function HoverLayer({ c, island, layout, place, host, hov }: { c: Robot; island: Island; layout: Layout; place: Placement; host: { w: number; h: number }; hov: Hold }) {
  const via = useApp((s) => s.via);
  const ref = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState<number>();
  // its height uncut: a cut card's note holds what it does not show
  useLayoutEffect(() => {
    const el = ref.current, note = el?.querySelector('.task');
    if (el) setTall(el.offsetHeight + (note ? note.scrollHeight - note.clientHeight : 0));
  }, [c]);
  const room = useRef<number>(undefined);
  useLayoutEffect(() => { hov.cut.current = room.current !== undefined; });
  useEffect(() => () => { hov.cut.current = false; }, []);
  if (island.collapsed) return null;
  const onHome = island.kind === 'home';
  const box = onHome ? homeBox(island, host, place.homeShift, place.homeScale) : undefined;
  const size = box ? box.cell : cellSize(layout);
  const p = box ? homeCellToScreen(box, c.cell) : worldToScreen(layout, worldCell(island.position, c.cell));
  const w = theme.hoverCardWidth;
  const cx = p.x + size / 2;
  // a token is drawn at the cards' scale, hover lift and all
  const k = sharedCardScale(layout.scale, place.homeScale);
  // the token's top edge on screen, over the band a robot on a worker wears above its card
  const band = isPlaced(c, via) ? theme.token.band * theme.token.unit : 0;
  const top = p.y + size / 2 - (tokenPx.h * 0.48 + band + HOVER_LIFT) * k;
  const bottom = p.y + size / 2 + (tokenPx.h * 0.52 - HOVER_LIFT) * k;
  // above the token where the card fits under the view's bar, else below, else beside it at full height; only a card taller
  // than the view is cut, on the roomiest of those
  const gap = 12, edge = 14, half = (tokenPx.w * k) / 2;
  const above = top - 2 * gap - theme.barH, below = host.h - bottom - 2 * gap, whole = host.h - theme.barH - 2 * gap;
  const right = cx + half + gap, left = cx - half - gap - w;
  const side = right + w <= host.w - edge ? right : left >= edge ? left : undefined;
  const need = tall ?? theme.hoverCardMaxH;
  const over = { x: Math.max(edge, Math.min(host.w - w - edge, cx - w / 2)), y: top - gap, flip: false, room: above };
  const under = { ...over, y: bottom + gap, flip: true, room: below };
  const beside = side === undefined ? undefined
    : { x: side, y: Math.max(theme.barH + gap, Math.min(host.h - gap - need, p.y + size / 2 - need / 2)), flip: true, room: whole };
  const at = need <= above ? over : need <= below ? under : beside && need <= whole ? beside
    : [over, under, ...(beside ? [beside] : [])].reduce((a, b) => (b.room > a.room ? b : a));
  room.current = need > at.room ? Math.max(0, at.room) : undefined;
  return (
    <HoverCard ref={ref} c={c} flip={at.flip} room={room.current} x={at.x} y={at.y}
      on={room.current === undefined ? undefined : {
        onPointerEnter: hov.hold, onPointerLeave: hov.end, onPointerDown: (e) => e.stopPropagation(), onWheel: (e) => e.stopPropagation(),
        onDoubleClick: (e) => { e.stopPropagation(); app.store.getState().focus(c.id); },
      }} />
  );
}
