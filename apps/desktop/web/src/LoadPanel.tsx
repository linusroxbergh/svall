import type { ReactNode } from 'react';
import type { Robot, LoadRobot, LoadSnapshot, LoadUsage, MachineId } from '@svall/protocol';
import { sleepRobot } from './actions.js';
import { app, deps } from './boot.js';
import { useApp } from './hooks.js';
import { Moon, Trash } from './icons.js';
import { useLoad } from './load.js';
import { coresText, memText } from './loadText.js';
import { destinationName, myMachine } from './placement.js';
import { slotStatus } from './selectors.js';

// a row of the one table; a bar in the cpu cell, while the row uses any, is its share of all the cpu the machine counts
function Row({ testid, name, use, of, appRow, children }: { testid: string; name: ReactNode; use: LoadUsage; of: number; appRow?: boolean; children?: ReactNode }) {
  return (
    <div className="load-row list-row sm" data-testid={testid} data-app={appRow || undefined}>
      {name}
      <span className="load-n load-cpu">
        {use.cpu > 0 && of > 0 && <i className="load-bar"><i style={{ width: `${Math.min(use.cpu / of, 1) * 100}%` }} /></i>}
        {coresText(use.cpu)}
      </span>
      <span className="load-n">{memText(use.mem)}</span>
      <span className="load-n">{use.procs}</span>
      <span className="load-acts">{children}</span>
    </div>
  );
}

function RobotRow({ c, use, of }: { c: Robot; use: LoadRobot; of: number }) {
  const open = () => { app.store.getState().focus(c.id); app.store.getState().toggleLoad(false); };
  // a robot mid-turn in either terminal, working or waiting on the user, would lose that turn, so its sleep asks first
  const sleep = () => {
    if (([1, 2] as const).some((t) => ['working', 'blocked'].includes(slotStatus(c, t)))) app.store.getState().setSleepingRobot(c.id);
    else void sleepRobot(deps(), c.id);
  };
  return (
    <Row testid={`load-row-${c.id}`} use={use} of={of}
      name={<button className="load-nm" onClick={open}>{c.name}{!c.tmux && <small>asleep</small>}</button>}>
      {c.tmux && use.sleepable && <button className="ib xs load-ib" data-testid={`load-sleep-${c.id}`} data-tip={"Sleep\nEnds its terminal to free memory; opening it resumes the conversation"} aria-label="Sleep" onClick={sleep}><Moon /></button>}
      <button className="ib xs load-ib dan" data-testid={`load-delete-${c.id}`} data-tip="Delete" aria-label="Delete" onClick={() => app.store.getState().setClosingRobot(c.id)}><Trash /></button>
    </Row>
  );
}

/** One machine's group of the table: its name and totals, its robots by what they cost it, then Svall itself. */
function MachineLoad({ load, name }: { load: LoadSnapshot; name?: string }) {
  const robots = useApp((s) => s.fleet.robots);
  const of = load.total.cpu;
  // a robot running only its shell costs nothing worth a row
  const rows = Object.entries(load.robots).flatMap(([id, use]) => {
    const c = robots[id];
    return c && !use.shellOnly ? [{ cpu: use.cpu, row: <RobotRow key={id} c={c} use={use} of={of} /> }] : [];
  });
  if (load.codex) rows.push({ cpu: load.codex.cpu, row: <Row key="codex" testid="load-codex" name={<span className="load-nm">Codex server (shared)</span>} use={load.codex} of={of} /> });
  rows.sort((a, b) => b.cpu - a.cpu);

  return (
    <>
      <div className="load-mach-nm">
        {name && <b>{name}</b>}
        <span className="load-sum"><span data-testid="load-total-cpu">{coresText(load.total.cpu)} of {load.cores} cores</span> · {memText(load.total.mem)} · {load.total.procs} procs</span>
      </div>
      {rows.map((r) => r.row)}
      <Row testid="load-app" name={<span className="load-nm">Svall itself</span>} use={load.app} of={of} appRow />
    </>
  );
}

/** The fleet's machines in one table, a group each, named once there is more than one. */
export function LoadPanel() {
  const { load, error } = useLoad(true);
  const machines = useApp((s) => s.fleet.machines);
  const via = useApp((s) => s.via);
  const me = useApp((s) => myMachine(s));
  const note = error ? <div className="use-note" data-testid="load-error">{error}</div> : null;
  if (!load) return note;

  const named = load.machines.length > 1;
  // a name heads its group, so this Mac's starts with a capital; a machine's own name stays as it was given
  const name = (id: MachineId) => { const n = id === me ? 'This Mac' : destinationName({ machines }, id, via); return n === 'this Mac' ? 'This Mac' : n; };
  const unread = (id: MachineId) => {
    const m = machines?.[id];
    return m?.mismatch ? 'runs a different build; upgrade it under Machines' : m?.reachable === false ? 'not reachable' : 'no load data yet';
  };
  return (
    <>
      {note}
      <div className="load-table">
        <div className="load-row load-head"><span>Robot</span><span className="load-n">Cores</span><span className="load-n">Memory</span><span className="load-n">Processes</span></div>
        {load.machines.map((m) => (
          <section key={m.machine} className="load-mach" data-testid={`load-machine-${m.machine}`}>
            {m.load ? <MachineLoad load={m.load} name={named ? name(m.machine) : undefined} />
              : <div className="load-mach-nm" data-unread>{named && <b>{name(m.machine)}</b>}<span>{named ? unread(m.machine) : unread(m.machine).replace(/^./, (c) => c.toUpperCase())}</span></div>}
          </section>
        ))}
      </div>
    </>
  );
}
