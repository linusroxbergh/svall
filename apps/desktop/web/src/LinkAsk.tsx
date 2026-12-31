import { useEffect, useRef } from 'react';
import type { ContextItem, Robot } from '@svall/protocol';
import { copyAndSay } from './actions.js';
import { app, deps } from './boot.js';
import { openItem, openUrl, webUrl } from './bridge.js';
import { openBeside, opensInside } from './browser.js';
import { CloseX } from './CloseX.js';
import { holdCutout } from './cutout.js';
import { useApp } from './hooks.js';
import { openPath } from './ide/files.js';
import { cdLine, hasRoute } from './host.js';
import { terminalOn } from './hostRun.js';
import { shortPath } from './paths.js';
import { machineOf, robotMachine } from './placement.js';
import { theme } from './theme.js';

// a path is on the machine of the robot that names it, or of the home for an island's; Finder cannot reach one elsewhere
function followPath(item: ContextItem, robotId: string | undefined): void {
  const s = app.store.getState();
  const c: Pick<Robot, 'machine'> = robotId !== undefined && Object.hasOwn(s.fleet.robots, robotId) ? s.fleet.robots[robotId] : {};
  const name = machineOf(s.fleet, c, s.via);
  if (!name) { openItem(app.bridge, item, robotMachine(c, s)); return; }
  const dir = item.kind === 'file' ? item.ref.slice(0, item.ref.lastIndexOf('/')) || '/' : item.ref;
  if (!hasRoute(s, name)) {
    app.bridge.send({ type: 'host.list' });
    s.showToast(`${item.ref} is on ${name}.`, 'info');
  } else terminalOn(name, dir.startsWith('/') ? cdLine(dir) : undefined);
}

export function followLink(item: ContextItem, robotId: string | undefined, at: { x: number; y: number; beside?: boolean }): void {
  if (item.kind === 'file' || item.kind === 'folder') { followPath(item, robotId); return; }
  if (!robotId || !opensInside(item)) { openItem(app.bridge, item, undefined); return; }
  app.store.getState().askLink({ url: item.ref, robotId, ...at });
}

// a link from a terminal took its keys, and they go back once the link is answered
const giveBack = (surface?: string) => { if (surface) app.bridge.send({ type: 'term.focus', id: surface }); };

export function LinkAsk() {
  const ask = useApp((s) => s.linkAsk);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ask) return;
    const close = () => app.store.getState().closeLinkAsk();
    // the card and the map both read Escape, so this one is taken before they see it
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); giveBack(ask.surface); } };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key, true);
    // a press on a terminal never reaches the page; the shell answers for those
    const off = app.bridge.onMessage((m) => { if (m.type === 'shell.pressedAway') close(); });
    // a terminal keeps the keys, where Escape would reach its agent instead of this
    if (ask.surface) app.bridge.send({ type: 'term.focus' });
    const release = box.current ? holdCutout(app.bridge, box.current) : undefined;
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key, true);
      off();
      release?.();
    };
  }, [ask]);

  if (!ask) return null;
  const page = ask.page;
  const here = () => { openBeside(app.store, app.browser(), ask.robotId, ask.url); app.store.getState().closeLinkAsk(); giveBack(ask.surface); };
  const outside = () => {
    const s = app.store.getState();
    if (page) {
      const machine = robotMachine(s.fleet.robots[ask.robotId] ?? {}, s);
      app.bridge.send({ type: 'openInBrowser', path: page, ...(machine && { machine }) });
    } else openUrl(app.bridge, ask.url);
    s.closeLinkAsk();
    giveBack(ask.surface);
  };
  const copy = () => { void copyAndSay(deps(), webUrl(ask.url) ?? ask.url); app.store.getState().closeLinkAsk(); giveBack(ask.surface); };
  const edit = (page: string) => {
    void openPath({ api: app.api(), store: app.store, bridge: app.bridge }, ask.robotId, page, ask.surface === ask.robotId ? 'terminal' : 'terminal2');
    app.store.getState().closeLinkAsk();
    giveBack(ask.surface);
  };

  return (
    <div className="linkask panel" ref={box} data-testid="link-ask" role="dialog" aria-label="What to do with this link"
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        left: ask.beside ? Math.max(theme.linkAsk.margin, ask.x - theme.linkAsk.gap - theme.linkAsk.width) : Math.min(ask.x, window.innerWidth - theme.linkAsk.width - theme.linkAsk.margin),
        top: Math.min(ask.beside ? ask.y : ask.y + theme.linkAsk.gap, window.innerHeight - theme.linkAsk.height - theme.linkAsk.margin),
        width: theme.linkAsk.width,
      }}>
      <div className="linkask-head">
        <span className="linkask-ref mono">{page ? shortPath(page) : ask.url.replace(/^https?:\/\//, '')}</span>
        <CloseX onClose={() => { app.store.getState().closeLinkAsk(); giveBack(ask.surface); }} testid="link-ask-close" />
      </div>
      <button className="btn sm pri" data-testid="link-ask-here" onClick={here}>Open in Svall's browser</button>
      <button className="btn sm" data-testid="link-ask-outside" onClick={outside}>Open in your browser</button>
      {page
        ? <button className="btn sm" data-testid="link-ask-edit" onClick={() => edit(page)}>Open in editor</button>
        : <button className="btn sm" data-testid="link-ask-copy" onClick={copy}>Copy link</button>}
    </div>
  );
}
