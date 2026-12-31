import type { Deps } from './actions.js';
import { openBeside, opensInside, type BrowserManager } from './browser.js';
import { commitFocused } from './Field.js';
import { frozenLine } from './placement.js';
import { chordOf, resolve, type KeyAction } from './keys.js';
import { narrower, OVERLAY_BELOW } from './narrow.js';
import { isTerminal, mainLeft, showBrowser, shows, toggleBrowserRight } from './panes.js';
import { arrowFrom, robotsOf, firstOfNextIsland, islandsSorted, isVeiled, neighbor, panesOf, selectedOf, STARRED, type Arrow } from './selectors.js';
import { zoomBy } from './settings.js';
import type { AppState, AppStore } from './store/index.js';
import { secondKey, viewedId } from './terminals.js';

// the keys also open a robot's link, in the browser that comes up with the socket
export type KeyDeps = Deps & { browser?: BrowserManager };

// keyboard focus goes back to a surface whenever something closes over it: the browser when it is the
// left pane, otherwise whichever terminal is up
export function refocusSurface({ store, bridge }: Pick<Deps, 'store' | 'bridge'>): void {
  const s = store.getState();
  const id = viewedId(s);
  if (!bridge.present || !id) return;
  const p = panesOf(s, id);
  const tab = s.fleet.robots[id]?.browser?.active;
  if (p.left === 'browser' && tab) bridge.send({ type: 'browser.focus', tab });
  else {
    const up = [p.left, p.right].find(isTerminal);
    if (up) bridge.send({ type: 'term.focus', id: up === 'terminal2' ? secondKey(id) : id });
  }
}

// navigation moves the selection; an open card follows it
function goTo({ store }: Deps, id?: string, starred = false): void {
  if (!id) return;
  commitFocused();
  const st = store.getState();
  if (st.card) st.focus(id); else st.select(id, st.sideCardOpen);
  st.setStarredRow(starred ? id : undefined);
}

const currentOf = (s: AppState): string | undefined => s.selectedId ?? s.card ?? selectedOf(s);

const nextOf = (s: AppState, id: string | undefined, step: 1 | -1) =>
  neighbor(s.fleet, id, step, !s.sections[STARRED]?.shut, s.starredRow === id);

// a picked island selects no robot, so the walk starts at its first
const islandFirst = (s: AppState): string | undefined => {
  const i = !s.selectedId && s.selectedIslandId ? s.fleet.islands[s.selectedIslandId] : undefined;
  return i && !i.collapsed ? robotsOf(s.fleet, i.id)[0]?.id : undefined;
};

// with an island or one of its robots picked and no terminal up, an arrow moves to another robot on that island
const arrowTo = (s: AppState, arrow: Arrow): string | undefined => {
  if (s.card) return undefined;
  const first = islandFirst(s);
  if (first) return first;
  const c = s.selectedId ? s.fleet.robots[s.selectedId] : undefined;
  return c && !s.fleet.islands[c.islandId]?.collapsed ? arrowFrom(s.fleet, c.id, arrow, s.view === 'map')?.id : undefined;
};

const ARROWS: Partial<Record<string, Arrow>> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

export async function closeRobot(ctx: Deps, id: string): Promise<void> {
  const s = ctx.store.getState();
  // closing the current robot moves on first, so the removal patch never catches the terminal view without one
  if (id === currentOf(s)) {
    const next = nextOf(s, id, 1);
    if (next) goTo(ctx, next.c.id, next.starred);
    else s.select(undefined);
  }
  await ctx.api.call('robot.close', { id });
}

export async function deleteArchived({ store, api }: Deps, { id, key }: NonNullable<AppState['deletingArchive']>): Promise<void> {
  await api.call('robot.archiveDelete', { id, key }).catch((e: Error) => store.getState().showToast(e));
}

function closeAllModals(store: AppStore): void {
  const s = store.getState();
  s.setDeletingArchive(undefined);
  s.setNamingRobot(false); s.setMissionPrompt(false); s.setPalette(false); s.setArchivingRobot(undefined); s.setClosingRobot(undefined); s.setSleepingRobot(undefined); s.setMoveSheet(undefined); s.setDeletingIsland(undefined); s.setDeletingColumn(undefined); s.setFleetPicker(undefined);
  // a dialog over the settings takes the keys from a shortcut row still waiting for one
  s.setCapturingKey(undefined);
}

// the machines panel holds Esc and the focus, and so does the ask before the fleet's upgrade, so no other dialog opens while either is up
export const covered = (s: AppState): boolean => s.hostOpen || s.fleetUpgrade?.state === 'asking';

export function openFleetPicker(store: AppStore, mode: 'menu' | 'new' = 'menu'): void {
  if (covered(store.getState())) return;
  closeAllModals(store);
  store.getState().setFleetPicker(mode);
}

const overlayOpen = (s: AppState) => isVeiled(s) || !!s.linkAsk || s.usageOpen || s.mobileOpen || s.loadOpen || s.feedbackOpen || s.settingsOpen;

export async function dispatchKey(action: KeyAction, ctx: KeyDeps): Promise<void> {
  const { store } = ctx;
  const s = store.getState();
  const f = s.fleet;
  const current = currentOf(s);
  const go = (id?: string) => goTo(ctx, id);
  const walk = (step: 1 | -1) => {
    const first = islandFirst(s);
    if (first && step === 1) return goTo(ctx, first);
    const r = nextOf(s, first ?? current, step);
    goTo(ctx, r?.c.id, r?.starred);
  };
  const closeModals = () => closeAllModals(store);
  if (covered(s) && (action.type === 'newRobot' || action.type === 'missionControl' || action.type === 'closeRobot')) return;

  if (s.archiveOpen && action.type === 'closeRobot') {
    // Never fall through to the island selection behind the archive.
    if (overlayOpen(s) || s.menu) return;
    if (s.deletingArchive) {
      s.setDeletingArchive(undefined);
      return deleteArchived(ctx, s.deletingArchive);
    }
    if (s.archiveTarget) s.setDeletingArchive({ ...s.archiveTarget, focusAct: true });
    return;
  }
  if (s.archiveOpen && ['nextRobot', 'prevRobot', 'nextIsland', 'selectIsland', 'toggleSides', 'toggleSideCard', 'toggleResources'].includes(action.type)) return;
  switch (action.type) {
    // one modal at a time: the backdrops share a layer, so a second would mount unseen and take the keys
    case 'newRobot': closeModals(); store.getState().setNamingRobot(true); return;
    case 'missionControl': closeModals(); store.getState().setMissionPrompt(true); return;
    case 'openFleets': openFleetPicker(store); return;
    case 'palette': {
      const open = s.palette;
      closeModals();
      if (!open) store.getState().setPalette(true);
      return;
    }
    case 'arrange': if (s.view === 'map') store.getState().askArrange(); return;
    case 'closeRobot': {
      // a second Cmd+W answers the dialog the first one opened
      if (s.closingRobot) {
        store.getState().setClosingRobot(undefined);
        await closeRobot(ctx, s.closingRobot).catch((e: Error) => store.getState().showToast(e));
        return;
      }
      if (s.card) { store.getState().closeCard(); return; }
      if (!current) return;
      const refusal = frozenLine(s, current);
      if (refusal) { store.getState().showToast(refusal); return; }
      // the close key sits among the ones that walk the fleet, so a robot closed by key is confirmed first
      closeModals();
      store.getState().setClosingRobot(current, true);
      return;
    }
    case 'prevRobot': walk(-1); return;
    case 'nextRobot': walk(1); return;
    case 'toggleView': commitFocused(); store.getState().setView(s.view === 'map' ? 'board' : 'map'); return;
    case 'toggleCardSize': store.getState().toggleCardSize(); return;
    case 'toggleSettings':
      commitFocused();
      store.getState().toggleSettings();
      if (!store.getState().settingsOpen) refocusSurface(ctx);
      return;
    case 'toggleResources':
      commitFocused();
      store.getState().toggleResources();
      if (!store.getState().resourcesOpen) refocusSurface(ctx);
      return;
    case 'zoom': {
      const { settings, setSettings } = store.getState();
      setSettings({ zoom: action.steps === 0 ? 1 : zoomBy(settings.zoom, action.steps) });
      return;
    }
    case 'toggleSideCard':
      commitFocused();
      store.getState().toggleSideCard();
      if (!store.getState().sideCardOpen) refocusSurface(ctx);
      return;
    case 'toggleSides':
      commitFocused();
      store.getState().toggleSides();
      if (!store.getState().sideCardOpen) refocusSurface(ctx);
      return;
    case 'showPane': {
      const id = viewedId(s);
      if (!id) return;
      store.getState().setPanes(id, mainLeft(panesOf(s, id), action.pane));
      if (action.pane === 'terminal') refocusSurface(ctx);
      return;
    }
    case 'nextIsland': go(firstOfNextIsland(f, current)?.id); return;
    // the island picked, else the picked robot's, else the first, with its card open: its folder, instructions and context
    case 'selectIsland': {
      const id = s.selectedIslandId ?? (current && f.robots[current]?.islandId) ?? islandsSorted(f)[0]?.id;
      if (!id) return;
      commitFocused();
      store.getState().selectIsland(id);
      store.getState().toggleSideCard(true);
      return;
    }
    case 'toggleBrowser': {
      const id = viewedId(s);
      if (!id) return;
      store.getState().setPanes(id, toggleBrowserRight(panesOf(s, id)));
      if (!shows(panesOf(store.getState(), id), 'browser')) refocusSurface(ctx);
      return;
    }
    case 'focusAddress': {
      const id = viewedId(s);
      if (!id) return;
      store.getState().setPanes(id, showBrowser(panesOf(s, id)));
      store.getState().focusAddress();
      return;
    }
    case 'openLink': {
      const item = current ? f.robots[current]?.context.find(opensInside) : undefined;
      if (current && item && ctx.browser) openBeside(store, ctx.browser, current, item.ref);
      return;
    }
    case 'none': return;
  }
}

/** A change of keys reaches the Mac's record; the record itself, read back, is no change. */
export function followBindings({ store, bridge }: Pick<Deps, 'store' | 'bridge'>): () => void {
  return store.subscribe((s, prev) => {
    const b = s.settings.bindings;
    if (b !== prev.settings.bindings && b !== s.keyRecord?.bindings) bridge.send({ type: 'keys.save', bindings: { ...s.keyRecord?.others, ...b } });
  });
}

// Shift+F10 or the menu key opens the right-click menu of what has the focus, as a press at its bottom-left would, its first row ready
function menuOnFocus(ctx: KeyDeps, e: KeyboardEvent): boolean {
  const at = document.activeElement;
  if (!(at instanceof HTMLElement) || at === document.body) return false;
  // a field, an editor, a terminal or a dialog keeps its own keys, and a draft in it stays a draft
  if (at.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])') || at.closest('.cm-editor, [data-testid="surface"], [aria-modal="true"], .modal-back')) return false;
  const r = at.getBoundingClientRect();
  const press = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom });
  at.dispatchEvent(press);
  if (!press.defaultPrevented) return false;
  e.preventDefault();
  const menu = ctx.store.getState().menu;
  if (menu) ctx.store.getState().openMenu({ ...menu, keys: true });
  return true;
}

export function installKeyHandlers(ctx: KeyDeps, win: Window = window): () => void {
  const map = () => resolve(ctx.store.getState().settings.bindings);
  // a chord pressed while settings waits for one is the answer to that, not a command
  const run = (chord: string) => {
    if (ctx.store.getState().capturingKey) return;
    // a field that sends on a chord, as the Asks box does on ⌘↩, takes it from the command it is bound to while the page has
    // the keys; a terminal that took them leaves the field active
    const field = win.document?.activeElement as HTMLElement | null | undefined;
    if (win.document?.hasFocus?.() && field?.dataset?.sendChord === chord) { field.dispatchEvent(new Event('chordsend')); return; }
    const a = map()[chord];
    if (a) dispatchKey(a, ctx).catch((e: Error) => console.warn(`${a.type}: ${e.message}`));
  };
  // Esc: the terminal card first, then the selection
  const closeCard = () => {
    const st = ctx.store.getState();
    if (st.capturingKey) { st.setCapturingKey(undefined); return; }
    // the seed's sheet stands over all else, and Esc answers it as Not now, or does nothing while its Copy runs, whose failure it has to say
    if (st.seedAsk) { if (!st.seedCopying) st.answerSeed(); return; }
    // a home move's sheet stands over the settings it opens from, and stays while its run runs
    if (st.homeSheet) { if (!(st.host?.op === 'home' && st.host.running)) st.setHomeSheet(undefined); return; }
    // the settings window stands over the shelf
    if (st.settingsOpen) { st.toggleSettings(false); refocusSurface(ctx); return; }
    if (st.resourcesOpen) { st.toggleResources(false); refocusSurface(ctx); return; }
    if (st.usageOpen) { st.toggleUsage(false); refocusSurface(ctx); return; }
    if (st.loadOpen) { st.toggleLoad(false); refocusSurface(ctx); return; }
    if (st.mobileOpen) { st.toggleMobile(false); refocusSurface(ctx); return; }
    if (st.feedbackOpen) { st.toggleFeedback(false); refocusSurface(ctx); return; }
    // the move sheet stands over the card
    if (st.moveSheet) { st.setMoveSheet(undefined); return; }
    if (st.deletingArchive) { st.setDeletingArchive(undefined); return; }
    if (st.archiveOpen) { st.toggleArchive(false); return; }
    // the side card a narrow window lays over the work stands over the terminal card
    if (st.sideCardOpen && narrower(OVERLAY_BELOW, win)) { st.toggleSideCard(false, false); refocusSurface(ctx); return; }
    if (st.card) { st.closeCard(); return; }
    st.select(undefined);
    st.selectIsland(undefined);
    refocusSurface(ctx);
  };
  const tag = (e: KeyboardEvent) => (e.target as { tagName?: string } | null)?.tagName ?? '';
  const field = (e: KeyboardEvent) => /^(INPUT|TEXTAREA|SELECT)$/.test(tag(e));
  // a control the user reached with Tab keeps Enter; one left focused by a mouse click does not.
  // the browser calls any focused control :focus-visible once a key is down, so it is read as the focus lands
  let keyFocused = false;
  const onFocus = (e: FocusEvent) => { keyFocused = Boolean((e.target as Element | null)?.matches?.(':focus-visible')); };
  win.addEventListener('focusin', onFocus);
  const control = (e: KeyboardEvent): boolean => field(e) || (/^(BUTTON|A)$/.test(tag(e)) && keyFocused);
  // the editor owns its keys: Enter inserts a line, Escape closes its search panel
  const inEditor = (e: KeyboardEvent): boolean => Boolean((e.target as Element | null)?.closest?.('.cm-editor'));
  // plain keys the page itself handles: Esc closes the card, Enter opens the selection's, the arrows walk its island
  const onPlain = (e: KeyboardEvent): boolean => {
    if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') return menuOnFocus(ctx, e);
    if (inEditor(e)) return false;
    if (e.key === 'Escape') {
      // a field saves on blur, which never fires once the card has unmounted
      if (field(e)) (e.target as HTMLElement).blur();
      closeCard();
      return true;
    }
    const s = ctx.store.getState();
    // behind an overlay or a popup the selection is out of sight, so Enter and the arrows are theirs
    const hidden = s.archiveOpen || overlayOpen(s);
    if (e.key === 'Enter' && !control(e) && !e.metaKey && !hidden) {
      // the key is spent here: a control still holding the focus must not activate on it as well
      if (s.selectedId) { e.preventDefault(); s.focus(s.selectedId); return true; }
    }
    const arrow = ARROWS[e.key];
    if (arrow && !field(e) && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !hidden) {
      const to = arrowTo(s, arrow);
      if (to) { e.preventDefault(); goTo(ctx, to); return true; }
    }
    return false;
  };

  if (ctx.bridge.present) {
    // the shell swallows the list it was given and nothing else, so a chord changed in settings has to reach it again
    const register = () => ctx.bridge.send({ type: 'keys.register', chords: Object.keys(map()) });
    register();
    const unwatch = ctx.store.subscribe((s, prev) => { if (s.settings.bindings !== prev.settings.bindings) register(); });
    const off = ctx.bridge.onMessage((m) => { if (m.type === 'key') run(m.chord); });
    const onKey = (e: KeyboardEvent) => { onPlain(e); };
    win.addEventListener('keydown', onKey);
    return () => { off(); unwatch(); win.removeEventListener('keydown', onKey); win.removeEventListener('focusin', onFocus); };
  }

  const onKey = (e: KeyboardEvent) => {
    if (onPlain(e)) return;
    const chord = chordOf(e);
    if (!chord || !map()[chord]) return;
    e.preventDefault();
    run(chord);
  };
  win.addEventListener('keydown', onKey);
  return () => { win.removeEventListener('keydown', onKey); win.removeEventListener('focusin', onFocus); };
}
