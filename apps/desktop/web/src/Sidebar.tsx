import { memo, useLayoutEffect, useRef, useState } from 'react';
import { starredOf, type FleetState, type Robot, type Island } from '@svall/protocol';
import { moveRobotTo, newRobotOn, newIsland, reorderIsland, saveRobot, saveIsland, setStar, starRobotAt, toggleIsland } from './actions.js';
import { app, deps } from './boot.js';
import type { DropTarget } from './drop.js';
import { memoByValue, stop, useApp, usePanelWidth } from './hooks.js';
import { islandMenu, menuAt, robotActions, robotMenu } from './menus.js';
import { Ask, Crown, ArchiveBox, Caret, Eye, Feedback, More, Plus, Pr, Star, Update } from './icons.js';
import { asksText, MachineLine, reviewText } from './indicators.js';
import { buttonTry, useRefusal } from './frozen.js';
import { machineOf, type Via } from './placement.js';
import { robotsOf, inReview, isMonitoring, islandStatus, islandsSorted, isUnread, mainPr, resumeErrorOf, STARRED, statusName, statusOf, waitsOnPhone, wantsUser, type DisplayStatus } from './selectors.js';

// what a folded island would hide: its unread and blocked robots
const attentionIn = (robots: Robot[], f: Pick<FleetState, 'machines'>, via?: Via): number => robots.filter((c) => waitsOnPhone(c, f, via)).length;

// a robot dragged out of the list; the type alone is readable while the drag is in flight, the id only on the drop
const ROBOT_DRAG = 'application/x-svall-robot';
const ISLAND_DRAG = 'application/x-svall-island';
// a starred row dragged within its section; the islands below do not take it
const STAR_DRAG = 'application/x-svall-star';

const lowerHalf = (e: React.DragEvent) => { const r = e.currentTarget.getBoundingClientRect(); return e.clientY >= r.top + r.height / 2; };

const targetAt = (e: React.DragEvent, target: DropTarget): DropTarget =>
  target.kind === 'robot' ? { ...target, after: lowerHalf(e) } : target;

// island rows accept a robot; a robot row inserts it before or after its midpoint
const dropZone = (target: DropTarget) => ({
  onDragOver: (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(ROBOT_DRAG)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    app.store.getState().setDropHover(targetAt(e, target));
  },
  // the pointer crossing a child of the row is still on the row; only a leave for somewhere else gives up the outline
  onDragLeave: (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    const { dropHover, setDropHover } = app.store.getState();
    if (dropHover?.kind === target.kind && dropHover.id === target.id) setDropHover(undefined);
  },
  onDrop: (e: React.DragEvent) => {
    const id = e.dataTransfer.getData(ROBOT_DRAG);
    if (!id) return;
    e.preventDefault();
    app.store.getState().setDropHover(undefined);
    moveRobotTo(deps(), id, target, targetAt(e, target).after);
  },
});

// Enter or a click away hands back a changed name, Escape nothing
function NameField({ name, testid, onDone }: { name: string; testid: string; onDone(name?: string): void }) {
  return (
    <input
      className="fld" autoFocus defaultValue={name} aria-label={`Rename ${name}`} data-testid={testid} onClick={stop} onDoubleClick={stop}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); onDone(); } }}
      onBlur={(e) => { const next = e.currentTarget.value.trim(); onDone(next && next !== name ? next : undefined); }}
    />
  );
}

// a click selects and a double click opens the card; once a card is open, a click moves it to the row's robot
const pick = (id: string, starred = false) => {
  const s = app.store.getState();
  if (s.card) s.focus(id); else s.select(id);
  s.setStarredRow(starred ? id : undefined);
};
const openCard = (id: string, starred = false) => {
  app.store.getState().focus(id);
  app.store.getState().setStarredRow(starred ? id : undefined);
};

function StarButton({ c, testid }: { c: Robot; testid: string }) {
  const on = c.star !== undefined;
  const refuse = useRefusal(c.id);
  return (
    <button className="ib xs sb-star" data-testid={testid} aria-pressed={on} aria-label={`Star ${c.name}`} data-tip={on ? 'Unstar' : 'Star'} {...buttonTry(refuse)}
      onClick={(e) => { stop(e); setStar(deps(), c.id, !on); }} onDoubleClick={stop}><Star on={on} /></button>
  );
}

const IslandRow = memoByValue(function IslandRow({ i, robots, editing, setEditing, dragging, setDragging }: {
  i: Island; robots: Robot[]; editing: boolean; setEditing(id?: string): void; dragging: boolean; setDragging(id?: string): void;
}) {
  const status = useApp((s) => islandStatus(s.fleet, i.id, s.via));
  const selected = useApp((s) => s.selectedIslandId === i.id);
  const hover = useApp((s) => s.dropHover?.kind === 'island' && s.dropHover.id === i.id);
  const open = !i.collapsed;
  const attention = useApp((s) => attentionIn(robots, s.fleet, s.via));
  const select = () => {
    if (!open) toggleIsland(deps(), i.id);
    app.store.getState().selectIsland(i.id);
  };
  // the rename field keeps the text menu
  const menu = editing ? undefined : (e: React.MouseEvent) => islandMenu(e, i.id, i.kind === 'home' ? undefined : () => setEditing(i.id));
  return (
    <div className="sb-row list-row sb-isle" data-testid={`sb-island-${i.id}`} data-selected={selected} data-open={open}
      data-drop={`island:${i.id}`} data-drop-hover={hover} {...dropZone({ kind: 'island', id: i.id })}
      draggable={i.kind !== 'home' && !editing} data-dragging={dragging}
      onDragStart={(e) => { e.dataTransfer.setData(ISLAND_DRAG, i.id); e.dataTransfer.effectAllowed = 'move'; setDragging(i.id); }}
      onDragEnd={() => setDragging(undefined)}
      onClick={select} onDoubleClick={() => setEditing(i.id)} onContextMenu={menu}>
      <button className="ib bar sb-caret" data-testid={`sb-island-toggle-${i.id}`} aria-expanded={open}
        aria-label={open ? `Collapse ${i.name}` : `Expand ${i.name}`}
        onClick={(e) => { stop(e); toggleIsland(deps(), i.id); }} onDoubleClick={stop}><Caret dir={open ? 'down' : 'right'} /></button>
      {editing ? (
        <NameField name={i.name} testid="island-name-input" onDone={(name) => {
          setEditing(undefined);
          if (name) saveIsland(deps(), i.id, { name });
        }} />
      ) : (
        <button type="button" className="sb-name sb-pick" data-testid="island-name" data-pick={`island:${i.id}`}
          onKeyDown={(e) => { if (e.key === 'F2' && i.kind !== 'home') { e.preventDefault(); setEditing(i.id); } }}>{i.name}</button>
      )}
      {!open && attention > 0 && <span className="count" data-testid={`sb-island-attention-${i.id}`}>{attention}</span>}
      {robots.length > 0 && <span className="sb-ct tnum">{robots.length}</span>}
      {robots.length > 0 && <Dot status={status} />}
      {robots.length > 0 && <button className="ib xs sb-robot-add" data-testid={`sb-island-new-${i.id}`}
        data-tip={`New robot on ${i.name}`} aria-label={`New robot on ${i.name}`}
        onClick={(e) => { stop(e); void newRobotOn(deps(), i.id); }} onDoubleClick={stop}><Plus /></button>}
    </div>
  );
});

// the dot's colour, said in words for a screen reader and under the pointer
function Dot({ status }: { status?: DisplayStatus }) {
  const label = status ? statusName(status) : 'no robots';
  return <i className="sdot" role="img" aria-label={label} data-tip={label} data-status={status} />;
}

function Marks({ c }: { c: Robot }) {
  const pr = inReview(c) ? mainPr(c) : undefined;
  const monitor = isMonitoring(c);
  const asks = c.asks?.open.length ?? 0;
  if (!pr && !monitor && !asks) return null;
  const title = [asks && asksText(asks), pr && reviewText(pr), monitor && 'Monitoring'].filter(Boolean).join(' · ');
  return (
    <span className="sb-ind" role="img" aria-label={title} data-tip={title}>
      {asks > 0 && <i data-kind="ask" data-testid={`sb-asks-${c.id}`}><Ask /></i>}{pr && <i data-kind="review"><Pr /></i>}{monitor && <i data-kind="monitor"><Eye /></i>}
    </span>
  );
}

// Enter opens the robot, as a double click does; F2 renames it
function RobotName({ c, machine, title, pick: key, open, rename }: { c: Robot; machine?: string; title?: string; pick: string; open(): void; rename?: () => void }) {
  const name = (
    <button type="button" className="sb-name sb-pick" data-tip={title} data-pick={key}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); open(); }
        if (e.key === 'F2' && rename) { e.preventDefault(); rename(); }
      }}>{c.leader && <Crown />}{c.name}</button>
  );
  return machine ? <span className="sb-names">{name}<MachineLine name={machine} short className="sb-on" testid={`sb-machine-${c.id}`} /></span> : name;
}

const RobotRow = memo(function RobotRow({ c, machine, editing, setEditing }: { c: Robot; machine?: string; editing: boolean; setEditing(id?: string): void }) {
  // a robot picked under Starred lights there alone while that section stands open
  const selected = useApp((s) => s.selectedId === c.id && !(c.star !== undefined && s.starredRow === c.id && !s.sections[STARRED]?.shut));
  const hover = useApp((s) => s.dropHover?.kind === 'robot' && s.dropHover.id === c.id);
  const reorderHover = useApp((s) => s.dropHover?.kind === 'robot' && s.dropHover.id === c.id && s.dropHover.after !== undefined);
  const hoverAfter = useApp((s) => s.dropHover?.kind === 'robot' && s.dropHover.id === c.id && s.dropHover.after);
  const failed = resumeErrorOf(c);
  const [dragging, setDragging] = useState(false);
  const status = useApp((s) => statusOf(c, s.fleet, s.via));
  const attention = useApp((s) => wantsUser(c, s.fleet, s.via));
  const refuse = useRefusal(c.id);
  return (
    <div
      className="sb-row list-row sb-child" data-testid={`sb-robot-${c.id}`} data-status={status} data-unread={isUnread(c)}
      data-attention={attention} data-selected={selected}
      data-drop={`robot:${c.id}`} data-drop-hover={hover} data-drop-reorder={reorderHover} data-drop-after={hoverAfter} {...dropZone({ kind: 'robot', id: c.id })}
      draggable={!editing} data-dragging={dragging}
      onDragStart={(e) => { if (refuse) { e.preventDefault(); refuse(); return; } e.dataTransfer.setData(ROBOT_DRAG, c.id); e.dataTransfer.effectAllowed = 'move'; setDragging(true); }}
      onDragEnd={() => { setDragging(false); app.store.getState().setDropHover(undefined); }}
      onClick={() => pick(c.id)} onDoubleClick={() => openCard(c.id)}
      onContextMenu={editing ? undefined : (e) => robotMenu(e, c.id, () => setEditing(c.id))}
    >
      <Dot status={status} />
      {editing ? (
        <NameField name={c.name} testid="robot-name-input" onDone={(name) => {
          setEditing(undefined);
          if (name) saveRobot(deps(), c.id, { name });
        }} />
      ) : (
        <>
          <RobotName c={c} machine={machine} pick={`robot:${c.id}`} open={() => openCard(c.id)} rename={() => setEditing(c.id)} />
          {failed && <span className="sb-sub mono" data-testid={`sb-resume-error-${c.id}`} data-tip={failed}>resume failed</span>}
        </>
      )}
      {!editing && <Marks c={c} />}
      {!editing && <StarButton c={c} testid={`sb-robot-star-${c.id}`} />}
      {!editing && <button type="button" className="ib xs sb-more" data-testid={`sb-robot-more-${c.id}`} aria-label={`More actions for ${c.name}`} aria-haspopup="menu" data-tip="More actions"
        onDoubleClick={stop} onClick={(e) => { stop(e); menuAt(e.currentTarget, robotActions(c.id, { rename: () => setEditing(c.id) })); }}><More /></button>}
    </div>
  );
});

// a row in Starred drops before or after its midpoint; the header, or a folded section, takes it first
type StarHover = { id?: string; after: boolean };

const StarredRow = memoByValue(function StarredRow({ c, machine, hover, zone }: { c: Robot; machine?: string; hover?: StarHover; zone: ReturnType<typeof starZone> }) {
  const selected = useApp((s) => s.selectedId === c.id && s.starredRow === c.id);
  const island = useApp((s) => s.fleet.islands[c.islandId]?.name);
  // a Finder file over this robot; a reorder over its tree row carries `after` and leaves this row be
  const fileHover = useApp((s) => s.dropHover?.kind === 'robot' && s.dropHover.id === c.id && s.dropHover.after === undefined);
  const [dragging, setDragging] = useState(false);
  const status = useApp((s) => statusOf(c, s.fleet, s.via));
  const attention = useApp((s) => wantsUser(c, s.fleet, s.via));
  const refuse = useRefusal(c.id);
  return (
    <div className="sb-row list-row sb-child sb-starred-row" data-testid={`sb-star-${c.id}`} data-status={status} data-unread={isUnread(c)}
      data-attention={attention} data-selected={selected} data-drop={`robot:${c.id}`} data-drop-hover={fileHover}
      data-drop-reorder={hover?.id === c.id} data-drop-after={hover?.id === c.id && hover.after}
      draggable data-dragging={dragging} {...zone}
      onDragStart={(e) => { if (refuse) { e.preventDefault(); refuse(); return; } e.dataTransfer.setData(STAR_DRAG, c.id); e.dataTransfer.effectAllowed = 'move'; setDragging(true); }}
      onDragEnd={() => setDragging(false)}
      onClick={() => pick(c.id, true)} onDoubleClick={() => openCard(c.id, true)} onContextMenu={(e) => robotMenu(e, c.id)}>
      <Dot status={status} />
      <RobotName c={c} machine={machine} title={c.name} pick={`star:${c.id}`} open={() => openCard(c.id, true)} />
      <span className="sb-where"><span>{island}</span></span>
      <Marks c={c} />
      <StarButton c={c} testid={`sb-star-toggle-${c.id}`} />
    </div>
  );
});

const draggedStar = (e: React.DragEvent) => e.dataTransfer.types.includes(STAR_DRAG) || e.dataTransfer.types.includes(ROBOT_DRAG);

// a starred row or a tree robot dropped here is starred at that spot
function starZone(id: string | undefined, setHover: (f: (h?: StarHover) => StarHover | undefined) => void) {
  return {
    onDragOver: (e: React.DragEvent) => {
      if (!draggedStar(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const after = id !== undefined && lowerHalf(e);
      setHover((h) => (h && h.id === id && h.after === after ? h : { id, after }));
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      setHover((h) => (h?.id === id ? undefined : h));
    },
    onDrop: (e: React.DragEvent) => {
      const moving = e.dataTransfer.getData(STAR_DRAG) || e.dataTransfer.getData(ROBOT_DRAG);
      if (!moving) return;
      e.preventDefault();
      setHover(() => undefined);
      starRobotAt(deps(), moving, id, id !== undefined && lowerHalf(e));
    },
  };
}

function Starred() {
  const fleet = useApp((s) => s.fleet);
  const via = useApp((s) => s.via);
  const shut = useApp((s) => s.sections[STARRED]?.shut ?? false);
  const [hover, setHover] = useState<StarHover>();
  const robots = starredOf(fleet);
  if (robots.length === 0) return null;
  const attention = attentionIn(robots, fleet, via);
  const fold = () => app.store.getState().setSection(STARRED, { shut: !shut });
  return (
    <div className="sb-folder" data-testid="sb-starred">
      <div className="sb-row list-row sb-isle sb-stars" data-testid="sb-starred-head" data-open={!shut} data-drop-hover={hover !== undefined && hover.id === undefined}
        {...starZone(undefined, setHover)} onClick={fold}>
        <button className="ib bar sb-caret" data-testid="sb-starred-toggle" aria-expanded={!shut} aria-label={shut ? 'Expand starred' : 'Collapse starred'}
          onClick={(e) => { stop(e); fold(); }}><Caret dir={shut ? 'right' : 'down'} /></button>
        <span className="sb-name">Starred</span>
        {shut && attention > 0 && <span className="count" data-testid="sb-starred-attention">{attention}</span>}
        <span className="sb-ct tnum">{robots.length}</span>
        <i className="sb-star-mark"><Star on /></i>
      </div>
      {!shut && <div className="sb-kids">{robots.map((c) => <StarredRow key={c.id} c={c} machine={machineOf(fleet, c, via)} hover={hover} zone={starZone(c.id, setHover)} />)}</div>}
    </div>
  );
}

function UpdateRow() {
  const version = useApp((s) => s.update);
  if (!version) return null;
  return (
    <button className="sb-update" data-testid="sidebar-update" onClick={() => app.bridge.send({ type: 'update.install' })}>
      <Update />Update to {version}
    </button>
  );
}

function FeedbackLink() {
  return (
    <button className="sb-feedback" data-testid="sidebar-feedback" onClick={() => app.store.getState().toggleFeedback()}>
      <Feedback />Send feedback
    </button>
  );
}

// Up and Down pick the row above or below, Home and End the first and last; Left and Right fold and unfold an island
function walkRows(e: React.KeyboardEvent<HTMLDivElement>): void {
  const at = e.target as HTMLElement;
  if (!at.classList.contains('sb-pick')) return;
  const picks = [...e.currentTarget.querySelectorAll<HTMLElement>('.sb-pick')];
  const row = at.closest('.sb-row');
  const caret = row?.querySelector<HTMLButtonElement>('.sb-caret');
  const open = row?.getAttribute('data-open') === 'true';
  const i = picks.indexOf(at);
  const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: picks.length - 1 }[e.key];
  if (to !== undefined) {
    const next = picks[to];
    if (next) { next.focus(); pickKey(next.dataset.pick!); }
  } else if ((e.key === 'ArrowLeft' && open) || (e.key === 'ArrowRight' && caret && !open)) caret?.click();
  else return;
  e.preventDefault();
  e.stopPropagation();
}

// what the arrows pick: the selection alone, never the terminal a second press on a robot opens
function pickKey(key: string): void {
  const [kind, id] = key.split(':') as [string, string];
  const s = app.store.getState();
  if (kind === 'island') { s.selectIsland(id); return; }
  s.select(id);
  s.setStarredRow(kind === 'star' ? id : undefined);
}

export function Sidebar({ children }: { children?: React.ReactNode }) {
  const archive = useApp((s) => s.archiveOpen);
  const fleet = useApp((s) => s.fleet);
  const via = useApp((s) => s.via);
  const active = useApp((s) => s.active);
  const width = usePanelWidth('sidebar');
  const [editing, setEditing] = useState<string>();
  const [dragIsland, setDragIsland] = useState<string>();
  const [islandHover, setIslandHover] = useState<{ id: string; after: boolean }>();
  // a dragged island lands before or after the folder it is dropped on; mission control stays last
  const reorderZone = (i: Island) => (!dragIsland || dragIsland === i.id || i.kind === 'home' ? {} : {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(ISLAND_DRAG)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const after = lowerHalf(e);
      setIslandHover((h) => (h?.id === i.id && h.after === after ? h : { id: i.id, after }));
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      setIslandHover((h) => (h?.id === i.id ? undefined : h));
    },
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(ISLAND_DRAG);
      if (!id) return;
      e.preventDefault();
      setIslandHover(undefined);
      reorderIsland(deps(), id, i.id, lowerHalf(e));
    },
  });
  const setDragging = (id?: string) => { setDragIsland(id); if (!id) setIslandHover(undefined); };
  const list = useRef<HTMLDivElement>(null);
  const picked = useApp((s) => (s.selectedIslandId ? `island:${s.selectedIslandId}` : s.selectedId ? `${s.starredRow === s.selectedId ? 'star' : 'robot'}:${s.selectedId}` : undefined));
  // Tab reaches the list once, at the row picked, else its first; a pick by the keys elsewhere takes the focus there along
  useLayoutEffect(() => {
    const picks = [...(list.current?.querySelectorAll<HTMLElement>('.sb-pick') ?? [])];
    const found = picks.find((p) => p.dataset.pick === picked);
    const stop = found ?? picks[0];
    for (const p of picks) p.tabIndex = p === stop ? 0 : -1;
    const at = document.activeElement;
    if (found && at !== found && at instanceof HTMLElement && picks.includes(at)) found.focus({ preventScroll: true });
  });

  return (
    <aside className="sb" style={width} data-testid="sidebar" data-paused={!active}>
      <div className="sb-head">
        <span role="heading" aria-level={2}>{archive ? 'Archive' : 'Islands'}</span>
        <button className="ib sb-switch" data-testid={archive ? 'sidebar-islands' : 'sidebar-archive'}
          onClick={() => app.store.getState().toggleArchive(!archive)}>
          {archive ? <><Caret dir="left" size="sm" />Islands</> : <><ArchiveBox />Archive</>}
        </button>
        <span className="sb-divider" aria-hidden="true" />
        <button className="ib sb-add" data-testid="sidebar-new-island" data-tip="New island" aria-label="New island" onClick={() => newIsland(deps())}><Plus /></button>
      </div>
      {archive ? children : <>
        <button className="sb-collapse" data-testid="sidebar-hide" data-tip="Hide the islands" aria-label="Hide the islands"
          onClick={() => app.store.getState().toggleSidebar(false)}><Caret dir="left" /></button>
        <div className="sb-list" ref={list} onKeyDown={walkRows}>
          <Starred />
          {islandsSorted(fleet).map((i) => {
            const robots = robotsOf(fleet, i.id);
            return (
              <div key={i.id} className="sb-folder" data-testid={`sb-folder-${i.id}`} {...reorderZone(i)}
                data-drop-reorder={islandHover?.id === i.id} data-drop-after={islandHover?.id === i.id && islandHover.after}>
                <IslandRow i={i} robots={robots} editing={editing === i.id} setEditing={setEditing} dragging={dragIsland === i.id} setDragging={setDragging} />
                {!i.collapsed && robots.length === 0 && <div className="sb-kids"><button className="sb-row list-row sb-robot-empty" data-testid={`sb-island-new-${i.id}`}
                  aria-label={`New robot on ${i.name}`} onClick={() => void newRobotOn(deps(), i.id)}><i className="sb-plus" aria-hidden="true"><Plus /></i>New robot</button></div>}
                {!i.collapsed && robots.length > 0 && (
                  <div className="sb-kids">{robots.map((c) => <RobotRow key={c.id} c={c} machine={machineOf(fleet, c, via)} editing={editing === c.id} setEditing={setEditing} />)}</div>
                )}
              </div>
            );
          })}
        </div>
      </>}
      <UpdateRow />
      <FeedbackLink />
    </aside>
  );
}
