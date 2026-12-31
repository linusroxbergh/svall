import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { app, deps } from '../boot.js';
import { panelOf } from '../DocTabs.js';
import { useApp } from '../hooks.js';
import { FILES_TREE_RANGE } from '../store/index.js';
import { Caret, Return } from '../icons.js';
import { fileMenu } from '../menus.js';
import { accountHome, basename } from '../paths.js';
import { useGripValue, useWidthGrip } from '../widthGrip.js';
import { Editor } from './Editor.js';
import { checkDisk, openFile } from './files.js';
import { FileTabs } from './FileTabs.js';
import { Tree } from './Tree.js';
import { absOf, parent, placeOf, rootOf } from './where.js';

/** The width follows the pointer and is written to storage only on release; the Files tree and the Changes list share it. */
export function TreeGrip({ testid, label }: { testid: string; label: string }) {
  const grip = useWidthGrip(
    // a narrow area draws the tree below its stored width, so a drag starts from what is on screen
    (el) => el.previousElementSibling!.getBoundingClientRect().width,
    (from, dx) => app.store.getState().setFilesTreeWidth(from + dx, false),
    () => { const { filesTree, setFilesTreeWidth } = app.store.getState(); if (filesTree.width !== undefined) setFilesTreeWidth(filesTree.width); });
  useApp((s) => s.filesTree.width);
  const value = useGripValue((g) => ({ now: g.previousElementSibling!.getBoundingClientRect().width, ...FILES_TREE_RANGE }));
  return <i className="width-grip" data-testid={testid} role="separator" tabIndex={0} {...value} aria-orientation="vertical" aria-label={label} data-tip="Drag to resize" {...grip} />;
}

/** The folders from the home folder, or the disk's top, down to the tree's top; each takes the tree up to it. */
function Crumbs({ id, root, top }: { id: string; root: string; top: string }) {
  const nav = useRef<HTMLElement>(null);
  const home = accountHome(root);
  const chain: string[] = [];
  for (let d = absOf(top, root); ; d = parent(d)) { chain.unshift(d); if (d === home || d === '/') break; }
  // a long chain keeps its end, the folder the tree shows, in view, and fades out where folders lie past its start
  const fade = () => { if (nav.current) nav.current.dataset.cut = String(nav.current.scrollLeft > 0); };
  useLayoutEffect(() => { if (nav.current) { nav.current.scrollLeft = nav.current.scrollWidth; fade(); } }, [root, top]);
  const go = (d: string) => app.store.getState().setTop(id, placeOf(d, root));
  return (
    <div className="ide-where">
      <nav className="ide-root ide-crumbs" ref={nav} aria-label="Folder" onScroll={fade}>
        {chain.map((d, i) => (
          <Fragment key={d}>
            {i > 0 && <span className="ide-sep"><Caret dir="right" /></span>}
            <button className="ide-crumb" data-testid={`crumb-${d}`} data-tip={d} aria-current={i === chain.length - 1 || undefined} onClick={() => go(d)}>
              {d === home ? '~' : basename(d) || '/'}
            </button>
          </Fragment>
        ))}
      </nav>
      {top !== '' && <button className="ide-back" data-testid="files-back" data-tip="Back to the robot's folder" onClick={() => go(root)}><Return size="xs" /><span>{basename(root)}</span></button>}
    </div>
  );
}

export function FilesArea({ id }: { id: string }) {
  const active = useApp((s) => s.ide[id]?.active);
  const tree = useApp((s) => s.filesTree);
  const root = useApp((s) => { const c = s.fleet.robots[id]; return c ? rootOf(c) : ''; });
  const top = useApp((s) => s.ide[id]?.top ?? '');
  const [tick, setTick] = useState(0);
  const strip = useId();

  // the root is watched while the tab shows; a change refreshes the open folders and checks the open files.
  // nobody watched while the tab was away, so the open files are checked on arrival too
  useEffect(() => {
    const w = app.repoWatch();
    const stop = w.watch(id);
    const check = () => { void checkDisk(deps(), id); };
    const off = w.on(id, () => { setTick((t) => t + 1); check(); });
    check();
    return () => { off(); stop(); };
  }, [id]);

  const open = (path: string) => { void openFile(deps(), id, path); };

  return (
    <div className="ide ide-files" data-testid="files" style={tree.width === undefined ? undefined : { '--tree-w': `${tree.width}px` } as React.CSSProperties}>
      {tree.open && (
        <div className="ide-side" data-testid="files-tree">
          <Crumbs id={id} root={root} top={top} />
          <Tree key={top} id={id} root={root} dir={top} depth={0} tick={tick} onOpen={open} onMenu={(e, path) => fileMenu(e, id, path)} />
        </div>
      )}
      {tree.open && <TreeGrip testid="files-tree-drag" label="Resize the files" />}
      {tree.open
        ? <button className="ide-hide" data-testid="files-tree-hide" data-tip="Hide the files" aria-label="Hide the files" onClick={() => app.store.getState().toggleFilesTree(false)}><Caret dir="left" /></button>
        : <button className="ide-show" data-testid="files-tree-show" data-tip="Show the files" aria-label="Show the files" onClick={() => app.store.getState().toggleFilesTree(true)}><Caret dir="right" /></button>}
      <div className="ide-main">
        <FileTabs id={id} strip={strip} />
        {active ? <Editor key={`${id}:${active}`} id={id} path={active} panel={panelOf(strip, active)} /> : <div className="ide-empty">Pick a file</div>}
      </div>
    </div>
  );
}
