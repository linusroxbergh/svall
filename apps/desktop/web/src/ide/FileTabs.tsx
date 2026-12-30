import { useState } from 'react';
import { app, deps } from '../boot.js';
import { DocTab, DocTabs } from '../DocTabs.js';
import { useApp } from '../hooks.js';
import { Close } from '../icons.js';
import { basename } from '../paths.js';
import { readsOn } from '../placement.js';
import { closeFile, revealPath } from './files.js';

export function FileTabs({ id, strip }: { id: string; strip: string }) {
  const ide = useApp((s) => s.ide[id]);
  const away = useApp((s) => readsOn(s.fleet, id, s.via));
  const [closing, setClosing] = useState<string>();
  if (!ide || ide.open.length === 0) return null;
  const close = (path: string) => { closeFile(app, id, path); setClosing(undefined); };
  return (
    <div className="ftabs" data-testid="file-tabs">
      <DocTabs label="Files">
        {ide.open.map((path) => (
          <DocTab key={path} base={strip} tabKey={path} name={basename(path)} active={path === ide.active} dirty={ide.dirty.includes(path)} tip={path} testid={`file-tab-${path}`}
            onPick={() => app.store.getState().activateFile(id, path)} onClose={() => (ide.dirty.includes(path) ? setClosing(path) : close(path))}>
            {ide.dirty.includes(path) && <span className="dtab-dot" role="img" aria-label="Unsaved" />}
            <button className="ib bar" data-testid={`file-close-${path}`} aria-label={`Close ${basename(path)}`} tabIndex={-1}
              onClick={(e) => { e.stopPropagation(); if (ide.dirty.includes(path)) setClosing(path); else close(path); }}><Close size="xs" /></button>
          </DocTab>
        ))}
      </DocTabs>
      {ide.active && !away && <button className="btn ghost ftab-finder" data-testid="files-finder" data-tip={`Reveal ${ide.active} in Finder`}
        onClick={() => revealPath(deps(), id, ide.active!)}>Show in Finder</button>}
      {closing && (
        <div className="ftab-ask" data-testid="discard-ask">
          Discard changes to {basename(closing)}?
          <button className="btn sm dan" data-testid="discard-yes" onClick={() => close(closing)}>Discard</button>
          <button className="btn sm" data-testid="discard-no" onClick={() => setClosing(undefined)}>Keep</button>
        </div>
      )}
    </div>
  );
}
