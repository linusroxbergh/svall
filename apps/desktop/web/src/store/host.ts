import type { MachineId, Result } from '@svall/protocol';
import type { StateCreator } from 'zustand/vanilla';
import type { HostArgs, HostOp, HostStep, MachineRow } from '../bridge.js';
import { applyStep, beginRun, endRun, machineNames, outcomeOf, replaceRows, type HostRun } from '../host.js';
import type { App } from './index.js';

export type HostConfirm = { name: string; id?: string; forget: boolean };

const seedAsked = (home: string): string => `svall.seedAsked@${home}`;
/** Whether this fleet's window has had its answer to the first copy of an agent setup. */
export const seedAnswered = (home: string): boolean => {
  try { return localStorage.getItem(seedAsked(home)) !== null; } catch { return false; }
};

// the machines panel: what the shell's helpers report
export type HostState = {
  // the host operation the machines panel is watching, and the panel itself
  host?: HostRun;
  hostOpen: boolean;
  // the machine the panel opens on, when what opened it named one, and its id where that was known, as two may share a name
  hostMachine?: string;
  hostMachineId?: string;
  // the robot whose agent setup the panel opens on: unfolded and first, its own rows leading
  hostRobot?: string;
  // the removal the user is being asked about before it runs: uninstalling there, or only forgetting the route
  hostConfirm?: HostConfirm;
  // the move of the fleet's home the sheet is asking about: to a worker, or back to this Mac
  homeSheet?: HomeSheetAsk;
  // a move of the fleet's home that stands, as this Mac's daemon last said
  homeMove?: Result<'fleet.homeMove'>['moving'];
  fleetUpgrade?: FleetUpgrade;
  // a far home with no agent setup yet is offered this Mac's
  seedAsk?: true;
  seedCopying?: true;
  // the terminal the panel shows on its machine, the command typed in it, and the port its login waits on there;
  // `fromPanel`, opened from the panel itself, whose checks it goes back to
  // bare: `run` is for the machine the terminal opens on, the home's own login fix, not for the worker it goes on to;
  // `why`: what `run` is for, as the row that opened it says it
  hostTerminal?: { run?: string; forward?: number; fromPanel?: true; bare?: true; why?: string };
  // the registry as the shell last read it, and why it could not
  machines?: MachineRow[];
  machinesError?: string;
};

export type HomeSheetAsk = { to: MachineId; name: string; back: boolean };

/** One upgrade of the fleet's machines to `release`, home first, one at a time. `at` always names one of `machines`: the one
 *  being asked about first, upgraded, waited on to answer on `release`, or the one the run stopped or was cut short at; `was`,
 *  what that cut-short run was doing there. `done`: the machines on `release` so far. `owner`: the window that runs it, which
 *  holds the fleet's lock on it while it does; `changed`: the fleet moved on while the ask was open, which asks again. */
export type FleetUpgrade = {
  id: string; release: string; machines: { id: string; name: string; home: boolean }[]; at: number;
  state: 'asking' | 'running' | 'waiting' | 'stopped' | 'interrupted'; was?: 'running' | 'waiting';
  why?: string; done?: string[]; owner?: string; since?: number; changed?: true;
};

export type HostActions = {
  toggleHost(open?: boolean, machine?: string, robot?: string, id?: string): void;
  openHostTerminal(machine: string, run?: string, forward?: number, bare?: boolean, why?: string, id?: string): void;
  closeHostTerminal(): void;
  hostStarted(op: HostOp, args: HostArgs): void;
  // the panel follows a machine's agent setup, read from svalld with no run
  hostSetup(args: HostArgs, machine: MachineId): void;
  hostStep(op: HostOp, event: HostStep): void;
  hostStopping(): void;
  // a run of the panel's that ends with the panel shut, on another machine or on a terminal, says so in a toast
  hostDone(op: HostOp, code: number): void;
  // the mirror's rows as a tick left them, in place of the run's own
  hostRows(rows: HostStep[]): void;
  confirmHost(ask?: HostConfirm): void;
  setHomeSheet(ask?: HomeSheetAsk): void;
  setSeedAsk(on: boolean): void;
  // the sheet goes, not to be asked again in this fleet
  answerSeed(): void;
  setSeedCopying(on: boolean): void;
  setHomeMove(moving?: Result<'fleet.homeMove'>['moving']): void;
  setFleetUpgrade(upgrade?: FleetUpgrade): void;
  setMachines(machines: MachineRow[], error?: string): void;
};

export const createHostSlice: StateCreator<App, [], [], HostState & HostActions> = (set, get) => ({
  host: undefined,
  hostOpen: false,
  hostMachine: undefined,
  hostRobot: undefined,
  hostConfirm: undefined,
  homeSheet: undefined,
  homeMove: undefined,
  hostTerminal: undefined,
  machines: undefined,
  machinesError: undefined,
  toggleHost: (open, machine, robot, id) => set((s) => {
    const next = open ?? !s.hostOpen;
    return { hostOpen: next, hostConfirm: next ? s.hostConfirm : undefined, hostMachine: next ? machine : undefined, hostMachineId: next && machine ? id : undefined, hostRobot: next ? robot : undefined, hostTerminal: undefined };
  }),
  openHostTerminal: (machine, run, forward, bare, why, id) => set((s) => ({
    hostOpen: true, hostMachine: machine, hostMachineId: id, hostConfirm: undefined,
    // a terminal opened again over one keeps where the first came from
    hostTerminal: {
      ...(run && { run, ...(forward !== undefined && { forward }), ...(bare && { bare: true as const }), ...(why && { why }) }),
      ...((s.hostTerminal ? s.hostTerminal.fromPanel : s.hostOpen) && { fromPanel: true as const }),
    },
  })),
  closeHostTerminal: () => set({ hostTerminal: undefined }),
  setHomeSheet: (homeSheet) => set({ homeSheet }),
  setSeedAsk: (on) => set({ seedAsk: on ? true : undefined }),
  setSeedCopying: (on) => set({ seedCopying: on ? true : undefined }),
  answerSeed: () => {
    const home = get().shell?.home;
    try { if (home) localStorage.setItem(seedAsked(home), '1'); } catch { /* it asks once more */ }
    set({ seedAsk: undefined });
  },
  setHomeMove: (homeMove) => set({ homeMove }),
  setFleetUpgrade: (fleetUpgrade) => set({ fleetUpgrade }),
  // the panel follows the machine its run is about, an add's included
  hostStarted: (op, args) => set((s) => ({
    host: { ...beginRun(op, args), ...(s.hostOpen && { panel: true as const }) }, hostConfirm: undefined, hostMachine: args.name,
    hostMachineId: args.id ?? (args.name === s.hostMachine ? s.hostMachineId : undefined),
  })),
  hostSetup: (args, machine) => set({ host: { op: 'doctor', args, steps: [], running: false, setup: machine }, hostConfirm: undefined }),
  // a step from an operation the page is no longer watching belongs to a run it has forgotten, as does one after its run ended:
  // a start refused while a run the page lost at a reload goes on in the shell
  hostStep: (op, event) => set((s) => (s.host?.op === op && s.host.running ? { host: applyStep(s.host, event, machineNames(s.machines)) } : {})),
  hostStopping: () => set((s) => (s.host?.running ? { host: { ...s.host, stopped: true } } : {})),
  hostDone: (op, code) => {
    const s = get();
    if (s.host?.op !== op || !s.host.running) return;
    const host = endRun(s.host, code);
    set({ host });
    const { name } = host.args;
    if (!host.panel || (s.hostOpen && !s.hostTerminal && s.hostMachine === name)) return;
    const { text, raw, done, failed } = outcomeOf(host, s.fleet);
    s.showToast({ text, raw }, done ? 'ok' : failed && !host.stopped ? 'error' : 'info', { label: 'Show', run: () => get().toggleHost(true, name, undefined, host.args.id) });
  },
  hostRows: (rows) => set((s) => (s.host ? { host: replaceRows(s.host, rows, machineNames(s.machines)) } : {})),
  confirmHost: (hostConfirm) => set({ hostConfirm }),
  setMachines: (machines, machinesError) => set((s) => {
    // an agent setup opened before the registry was read learns here that its machine is a far home's, which goes by its id
    const far = s.host?.setup && !s.host.args.id && machines.find((m) => m.id === s.host!.setup)?.far;
    return { machines, machinesError, ...(far && { host: { ...s.host!, args: { ...s.host!.args, id: s.host!.setup } } }) };
  }),
});
