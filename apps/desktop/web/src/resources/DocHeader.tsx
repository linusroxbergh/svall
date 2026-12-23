import { frontmatter, withDescription } from '@svall/protocol';
import { useEffect, useRef, useState } from 'react';
import { app } from '../boot.js';
import { changes, editBuffer, focusBuffer, getBuffer, select, subscribeBuffer } from '../ide/buffers.js';
import { useApp } from '../hooks.js';
import { fileLocked } from '../store/ide.js';
import { bodyStart } from './docEditor.js';

/** A doc's description, the line its agent decides by, written into the frontmatter as it is typed. */
export function DocHeader({ id, path, focus, profile = false }: { id: string; path: string; focus: boolean; profile?: boolean }) {
  const [text, setText] = useState(() => getBuffer(id, path)?.state.doc.toString() ?? '');
  useEffect(() => subscribeBuffer(id, path, setText), [id, path]);
  const locked = useApp((s) => fileLocked(s, id, path));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) input.current?.focus(); }, [id, path, focus]);
  const set = (value: string) => {
    if (fileLocked(app.store.getState(), id, path)) return;
    const was = getBuffer(id, path)?.state.doc.toString();
    if (was === undefined) return;
    const dirty = editBuffer(id, path, { changes: changes(was, withDescription(was, value)) });
    app.store.getState().markFile(id, path, { dirty });
  };
  const toBody = () => {
    const b = getBuffer(id, path);
    if (b) select(id, path, bodyStart(b.state));
    focusBuffer(id, path);
  };
  return (
    <label className="res-desc">
      <span>{profile ? 'What is this role for?' : 'When should the agent read this?'}</span>
      <input ref={input} className="fld" data-testid="resources-doc-description" placeholder={profile ? 'e.g. reviews finished work before it merges' : 'e.g. before touching the billing code'}
        readOnly={locked} value={frontmatter(text).description ?? ''} onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); toBody(); } }} />
    </label>
  );
}
