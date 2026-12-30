import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Banner } from '../Banner.js';
import { app, deps } from '../boot.js';
import { Glide } from '../Glide.js';
import { useApp } from '../hooks.js';
import { readsOn } from '../placement.js';
import { getBuffer, mountView, subscribeBuffer, unmountView } from './buffers.js';
import { overwriteFile, reloadFile } from './files.js';

const MarkdownPreview = lazy(() => import('./MarkdownPreview.js').then((m) => ({ default: m.MarkdownPreview })));

/** takes: asked as the view mounts, whether it should take the keyboard. A pane whose rail is being
 *  walked with the keys says no, so the walk goes on; everything else lets the file have them. */
export function Editor({ id, path, takes, panel }: { id: string; path: string; takes?: () => boolean; panel?: object }) {
  const host = useRef<HTMLDivElement>(null);
  const conflict = useApp((s) => s.ide[id]?.conflict.includes(path) ?? false);
  const markdown = /\.(md|markdown)$/i.test(path);
  const [preview, setPreview] = useState(false);
  const [text, setText] = useState(() => getBuffer(id, path)?.state.doc.toString() ?? '');
  const asked = useApp((s) => s.previewAsk?.id === id && s.previewAsk.path === path);
  // a worker's file is edited in the robot's terminal there
  const on = useApp((s) => readsOn(s.fleet, id, s.via));
  const cue = on && <span className="editor-far" data-testid="editor-read-only">read-only · on {on}</span>;
  const showPreview = () => { setText(getBuffer(id, path)?.state.doc.toString() ?? ''); setPreview(true); };

  useEffect(() => markdown ? subscribeBuffer(id, path, setText) : undefined, [id, path, markdown]);

  useEffect(() => {
    if (!asked) return;
    app.store.getState().askPreview(undefined);
    if (markdown) showPreview();
  }, [asked]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    if (preview) return;
    const view = mountView(id, path, el, (dirty) => app.store.getState().markFile(id, path, { dirty }));
    if (takes?.() ?? true) view.focus();
    return () => unmountView(id, path);
  }, [id, path, preview]);

  return (
    <div className="editor" data-testid="editor" data-path={path} {...panel}>
      {markdown && <div className="editor-mode">
        <span className="seg" role="group" aria-label="Markdown view">
          <Glide at={preview ? 'preview' : 'text'} />
          <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>Text</button>
          <button type="button" aria-pressed={preview} onClick={showPreview}>Preview</button>
        </span>
        {cue}
      </div>}
      {!markdown && cue && <div className="editor-mode">{cue}</div>}
      {conflict && (
        <Banner tone="warn" testid="conflict-banner">
          <span><b>{path} changed on disk.</b> <span className="banner-sub">Reload discards your edits; Overwrite replaces the version on disk.</span></span>
          {/* taking what is on disk loses nothing written there, so it is the one primary; Overwrite discards it */}
          <button className="btn sm pri" data-testid="conflict-reload" onClick={() => { void reloadFile(deps(), id, path); }}>Reload</button>
          <button className="btn sm" data-testid="conflict-overwrite" onClick={() => { void overwriteFile(deps(), id, path); }}>Overwrite</button>
        </Banner>
      )}
      {preview && markdown && <Suspense fallback={<div className="ide-empty">Loading preview…</div>}><MarkdownPreview id={id} path={path} text={text} /></Suspense>}
      <div ref={host} className="editor-host" style={preview ? { display: 'none' } : undefined} />
    </div>
  );
}
