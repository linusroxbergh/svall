import { useState, type JSX } from 'react';
import { AS_TYPED } from '../Field.js';
import { useApp } from '../hooks.js';
import { machineName } from '../placement.js';
import { phone } from './boot.js';
import { cwdChoices } from './choices.js';
import { Sheet } from './Sheet.js';

export function NewIsland({ onClose }: { onClose(): void }): JSX.Element {
  const fleet = useApp((s) => s.fleet);
  const via = useApp((s) => s.via);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Phones can suggest folders from the fleet, but only a desktop can list clones.
  const folders = cwdChoices(fleet, undefined, via?.machine);
  const where = via ? machineName(fleet, via.machine) : 'home';

  const create = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    try {
      await phone.api().call('island.create', {
        name: name.trim(), ...(folder.trim() && { folder: folder.trim() }),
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
        <input value={name} placeholder="name" aria-label="Name" autoFocus enterKeyHint="done" {...AS_TYPED} onChange={(e) => setName(e.target.value)} />
        {via && <p className="sheet-note">Folders shown are on {where}. Robots on other machines will also use this path.</p>}
        <input value={folder} placeholder={`Folder on ${where} (optional)`} aria-label="Folder" list="island-folders" enterKeyHint="done" {...AS_TYPED}
          onChange={(e) => { setFolder(e.target.value); setError(undefined); }} />
        <datalist id="island-folders">
          {folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
        </datalist>
        {error && <p className="sheet-error">{error}</p>}
        <button type="submit" className="pri" disabled={busy || !name.trim()}>Create</button>
      </form>
    </Sheet>
  );
}
