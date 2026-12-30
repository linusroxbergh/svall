import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { openSecondTerminal } from './actions.js';
import { AsksPane } from './AsksPane.js';
import { app, deps } from './boot.js';
import { BrowserArea } from './BrowserArea.js';
import { panelId, panelOf, tabId, walkTabs } from './DocTabs.js';
import { useApp } from './hooks.js';
import { Bubble, Caret, Diff, Folder, Globe, Shell, Split, Unsplit } from './icons.js';
import { Changes } from './ide/Changes.js';
import { Glide } from './Glide.js';
import { FilesArea } from './ide/FilesArea.js';
import { MachineLine } from './indicators.js';
import { keyTip, type ActionId } from './keys.js';
import { closeSide, fitRatio, fitsTwo, isTerminal, kindOf, loneSide, pick, shows, snapRatio, split, type Kind, type Panes, type Side, type Surface } from './panes.js';
import { awayLine, machineOf } from './placement.js';
import { Away, TerminalThere } from './OnMachine.js';
import { panesOf, slotStatus } from './selectors.js';
import { TerminalArea } from './TerminalArea.js';

const KINDS: { kind: Kind; label: string; icon: React.ReactNode; action: ActionId }[] = [
  { kind: 'terminal', label: 'Terminal', icon: <Shell />, action: 'paneTerminal' },
  { kind: 'browser', label: 'Browser', icon: <Globe />, action: 'paneBrowser' },
  { kind: 'files', label: 'Files', icon: <Folder />, action: 'paneFiles' },
  { kind: 'changes', label: 'Changes', icon: <Diff />, action: 'paneChanges' },
  { kind: 'asks', label: 'Questions', icon: <Bubble />, action: 'paneAsks' },
];

// `width` is the panes' width as the card is drawn, and `room` the widest the card can grow, which says whether it can ever hold two
type Props = { id: string; opacity?: number; lead?: React.ReactNode; trail?: React.ReactNode; width?: number; room?: number };

// one or two panes of a robot, each with the control that says what it holds;
// the card's own name and marks ride the same row, at the far left and the far right
export function RobotPanes({ id, opacity, lead, trail, width = Infinity, room = Infinity }: Props) {
  const c = useApp((s) => s.fleet.robots[id]);
  const panes = useApp((s) => panesOf(s, id));
  const strip = useId();
  const ratio = useApp((s) => s.ide[id]?.ratio ?? 0.5);
  const bindings = useApp((s) => s.settings.bindings);
  const machines = useApp((s) => s.fleet.machines);
  const via = useApp((s) => s.via);
  const home = useApp((s) => s.home);
  const cardSize = useApp((s) => s.cardSize);
  const host = useRef<HTMLDivElement>(null);
  // a split in a card too narrow for two shows one pane, the side the last change filled
  const [lone, setLone] = useState<Side>('left');
  const was = useRef(panes);
  useEffect(() => { const next = loneSide(was.current, panes, lone); was.current = panes; setLone(next); }, [panes.left, panes.right]);
  // a split in a half card too narrow for two, begun by the button or a key or left by a change of size, fills the window
  // where that holds two; it is drawn as two meanwhile, so nothing remounts on the way
  const split2 = panes.right !== undefined;
  const growing = split2 && cardSize === 'half' && !fitsTwo(width) && fitsTwo(room);
  useLayoutEffect(() => { if (growing) app.store.getState().toggleCardSize(); }, [growing]);
  if (!c) return null;
  const two = split2 && (fitsTwo(width) || growing);
  // the files of a robot on a worker are read there, so they wait while it is out of reach
  const away = awayLine({ machines }, c, via, home);
  const on = machineOf({ machines }, c, via);

  const set = (next: Panes) => {
    if (shows(next, 'terminal2') && !c.second?.tmux) openSecondTerminal(deps(), id);
    app.store.getState().setPanes(id, next);
  };
  const dragTo = (e: React.PointerEvent<HTMLElement>) => {
    const box = host.current?.getBoundingClientRect();
    if (!box || e.buttons === 0 || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    app.store.getState().setRatio(id, fitRatio(snapRatio((e.clientX - box.left) / box.width), box.width));
  };
  const kindsMenu = (e: React.MouseEvent<HTMLElement>, side: Side, surface: Surface) => {
    const r = e.currentTarget.getBoundingClientRect();
    app.store.getState().openMenu({ x: r.left, y: r.bottom + 4, items: KINDS.map(({ kind, label }) => (
      { title: label, checked: kindOf(surface) === kind, run: () => set(pick(panes, side, kind)) })) });
  };

  const body = (surface: Surface, side: Side) => {
    // in a split only the left pane takes the keyboard
    const aside = two && side === 'right';
    if (away && (surface === 'files' || surface === 'changes')) return <div className="ide-empty" data-testid="pane-elsewhere"><Away id={id} line={away} /></div>;
    // a move takes the files to another machine, and the views mount anew to watch them there
    const at = `${id}@${c.machine ?? ''}`;
    return surface === 'browser' ? <BrowserArea key={id} id={id} aside={aside} />
      : surface === 'asks' ? <AsksPane key={id} id={id} aside={aside} />
      : surface === 'files' ? <FilesArea key={at} id={id} />
      : surface === 'changes' ? <Changes key={at} id={id} />
      // the side is in the key so a terminal moved across remounts and takes or leaves the keyboard anew
      : <TerminalArea key={`${id}:${surface}:${side}`} id={id} second={surface === 'terminal2'} aside={aside} opacity={opacity} />;
  };

  const pane = (side: Side, surface: Surface) => (
    <div className="pane" data-testid={`pane-${side}`} style={side === 'left' && two ? { flex: `0 0 ${fitRatio(ratio, width) * 100}%` } : undefined}>
      <div className="phead" onPointerDown={(e) => e.stopPropagation()}>
        {(side === 'left' || !two) && lead}
        <span className="ptabs" role="tablist" aria-label={two ? `${side === 'left' ? 'Left' : 'Right'} pane` : 'Pane'} onKeyDown={walkTabs}>
          <Glide at={kindOf(surface)} />
          {KINDS.map(({ kind, label, icon, action }) => {
            const name = kind === 'terminal' && surface === 'terminal2' ? 'Terminal 2' : label;
            return (
              <button key={kind} className="ptab" role="tab" id={tabId(`${strip}-${side}`, kind)} data-testid={`pane-${side}-${kind}`} data-active={kindOf(surface) === kind} aria-selected={kindOf(surface) === kind}
                 aria-controls={kindOf(surface) === kind ? panelId(`${strip}-${side}`) : undefined} tabIndex={kindOf(surface) === kind ? 0 : -1}
                aria-label={name} data-tip={side === 'left' ? keyTip(name, action, bindings) : name} onClick={() => set(pick(panes, side, kind))}>
                {kind === 'terminal' && c.second && isTerminal(surface) && <i className="sdot" data-status={slotStatus(c, surface === 'terminal2' ? 2 : 1)} />}
                <span className="ptab-i">{icon}</span><span className="ptab-l">{name}</span>
                {kind === 'asks' && !!c.asks?.open.length && <span className="count quiet tnum" data-testid={`pane-${side}-asks-count`}>{c.asks.open.length}</span>}
              </button>
            );
          })}
        </span>
        {/* a head too narrow for the tabs keeps the pane's glyph, and the rest in a menu */}
        <button className="ib bar ptabs-menu" data-testid={`pane-${side}-kinds`} aria-haspopup="menu" aria-label={`Pane: ${KINDS.find((k) => k.kind === kindOf(surface))!.label}`}
          onClick={(e) => kindsMenu(e, side, surface)}>{KINDS.find((k) => k.kind === kindOf(surface))!.icon}<Caret dir="down" /></button>
        <span className="spacer" />
        {two && <button className="ib bar px" data-testid={`pane-${side}-close`} data-tip="Close this pane" aria-label="Close this pane" onClick={() => set(closeSide(panes, side))}><Unsplit side={side} /></button>}
        {split2 && !two && (
          <button className="ib bar px" data-testid="pane-hidden-close" data-tip="Close the pane there is no room for" aria-label="Close the pane there is no room for"
            onClick={() => set(closeSide(panes, side === 'left' ? 'right' : 'left'))}><Unsplit side={side === 'left' ? 'right' : 'left'} /></button>
        )}
        {!split2 && fitsTwo(room) && (
          <button className="btn sm outline psplit" data-testid="pane-split" data-tip="Split in two" aria-label="Split in two" onClick={() => set(split(panes))}><Split /><span className="psplit-l">Split</span></button>
        )}
        {(side === 'right' || !two) && trail}
      </div>
      {on && (
        <div className="pon">
          <MachineLine name={on} className="" testid={`pane-${side}-machine`} />
          <TerminalThere name={on} dir={c.cwd} className="pon-there" testid={`pane-${side}-terminal-there`} away={away} />
        </div>
      )}
      <div className="pbody" {...panelOf(`${strip}-${side}`, kindOf(surface))}>{body(surface, side)}</div>
    </div>
  );

  return (
    <div ref={host} className="panes" data-testid="panes" data-two={two}>
      {two || !split2 ? pane('left', panes.left) : pane(lone, panes[lone]!)}
      {two && panes.right && (
        // the native surfaces are drawn over the page, so the divider is a strip of its own between them
        <i className="pdivider" data-testid="pane-divider" data-tip="Drag to resize" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Resize the panes"
          aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${Math.round(ratio * 100)}% to the left pane`}
          onKeyDown={(e) => {
            const dir = ({ ArrowLeft: -1, ArrowRight: 1 } as Record<string, number>)[e.key];
            if (!dir) return;
            e.preventDefault();
            e.stopPropagation();
            app.store.getState().setRatio(id, fitRatio(Math.min(1, Math.max(0, ratio + dir * (e.shiftKey ? 0.2 : 0.05))), width));
          }}
          onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); }}
          onPointerMove={dragTo} onDoubleClick={(e) => { e.stopPropagation(); app.store.getState().setRatio(id, 0.5); }} />
      )}
      {two && panes.right && pane('right', panes.right)}
    </div>
  );
}
