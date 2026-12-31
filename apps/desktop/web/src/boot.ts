import { listFleets, loadMobileStatus, type Deps } from './actions.js';
import { Api, ApiError, NOT_CONNECTED } from './api.js';
import { followAwake } from './awake.js';
import { connectionFromUrl, createBridge, type Bridge, type Connection } from './bridge.js';
import { createBrowserManager, type BrowserManager } from './browser.js';
import { followDockFlag } from './dockFlag.js';
import { installDropHandlers } from './drop.js';
import { setAppStore } from './hooks.js';
import { dropBuffers } from './ide/buffers.js';
import { createRepoWatch, type RepoWatch } from './ide/watch.js';
import { followBindings, installKeyHandlers } from './keyboard.js';
import { followFleetUpgrade } from './fleetUpgrade.js';
import { followLandings, logToasts } from './landings.js';
import { followLimitsAsk, limitHit } from './limitsAsk.js';
import { followMenu } from './menu.js';
import { followNotifications } from './notifications.js';
import { followMemory, followQuit } from './quit.js';
import { followResources, reloadResources } from './resources/load.js';
import { directoryName } from './selectors.js';
import { applyShow } from './show.js';
import { applyZoom } from './settings.js';
import { followFleet } from './store/fleet.js';
import { createAppStore, localAppStorage, type AppStore } from './store/index.js';
import type { MachineId } from '@svall/protocol';
import { homeName, machineName, myMachine } from './placement.js';
import { FollowApi } from './sources.js';
import { createTerminalManager, type TerminalManager } from './terminals.js';

type AppContext = { bridge: Bridge; store: AppStore; api(): FollowApi; manager(): TerminalManager; browser(): BrowserManager; repoWatch(): RepoWatch };

// the shell names the fleet's home before the page runs, so each fleet's window keeps its own settings,
// and says when the app was opened without naming one
declare global { interface Window { __svallHome?: string; __svallFleetName?: string; __svallBare?: boolean; __svallVariant?: 'release' | 'dev' } }

const endpointOf = (c: Connection) => ({ url: `ws://${c.host}:${c.port}`, token: c.token });

function createApp(): AppContext {
  let api: FollowApi | undefined;
  let repoWatch: RepoWatch | undefined;
  let manager: TerminalManager | undefined;
  let browser: BrowserManager | undefined;
  const bridge = createBridge();
  const query = new URLSearchParams(window.location.search);
  const initialView = (['map', 'board'] as const).find((v) => v === query.get('view'));
  const store = createAppStore(localAppStorage(window.__svallHome), initialView);
  setAppStore(store);
  // one ask for the port stays pending, however many reconnects asked meanwhile; the daemon the shell starts with the
  // window writes its port within moments, so it is asked for often at first and steadily once it stays down
  let retry: ReturnType<typeof setTimeout> | undefined;
  let portlessSince: number | undefined;

  function start(conn: Connection): void {
    const a = new FollowApi(new Api(endpointOf(conn)), store, {
      // the listing's root ids are the source's, and its key does not change with the source
      onSwitch: () => { manager?.reroute(); void reloadResources({ api: a, store }); },
      onLocalBack: () => repoWatch?.resend(),
    });
    api = a;
    manager = createTerminalManager(a, bridge, store);
    repoWatch = createRepoWatch(a);
    browser = createBrowserManager(a, bridge, store);
    followResources({ api: a, store });
    a.onStatus = (status) => store.getState().setStatus(status);
    // the shell re-reads the port file, so a daemon that came back elsewhere is found
    a.onLocalLost = () => bridge.send({ type: 'connection' });
    const fleet = followFleet(a, store);
    // one show at a time, so a file the last one opens is in before the next one moves the panes
    let shows = Promise.resolve();
    a.onEvent = (e) => {
      if (e.event === 'repo.changed') { repoWatch?.emit(e.data.id); return; }
      if (e.event === 'mobile.phones') { store.getState().setPhones(e.data.phones); return; }
      if (e.event === 'machines.limitHit') { limitHit(store, e.data); return; }
      if (e.event === 'app.show') { shows = shows.then(() => applyShow({ api: a, store, bridge }, e.data)).catch((err: Error) => console.warn(`app.show: ${err.message}`)); return; }
      if (e.event === 'state.patch') fleet.patch(e.data.ops);
    };
    // a launch that named no fleet offers the others, once, when there are any; svalld's list settles it, and so does
    // its refusal off the Mac, while a list that failed or went unanswered is asked again
    let offerFleets = window.__svallBare === true;
    // An explicit launch of the private fleet needs the same count for its flag, without opening the picker.
    let checkPrivate = bridge.present && !!window.__svallHome && directoryName(window.__svallHome) === 'private' && !window.__svallFleetName;
    const checkFleets = () => {
      listFleets({ api: a, store }).then((fleets) => {
        if (!offerFleets) return;
        offerFleets = false;
        if (fleets.length > 1) store.getState().setFleetPicker('bare');
      }).catch((e: Error) => {
        if (e instanceof ApiError && e.code === 'forbidden') { offerFleets = false; checkPrivate = false; }
        console.warn(`fleets.list: ${e.message}`);
      });
    };
    // the phone tab in the corner reads the mobile status, and `svall mobile` can change it while the page is offline
    a.onOpen = () => {
      fleet.load();
      loadMobileStatus({ api: a, store });
      repoWatch?.resend();
      if (offerFleets || (checkPrivate && !store.getState().fleet.name)) checkFleets();
    };
    installKeyHandlers({ store, api: a, bridge, browser });
    if (bridge.present) followMenu({ store, api: a, bridge, browser });
    a.start();
  }

  installDropHandlers({ bridge, store, api: () => api });
  followLandings({ store, api: () => api, bridge });
  followFleetUpgrade({ store, bridge });
  logToasts({ store, bridge });
  followLimitsAsk(store);
  applyZoom(bridge, store.getState().settings.zoom);
  store.subscribe((s, prev) => { if (s.settings.zoom !== prev.settings.zoom) applyZoom(bridge, s.settings.zoom); });
  // a robot that left the fleet takes its editor buffers with it
  store.subscribe((s, prev) => { for (const id of Object.keys(prev.ide)) if (!s.ide[id]) dropBuffers(id); });
  if (bridge.present) {
    followDockFlag(store, bridge);
    followNotifications({ store, bridge, api: () => api });
    followQuit({ store, bridge, api: () => api?.local });
    followMemory({ store, bridge });
    followAwake({ store, bridge });
    followBindings({ store, bridge });
    bridge.onMessage((m) => {
      // Send Feedback… works before svalld connects, and without it
      if (m.type === 'menu.run' && m.action === 'feedback') { store.getState().toggleFeedback(true); return; }
      if (m.type === 'app.active') { store.getState().setActive(m.active); return; }
      if (m.type === 'ghostty.configErrors') { store.getState().setConfigErrors(m.errors); return; }
      if (m.type === 'shell.info') {
        store.getState().setShell({ home: m.home, log: m.log, op: m.op, ghosttyKeys: m.ghosttyKeys, bindings: m.bindings, ...(m.machine && { machine: m.machine }) });
        return;
      }
      if (m.type === 'local.unavailable') {
        const s = store.getState();
        // an id it names as this machine's is the page's stale word, and the shell has just told it again
        const on = !m.machine || m.machine === myMachine(s) ? undefined : m.machine === s.via?.home ? homeName(s.fleet, s.via) : machineName(s.fleet, m.machine as MachineId);
        if (on) s.showToast(`That file is on ${on}; this Mac cannot open it.`, 'info');
        else s.showToast('This Mac cannot open that yet; try again');
        return;
      }
      if (m.type === 'keys.record') { store.getState().adoptBindings(m.bindings); return; }
      if (m.type === 'update.available') { store.getState().setUpdate(m.version || undefined); return; }
      // this window is where the user stays, so the picker goes
      if (m.type === 'openFleet.failed') { store.getState().setFleetPicker(undefined); store.getState().showToast(`Could not open ${m.home}: ${m.reason}`); return; }
      if (m.type === 'host.step') { store.getState().hostStep(m.op, m.event); return; }
      if (m.type === 'host.done') { store.getState().hostDone(m.op, m.code); return; }
      if (m.type === 'host.machines') { store.getState().setMachines(m.machines, m.error); return; }
      if (m.type !== 'connection') return;
      if (!m.port) {
        portlessSince ??= Date.now();
        clearTimeout(retry);
        retry = setTimeout(() => bridge.send({ type: 'connection' }), Date.now() - portlessSince < 5000 ? 250 : 2000);
        return;
      }
      portlessSince = undefined;
      if (api) api.setEndpoint(endpointOf(m));
      else start(m);
    });
    bridge.send({ type: 'connection' });
  } else {
    const conn = connectionFromUrl(window.location.search);
    if (conn) start(conn);
  }

  return {
    bridge,
    store,
    api: () => { if (!api) throw new Error(NOT_CONNECTED); return api; },
    manager: () => { if (!manager) throw new Error(NOT_CONNECTED); return manager; },
    browser: () => { if (!browser) throw new Error(NOT_CONNECTED); return browser; },
    repoWatch: () => { if (!repoWatch) throw new Error(NOT_CONNECTED); return repoWatch; },
  };
}

let ctx: AppContext | undefined;
const need = (): AppContext => { if (!ctx) throw new Error('initApp() before use'); return ctx; };

/** Builds the app: the bridge, the store, the socket and everything listening on them. */
export function initApp(): AppContext {
  ctx ??= createApp();
  return ctx;
}

// every property is read from the context initApp() built
export const app: AppContext = {
  get bridge() { return need().bridge; },
  get store() { return need().store; },
  api: () => need().api(),
  manager: () => need().manager(),
  browser: () => need().browser(),
  repoWatch: () => need().repoWatch(),
};

export const deps = (): Deps => ({ api: app.api(), store: app.store, bridge: app.bridge });
