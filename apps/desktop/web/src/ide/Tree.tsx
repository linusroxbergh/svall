import type { FsEntry } from '@svall/protocol';
import { useEffect, useState } from 'react';
import { app } from '../boot.js';
import { useApp } from '../hooks.js';
import { Caret } from '../icons.js';
import { childOf } from './where.js';

type Props = { id: string; root: string; dir: string; depth: number; tick: number; onOpen(path: string): void; onMenu?(e: React.MouseEvent, path: string): void };
// one array for every robot with nothing open: a selector must answer the same thing twice
const NONE: string[] = [];

/** One folder's rows; a folder row holds its own Tree once expanded. */
export function Tree({ id, root, dir, depth, tick, onOpen, onMenu }: Props) {
  const expanded = useApp((s) => s.ide[id]?.expanded ?? NONE);
  const active = useApp((s) => s.ide[id]?.active);
  const [entries, setEntries] = useState<FsEntry[]>();
  const [error, setError] = useState<string>();

  // tick moves on every repo.changed, so an open folder shows a file the agent just made
  useEffect(() => {
    let live = true;
    app.api().call('fs.list', { id, path: dir })
      .then((r) => { if (live) { setEntries(r.entries); setError(undefined); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [id, dir, tick]);

  if (error) return <div className="tree-err" style={{ paddingLeft: 8 + depth * 14 }}>{error}</div>;
  if (!entries) return null;
  return (
    <>
      {entries.map((e) => {
        const path = childOf(dir, e.name, root);
        const open = e.kind === 'dir' && expanded.includes(path);
        return (
          <div key={path}>
            <button className="tree-row list-row sm" data-testid={`tree-${path}`} data-kind={e.kind} data-open={open} aria-expanded={e.kind === 'dir' ? open : undefined} data-active={path === active} data-ignored={e.ignored}
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={() => (e.kind === 'dir' ? app.store.getState().toggleFolder(id, path) : onOpen(path))}
              onContextMenu={onMenu && ((ev) => onMenu(ev, path))}>
              <span className="tree-caret">{e.kind === 'dir' && <Caret dir={open ? 'down' : 'right'} />}</span>
              <span className="tree-name">{e.name}</span>
              {path === '' && <span className="tree-robot" data-tip="The robot's folder" />}
            </button>
            {open && <Tree id={id} root={root} dir={path} depth={depth + 1} tick={tick} onOpen={onOpen} onMenu={onMenu} />}
          </div>
        );
      })}
    </>
  );
}
