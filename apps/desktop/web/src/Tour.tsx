import { AGENT_LABEL, HOME_ISLAND } from '@svall/protocol';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { app } from './boot.js';
import { holdCutout, recut } from './cutout.js';
import { useApp } from './hooks.js';
import { keyLabel } from './keys.js';
import { shortPath } from './paths.js';
import { isVeiled } from './selectors.js';
import { clamp } from './settings.js';
import { scopedKey, SETTINGS_KEY, TOUR_KEY, type AppState } from './store/index.js';

const GAP = 14;
type Side = 'top' | 'bottom' | 'left' | 'right';
type Anchor = { id?: string; islandId?: string; cardOpen: boolean };
// the sentence a key starts, which goes with the key when the user leaves it unbound
type Hint = (id: Parameters<typeof keyLabel>[0], rest: string) => string;
// local: shown only while the fleet's home is this Mac
type Step = { at: (a: Anchor) => { sel: string; side: Side }; title: string; body: (k: Hint, cwd: string, agent: string, bindings: Parameters<typeof keyLabel>[1]) => ReactNode; local?: true };

const STEPS: Step[] = [
  {
    // an open terminal card covers the robot on the map
    at: ({ id, cardOpen }) => (id && cardOpen ? { sel: `[data-testid="sb-robot-${id}"]`, side: 'right' }
      : { sel: id ? `[data-testid="token-${id}"]` : '[data-testid^="island-new-"]', side: 'bottom' }),
    title: 'Your first robot',
    body: (k, cwd, agent) => <>{agent}, started in <code>{cwd}</code>. Its card shows whether it is working, waiting on you or done. Double-click it or press Enter to talk to it.{k('newRobot', 'makes another.')}</>,
  },
  {
    at: () => ({ sel: '[data-testid="side-card"]', side: 'left' }),
    title: 'What the robot knows',
    body: (k) => <>Everything here reaches the robot as context. Svall fills it in as the robot works, and you can add your own.{k('toggleSideCard', 'shows or hides it.')}</>,
  },
  {
    // an open terminal card covers the lighthouse; the side card's Resources button opens the same shelf
    at: ({ cardOpen }) => (cardOpen ? { sel: '[data-testid="side-resources"]', side: 'left' }
      : { sel: '[data-testid="resources-lighthouse"], [data-testid="resources-pill"]', side: 'top' }),
    title: 'Resources',
    body: (k) => <>An overview of the instructions, skills and settings your robots get, globally and per island, repo and robot. Edit any of them here.{k('toggleResources', 'opens it.')}</>,
  },
  {
    at: ({ islandId }) => ({ sel: `[data-testid="sb-folder-${islandId}"]`, side: 'right' }),
    title: 'Robots make robots',
    body: () => <>A robot can start other robots, send them messages and create islands.</>,
  },
  {
    // an open terminal card covers mission control's row on the map
    at: ({ cardOpen }) => (cardOpen ? { sel: `[data-testid="sb-folder-${HOME_ISLAND}"]`, side: 'right' } : { sel: '[data-testid="island-label-home"], [data-testid="home-arrange"], [data-testid^="home-action-"], [data-testid="home-new-island"], [data-testid="home-new"]', side: 'top' }),
    title: 'Mission control',
    body: (k) => <>Its robots look after the fleet, not your code. The buttons are quick actions.{k('missionControl', 'asks it anything.')}</>,
  },
  {
    at: () => ({ sel: '', side: 'bottom' }),
    title: 'Keep working while your Mac sleeps',
    body: (k) => <>Svall works best with an always-on Linux server you reach with ssh. Add one in Settings → Machines, and <b>Move to</b> in a robot&apos;s ⋯ menu takes it there with its conversation and changes.{k('toggleSettings', 'opens Settings.')}</>,
    local: true,
  },
  {
    at: () => ({ sel: '', side: 'bottom' }),
    title: 'Keys worth knowing',
    body: (_k, _cwd, _agent, bindings) => {
      const next = keyLabel('nextRobot', bindings), previous = keyLabel('prevRobot', bindings);
      const rows = [
        ['↩', 'Open the selected robot'], [keyLabel('newRobot', bindings), 'New robot'],
        [[next, previous].filter(Boolean).join(' '), next && previous ? 'Next and previous robot' : next ? 'Next robot' : 'Previous robot'],
        [keyLabel('missionControl', bindings), 'Ask mission control'], [keyLabel('toggleView', bindings), 'Map or board'], [keyLabel('palette', bindings), 'Every command'],
      ];
      return <><dl className="tour-keys">{rows.filter(([key]) => key).map(([key, label]) => <div key={label}><dt><kbd>{key}</kbd></dt><dd>{label}</dd></div>)}</dl><p>Change them in Settings → Keyboard.</p></>;
    },
  },
];
const FAR_STEPS = STEPS.filter((s) => !s.local);

// a machine with settings of its own, under its fleet's key or the unscoped one, is past its first run, so
// the tour is only ever offered on the first; a store switched off offers it never
export const readStep = (): number => {
  try {
    const v = localStorage.getItem(TOUR_KEY);
    if (v === null) return localStorage.getItem(SETTINGS_KEY) === null && localStorage.getItem(scopedKey(SETTINGS_KEY, window.__svallHome)) === null ? 0 : STEPS.length;
    return v === 'done' ? STEPS.length : Number(v) || 0;
  } catch {
    return STEPS.length;
  }
};

// The oldest robot off mission control is the one setup started.
const firstRobot = (s: AppState) => Object.values(s.fleet.robots).find((c) => s.fleet.islands[c.islandId]?.kind !== 'home');

// radius is the corner of the one element matched, so the ring keeps a pill round and a card's corners soft
type Box = { left: number; top: number; right: number; bottom: number; radius?: number };
const sameBox = (a?: Box, b?: Box) => a?.left === b?.left && a?.top === b?.top && a?.right === b?.right && a?.bottom === b?.bottom && a?.radius === b?.radius;

// a browser zooms the page with CSS, which rects carry and lengths do not; the shell zooms the page whole
const zoom = () => parseFloat(getComputedStyle(document.documentElement).zoom) || 1;

// every match of the selector in the window, as one box in the page's own pixels
function boxOf(selector: string): Box | undefined {
  const els = [...document.querySelectorAll(selector)].filter((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
  });
  if (els.length === 0) return undefined;
  const rs = els.map((e) => e.getBoundingClientRect()), z = zoom();
  const radius = els.length === 1 ? parseFloat(getComputedStyle(els[0]).borderTopLeftRadius) || 0 : undefined;
  return { left: Math.min(...rs.map((r) => r.left)) / z, top: Math.min(...rs.map((r) => r.top)) / z, right: Math.max(...rs.map((r) => r.right)) / z, bottom: Math.max(...rs.map((r) => r.bottom)) / z, radius };
}

// beside the anchor on its side, kept in the window; the arrow follows the anchor's middle.
// With its anchor out of sight it stands mid-window, so Next and Skip never go with it
function place(side: Side, b: Box | undefined, w: number, h: number, vw: number, vh: number): React.CSSProperties {
  if (!b) return { left: (vw - w) / 2, top: (vh - h) / 2 };
  const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
  const left = clamp(side === 'left' ? b.left - GAP - w : side === 'right' ? b.right + GAP : cx - w / 2, GAP, vw - w - GAP);
  const top = clamp(side === 'top' ? b.top - GAP - h : side === 'bottom' ? b.bottom + GAP : cy - h / 2, GAP, vh - h - GAP);
  const arrow = side === 'top' || side === 'bottom' ? clamp(cx - left, 20, w - 20) : clamp(cy - top, 20, h - 20);
  return { left, top, '--arrow': `${arrow}px` } as React.CSSProperties;
}

export function Tour() {
  const [step, setStep] = useState(readStep);
  const ready = useApp((s) => s.loaded && s.view === 'map' && !s.settingsOpen && !s.fleet.scribeAsk && !s.namingRobot && !s.namingIsland && !s.fleetPicker);
  const first = useApp((s) => firstRobot(s)?.id);
  const islandId = useApp((s) => firstRobot(s)?.islandId);
  const cwd = useApp((s) => shortPath(firstRobot(s)?.cwd ?? s.fleet.defaultCwd ?? '~'));
  const agent = useApp((s) => { const c = firstRobot(s); const kind = c?.agent?.kind ?? s.fleet.mainAgent; return kind ? AGENT_LABEL[kind] : 'A shell'; });
  const bindings = useApp((s) => s.settings.bindings);
  const [box, setBox] = useState<Box>();
  const [size, setSize] = useState({ w: 300, h: 0 });
  const [view, setView] = useState({ w: innerWidth, h: innerHeight });
  const bubble = useRef<HTMLDivElement>(null);
  const cardOpen = useApp((s) => s.card !== undefined);
  const steps = useApp((s) => (s.via ? FAR_STEPS : STEPS));
  const cur = ready ? steps[step] : undefined;
  const at = cur?.at({ id: first, islandId, cardOpen });
  const selector = at?.sel;
  const go = (next: number) => {
    try { localStorage.setItem(TOUR_KEY, next >= steps.length ? 'done' : String(next)); } catch { /* remembered, not required */ }
    setStep(next);
  };

  // the map pans, the side card eases in and the window resizes, so the anchor and the window are measured every
  // frame; the bubble moves with them, and the hole a terminal under it gives up has to follow
  useEffect(() => {
    setBox(undefined);
    let raf = 0, held = '';
    const tick = () => {
      const b = selector ? boxOf(selector) : undefined;
      setBox((prev) => (sameBox(prev, b) ? prev : b));
      setView((prev) => (prev.w === innerWidth && prev.h === innerHeight ? prev : { w: innerWidth, h: innerHeight }));
      const el = bubble.current;
      if (el) {
        setSize((prev) => (prev.w === el.offsetWidth && prev.h === el.offsetHeight ? prev : { w: el.offsetWidth, h: el.offsetHeight }));
        const r = el.getBoundingClientRect(), at = `${r.left} ${r.top} ${r.width} ${r.height}`;
        if (at !== held) { held = at; recut(app.bridge); }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [selector]);

  // the tour starts on the robot, selected so Enter opens it and with its side card open for the second step;
  // only once, so a robot picked since keeps the selection when a sheet or the settings close
  const started = useRef(false);
  useEffect(() => {
    if (!ready || !first || step > 0 || started.current) return;
    started.current = true;
    const s = app.store.getState();
    s.select(first);
    s.toggleSideCard(true);
  }, [ready, step, first]);

  const shown = Boolean(cur);
  useEffect(() => (shown && bubble.current ? holdCutout(app.bridge, bubble.current, true) : undefined), [shown, step]);

  // Escape ends the tour before the page's own Escape on the window closes the card. A field, menu or dialog that
  // takes Escape stops it before the document, the editor keeps its keys, and a map drag's Escape is left to cancel it
  useEffect(() => {
    if (!shown) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isVeiled(app.store.getState())) return;
      if ((e.target as Element | null)?.closest?.('.cm-editor') || document.querySelector('.map[data-dragging="true"]')) return;
      e.stopPropagation();
      go(steps.length);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [shown]);

  // a press anywhere but the bubble moves on; one on a terminal never reaches the page, so the shell reports it
  useEffect(() => {
    if (!shown) return;
    const next = () => { if (!isVeiled(app.store.getState())) go(step + 1); };
    const away = (e: Event) => { if (!bubble.current?.contains(e.target as Node)) next(); };
    window.addEventListener('pointerdown', away, true);
    const off = app.bridge.onMessage((m) => { if (m.type === 'shell.pressedAway') next(); });
    return () => { window.removeEventListener('pointerdown', away, true); off(); };
  }, [shown, step]);

  if (!cur || !at) return null;
  const k: Hint = (id, rest) => { const key = keyLabel(id, bindings); return key ? ` ${key} ${rest}` : ''; };
  const last = step === steps.length - 1;
  const z = zoom(), vw = view.w / z, vh = view.h / z;
  const ring = box && { left: Math.max(box.left - 6, 3), top: Math.max(box.top - 6, 3), right: Math.min(box.right + 6, vw - 3), bottom: Math.min(box.bottom + 6, vh - 3), radius: (box.radius ?? 12) + 6 };
  return (
    <>
      {ring && <div className="tour-ring" style={{ left: ring.left, top: ring.top, width: ring.right - ring.left, height: ring.bottom - ring.top, borderRadius: clamp(ring.radius, 10, (ring.bottom - ring.top) / 2) }} />}
      <div key={`tour-${step}`} ref={bubble} className="tour dialog" data-testid="tour" data-side={box ? at.side : undefined} style={place(at.side, box, size.w, size.h, vw, vh)} role="dialog" aria-label={cur.title}>
        <div className="kicker">{step + 1} of {steps.length}</div>
        <div className="tour-title">{cur.title}</div>
        <div className="tour-body">{cur.body(k, cwd, agent, bindings)}</div>
        <div className="tour-acts">
          {!last && <button className="btn ghost" data-testid="tour-skip" onClick={() => go(steps.length)}>Skip tour</button>}
          <button className="btn pri" data-testid="tour-next" onClick={() => go(step + 1)}>{last ? 'Done' : 'Next'}</button>
        </div>
      </div>
    </>
  );
}
