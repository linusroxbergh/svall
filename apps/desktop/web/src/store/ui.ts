import type { Cell, FeedbackKind, MachineId, MobileStatus, Params, PhoneSession, Result } from '@svall/protocol';
import type { StateCreator } from 'zustand/vanilla';
import type { NotifyPermission, Rect, ShellInfo } from '../bridge.js';
import type { DropTarget } from '../drop.js';
import { declineTaken, sameChords, type ActionId } from '../keys.js';
import { DEFAULT_SETTINGS, readRecord, type KeyRecord, type Settings } from '../settings.js';
import type { App } from './index.js';
import { clampSides, clampTree, DEFAULT_HALF_CARD, DEFAULT_SIDE_WIDTHS, type AppStorage, type FilesTree, type HalfCard, type Section, type Sections, type SideWidths } from './persist.js';

export type View = 'map' | 'board';
export type CardSize = 'half' | 'full';
export type Terminal = { id: string; rect: Rect };
// one native browser view the shell holds for a tab, and what it last reported about the page
export type Webview = { tab: string; rect: Rect; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; error?: string };
// a toast reports a refusal, confirms something the user set going, or tells a fact (info); an action is the one thing it
// offers to take back, and dismiss puts a Dismiss beside it
// fix: what to do, under the text, with `run` the command in it; raw: what a tool said, which the toast copies
export type Toast = { text: string; tone: 'error' | 'ok' | 'info'; fix?: string; run?: string; raw?: string; action?: { label: string; run(): void }; dismiss?: boolean };
export type ToastSaid = Pick<Toast, 'text' | 'fix' | 'run' | 'raw'>;
// a link waiting by the pointer for the user to say where it should open; one from a terminal names the surface the keys go back to,
// and an html page on this Mac its path, which the editor can open too; `beside`: the prompt opens left of x
export type LinkAsk = { url: string; robotId: string; x: number; y: number; beside?: boolean; surface?: string; page?: string };
// an entry with items opens them beside it, one with neither run nor items shows greyed out, and sep rules it off from those above;
// key names it for tests where the title carries a name or an ellipsis
export type MenuEntry = { title: string; key?: string; run?: () => void; danger?: boolean; items?: MenuEntry[]; checked?: boolean; note?: string; sep?: boolean; tip?: string };
// up: where a menu that has no room below its button rises from, the button's top
// `keys`: opened from the keyboard, so its first row starts active
export type PageMenu = { x: number; y: number; up?: number; keys?: boolean; items: MenuEntry[] };
type ArchiveRef = Params<'robot.archiveDelete'>;
export type MoveAsk = { id: string; to?: MachineId };

export type FeedbackDraft = { kind: FeedbackKind; text: string; tick?: boolean };
const EMPTY_DRAFT: FeedbackDraft = { kind: 'bug', text: '' };
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export type UiState = {
  view: View;
  focusedId?: string;
  selectedId?: string;
  selectedIslandId?: string;
  // the starred robot picked or walked to on its Starred row, so the robot keys go on from that row
  starredRow?: string;
  sideCardOpen: boolean;
  sideCardCollapsed: boolean;
  // the side card a narrow window put away from over a terminal card, to come back when the room does
  sideCardStowed: boolean;
  namingRobot: boolean;
  namingIsland?: { name: string; position?: Cell };
  namingGeneration: number;
  // the board column New Robot places the robot in, when asked from one other than the first
  namingColumn?: string;
  missionPrompt: boolean;
  palette: boolean;
  archiveOpen: boolean;
  archiveTarget?: ArchiveRef;
  deletingArchive?: ArchiveRef & { focusAct?: boolean };
  archivingRobot?: string;
  closingRobot?: string;
  // the delete was asked by Cmd+W, whose Enter or second press deletes
  closingByKey?: boolean;
  // a working robot's sleep waits on the user's answer
  sleepingRobot?: string;
  // the robot the move sheet is about, and the worker it goes to: none is this Mac
  moveSheet?: MoveAsk;
  deletingIsland?: string;
  // a board column with robots in it, whose delete waits on where they go
  deletingColumn?: string;
  // the picker of fleets: on a bare launch another fleet takes this window's place, from the keys it opens beside it;
  // new only makes one
  fleetPicker?: 'bare' | 'menu' | 'new';
  // The Dock uses the last local listing even before the daemon connects.
  multipleFleets: boolean;
  card?: string;
  // the card came to its robot from another's, as a walk through robots with it open does
  cardWalked: boolean;
  cardSize: CardSize;
  active: boolean;
  terminals: Record<string, Terminal>;
  terminalErrors: Record<string, string>;
  webviews: Record<string, Webview>;
  // ⌘L asks for the address bar; the pane that answers clears the request
  addressFocus: boolean;
  // ⌘⇧A asks for an arrange, and a return from the board for an automatic one; the map, which knows the room
  // the fleet has, clears the request
  arrangeAsk: 'key' | 'auto' | false;
  // a Place now pass is running, which the board's Auto-place chip shows
  placingNow: boolean;
  toast?: Toast;
  linkAsk?: LinkAsk;
  menu?: PageMenu;
  configErrors: string[];
  shell?: ShellInfo;
  // the Mac's record as this window last read it
  keyRecord?: KeyRecord;
  sidebarOpen: boolean;
  // the islands a narrow window folded to the rail, to come back as it widens; the user's own toggle forgets it
  sidebarFolded: boolean;
  // the sides ⌘⇧S hid, so the next press brings back those and no others
  hiddenSides?: { sidebar: boolean; card: boolean };
  settingsOpen: boolean;
  // the pane a control elsewhere opened the settings on, a new object each ask so a repeated one turns back to it; limits:
  // the machine whose limits it opens to change
  settingsAsk?: { pane: string; limits?: string };
  // the pane the settings sheet shows while it is open
  settingsPane?: string;
  // the action whose chord the settings' Keyboard pane is waiting for; while it is set, keys are read, not obeyed
  capturingKey?: ActionId;
  usageOpen: boolean;
  mobileOpen: boolean;
  loadOpen: boolean;
  // the Load panel's last reading, while it reads; what can sleep is read off it
  loadSample?: Result<'load.get'>;
  feedbackOpen: boolean;
  // what the form holds, kept across the panel closing; a send clears it
  feedbackDraft: FeedbackDraft;
  feedbackSending: boolean;
  mobile?: MobileStatus;
  // the QR a screenshot's phone panel shows in place of the fleet's, its link and logins hidden
  phoneRedact?: string;
  // a panel closed by a click into the page leaves the keyboard where the click put it, so the
  // surface coming back out from under it does not take it
  keepPageFocus: boolean;
  settings: Settings;
  halfCard: HalfCard;
  sideWidths: SideWidths;
  filesTree: FilesTree;
  sections: Sections;
  // what the user is writing in each robot's Asks box, kept across a restart
  askDrafts: Record<string, string>;
  dropHover?: DropTarget;
  // what macOS allows for banners, as the shell last read it
  notifyPermission: NotifyPermission;
  // the version a scheduled check found, until the user has looked at it in Sparkle's window
  update?: string;
};

export type UiActions = {
  setActive(active: boolean): void;
  setView(view: View): void;
  select(id?: string, card?: boolean): void;
  selectIsland(id?: string): void;
  focus(id: string): void;
  setStarredRow(id?: string): void;
  closeCard(): void;
  toggleCardSize(): void;
  // `collapse` false puts the card away for now, and the next robot selected opens it again
  toggleSideCard(open?: boolean, collapse?: boolean): void;
  stowSideCard(stow: boolean): void;
  setNamingRobot(open: boolean, column?: string): void;
  setNamingIsland(island: UiState['namingIsland']): void;
  setMissionPrompt(open: boolean): void;
  setPalette(open: boolean): void;
  toggleArchive(open: boolean): void;
  setArchiveTarget(target?: ArchiveRef): void;
  setDeletingArchive(target?: UiState['deletingArchive']): void;
  setArchivingRobot(id?: string): void;
  setClosingRobot(id?: string, byKey?: boolean): void;
  setSleepingRobot(id?: string): void;
  setLoadSample(sample?: Result<'load.get'>): void;
  setMoveSheet(ask?: MoveAsk): void;
  setDeletingIsland(id?: string): void;
  setDeletingColumn(id?: string): void;
  setMultipleFleets(multiple: boolean): void;
  setFleetPicker(mode?: 'bare' | 'menu' | 'new'): void;
  termOpened(id: string, rect: Rect): void;
  termMoved(id: string, rect: Rect): void;
  termGone(id: string): void;
  termFailed(id: string, message: string): void;
  termRetry(id: string): void;
  webviewOpened(tab: string, rect: Rect): void;
  webviewMoved(tab: string, rect: Rect): void;
  webviewState(tab: string, patch: Partial<Omit<Webview, 'tab' | 'rect'>>): void;
  webviewGone(tab: string): void;
  focusAddress(): void;
  addressFocused(): void;
  askArrange(): void;
  arranged(): void;
  setPlacingNow(busy: boolean): void;
  /** `message`, a problem with its fix, or an error said by its message, with what a tool said as `raw` where the daemon sent it in its data. */
  showToast(message: string | Error | ToastSaid, tone?: Toast['tone'], action?: Toast['action'], dismiss?: boolean): void;
  runToastAction(): void;
  clearToast(): void;
  askLink(ask: LinkAsk): void;
  closeLinkAsk(): void;
  openMenu(menu: PageMenu): void;
  closeMenu(): void;
  setConfigErrors(errors: string[]): void;
  setShell(info: ShellInfo): void;
  setNotifyPermission(p: NotifyPermission): void;
  setUpdate(version?: string): void;
  setCapturingKey(id?: ActionId): void;
  toggleSidebar(open?: boolean): void;
  foldSidebar(narrow: boolean): void;
  toggleSides(): void;
  toggleSettings(open?: boolean, pane?: string, limits?: string): void;
  setSettingsPane(pane: string): void;
  toggleUsage(open?: boolean, opts?: { keepPageFocus?: boolean }): void;
  toggleMobile(open?: boolean, opts?: { keepPageFocus?: boolean }): void;
  toggleLoad(open?: boolean, opts?: { keepPageFocus?: boolean }): void;
  toggleFeedback(open?: boolean, opts?: { keepPageFocus?: boolean }): void;
  setFeedbackDraft(patch?: Partial<FeedbackDraft>): void;
  beginFeedback(draft: FeedbackDraft): boolean;
  finishFeedback(draft: FeedbackDraft, sent: boolean): boolean;
  setMobile(status?: MobileStatus): void;
  setPhones(phones: PhoneSession[]): void;
  setPhoneRedact(qr?: string): void;
  pageFocusSettled(): void;
  setSettings(patch: Partial<Settings>): void;
  adoptBindings(record: Record<string, unknown>): void;
  setHalfCard(size: HalfCard, persist?: boolean): void;
  setSideWidths(widths: SideWidths, persist?: boolean): void;
  toggleFilesTree(open?: boolean): void;
  setFilesTreeWidth(width: number, persist?: boolean): void;
  setSection(name: string, section: Section, persist?: boolean): void;
  setAskDraft(id: string, text: string): void;
  setDropHover(t?: DropTarget): void;
};

export const createUiSlice = (storage: AppStorage | undefined, view: View): StateCreator<App, [], [], UiState & UiActions> => (set, get) => {
  // the Mac's record settles this window's keys once, at the shell's first word
  let keysSettled = false;
  // the fleet's saved copy follows, so a seed after a lost file is never stale; a fleet that saved nothing stays so
  const keep = (settings: Settings): Settings => { if (storage?.getSettings()) storage.setSettings(settings); return settings; };
  // the dock has one open utility at a time; leaving first-run settings still records the answer
  const toggleUtility = (which: 'usageOpen' | 'mobileOpen' | 'loadOpen' | 'feedbackOpen', open?: boolean, opts?: { keepPageFocus?: boolean }) => set((s) => {
    const next = open ?? !s[which];
    // the settings sheet holding a machine's terminal in use stays, and so whatever would take its place waits
    if (next && s.settingsOpen && s.hostTerminal) return {};
    if (next && s.settingsOpen && s.loaded) storage?.setSettings(s.settings);
    return { usageOpen: false, mobileOpen: false, loadOpen: false, feedbackOpen: false, [which]: next, settingsOpen: next ? false : s.settingsOpen,
      capturingKey: next ? undefined : s.capturingKey,
      resourcesOpen: next ? false : s.resourcesOpen, keepPageFocus: opts?.keepPageFocus ?? false };
  });
  return {
    view,
    focusedId: storage?.getFocus(),
    selectedId: undefined,
    selectedIslandId: undefined,
    sideCardOpen: false,
    sideCardCollapsed: false,
    sideCardStowed: false,
    namingRobot: false,
    namingGeneration: 0,
    missionPrompt: false,
    palette: false,
    archiveOpen: false,
    closingRobot: undefined,
    sleepingRobot: undefined,
    moveSheet: undefined,
    deletingIsland: undefined,
    deletingColumn: undefined,
    card: undefined,
    cardWalked: false,
    cardSize: 'half',
    active: true,
    multipleFleets: storage?.getMultipleFleets() ?? false,
    terminals: {},
    terminalErrors: {},
    webviews: {},
    addressFocus: false,
    arrangeAsk: false,
    placingNow: false,
    toast: undefined,
    linkAsk: undefined,
    menu: undefined,
    configErrors: [],
    notifyPermission: 'unknown',
    update: undefined,
    sidebarOpen: storage?.getSidebarOpen() ?? true,
    sidebarFolded: false,
    settingsOpen: false,
    settingsAsk: undefined,
    settingsPane: undefined,
    capturingKey: undefined,
    usageOpen: false,
    mobileOpen: false,
    loadOpen: false,
    feedbackOpen: false,
    feedbackDraft: EMPTY_DRAFT,
    feedbackSending: false,
    mobile: undefined,
    phoneRedact: undefined,
    keepPageFocus: false,
    settings: storage?.getSettings() ?? DEFAULT_SETTINGS,
    halfCard: storage?.getHalfCard() ?? DEFAULT_HALF_CARD,
    sideWidths: storage?.getSideWidths() ?? DEFAULT_SIDE_WIDTHS,
    filesTree: storage?.getFilesTree() ?? { open: true },
    sections: storage?.getSections() ?? {},
    askDrafts: storage?.getAskDrafts() ?? {},
    dropHover: undefined,
    setActive: (active) => set({ active }),
    // the card goes along to the other view
    setView: (v) => {
      storage?.setView(v);
      const s = get();
      // the shelf lies on the map and is mounted with it, so a view that leaves takes it along
      set({ archiveOpen: false, view: v, resourcesOpen: v === 'map' && s.resourcesOpen,
        ...(v === 'map' && s.view === 'board' && s.settings.autoArrange && { arrangeAsk: 'auto' as const }) });
    },
    select: (id, card) => set((s) => ({ archiveOpen: false, selectedId: id, selectedIslandId: undefined, sideCardOpen: (card ?? id !== undefined) && !s.sideCardCollapsed, sideCardStowed: false })),
    selectIsland: (id) => set((s) => ({ archiveOpen: false, selectedIslandId: id, selectedId: undefined, sideCardOpen: id !== undefined && !s.sideCardCollapsed, sideCardStowed: false })),
    // a robot's terminal is its card
    focus: (id) => {
      storage?.setFocus(id);
      set((s) => ({ archiveOpen: false, card: id, cardWalked: s.card === id ? s.cardWalked : s.card !== undefined, focusedId: id, selectedId: id, selectedIslandId: undefined }));
    },
    setStarredRow: (id) => set({ starredRow: id }),
    closeCard: () => set({ card: undefined }),
    toggleCardSize: () => set((s) => ({ cardSize: s.cardSize === 'half' ? 'full' : 'half' })),
    setNamingRobot: (open, column) => set((s) => ({ namingRobot: open, namingIsland: undefined, namingColumn: column, namingGeneration: s.namingGeneration + 1 })),
    setNamingIsland: (island) => set((s) => ({ namingIsland: island, namingRobot: false, namingColumn: undefined, namingGeneration: s.namingGeneration + 1 })),
    setMissionPrompt: (open) => set({ missionPrompt: open }),
    setPalette: (open) => set({ palette: open }),
    toggleArchive: (open) => set({ archiveOpen: open, ...(open && { card: undefined, resourcesOpen: false }) }),
    setArchiveTarget: (archiveTarget) => set({ archiveTarget }),
    setDeletingArchive: (deletingArchive) => {
      // A row may have been restored or re-archived since its context menu opened.
      if (deletingArchive && get().fleet.archived?.[deletingArchive.id]?.key !== deletingArchive.key) return;
      set({ deletingArchive });
    },
    setArchivingRobot: (id) => set({ archivingRobot: id }),
    setClosingRobot: (id, byKey) => set({ closingRobot: id, closingByKey: !!id && !!byKey }),
    setSleepingRobot: (id) => set({ sleepingRobot: id }),
    setLoadSample: (sample) => set({ loadSample: sample }),
    setMoveSheet: (ask) => set({ moveSheet: ask }),
    setDeletingIsland: (id) => set({ deletingIsland: id }),
    setDeletingColumn: (id) => set({ deletingColumn: id }),
    setMultipleFleets: (multipleFleets) => {
      if (multipleFleets === get().multipleFleets) return;
      storage?.setMultipleFleets(multipleFleets);
      set({ multipleFleets });
    },
    setFleetPicker: (mode) => set({ fleetPicker: mode }),
    toggleSideCard: (open, collapse = true) => set((s) => { const next = open ?? !s.sideCardOpen; return { sideCardOpen: next, sideCardCollapsed: collapse ? !next : s.sideCardCollapsed, sideCardStowed: false }; }),
    stowSideCard: (stow) => set((s) => (stow ? (s.sideCardOpen ? { sideCardOpen: false, sideCardStowed: true } : {}) : (s.sideCardStowed ? { sideCardOpen: true, sideCardStowed: false } : {}))),
    termOpened: (id, rect) => set((s) => ({ terminals: { ...s.terminals, [id]: { id, rect } } })),
    termMoved: (id, rect) => set((s) => (s.terminals[id] && !sameRect(s.terminals[id].rect, rect) ? { terminals: { ...s.terminals, [id]: { ...s.terminals[id], rect } } } : s)),
    termGone: (id) => set((s) => { const terminals = { ...s.terminals }; delete terminals[id]; return { terminals }; }),
    termFailed: (id, message) => set((s) => ({ terminalErrors: { ...s.terminalErrors, [id]: message } })),
    termRetry: (id) => set((s) => { const terminalErrors = { ...s.terminalErrors }; delete terminalErrors[id]; return { terminalErrors }; }),
    webviewOpened: (tab, rect) => set((s) => ({ webviews: { ...s.webviews, [tab]: { tab, rect, url: '', title: '', loading: false, canGoBack: false, canGoForward: false } } })),
    webviewMoved: (tab, rect) => set((s) => (s.webviews[tab] && !sameRect(s.webviews[tab].rect, rect) ? { webviews: { ...s.webviews, [tab]: { ...s.webviews[tab], rect } } } : s)),
    webviewState: (tab, patch) => set((s) => (s.webviews[tab] ? { webviews: { ...s.webviews, [tab]: { ...s.webviews[tab], ...patch } } } : s)),
    webviewGone: (tab) => set((s) => { const webviews = { ...s.webviews }; delete webviews[tab]; return { webviews }; }),
    focusAddress: () => set({ addressFocus: true }),
    addressFocused: () => set({ addressFocus: false }),
    askArrange: () => set({ arrangeAsk: 'key' }),
    arranged: () => set({ arrangeAsk: false }),
    setPlacingNow: (placingNow) => set({ placingNow }),
    showToast: (message, tone = 'error', action, dismiss) => {
      const raw = typeof message === 'string' || 'text' in message ? undefined : (message as Error & { data?: { raw?: unknown } }).data?.raw;
      const said: ToastSaid = typeof message === 'string' ? { text: message } : 'text' in message ? message : { text: message.message, ...(typeof raw === 'string' && { raw }) };
      set({ toast: { ...said, tone, ...(action && { action }), ...(dismiss && { dismiss }) } });
    },
    runToastAction: () => { const a = get().toast?.action; if (!a) return; set({ toast: undefined }); a.run(); },
    clearToast: () => set({ toast: undefined }),
    askLink: (linkAsk) => set({ linkAsk }),
    closeLinkAsk: () => set({ linkAsk: undefined }),
    openMenu: (menu) => set({ menu }),
    closeMenu: () => set({ menu: undefined }),
    setConfigErrors: (errors) => set({ configErrors: errors }),
    setCapturingKey: (capturingKey) => set({ capturingKey }),
    setShell: (shell) => set((s) => {
      if (keysSettled || !shell.ghosttyKeys) return { shell };
      keysSettled = true;
      const record = shell.bindings && readRecord(shell.bindings);
      // no record: what a fleet saved before there was one becomes it, and a Mac with nothing saved leaves Ghostty its chords
      const bindings = record?.bindings ?? storage?.getSavedBindings() ?? declineTaken(shell.ghosttyKeys, s.settings.bindings);
      return { shell, keyRecord: record, settings: keep({ ...s.settings, bindings }) };
    }),
    // what another window changed; a damaged record leaves this window its copy, and another build's entries are taken anyway
    adoptBindings: (v) => set((s) => {
      const record = readRecord(v);
      if (!keysSettled || !record) return s;
      if (sameChords(record.bindings, s.settings.bindings)) return { keyRecord: record };
      return { keyRecord: record, settings: keep({ ...s.settings, bindings: record.bindings }) };
    }),
    setNotifyPermission: (notifyPermission) => set({ notifyPermission }),
    setUpdate: (update) => set({ update }),
    toggleSidebar: (open) => set((s) => { const next = open ?? !s.sidebarOpen; storage?.setSidebarOpen(next); return { sidebarOpen: next, sidebarFolded: false }; }),
    foldSidebar: (narrow) => set((s) => (narrow ? (s.sidebarOpen ? { sidebarOpen: false, sidebarFolded: true } : {}) : (s.sidebarFolded ? { sidebarOpen: true, sidebarFolded: false } : {}))),
    toggleSides: () => {
      const s = get();
      const open = { sidebar: s.sidebarOpen, card: s.sideCardOpen };
      const hide = open.sidebar || open.card;
      const back = hide ? open : (s.hiddenSides ?? { sidebar: true, card: true });
      if (back.sidebar) s.toggleSidebar(!hide);
      if (back.card) s.toggleSideCard(!hide);
      set({ hiddenSides: hide ? open : undefined });
    },
    toggleSettings: (open, pane, limits) => set((s) => {
      const next = open ?? !s.settingsOpen;
      // a machine's terminal in use is drawn in the sheet or in its own dialog, and moving between them would hang it up
      if (s.hostTerminal && next !== s.settingsOpen) return {};
      // a window that closes has been answered, and what it leaves behind is this machine's settings;
      // before the fleet arrives the connect screen stands in its place, and closes nobody saw answer nothing
      if (!next && s.loaded) storage?.setSettings(s.settings);
      // a window that goes must not leave the keyboard listening
      return { settingsOpen: next, settingsAsk: next ? (pane ? { pane, ...(limits && { limits }) } : s.settingsAsk) : undefined,
        settingsPane: next ? pane ?? (s.settingsOpen ? s.settingsPane : undefined) ?? 'machine' : undefined, usageOpen: next ? false : s.usageOpen, mobileOpen: next ? false : s.mobileOpen, loadOpen: next ? false : s.loadOpen, feedbackOpen: next ? false : s.feedbackOpen,
        keepPageFocus: next && (s.usageOpen || s.mobileOpen || s.loadOpen || s.feedbackOpen) ? true : s.keepPageFocus,
        capturingKey: next ? s.capturingKey : undefined };
    }),
    setSettingsPane: (pane) => set({ settingsPane: pane }),
    toggleUsage: (open, opts) => toggleUtility('usageOpen', open, opts),
    toggleMobile: (open, opts) => toggleUtility('mobileOpen', open, opts),
    toggleLoad: (open, opts) => toggleUtility('loadOpen', open, opts),
    toggleFeedback: (open, opts) => toggleUtility('feedbackOpen', open, opts),
    setFeedbackDraft: (patch) => set((s) => ({ feedbackDraft: patch ? { ...s.feedbackDraft, ...patch } : EMPTY_DRAFT })),
    beginFeedback: (draft) => {
      if (get().feedbackSending || get().feedbackDraft !== draft) return false;
      set({ feedbackSending: true });
      return true;
    },
    finishFeedback: (draft, sent) => {
      const current = get().feedbackDraft === draft;
      set({ feedbackSending: false, ...(sent && current && { feedbackDraft: EMPTY_DRAFT }) });
      return current;
    },
    // the panel carries the switch, so it stays open across turning the link off; only a link that cannot be made at all shuts it
    setMobile: (mobile) => set((s) => ({ mobile, mobileOpen: mobile ? s.mobileOpen : false })),
    // the daemon says who is on the page as they come and go; the rest of the status stands
    setPhones: (phones) => set((s) => (s.mobile ? { mobile: { ...s.mobile, phones } } : s)),
    setPhoneRedact: (phoneRedact) => set({ phoneRedact }),
    pageFocusSettled: () => set((s) => (s.keepPageFocus ? { keepPageFocus: false } : s)),
    setSettings: (patch) => set((s) => { const settings = { ...s.settings, ...patch }; storage?.setSettings(settings); return { settings }; }),
    setHalfCard: (size, persist = true) => set(() => { if (persist) storage?.setHalfCard(size); return { halfCard: size }; }),
    setSideWidths: (widths, persist = true) => set(() => { const w = clampSides(widths); if (persist) storage?.setSideWidths(w); return { sideWidths: w }; }),
    toggleFilesTree: (open) => set((s) => { const t = { ...s.filesTree, open: open ?? !s.filesTree.open }; storage?.setFilesTree(t); return { filesTree: t }; }),
    setFilesTreeWidth: (width, persist = true) => set((s) => { const t = { ...s.filesTree, width: clampTree(width) }; if (persist) storage?.setFilesTree(t); return { filesTree: t }; }),
    setAskDraft: (id, text) => set((s) => {
      const { [id]: _, ...rest } = s.askDrafts;
      const askDrafts = text ? { ...rest, [id]: text } : rest;
      storage?.setAskDrafts(askDrafts);
      return { askDrafts };
    }),
    setSection: (name, section, persist = true) => set((s) => {
      const sections = { ...s.sections, [name]: section };
      if (persist) storage?.setSections(sections);
      return { sections };
    }),
    // a Finder drag fires this on every mouse move; skip the render when the target has not changed
    setDropHover: (t) => set((s) => (s.dropHover?.kind === t?.kind && s.dropHover?.id === t?.id && s.dropHover?.after === t?.after ? s : { dropHover: t })),
  };
};
