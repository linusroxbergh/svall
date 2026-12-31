import { useEffect, useRef, useState } from 'react';
import { app } from './boot.js';
import { Banner } from './Banner.js';
import { Board } from './Board.js';
import { openConfig, revealFile, shim } from './bridge.js';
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
import { Caret, Close } from './icons.js';
import { IslandCard } from './IslandCard.js';
import { keyTip } from './keys.js';
import { LinkAsk } from './LinkAsk.js';
import { Map } from './map/Map.js';
import { OVERLAY_BELOW, RAIL_BELOW, sideCardStep, useNarrower } from './narrow.js';
import { MissionPrompt } from './MissionPrompt.js';
import { FleetUpgradeSheet } from './FleetUpgradeSheet.js';
import { HomeSheet } from './HomeSheet.js';
import { SeedSheet } from './SeedSheet.js';
import { MoveSheet } from './MoveSheet.js';
import { CreationDialog } from './CreationDialog.js';
import { PlacingAsk, ScribeAsk } from './ScribeAsk.js';
import { SettingsCard } from './SettingsCard.js';
import { Collapse, SideCard } from './SideCard.js';
import { SideGrip } from './SideGrip.js';
import { Starting } from './Starting.js';
import { State } from './State.js';
import { Sidebar } from './Sidebar.js';
import { Tips } from './Tips.js';
import { CrewAwayBanner, FleetUpgradeBanner, HomeBanner, HomeMoveBanner, ReleaseBanner } from './HomeBanner.js';
import { Tour } from './Tour.js';
import { UtilityDock } from './UtilityDock.js';
import { theme } from './theme.js';

// what is wrong, then what to do about it
const OUTDATED = (): [string, string] => (window.__svallVariant === 'release'
  ? ['Svall and its background service run different versions.', 'Quit and reopen Svall.']
  : ['The app and Svall\'s background service run different versions.', 'Run pnpm desktop:install, then reopen the app.']);

// the islands fold to the rail in a narrow window, and the side card lying over the work steps aside for a terminal card
function useNarrowWindow(): void {
  const rail = useNarrower(RAIL_BELOW);
  useEffect(() => app.store.getState().foldSidebar(rail), [rail]);
  const over = useNarrower(OVERLAY_BELOW);
  const card = useApp((s) => s.card);
  const was = useRef({ over, card });
  useEffect(() => {
    const step = sideCardStep(was.current, { over, card });
    if (step) app.store.getState().stowSideCard(step === 'stow');
    was.current = { over, card };
  }, [over, card]);
}

type EdgeTabProps = { className: string; testid: string; tip: string; label: string; dir: 'left' | 'right'; onClick(): void };

/** The tab that brings a folded panel back. It stands over a terminal card, and takes its rect from the native surface drawn there. */
function EdgeTab({ className, testid, tip, label, dir, onClick }: EdgeTabProps) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => (ref.current ? holdCutout(app.bridge, ref.current) : undefined), []);
  return <button ref={ref} className={`${className} edge-tab`} data-testid={testid} data-tip={tip} aria-label={label} onClick={onClick}><Caret dir={dir} /></button>;
}

/** The side card beside the work, or over its right edge in a narrow window. */
function SideDock({ children }: { children: React.ReactNode }) {
  const over = useNarrower(OVERLAY_BELOW);
  const box = useRef<HTMLDivElement>(null);
  // terminals are drawn over the page, so a card lying over one needs its rect given up
  useEffect(() => (over && box.current ? holdCutout(app.bridge, box.current) : undefined), [over]);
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
  useNarrowWindow();
  useEffect(() => { const t = setTimeout(() => setWaiting(false), theme.connectGraceMs); return () => clearTimeout(t); }, []);

  if (!loaded && waiting && !feedbackOpen && status !== 'outdated') return <div className="connect" data-testid="connect-screen"><Starting /></div>;
  if (!loaded) {
    const log = shell && `${shell.home}/svalld.log`;
    const [fact, todo] = status === 'outdated' ? OUTDATED()
      : ['Svall\'s background service is not running.', !log ? <>Run <code>{shim()} setup</code> in a terminal, or open this page with <code>?port=&amp;token=</code>.</>
        : shell.log.length === 0 ? <>Run <code>{shim()} setup</code> in a terminal.</> : 'The end of its log is below.'];
    return (
      <div className="connect" data-testid="connect-screen">
        <State mark="still" title={fact.replace(/\.$/, '')} actions={<>
          <button className="btn pri" data-testid="connect-retry" onClick={() => window.location.reload()}>Try again</button>
          <button className="btn" data-testid="connect-feedback" onClick={() => app.store.getState().toggleFeedback()}>Send feedback</button>
        </>}>
          <div className="state-small">
            <p>{todo}</p>
            {log && (
              <div className="setup-code">
                <code>{log}</code>
                <button className="btn sm" data-testid="connect-log-reveal" onClick={() => revealFile(app.bridge, log, shell.machine)}>Reveal</button>
              </div>
            )}
          </div>
        </State>
        {log && shell.log.length > 0 && <pre className="connect-log" data-testid="connect-log">{shell.log.join('\n')}</pre>}
        {feedbackOpen && <FeedbackPopover onClose={() => app.store.getState().toggleFeedback(false)} hint="The last lines of svalld.log."
          diagnostics={async () => connectDiagnostics(shell ?? { home: '', log: [], op: false }, status === 'outdated')} />}
      </div>
    );
  }
  const lost = status === 'outdated' ? OUTDATED() : ['Lost the connection to Svall\'s background service.', 'Reconnecting…'];
  return (
    <div className="app">
      {status !== 'online' && <Banner tone="dan" busy={status !== 'outdated'} testid="offline-banner"><span><b>{lost[0]}</b> <span className="banner-sub">{lost[1]}</span></span></Banner>}
      <HomeBanner />
      <ReleaseBanner />
      <FleetUpgradeBanner />
      <HomeMoveBanner />
      <CrewAwayBanner />
      {configErrors.length > 0 && (
        <Banner tone="warn" testid="config-errors">
          <span>Ghostty config: {configErrors.join('; ')}</span>
          {shell && <button className="btn sm pri" data-testid="config-errors-open" onClick={() => openConfig(app.bridge, 'ghostty')}>Open config</button>}
          <button className="ib" data-testid="config-errors-dismiss" data-tip="Dismiss" aria-label="Dismiss" onClick={() => app.store.getState().setConfigErrors([])}><Close /></button>
        </Banner>
      )}
      <div className="main">
        {archive ? <Archive /> : <>
          {sidebarOpen && <Sidebar />}
          {sidebarOpen && <SideGrip side="sidebar" />}
          {!sidebarOpen && (
            <EdgeTab className="sb-show" testid="sidebar-show" tip="Show sidebar" label="Show sidebar" dir="right"
              onClick={() => app.store.getState().toggleSidebar(true)} />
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
            <EdgeTab className="side-show" testid="side-show" tip={keyTip('Show the side card', 'toggleSideCard', bindings)} label="Show the side card" dir="left"
              onClick={() => app.store.getState().toggleSideCard(true)} />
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
      <FleetUpgradeSheet />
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
