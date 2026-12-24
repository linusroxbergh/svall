import { app } from './boot.js';
import type { HostArgs, HostOp } from './bridge.js';
import { runHost } from './host.js';

export const startHost = (op: HostOp, args: HostArgs): boolean => runHost(app, op, args);

/** Stops the run under way, which the panel shows as stopping until it ends. */
export function stopHost(): void {
  app.store.getState().hostStopping();
  app.bridge.send({ type: 'host.cancel' });
}

/** A terminal on a worker in the Machines panel, `run` typed at its prompt, `forward` its login's port; the registry it reads names the way there. */
export function terminalOn(machine: string, run?: string, forward?: number): void {
  app.bridge.send({ type: 'host.list' });
  app.store.getState().openHostTerminal(machine, run, forward);
}
