import { useState } from 'react';
import type { ResourceSource } from '@svall/protocol';
import { app, deps } from '../boot.js';
import { revealFile } from '../bridge.js';
import { useApp } from '../hooks.js';
import { Caret, Reload } from '../icons.js';
import { saveFile } from '../ide/files.js';
import { TerminalThere } from '../OnMachine.js';
import { rootAway, rootMachine } from '../placement.js';
import { chainOf, entityOf, isDoc, shelfSource, tierOf, type Chip } from './model.js';

const NONE: string[] = [];

// a chip that stands for several repositories opens into one chip each
function ChainChip({ chip, sources, on }: { chip: Chip; sources: ResourceSource[]; on: boolean }) {
  const [open, setOpen] = useState(false);
  const t = tierOf(chip.tier);
  const go = (rootId: string) => app.store.getState().setResourcesFilter({ where: rootId });
  const many = chip.rootIds.length > 1;
  return (
    <>
      <button className="pill xs res-chip" data-testid={`resources-chip-${chip.tier}`} aria-pressed={on} aria-expanded={many ? open : undefined}
        onClick={() => (many ? setOpen(!open) : go(chip.rootIds[0]))}>
        <i>{t.glyph}</i>{chip.label}
      </button>
      {many && open && chip.rootIds.map((id) => (
        <button key={id} className="pill xs res-chip" data-testid={`resources-chip-repo-${id}`} onClick={() => go(id)}>
          <i>{t.glyph}</i>{sources.find((s) => s.rootId === id)?.name}
        </button>
      ))}
    </>
  );
}

/** What the picked source's robot or island reads, in order: a row of chips over the open file, scrolled across when narrow. */
export function Chain() {
  const sources = useApp((s) => s.resources);
  const fleet = useApp((s) => s.fleet);
  const resourcesWhere = useApp((s) => s.resourcesWhere);
  const selected = shelfSource({ resources: sources, resourcesWhere, fleet });
  const chain = selected && chainOf(sources, fleet, selected);
  if (!chain) return null;
  return (
    <div className="res-chain" data-testid="resources-chain">
      <span className="res-chain-h">{chain.heading}</span>
      {chain.chips.map((c) => <ChainChip key={c.tier} chip={c} sources={sources} on={c.rootIds.includes(selected.rootId)} />)}
    </div>
  );
}

export function Foot({ onRefresh, children }: { onRefresh(): void; children?: React.ReactNode }) {
  const sources = useApp((s) => s.resources);
  const fleet = useApp((s) => s.fleet);
  const shown = useApp((s) => s.resourcesShown);
  const via = useApp((s) => s.via);
  const shell = useApp((s) => s.shell);
  const field = useApp((s) => (s.resourcesField && entityOf(s, s.resourcesField) ? s.resourcesField : undefined));
  const dirty = useApp((s) => (shown ? s.ide[shown.rootId]?.dirty ?? NONE : NONE));
  const conflict = useApp((s) => (shown ? s.ide[shown.rootId]?.conflict ?? NONE : NONE));
  const failed = useApp((s) => (shown ? s.ide[shown.rootId]?.failed ?? NONE : NONE));
  const root = sources.find((s) => s.rootId === shown?.rootId)?.root ?? shown?.rootId.slice(2);
  const file = shown && !field ? `${root}/${shown.path}` : undefined;
  // a file on another machine's disk is where Finder cannot reach
  const away = shown && rootAway(fleet, shown.rootId, { via, shell });
  const doc = shown !== undefined && !field && isDoc(sources, shown.rootId, shown.path);
  const unsaved = shown !== undefined && dirty.includes(shown.path);
  // a conflict waits for Reload or Overwrite, and a failed write for the next edit or ⌘S, so neither doc is being saved
  const stuck = shown !== undefined && (conflict.includes(shown.path) || failed.includes(shown.path));
  return (
    <footer className="res-foot">
      {/* the path is clipped at its head, which asks for an RTL box; bdi keeps the text itself left to right */}
      <span className="res-path" data-testid="resources-editor-path">{field ? 'saved when you leave the field' : <bdi>{file ?? ''}</bdi>}</span>
      {file && doc && <span className="res-save-word" data-testid="resources-save-state">{!unsaved ? 'saved' : stuck ? 'not saved' : 'saving…'}</span>}
      {file && !doc && unsaved && <button className="btn sm pri" data-testid="resources-save" data-tip="⌘S" onClick={() => { void saveFile(deps(), shown.rootId, shown.path); }}>Save</button>}
      {file && !away && <button className="res-link" onClick={() => revealFile(app.bridge, file, rootMachine(shown!.rootId, { via, shell }))}>Show in Finder <Caret dir="right" /></button>}
      {file && away && <span className="res-away" data-testid="resources-on">on {away}<TerminalThere name={away} dir={root!} className="res-link" testid="resources-terminal-there" label="Open terminal" /></span>}
      <button className="res-link" data-testid="resources-refresh" data-tip="Reload from disk" onClick={onRefresh}><Reload size="xs" />Refresh</button>
      {children}
    </footer>
  );
}
