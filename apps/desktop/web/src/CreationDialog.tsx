import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ROBOT_NOTE_MAX, type MachineId, type Result } from '@svall/protocol';
import { newNamedRobot, newRobotAsk, newRobotFolder, placeRobot, showCreated } from './actions.js';
import { app, deps } from './boot.js';
import { Dialog } from './Dialog.js';
import { heldBack } from './frozen.js';
import { AS_TYPED } from './Field.js';
import { dialogKeys, useApp } from './hooks.js';
import { Caret, Crown } from './icons.js';
import { shortPath } from './paths.js';
import { homeName, startMachines, startsOn, type Via } from './placement.js';
import { Said } from './Said.js';

// away from its home a worker starts a robot only inside a clone
const offeredOf = (r: Result<'workspace.clones'>, via?: Via) => r.folders.filter((f) => !via || via.online || f.clone);

// Both flows share the folder picker. Only a robot chooses a machine.
export function CreationDialog() {
  const open = useApp((s) => s.namingRobot || !!s.namingIsland);
  const generation = useApp((s) => s.namingGeneration);
  return open ? <NamingDialog key={generation} generation={generation} /> : null;
}

function NamingDialog({ generation }: { generation: number }) {
  const via = useApp((s) => s.via);
  const machines = useApp((s) => s.fleet.machines);
  const island = useApp((s) => s.namingIsland);
  const prefix = island ? 'new-island' : 'new-robot';
  const target = useApp((s) => {
    const id = !island && newRobotAsk(s).islandId;
    return id ? s.fleet.islands[id] : undefined;
  });
  const column = useApp((s) => s.fleet.columns.find((k) => k.id === s.namingColumn)?.name);
  // where the robot lands, as the island and column it was asked from
  const title = island ? 'New island' : target ? `New robot in ${target.name}${column ? ` · ${column}` : ''}` : 'New robot';
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [links, setLinks] = useState('');
  const [leader, setLeader] = useState(false);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cwd, setCwd] = useState('');
  // the field is for a folder the list does not hold
  const [other, setOther] = useState(false);
  // null: the list could not be read
  const [listed, setListed] = useState<Result<'workspace.clones'> | null>();
  const [refused, setRefused] = useState<string>();
  const choices = island || target?.kind === 'home' ? [] : startMachines({ machines }, via);
  const [machine, setMachine] = useState<MachineId>();
  // the folder list, shown under the folder it stands on
  const [open, setOpen] = useState(false);
  // Create asked for before the list was read, which starts once it is
  const [waiting, setWaiting] = useState(false);
  // folders below the list's foot, which a fade over its last row says
  const [below, setBelow] = useState(false);
  // a folder the user chose stands through the list being read again
  const picked = useRef(false);
  // Other folder… reached by the arrow keys leaves the focus in the list
  const keyed = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const machineList = useRef<HTMLDivElement>(null);
  const at = useRef<HTMLButtonElement>(null);
  // the list closed on a pick, which leaves the focus on the folder
  const refocus = useRef(false);

  useEffect(() => {
    field.current?.focus();
  }, []);

  // a worker that stopped answering gives way to the home
  const chosen = choices.length > 1 ? choices.find((c) => c.machine === machine) : undefined;
  const worker = chosen?.machine;
  // a Mac home with no worker to choose starts where the window stands, and asks for no folder
  const asks = !!island || !!via || choices.length > 1;

  // answered by whichever machine a robot would start on now, so a window that changes source reads the list again
  const startsAt = via && startsOn(via);
  useEffect(() => {
    // a refusal, and a Create still waiting, were for the machine the list came from
    setRefused(undefined);
    setWaiting(false);
    if (!asks) return;
    let left = false;
    setListed(undefined);
    app.api().call('workspace.clones', { ...(!island && newRobotAsk(app.store.getState())), ...(worker && { machine: worker }) }).then((r) => {
      if (left) return;
      // an answer with no list in it is one that could not be read
      if (!Array.isArray(r?.folders)) { setListed(null); return; }
      setListed(r);
      const offered = offeredOf(r, via).map((f) => f.path);
      const s = app.store.getState();
      const start = island ? s.fleet.defaultCwd : newRobotFolder(s);
      // state holds the fleet's own folders as they were typed, `~` and all
      const wanted = !island && start === s.fleet.home.cwd ? r.defaults.home : start === s.fleet.defaultCwd ? r.defaults.cwd : start;
      if (!picked.current) setCwd([r.start, wanted, r.defaults.cwd, offered[0]].find((p) => p !== undefined && offered.includes(p)) ?? '');
    }, () => { if (!left) setListed(null); });
    return () => { left = true; };
  }, [asks, startsAt, worker]);

  const measure = () => { const el = list.current; setBelow(!!el && el.scrollTop + el.clientHeight < el.scrollHeight - 1); };
  useLayoutEffect(measure, [listed, open]);
  useEffect(() => { if (refocus.current) { refocus.current = false; at.current?.focus(); } });

  const close = () => {
    const s = app.store.getState();
    if (island) s.setNamingIsland(undefined); else s.setNamingRobot(false);
  };
  const on = via && (listed?.machine ?? startsOn(via));
  const where = chosen?.name ?? (!via || on === via.machine ? 'this Mac' : homeName({ machines }, via));
  const away = !!via && on === via.machine && !via.online;
  const folders = listed ? offeredOf(listed, via) : [];
  const folder = cwd.trim();
  // a chosen folder a list read again no longer holds stays in the field
  const typing = other || (listed !== undefined && !folders.some((f) => f.path === folder));
  // a folder only another machine holds, which the one the robot starts on clones first
  const remote = typing ? undefined : folders.find((f) => f.path === folder)?.remote;

  // a worker starts a robot in a folder of its own, as a home elsewhere does
  const needs = !!island || !!via || !!worker;
  const create = async () => {
    if (busy || refused) return;
    if (asks && listed === undefined) { setWaiting(true); return; }
    if (needs && !folder) return;
    setBusy(true);
    setRefused(undefined);
    const d = deps();
    const column = d.store.getState().namingColumn;
    const current = () => d.store.getState().namingGeneration === generation;
    try {
      if (island) {
        // the fleet's own default, left as it stands, is no choice of folder for the island
        const chose = picked.current || folder !== listed?.defaults.cwd;
        const { id } = await d.api.call('island.create', {
          name: name.trim() || island.name, ...(chose && { folder }), ...(island.position && { position: island.position }),
        });
        if (current()) { close(); d.store.getState().selectIsland(id); }
        return;
      }
      const refs = links.split('\n').map((u) => u.trim()).filter(Boolean);
      const id = await newNamedRobot(d, { ...(leader && { leader: true }), name: name.trim(), note: note.trim(), refs, ...(asks && folder && { cwd: folder }), ...(remote && { remote }), ...(worker && { machine: worker }) });
      if (current()) { close(); showCreated(d, id); }
      if (column) await placeRobot(d, id, column);
    } catch (e) {
      const { code, data } = e as { code?: string; data?: { kind?: string } };
      // the field above holds the path, so the refusal does not say it again
      if (current() && asks && code === 'not_a_folder') setRefused(data?.kind === 'file' ? 'That is a file, not a folder' : `No such folder on ${where}`);
      else if (current() && island && code === 'invalid' && (e as Error).message.startsWith('folder')) setRefused(`F${(e as Error).message.slice(1)}`);
      else d.store.getState().showToast(e as Error);
      if (current()) setBusy(false);
    }
  };
  useEffect(() => { if (waiting && listed !== undefined) { setWaiting(false); void create(); } }, [waiting, listed]);
  const choose = (path: string, typed = false) => { picked.current = true; keyed.current = false; setOther(typed); setCwd(path); setRefused(undefined); };
  // a folder picked from the list closes it; Other folder… keeps it open under the field, as the way back
  const pick = (path?: string) => {
    choose(path ?? '', path === undefined);
    setOpen(path === undefined);
    refocus.current = path !== undefined;
  };
  // the arrow keys walk the list, choosing as they go, as a listbox does
  const walk = (e: React.KeyboardEvent) => {
    const all = [...list.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []];
    const from = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = ({ ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: all.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined || !all.length) return;
    e.preventDefault();
    const next = all[Math.max(0, Math.min(all.length - 1, to))];
    const path = next.dataset.tip;
    choose(path ?? '', path === undefined);
    keyed.current = true;
    next.focus();
    // clear of the pinned Other folder… and its shadow, which the list's scroll padding keeps it out from under
    next.scrollIntoView?.({ block: 'nearest' });
  };
  // a folder is one machine's, so another machine starts from its own
  const runOn = (to?: MachineId) => {
    if (to === machine) return;
    picked.current = false;
    setOther(false); setOpen(false); setCwd(''); setListed(undefined);
    setMachine(to);
  };
  // the home stays chosen when a worker that stopped answering is back
  const lost = !!machine && !worker;
  useEffect(() => { if (lost) runOn(); }, [lost]);
  // the arrow keys walk the machines from the name too, so the name and Return are all a robot elsewhere takes
  const step = (e: React.KeyboardEvent, focus = false) => {
    const by = ({ ArrowDown: 1, ArrowUp: -1, ...(focus && { ArrowRight: 1, ArrowLeft: -1 }) } as Record<string, number>)[e.key];
    if (by === undefined || choices.length < 2) return;
    e.preventDefault();
    if (busy) return;
    const to = Math.max(0, Math.min(choices.length - 1, choices.findIndex((c) => c.machine === worker) + by));
    runOn(choices[to].machine);
    if (focus) (machineList.current?.children[to] as HTMLElement | undefined)?.focus();
  };
  const showList = folders.length > 0 && (open || typing);

  return (
    <Dialog testid={prefix} title={title} onClose={close} onBack={close}
      onKeyDown={(e) => {
        if (e.key === 'Tab') dialogKeys(close)(e);
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        if (open) { setOpen(false); refocus.current = !typing; } else close();
      }}>
      <label className="modal-field">
        <span className="modal-label">Name</span>
        <input ref={field} className="fld" placeholder={island?.name ?? 'Named for you if left empty'} value={name} data-testid={`${prefix}-name`}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void create(); } else step(e); }} />
      </label>
      {choices.length > 1 && (
        <div className="new-machine">
          <span className="modal-label" id={`${prefix}-on`}>Runs on</span>
          <div className="new-machine-list" ref={machineList} role="listbox" aria-orientation="horizontal" aria-labelledby={`${prefix}-on`} data-testid={`${prefix}-machines`}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void create(); } else step(e, true); }}>
            {choices.map((c, n) => (
              <button key={c.machine ?? 'home'} className="list-row sm" role="option" aria-selected={c.machine === worker} tabIndex={c.machine === worker ? 0 : -1}
                data-testid={`${prefix}-machine-${c.machine ?? 'home'}`} onClick={() => { if (!busy) runOn(c.machine); }}>{c.name}{n === 0 && <span className="n">home</span>}</button>
            ))}
          </div>
        </div>
      )}
      {asks && (
        <div className="new-folder">
          {via && away && <div data-testid={`${prefix}-away`}><Said line={`${homeName({ machines }, via)} is not reachable`} fix={island ? 'Pick a folder on this Mac.' : 'This robot starts on this Mac.'} mark="warn" /></div>}
          <span className="modal-label" id={`${prefix}-where`} data-testid={`${prefix}-where`}>Folder on {where}</span>
          {island && via && on === via.machine && (
            <span className="new-folder-quiet">Robots on other machines will also use this path. Use ~/ for a folder under each machine’s home folder.</span>
          )}
          {listed === undefined ? (
            <div className="fld new-folder-at" aria-busy data-testid={`${prefix}-reading`}><span className="new-folder-quiet"><span className="move-spin" aria-hidden />Reading {where}'s folders…</span></div>
          ) : typing ? (
            <input className="fld mono" placeholder="~/code/project" aria-label="Folder" aria-invalid={!!refused || undefined} aria-describedby={refused ? `${prefix}-refused` : undefined}
              value={cwd} data-testid={`${prefix}-folder`} {...AS_TYPED} autoFocus={other && !keyed.current}
              onChange={(e) => choose(e.target.value, true)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void create(); } }} />
          ) : (
            <button ref={at} type="button" className="fld mono new-folder-at" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={`${prefix}-folders`}
              aria-labelledby={`${prefix}-where`} aria-invalid={!!refused || undefined} data-testid={`${prefix}-at`} data-tip={folder} onClick={() => setOpen(!open)}>
              <span><bdi>{shortPath(folder)}</bdi>{remote && <span className="new-folder-clone"> will clone (first time)</span>}</span><Caret dir={open ? 'up' : 'down'} />
            </button>
          )}
          {refused && <div role="alert" id={`${prefix}-refused`} data-testid={`${prefix}-refused`}><Said line={refused} /></div>}
          {listed === null && <span className="new-folder-quiet"><Said line={`${where === 'this Mac' ? 'This Mac' : where} did not list its folders`} mark="warn" /></span>}
          {listed && !folders.length && !folder && <span className="new-folder-quiet" data-testid={`${prefix}-none`}>{!via || via.online ? `No repository or robot folder on ${where} yet.` : 'No repository listed here; type a path inside one.'}</span>}
          {showList && (
            <div className="new-folder-list" ref={list} id={`${prefix}-folders`} role="listbox" aria-labelledby={`${prefix}-where`} data-testid={`${prefix}-folders`}
              data-more={below || undefined} onKeyDown={walk} onScroll={measure}>
              {folders.map((f) => {
                const lit = !typing && f.path === folder;
                return <button key={f.path} className="list-row sm mono" role="option" aria-selected={lit} tabIndex={lit ? 0 : -1} data-testid={`${prefix}-pick-${f.path}`} data-tip={f.path} onClick={() => pick(f.path)}><bdi>{shortPath(f.path)}</bdi>{f.remote && <span className="new-folder-clone"> will clone (first time)</span>}</button>;
              })}
              <button className="list-row sm new-folder-other" role="option" aria-selected={typing} tabIndex={typing ? 0 : -1} data-testid={`${prefix}-other`} onClick={() => pick()}>Other folder…</button>
            </div>
          )}
        </div>
      )}
      {!island && <label className="leader-controls">
        <input type="checkbox" aria-label="Leader" aria-describedby="new-leader-hint" checked={leader} disabled={busy}
          onChange={(e) => setLeader(e.target.checked)} />
        <span><Crown />Leader</span>
        <span id="new-leader-hint" className="modal-sub">Let this robot start, archive and delete its own robots. Robots it starts use your agent quota.</span>
      </label>}
      {!island && (
        <button type="button" className="sec-fold modal-fold" data-testid="new-robot-more" aria-expanded={more} onClick={() => setMore(!more)}>
          <Caret dir={more ? 'down' : 'right'} />Add a note, links and files
        </button>
      )}
      {!island && more && (
        <>
          <label className="modal-field">
            <span className="modal-label">Note</span>
            <textarea className="fld desc" value={note} maxLength={ROBOT_NOTE_MAX} data-testid="new-robot-note" onChange={(e) => setNote(e.target.value)} />
          </label>
          <label className="modal-field">
            <span className="modal-label">Links and files</span>
            <textarea className="fld" placeholder="Links or paths, one per line" value={links} data-testid="new-robot-links" {...AS_TYPED}
              onChange={(e) => setLinks(e.target.value)} />
          </label>
        </>
      )}
      <div className="acts">
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn pri" data-testid={`${prefix}-create`} disabled={busy}
          {...heldBack(needs && listed !== undefined && !folder ? `Choose a folder on ${where}` : refused ? `Choose another folder on ${where}` : undefined)} onClick={() => void create()}>{busy && remote ? 'Cloning…' : 'Create'}</button>
      </div>
    </Dialog>
  );
}
