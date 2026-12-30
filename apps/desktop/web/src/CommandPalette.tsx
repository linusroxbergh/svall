import { useEffect, useId, useRef, useState } from 'react';
import { app, deps } from './boot.js';
import { useModal } from './Dialog.js';
import { AS_TYPED } from './Field.js';
import { dialogKeys, useApp } from './hooks.js';
import { dispatchKey, openFleetPicker, type KeyDeps } from './keyboard.js';
import { ACTIONS, actionIds, keyLabel, type Bindings } from './keys.js';
import { fleetActions, islandActions, newIslandEntry, robotActions } from './menus.js';
import type { MenuEntry } from './store/ui.js';

type Command = { label: string; key?: string; run: () => void };

// the browser comes up with the socket, and only the first-link command needs it
const keyDeps = (): KeyDeps => { const d = deps(); try { return { ...d, browser: app.browser() }; } catch { return d; } };

// the selection's own menu, each entry under its kind's name and a submenu's entries under theirs; what cannot run now is left out
const scoped = (prefix: string, items: MenuEntry[]): Command[] =>
  items.flatMap((it) => (it.items ? scoped(`${prefix}${it.title} › `, it.items) : it.run ? [{ label: `${prefix}${it.title}`, run: it.run }] : []));

const selection = (): Command[] => {
  const s = app.store.getState();
  if (s.selectedId) return scoped('Robot: ', robotActions(s.selectedId));
  return s.selectedIslandId ? scoped('Island: ', islandActions(s.selectedIslandId)) : [];
};

// the fleet's commands that an action above already reaches with its key
const KEYED = new Set(['arrange', 'mission', 'fleets']);

// what the selection offers, every action the keys reach, then the menu's commands that have none; Quit stays with the shell
const commandsOf = (b: Bindings): Command[] => [
  ...selection(),
  ...actionIds().filter((id) => id !== 'palette' && id !== 'quit').map((id) => ({
    label: ACTIONS[id].label,
    key: keyLabel(id, b),
    run: () => void dispatchKey(ACTIONS[id].action, keyDeps()).catch((e: Error) => app.store.getState().showToast(e)),
  })),
  ...fleetActions().filter((e) => !KEYED.has(e.key!)).map((e) => ({ label: e.title, run: e.run! })),
  { label: 'New fleet', run: () => openFleetPicker(app.store, 'new') },
  { label: 'Leader settings', run: () => app.store.getState().toggleSettings(true, 'leaders') },
  { label: 'Keyboard shortcuts', run: () => app.store.getState().toggleSettings(true, 'keyboard') },
  { label: 'Send feedback', run: () => app.store.getState().toggleFeedback(true) },
  { label: newIslandEntry.title, run: newIslandEntry.run! },
  { label: 'Reload window', run: () => window.location.reload() },
];

// each word typed has to be in the label, in any order
const matching = (list: Command[], query: string): Command[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((c) => words.every((w) => c.label.toLowerCase().includes(w)));
};

export function CommandPalette() {
  const open = useApp((s) => s.palette);
  // each opening starts with an empty field
  return open ? <Palette /> : null;
}

function Palette() {
  const bindings = useApp((s) => s.settings.bindings);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  useModal(panel);
  const list = matching(commandsOf(bindings), query);
  const rows = useRef<HTMLDivElement>(null);
  useEffect(() => { rows.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [active]);

  const close = () => app.store.getState().setPalette(false);
  // the palette is gone before the command runs, so a dialog the command opens is the only one up
  const run = (c?: Command) => { if (!c) return; close(); c.run(); };
  const move = (step: number) => setActive((a) => (list.length ? (a + step + list.length) % list.length : 0));

  return (
    <div className="modal-back palette-back" data-testid="palette" onPointerDown={close}>
      <div ref={panel} className="modal dialog palette" role="dialog" aria-modal="true" aria-label="Command palette" onPointerDown={(e) => e.stopPropagation()} onKeyDown={dialogKeys(close)}>
        <input className="fld" placeholder="Type a command" aria-label="Command" autoFocus value={query} data-testid="palette-query" {...AS_TYPED}
          role="combobox" aria-expanded="true" aria-controls={`${id}-rows`} aria-activedescendant={list[active] ? `${id}-${active}` : undefined}
          onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          onKeyDown={(e) => {
            const act = { ArrowDown: () => move(1), ArrowUp: () => move(-1), Enter: () => run(list[active]), Escape: close }[e.key];
            if (!act) return;
            // the page's own Enter and Escape would open or close what lies under the palette
            e.preventDefault();
            e.stopPropagation();
            act();
          }} />
        <div className="palette-rows" ref={rows} role="listbox" aria-label="Commands" id={`${id}-rows`} tabIndex={-1}>
          {list.map((c, i) => (
            <button key={c.label} id={`${id}-${i}`} className="palette-row menu-item wide" role="option" aria-selected={i === active} data-active={i === active} data-testid="palette-row"
              tabIndex={-1} onMouseMove={() => setActive(i)} onClick={() => run(c)}>
              <span className="palette-label">{c.label}</span>
              {c.key && <kbd className="palette-key">{c.key}</kbd>}
            </button>
          ))}
          {list.length === 0 && <div className="modal-note" data-testid="palette-none">No command matches.</div>}
        </div>
      </div>
    </div>
  );
}
