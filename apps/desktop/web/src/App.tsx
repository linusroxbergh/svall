import { useEffect, useRef, useState } from 'react';
import { app } from './boot.js';
import { Board } from './Board.js';
import { revealFile, shim } from './bridge.js';
import { CommandPalette } from './CommandPalette.js';
import { holdCutout } from './cutout.js';
import { Archive } from './Archive.js';
import { ConfirmArchive, ConfirmClose, ConfirmDeleteColumn, ConfirmDeleteIsland, ConfirmSleep } from './Confirm.js';
import { ContextMenu } from './ContextMenu.js';
import { FeedbackPopover } from './FeedbackPanel.js';
import { connectDiagnostics } from './feedback.js';
import { FleetPicker } from './FleetPicker.js';
import { FleetSummary } from './FleetSummary.js';
import { useApp } from './hooks.js';
import { HostSetup } from './HostSetup.js';
import { Caret } from './icons.js';
import { IslandCard } from './IslandCard.js';
import { keyTip } from './keys.js';
import { LinkAsk } from './LinkAsk.js';
import { Map } from './map/Map.js';
import { MissionPrompt } from './MissionPrompt.js';
import { HomeSheet } from './HomeSheet.js';
import { SeedSheet } from './SeedSheet.js';
import { MoveSheet } from './MoveSheet.js';
import { CreationDialog } from './CreationDialog.js';
import { PlacingAsk, ScribeAsk } from './ScribeAsk.js';
import { SettingsCard } from './SettingsCard.js';
import { Collapse, SideCard } from './SideCard.js';
import { SideGrip } from './SideGrip.js';
import { Starting } from './Starting.js';
import { Sidebar } from './Sidebar.js';
import { Tips } from './Tips.js';
import { CrewAwayBanner, HomeBanner, HomeMoveBanner } from './HomeBanner.js';
import { Tour } from './Tour.js';
import { UtilityDock } from './UtilityDock.js';
import { theme } from './theme.js';

// what is wrong, then what to do about it
const OUTDATED = (): [string, string] => (window.__svallVariant === 'release'
  ? ['Svall and its background service run different versions.', 'Quit and reopen Svall.']
  : ['The app and Svall\'s background service run different versions.', 'Run pnpm desktop:install, then reopen the app.']);

// window widths, in CSS pixels, under which the side card lies over the work and the islands fold to their rail
const OVERLAY_BELOW = 1100;
const RAIL_BELOW = 900;

function useNarrower(px: number): boolean {
  const query = `(max-width: ${px - 0.02}px)`;
  // a page without media queries, as under test, is a wide window
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const read = () => setNarrow(mq.matches);
    mq.addEventListener('change', read);
    return () => mq.removeEventListener('change', read);
  }, [query]);
  return narrow;
}

// the islands fold to the rail as the window narrows past RAIL_BELOW and come back as it widens, without touching the
// choice storage keeps; opening them while narrow is left alone
function useRailWhenNarrow(): void {
  const narrow = useNarrower(RAIL_BELOW);
  const folded = useRef(false);
  useEffect(() => {
    const s = app.store.getState();
    if (narrow && s.sidebarOpen) { folded.current = true; s.toggleSidebar(false, false); }
    if (!narrow && folded.current) { folded.current = false; if (!s.sidebarOpen) s.toggleSidebar(true, false); }
  }, [narrow]);
}

/** The side card beside the work, or over its right edge in a narrow window, where Escape or a terminal card opening puts it away. */
function SideDock({ children }: { children: React.ReactNode }) {
  const over = useNarrower(OVERLAY_BELOW);
  const card = useApp((s) => s.card);
  const box = useRef<HTMLDivElement>(null);
  // a card that opens, or a window that narrows under one, sends it away; shown again over a card, it stays
  const was = useRef({ over, card });
  useEffect(() => {
    if (over && card && (card !== was.current.card || !was.current.over)) app.store.getState().toggleSideCard(false, false);
    was.current = { over, card };
  }, [over, card]);
  // terminals are drawn over the page, so a card lying over one needs its rect given up
  useEffect(() => (over && box.current ? holdCutout(app.bridge, box.current) : undefined), [over]);
  useEffect(() => {
    if (!over) return;
    const key = (e: KeyboardEvent) => {
      // only with the keys on the page itself or on the card, so a field, a dialog or a panel keeps its own Escape
      const t = e.target as Element;
      if (e.key !== 'Escape' || e.defaultPrevented || (t !== document.body && !box.current?.contains(t)) || t.closest('input, textarea, [contenteditable="true"]')) return;
      app.store.getState().toggleSideCard(false, false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [over]);
  return <div ref={box} className="side-dock" data-over={over} data-testid="side-dock">{children}</div>;
}

/** The Machines panel stands beside every screen, so a terminal in it lives through the fleet loading. */
export function App() {
  return <><Screen /><HostSetup /></>;
}

function Screen() {
  const loaded = useApp((s) => s.loaded);
  const status = useApp((s) => s.status);
  const configErrors = useApp((s) => s.configErrors);
  const shell = useApp((s) => s.shell);
  const archive = useApp((s) => s.archiveOpen);
  const view = useApp((s) => s.view);
  const sideCardOpen = useApp((s) => s.sideCardOpen);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const feedbackOpen = useApp((s) => s.feedbackOpen);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const selectedId = useApp((s) => (s.selectedId && s.fleet.robots[s.selectedId] ? s.selectedId : undefined));
  const selectedIslandId = useApp((s) => s.selectedIslandId);
  const bindings = useApp((s) => s.settings.bindings);
  // a launch finds svalld in moments, even one still starting; the setup hint and the log wait out that grace
  const [waiting, setWaiting] = useState(true);
  useRailWhenNarrow();
  useEffect(() => { const t = setTimeout(() => setWaiting(false), theme.connectGraceMs); return () => clearTimeout(t); }, []);

  if (!loaded && waiting && !feedbackOpen && status !== 'outdated') return <div className="connect" data-testid="connect-screen"><Starting /></div>;
  if (!loaded) {
    const log = shell && `${shell.home}/svalld.log`;
    return (
      <div className="connect" data-testid="connect-screen">
        <div>
          {status === 'outdated' ? OUTDATED().join(' ') : 'Svall\'s background service is not running.'}<br />
          {!log && <small>run <code>{shim()} setup</code>, or open this page with <code>?port=&amp;token=</code></small>}
          {log && (
            <>
              {shell.log.length === 0 && status !== 'outdated' && <><small>run <code>{shim()} setup</code></small><br /></>}
              <small>log: <code>{log}</code> <button className="btn" data-testid="connect-log-reveal" onClick={() => revealFile(app.bridge, log, shell.machine)}>Reveal</button></small>
              {shell.log.length > 0 && <pre className="connect-log" data-testid="connect-log">{shell.log.join('\n')}</pre>}
            </>
          )}
          <button className="btn" data-testid="connect-feedback" onClick={() => app.store.getState().toggleFeedback()}>Send feedback</button>
        </div>
        {feedbackOpen && <FeedbackPopover onClose={() => app.store.getState().toggleFeedback(false)} hint="The last lines of svalld.log."
          diagnostics={async () => connectDiagnostics(shell ?? { home: '', log: [], op: false }, status === 'outdated')} />}
      </div>
    );
  }
  const lost = status === 'outdated' ? OUTDATED() : ['Lost the connection to Svall\'s background service.', 'Reconnecting…'];
  return (
    <div className="app">
      {status !== 'online' && <div className="banner dan" data-testid="offline-banner"><span><b>{lost[0]}</b> <span className="banner-sub">{lost[1]}</span></span></div>}
      <HomeBanner />
      <HomeMoveBanner />
      <CrewAwayBanner />
      {configErrors.length > 0 && (
        <div className="banner warn" data-testid="config-errors">
          <span>Ghostty config: {configErrors.join('; ')}</span>
          <button className="btn sm" data-testid="config-errors-dismiss" onClick={() => app.store.getState().setConfigErrors([])}>Close</button>
        </div>
      )}
      <div className="main">
        {archive ? <Archive /> : <>
          {sidebarOpen && <Sidebar />}
          {sidebarOpen && <SideGrip side="sidebar" />}
          {!sidebarOpen && (
            <button className="sb-show" data-testid="sidebar-show" data-tip="Show the islands" aria-label="Show the islands"
              onClick={() => app.store.getState().toggleSidebar(true)}><Caret dir="right" /></button>
          )}
          {view === 'map' ? <Map /> : <Board />}
          {sideCardOpen && (
            <SideDock>
              <SideGrip side="card" />
              <Collapse />
              {selectedId ? <SideCard id={selectedId} /> : selectedIslandId ? <IslandCard id={selectedIslandId} /> : <FleetSummary />}
            </SideDock>
          )}
          {!sideCardOpen && (
            <button className="side-show" data-testid="side-show" data-tip={keyTip('Show the side card', 'toggleSideCard', bindings)}
              aria-label="Show the side card" onClick={() => app.store.getState().toggleSideCard(true)}><Caret dir="left" /></button>
          )}
        </>}
        <UtilityDock />
        {settingsOpen && <SettingsCard />}
      </div>
      <CreationDialog />
      <MissionPrompt />
      <CommandPalette />
      <ConfirmArchive />
      <ConfirmClose />
      <ConfirmSleep />
      <ConfirmDeleteIsland />
      <MoveSheet />
      <HomeSheet />
      <SeedSheet />
      <ConfirmDeleteColumn />
      <ScribeAsk />
      <PlacingAsk />
      <FleetPicker />
      <LinkAsk />
      <ContextMenu />
      <Tour />
      <Tips />
    </div>
  );
}
