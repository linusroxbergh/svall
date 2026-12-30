import { useEffect, useState } from 'react';

// window widths, in CSS pixels, under which the side card lies over the work and the islands fold to their rail
export const OVERLAY_BELOW = 1100;
export const RAIL_BELOW = 900;

const query = (px: number) => `(max-width: ${px - 0.02}px)`;

// a page without media queries, as under test, is a wide window
export const narrower = (px: number, win: Window = window): boolean => win.matchMedia?.(query(px)).matches ?? false;

export function useNarrower(px: number): boolean {
  const [narrow, setNarrow] = useState(() => narrower(px));
  useEffect(() => {
    const mq = window.matchMedia?.(query(px));
    if (!mq) return;
    const read = () => setNarrow(mq.matches);
    read();
    mq.addEventListener('change', read);
    return () => mq.removeEventListener('change', read);
  }, [px]);
  return narrow;
}

type Room = { over: boolean; card?: string | undefined };

/** What a change puts the side card through while it lies over the work: away as a terminal card opens over it or the
 * window narrows under one, and back once that card closes or the window widens. */
export function sideCardStep(was: Room, now: Room): 'stow' | 'unstow' | undefined {
  if (now.over && now.card) return now.card !== was.card || !was.over ? 'stow' : undefined;
  return (was.over && !now.over) || (was.card && !now.card) ? 'unstow' : undefined;
}
