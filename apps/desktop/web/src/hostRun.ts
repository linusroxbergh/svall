import { app } from './boot.js';
import type { HostArgs, HostOp } from './bridge.js';
import { busyLine } from './host.js';

/** Runs one `svall host …` in the shell, and has the panel follow it; none while another runs, as the shell runs one at a time. */
export function startHost(op: HostOp, args: HostArgs): boolean {
  const s = app.store.getState();
  const busy = busyLine(s);
  if (busy) {
    s.showToast(busy);
    return false;
  }
  s.hostStarted(op, args);
  const { id, ...named } = args;
  app.bridge.send({ type: 'host.start', op, args: id ? { ...named, name: id } : named });
  return true;
}

/** Stops the run under way, which the panel shows as stopping until it ends. */
export function stopHost(): void {
  app.store.getState().hostStopping();
  app.bridge.send({ type: 'host.cancel' });
}
