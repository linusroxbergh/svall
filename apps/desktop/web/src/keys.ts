export type Chord = string;

export type KeyAction =
  | { type: 'newRobot' }
  | { type: 'missionControl' }
  | { type: 'arrange' }
  | { type: 'closeRobot' }
  | { type: 'prevRobot' }
  | { type: 'nextRobot' }
  | { type: 'toggleView' }
  | { type: 'toggleSideCard' }
  | { type: 'toggleSides' }
  | { type: 'toggleSettings' }
  | { type: 'toggleResources' }
  | { type: 'zoom'; steps: number }
  | { type: 'toggleCardSize' }
  | { type: 'showPane'; pane: 'terminal' | 'browser' | 'files' | 'changes' | 'asks' }
  | { type: 'nextIsland' }
  | { type: 'selectIsland' }
  | { type: 'toggleBrowser' }
  | { type: 'focusAddress' }
  | { type: 'openLink' }
  | { type: 'palette' }
  | { type: 'openFleets' }
  | { type: 'none' };

export type ActionId =
  | 'newRobot' | 'missionControl' | 'arrange' | 'closeRobot'
  | 'prevRobot' | 'nextRobot' | 'nextIsland' | 'selectIsland'
  | 'toggleView' | 'toggleSideCard' | 'toggleSides' | 'toggleCardSize' | 'toggleSettings' | 'toggleResources'
  | 'paneTerminal' | 'paneBrowser' | 'paneFiles' | 'paneChanges' | 'paneAsks'
  | 'toggleBrowser' | 'focusAddress' | 'openLink' | 'openFleets' | 'palette'
  | 'zoomIn' | 'zoomOut' | 'zoomReset'
  | 'quit';

// `also` carries the chords a layout may put the same key on; they follow the shipped chord, not a chosen one
type ActionSpec = { label: string; action: KeyAction; chord: Chord; also?: Chord[] };

// Shipped chords stay on letters and digits: a bracket or a slash needs Option on many layouts,
// and Option is what keeps a chord out of the terminal's reach.
export const ACTIONS: Record<ActionId, ActionSpec> = {
  newRobot: { label: 'New robot…', action: { type: 'newRobot' }, chord: 'cmd+t' },
  missionControl: { label: 'Ask mission control…', action: { type: 'missionControl' }, chord: 'cmd+g' },
  arrange: { label: 'Arrange islands', action: { type: 'arrange' }, chord: 'cmd+shift+a' },
  closeRobot: { label: 'Close', action: { type: 'closeRobot' }, chord: 'cmd+w' },
  prevRobot: { label: 'Previous robot', action: { type: 'prevRobot' }, chord: 'cmd+k' },
  nextRobot: { label: 'Next robot', action: { type: 'nextRobot' }, chord: 'cmd+j' },
  nextIsland: { label: 'Next island', action: { type: 'nextIsland' }, chord: 'cmd+shift+j' },
  selectIsland: { label: 'Select island', action: { type: 'selectIsland' }, chord: 'cmd+shift+i' },
  toggleView: { label: 'Map or board', action: { type: 'toggleView' }, chord: 'cmd+m' },
  toggleSideCard: { label: 'Side card', action: { type: 'toggleSideCard' }, chord: 'cmd+i' },
  toggleSides: { label: 'Sidebar and side card', action: { type: 'toggleSides' }, chord: 'cmd+shift+s' },
  toggleCardSize: { label: 'Terminal size', action: { type: 'toggleCardSize' }, chord: 'cmd+enter' },
  toggleSettings: { label: 'Settings', action: { type: 'toggleSettings' }, chord: 'cmd+,' },
  toggleResources: { label: 'Resources', action: { type: 'toggleResources' }, chord: 'cmd+shift+r' },
  paneTerminal: { label: 'Terminal pane', action: { type: 'showPane', pane: 'terminal' }, chord: 'cmd+1' },
  paneBrowser: { label: 'Browser pane', action: { type: 'showPane', pane: 'browser' }, chord: 'cmd+2' },
  paneFiles: { label: 'Files pane', action: { type: 'showPane', pane: 'files' }, chord: 'cmd+3' },
  paneChanges: { label: 'Changes pane', action: { type: 'showPane', pane: 'changes' }, chord: 'cmd+4' },
  paneAsks: { label: 'Questions pane', action: { type: 'showPane', pane: 'asks' }, chord: 'cmd+5' },
  toggleBrowser: { label: 'Browser on the right', action: { type: 'toggleBrowser' }, chord: 'cmd+b' },
  focusAddress: { label: 'Address bar', action: { type: 'focusAddress' }, chord: 'cmd+l' },
  openLink: { label: 'Open the first link', action: { type: 'openLink' }, chord: 'cmd+u' },
  openFleets: { label: 'Open fleet…', action: { type: 'openFleets' }, chord: 'cmd+shift+o' },
  palette: { label: 'Commands', action: { type: 'palette' }, chord: 'cmd+shift+p' },
  // the key that carries + and the one that carries = , so the layout in use does not matter
  zoomIn: { label: 'Zoom in', action: { type: 'zoom', steps: 1 }, chord: 'cmd+=', also: ['cmd++', 'cmd+shift++'] },
  zoomOut: { label: 'Zoom out', action: { type: 'zoom', steps: -1 }, chord: 'cmd+-' },
  zoomReset: { label: 'Actual size', action: { type: 'zoom', steps: 0 }, chord: 'cmd+0' },
  // the shell takes this chord itself (quit.ts tells it which), so the page has nothing to run
  quit: { label: 'Quit Svall', action: { type: 'none' }, chord: 'cmd+q' },
};

export const actionIds = (): ActionId[] => Object.keys(ACTIONS) as ActionId[];

// only what the user changed: a chord of their own, or null for an action they left unbound
export type Bindings = Partial<Record<ActionId, Chord | null>>;

// a shipped chord the user gave another action stays theirs, as for an action added since they chose it
export const chordFor = (id: ActionId, b: Bindings = {}): Chord | null =>
  id in b ? (b[id] ?? null) : Object.values(b).includes(ACTIONS[id].chord) ? null : ACTIONS[id].chord;

export const sameChords = (a: Bindings, b: Bindings): boolean => actionIds().every((id) => chordFor(id, a) === chordFor(id, b));

// every chord an action answers to: the aliases come along only while it sits where it shipped
export function chordsOf(id: ActionId, b: Bindings = {}): Chord[] {
  const spec = ACTIONS[id];
  const chord = chordFor(id, b);
  if (!chord) return [];
  return chord === spec.chord ? [chord, ...(spec.also ?? [])] : [chord];
}

export function resolve(b: Bindings = {}): Record<Chord, KeyAction> {
  const out: Record<Chord, KeyAction> = {};
  const aliases: [Chord, KeyAction][] = [];
  for (const id of actionIds()) {
    const [chord, ...rest] = chordsOf(id, b);
    if (!chord) continue;
    out[chord] = ACTIONS[id].action;
    for (const a of rest) aliases.push([a, ACTIONS[id].action]);
  }
  // an alias only fills a chord no action asked for by name, so a chosen key is never taken back
  for (const [a, action] of aliases) out[a] ??= action;
  return out;
}

export const holderOf = (chord: Chord, b: Bindings = {}): ActionId | undefined =>
  actionIds().find((id) => chordFor(id, b) === chord) ?? actionIds().find((id) => chordsOf(id, b).includes(chord));

// what the first launch on a machine does with the chords the user's own Ghostty config already spends:
// leaves them alone, so installing the app changes nothing about the keyboard until they say so
export function declineTaken(taken: Record<Chord, string>, b: Bindings = {}): Bindings {
  const out: Bindings = { ...b };
  for (const id of actionIds()) {
    if (chordsOf(id, b).some((c) => taken[c])) out[id] = null;
  }
  return out;
}

type KeyLike = { key: string; metaKey: boolean; shiftKey: boolean; ctrlKey: boolean; altKey: boolean };

export function chordOf(e: KeyLike): Chord | undefined {
  if (!e.metaKey || e.ctrlKey || e.altKey) return undefined;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key === 'Enter' ? 'enter' : undefined;
  if (!key) return undefined;
  return `cmd+${e.shiftKey ? 'shift+' : ''}${key}`;
}

// what a row shows: ⌘⇧J rather than cmd+shift+j
const SYMBOL: Record<string, string> = { enter: '↩', '-': '−' };
export function chordLabel(chord: Chord | null): string {
  if (!chord) return '—';
  const parts = chord.split('+');
  // a trailing '+' splits into an empty tail; the key it names is the plus sign itself
  const key = parts[parts.length - 1] === '' ? '+' : parts[parts.length - 1];
  return `⌘${parts.includes('shift') ? '⇧' : ''}${SYMBOL[key] ?? key.toUpperCase()}`;
}

// the key an action answers to now, as a hint names it; none once the action is unbound
export function keyLabel(id: ActionId, b: Bindings = {}): string | undefined {
  const chord = chordFor(id, b);
  return chord ? chordLabel(chord) : undefined;
}

export function keyTip(text: string, id: ActionId, b: Bindings = {}): string {
  const key = keyLabel(id, b);
  return key ? `${text} (${key})` : text;
}
