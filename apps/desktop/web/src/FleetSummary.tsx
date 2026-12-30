import type { Robot } from '@svall/protocol';
import { newIsland } from './actions.js';
import { app, deps } from './boot.js';
import { useApp, usePanelWidth } from './hooks.js';
import { Plus } from './icons.js';
import { asksText } from './indicators.js';
import { fleetActions } from './menus.js';
import { MoreButton } from './MoreButton.js';
import { countsByStatus, DISPLAY_STATUSES, islandsSorted, isUnread, robotsByPriority, statusName, statusOf, wantsUser, type DisplayStatus } from './selectors.js';

// why a robot wants the user, in the words of what is waiting
const reasonOf = (c: Robot, status: DisplayStatus): string =>
  [status === 'blocked' && 'waiting on you', isUnread(c) && 'finished a turn', !!c.asks?.open.length && asksText(c.asks.open.length)].filter(Boolean).join(' · ');

/** The card while nothing is selected: the robots that want you, most pressing first, then the fleet in one line of states. */
export function FleetSummary() {
  const fleet = useApp((s) => s.fleet);
  const via = useApp((s) => s.via);
  const width = usePanelWidth('card');
  const robots = Object.values(fleet.robots);
  const islands = islandsSorted(fleet);
  const counts = countsByStatus(fleet, via);
  const needs = robotsByPriority(fleet, via).filter((c) => wantsUser(c, fleet, via));
  const states = [...DISPLAY_STATUSES, 'moving', 'unknown'].filter((s) => counts[s as DisplayStatus] > 0) as DisplayStatus[];
  // a state selects the first robot in it
  const first = (s: DisplayStatus) => { const c = robots.find((k) => statusOf(k, fleet, via) === s); if (c) app.store.getState().select(c.id); };
  return (
    <aside className="side" style={width} data-testid="fleet-summary">
      <div className="kicker">The fleet</div>
      <h2 className="h2" data-testid="fleet-needs-title">{needs.length ? `${needs.length} ${needs.length === 1 ? 'robot wants' : 'robots want'} you` : 'Nothing needs you'}</h2>
      <div className="desc">{robots.length} {robots.length === 1 ? 'robot' : 'robots'} on {islands.length} {islands.length === 1 ? 'island' : 'islands'}</div>
      <div className="side-secs">
        {needs.length > 0 && (
          <div className="rows">
            {needs.map((c) => {
              const status = statusOf(c, fleet, via);
              return (
                <button key={c.id} type="button" className="row fleet-row fleet-need" data-testid={`fleet-need-${c.id}`} onClick={() => app.store.getState().select(c.id)}>
                  <span className="sname"><i className="sdot" data-status={status} />{c.name}</span>
                  <span className="fleet-why">{reasonOf(c, status)}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="fleet-states">
          {states.map((s) => (
            <button key={s} type="button" className="fleet-state" data-testid={`fleet-status-${s}`} onClick={() => first(s)}>
              <i className="sdot" data-status={s} /><b className="tnum">{counts[s]}</b> {statusName(s)}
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
