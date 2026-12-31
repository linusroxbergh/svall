import { AGENT_LABEL, AGENT_UPDATE, notNeeded, updatesHere, updatesIn, type AgentKind, type LimitsReport, type MachineId, type SetupRow } from '@svall/protocol';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { app, deps } from './boot.js';
import type { HostArgs, HostOp, HostStep, MachineRow } from './bridge.js';
import { Dialog, useFocusBack } from './Dialog.js';
import { AS_TYPED } from './Field.js';
import {
  addedBy, asideStep, busyLine, copiesKey, groupSteps, keyLabel, loginForward, machineName, machineNames, OP_TITLE, outcomeOf, overHome, PHONE, plainStep, planOf, plural, rowControl, rowToStep,
  removedBy, runningLine, splitRaw, type RunOutcome, sshDestination, stepLabel, stepSaid, stepTier, type HostRun, type RowControl,
} from './host.js';
import { dialogKeys, useApp, useMeasure } from './hooks.js';
import { startHost, stopHost } from './hostRun.js';
import { Info } from './Info.js';
import { LimitsAskRow, limitsValue } from './Limits.js';
import { MachineTerminal } from './MachineTerminal.js';
import { answers, homeName } from './placement.js';
import { fleetAdvice } from './releases.js';
import { Said } from './Said.js';
import { clamp, placeTip } from './settings.js';
import { Caret, Mark, More } from './icons.js';
import type { App } from './store/index.js';
import { VarField } from './VarField.js';

// the row of this Mac's list the panel is on: by the id it was opened with or its run went by, else by its name while no other row has it
const panelId = (s: App): string | undefined => s.hostMachineId ?? (s.host?.args.name === s.hostMachine ? s.host?.args.id : undefined);
const sameNamed = (s: App) => s.machines?.filter((m) => m.name === s.hostMachine) ?? [];
const panelRow = (s: App): MachineRow | undefined => {
  const id = panelId(s);
  return id ? s.machines?.find((m) => m.id === id) : sameNamed(s).length === 1 ? sameNamed(s)[0] : undefined;
};
const ambiguous = (s: App): boolean => !panelId(s) && sameNamed(s).length > 1;
// the id a run the panel starts goes by, where its name alone could mean another machine: one sharing it, the far home, or a far home's machine
const runsById = (s: App): string | undefined => {
  const id = panelId(s);
  return id && (sameNamed(s).length > 1 || id === s.via?.home || !!panelRow(s)?.far) ? id : undefined;
};
const isFarHome = (s: App): boolean => { const id = panelRow(s)?.id; return !!id && id === s.via?.home; };
// a machine of a far home is reached through that home, whose own ssh knows it
const homeSshOf = (s: App): string | undefined => (s.via && !isFarHome(s) ? s.machines?.find((m) => m.id === s.via!.home)?.ssh : undefined);
// a login's fix runs where the login starts: on a far home through its ssh, else on this Mac, which a machine's terminal is not
const useLoginTerminal = (step: string, terminal?: Terminal): Terminal | undefined =>
  useApp((s) => (step === 'ssh' || step === 'master') && !homeSshOf(s)) ? undefined : terminal;
// the runs the sheet's title names with their machine, as `Check studio`
const TITLED = new Set<HostOp>(['doctor', 'upgrade', 'rollback', 'remove']);
// the ssh a terminal opens for the user, ahead of what an action says to run there
const SSH_THEN = /^ssh \S+, then /;
// what the sheet's own Check again does
const SEE_WHY = /^see why: .*\bhost doctor \S+$/;
const farId = (args: HostArgs): { id?: string } => (args.id ? { id: args.id } : {});
const homeOf = (s: App): string | undefined => (s.via ? homeName(s.fleet, s.via) : undefined);

/** Why neither Remove nor Forget goes for a machine of this Mac's list, and what clears it; nothing when either may. */
export const staysWhy = (row?: MachineRow): string | undefined => (row?.dialedBy ? 'It is the home of another fleet on this Mac; bring that fleet back first.'
  : row?.unreadWorker ? `Cannot read ${row.unreadWorker}, which may name this machine; fix it` : undefined);

/** What can be done to a machine in the registry, each on that machine and in the panel that follows it. `id`: the machine's,
 * where the row knows it, as a far home names itself otherwise than the registry; the registry's name is what svall takes.
 * `urgent`: the machine does not answer, so Check is the row's way on; `upgrade`: it runs another release, so Upgrade is. */
export function MachineActions({ id: rowId, name: shown, home = false, worker = false, menuOnly = false, urgent = false, upgrade = false }: { id?: string; name: string; home?: boolean; worker?: boolean; menuOnly?: boolean; urgent?: boolean; upgrade?: boolean }) {
  const busy = useApp(busyLine);
  const running = !!busy;
  const row = useApp((s) => s.machines?.find((m) => (rowId ? m.id === rowId : m.name === shown)));
  const release = useApp((s) => (row?.far && s.via ? `${s.via.name ?? 'the home'}'s` : "this Mac's"));
  const name = row?.name ?? shown;
  // a terminal needs the destination the registry has for it, which the page may not have read yet
  const reachable = !!row?.ssh;
  const id = row?.id;
  const stays = staysWhy(row);
  const placed = useApp((s) => Object.values(s.fleet.robots).filter((r) => id && (r.machine === id || r.moving?.to === id)).length);
  const up = useApp((s) => !!id && answers(s.fleet.machines?.[id as MachineId]));
  // a remove of it that did not finish leaves Forget the way to drop it, as its row's action says
  const unremoved = useApp((s) => !!s.host && s.host.op === 'remove' && !s.host.running && s.host.args.name === name && !removedBy(s.host));
  // on the release it would get, with nothing to fix, an upgrade does nothing: as a check of it just found, else as its last one did
  const current = useApp((s) => {
    const checked = s.host && !s.host.running && s.host.op === 'doctor' && s.host.args.name === name ? s.host : undefined;
    if (!checked?.steps.some((x) => x.step === 'release')) return !!row?.current;
    return !checked.steps.some((x) => !x.step.startsWith('mirror:') && (x.status === 'fail' || x.status === 'warn'));
  });
  // an upgrade from here never takes a newer machine back, nor goes to a worker before a home behind this Mac, nor reaches one that dials in
  const held = useApp((s) => { const a = id ? fleetAdvice(s).get(id) : undefined; return !!a && a.do !== 'upgrade'; });
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<CSSProperties>();
  const box = useRef<HTMLSpanElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = (refocus = true) => { setOpen(false); if (refocus) more.current?.focus(); };
  const items = () => [...menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []];
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close(); };
    // taken before the panel and the settings window read the same keys
    const key = (e: KeyboardEvent) => {
      const all = items(), at = all.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Tab') { close(); return; }
      const next = e.key === 'ArrowDown' ? all[(at + 1) % all.length] : e.key === 'ArrowUp' ? all[(at <= 0 ? all.length : at) - 1] : undefined;
      if (e.key !== 'Escape' && !next) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (next) next.focus(); else close();
    };
    document.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('keydown', key, true); };
  }, [open]);
  // fixed under ⋯, or over it where there is more room, so the panel scrolling it does not clip it; inside the dialog it is in and
  // above that dialog's buttons, which it would hide. From ⋯'s left edge, or from its right edge where the dialog would end first.
  // Measured in the page's CSS pixels, which a page zoom set on the root scales away from the window's
  useMeasure(open, () => {
    const el = menu.current;
    if (!more.current || !el) return;
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const css = (r: DOMRect) => ({ left: r.left / z, right: r.right / z, top: r.top / z, bottom: r.bottom / z });
    const at = css(more.current.getBoundingClientRect());
    const dialog = more.current.closest('.modal');
    const box = dialog && css(dialog.getBoundingClientRect());
    const footEl = dialog?.querySelector('.host-foot');
    const foot = footEl && css(footEl.getBoundingClientRect());
    const [w, h] = [window.innerWidth / z, window.innerHeight / z];
    const { above, maxHeight } = placeTip(at, el.scrollHeight, { top: box?.top ?? 0, bottom: foot?.top ?? box?.bottom ?? h });
    // across, within the machine's page where Settings holds it, so it never lies over the panes' list
    const page = more.current.closest('.host-page');
    const across = page ? css(page.getBoundingClientRect()) : box;
    const [start, end] = [Math.max(0, across?.left ?? 0), Math.min(w, across?.right ?? w)];
    const left = at.left + el.offsetWidth <= end ? at.left : at.right - el.offsetWidth;
    setPlace({ left: clamp(left, start, Math.max(start, end - el.offsetWidth)), maxHeight: maxHeight || undefined,
      ...(above ? { bottom: h - at.top + 4 } : { top: at.bottom + 4 }) });
  });
  const store = () => app.store.getState();
  // a far home's machine, and the home this Mac dials, which the registry may hold another machine's name for, go by id
  const viaHome = useApp((s) => s.via?.home);
  const far = row?.far || (row && row.id === viaHome) ? { id: row.id } : {};
  const run = (op: HostOp) => { store().toggleHost(true, name, undefined, id); startHost(op, { name, ...far }); };
  const ask = (forget: boolean) => { store().toggleHost(true, name, undefined, id); store().confirmHost({ name, forget, ...far }); };
  const item = (fn: () => void) => () => { close(); fn(); };
  return (
    <span className="machine-acts" ref={box}>
      {!menuOnly && upgrade && !held && <button className="btn sm pri" data-testid="machine-upgrade-now" disabled={running} data-tip={busy ?? `Install ${release} release there`} onClick={() => run('upgrade')}>Upgrade</button>}
      {!menuOnly && <button className={urgent && !upgrade ? 'btn sm pri' : 'btn sm'} data-testid="machine-doctor" disabled={running} data-tip={busy ?? 'What to fix on the machine and what will not work there yet, checked now'} onClick={() => run('doctor')}>Check</button>}
      <button ref={more} className={menuOnly ? 'ib' : 'btn sm'} data-testid="machine-more" aria-haspopup="menu" aria-expanded={open} aria-label={menuOnly ? `More for ${name}` : 'More for this machine'}
        onClick={() => setOpen(!open)}><More /></button>
      {open && (
        <div ref={menu} className="machine-menu menu popover" role="menu" style={place}>
          {!current && !unremoved && !held && <button role="menuitem" className="menu-item" data-testid="machine-upgrade" disabled={running} data-tip={busy ?? `Install ${release} release there`} onClick={item(() => run('upgrade'))}>Upgrade to {release} release</button>}
          <button role="menuitem" className="menu-item" data-testid="machine-terminal" disabled={running || !reachable}
            data-tip={reachable ? 'A terminal on this machine, for what Svall leaves to you there' : `This Mac has no ssh route to ${name}`}
            onClick={item(() => store().openHostTerminal(name, undefined, undefined, undefined, undefined, id))}>Terminal on {name}</button>
          {worker && id && !unremoved && (
            <button role="menuitem" className="menu-item" data-testid="machine-make-home" disabled={running} data-tip={`The fleet's islands, notes, settings and phone pairing move to ${name}; robots stay where they run`}
              onClick={item(() => { store().toggleHost(false); store().setHomeSheet({ to: id as MachineId, name, back: false }); })}>Make {name} this fleet's home…</button>
          )}
          {home && id && (
            <button role="menuitem" className="menu-item" data-testid="machine-bring-back" disabled={running} data-tip="The fleet's islands, notes, settings and phone pairing come back here; robots stay where they run"
              onClick={item(() => { store().toggleHost(false); store().setHomeSheet({ to: id as MachineId, name, back: true }); })}>Bring the fleet back to this Mac…</button>
          )}
          {!home && <div className="menu-sep" role="separator" />}
          {!home && !unremoved && <button role="menuitem" className="menu-item dan" data-testid="machine-remove" disabled={running || placed > 0 || !!stays}
            data-tip={stays || (placed ? `${placed === 1 ? '1 robot runs' : `${placed} robots run`} there; move ${placed === 1 ? 'it' : 'them'} back first` : `Uninstall Svall on ${name} and take it off this list`)}
            onClick={item(() => ask(false))}>Remove…</button>}
          {!home && (!up || unremoved) && (
            <button role="menuitem" className="menu-item dan" data-testid="machine-forget" disabled={running || !!stays}
              data-tip={stays || 'Take a machine that cannot be reached off this list; nothing on it changes'} onClick={item(() => ask(true))}>Forget…</button>
          )}
        </div>
      )}
    </span>
  );
}

// the step a running run is on, as the checklist lists it
const stepNow = (run: HostRun) => (run.running ? run.steps.filter((s) => !isSetup(s) && !s.offer && s.status === 'start').at(-1) : undefined);

/** How a run stands, told once at the top of the dialog in the colour of its state: under way, done, with things to fix, or stopped short. */
function Verdict({ run, asking }: { run: HostRun; asking?: boolean }) {
  const fleet = useApp((s) => s.fleet);
  if (run.running) {
    // the part or step under way spins in the list below, so the line spins only while the list has none
    const below = stepNow(run) || planOf(run, run.args.name).some((p) => p.state === 'now');
    return <div className="host-verdict" data-testid="host-running">{!below && <span className="host-verdict-mark"><span className="move-spin" /></span>}<span>{runningLine(run)}</span></div>;
  }
  // an agent setup read with no check has no verdict
  if (run.setup) return null;
  const o = told(run, fleet, asking);
  const tone = o.done ? 'ok' : o.failed ? 'fail' : o.waiting ? undefined : 'warn';
  return (
    <div className="host-verdict" data-testid="host-verdict" data-tone={tone}>
      {tone && <span className="host-verdict-mark"><Mark status={tone} /></span>}
      <div>
        {o.text}
        {o.raw && <details className="modal-more"><summary><Caret dir="right" />Details</summary><div className="modal-more-body mono">{o.raw}</div></details>}
      </div>
    </div>
  );
}

// an add that went through while its limits are asked above is added, not yet done
const told = (run: HostRun, fleet: App['fleet'], asking?: boolean): RunOutcome & { waiting?: true } => {
  const o = outcomeOf(run, fleet);
  return asking && o.done ? { text: `${run.args.name} is added`, waiting: true } : o;
};
const useFleet = () => useApp((s) => s.fleet);

/** The foot of a run: Stop while it runs; then the way on as its primary, the way out beside it. `edit`: an add not made, asked again. */
function Outcome({ run, edit, asking }: { run: HostRun; edit(): void; asking?: boolean }) {
  const fleet = useFleet();
  if (run.running) {
    return (
      <div className="host-foot" data-testid="host-outcome">
        <div className="acts">
          <button className="btn" data-testid="host-cancel" disabled={run.stopped} onClick={stopHost}>{run.stopped ? 'Stopping…' : 'Stop'}</button>
        </div>
      </div>
    );
  }
  const name = run.args.name;
  if (run.setup) {
    return (
      <div className="host-foot" data-testid="host-outcome">
        <div className="acts">
          <button className="btn" data-testid="machine-doctor" onClick={() => startHost('doctor', { name, ...farId(run.args) })}>Check again</button>
          <button className="btn pri" data-testid="host-done" onClick={() => app.store.getState().toggleHost(false)}>Done</button>
        </div>
      </div>
    );
  }
  const o = told(run, fleet, asking);
  const waiting = !!o.waiting;
  const close = (pri: boolean, label = 'Done') => (
    <button className={pri ? 'btn pri' : 'btn'} data-testid="host-done" onClick={() => app.store.getState().toggleHost(false)}>{label}</button>
  );
  // until a run has gone through, finding out where it stands is the way on
  const again = <button className={o.done ? 'btn' : 'btn pri'} data-testid="machine-doctor" onClick={() => startHost('doctor', { name, ...farId(run.args) })}>Check again</button>;
  // Done after a run that went through, Close after one that did not
  const end = close(!!o.done, o.failed ? 'Close' : 'Done');
  const acts = run.op === 'add' && !addedBy(run) ? <>{close(false, 'Close')}<button className="btn pri" data-testid="host-edit" data-tip="Shows the form again, filled in" onClick={edit}>Try again</button></>
    : run.op === 'remove' ? (removedBy(run) ? close(true) : <>{close(false, 'Close')}<button className="btn pri" data-testid="host-again" onClick={() => startHost('remove', run.args)}>Try again</button></>)
    : o.next === 'rollback' ? (
      <>
        {close(false, 'Close')}
        <button className="btn pri" data-testid="host-rollback" data-tip="Put back the release the machine ran before"
          onClick={() => startHost('rollback', { name, ...farId(run.args) })}>{OP_TITLE.rollback} {name}</button>
      </>
    )
    : run.op === 'add' && o.done ? close(true)
    : waiting ? close(false)
    : run.op === 'add' || TITLED.has(run.op) ? (o.done ? <>{again}{end}</> : <>{end}{again}</>)
    : end;
  return (
    <div className="host-foot" data-testid="host-outcome">
      <div className="acts">{acts}</div>
    </div>
  );
}

/** Opens a terminal on the machine with `command` typed; `why`, what it is for. */
type Terminal = (command: string, forward?: number, step?: string, why?: string) => void;

function Row({ row, run, terminal: opener }: { row: HostStep; run: HostRun; terminal?: Terminal }) {
  const terminal = useLoginTerminal(row.step, opener);
  const name = run.args.name;
  // the run's own far id, as this Mac's registry may give its name to another machine
  const id = useApp((s) => run.setup ?? run.args.id ?? s.machines?.find((m) => m.name === name)?.id);
  const home = useApp(homeOf);
  // the tick asked for while svalld pushes it, and the agent update under way, as which agents on which machine
  const [asked, setAsked] = useState<boolean>();
  const [updating, setUpdating] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const updates = row.run ? updatesIn(row.run) : undefined;
  const onMac = updatesHere(`${row.detail ?? ''}; ${row.action ?? ''}`);
  const sentence = useId();
  const { line, raw: told } = stepSaid(row, name);
  // a check whose sentence ends in the command its terminal types says only how it stands, the command behind details
  const from = row.run && !row.action && line ? line.lastIndexOf(row.run) : -1;
  const cut = from > 0 ? Math.max(line!.lastIndexOf(': ', from), line!.lastIndexOf('; ', from)) : -1;
  const said = cut > 0 ? line!.slice(0, cut) : line ?? row.action;
  const command = cut > 0 ? line!.slice(cut + 2) : undefined;
  // a state and what it leads to, which goes to the next line whole when the two do not fit on one
  const [state, leads] = said?.includes(': ') ? [said.slice(0, said.indexOf(': ')), said.slice(said.indexOf(': ') + 2)] : [said, undefined];
  const idle = !run.running;
  const busy = useApp(busyLine);
  const release = useApp((s) => (s.via?.name && s.via.home !== id ? `${s.via.name}'s` : "this Mac's"));
  // the rows svalld answers a change with go to the run the change was made in, known by its args, which its rows keep,
  // or to a check of the machine since
  const take = () => {
    const shown = app.store.getState().host?.args;
    return (rows: SetupRow[]) => {
      const now = app.store.getState().host;
      if (now && !now.running && (now.args === shown || (now.op === 'doctor' && now.args.name === name))) app.store.getState().hostRows(rows.map(rowToStep));
    };
  };
  const fail = (e: Error) => setFailed(plainStep(e.message, machineNames(app.store.getState().machines)));
  // svalld keeps a tick it could not push, so a refusal is followed by the rows as it kept them
  // an item with some of its keys ticked: its box reads mixed, and a click takes those back, granting none of the rest
  const partial = !!row.tick && !row.tick.on && !!row.tick.ticked?.length;
  const tick = (machine: MachineId, on: boolean) => {
    const show = take();
    setAsked(on);
    setFailed(undefined);
    app.api().call('machines.consent', { machine, item: row.tick!.item, fields: on ? row.tick!.fields : row.tick!.ticked ?? row.tick!.fields, on })
      .catch((e: Error) => {
        fail(e);
        return app.api().call('machines.setup', { machine });
      })
      .then(({ rows }) => show(rows), () => {})
      .finally(() => setAsked(undefined));
  };
  // the machine checked again once its agents and this Mac's are updated, unless a run started meanwhile holds the panel
  const update = (machine: MachineId, there?: AgentKind[], mac?: AgentKind[]) => {
    const agents = (kinds: AgentKind[]) => kinds.map((k) => AGENT_LABEL[k]).join(' and ');
    setFailed(undefined);
    setUpdating(there ? `${agents(there)} on ${name}` : `${agents(mac!)} on this Mac`);
    (there ? app.api().call('machines.updateAgents', { machine, kinds: there }) : Promise.resolve({}))
      .then(() => { if (mac) { setUpdating(`${agents(mac)} on this Mac`); return app.api().call('machines.updateAgents', { kinds: mac }); } })
      .then(() => { if (!app.store.getState().host?.running) startHost('doctor', { name, ...farId(run.args) }); }, fail)
      .finally(() => setUpdating(undefined));
  };
  // a key's row is named by its key, and its box copies it; a program's box says the machine does not need it
  const key = copiesKey(row);
  const label = key ? keyLabel(row) : stepLabel(row.step, home);
  const control = rowControl(row, run, { id, terminal: !!terminal, update: !!(updates || onMac) });
  // a program row keeps its install command's terminal beside the box that says the machine does not need it, and the phone's its repair beside its own
  const opens = control === 'terminal' || ((notNeeded(row) || row.step === PHONE) && !!row.run && !!terminal && idle);
  // what to do, as the row says it or its sentence ended in it, less what its box does and the ssh its terminal opens; then what a tool said
  const fix: Fix = key && row.action ? besideBox(row.action) : { say: row.action && !SEE_WHY.test(row.action) ? row.action : undefined };
  const todo = fix.say && fix.say !== said ? fix.say : command;
  const action = opens ? todo?.replace(SSH_THEN, '') : todo;
  const more = [...new Set([row.raw, told])].filter((m): m is string => !!m && m !== said);
  // what the command a terminal types is for, where the row's state says it; a server's login takes /mcp after it, which its command says
  const purpose = row.step.startsWith('mirror:oauth:') ? undefined
    : /\bnot logged in\b/.test(said ?? '') ? `log in to ${label}` : /\bnot installed\b/.test(said ?? '') ? `install ${label}` : undefined;
  // the button names what its terminal is for where that is sure: a login, or linger; otherwise where it opens
  const named = row.step === 'linger' ? 'Enable linger' : purpose?.startsWith('log in') ? `Log in to ${label}` : `Terminal on ${name}`;
  const open = (
    <button className="btn sm" data-testid={`host-terminal-${row.step}`} data-tip={`Opens a terminal on ${name} with ${row.run} typed, for you to run`}
      onClick={() => terminal!(row.run!, row.forward, row.step, purpose)}>{named}</button>
  );
  const box = row.tick && (
    <label className="host-tick" data-tip={id ? busy : undefined}>
      {/* a tick under way keeps the box, and focus on it, and takes no second change */}
      <input type="checkbox" data-testid={`host-tick-${row.step}`} aria-describedby={sentence}
        aria-label={notNeeded(row) ? `${label} is not needed on ${name}` : key ? `Copy ${label} to ${name}` : label}
        checked={asked ?? row.tick.on} disabled={!id || !idle} aria-disabled={asked !== undefined || undefined}
        ref={(el) => { if (el) el.indeterminate = asked === undefined && partial; }}
        data-tip={id && notNeeded(row) ? `Tick when ${name} does not need it; the row then stands aside` : undefined}
        onChange={(e) => { if (id && asked === undefined) tick(id as MachineId, !partial && e.target.checked); }} />
      {notNeeded(row) ? 'not needed' : key ? 'copy' : 'on'}
    </label>
  );
  const controls: Record<RowControl, () => ReactNode> = {
    tick: () => (opens ? <span className="host-ctl">{open}{box}</span> : box),
    update: () => (
      <button className="btn sm" data-testid={`host-update-${row.step}`} disabled={!!updating || !id}
        data-tip={id && `Runs ${[updates && `${row.run} on ${name}`, onMac && `${onMac.map((k) => AGENT_UPDATE[k]).join(' && ')} on this Mac`].filter(Boolean).join(', then ')}, then checks again`}
        onClick={() => update(id as MachineId, updates, onMac)}>{updating ? 'Updating…' : 'Update'}</button>
    ),
    upgrade: () => <button className="btn sm" data-testid="host-upgrade" data-tip={`Install ${release} release there`} onClick={() => startHost('upgrade', { name, ...farId(run.args) })}>Upgrade</button>,
    worker: () => (
      <button className="btn sm" data-testid="host-worker" data-tip={`Install ${release} release there and run this fleet's robots on ${name}`}
        onClick={() => startHost('upgrade', { name, ...farId(run.args) })}>Set up</button>
    ),
    repair: () => (
      <button className="btn sm" data-testid={`host-repair-${row.step}`} data-tip={`Install ${release} release on ${name} again, whose setup puts this right`}
        onClick={() => startHost('upgrade', { name, ...farId(run.args) })}>Repair</button>
    ),
    var: () => (
      <VarField machine={id as MachineId} name={name} varName={row.step.slice('mirror:var:'.length)} here={row.here} testid={`host-var-${row.step}`}
        take={() => { setFailed(undefined); return take(); }} failed={(m) => fail(new Error(m))} />
    ),
    forget: () => (
      <button className="btn sm" data-testid={`host-forget-${row.step}`} data-tip={`Take ${name} off this list; nothing on it changes`}
        onClick={() => app.store.getState().confirmHost({ name, forget: true, ...farId(run.args) })}>Forget</button>
    ),
    terminal: () => open,
    again: () => <button className="btn sm" data-testid={`host-again-${row.step}`} onClick={() => startHost(run.op, run.args)}>Try again</button>,
  };
  return (
    <div className="host-step" data-testid={`host-step-${row.step}`} data-status={row.status}>
      <span className="host-mark">{updating ? <span className="move-spin" /> : <Mark status={isSetup(row) && row.status === 'warn' ? 'start' : row.status} />}</span>
      <span className="host-name" data-tip={label}>{label}</span>
      <div className="host-said">
        {updating ? <span id={sentence} role="status" data-testid={`host-updating-${row.step}`}>updating {updating}…</span>
          : asked !== undefined ? <span id={sentence} data-testid={`host-pushing-${row.step}`}>pushing to {name}…</span>
          : <span id={sentence}>{state}{leads && <>: <span className="host-leads">{leads}</span></>}</span>}
        {/* a failure svall names no fix for says so, rather than leave the row without a way on */}
        {row.status === 'fail' && idle && !control && !action && !fix.runs && (
          <div className="host-nofix" data-testid={`host-nofix-${row.step}`}>{more.length ? 'No fix offered; details say what failed' : 'No fix offered'}</div>
        )}
        {(action || fix.runs || more.length > 0) && (
          <details className="modal-more" data-testid={`host-details-${row.step}`}>
            <summary><Caret dir="right" />Details</summary>
            <div className="modal-more-body">
              {action && <span data-testid={`host-action-${row.step}`} className={action === row.run ? 'host-cmd' : undefined}>{action}</span>}
              {fix.runs && <code className="host-cmd" data-testid={`host-command-${row.step}`}>{fix.runs}</code>}
              {fix.then && <span>{fix.then}</span>}
              {more.map((m) => <span key={m} className="mono">{m}</span>)}
            </div>
          </details>
        )}
        {failed && <div className="host-failed" role="status" data-testid={`host-tick-failed-${row.step}`}><Said {...splitRaw(failed)} /></div>}
      </div>
      {control && controls[control]()}
    </div>
  );
}

const isSetup = (s: HostStep): boolean => s.step.startsWith('mirror:');

/** What to do about a row: a sentence, the command it names, and a sentence after that. */
type Fix = { say?: string; runs?: string; then?: string };

/** A key row's action less what its box beside it does: what else would do, as a sentence and its command, or nothing. */
function besideBox(action: string): Fix {
  const box = /^Tick to copy(?: the whole file, keys included)?(, or |\. |$)/.exec(action);
  if (!box) return { say: action };
  const rest = action.slice(box[0].length);
  if (box[1] !== ', or ') return rest ? { say: rest } : {};
  const set = /^set (.+?): (.+?)(?:\. (.+))?$/.exec(rest);
  return set ? { say: `Set ${set[1]} instead:`, runs: set[2], ...(set[3] && { then: set[3] }) } : { say: `S${rest.slice(1)} instead.` };
}

// which folded parts of the checklist are open: the fine checks, the agent setup and its rows already there
type Open = { fine: boolean; setup: boolean; there: boolean };
const SHUT: Open = { fine: false, setup: false, there: false };

const Fold = ({ open, testid, flip, children }: { open: boolean; testid: string; flip(): void; children: ReactNode }) => (
  <button type="button" className="sec-fold host-fine" data-testid={testid} aria-expanded={open} onClick={flip}><Caret dir={open ? 'down' : 'right'} />{children}</button>
);

/** The fine checks under the sections they belong to; a section of one row goes without a heading, first, so no heading seems to hold it. */
function Sections({ rows, name, row }: { rows: HostStep[]; name: string; row: (r: HostStep) => ReactNode }) {
  const groups = groupSteps(rows, name);
  const alone = groups.filter((g) => g.rows.length === 1).flatMap((g) => g.rows);
  return (
    <>
      {alone.length > 0 && <div className="host-phase">{alone.map(row)}</div>}
      {groups.filter((g) => g.rows.length > 1).map((group) => (
        <div key={group.phase} className="host-phase">
          <div className="kicker" data-testid="host-phase">{group.label}</div>
          {group.rows.map(row)}
        </div>
      ))}
    </>
  );
}

/** The rows that need the person, flat, then the step under way; then the notes, the fine checks by section, and the agent setup, each folded behind one line. */
function Checklist({ run, terminal, open, unfold }: { run: HostRun; terminal?: Terminal; open: Open; unfold: (o: Open) => void }) {
  const fleet = useApp((s) => s.fleet);
  const name = run.args.name;
  // the limits a machine was offered are asked under the list, not listed
  const steps = run.steps.filter((s) => !isSetup(s) && !s.offer);
  const now = stepNow(run);
  const plan = planOf(run, name);
  // a step still under way when the run ended is where it stopped; while the service is said not to run, its port's missing file
  // (svalld's one warn) only says so again, and any other port row stands
  const down = steps.some((s) => (s.step === 'systemd' || s.step === 'launchd') && s.status === 'fail' && s.detail !== 'could not be read');
  const ended = (run.running ? steps.filter((s) => s.status !== 'start') : steps).filter((s) => !(down && s.step === 'svalld' && s.status === 'warn'));
  // a run that does something to the machine is its steps, in order; an add or a check, the machine's checks by section
  const flow = run.op !== 'add' && run.op !== 'doctor';
  // a step flow's rollback says what the machine runs now, so it stays in sight whatever it found
  const tier = (s: HostStep) => (s.status === 'start' || (flow && s.step === 'rollback') ? 'todo' : stepTier(s, run.op, fleet));
  const [found, notes, fine] = (['todo', 'note', 'fine'] as const).map((t) => ended.filter((s) => tier(s) === t));
  // a check lists what failed first; a run's steps keep the order they ran in
  const todo = flow ? found : [...found.filter((s) => s.status === 'fail'), ...found.filter((s) => s.status !== 'fail')];
  // a check that waits on another that failed was not made, which no fine count holds
  const unchecked = fine.filter((s) => s.status === 'skip' && s.detail === 'not checked').length;
  // rows that act on the machine wait for this Mac's list to name it, as an add's do until the list is read again
  const waits = (s: HostStep) => !!s.tick || !!(s.run && updatesIn(s.run)) || !!updatesHere(`${s.detail ?? ''}; ${s.action ?? ''}`);
  const unlisted = useApp((s) => !run.running && !run.setup && !run.args.id && !s.machines?.some((m) => m.name === name)) && run.steps.some(waits);
  const setup = run.steps.filter(isSetup);
  // a row set up from here stays in sight until the machine is checked again: a run's args stay with it as its rows change
  const listed = useRef<{ of?: HostArgs; steps: Set<string> }>({ steps: new Set() });
  if (listed.current.of !== run.args) listed.current = { of: run.args, steps: new Set() };
  for (const s of setup) if (s.status !== 'ok') listed.current.steps.add(s.step);
  // what is left to set up, then what stands aside, then what is already there behind its own line
  const there = setup.filter((s) => s.status === 'ok' && !listed.current.steps.has(s.step));
  const rest = setup.filter((s) => !there.includes(s));
  const left = [...rest.filter((s) => !asideStep(s)), ...rest.filter(asideStep)];
  const gaps = setup.filter((s) => s.gap && !asideStep(s)).length;
  // a row svalld could not ask the machine about names no gap, and is not there for all it knows
  const unread = (s: HostStep) => !s.gap && !asideStep(s) && !!s.detail?.startsWith('not checked');
  const unasked = setup.filter(unread).length;
  const stand = [gaps && `${gaps} not on ${name} yet`, unasked && `${unasked} not checked`].filter(Boolean).join(' · ') || 'all there';
  // opened on a robot's agent setup: the rows its agents and folders read lead, under its name
  const robot = useApp((s) => (s.hostRobot && Object.hasOwn(s.fleet.robots, s.hostRobot) ? s.fleet.robots[s.hostRobot] : undefined));
  const [own, setOwn] = useState<Set<string>>();
  useEffect(() => {
    setOwn(undefined);
    if (!robot?.machine) return;
    let live = true;
    app.api().call('machines.setup', { machine: robot.machine, robot: robot.id })
      .then(({ rows }) => { if (live) setOwn(new Set(rows.map((r) => rowToStep(r).step))); }, () => {});
    return () => { live = false; };
  }, [robot?.id, robot?.machine]);
  // read again each time the list shows, as after a terminal there, and once more when a change answered meanwhile
  const [failed, setFailed] = useState<string>();
  const [read, setRead] = useState(false);
  useEffect(() => {
    setFailed(undefined);
    setRead(false);
    if (!run.setup) return;
    const machine = run.setup;
    let live = true;
    const read = () => {
      const { host } = app.store.getState();
      app.api().call('machines.setup', { machine }).then(({ rows }) => {
        if (!live) return;
        if (app.store.getState().host === host) { app.store.getState().hostRows(rows.map(rowToStep)); setRead(true); } else read();
      }, (e: Error) => { if (live) setFailed(plainStep(e.message, machineNames(app.store.getState().machines))); });
    };
    read();
    return () => { live = false; };
  }, [run.setup, run.args]);
  const mine = robot && own ? left.filter((s) => own.has(s.step)) : [];
  const others = left.filter((s) => !mine.includes(s));
  const ours = mine.filter((s) => s.gap && !asideStep(s)).length;
  const forRobot = robot && own && (ours > 0 || !mine.some(unread)) && ` · ${ours || 'none'} for ${robot.name}`;
  // keyed by its place in the run, so a row keeps its update under way as the folds open and shut
  const row = (r: HostStep) => <Row key={`${r.step}-${run.steps.indexOf(r)}`} row={r} run={run} terminal={terminal} />;
  const flip = (k: keyof Open) => () => unfold({ ...open, [k]: !open[k] });
  const setupRows = setup.length > 0 && (
    <div className="host-phase host-setup-rows">
      <div className="kicker">Agent setup</div>
      <div className="host-fold">
        <Fold open={open.setup} testid="host-setup-fold" flip={flip('setup')}>Your agent setup · {stand}{forRobot}</Fold>
        <Info id="host-setup" label="Your agent setup">None of this stops a move there. Set it up when a robot there needs it.</Info>
      </div>
      {open.setup && (
        <div className="host-folded">
          {mine.length > 0 ? (
            <>
              <div className="host-phase"><div className="kicker" data-testid="host-setup-for">For {robot?.name}</div>{mine.map(row)}</div>
              {others.length > 0 && <div className="host-phase"><div className="kicker" data-testid="host-setup-rest">Other agents and projects</div>{others.map(row)}</div>}
            </>
          ) : left.map(row)}
          {/* what is there folds under its own line only below what is not */}
          {left.length > 0 && there.length > 0 && <Fold open={open.there} testid="host-setup-there" flip={flip('there')}>{there.length} already there</Fold>}
          {(open.there || !left.length) && there.map(row)}
        </div>
      )}
    </div>
  );
  return (
    <div className="host-steps" data-testid="host-steps">
      {failed ? <div role="alert" data-testid="host-setup-failed"><Said {...splitRaw(failed)} /></div>
        : run.setup && !setup.length && (read ? <div className="set-note" data-testid="host-setup-none">None of your agent setup is listed for {name}.</div>
          : <div className="set-note" data-testid="host-setup-reading"><span className="move-spin" />Reading {name}&apos;s agent setup…</div>)}
      {robot && setupRows}
      {unlisted && <span className="modal-sub" data-testid="host-unlisted">Check again to list {name} here; Update and the copy boxes work after that.</span>}
      {plan.length > 0 && (
        <ol className="host-plan" data-testid="host-plan">
          {plan.map((p) => (
            <li key={p.label} data-state={p.state}><span className="host-mark">{p.state === 'now' ? <span className="move-spin" /> : <Mark status={p.state === 'done' ? 'ok' : p.state === 'fail' ? 'fail' : 'todo'} />}</span>{p.label}
              {p.state === 'now' && now && <span className="host-plan-step" data-testid="host-now">{stepLabel(now.step)}…</span>}</li>
          ))}
        </ol>
      )}
      {todo.length > 0 && <div className="host-phase">{!flow && <div className="kicker" data-testid="host-todo">To fix</div>}{todo.map(row)}</div>}
      {now && !plan.some((p) => p.state === 'now') && (
        <div className="host-step host-now" data-testid="host-now">
          <span className="host-mark"><span className="move-spin" /></span><span className="host-said">{stepLabel(now.step)}…</span>
        </div>
      )}
      {notes.length > 0 && (
        <div className="host-phase host-notes-rows">
          <div className="kicker" data-testid="host-notes">Good to know</div>
          {notes.map(row)}
        </div>
      )}
      {fine.length > 0 && (
        <div className="host-phase">
          {!flow && <div className="kicker">Working</div>}
          <Fold open={open.fine} testid="host-fine" flip={flip('fine')}>
            {flow ? `${plural(fine.length - unchecked, 'step')} done` : `${plural(fine.length - unchecked, 'check')} fine`}
            {unchecked > 0 && ` · ${unchecked} not checked`}
          </Fold>
          {open.fine && (
            <div className="host-folded">
              {flow ? fine.map(row) : <Sections rows={fine} name={name} row={row} />}
            </div>
          )}
        </div>
      )}
      {!robot && setupRows}
    </div>
  );
}

// the limits an add that went through offers for a machine with none
const limitsOffer = (run: HostRun) => (run.op === 'add' && !run.running && addedBy(run) ? run.steps.find((s) => s.offer)?.offer : undefined);

/**
 * An added machine with no limit yet: what this fleet may use of it, set through the fleet's own daemon now that it is linked;
 * `answer`, what was set, which Change asks again.
 */
function AddLimits({ run, answer, answered }: { run: HostRun; answer?: LimitsReport; answered(r: LimitsReport): void }) {
  const offer = limitsOffer(run);
  const name = run.args.name;
  const id = useApp((s) => s.machines?.find((m) => m.name === name)?.id as MachineId | undefined);
  const [changing, setChanging] = useState(false);
  if (!offer) return null;
  return (
    <div className="host-form">
      {answer && !changing ? (
        <div className="host-limits" data-testid="limits-done">
          <span className="modal-sub">Limits</span>
          <div className="host-limits-line">
            <span>{limitsValue(answer)}</span>
            <button className="btn sm limits-change" data-testid="limits-change" onClick={() => setChanging(true)}>Change</button>
          </div>
        </div>
      ) : (
        <LimitsAskRow offer={offer} from={answer?.limits ?? offer.suggested} waits={id ? undefined : `Check again to list ${name} here first`}
          set={(l) => deps().api.call('machines.setLimits', { machine: id!, cpus: l.cpus ?? null, memoryMb: l.memoryMb ?? null }).then((r) => { answered(r); setChanging(false); })} />
      )}
    </div>
  );
}

/** What a new machine needs, its name and ssh, and Add machine; `from`, an add that stopped short, whose name and ssh fill it in again. */
function AddForm({ from }: { from?: HostArgs }) {
  const home = useApp(homeOf);
  const [name, setName] = useState(from?.name ?? '');
  const [ssh, setSsh] = useState(from?.ssh ?? '');
  // an example that is never the home
  const example = home === 'atlas' ? 'studio' : 'atlas';
  const bad = !!name && !machineName(name);
  const problem = useId();
  const wanting = !machineName(name) ? 'Needs a name: lowercase letters, digits and dashes' : !sshDestination(ssh) ? `Needs the ssh destination, such as you@${example}` : undefined;
  return (
    <>
      <div className="host-body">
        <div className="host-note" data-testid="host-intro">
          <span>
            {`${home ? `${home} installs` : 'Installs'} Svall on a Linux machine over ssh and lists what is left to do.`}
            <Info id="host-needs" label="Requirements">Ubuntu 22.04 LTS or newer with systemd, x86-64 or arm64, and an account {home ? `${home} reaches` : 'you reach'} over ssh.</Info>
          </span>
        </div>
        <div className="host-form">
          <label className="modal-field">
            <span className="modal-label">Name</span>
            <input className="fld" data-testid="host-name" placeholder={`e.g. ${example}`} aria-invalid={bad || undefined} aria-describedby={bad ? problem : undefined} {...AS_TYPED} value={name} onChange={(e) => setName(e.target.value.trim())} />
            {bad && <span className="fleet-error" id={problem} data-testid="host-name-problem">Name the machine with up to 32 lowercase letters, digits and dashes, starting with a letter</span>}
          </label>
          <label className="modal-field">
            <span className="modal-label">SSH destination</span>
            <input className="fld" data-testid="host-ssh" placeholder={`e.g. you@${example}`} {...AS_TYPED} value={ssh} onChange={(e) => setSsh(e.target.value.trim())} />
          </label>
        </div>
      </div>
      <div className="host-foot">
        <div className="acts">
          {wanting && <span className="modal-sub host-wants" data-testid="host-wants">{wanting}</span>}
          <button className="btn" data-testid="host-add-cancel" onClick={() => app.store.getState().toggleHost(false)}>Cancel</button>
          <button className="btn pri" data-testid="host-add" disabled={!!wanting} onClick={() => startHost('add', { name, ssh })}>Add machine</button>
        </div>
      </div>
    </>
  );
}

/**
 * One machine and what is done to it, or a new one being added: the steps `svall host …` reports, as they arrive. A dialog of its
 * own, or `embedded` as a page of the settings sheet, which shows it while it is open.
 */
export function HostSetup({ embedded = false }: { embedded?: boolean }) {
  return useApp((s) => s.hostOpen && s.settingsOpen === embedded) ? <HostPanel embedded={embedded} /> : null;
}

function HostPanel({ embedded }: { embedded: boolean }) {
  const open = useApp((s) => s.hostOpen && s.settingsOpen === embedded);
  const host = useApp((s) => s.host);
  // the home banner's upgrade names its machine by id, which the panel shows by name
  const named = useApp((s) => s.machines?.find((m) => m.id === s.host?.args.name)?.name);
  const run = useMemo(() => (host && named ? { ...host, args: { ...host.args, name: named, id: host.args.name } } : host), [host, named]);
  const confirm = useApp((s) => s.hostConfirm);
  const confirmedId = useApp((s) => s.hostConfirm?.id ?? s.machines?.find((m) => m.name === s.hostConfirm?.name)?.id);
  const archived = useApp((s) => (confirmedId ? Object.values(s.fleet.archived ?? {}).filter((a) => a.machine === confirmedId).length : 0));
  const placed = useApp((s) => (confirmedId ? Object.values(s.fleet.robots).filter((r) => r.machine === confirmedId || r.moving?.to === confirmedId).length : 0));
  const machine = useApp((s) => s.hostMachine);
  const known = useApp((s) => !!s.machines?.some((m) => m.name === s.hostMachine));
  // what the machine is to this fleet, as its row in Settings says: the far home this window follows, or a worker of this Mac's home it reaches
  const machineId = useApp(runsById);
  const isHome = useApp(isFarHome);
  const isWorker = useApp((s) => { const m = panelRow(s); return !s.via && !!m?.ssh && !!s.fleet.machines?.[m.id as MachineId]; });
  const unsure = useApp(ambiguous);
  const terminal = useApp((s) => s.hostTerminal);
  // the registry's destination, or the one an add not yet in the registry was given
  const ssh = useApp((s) => panelRow(s)?.ssh ?? (!sameNamed(s).length && s.host?.args.name === s.hostMachine ? s.host?.args.ssh : undefined));
  const homeSsh = useApp(homeSshOf);
  const homeLabel = useApp((s) => s.via?.name);
  const forward = homeSsh && terminal?.run && !terminal.bare ? loginForward(terminal.run, terminal.forward) : terminal?.forward;
  const typed = !homeSsh || terminal?.bare ? terminal?.run : terminal?.run ? overHome(ssh!, terminal.run, forward) : `ssh ${ssh}`;
  const shut = useRef<HTMLButtonElement>(null);
  // kept while a terminal there stands in for the checklist, and folded again once the panel closes
  const [unfolded, unfold] = useState<Open>(SHUT);
  // the add that did not go through, asked again with its form filled
  const [editing, edit] = useState<HostRun>();
  // the limits an add's ask set, by the machine's name
  const [limitsSet, setLimitsSet] = useState<{ name: string; report: LimitsReport }>();

  useEffect(() => {
    if (!open) { unfold(SHUT); edit(undefined); setLimitsSet(undefined); return; }
    if (app.store.getState().hostRobot) unfold({ ...SHUT, setup: true });
    // a terminal there holds the keys, and a focused button would take its Return
    if (!app.store.getState().hostTerminal) shut.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.machine-menu')) return;
      e.stopPropagation();
      // a terminal there hangs up what runs in it, so only Done or × closes it
      if (!app.store.getState().hostTerminal) app.store.getState().toggleHost(false);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [open]);
  // opened on an agent setup over the open panel too
  useEffect(() => { if (host?.setup) unfold({ ...SHUT, setup: true }); }, [host?.setup, host?.args]);

  if (!open) return null;
  const running = run?.running ?? false;
  // a run another machine's panel started stays in sight while it runs, so it can be stopped
  const shown = run && (running || run.args.name === machine) ? run : undefined;
  const gone = !!shown && !running && removedBy(shown);
  // an add the registry does not hold yet is still the add, not the machine
  const adding = shown?.op === 'add' && (running || !addedBy(shown));
  const form = (!machine && !shown) || (!!editing && editing === shown);
  const term = terminal && machine && ssh;
  // the machine the terminal's command runs on: the home for its own login's fix, else the machine the sheet is about
  const at = homeSsh && terminal?.bare ? homeLabel ?? machine : machine;
  // a terminal opened from the panel goes back to its checks or its agent setup, which look again at the logins and fixes made there; one
  // opened from elsewhere closes the panel, back to where it was opened
  const ended = () => {
    if (!terminal?.fromPanel) { app.store.getState().toggleHost(false); return; }
    app.store.getState().closeHostTerminal();
    if (known && machine && !running && !shown?.setup) startHost('doctor', { name: machine, ...(machineId ? { id: machineId } : shown && farId(shown.args)) });
  };
  const close = () => {
    if (term) ended();
    app.store.getState().toggleHost(false);
  };
  // the fix of a home that cannot log in is that home's own
  const opens: Terminal | undefined = machine && ssh ? (line, port, step, why) => app.store.getState().openHostTerminal(machine, line, port, step === 'ssh' || step === 'master', why, machineId) : undefined;
  const name = shown?.args.name ?? machine;
  const title = term ? `Terminal on ${at}`
    : form ? 'Add a machine'
    : confirm ? `${confirm.forget ? 'Forget' : 'Remove'} ${confirm.name}`
    : !shown ? machine
    : adding ? `Add ${name}`
    : shown.setup ? `Agent setup on ${name}`
    : TITLED.has(shown.op) ? `${shown.args.forget ? 'Forget' : OP_TITLE[shown.op]} ${name}`
    : name;
  const menu = !!machine && !term && !form && !confirm && !adding && !gone && (!shown || shown.args.name === machine);
  const failed = adding && !running ? shown.steps.find((s) => s.status === 'fail') : undefined;
  const answer = limitsSet?.name === shown?.args.name ? limitsSet?.report : undefined;

  const body = (
    <>
      {terminal && machine && !ssh && unsure ? (
        <div className="host-body">
          <div className="host-note" data-testid="host-terminal-ambiguous">This Mac lists more than one machine named {machine}; open its terminal from its row in Settings, Machines.</div>
        </div>
      ) : term ? (
        <div className="host-body">
          <MachineTerminal name={machine} on={at} ssh={homeSsh ?? ssh} run={typed} asked={terminal.run} why={terminal.why} forward={forward} back={!terminal.fromPanel ? undefined : shown?.setup ? 'read the agent setup again' : known ? 'check the machine again' : undefined} onEnd={ended} />
        </div>
      ) : form ? <AddForm key={machine ?? ''} from={editing?.args} /> : confirm ? (
        <>
          <div className="host-body">
            <div className="host-note" data-testid="host-confirm" data-op={confirm.forget ? 'forget' : 'remove'}>
              {confirm.forget ? `Forget drops ${confirm.name} from this fleet and takes back its access. Nothing on it changes.` : `Remove uninstalls Svall on ${confirm.name}. Its fleets and files stay there.`}
              {confirm.forget && placed > 0 && ` ${placed === 1 ? 'The robot recorded there stays' : `The ${placed} robots recorded there stay`} on the board, not reachable, until you delete ${placed === 1 ? 'it' : 'them'}.`}
              {archived > 0 && ` ${archived} archived ${archived === 1 ? 'robot' : 'robots'} there cannot be restored until it is added again.`}
            </div>
          </div>
          <div className="host-foot">
            <div className="acts">
              <button className="btn" data-testid="host-confirm-no" onClick={() => app.store.getState().confirmHost(undefined)}>Cancel</button>
              <button className="btn dan" data-testid="host-confirm-yes"
                onClick={() => startHost('remove', { name: confirm.name, ...(confirm.forget && { forget: true }), ...(confirm.id && { id: confirm.id }) })}>
                {confirm.forget ? 'Forget' : 'Remove'} {confirm.name}
              </button>
            </div>
          </div>
        </>
      ) : !shown ? (
        <>
          <div className="host-body" />
          <div className="host-foot">
            <div className="acts">
              <button className="btn pri" data-testid="machine-doctor" onClick={() => startHost('doctor', { name: machine!, ...(machineId && { id: machineId }) })}>Check</button>
            </div>
          </div>
        </>
      ) : (
        <>
          <Verdict run={shown} asking={!!limitsOffer(shown) && !answer} />
          <div className="host-body">
            {adding && running && <span className="modal-sub">{shown.args.ssh}</span>}
            {adding && !running ? failed && <NotAdded row={failed} terminal={opens} />
              : <><AddLimits run={shown} answer={answer} answered={(r) => setLimitsSet({ name: shown.args.name, report: r })} /><Checklist run={shown} terminal={opens} open={unfolded} unfold={unfold} /></>}
          </div>
          <Outcome run={shown} edit={() => edit(shown)} asking={!!limitsOffer(shown) && !answer} />
        </>
      )}
    </>
  );
  const actions = menu && <MachineActions id={shown?.args.id} name={machine} home={isHome} worker={isWorker} menuOnly />;
  // in the settings sheet the flow is a page of its own in place of the pane it was opened from, and Back returns to it
  if (embedded) return (
    <section className="host host-page" data-testid="host-setup" aria-labelledby="host-page-title">
      <FocusBack />
      <div className="modal-head">
        <button ref={shut} className="ib" data-testid="host-close" data-tip="Back" aria-label="Back to the settings" onClick={close}><Caret dir="left" /></button>
        <h2 id="host-page-title" className="modal-title" data-testid="host-machine">{title}</h2>
        {actions}
      </div>
      {body}
    </section>
  );
  return (
    <Dialog testid="host-setup" className="host" title={title} titleTestid="host-machine" closeTestid="host-close" closeRef={shut} onClose={close} onBack={term ? undefined : close}
      head={actions} onKeyDown={(e) => { if (e.key === 'Tab') dialogKeys(close)(e); }}>
      {body}
    </Dialog>
  );
}

// the page gives the focus back to what opened it, as a dialog does
function FocusBack() {
  useFocusBack();
  return null;
}

/** Where an add that did not go through stopped, as a row of the checklist: the step, how it stands, what to do under it, a tool's words behind details. */
function NotAdded({ row, terminal: opener }: { row: HostStep; terminal?: Terminal }) {
  const terminal = useLoginTerminal(row.step, opener);
  const { line, raw } = splitRaw(row.detail ?? row.action ?? '');
  return (
    <div className="host-steps" data-testid="host-not-added">
      <div className="host-step" data-testid={`host-step-${row.step}`} data-status="fail">
        <span className="host-mark"><Mark status="fail" /></span>
        <span className="host-name">{stepLabel(row.step)}</span>
        <div className="host-said">
          <Said line={line} fix={row.detail ? row.action : undefined} raw={[raw, row.raw].filter(Boolean).join('\n') || undefined} mark={false} />
        </div>
        {row.run && terminal && <button className="btn sm" data-testid={`host-terminal-${row.step}`} onClick={() => terminal(row.run!, row.forward, row.step)}>Open terminal</button>}
      </div>
    </div>
  );
}
