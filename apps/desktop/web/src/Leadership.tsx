import { useEffect, useRef, useState } from 'react';
import { INSTRUCTIONS_MAX, LEADER_CAP_MAX, leaderLines, leadershipOf, type LeaderSettings, type Robot } from '@svall/protocol';
import { saveLeaderInstructions } from './actions.js';
import { app, deps } from './boot.js';
import { FollowTextarea } from './Field.js';
import { buttonTry } from './frozen.js';
import { useApp } from './hooks.js';
import { Group, Info } from './Info.js';

const ROLE_HINT = 'Let this robot start, archive and delete its own workers. Edit instructions in Settings → Leaders.';

// On an existing robot, the role and its agent profile can be changed independently.
export function LeaderPick({ robot, refuse }: { robot: Robot; refuse?: () => void }) {
  const [busy, setBusy] = useState(false);
  const change = async () => {
    const leader = !robot.leader;
    setBusy(true);
    const { api, store } = deps();
    try {
      const result = await api.call('robot.update', { id: robot.id, leader });
      if (!!result.leader !== leader) throw new Error('The fleet did not apply the Leader change. Check its version.');
      if (robot.agent) store.getState().showToast('Role change applies from the next prompt', 'ok');
    } catch (e) { store.getState().showToast(e as Error); }
    finally { setBusy(false); }
  };
  return <>
    <div className="row leader-pick">
      <span>Leader</span>
      <button type="button" className="set-switch" role="switch" aria-label="Leader" aria-checked={!!robot.leader}
        aria-description={ROLE_HINT} data-tip={ROLE_HINT}
        disabled={busy} {...buttonTry(refuse)} onClick={change}>{robot.leader ? 'on' : 'off'}</button>
    </div>
    {robot.agentProfile === 'island-leader' && <div className="set-note">The island-leader profile is separate from the Leader switch.</div>}
  </>;
}

// Each control saves just its own field, so concurrent edits elsewhere in the fleet survive.
async function save(changes: Partial<Pick<LeaderSettings, 'cap' | 'builtin' | 'subleaders'>>) {
  try { await deps().api.call('robot.leadership.set', changes); }
  catch (e) { app.store.getState().showToast(e as Error); }
}

function LeaderSwitch({ label, name, on }: { label: string; name: 'builtin' | 'subleaders'; on: boolean }) {
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    await save({ [name]: !on });
    setBusy(false);
  };
  return <div className="row">
    <span>{label}</span>
    <b><button className="set-switch" role="switch" aria-label={label} aria-checked={on} disabled={busy} onClick={flip}>{on ? 'on' : 'off'}</button></b>
  </div>;
}

export function LeaderOptions() {
  const settings = leadershipOf({ leadership: useApp((s) => s.fleet.leadership) });
  const { builtin, personal, subleaders, cap } = settings;
  // Match the preview to the field, including a local edit awaiting a retry.
  const [draft, setDraft] = useState(personal);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setDraft(personal); }, [personal]);
  const saveText = async (value: string) => {
    const keep = await saveLeaderInstructions(deps(), value);
    if (!keep && !focused.current) setDraft((text) => text === value ? personal : text);
    return keep;
  };
  return <>
    <Group name="Leader instructions">
      <div className="set-note">All leaders in this fleet use these instructions on their next prompt.</div>
      <LeaderSwitch name="builtin" label="Use built-in instructions" on={builtin} />
      <label className="leader-text">
        <span>Personal instructions</span>
        <FollowTextarea className="fld" rows={5} maxLength={INSTRUCTIONS_MAX} placeholder="Which models to use, when to ask you…"
          value={personal} onInput={(e) => setDraft(e.currentTarget.value)} onFocusCapture={() => { focused.current = true; }}
          onBlurCapture={() => { focused.current = false; }} onSave={saveText} />
      </label>
      {draft.length >= INSTRUCTIONS_MAX * 0.9 && <div className="set-note tnum">{draft.length}/{INSTRUCTIONS_MAX} characters</div>}
      {!builtin && !draft.trim() && <div className="set-note">Leaders will only get delegation limits and general guidance.</div>}
      <details className="leader-preview">
        <summary>Preview leader instructions</summary>
        <pre>{leaderLines({ ...settings, personal: draft }).join('\n')}</pre>
      </details>
    </Group>
    <Group name="Delegation">
      <div className="row">
        <span>Delegated robots per island<Info id="leader-cap">All leaders and their workers share this limit. Archived robots and robots you start yourself don’t count.</Info></span>
        <b><select className="fld inline" aria-label="Delegated robots per island" value={cap} onChange={(e) => save({ cap: Number(e.target.value) })}>
          {Array.from({ length: LEADER_CAP_MAX }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
        </select></b>
      </div>
      <LeaderSwitch name="subleaders" label="Let leaders start other leaders" on={subleaders} />
      <div className="set-note">Workers can use your agent quota. Merges, releases and deployments still need your approval.</div>
    </Group>
  </>;
}
