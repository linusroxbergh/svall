import { app } from './boot.js';
import { panelPx, useApp } from './hooks.js';
import { DEFAULT_SETTINGS } from './settings.js';
import { SIDE_WIDTH_RANGE } from './store/index.js';
import { useWidthGrip } from './widthGrip.js';

const LABEL = { sidebar: 'Resize the islands', card: 'Resize the side card' };

/** The handle on a sidebar's inner edge; the width follows the pointer and is written to storage on release. */
export function SideGrip({ side }: { side: 'sidebar' | 'card' }) {
  // the pointer moves in the page's pixels, which the stored width counts at the default zoom; a drag starts from the width shown
  const scale = () => app.store.getState().settings.zoom / DEFAULT_SETTINGS.zoom;
  const grip = useWidthGrip(() => { const s = app.store.getState(); return panelPx(side, s.sideWidths[side], s.settings.zoom) * scale(); }, (from, dx) => {
    const widths = app.store.getState().sideWidths;
    // the card grows leftwards, away from the pointer's own direction
    app.store.getState().setSideWidths({ ...widths, [side]: from + dx * scale() * (side === 'sidebar' ? 1 : -1) }, false);
  }, () => app.store.getState().setSideWidths(app.store.getState().sideWidths));
  const width = useApp((s) => s.sideWidths[side]);
  return <i className="width-grip" data-testid={`side-drag-${side}`} role="separator" tabIndex={0}
    aria-valuenow={width} aria-valuemin={SIDE_WIDTH_RANGE[side].min} aria-valuemax={SIDE_WIDTH_RANGE[side].max} aria-orientation="vertical" aria-label={LABEL[side]} data-tip="Drag to resize" {...grip} />;
}
