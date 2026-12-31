import { app } from './boot.js';
import { Dialog } from './Dialog.js';
import { cancelFleetUpgrade, confirmFleetUpgrade } from './fleetUpgrade.js';
import { useApp } from './hooks.js';

const names = (ns: string[]): string => new Intl.ListFormat('en').format(ns);

/** Asks before the fleet's machines are upgraded to this Mac's release, one at a time, saying that robots keep running. */
export function FleetUpgradeSheet() {
  const u = useApp((s) => (s.fleetUpgrade?.state === 'asking' ? s.fleetUpgrade : undefined));
  if (!u) return null;
  const cancel = () => cancelFleetUpgrade(app.store);
  const home = u.machines.find((m) => m.home);
  const n = u.machines.length;
  return (
    <Dialog testid="fleet-upgrade" title={`Upgrade the fleet to ${u.release}`} closeTestid="fleet-upgrade-close" onClose={cancel} onBack={cancel}>
      {u.changed && <p className="modal-note" data-testid="fleet-upgrade-changed">The fleet moved on while this was open; this is what it needs now.</p>}
      <p className="modal-note" data-testid="fleet-upgrade-order">
        {names(u.machines.map((m) => m.name))} {n === 1 ? 'gets' : 'get'} this Mac&apos;s release{n > 1 && ', one at a time'}{home && n > 1 && `, ${home.name} first as its workers take its release`}.
        {' '}Robots keep running through each upgrade.
      </p>
      <p className="modal-note">Where a machine&apos;s upgrade does not go through, Svall tries to put back the release it ran, and the upgrade stops there; the machines after it stay as they are.</p>
      <div className="acts">
        <button className="btn" data-testid="fleet-upgrade-cancel" onClick={cancel}>Cancel</button>
        <button className="btn pri" data-testid="fleet-upgrade-go" autoFocus onClick={() => void confirmFleetUpgrade(app.store)}>{n === 1 ? `Upgrade ${u.machines[0].name}` : `Upgrade ${n} machines`}</button>
      </div>
    </Dialog>
  );
}
