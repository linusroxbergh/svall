import { app } from './boot.js';
import { useApp } from './hooks.js';
import { SIDE_WIDTH_RANGE } from './store/index.js';
import { useWidthGrip } from './widthGrip.js';

const LABEL = { sidebar: 'Resize the sidebar', card: 'Resize the side card' };

/** The handle on a sidebar's inner edge; the width follows the pointer and is written to storage on release. */
export function SideGrip({ side }: { side: 'sidebar' | 'card' }) {
  const grip = useWidthGrip(() => app.store.getState().sideWidths[side], (from, dx) => {
    const widths = app.store.getState().sideWidths;
    // the card grows leftwards, away from the pointer's own direction
    app.store.getState().setSideWidths({ ...widths, [side]: from + dx * (side === 'sidebar' ? 1 : -1) }, false);
  }, () => app.store.getState().setSideWidths(app.store.getState().sideWidths));
  const width = useApp((s) => s.sideWidths[side]);
  return <i className="width-grip" data-testid={`side-drag-${side}`} role="separator" tabIndex={0}
    aria-valuenow={width} aria-valuemin={SIDE_WIDTH_RANGE[side].min} aria-valuemax={SIDE_WIDTH_RANGE[side].max} aria-orientation="vertical" aria-label={LABEL[side]} data-tip="Drag to resize" {...grip} />;
}
