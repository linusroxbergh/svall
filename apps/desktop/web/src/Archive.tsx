import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AGENT_LABEL, type Archived, type ArchiveMessage, type Result } from '@svall/protocol';
import { app, deps } from './boot.js';
import { copyText } from './bridge.js';
import { Confirm } from './Confirm.js';
import { CloseX } from './CloseX.js';
import { dialogKeys, useApp } from './hooks.js';
import { ArchiveBox, Caret, Copy, Edit, Isles } from './icons.js';
import { deleteArchived } from './keyboard.js';
import { keyTip } from './keys.js';
import { archiveMenu } from './menus.js';
import { machineOf } from './placement.js';
import { figureOf, figureUrl } from './portraits.js';
import { Sidebar } from './Sidebar.js';
import { SideGrip } from './SideGrip.js';

type Page = Result<'robot.archiveRead'>;
const refOf = ({ id, key }: Archived) => ({ id, key });
const error = (e: Error) => app.store.getState().showToast(e);
const date = (at: number, year = false) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(year && { year: 'numeric' }) });
const month = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const portrait = (a: Archived) => <img alt="" src={figureUrl(figureOf(a))} />;

export function Archive() {
  const index = useApp(s => s.fleet.archived);
  const pending = useApp(s => s.deletingArchive);
  const deleting = pending && index?.[pending.id];
  const cancel = () => app.store.getState().setDeletingArchive(undefined);
  useLayoutEffect(() => cancel, []);
  const [query, setQuery] = useState('');
  const [origin, setOrigin] = useState('');
  const [picked, setPicked] = useState<string>();
  // the entry whose summary is being edited stays open whatever the list shows
  const [editing, setEditing] = useState<string>();
  const pick = (id: string) => { setEditing(undefined); setPicked(id); };
  const [results, setResults] = useState<{ query: string; ids: Set<string> }>();
  const list = useRef<HTMLDivElement>(null);
  const all = Object.values(index ?? {}).sort((a, b) => b.at - a.at);
  // Keep an empty island filter visible after deleting its last row.
  const origins = new Set(all.map(a => a.origin.name));
  if (origin) origins.add(origin);
  const rows = all.filter(a => (!origin || origin === a.origin.name) && (!query.trim() || (results?.query === query && results.ids.has(a.id))));
  const active = (editing && all.find(a => a.key === editing)) || rows.find(a => a.id === picked) || rows[0];

  useEffect(() => {
    if (!query.trim()) return;
    let current = true;
    const timer = setTimeout(() => {
      void app.api().call('robot.archiveSearch', { query }).then(ids => { if (current) setResults({ query, ids: new Set(ids) }); },
        (e: Error) => { if (current) { error(e); setResults({ query, ids: new Set() }); } });
    }, 180);
    return () => { current = false; clearTimeout(timer); };
  }, [query, index]);

  useEffect(() => {
    list.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.id]);

  const move = (e: React.KeyboardEvent) => {
    if (!active || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const next = rows[rows.indexOf(active) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) pick(next.id);
  };
  const empty = !all.length ? 'Archive an idle robot from its menu or side card.' : query.trim() && results?.query !== query ? 'Searching…' : 'No matching robots.';
  return <>
    <Sidebar>
      <div className="ar-filter">
        <input type="search" className="fld" aria-label="Search archive" placeholder="Search archive" maxLength={256} value={query}
          onChange={e => setQuery(e.target.value)} onKeyDown={move} />
        <div>
          <select className="fld" aria-label="Original island" value={origin} onChange={e => setOrigin(e.target.value)}>
            <option value="">All islands</option>
            {[...origins].sort().map(name => <option key={name}>{name}</option>)}
          </select>
          <span>{rows.length} {rows.length === 1 ? 'robot' : 'robots'}</span>
        </div>
      </div>
      <div className="sb-list ar-list" ref={list} onKeyDown={move}>
        {rows.map((a, i) => <div key={a.key}>
          {(!i || month(rows[i - 1].at) !== month(a.at)) && <div className="kicker">{month(a.at)}</div>}
          <button className="list-row" aria-pressed={a === active} onClick={() => pick(a.id)} data-testid={`archive-row-${a.id}`}
            onContextMenu={e => archiveMenu(e, () => app.store.getState().setDeletingArchive({ ...refOf(a), focusAct: true }))}>
            {portrait(a)}
            <span className="ar-info"><b>{a.name}</b><span>{a.origin.name}</span></span>
            <span className="ar-at">{date(a.at)}{a.files > 0 && <span>{a.files} {a.files === 1 ? 'file' : 'files'}</span>}</span>
          </button>
        </div>)}
      </div>
    </Sidebar>
    <SideGrip side="sidebar" />
    <div className="ar-main" key={active?.key}>
      {active ? <Reader a={active} query={query.trim()} onEdit={on => setEditing(on ? active.key : undefined)} /> : <div className="ar-empty">{empty}</div>}
    </div>
    {pending && deleting?.key === pending.key && <Confirm id={pending.id} testid="confirm-archive-delete" title="Delete from archive" name={deleting.name} act="Delete" label="Delete robot" danger focusAct={pending.focusAct}
      note="This permanently deletes the saved conversation, its summary and the robot's docs. The robot can no longer be restored. Files in the project stay."
      onCancel={cancel} onConfirm={() => void deleteArchived(deps(), pending)} />}
  </>;
}

function ArchiveActions({ a }: { a: Archived }) {
  const islands = useApp(s => s.fleet.islands);
  const offline = useApp(s => !!a.machine && !s.fleet.machines?.[a.machine]?.reachable);
  const original = islands[a.origin.id];
  const create = !original && !Object.values(islands).some(i => i.name.toLowerCase() === a.origin.name.toLowerCase());
  const [chooser, setChooser] = useState(false);
  const [target, setTarget] = useState(original?.id ?? '');
  const [busy, setBusy] = useState(false);
  const bindings = useApp(s => s.settings.bindings);
  // The Close shortcut follows the visible reader, including filtered and keyboard selections.
  useLayoutEffect(() => {
    if (chooser || busy) return;
    const { setArchiveTarget } = app.store.getState();
    setArchiveTarget(refOf(a));
    return () => setArchiveTarget(undefined);
  }, [a.id, a.key, chooser, busy]);
  const cancel = () => setChooser(false);
  const restore = async (islandId: string) => {
    setBusy(true);
    try {
      const c = await app.api().call('robot.restore', { ...refOf(a), ...(islandId ? { islandId } : { recreate: true }) });
      const state = app.store.getState();
      state.select(c.id);
      state.showToast(`Restored to ${state.fleet.islands[c.islandId]?.name ?? a.origin.name}. Open the terminal to resume.`, 'ok');
    } catch (e) { error(e as Error); setBusy(false); }
  };
  return <>
    <div className="ar-restore">
      <button className="btn pri" disabled={busy || offline} data-testid="archive-restore"
        data-tip={offline ? 'Reconnect the original machine to restore' : 'Stays asleep until you open the terminal'}
        onClick={() => original ? void restore(original.id) : setChooser(true)}>{original ? `Restore to ${original.name}` : 'Restore…'}</button>
      {original && <button className="btn pri" disabled={busy || offline} data-tip="Restore to another island" aria-label="Restore to another island"
        onClick={() => setChooser(true)}><Caret dir="down" /></button>}
    </div>
    <button className="btn dan" data-testid="archive-delete" aria-label="Delete from archive" disabled={busy} data-tip={keyTip('Delete from archive', 'closeRobot', bindings)}
      onClick={() => app.store.getState().setDeletingArchive(refOf(a))}>Delete</button>
    {chooser && <div className="modal-back" onPointerDown={cancel}>
      <div className="modal dialog" role="dialog" aria-label="Restore robot" tabIndex={-1} onPointerDown={e => e.stopPropagation()} onKeyDown={dialogKeys(cancel)}>
        <div className="kicker">Restore robot<CloseX onClose={cancel} testid="archive-restore-close" /></div>
        <div className="modal-name">{a.name}</div>
        {!original && <p className="modal-note">The original island is gone. {create ? 'Create a new island with the same name or choose another island.' : 'Choose an existing island.'}</p>}
        <select autoFocus className="fld" aria-label="Destination island" value={target} onChange={e => setTarget(e.target.value)}>
          {!original && <option value="" disabled={!create}>{create ? `Create “${a.origin.name}”` : 'Choose an island'}</option>}
          {Object.values(islands).map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
        </select>
        <div className="modal-note">The robot keeps its machine and project folder. It stays asleep until you open its terminal.</div>
        <div className="acts">
          <button className="btn pri" disabled={busy || (!target && !create)} onClick={() => void restore(target)}>{!target && create ? 'Create and restore' : 'Restore'}</button>
          <button className="btn" onClick={cancel}>Cancel</button>
        </div>
      </div>
    </div>}
  </>;
}

function Summary({ a, onEdit }: { a: Archived; onEdit(on: boolean): void }) {
  const [draft, setDraft] = useState<string>();
  const edit = (text?: string) => { setDraft(text); onEdit(text !== undefined); };
  const save = async () => {
    if (!draft?.trim()) return;
    try {
      await app.api().call('robot.archiveEdit', { ...refOf(a), summary: draft.trim() });
      edit(undefined);
    } catch (e) { error(e as Error); }
  };
  return <section>
    <div className="ar-line">
      <span className="kicker">Summary</span>
      {a.source === 'scribe' ? 'By Scribe' : a.source === 'manual' ? 'Edited by you' : a.summary ? 'From robot note' : null}
      {draft === undefined && <button className="btn ghost" onClick={() => edit(a.summary)}><Edit />Edit</button>}
    </div>
    {draft === undefined ? <p>{a.summary || 'No summary yet.'}</p> : <>
      <textarea className="fld" aria-label="Archive summary" autoFocus rows={5} maxLength={1200} value={draft}
        onKeyDown={dialogKeys(() => edit(undefined))} onChange={e => edit(e.target.value)} />
      <div className="acts"><button className="btn sm pri" disabled={!draft.trim()} onClick={() => void save()}>Save</button>
        <button className="btn sm" onClick={() => edit(undefined)}>Cancel</button></div>
    </>}
  </section>;
}

function Message({ a, m }: { a: Archived; m: ArchiveMessage }) {
  const at = new Date(m.at);
  return <div className="ar-message">
    <div className="ar-line"><b>{m.role === 'USER' ? 'You' : m.role === 'ROBOT' ? 'Another robot' : a.name}</b>
      {m.second && 'Second terminal · '}{Number.isFinite(+at) && at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</div>
    <p>{m.text}</p>
  </div>;
}

function Reader({ a, query, onEdit }: { a: Archived; query: string; onEdit(on: boolean): void }) {
  const [page, set] = useState<Page>();
  const [failure, fail] = useState<string>();
  const [all, expand] = useState(false);
  const filter = all ? '' : query;
  const params = { ...refOf(a), ...(filter && { query: filter }) };
  const [busy, wait] = useState(false);
  const machine = useApp(s => machineOf(s.fleet, a, s.via));
  const offline = useApp(s => !!a.machine && !s.fleet.machines?.[a.machine]?.reachable);
  useEffect(() => {
    let current = true;
    fail(undefined);
    set(undefined);
    void app.api().call('robot.archiveRead', params).then(p => { if (current) set(p); }, (e: Error) => { if (current) fail(e.message); });
    return () => { current = false; };
  }, [a.key, filter]);
  const older = async () => {
    if (!page?.before) return;
    wait(true);
    try {
      const prev = await app.api().call('robot.archiveRead', { ...params, before: page.before });
      // a search cleared meanwhile has put another page here
      set(now => now === page ? { ...page, before: prev.before, messages: [...prev.messages, ...page.messages] } : now);
    } catch (e) { error(e as Error); } finally { wait(false); }
  };
  return <article className="ar-reader" data-testid="archive-reader">
    <header>
      {portrait(a)}
      <div className="ar-title">
        <div className="kicker"><ArchiveBox size="sm" /> Archived {date(a.at, true)}</div>
        <h1>{a.name}</h1>
        <div className="ar-meta"><Isles />From {a.origin.name} · {AGENT_LABEL[a.kind]} · {machine ?? 'This Mac'}{offline && ' · Offline'}</div>
      </div>
      <div className="ar-actions"><ArchiveActions a={a} /></div>
    </header>
    <Summary a={a} onEdit={onEdit} />
    {!page ? <section>{failure ?? 'Loading conversation…'}</section> : <>
      <section>
        <div className="ar-line"><span className="kicker">{page.matching ? 'Matching messages' : all ? 'Conversation' : 'Last messages'}</span>
          {(page.matching || page.before || page.messages.length > 2 || (all && query)) && <button className="btn ghost" disabled={busy}
            onClick={() => expand(!all)}>{all ? query ? 'Back to results' : 'Show less' : 'Full conversation'}</button>}
        </div>
        {page.partial && <div className="modal-note">Some transcript entries were unavailable when archived.</div>}
        {(all || page.matching) && !!page.before && <button className="btn sm" disabled={busy} onClick={() => void older()}>Earlier messages</button>}
        {(all || page.matching ? page.messages : page.messages.slice(-2)).map((m, i) => <Message key={i} a={a} m={m} />)}
      </section>
      {page.files.length > 0 && <section>
        <div className="ar-line"><span className="kicker">Files</span>{page.files.length}<span>Paths only</span></div>
        <div className="ar-files">{page.files.map(file => <div key={file}>
          <code>{file}</code>
          <button className="ib" aria-label={`Copy ${file}`} data-tip="Copy path" onClick={() => { copyText(app.bridge, file); app.store.getState().showToast('Copied', 'ok'); }}><Copy /></button>
        </div>)}</div>
      </section>}
    </>}
  </article>;
}
