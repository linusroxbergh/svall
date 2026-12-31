import { useEffect, useRef, useState } from 'react';
import { app } from '../boot.js';
import { rectOf } from '../bridge.js';
import { useApp } from '../hooks.js';
import { RobotPanes } from '../RobotPanes.js';
import { useHalfGrip } from '../halfGrip.js';
import { Corner, Crown, Close, Expand, Shrink } from '../icons.js';
import { statusOf } from '../selectors.js';
import { clampHalf, HALF_CARD_RANGE } from '../store/index.js';
import { theme } from '../theme.js';
import { cardRect } from './card.js';

type Props = { id: string; host: { w: number; h: number }; top?: number; left?: number };

export function TerminalCard({ id, host, top = 0, left = 0 }: Props) {
  const c = useApp((s) => s.fleet.robots[id]);
  const machines = useApp((s) => s.fleet.machines);
  const via = useApp((s) => s.via);
  const size = useApp((s) => s.cardSize);
  const half = useApp((s) => s.halfCard);
  const opacity = useApp((s) => (size === 'full' ? s.settings.fullOpacity : s.settings.cardOpacity));
  const rect = cardRect({ size, win: host, half, top, left });
  const ref = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(true);
  const { resizing, grip } = useHalfGrip(() => app.store.getState().halfCard, (v, persist) => app.store.getState().setHalfCard(v, persist), () => host);

  // the card eases to a new size in CSS; the surface follows the body per frame until the transition ends
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setSettled(false);
    const start = performance.now();
    let raf = 0;
    const step = () => {
      for (const body of el.querySelectorAll<HTMLElement>('[data-testid="surface"]')) {
        const key = body.dataset.term;
        if (!key || !app.store.getState().terminals[key]) continue;
        app.manager().move(key, rectOf(body));
      }
      const web = el.querySelector<HTMLElement>('[data-testid="browser-surface"]');
      const tab = web?.dataset.tab;
      if (web && tab && app.store.getState().webviews[tab]) app.browser().move(tab, rectOf(web));
      if (performance.now() - start < theme.card.easeMs + 20) raf = requestAnimationFrame(step); else setSettled(true);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [id, rect.x, rect.y, rect.width, rect.height]);

  if (!c) return null;
  const status = statusOf(c, { machines }, via);
  return (
    // a wheel and a double click inside the card are the card's: the map under it pans on one and makes an island on the other
    <div ref={ref} className="terminal-card panel" data-testid="terminal-card" data-robot={id} data-size={size} data-settled={settled} data-resizing={resizing}
      onWheel={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      <div className="card-body">
        <RobotPanes key={id} id={id} opacity={opacity} width={rect.width - 2} room={host.w - left - 2}
          lead={<span className="tname-row"><i className="sdot" data-status={status} /><span className="tname">{c.leader && <Crown />}{c.name}</span></span>}
          trail={
            <span className="tctl">
              <button className="ib bar ticon" data-testid="card-size" data-tip={size === 'half' ? 'Fill the window' : 'Back to half size'}
                aria-label={size === 'half' ? 'Fill the window' : 'Back to half size'} onClick={() => app.store.getState().toggleCardSize()}>{size === 'half' ? <Expand size="lg" /> : <Shrink size="lg" />}</button>
              <button className="ib bar tx" data-testid="card-close" data-tip="Close terminal" aria-label="Close terminal"
                onClick={() => app.store.getState().closeCard()}><Close size="lg" /></button>
            </span>
          } />
      </div>
      {size === 'half' && (
        // the native terminal fills the body and is drawn over the web page, so the grip needs a rail of its own
        <div className="card-foot">
          <i className="card-grip" data-testid="card-grip" data-tip="Drag to resize" {...grip} role="separator" tabIndex={0} aria-label="Resize the terminal, wider or taller"
            aria-valuenow={Math.round(half.w * 100)} aria-valuemin={Math.round(HALF_CARD_RANGE.min * 100)} aria-valuemax={Math.round(HALF_CARD_RANGE.max * 100)}
            aria-valuetext={`${Math.round(half.w * 100)}% of the map wide, ${Math.round(half.h * 100)}% tall`}
            onKeyDown={(e) => {
              const [dw, dh] = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key] ?? [0, 0];
              if (!dw && !dh) return;
              e.preventDefault();
              e.stopPropagation();
              const step = e.shiftKey ? 0.08 : 0.02;
              app.store.getState().setHalfCard({ w: clampHalf(half.w + dw * step), h: clampHalf(half.h + dh * step) });
            }}><Corner /></i>
        </div>
      )}
    </div>
  );
}
