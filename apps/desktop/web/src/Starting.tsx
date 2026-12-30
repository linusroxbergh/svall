import { coastPath } from './map/coast.js';
import { State } from './State.js';
import { theme } from './theme.js';

// the app icon's island (scripts/app-icon/gen.mjs), its wave-line contours washing out from the shore while svalld starts
const W = 56, H = 51, ROOM = 30, ICON = { n: 2.3, wobble: 0.1 };
const SAND = coastPath(W, H, 'round-2', 0, ICON);
const GRASS = coastPath(W, H, 'round-2', -4, ICON);

export function IslandMark({ waves = false }: { waves?: boolean }) {
  return (
    <svg className={waves ? 'island-mark' : 'island-mark still'} viewBox={`${theme.pad - ROOM} ${theme.pad - ROOM} ${W + ROOM * 2} ${H + ROOM * 2}`} width={W + ROOM * 2} height={H + ROOM * 2} aria-hidden="true">
      {waves && [0, 1, 2].map((i) => <path key={i} className="starting-wave" d={SAND} />)}
      <path d={SAND} fill="var(--bank)" transform="translate(0,3.3)" />
      <path d={SAND} fill="var(--sand)" />
      <path d={GRASS} fill="var(--grass)" />
    </svg>
  );
}

export function Starting() {
  return <State className="starting" mark="waves" title="Starting the fleet…" />;
}
