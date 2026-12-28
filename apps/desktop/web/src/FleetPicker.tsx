import { useEffect, useRef, useState } from 'react';
import { fleetNameProblem, type FleetEntry } from '@svall/protocol';
import { listFleets } from './actions.js';
import { app, deps } from './boot.js';
import { shim } from './bridge.js';
import { CloseX } from './CloseX.js';
import { AS_TYPED } from './Field.js';
import { dialogKeys, useApp } from './hooks.js';
import { directoryName } from './selectors.js';

// the fleets on this Mac: one opens beside this window, or on a bare launch in its place; File's New Fleet… asks only for a name
export function FleetPicker() {
  const mode = useApp((s) => s.fleetPicker);
  // each opening starts fresh
  return mode ? <Picker key={mode} mode={mode} /> : null;
}

function Picker({ mode }: { mode: 'bare' | 'menu' | 'new' }) {
  const online = useApp((s) => s.status === 'online');
  // a pick still running when the picker closes opens nothing
  const shown = useRef(true);
  const [fleets, setFleets] = useState<FleetEntry[]>();
  const [listError, setListError] = useState<string>();
  // the home being started, or new for the fleet being made
  const [busy, setBusy] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [name, setName] = useState('');

  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
  const load = () => { listFleets(deps()).then((f) => { setFleets(f); setListError(undefined); }, (e: Error) => setListError(e.message)); };
  useEffect(() => { if (online) load(); }, [online]);
  // offline there is no row or field to hold the focus, so the dialog takes it and hears Esc
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!panel.current?.contains(document.activeElement)) panel.current?.focus(); }, [online]);

  const close = () => app.store.getState().setFleetPicker(undefined);
  const problem = name ? fleetNameProblem(name, (fleets ?? []).flatMap((f) => [f.name, directoryName(f.home)])) : undefined;

  // the page asks for the window; on a bare launch this instance then leaves it to that one
  const run = async (key: string, home: () => Promise<string>) => {
    setBusy(key);
    setErrors((x) => ({ ...x, [key]: '' }));
    try {
      const target = await home();
      if (!shown.current) return;
      app.bridge.send({ type: 'openFleet', home: target, quit: mode === 'bare' });
      if (mode !== 'bare') close();
    } catch (e) {
      setErrors((x) => ({ ...x, [key]: (e as Error).message }));
      // a fleet made but slow to answer is a row to start from, not a name to make again
      load();
    } finally {
      setBusy(undefined);
    }
  };
  const open = (f: FleetEntry) => {
    if (f.current) return close();
    void run(f.home, () => app.api().call('fleets.start', { home: f.home }).then((r) => r.home));
  };
  const create = () => {
    if (!name || problem || busy) return;
    void run('new', async () => {
      const { home } = await app.api().call('fleets.create', { name });
      app.store.getState().setMultipleFleets(true);
      return home;
    });
  };

  return (
    <div className="modal-back" data-testid="fleet-picker" onPointerDown={close}>
      <div className="modal dialog" ref={panel} tabIndex={-1} onPointerDown={(e) => e.stopPropagation()} onKeyDown={dialogKeys(close)}>
        <div className="kicker">{mode === 'new' ? 'New fleet' : 'Fleets'}<CloseX onClose={close} testid="fleet-picker-close" /></div>
        {!online && <div className="modal-note" data-testid="fleet-picker-offline">Svall's background service is not connected, so fleets can't be listed or made.</div>}
        {listError && <div className="fleet-error">{listError}</div>}
        {(mode !== 'new' || errors.new) && <div className="fleet-rows">
          {fleets?.map((f) => (
            <div key={f.home}>
              {/* a reflex Enter keeps this window's fleet */}
              <button className="fleet-row menu-item wide" data-testid={`fleet-row-${f.name}`} autoFocus={f.current} disabled={!online || busy !== undefined} onClick={() => open(f)}>
                <span className="fleet-name">{f.name}</span>
                {f.current && <span className="fleet-tag">this window</span>}
                {!f.current && busy === f.home && <span className="fleet-tag">starting…</span>}
                {!f.current && busy !== f.home && f.windowOpen && <span className="fleet-tag">open</span>}
              </button>
              {errors[f.home] && <div className="fleet-error" data-testid={`fleet-error-${f.name}`}>{errors[f.home]}</div>}
            </div>
          ))}
        </div>}
        <div className="fleet-new">
          <input className="fld" placeholder="New fleet" aria-label="New fleet name" value={name} disabled={!online} data-testid="fleet-new-name" autoFocus={mode === 'new'} {...AS_TYPED}
            onChange={(e) => setName(e.target.value.trim())} onKeyDown={(e) => { if (e.key === 'Enter') create(); }} />
          <button className="btn" data-testid="fleet-new-create" disabled={!online || !name || !!problem || busy !== undefined} onClick={create}>
            {busy === 'new' ? 'Creating…' : 'Create'}
          </button>
        </div>
        {problem && <div className="fleet-error" data-testid="fleet-new-problem">{problem}</div>}
        {errors.new && <div className="fleet-error">{errors.new}</div>}
        <div className="modal-note">From a terminal: <code>{shim()} &lt;name&gt;</code></div>
      </div>
    </div>
  );
}
