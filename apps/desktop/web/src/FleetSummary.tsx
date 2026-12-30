import { newIsland } from './actions.js';
import { app, deps } from './boot.js';
import { useApp, usePanelWidth } from './hooks.js';
import { Plus } from './icons.js';
import { fleetActions } from './menus.js';
import { MoreButton } from './MoreButton.js';
import { robotsOf, countsByStatus, DISPLAY_STATUSES, islandsSorted, isUnread, statusName, statusOf, type DisplayStatus } from './selectors.js';

export function FleetSummary() {
  const fleet = useApp((s) => s.fleet);
  const via = useApp((s) => s.via);
  const width = usePanelWidth('card');
  const robots = Object.values(fleet.robots);
  const islands = islandsSorted(fleet);
  const counts = countsByStatus(fleet, via);
  const need = robots.filter((c) => statusOf(c, fleet, via) === 'blocked').length;
  const unread = robots.filter(isUnread).length;
  // a status row selects the first robot in that state, an island row the island
  const first = (s: DisplayStatus) => { const c = robots.find((k) => statusOf(k, fleet, via) === s); if (c) app.store.getState().select(c.id); };
  return (
    <aside className="side" style={width} data-testid="fleet-summary">
      <div className="kicker">The fleet</div>
      <h2 className="h2">{robots.length} {robots.length === 1 ? 'robot' : 'robots'}<br />on {islands.length} {islands.length === 1 ? 'island' : 'islands'}</h2>
      <div className="desc">{need} {need === 1 ? 'needs' : 'need'} you, {unread} unread.</div>
      <div className="side-secs">
        <div className="rows">
          {[...DISPLAY_STATUSES, ...(['moving', 'unknown'] as const).filter((s) => counts[s] > 0)].map((s) => (
            <button key={s} type="button" className="row fleet-row" data-testid={`fleet-status-${s}`} disabled={!counts[s]} onClick={() => first(s)}>
              <span className="sname"><i className="sdot" data-status={s} />{statusName(s)}</span>
              <b className="tnum">{counts[s]}</b>
            </button>
          ))}
        </div>
        <div className="rows">
          {islands.map((i) => (
            <button key={i.id} type="button" className="row fleet-row" data-testid={`fleet-island-${i.id}`} onClick={() => app.store.getState().selectIsland(i.id)}>
              {i.name}<b className="tnum">{robotsOf(fleet, i.id).length}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="acts">
        <button className="btn sm pri" data-testid="fleet-new-robot" onClick={() => app.store.getState().setNamingRobot(true)}><Plus size="xs" />New robot</button>
        <button className="btn sm" data-testid="fleet-new-island" onClick={() => newIsland(deps())}>New island</button>
        <MoreButton label="More fleet actions" testid="fleet-more" items={fleetActions} />
      </div>
    </aside>
  );
}
