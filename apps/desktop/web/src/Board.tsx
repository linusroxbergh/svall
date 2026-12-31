import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { placingOn, type FleetState, type Robot } from '@svall/protocol';
import { addColumn, newRobotOn, newRobotTarget, placeRobot, renameColumn, reorderColumn, saveRobot, setPlacing } from './actions.js';
import { app, deps } from './boot.js';
import { BoardCard, NameInput } from './BoardCard.js';
import { useApp, useMore } from './hooks.js';
import { Caret, Grip, More, Place, Plus } from './icons.js';
import { cardRect } from './map/card.js';
import { useHover } from './map/hover.js';
import { HoverCard } from './map/HoverCard.js';
import { TerminalCard } from './map/TerminalCard.js';
import { columnMenu, menuAt, placingMenu, robotActions, robotMenu } from './menus.js';
import { frozenLine, machineOf } from './placement.js';
import { boardColumns, islandsSorted, needYou, placesOf, robotsOf, scribePlaces, statusOf, wantsUser, type BoardColumn } from './selectors.js';
import { COLUMN_SECTION } from './store/index.js';
import { theme } from './theme.js';
import { TIPPED } from './Tips.js';
import { Toast, toastCorner } from './Toast.js';
import { ViewSwitch } from './ViewSwitch.js';

// one island, the open ones, or with neither every island
type Filter = { island?: string; open: boolean; needsYou: boolean };
// the card a drag carries, where the pointer holds it, and the column under the pointer
type Lift = { id: string; from: string; x: number; y: number; dx: number; dy: number; w: number; h: number; over?: string };
// the column a grip drag carries, and the side of the column under the pointer it would land on
type Shift = { id: string; over?: { id: string; after: boolean } };

// a collapsed column is the page's to remember, not the fleet's
const shutKey = (id: string) => COLUMN_SECTION + id;

const columnAt = (x: number, y: number): Element | undefined => document.elementFromPoint(x, y)?.closest('[data-col]') ?? undefined;

// a press that travels theme.board.dragPx is a drag, which `move` follows and `end` closes, dropped or called off by Escape;
// a shorter one stays a click
function track(e: React.PointerEvent, move: (m: PointerEvent) => void, end: (dropped: boolean) => void): void {
  if (e.button !== 0) return;
  const x0 = e.clientX, y0 = e.clientY;
  let dragging = false;
  const onMove = (m: PointerEvent) => {
    if (!dragging && Math.hypot(m.clientX - x0, m.clientY - y0) < theme.board.dragPx) return;
    dragging = true;
    move(m);
  };
  const finish = (dropped: boolean) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    if (!dragging) return;
    // the click a drag ends on is not a click on what it ends over
    const swallow = (c: MouseEvent) => c.stopPropagation();
    window.addEventListener('click', swallow, true);
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    end(dropped);
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  const onKey = (k: KeyboardEvent) => { if (dragging && k.key === 'Escape') { k.stopPropagation(); finish(false); } };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey, true);
}

// when each robot arrived in the column it sits in, for those that moved or joined the fleet while the board was up
function useArrivals(f: FleetState): ReadonlyMap<string, number> {
  const places = useRef<Map<string, string>>(undefined);
  const at = useRef(new Map<string, number>());
  return useMemo(() => {
    const now = placesOf(f);
    if (places.current) for (const [id, k] of now) if (places.current.get(id) !== k) at.current.set(id, Date.now());
    places.current = now;
    return new Map(at.current);
  }, [f]);
}

function useSize(ref: React.RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return size;
}

// a robot the board has just dropped somewhere sits there before the fleet says so
const placed = (f: FleetState, p: { id: string; column: string } | undefined): FleetState =>
  (p && f.robots[p.id] ? { ...f, robots: { ...f.robots, [p.id]: { ...f.robots[p.id], column: p.column } } } : f);

/** A column's robots scroll under a fade that shows only while more of them lie below. */
function Body({ children, onScroll }: { children: React.ReactNode; onScroll(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, read] = useMore(ref, 'y');
  return <div ref={ref} className="kb-col-body" data-more={more} onScroll={() => { read(); onScroll(); }}>{children}</div>;
}

export function Board() {
  const ground = useRef<HTMLDivElement>(null);
  const fleet = useApp((s) => s.fleet);
  const via = useApp((s) => s.via);
  const selectedId = useApp((s) => s.selectedId);
  const card = useApp((s) => s.card);
  const cardSize = useApp((s) => s.cardSize);
  const halfCard = useApp((s) => s.halfCard);
  const rail = useApp((s) => (s.sidebarOpen ? 0 : theme.cell));
  const sections = useApp((s) => s.sections);
  const dropHover = useApp((s) => s.dropHover);
  const placing = useApp((s) => scribePlaces(s.fleet));
  const placingNow = useApp((s) => s.placingNow);
  const placeState = placingNow ? 'placing…' : placing ? 'scribe' : 'off';
  const toastShown = useApp((s) => s.settings.boardToastShown);
  const [filter, setFilter] = useState<Filter>({ open: true, needsYou: false });
  const [renaming, setRenaming] = useState<string>();
  const [renamingRobot, setRenamingRobot] = useState<string>();
  const [pending, setPending] = useState<{ id: string; column: string }>();
  const [lift, setLift] = useState<Lift>();
  // the cards keep the handlers of the render that drew them, so theirs read the drag here
  const lifting = useRef(false);
  lifting.current = Boolean(lift);
  const [shift, setShift] = useState<Shift>();
  const size = useSize(ground);
  const hov = useHover(theme.boardHoverDelayMs);
  const hoverRect = useRef<DOMRect>(undefined);

  const shown = useMemo(() => placed(fleet, pending), [fleet, pending]);
  const arrived = useArrivals(shown);
  const island = filter.island && fleet.islands[filter.island] ? filter.island : undefined;
  const open = (c: Robot) => !fleet.islands[c.islandId]?.collapsed;
  const openOn = !island && filter.open;
  const inIsland = (c: Robot) => (island ? c.islandId === island : !openOn || open(c));
  const islandOf = (c: Robot) => (island ? undefined : fleet.islands[c.islandId]?.name);
  const cols = boardColumns(shown, (c) => inIsland(c) && (!filter.needsYou || wantsUser(c, fleet, via)), arrived);
  // the columns with robots the filters hide
  const held = new Set(placesOf(shown).values());
  const all = Object.values(fleet.robots);
  const needs = all.filter((c) => inIsland(c) && wantsUser(c, fleet, via)).length;
  const now = Date.now();
  const crewed = all.length > 0;

  // the first board this Mac draws with robots says where they all start, and offers the scribe; a board drawn
  // while an ask is up or the scribe places robots counts as its showing, crewed or not
  useEffect(() => {
    if (toastShown) return;
    const s = app.store.getState();
    const offered = s.fleet.scribeAsk || s.fleet.placingAsk || placingOn(s.fleet);
    if (!offered && !crewed) return;
    s.setSettings({ boardToastShown: true });
    if (offered) return;
    s.showToast(`Every robot starts in ${s.fleet.columns[0].name}.`, 'ok', { label: 'Let the scribe place them', run: () => setPlacing(deps(), true) }, true);
  }, [toastShown, crewed]);

  const drop = (id: string, column: string) => {
    setPending({ id, column });
    void placeRobot(deps(), id, column).finally(() => setPending((p) => (p?.id === id ? undefined : p)));
  };
  const liftCard = (e: React.PointerEvent, c: Robot, from: string) => {
    const r = e.currentTarget.getBoundingClientRect();
    const base = { id: c.id, from, dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height };
    let last: Lift | undefined;
    let refusal = frozenLine(app.store.getState(), c.id);
    const frozen = refusal !== undefined;
    track(e, (m) => {
      hov.end();
      if (frozen) {
        if (refusal) app.store.getState().showToast(refusal);
        refusal = undefined;
        return;
      }
      last = { ...base, x: m.clientX, y: m.clientY, over: columnAt(m.clientX, m.clientY)?.getAttribute('data-col') ?? undefined };
      setLift(last);
    }, (dropped) => {
      setLift(undefined);
      if (dropped && last?.over && last.over !== from) drop(c.id, last.over);
    });
  };
  const liftColumn = (e: React.PointerEvent, id: string) => {
    e.stopPropagation();
    let last: Shift | undefined;
    track(e, (m) => {
      const el = columnAt(m.clientX, m.clientY);
      const over = el?.getAttribute('data-col');
      const r = el?.getBoundingClientRect();
      last = { id, over: over && over !== id && r ? { id: over, after: m.clientX > r.left + r.width / 2 } : undefined };
      setShift(last);
    }, (dropped) => {
      setShift(undefined);
      if (dropped && last?.over) reorderColumn(deps(), id, last.over.id, last.over.after);
    });
  };

  const pick = (id: string) => { const s = app.store.getState(); if (s.card) s.focus(id); else s.select(id); };
  // a press on the board's ground, away from every card and control, lets the selection and the card go, as the sea does
  const blank = (e: React.MouseEvent) => {
    if ((e.target as Element).closest('.kc, .kb-col-h, .kb-strip, button, input')) return;
    const s = app.store.getState();
    s.select(undefined);
    s.closeCard();
  };
  const add = async () => { const id = await addColumn(deps()); if (id) setRenaming(id); };
  // a column being named is in view whole, a new one at the far end included
  useLayoutEffect(() => {
    if (renaming) ground.current?.querySelector(`[data-col="${renaming}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [renaming, cols.length]);
  const shut = (id: string) => Boolean(sections[shutKey(id)]?.shut);
  const fold = (id: string, to: boolean) => app.store.getState().setSection(shutKey(id), { shut: to });
  // a new robot lands in the first column, so one asked for elsewhere is placed there by hand
  const newIn = async (column: string) => {
    try {
      const other = column !== app.store.getState().fleet.columns[0]?.id ? column : undefined;
      const id = await newRobotOn(deps(), island ?? (await newRobotTarget(deps())).islandId, other);
      if (id && other) await placeRobot(deps(), id, other);
    } catch (e) {
      app.store.getState().showToast(e as Error);
    }
  };
  const menu = (e: React.MouseEvent, id: string) =>
    columnMenu(e, id, { rename: () => setRenaming(id), collapse: () => fold(id, true) });

  const hovered = hov.hover && !lift && !shift && !card ? fleet.robots[hov.hover] : undefined;
  const hoverAt = (() => {
    const r = hoverRect.current, g = ground.current?.getBoundingClientRect();
    if (!hovered || !r || !g) return undefined;
    // beside the card, in the gutter and over the next column rather than the cards under it; to its left at the board's right
    // edge or a side card lying over it, and not at all where neither side has room, since over the card it would hide it
    const dock = document.querySelector('.side-dock[data-over="true"]')?.getBoundingClientRect();
    const end = dock?.width ? Math.min(g.width, dock.left - g.left) : g.width;
    const w = theme.hoverCardWidth, gap = 8, edge = 14, right = r.right - g.left + gap, left = r.left - g.left - gap - w;
    const x = right + w <= end - edge ? right : left >= edge ? left : undefined;
    return x === undefined ? undefined : { x, y: Math.max(12, Math.min(r.top - g.top, g.height - 12 - theme.hoverCardMaxH)), flip: true };
  })();
  const cardBox = card ? cardRect({ size: cardSize, win: size, half: halfCard, left: rail }) : undefined;

  const lane = ({ column, robots }: BoardColumn) => {
    const id = column.id;
    const target = lift?.over === id && lift.from !== id ? lift : undefined;
    const reorder = shift?.over?.id === id ? (shift.over.after ? 'after' : 'before') : undefined;
    const attention = robots.filter((c) => wantsUser(c, fleet, via)).length;
    if (shut(id)) {
      return (
        <button key={id} className="kb-strip" data-col={id} data-testid={`col-strip-${id}`} data-target={Boolean(target)} data-reorder={reorder}
          aria-label={`${column.name}, collapsed`} data-tip={`Expand ${column.name}`} onClick={() => fold(id, false)}>
          <span className="kb-col-ct tnum">{robots.length}</span>
          {attention > 0 && <span className="count tnum" data-testid={`col-strip-attention-${id}`} data-tip={needYou(attention)}>{attention}</span>}
          <span className="kb-strip-n">{column.name}</span>
        </button>
      );
    }
    return (
      <section key={id} className="kb-col" aria-label={column.name} data-col={id} data-testid={`col-${id}`}
        data-target={Boolean(target)} data-reorder={reorder} data-moving={shift?.id === id}>
        <header className="kb-col-h" onContextMenu={(e) => { if (!(e.target as Element).closest('input')) menu(e, id); }}>
          {renaming === id
            ? <NameInput name={column.name} className="kb-ren" testid="col-name-input" onSave={(name) => renameColumn(deps(), id, name)} onDone={() => setRenaming(undefined)} />
            : <span className="kb-col-n" data-testid={`col-name-${id}`} onDoubleClick={() => setRenaming(id)}>{column.name}</span>}
          <span className="kb-col-ct tnum" data-testid={`col-count-${id}`}>{robots.length}</span>
          {attention > 0 && <span className="count tnum" data-tip={needYou(attention)}>{attention}</span>}
          {renaming !== id && <span className="kb-col-act">
            <span className="ib kb-grip" data-testid={`col-grip-${id}`} data-tip="Drag to reorder" onPointerDown={(e) => liftColumn(e, id)}><Grip /></span>
            <button type="button" className="ib" data-testid={`col-new-${id}`} aria-label={`New robot in ${column.name}`} data-tip="New robot here" onClick={() => void newIn(id)}><Plus size="md" /></button>
            <button type="button" className="ib" data-testid={`col-menu-${id}`} aria-label={`${column.name} column menu`} onClick={(e) => menu(e, id)}><More size="md" /></button>
          </span>}
        </header>
        <Body onScroll={hov.end}>
          {target && <div className="kb-slot" data-testid="kb-slot" style={{ height: target.h }} />}
          {robots.map((c) => (
            <BoardCard key={c.id} c={c} status={statusOf(c, fleet, via)} machine={machineOf(fleet, c, via)} island={islandOf(c)} placing={placing} selected={c.id === selectedId} arrived={now - (arrived.get(c.id) ?? -Infinity) < theme.board.arriveMs}
              dragging={lift?.id === c.id} fileHover={dropHover?.kind === 'robot' && dropHover.id === c.id}
              renaming={renamingRobot === c.id} onRename={(name) => saveRobot(deps(), c.id, { name })} onRenamed={() => setRenamingRobot(undefined)}
              onMore={(el) => menuAt(el, robotActions(c.id, { rename: () => setRenamingRobot(c.id) }))}
              on={{
                onPointerDown: (e) => { hov.end(); liftCard(e, c, id); },
                onClick: () => pick(c.id),
                onDoubleClick: () => app.store.getState().focus(c.id),
                // the rename field keeps the text menu
                onContextMenu: (e) => { if (!(e.target as Element).closest('input')) robotMenu(e, c.id, () => setRenamingRobot(c.id)); },
                onPointerEnter: (e) => { if (lifting.current || app.store.getState().card) return; hoverRect.current = e.currentTarget.getBoundingClientRect(); hov.start(c.id); },
                onPointerLeave: hov.end,
                // a tip on the card stands alone: one transient overlay at a time
                onPointerOver: (e) => { if ((e.target as Element).closest(TIPPED)) hov.end(); },
              }} />
          ))}
          {robots.length === 0 && !target && (held.has(id)
            ? <div className="kb-empty" data-testid={`col-empty-${id}`}>No match</div>
            : <div className="kb-empty" data-testid={`col-empty-${id}`}>Nothing here yet. Drop a robot, or + for a new one.</div>)}
        </Body>
      </section>
    );
  };

  // one island, the open ones or all of them, picked from a menu whose length the bar never has to hold
  const islandLabel = island ? fleet.islands[island]!.name : openOn ? 'Expanded islands' : 'All islands';
  const islandCount = all.filter(inIsland).length;
  const islandMenu = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const pickIsland = (to: Filter['island'], openOnly: boolean) => () => setFilter((f) => ({ ...f, island: to, open: openOnly }));
    app.store.getState().openMenu({ x: r.left, y: r.bottom + 4, items: [
      { title: 'All islands', note: String(all.length), checked: !island && !openOn, run: pickIsland(undefined, false) },
      { title: 'Expanded islands', note: String(all.filter(open).length), checked: openOn, run: pickIsland(undefined, true) },
      ...islandsSorted(fleet).map((i, n) => ({ title: i.name, note: String(robotsOf(fleet, i.id).length), checked: island === i.id, sep: n === 0, run: pickIsland(i.id, false) })),
    ] });
  };
  const lifted = lift && fleet.robots[lift.id];
  const full = cardSize === 'full' && card !== undefined && fleet.robots[card] !== undefined;

  return (
    <div className="board" data-testid="board">
      <div className="kb-bar">
        <ViewSwitch />
        {/* a card filling the board leaves nothing for the filters and actions to act on */}
        {!full && <>
          <span className="kb-sep" />
          <button type="button" className="pill kb-chip" data-testid="chip-needs" aria-pressed={filter.needsYou} onClick={() => setFilter((f) => ({ ...f, needsYou: !f.needsYou }))}>
            Needs you <span className={needs > 0 ? 'count tnum' : 'n'}>{needs}</span>
          </button>
          <button type="button" className="pill kb-chip kb-island" data-testid="board-island" data-on={Boolean(island)} aria-haspopup="menu"
            aria-label={`Islands: ${islandLabel}`} data-tip="Which islands the board shows" onClick={islandMenu}>
            <span className="kb-island-n">{islandLabel}</span> <span className="n">{islandCount}</span><Caret dir="down" />
          </button>
          <span className="kb-gap" />
          {/* its name whole, as a narrowed bar shows only the state */}
          <button type="button" className="btn sm outline kb-chip" data-testid="chip-placing" data-on={placing} data-busy={placingNow} aria-busy={placingNow} aria-haspopup="menu"
            aria-label={`Auto-place: ${placeState}`} data-tip={`Auto-place: ${placeState}`} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); placingMenu(r.left, r.bottom + 4); }}>
            <Place /><span className="kb-wide">Auto-place: </span>{placeState}<Caret dir="down" />
          </button>
          <button type="button" className="btn sm outline" data-testid="board-add-column" aria-label="New column" data-tip="New column" onClick={() => void add()}><Plus size="xs" /><span className="kb-wide">Column</span></button>
        </>}
      </div>
      <div ref={ground} className="kb-ground">
        <div className="kb-cols" data-testid="board-cols" data-dragging={Boolean(lift || shift)} onClick={blank}>
          {cols.map(lane)}
        </div>
        <div className="kb-overlay">
          {hovered && hoverAt && <HoverCard c={hovered} x={hoverAt.x} y={hoverAt.y} flip={hoverAt.flip} compact />}
          {card && fleet.robots[card] && <TerminalCard key={card} id={card} host={size} left={rail} />}
          <Toast corner={toastCorner(cardBox, size)} />
        </div>
        {lift && lifted && (
          <div className="kb-lift" style={{ left: lift.x - lift.dx, top: lift.y - lift.dy, width: lift.w }}>
            <BoardCard c={lifted} status={statusOf(lifted, fleet, via)} machine={machineOf(fleet, lifted, via)} island={islandOf(lifted)} selected={false} arrived={false} lifted />
          </div>
        )}
      </div>
    </div>
  );
}
