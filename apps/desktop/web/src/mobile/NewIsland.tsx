import { useState, type JSX } from 'react';
import type { MachineId } from '@svall/protocol';
import { AS_TYPED } from '../Field.js';
import { useApp } from '../hooks.js';
import { machineName, startMachines } from '../placement.js';
import { phone } from './boot.js';
import { cwdChoices } from './choices.js';
import { Sheet } from './Sheet.js';

export function NewIsland({ onClose }: { onClose(): void }): JSX.Element {
  const fleet = useApp((s) => s.fleet);
  const via = useApp((s) => s.via);
  const [name, setName] = useState('');
  const [machine, setMachine] = useState<MachineId | undefined>(via?.machine);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const machines = startMachines(fleet, via);
  const missing = machine && !via && !machines.some((m) => m.machine === machine);
  // Phones can suggest folders from the fleet, but only a desktop can list clones.
  const folders = cwdChoices(fleet, undefined, machine);
  const where = machine ? machineName(fleet, machine) : 'home';

  const create = async () => {
    if (busy || missing || !name.trim()) return;
    setBusy(true);
    try {
      await phone.api().call('island.create', {
        name: name.trim(), ...(folder.trim() && { folder: folder.trim() }), ...(machine && { machine }),
      });
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet title="New island" onClose={onClose}>
      <form className="sheet-form" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <input value={name} placeholder="name" aria-label="Name" autoFocus enterKeyHint="next" {...AS_TYPED} onChange={(e) => setName(e.target.value)} />
        {(machines.length > 1 || missing) && (
          <div className="choices" role="radiogroup" aria-label="New robots run on">
            {machines.map((m) => (
              <label className="choice" key={m.machine ?? 'home'}>
                <input type="radio" name="machine" checked={m.machine === machine} disabled={busy}
                  onChange={() => { setMachine(m.machine); setFolder(''); setError(undefined); }} />
                <span>{m.machine ? m.name : 'Home'}</span>
              </label>
            ))}
          </div>
        )}
        <input value={folder} placeholder={`Folder on ${where} (optional)`} aria-label="Folder" list="island-folders" enterKeyHint="done" {...AS_TYPED}
          onChange={(e) => { setFolder(e.target.value); setError(undefined); }} />
        <datalist id="island-folders">
          {folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
        </datalist>
        {missing ? <p className="sheet-error">{where} is unavailable. Choose another machine.</p> : error && <p className="sheet-error">{error}</p>}
        <button type="submit" className="pri" disabled={busy || missing || !name.trim()}>Create</button>
      </form>
    </Sheet>
  );
}
