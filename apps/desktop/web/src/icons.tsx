import type { ReactNode } from 'react';

/** The size an icon is shown at, one of the --icon-* tokens; each grid has its own by default. */
export type IconSize = 'xs' | 'sm' | 'md' | 'lg';
type Grid = 10 | 12 | 24;

// one stroke weight per grid: marks on 10, glyphs on 12, icons on 24
const WEIGHT: Record<Grid, number> = { 10: 1.6, 12: 1.25, 24: 1.6 };
const SIZE: Record<Grid, IconSize> = { 10: 'xs', 12: 'sm', 24: 'md' };

export const Crown = () => (
  <i className="leader-crown" role="img" aria-label="Leader" data-tip="Leader">
    <Svg grid={12} fill><path d="M.5 2.5 4 5l2-4 2 4 3.5-2.5L10 9H2zM2 10h8v1H2z" /></Svg>
  </i>
);

export const ArchiveBox = ({ size }: Props) => <Svg grid={24} size={size}><path d="M3 4h18v4H3zM5 8v12h14V8M10 12h4" /></Svg>;
export const Isles = ({ size }: Props) => <Svg grid={24} size={size}><path d="M2 16q3-4 6-4l3-4h3l3 4 3 2 2 2M2 19q2-2 5 0t5 0 5 0 5 0M8 12 6 5 3 8m3-3 4 1" /></Svg>;

type Props = { size?: IconSize };

function Svg({ grid, size, fill, className, dir, children }: Props & { grid: Grid; fill?: boolean; className?: string; dir?: string; children: ReactNode }) {
  return (
    <svg className={`icon-${size ?? SIZE[grid]}${className ? ` ${className}` : ''}`} data-dir={dir} viewBox={`0 0 ${grid} ${grid}`} aria-hidden="true"
      fill={fill ? 'currentColor' : 'none'} stroke={fill ? undefined : 'currentColor'} strokeWidth={fill ? undefined : WEIGHT[grid]}
      strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

/** Every expand, collapse, next and back control points with this: drawn pointing down, icons.css turns it to its dir. */
export const Caret = ({ dir, size }: Props & { dir: 'up' | 'down' | 'left' | 'right' }) => (
  <Svg grid={10} size={size} className="caret" dir={dir}><path d="M2 3.5 5 6.5 8 3.5" /></Svg>
);

export const Check = ({ size }: Props) => <Svg grid={10} size={size}><path d="M1.7 5.32 3.9 7.52 8.3 2.52" /></Svg>;

const DOT = <circle cx="5" cy="5" r=".9" fill="currentColor" stroke="none" />;
const MARK = {
  ok: <path d="M1.7 5.32 3.9 7.52 8.3 2.52" />,
  fail: <path d="M2.5 2.5l5 5M7.5 2.5l-5 5" />,
  warn: <><path d="M5 1.9v3.6" /><circle cx="5" cy="8" r=".9" fill="currentColor" stroke="none" /></>,
  todo: <circle cx="5" cy="5" r="2.6" />,
  start: DOT,
  skip: <path d="M3 5h4" />,
  blocked: <><circle cx="5" cy="5" r="3.6" /><path d="M2.5 7.5l5-5" /></>,
};
export type MarkStatus = keyof typeof MARK;

/** How a step stands, in every list of steps: done, failed, wanting a look, still to come, started or skipped; a sheet that cannot go yet is blocked. */
export const Mark = ({ status, size }: Props & { status: MarkStatus }) => <Svg grid={10} size={size}>{MARK[status]}</Svg>;

export const Close = ({ size }: Props) => <Svg grid={12} size={size}><path d="M3 3l6 6M9 3 3 9" /></Svg>;

export const Trash = ({ size }: Props) => <Svg grid={12} size={size}><path d="M2.25 3.5h7.5M4.75 3.5V2.25h2.5V3.5M3.5 3.5l.5 6.25h4l.5-6.25" /></Svg>;

export const Copy = ({ size }: Props) => <Svg grid={12} size={size}><rect x="4.25" y="4.25" width="5.75" height="5.75" rx="1" /><path d="M7.75 2.25H3.25a1 1 0 0 0-1 1v4.5" /></Svg>;

export const Plus = ({ size }: Props) => <Svg grid={12} size={size}><path d="M6 2.5v7M2.5 6h7" /></Svg>;

export const Minus = ({ size }: Props) => <Svg grid={12} size={size}><path d="M2.5 6h7" /></Svg>;

export const Edit = ({ size }: Props) => <Svg grid={12} size={size}><path d="M8 2.5 9.5 4 4.5 9 2.5 9.5 3 7.5zM6.8 3.7l1.5 1.5" /></Svg>;

// a turn clockwise, and its mirror
export const Reload = ({ size }: Props) => (
  <Svg grid={12} size={size}><path d="M9.75 6.3A3.75 3.75 0 1 1 6 2.55a3.75 3.75 0 0 1 2.87 1.34M9.04 1.9l-.17 1.99-1.99-.17" /></Svg>
);

export const Reset = ({ size }: Props) => (
  <Svg grid={12} size={size}><path d="M2.25 6.3A3.75 3.75 0 1 0 6 2.55a3.75 3.75 0 0 0-2.87 1.34M2.96 1.9l.17 1.99 1.99-.17" /></Svg>
);

// a hooked arrow: back to where a walk started
export const Return = ({ size }: Props) => <Svg grid={12} size={size}><path d="M4.5 2 2 4.5 4.5 7M2 4.5h5.25a2.75 2.75 0 0 1 0 5.5H6" /></Svg>;

// a terminal's Return, Tab and Shift-Tab keys
export const Enter = ({ size }: Props) => <Svg grid={12} size={size}><path d="M9.5 2.5v3.5a1.5 1.5 0 0 1-1.5 1.5H2.5M4.75 5.25 2.5 7.5l2.25 2.25" /></Svg>;

export const Tab = ({ size }: Props) => <Svg grid={12} size={size}><path d="M1.5 6h7M6.25 3.75 8.5 6 6.25 8.25M10.5 3v6" /></Svg>;

export const ShiftTab = ({ size }: Props) => <Svg grid={12} size={size}><path d="M10.5 6h-7M5.75 3.75 3.5 6l2.25 2.25M1.5 3v6" /></Svg>;

export const Keyboard = ({ size }: Props) => (
  <Svg grid={12} size={size}><rect x="1.25" y="3" width="9.5" height="6.5" rx="1.25" /><path d="M3.5 5h.01M5.25 5h.01M7 5h.01M8.75 5h.01M4 7.5h4" /></Svg>
);

export const Arrow = ({ dir, size }: Props & { dir: 'up' | 'down' }) => (
  <Svg grid={12} size={size}><path d={dir === 'up' ? 'M6 9.5v-7M2.75 5.75 6 2.5l3.25 3.25' : 'M6 2.5v7M2.75 6.25 6 9.5l3.25-3.25'} /></Svg>
);

export const Backspace = ({ size }: Props) => (
  <Svg grid={12} size={size}><path d="M4.2 2.75h5.55a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1H4.2L1.25 6zM5.75 4.75l2.5 2.5M8.25 4.75l-2.5 2.5" /></Svg>
);

// fill the window, and back to the card
export const Expand = ({ size }: Props) => <Svg grid={12} size={size}><path d="M7 2.5h2.5V5M9.5 2.5 6.75 5.25M5 9.5H2.5V7M2.5 9.5l2.75-2.75" /></Svg>;

export const Shrink = ({ size }: Props) => (
  <Svg grid={12} size={size}><path d="M9.5 2.5 6.75 5.25M6.75 2.75v2.5h2.5M2.5 9.5l2.75-2.75M5.25 9.25v-2.5h-2.5" /></Svg>
);

export const More = ({ size }: Props) => (
  <Svg grid={12} size={size} fill><circle cx="2.5" cy="6" r=".95" /><circle cx="6" cy="6" r=".95" /><circle cx="9.5" cy="6" r=".95" /></Svg>
);

/** A window's resize corner: three diagonal strokes, the longest at the corner. */
export const Corner = ({ size }: Props) => <Svg grid={10} size={size}><path d="M9 3 3 9M9 5.5 5.5 9M9 8l-1 1" /></Svg>;

export const Grip = ({ size }: Props) => (
  <Svg grid={12} size={size} fill>
    <circle cx="4" cy="2" r="1.2" /><circle cx="8" cy="2" r="1.2" /><circle cx="4" cy="6" r="1.2" />
    <circle cx="8" cy="6" r="1.2" /><circle cx="4" cy="10" r="1.2" /><circle cx="8" cy="10" r="1.2" />
  </Svg>
);

export const Star = ({ on, size }: Props & { on: boolean }) => (
  <Svg grid={12} size={size}><path fill={on ? 'currentColor' : 'none'} d="M6 1.4 7.18 4.78l3.58.08-2.86 2.16 1.04 3.43L6 8.4l-2.94 2.05 1.04-3.43-2.86-2.16 3.58-.08z" /></Svg>
);

// two arrows passing: the scribe placing robots
export const Place = ({ size }: Props) => <Svg grid={12} size={size}><path d="M1.5 4h7.5M7 1.8 9.5 4 7 6.2M10.5 8H3M5 5.8 2.5 8 5 10.2" /></Svg>;

export const Pr = ({ size }: Props) => (
  <Svg grid={12} size={size}>
    <circle cx="3" cy="2.7" r="1.35" /><circle cx="3" cy="9.3" r="1.35" /><circle cx="9" cy="9.3" r="1.35" />
    <path d="M3 4.1v3.8M9 7.9V5.3c0-.9-.6-1.5-1.5-1.5H5.4M6.7 2.3 5.3 3.8l1.4 1.5" />
  </Svg>
);

export const Bot = ({ size }: Props) => (
  <Svg grid={12} size={size} fill>
    <path fillRule="evenodd" d="M3.4 4.1h5.2a1.8 1.8 0 0 1 1.8 1.8v3.4a1.8 1.8 0 0 1-1.8 1.8H3.4a1.8 1.8 0 0 1-1.8-1.8V5.9a1.8 1.8 0 0 1 1.8-1.8zM3.7 7.5a1 1 0 1 0 2 0a1 1 0 1 0-2 0zM6.3 7.5a1 1 0 1 0 2 0a1 1 0 1 0-2 0zM5.45 4.1V2.8h1.1v1.3zM5 1.85a1 1 0 1 0 2 0a1 1 0 1 0-2 0zM.5 6.5h1.1v2.2H.5zM10.4 6.5h1.1v2.2h-1.1z" />
  </Svg>
);

/** A question the robot saved for you. */
export const Ask = ({ size }: Props) => <Svg grid={12} size={size}><path d="M2.6 2h6.8a1.2 1.2 0 0 1 1.2 1.2v4a1.2 1.2 0 0 1-1.2 1.2H5.4L3 10.2V8.4h-.4a1.2 1.2 0 0 1-1.2-1.2v-4A1.2 1.2 0 0 1 2.6 2z" /></Svg>;

/** Islands packed together: the map's Arrange. */
export const Arrange = ({ size }: Props) => (
  <Svg grid={12} size={size}><rect x="1.5" y="1.5" width="4" height="4" rx="1" /><rect x="6.5" y="1.5" width="4" height="4" rx="1" /><rect x="1.5" y="6.5" width="4" height="4" rx="1" /><rect x="6.5" y="6.5" width="4" height="4" rx="1" /></Svg>
);

export const Search = ({ size }: Props) => <Svg grid={12} size={size}><circle cx="5.2" cy="5.2" r="3.5" /><path d="m7.8 7.8 2.6 2.6" /></Svg>;

export const Eye = ({ size }: Props) => (
  <Svg grid={12} size={size}>
    <path d="M.9 6C2.2 3.7 3.9 2.6 6 2.6s3.8 1.1 5.1 3.4C9.8 8.3 8.1 9.4 6 9.4S2.2 8.3.9 6z" />
    <circle cx="6" cy="6" r="1.65" fill="currentColor" stroke="none" />
  </Svg>
);

export const Shell = ({ size }: Props) => <Svg grid={12} size={size}><path d="M2.5 3.5 5 6 2.5 8.5M6.5 8.5h3" /></Svg>;

export const Hand = ({ size }: Props) => (
  <Svg grid={12} size={size}>
    <path d="M4.75 6.75v-3.9a.8.8 0 0 1 1.6 0v3.3M6.35 5.75v-3.7a.8.8 0 0 1 1.6 0v3.7M7.95 5.75v-2.9a.8.8 0 0 1 1.6 0v4.3c0 2.2-1.4 3.6-3.3 3.6-1.2 0-2-.6-2.6-1.6L2.55 7.55a.75.75 0 0 1 1.2-.9l1 1" />
  </Svg>
);

/** A worker's rack: the machine a robot runs on, or moves to. */
export const Machine = ({ size }: Props) => (
  <Svg grid={12} size={size}>
    <rect x="1.6" y="1.7" width="8.8" height="3.6" rx="1.1" /><rect x="1.6" y="6.7" width="8.8" height="3.6" rx="1.1" />
    <circle cx="3.9" cy="3.5" r=".6" fill="currentColor" stroke="none" /><circle cx="3.9" cy="8.5" r=".6" fill="currentColor" stroke="none" />
  </Svg>
);

export const Mac = ({ size }: Props) => <Svg grid={12} size={size}><rect x="2.3" y="2.45" width="7.4" height="5.2" rx=".9" /><path d="M1.1 9.55h9.8" /></Svg>;

export const Hint = ({ size }: Props) => (
  <Svg grid={12} size={size}><circle cx="6" cy="6" r="4.75" /><path d="M6 5.6v2.9" /><circle cx="6" cy="3.8" r=".7" fill="currentColor" stroke="none" /></Svg>
);

export const Moon = ({ size }: Props) => <Svg grid={12} size={size}><path d="M9.82 7.4A4 4 0 0 1 4.57 2.15a4 4 0 1 0 5.25 5.25Z" /></Svg>;

export const Phone = ({ size }: Props) => <Svg grid={24} size={size}><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M10.5 18.5h3" /></Svg>;

export const Meter = ({ size }: Props) => (
  <Svg grid={24} size={size}><circle cx="12" cy="12" r="9" /><path d="M12 12V3a9 9 0 0 1 9 9Z" fill="currentColor" stroke="none" /></Svg>
);

export const Pulse = ({ size }: Props) => <Svg grid={24} size={size}><path d="M3 12h4l2.5-6 5 12 2.5-6h4" /></Svg>;

export const Feedback = ({ size }: Props) => <Svg grid={24} size={size}><path d="M4 4.5h16v11H10l-5 4v-4H4z" /></Svg>;

export const Gear = ({ size }: Props) => (
  <Svg grid={24} size={size}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </Svg>
);

export const Update = ({ size }: Props) => (
  <Svg grid={24} size={size}><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14" /></Svg>
);

// a pane divided in two, the half it gains filled in
export const Split = ({ size }: Props) => (
  <Svg grid={24} size={size}>
    <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" /><rect x="13" y="7" width="6.5" height="10" rx="1.2" fill="currentColor" stroke="none" />
  </Svg>
);

// the half a pane gives back, crossed out
export const Unsplit = ({ side, size }: Props & { side: 'left' | 'right' }) => {
  const x = side === 'left' ? 4.5 : 14;
  return (
    <Svg grid={24} size={size}>
      <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" /><path d={`M12 4.5v15M${x} 9l5.5 6M${x + 5.5} 9l-5.5 6`} />
    </Svg>
  );
};

// the panes a robot's card shows, as their tabs draw them where the words do not fit
export const Globe = ({ size }: Props) => (
  <Svg grid={12} size={size}><circle cx="6" cy="6" r="4.5" /><path d="M1.5 6h9M6 1.5c-2.4 2.6-2.4 6.4 0 9M6 1.5c2.4 2.6 2.4 6.4 0 9" /></Svg>
);

export const Folder = ({ size }: Props) => <Svg grid={12} size={size}><path d="M1.5 3.25c0-.4.3-.75.75-.75h2.5l1 1.25h4c.4 0 .75.35.75.75v4.75c0 .4-.35.75-.75.75h-7.5a.75.75 0 0 1-.75-.75z" /></Svg>;

export const Diff = ({ size }: Props) => <Svg grid={12} size={size}><path d="M6 1.75v4.5M3.75 4h4.5M3.75 9.75h4.5" /></Svg>;

export const Bubble = ({ size }: Props) => <Svg grid={12} size={size}><path d="M2 2.5h8v5.5H5.25L3 10V8H2z" /></Svg>;
