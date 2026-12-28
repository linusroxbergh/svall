import { useState } from 'react';
import { INSTRUCTIONS_MAX, LEADER_CAP_MAX, leaderAgreement, leaderLines, leadershipOf, type LeaderSettings, type Robot } from '@svall/protocol';
import { app, deps } from './boot.js';
import { buttonTry } from './frozen.js';
import { useApp } from './hooks.js';
import { Crown } from './icons.js';

export function useLeadership() {
  return leadershipOf({ leadership: useApp((s) => s.fleet.leadership) });
}

function Preview({ settings }: { settings: LeaderSettings }) {
  return <details className="leader-preview">
    <summary>Preview leader instructions</summary>
    <pre>{leaderLines(settings).join('\n')}</pre>
  </details>;
}

export function Agreement({ settings }: { settings: LeaderSettings }) {
  return <div className="leader-terms">
    {leaderAgreement(settings).map((line) => <div key={line}>{line}</div>)}
    <Preview settings={settings} />
  </div>;
}

// On an existing robot, the role and its agent profile can be changed independently.
export function LeaderPick({ robot, refuse }: { robot: Robot; refuse?: () => void }) {
  const settings = useLeadership();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const change = async () => {
    const leader = !robot.leader;
    if (leader && !settings.agreed && !confirm) { setConfirm(true); return; }
    setBusy(true);
    const { api, store } = deps();
    try {
      if (leader && !settings.agreed) await api.call('robot.leadership.set', { agreed: true });
      const result = await api.call('robot.update', { id: robot.id, leader });
      if (!!result.leader !== leader) throw new Error('The fleet did not apply the Leader change. Check its version.');
      if (robot.agent) store.getState().showToast('Role change applies from the next prompt', 'ok');
      setConfirm(false);
    } catch (e) { store.getState().showToast(e as Error); }
    finally { setBusy(false); }
  };
  return <div className="leader-controls">
    {confirm && !settings.agreed ? <>
      <Agreement settings={settings} />
      <div className="leader-row">
        <button className="btn sm pri" disabled={busy} {...buttonTry(refuse)} onClick={change}>Agree and enable Leader</button>
        <button className="btn sm" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
      </div>
    </> : <div className="leader-pick">
      <button className="btn sm" aria-label="Leader" aria-pressed={!!robot.leader} disabled={busy} {...buttonTry(refuse)} onClick={change}><Crown />Leader</button>
      <LeaderOptions />
    </div>}
    {robot.agentProfile === 'island-leader' && <div className="modal-sub">This legacy profile stays separate. Only the crown enables the Leader role.</div>}
  </div>;
}

/** Fleet settings live beside profiles. Saving them never grants the one-time agreement. */
export function LeaderOptions() {
  const [open, setOpen] = useState(false);
  const settings = useLeadership();
  return <div className="leader-options">
    <button className="btn sm ghost" aria-label="Leader settings" aria-expanded={open} onClick={() => setOpen(!open)}>Leader settings</button>
    {open && <Editor initial={settings} close={() => setOpen(false)} />}
  </div>;
}

function Editor({ initial, close }: { initial: LeaderSettings; close(): void }) {
  // Save only fields edited here. A concurrent change elsewhere in the fleet should survive.
  const [changes, setChanges] = useState<Partial<Omit<LeaderSettings, 'agreed'>>>({});
  const draft = { ...initial, ...changes };
  const [busy, setBusy] = useState(false);
  const { builtin, personal, subleaders, cap } = draft;
  const valid = Number.isInteger(cap) && cap >= 1 && cap <= LEADER_CAP_MAX;
  const save = async () => {
    setBusy(true);
    try {
      await deps().api.call('robot.leadership.set', changes);
      app.store.getState().showToast('Leader settings saved for this fleet', 'ok');
      close();
    } catch (e) { app.store.getState().showToast(e as Error); }
    finally { setBusy(false); }
  };
  return <fieldset className="leader-editor" disabled={busy}>
    <div className="modal-sub">Applies to all leaders in this fleet from their next prompt.</div>
    <label><input type="checkbox" checked={builtin} onChange={(e) => setChanges({ ...changes, builtin: e.target.checked })} />Use built-in instructions</label>
    {!builtin && !personal.trim() && <div className="modal-sub">Without personal instructions, leaders will only get the delegation limits and general guidance.</div>}
    <label><input type="checkbox" checked={subleaders} onChange={(e) => setChanges({ ...changes, subleaders: e.target.checked })} />Let leaders start other leaders</label>
    <label>Delegated robots per island
      <input className="fld" type="number" min={1} max={LEADER_CAP_MAX} value={cap || ''} aria-invalid={!valid}
        onChange={(e) => setChanges({ ...changes, cap: Number(e.target.value) })} />
    </label>
    <div className="modal-sub">{valid ? 'All leaders share this limit. Robots you start yourself and archived robots don’t count.' : `Enter a whole number from 1 to ${LEADER_CAP_MAX}.`}</div>
    <label className="leader-text">Personal instructions
      <textarea className="fld" rows={5} maxLength={INSTRUCTIONS_MAX} placeholder="Which models to use, when to ask you…" value={personal}
        onChange={(e) => setChanges({ ...changes, personal: e.target.value })} />
    </label>
    <div className="modal-sub">Kept through updates · {personal.length}/{INSTRUCTIONS_MAX}</div>
    {valid && <Preview settings={draft} />}
    <div className="leader-row">
      <button className="btn pri sm" disabled={!valid || !Object.keys(changes).length} onClick={save}>Save changes</button>
      <button className="btn sm" onClick={close}>Cancel</button>
    </div>
  </fieldset>;
}
