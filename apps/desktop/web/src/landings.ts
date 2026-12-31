import { aside, wayOn, type MachineId, type SetupRow } from '@svall/protocol';
import type { Api } from './api.js';
import type { Bridge } from './bridge.js';
import { busyLine } from './host.js';
import { destinationName, homeName, machineName } from './placement.js';
import type { AppStore } from './store/index.js';

type Shell = { store: AppStore; bridge: Pick<Bridge, 'send'> };

/** How many parts of a robot's agent setup are not yet on its machine, or none when none of that has a way on. */
export function gapCount(rows: SetupRow[]): number {
  const gaps = rows.filter((r) => r.gap && !aside(r));
  return gaps.some(wayOn) ? gaps.length : 0;
}

/** How much of a robot's agent setup is not yet on the machine it moved to, or nothing when none of that has a way on. */
export function setupNote(rows: SetupRow[]): string | undefined {
  const n = gapCount(rows);
  return n ? `${n === 1 ? '1 part of its agent setup is' : `${n} parts of its agent setup are`} not there yet.` : undefined;
}

/** Shows what of `robot`'s agent setup is not on `machine`: the Machines panel on its agent setup, unfolded on that robot's rows. */
export function showGaps(o: Shell, machine: MachineId, robot: string): void {
  const s = o.store.getState();
  const name = s.via && machine === s.via.home ? homeName(s.fleet, s.via) : machineName(s.fleet, machine);
  // a far home's machine goes by its id, as that home may name it as this Mac names another
  const far = !!s.machines?.find((m) => m.id === machine)?.far;
  // another run would hold the panel on its own machine
  const busy = busyLine(s);
  if (busy) { s.showToast(busy); return; }
  // a terminal in the panel hangs up what runs in it when the panel turns elsewhere
  if (s.hostTerminal) { s.showToast(`Close the terminal on ${s.hostMachine} first`); return; }
  s.toggleHost(true, name, robot, machine);
  s.hostSetup({ name, ...(far && { id: machine }) }, machine);
  // the registry names the way to a terminal there
  o.bridge.send({ type: 'host.list' });
}

/** A robot landing on a worker toasts how much of its agent setup will not work there, with Show to open the Machines panel on it;
 * an open move sheet says it in its done line instead. */
export function followLandings(o: Shell & { api: () => Pick<Api, 'call'> | undefined }): () => void {
  return o.store.subscribe((s, prev) => {
    for (const [id, was] of Object.entries(prev.fleet.robots)) {
      const to = was.moving?.to;
      const c = s.fleet.robots[id];
      if (!to || !c || c.moving || c.machine !== to) continue;
      o.api()?.call('machines.setup', { machine: to, robot: id }).then(({ rows }) => {
        const note = setupNote(rows);
        if (!note || o.store.getState().moveSheet?.id === id) return;
        // the window's own machine has no panel of its own to show
        o.store.getState().showToast(`${c.name} is on ${destinationName(s.fleet, to, s.via)}. ${note}`, 'ok',
          to === s.via?.machine ? undefined : { label: 'Show', run: () => { o.store.getState().select(id); showGaps(o, to, id); } });
      }, () => {});
    }
  });
}

/** Each toast's tone and words to the app's log. */
export function logToasts(o: Shell): () => void {
  return o.store.subscribe((s, prev) => {
    if (s.toast && s.toast !== prev.toast) o.bridge.send({ type: 'log', text: `toast ${s.toast.tone}: ${s.toast.text}` });
  });
}
