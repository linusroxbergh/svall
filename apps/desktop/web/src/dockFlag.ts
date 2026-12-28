import type { Bridge } from './bridge.js';
import { seedNum } from './map/coast.js';
import { directoryName } from './selectors.js';
import type { Settings } from './settings.js';
import type { AppState, AppStore } from './store/index.js';

const palette = ['Moss', 'Mint', 'Sky', 'Aqua', 'Lilac', 'Rose', 'Apricot', 'Coral', 'Sun'];
export function flagColours() {
  const style = getComputedStyle(document.documentElement);
  return palette.map((label) => ({ label, value: style.getPropertyValue('--flag-' + label.toLowerCase()).trim() }));
}

// The directory stays put on rename, so the colour does too. Only automatic initials follow the name.
export function dockFlag(home: string, name: string | undefined, settings: Settings, multipleFleets = false) {
  const profile = directoryName(home);
  const label = name ?? (profile === 'private' && !multipleFleets ? '' : profile);
  const initials = settings.dockInitials ?? label.split('-').filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
  const colour = settings.dockColour ?? flagColours()[Math.floor(seedNum(profile) * palette.length)].value;
  return { initials, colour };
}

export function followDockFlag(store: AppStore, bridge: Bridge) {
  const apply = (s: AppState) => {
    const home = s.shell?.home ?? window.__svallHome;
    const name = s.loaded ? s.fleet.name : window.__svallFleetName;
    if (home) bridge.send({ type: 'dock.flag', ...dockFlag(home, name, s.settings, s.multipleFleets) });
  };
  apply(store.getState());
  store.subscribe((s, prev) => {
    if (s.loaded !== prev.loaded || s.fleet.name !== prev.fleet.name || s.shell?.home !== prev.shell?.home || s.multipleFleets !== prev.multipleFleets ||
        s.settings.dockInitials !== prev.settings.dockInitials || s.settings.dockColour !== prev.settings.dockColour) apply(s);
  });
}
