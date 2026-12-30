import { useEffect, useRef, useState, type ReactNode } from 'react';
import { columnOf } from '@svall/protocol';
import { deleteColumn, deleteIsland, sleepRobot } from './actions.js';
import { app, deps } from './boot.js';
import { Dialog } from './Dialog.js';
import { useApp } from './hooks.js';
import { closeRobot } from './keyboard.js';
import { mainLeft } from './panes.js';
import { panesOf } from './selectors.js';

/** `act` names the button's test id; `label`, its words; `danger`, for an act that cannot be taken back. */
export function Confirm({ id, testid, title, name, note, act, label = act, danger, focusAct, onCancel, onConfirm }: {
  id: string | undefined;
  testid: string;
  title: string;
  name: string | undefined;
  note: ReactNode;
  act: string;
  label?: string;
  danger?: boolean;
  focusAct?: boolean;
  onCancel(): void;
  onConfirm(id: string): void;
}) {
  const go = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);

  useEffect(() => { if (id) (focusAct ? go : keep).current?.focus(); }, [id]);

  if (!id) return null;
  const cancel = <button ref={keep} className="btn" data-testid={`${testid}-cancel`} onClick={onCancel}>Cancel</button>;
  return (
    <Dialog testid={testid} title={title} onClose={onCancel} onBack={onCancel}>
      <div className="modal-name">{name}</div>
      <div className="modal-note" data-testid={`${testid}-note`}>{note}</div>
      {/* asked by key, the act comes first in Tab's order, so Shift+Tab from it reaches the ×; it still stands at the right */}
      <div className={focusAct ? 'acts lead' : 'acts'}>
        {!focusAct && cancel}
        {/* a double click's second press must not answer the dialog its first opened */}
        <button ref={go} className={danger ? 'btn dan' : 'btn pri'} data-testid={`${testid}-${act.toLowerCase()}`}
          onClick={(e) => { if (e.detail < 2) { onCancel(); onConfirm(id); } }}>{label}</button>
        {focusAct && cancel}
      </div>
    </Dialog>
  );
}

// Cmd+W asks before a robot goes: Enter on Delete, which has the focus, or a second Cmd+W deletes it, Esc keeps it;
// asked from a button or menu, the focus is on Cancel
export function ConfirmClose() {
  const id = useApp((s) => s.closingRobot);
  const byKey = useApp((s) => s.closingByKey);
  const name = useApp((s) => (s.closingRobot ? s.fleet.robots[s.closingRobot]?.name : undefined));
  const unsaved = useApp((s) => (s.closingRobot ? s.ide[s.closingRobot]?.dirty.length ?? 0 : 0));
  return (
    <Confirm id={id} testid="confirm-close" title="Delete robot" name={name} act="Delete" label="Delete robot" danger focusAct={byKey}
      note={<>This ends its terminal and deletes its note and docs. It can't be undone.{unsaved > 0 && ` ${unsaved} unsaved ${unsaved === 1 ? 'file goes' : 'files go'} with it.`}</>}
      onCancel={() => app.store.getState().setClosingRobot(undefined)}
      onConfirm={(id) => { closeRobot(deps(), id).catch((e: Error) => app.store.getState().showToast(e)); }} />
  );
}

// a working robot loses the turn it is on, so its sleep asks once more; a reflex Enter keeps it
export function ConfirmSleep() {
  const id = useApp((s) => s.sleepingRobot);
  const name = useApp((s) => (s.sleepingRobot ? s.fleet.robots[s.sleepingRobot]?.name : undefined));
  return (
    <Confirm id={id} testid="confirm-sleep" title="Sleep robot" name={name} act="Sleep" label="Sleep robot" note={<>{name} is working and will lose its current turn.</>}
      onCancel={() => app.store.getState().setSleepingRobot(undefined)}
      onConfirm={(id) => void sleepRobot(deps(), id)} />
  );
}

// an island's docs go with it, so its delete asks once more; a reflex Enter keeps it
export function ConfirmDeleteIsland() {
  const id = useApp((s) => s.deletingIsland);
  const name = useApp((s) => (s.deletingIsland ? s.fleet.islands[s.deletingIsland]?.name : undefined));
  return (
    <Confirm id={id} testid="confirm-delete-island" title="Delete island" name={name} act="Delete" label="Delete island" danger note="Its docs go with it."
      onCancel={() => app.store.getState().setDeletingIsland(undefined)}
      onConfirm={(id) => deleteIsland(deps(), id)} />
  );
}

// a column's robots go to the column picked here, its left neighbour unless the user picks another
export function ConfirmDeleteColumn() {
  const id = useApp((s) => s.deletingColumn);
  return id ? <DeleteColumn key={id} id={id} /> : null;
}

function DeleteColumn({ id }: { id: string }) {
  const fleet = useApp((s) => s.fleet);
  const [picked, setPicked] = useState<string>();
  const pick = useRef<HTMLSelectElement>(null);
  useEffect(() => { pick.current?.focus(); }, []);
  const at = fleet.columns.findIndex((k) => k.id === id);
  const others = fleet.columns.filter((k) => k.id !== id);
  const moveTo = others.find((k) => k.id === picked)?.id ?? (fleet.columns[at - 1] ?? fleet.columns[at + 1])?.id;
  if (at < 0 || !moveTo) return null;
  const n = Object.values(fleet.robots).filter((c) => columnOf(fleet, c).id === id).length;
  const cancel = () => app.store.getState().setDeletingColumn(undefined);
  return (
    <Dialog testid="confirm-delete-column" title="Delete column" onClose={cancel} onBack={cancel}>
      <div className="modal-name">{fleet.columns[at].name}</div>
      <label className="modal-note modal-pick">
        Its {n} {n === 1 ? 'robot moves' : 'robots move'} to
        <select ref={pick} className="fld" data-testid="confirm-delete-column-to" value={moveTo} onChange={(e) => setPicked(e.target.value)}>
          {others.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
        </select>
      </label>
      <div className="modal-note">Their agents keep running.</div>
      <div className="acts">
        <button className="btn" data-testid="confirm-delete-column-cancel" onClick={cancel}>Cancel</button>
        <button className="btn dan" data-testid="confirm-delete-column-delete"
          onClick={(e) => { if (e.detail < 2) { cancel(); deleteColumn(deps(), id, moveTo); } }}>Delete column</button>
      </div>
    </Dialog>
  );
}

export function ConfirmArchive() {
  const id = useApp(s => s.archivingRobot);
  const name = useApp(s => id && s.fleet.robots[id]?.name);
  const enabled = useApp(s => !s.fleet.scribeAsk && !s.fleet.scribeOff);
  const cancel = () => app.store.getState().setArchivingRobot(undefined);
  return <Confirm id={id} testid="confirm-archive" title="Archive robot" name={name} act="Archive" label="Archive robot"
    note={<>This stops both terminals and takes the robot off its island and board. Its conversation and file paths stay in Archive. Files stay in the project.
      {enabled && ' The scribe can draft a summary without changing your note.'}</>}
    onCancel={cancel} onConfirm={(id) => {
      const s = app.store.getState();
      const n = s.ide[id]?.dirty.length ?? 0;
      if (n) {
        s.showToast(`${n} unsaved ${n === 1 ? 'file' : 'files'}. Save or discard ${n === 1 ? 'it' : 'them'}, then archive.`, 'error',
          { label: 'Show files', run: () => { s.focus(id); s.setPanes(id, mainLeft(panesOf(app.store.getState(), id), 'files')); } });
        return;
      }
      void app.api().call('robot.archive', { id }).then(() => {
        app.store.getState().showToast(`Archived ${name}`, 'ok', { label: 'View archive', run: () => app.store.getState().toggleArchive(true) });
      }, (e: Error) => app.store.getState().showToast(e));
    }} />;
}
