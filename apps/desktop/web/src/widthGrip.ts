import { useLayoutEffect, useRef, useState } from 'react';

/** A handle that drags a width, or a height along y: `move` gets the size the press started from and how far the pointer has gone, and `persist` runs once, on release.
 *  Focused, its arrows along the axis move it a step, a long one with Shift. */
export function useWidthGrip(from: (grip: HTMLElement) => number, move: (from: number, dx: number) => void, persist: () => void, axis: 'x' | 'y' = 'x') {
  const at = (e: React.PointerEvent) => (axis === 'x' ? e.clientX : e.clientY);
  const drag = useRef<{ x: number; from: number }>(undefined);
  const end = () => {
    if (!drag.current) return;
    drag.current = undefined;
    persist();
  };
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => { drag.current = { x: at(e), from: from(e.currentTarget) }; e.currentTarget.setPointerCapture(e.pointerId); },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || e.buttons === 0) return;
      move(d.from, at(e) - d.x);
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture: end,
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      const dir = ((axis === 'x' ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 }) as Record<string, number>)[e.key];
      if (!dir) return;
      e.preventDefault();
      e.stopPropagation();
      move(from(e.currentTarget), dir * (e.shiftKey ? 64 : 16));
      persist();
    },
  };
}

type Value = { now: number; min: number; max: number; text?: string };

/** A separator's size and range as a screen reader asks for them, read off the page after each render; `ref` goes on the grip. */
export function useGripValue(read: (grip: HTMLElement) => Value) {
  const ref = useRef<HTMLElement>(null);
  const [v, setV] = useState<Value>();
  useLayoutEffect(() => {
    if (!ref.current) return;
    const r = read(ref.current);
    const next = { now: Math.round(r.now), min: Math.round(r.min), max: Math.round(r.max), ...(r.text && { text: r.text }) };
    if (JSON.stringify(next) !== JSON.stringify(v)) setV(next);
  });
  return { ref, ...(v && { 'aria-valuenow': v.now, 'aria-valuemin': v.min, 'aria-valuemax': v.max, 'aria-valuetext': v.text }) };
}
