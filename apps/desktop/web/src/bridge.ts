import type { AgentKind, ContextItem, FleetEntry, LimitsOffer, SetupRow } from '@svall/protocol';

export type Rect = { x: number; y: number; width: number; height: number };
// via: for a robot placed on another machine, the ssh destination and master socket that reach it
type Hop = { ssh: string; controlSocket: string };
// `via`, the master the fleet's home reaches a worker over; `master`, this machine's daemon's to a far home, the first hop of a terminal there
export type Attach = { socket: string; session: string; tmux: string; machine?: string; via?: Hop; master?: Hop };
// a terminal on another machine: an ssh to `ssh`, `type` typed at its prompt, and `forward` a port of this Mac's
// loopback that reaches the same port there
export type MachineTerm = { ssh: string; type?: string; forward?: number };
export type Connection = { host: string; port: number; token: string };
// a file dropped, or an image pasted, into a terminal: its name, its size, and the token the shell serves its parts under
export type DropFile = { token: string; name: string; bytes: number; folder: boolean };
// served with the bundled page: under SVALL_DEV_URL no svall scheme answers, and a far drop says it could not be read
export const DROP_URL = 'svall://app/__drop/';
// what the Mac menu bar's titles follow: whether each panel is up, and a card open for Close and the browser
export type MenuState = { view: 'map' | 'board'; sides: boolean; sideCard: boolean; resources: boolean; browser: boolean; card: boolean };
// what only the native shell can see: the fleet's home, the tail of its daemon log, installed apps
// ghosttyKeys: the chords the user spends in their own Ghostty config, so the app can leave them alone
// bindings: this Mac's one record of the keys as its file reads, absent until there is one
// `machine`: this machine's id, once a daemon or the CLI has made it
export type ShellInfo = { home: string; log: string[]; op: boolean; ghosttyKeys?: Record<string, string>; bindings?: Record<string, unknown>; machine?: string };
// what macOS allows for banners: unknown until the app has asked
export type NotifyPermission = 'unknown' | 'denied' | 'granted';

// the machines robots run on: what the shell may run `svall host …` for, and with what
export type HostOp = 'add' | 'doctor' | 'upgrade' | 'rollback' | 'remove' | 'home' | 'home-retry' | 'home-abort' | 'home-crew' | 'join';
// interrupt: a person chose that what mission control's robots run is interrupted
// id: what the command names a far home's machine by, as this Mac's registry could hold its name for another
// limits: what a join leaves the fleet of its home, as `--limits` takes it, or `none`
export type HostArgs = { name: string; id?: string; ssh?: string; forget?: boolean; asHome?: boolean; interrupt?: boolean; limits?: string };
export type StepStatus = 'start' | 'ok' | 'warn' | 'fail' | 'skip';
// run: a next command toward `action`'s fix, for the user to run on the machine; more steps may remain;
// forward: the port its login waits on there; tick: what a row of the mirror's report copies once ticked
// say: what the window shows in place of `action`, where a button stands for the command; raw: what a tool said, word for word;
// offer: the machine's size and the limits to ask its fleet to keep to, while none is set
export type HostStep = {
  step: string; status: StepStatus; detail?: string; action?: string; run?: string; say?: string; forward?: number; tick?: SetupRow['tick']; gap?: SetupRow['gap']; here?: SetupRow['here']; raw?: string;
  offer?: LimitsOffer;
};
// one machine as `svall host list --json` gives it: no ssh for this Mac, and its last check
export type MachineRow = {
  // far: a machine of the far home this fleet follows, `ssh` as that home reaches it; current: its last check found it on the release `svall` runs here
  name: string; id: string; ssh?: string; platform: string; dialedBy?: string; unreadWorker?: string; far?: true; current?: true;
  check?: { at: number; failed: number; warned: number; release?: string };
};

export type ToShell =
  | { type: 'connection' }
  | { type: 'term.show'; id: string; rect: Rect; attach?: Attach; machine?: MachineTerm; opacity?: number }
  | { type: 'term.move'; id: string; rect: Rect }
  | { type: 'term.hide'; id: string }
  | { type: 'term.close'; id: string }
  | { type: 'term.focus'; id?: string }
  // where a drop landed, typed into the terminal as a drop is
  | { type: 'term.type'; id: string; paths: string[] }
  | { type: 'browser.show'; tab: string; rect: Rect; url?: string; focus?: boolean }
  | { type: 'browser.move'; tab: string; rect: Rect }
  | { type: 'browser.hide'; tab: string }
  | { type: 'browser.close'; tab: string }
  | { type: 'browser.load'; tab: string; url: string }
  | { type: 'browser.go'; tab: string; action: 'back' | 'forward' | 'reload' | 'stop' }
  // the tab reloads once the cookies are in
  | { type: 'browser.importCookies'; tab?: string }
  | { type: 'browser.fill'; tab: string }
  | { type: 'browser.focus'; tab: string }
  // the rects the page draws overlays into, which the surfaces above it give up; presses in a passive one stay with the surface
  | { type: 'shell.cutout'; rects: Rect[]; passive: Rect[] }
  | { type: 'keys.register'; chords: string[] }
  | { type: 'keys.capture'; on: boolean }
  // the chord that quits, for the shell's menu and for a page too stuck to hear it; none leaves quitting unbound
  | { type: 'keys.quit'; chord?: string }
  | { type: 'keys.save'; bindings: Record<string, string | null> }
  | { type: 'openUrl'; url: string }
  // what acts on this machine's own disk names the machine the path is on, and the shell answers local.unavailable for any other
  | { type: 'openFolder'; path: string; machine?: string }
  | { type: 'reveal'; path: string; machine?: string }
  // a file the editor cannot show: a picture, PDF or film in its own app, text in the text editor, anything else in Finder
  | { type: 'openFile'; path: string; machine?: string }
  | { type: 'openInBrowser'; path: string; machine?: string }
  | { type: 'copy'; text: string }
  // a line for the app's log, as each toast's words and tone, which a toast too brief to read leaves behind
  | { type: 'log'; text: string }
  | { type: 'openConfig'; which: 'ghostty' | 'fleet' }
  | { type: 'zoom'; factor: number; fontDelta: number }
  // a banner in Notification Center; a new one for the same session key replaces the last
  | { type: 'notify.post'; key: string; title: string; body: string; sound: boolean; actions: boolean; promptId?: string }
  | { type: 'notify.remove'; key: string }
  | { type: 'notify.enable' }
  | { type: 'notify.settings' }
  // brings up Sparkle's window for the update update.available named
  | { type: 'update.install' }
  // the shell runs the bundled svall for one host operation at a time, and stops it on cancel
  | { type: 'host.start'; op: HostOp; args: HostArgs }
  | { type: 'host.cancel' }
  // `svall host list`, answered by host.machines
  | { type: 'host.list' }
  // the files a quit would drop, by name, once the docs waiting to be written are, and the agents it would stop mid-task
  | { type: 'quit.answer'; unsaved: string[]; working: number; placed?: number; home?: string; frozenFor?: string; movingHere?: true; callsOff?: string }
  // the fleet has stopped, or could not be asked to
  | { type: 'quit.stopped'; ok: boolean }
  // brings up the window open on another fleet, or opens one; quit then leaves that window alone
  | { type: 'openFleet'; home: string; quit?: boolean }
  // the fleet was renamed, and the window title follows
  | { type: 'retitle' }
  | { type: 'dock.flag'; initials: string; colour: string }
  // the window's content size in points, its top left corner staying put
  | { type: 'window.size'; width: number; height: number }
  | { type: 'setup.plan' }
  | { type: 'setup.login'; agent: AgentKind }
  | { type: 'setup.run'; agents: AgentKind[]; found: AgentKind[]; projects: string; mainAgent: AgentKind; firstProject?: string; scribe: boolean; svallPermissions: boolean; newRobotStart: 'agent' | 'shell' }
  // this Mac set up to join a fleet on a server next, its agents as saved; answered as setup.run is
  | { type: 'setup.join'; svallPermissions: boolean }
  // a native folder picker opened at `start`, answered by folder.picked unless cancelled
  | { type: 'folder.pick'; start: string; machine?: string }
  // keeps the Mac from idle-sleeping under this reason; none lets go
  | { type: 'awake'; reason?: string }
  // the menu bar: the chord each action is on by its name in keys.ts, and the state its titles follow
  | { type: 'menu.state'; chords: Record<string, string>; state: MenuState }
  // the fleets File lists, or why it lists none
  | { type: 'menu.fleets'; fleets: FleetEntry[]; note?: string };

export type FromShell =
  | { type: 'connection'; host: string; port: number; token: string }
  | { type: 'host.step'; op: HostOp; event: HostStep }
  | { type: 'host.done'; op: HostOp; code: number }
  // the registry, read again after every host operation too; `error` when it could not be read
  | { type: 'host.machines'; machines: MachineRow[]; error?: string }
  | ({ type: 'shell.info' } & ShellInfo)
  // the Mac's record again, as this window comes to the front
  | { type: 'keys.record'; bindings: Record<string, unknown> }
  | { type: 'key'; chord: string }
  | { type: 'term.exited'; id: string }
  | { type: 'term.failed'; id: string; reason: string }
  | { type: 'term.focused'; id: string }
  // a link followed in a terminal, for the robot's own browser
  | { type: 'term.openUrl'; id: string; url: string; x: number; y: number }
  // error: what stopped the last navigation, empty once one gets somewhere
  | { type: 'browser.state'; tab: string; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; error?: string }
  | { type: 'browser.opened'; from: string; tab: string; url: string }
  | { type: 'browser.closed'; tab: string }
  // a press that landed on a surface instead of the page, while an overlay held a cutout
  | { type: 'shell.pressedAway' }
  | { type: 'app.active'; active: boolean }
  | { type: 'ghostty.configErrors'; errors: string[] }
  | { type: 'drag.over'; x: number; y: number }
  | { type: 'drag.exit' }
  | { type: 'drag.drop'; paths: string[]; x: number; y: number }
  // files dropped, or an image pasted, into a terminal attached to another machine, each read in parts at DROP_URL + its token
  | { type: 'term.drop'; id: string; files: DropFile[] }
  | { type: 'notify.permission'; state: NotifyPermission }
  // the version a scheduled check found, empty when none waits
  | { type: 'update.available'; version: string }
  // a banner was clicked, or answered from its buttons; promptId is the question it showed
  | { type: 'notify.open'; key: string }
  | { type: 'notify.action'; key: string; action: 'approve' | 'deny'; promptId: string }
  | { type: 'setup.result'; step: 'plan' | 'run'; ok: boolean; json: string }
  | { type: 'folder.picked'; path: string }
  // a local action named another machine than this one, or none where this one has an id
  | { type: 'local.unavailable'; machine: string }
  // the app is about to quit and waits for a quit.answer
  | { type: 'quit.ask' }
  // the quit goes ahead: the fleet stops, and the shell waits for quit.stopped
  | { type: 'quit.stop' }
  // File is opening, and lists the fleets afresh
  | { type: 'menu.ask' }
  // a menu bar command, by its action's name in keys.ts, or shortcuts or newFleet
  | { type: 'menu.run'; action: string }
  | { type: 'menu.openFleet'; home: string }
  | { type: 'openFleet.failed'; home: string; reason: string }
  // the page's web process has grown large while the app sat in the background, and a reload would free it
  | { type: 'memory.high' };

type Handler = (msg: FromShell) => void;
type Port = { postMessage(json: string): void };

declare global {
  interface Window {
    webkit?: { messageHandlers?: { svall?: Port } };
    __svall?: { receive(json: string): void };
  }
}

export type Bridge = { present: boolean; send(msg: ToShell): void; onMessage(h: Handler): () => void };

export function createBridge(win: Window = window): Bridge {
  const handlers = new Set<Handler>();
  const port = win.webkit?.messageHandlers?.svall;
  // a handler that throws leaves the ones after it their message
  win.__svall = { receive: (json) => {
    const msg = JSON.parse(json) as FromShell;
    for (const h of handlers) { try { h(msg); } catch (e) { console.error(e); } }
  } };
  return {
    present: Boolean(port),
    send: (msg) => port?.postMessage(JSON.stringify(msg)),
    onMessage: (h) => { handlers.add(h); return () => { handlers.delete(h); }; },
  };
}

export const rectOf = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };

// the CLI of the build whose shell shows this page; with no shell, Svall Dev's
export const shim = (): string => (globalThis.window?.__svallVariant === 'release' ? 'svall' : 'svall-dev');

// a bare host like xyz.com is a web link; any other scheme is refused
export function webUrl(input: string): string | undefined {
  const raw = input.trim();
  const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  return /^(https?|mailto):/i.test(url) ? url : undefined;
}

export function openUrl(bridge: Bridge, input: string): void {
  const url = webUrl(input);
  if (!url) return;
  if (bridge.present) bridge.send({ type: 'openUrl', url });
  else window.open(url, '_blank');
}

// a folder is shown in Finder; only the shell can do this
export function openFolder(bridge: Bridge, path: string, machine: string | undefined): void {
  if (!path.startsWith('/') || !bridge.present) return;
  bridge.send({ type: 'openFolder', path, ...(machine && { machine }) });
}

// a file is shown selected in Finder; only the shell can do this
export function revealFile(bridge: Bridge, path: string, machine: string | undefined): void {
  if (!path.startsWith('/') || !bridge.present) return;
  bridge.send({ type: 'reveal', path, ...(machine && { machine }) });
}

/** Rejects when the page's own clipboard refuses the text; the shell's copy is taken as done once sent. */
export async function copyText(bridge: Bridge, text: string): Promise<void> {
  if (bridge.present) { bridge.send({ type: 'copy', text }); return; }
  if (!navigator.clipboard) throw new Error('No clipboard here');
  await navigator.clipboard.writeText(text);
}

export function openItem(bridge: Bridge, item: ContextItem, machine: string | undefined): void {
  if (item.kind === 'folder') openFolder(bridge, item.ref, machine);
  else if (item.kind === 'file') revealFile(bridge, item.ref, machine);
  else openUrl(bridge, item.ref);
}

// the shell knows where each config lives, and creates one that is not there yet
export function openConfig(bridge: Bridge, which: 'ghostty' | 'fleet'): void {
  if (bridge.present) bridge.send({ type: 'openConfig', which });
}

export function connectionFromUrl(search: string): Connection | undefined {
  const q = new URLSearchParams(search);
  const port = Number(q.get('port'));
  const token = q.get('token');
  if (!port || !token) return undefined;
  return { host: q.get('host') ?? '127.0.0.1', port, token };
}
