import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AGENT_LABEL, DORMANT_AFTER_HOURS, type FleetState } from '@svall/protocol';
import { openSecondTerminal, retryMove, reviveRobot, startFresh } from './actions.js';
import { app, deps } from './boot.js';
import { rectOf } from './bridge.js';
import { useApp } from './hooks.js';
import { splitRaw } from './host.js';
import { Away } from './OnMachine.js';
import { awayLine, destinationName } from './placement.js';
import { Said } from './Said.js';
import { State } from './State.js';
import { isVeiled, resumeErrorOf } from './selectors.js';
import { secondKey } from './terminals.js';

// the fleet only closes an agent left idle past its limit; one that ends sooner was ended by hand
const closedForIdleness = (f: FleetState, id: string): boolean => {
  const a = f.robots[id]?.agent;
  const hours = f.dormantAfterHours ?? DORMANT_AFTER_HOURS;
  return !!a && hours > 0 && Date.now() - a.lastActivityAt >= hours * 3_600_000;
};

export function TerminalArea({ id, opacity, second, aside }: { id: string; opacity?: number; second?: boolean; aside?: boolean }) {
  const c = useApp((s) => s.fleet.robots[id]);
  const key = second ? secondKey(id) : id;
  const error = useApp((s) => s.terminalErrors[key]);
  const failed = resumeErrorOf(second ? c?.second : c);
  const veiled = useApp(isVeiled);
  // a robot between machines, or on a worker the home cannot reach, has no terminal to show here
  const movingTo = useApp((s) => { const m = s.fleet.robots[id]?.moving; return m && destinationName(s.fleet, m.to, s.via); });
  const unreachable = useApp((s) => { const r = s.fleet.robots[id]; return r && awayLine(s.fleet, r, s.via, s.home); });
  const switching = !second && c?.handover && !c.handoverError && c.handover.phase !== 'waiting';
  const away = !!movingTo || !!unreachable || !!switching;
  // the last lines this Mac saw of the robot's pane there, asked once each time its worker is lost
  const lost = !!unreachable && !second;
  const [lastScreen, setLastScreen] = useState('');
  useEffect(() => {
    if (!lost) return;
    let left = false;
    app.api().call('term.lastScreen', { id }).then((r) => { if (!left) setLastScreen(r.text.replace(/\r/g, '').trimEnd()); }, () => {});
    return () => { left = true; setLastScreen(''); };
  }, [id, lost]);
  // the capture runs from the scrollback down to the screen, which is what shows
  const screenRef = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const el = screenRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastScreen]);
  // read as the veil lifts, from the render that lifted it
  const keepPageFocus = useApp((s) => s.keepPageFocus);
  const ref = useRef<HTMLDivElement>(null);
  const dormant = second ? !c?.second?.tmux : !c?.tmux;
  const alpha = useRef(opacity);
  alpha.current = opacity;

  // opening a dormant robot wakes it; one the open card walks to wakes once it has stayed in view a moment, so passing by
  // wakes nothing. One whose window is lost while open, bar a close for idleness, or that fails to wake or to resume, waits for the button
  const [held, setHeld] = useState(false);
  const [asked, setAsked] = useState(false);
  const windowId = c?.tmux?.windowId;
  useEffect(() => {
    if (!windowId) return;
    setHeld(false);
    return () => { if (!closedForIdleness(app.store.getState().fleet, id)) setHeld(true); };
  }, [windowId]);
  const active = useApp((s) => s.active);
  // only the terminal's first look wakes at once; a later one waits too, so the hold of a window lost while open lands first
  const opening = useRef(true);
  useEffect(() => {
    const first = opening.current;
    opening.current = false;
    if (second || !dormant || held || failed || away || !active) return;
    const t = setTimeout(() => {
      const cur = app.store.getState().fleet.robots[id];
      if (cur && !cur.tmux) void reviveRobot(deps(), id).then((ok) => { if (!ok) setHeld(true); });
    }, first && !app.store.getState().cardWalked ? 0 : 1000);
    return () => clearTimeout(t);
  }, [id, second, dormant, held, failed, away, active]);

  useEffect(() => {
    if (away || dormant || error || veiled) return;
    const el = ref.current;
    if (!el) return;
    const m = app.manager();
    m.show(key, rectOf(el), alpha.current, !keepPageFocus && !aside).catch(() => {});
    const ro = new ResizeObserver(() => m.move(key, rectOf(el)));
    ro.observe(el);
    return () => { ro.disconnect(); m.hide(key); };
  }, [key, away, dormant, error, veiled]);

  // a changed opacity restates the surface where it is; re-running the attach effect would flicker it.
  // the settings sliders keep the keyboard, so the surface only takes focus while they are away
  useEffect(() => {
    const el = ref.current;
    const s = app.store.getState();
    if (!el || away || veiled || !s.terminals[key]) return;
    app.manager().show(key, rectOf(el), opacity, !s.settingsOpen && !keepPageFocus && !aside).catch(() => {});
  }, [key, opacity, away, veiled]);

  // the mark keeps its error until a retry gets past the step that stopped
  const [retrying, setRetrying] = useState(false);

  if (!c) return null;
  if (switching) return <div className="revive" data-testid="terminal-handover"><State title="Starting a fresh conversation…" /></div>;
  if (movingTo) {
    const stopped = retrying ? undefined : c.moving?.error;
    return (
      <div className="revive" data-testid="terminal-moving">
        <State title={stopped ? `The move to ${movingTo} stopped` : `Moving to ${movingTo}…`}
          actions={stopped && <button className="btn sm pri" data-testid="move-retry" onClick={() => { setRetrying(true); void retryMove(deps(), c.moving!.id).finally(() => setRetrying(false)); }}>Try again</button>}>
          {stopped && <div data-testid="move-error"><Said {...splitRaw(stopped)} /></div>}
        </State>
      </div>
    );
  }
  if (unreachable) {
    return (
      <div className="revive away">
        <Away id={id} line={unreachable} testid="terminal-unreachable" />
        {lastScreen && <pre ref={screenRef} tabIndex={0} aria-label="Last screen the worker sent" data-testid="terminal-last-screen">{lastScreen}</pre>}
      </div>
    );
  }
  if (error) {
    return (
      <div className="revive" data-testid="terminal-error">
        <State title={error} actions={<button className="btn sm pri" data-testid="retry" onClick={() => app.store.getState().termRetry(key)}>Try again</button>} />
      </div>
    );
  }
  if (dormant) {
    // a second terminal with no record yet is still being opened; one with a record is dormant and waits for the button
    if (second && !c.second) return <div className="revive" data-testid="second-starting"><State title="Starting the terminal…" /></div>;
    if (second || held || failed) {
      const old = failed ? (second ? c.second : c)?.agent : undefined;
      return (
        <div className="revive">
          <State actions={old && asked ? (
            <>
              <button className="btn sm pri" data-testid="fresh-go" onClick={() => { setAsked(false); void startFresh(deps(), id, second); }}>Start fresh</button>
              <button className="btn sm" data-testid="fresh-cancel" onClick={() => setAsked(false)}>Cancel</button>
            </>
          ) : (
            <>
              <button className="btn sm pri" data-testid="revive" onClick={() => (second ? openSecondTerminal(deps(), id) : void reviveRobot(deps(), id))}>Wake {c.name}</button>
              {old && <button className="btn sm" data-testid="fresh" onClick={() => setAsked(true)}>Start fresh from summary</button>}
            </>
          )}>
            {failed && <div data-testid="resume-error"><Said {...splitRaw(failed)} /></div>}
            {old && asked && <p data-testid="fresh-ask">Start a new {AGENT_LABEL[old.kind]} conversation here from a summary of session {old.sessionId}? The old conversation stays where it is.</p>}
          </State>
        </div>
      );
    }
    return <div className="revive" data-testid="resuming"><State title={c.revive?.command ? 'Resuming the conversation…' : 'Starting the terminal…'} /></div>;
  }
  return (
    <div ref={ref} className="surface" data-testid="surface" data-robot={id} data-term={key}>
      {!app.bridge.present && <span>terminal{second ? ' 2' : ''} · {c.name}</span>}
    </div>
  );
}
