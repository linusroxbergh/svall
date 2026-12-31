import { useEffect, useState } from 'react';
import type { MachineId } from '@svall/protocol';
import { app } from './boot.js';
import { heldBack } from './frozen.js';
import { useApp } from './hooks.js';
import { cdLine, hasRoute } from './host.js';
import { startHost, terminalOn } from './hostRun.js';
import { Caret } from './icons.js';
import { gapCount, showGaps } from './landings.js';
import { copiedAt, machineOf } from './placement.js';

export { cdLine };

/** Whether a terminal on `name` can be offered from this Mac; none for no machine. */
export function useRoute(name: string | undefined): boolean {
  const route = useApp((s) => name !== undefined && hasRoute(s, name));
  const known = useApp((s) => !!s.machines && !s.machinesError && s.machines.some((m) => m.name === name));
  // a machine added since the list was read is missing from it, so the list is asked for once more
  useEffect(() => { if (name !== undefined && !known) app.bridge.send({ type: 'host.list' }); }, [name]);
  return route;
}

/**
 * A terminal on the machine for what only it can reach, with a `cd` to `dir` typed there; a machine this Mac has no ssh to, such
 * as another Mac, offers none, and one out of reach, `away` saying why, offers it disabled.
 */
export function TerminalThere({ name, dir, className = 'btn sm', testid, label = `Terminal on ${name}`, away }: {
  name: string; dir: string; className?: string; testid: string; label?: string; away?: string;
}) {
  if (!useRoute(name)) return null;
  return (
    <button className={className} data-testid={testid} data-tip={`A terminal on ${name} in ${dir}`} {...heldBack(away)}
      onClick={() => terminalOn(name, cdLine(dir))}>{label}</button>
  );
}

/** A check of a robot's machine, which opens the Machines panel on it; the far home and its machines go by id, as a name here may be another machine's. */
export function useCheck(name: string, id?: string): () => void {
  const far = useApp((s) => !!id && (id === s.via?.home || !!s.machines?.find((m) => m.id === id)?.far));
  return () => { app.store.getState().toggleHost(true, name, undefined, far ? id : undefined); startHost('doctor', { name, ...(far && { id }) }); };
}

/**
 * What stands in a far robot's pane while its machine does not answer: `line` says why, then when it shows again and a check
 * of that machine; on this Mac's copy of the fleet, how old the copy is and a try at the home again.
 */
export function Away({ id, line, testid }: { id: string; line: string; testid?: string }) {
  const machine = useApp((s) => s.fleet.robots[id]?.machine);
  const name = useApp((s) => (Object.hasOwn(s.fleet.robots, id) ? machineOf(s.fleet, s.fleet.robots[id], s.via) : undefined));
  const copy = useApp((s) => !!s.via && !s.via.online);
  const at = useApp((s) => (s.via && !s.via.online ? s.fleet.machines?.[s.via.home]?.snapshot?.at : undefined));
  const running = useApp((s) => !!s.host?.running);
  const check = useCheck(name ?? '', machine);
  return (
    <div className="away-says">
      <span data-testid={testid}>{line}</span>
      {copy ? (
        <>
          {at !== undefined && <span className="modal-sub">Showing the fleet as of {copiedAt(at)}.</span>}
          <button className="btn sm" data-testid="away-retry" onClick={() => app.api().retryHome()}>Try again</button>
        </>
      ) : (
        <>
          <span className="modal-sub">Its terminal, files and changes show again when it answers.</span>
          {name && <button className="btn sm" data-testid="away-check" disabled={running} onClick={check}>Check {name}</button>}
        </>
      )}
    </div>
  );
}

/** How much of a placed robot's agent setup is not on its machine, which opens the Machines panel on that setup. */
export function SetupLink({ id, machine, name }: { id: string; machine: MachineId; name: string }) {
  const [n, setN] = useState(0);
  // read again once the Machines panel closes, as what was set up there changes the count
  const hostOpen = useApp((s) => s.hostOpen);
  useEffect(() => { if (!hostOpen) app.api().call('machines.setup', { machine, robot: id }).then((r) => setN(gapCount(r.rows)), () => {}); }, [id, machine, hostOpen]);
  if (!n) return null;
  return (
    <button className="copy side-link side-setup" data-testid="side-setup" data-tip={`Opens Machines on what of this robot's agent setup is missing on ${name}`} aria-haspopup="dialog"
      onClick={() => showGaps(app, machine, id)}>Agent setup · {n} missing<Caret dir="right" /></button>
  );
}
