import type { Rect } from '../bridge.js';
import { clampHalf, DEFAULT_HALF_CARD, type CardSize, type HalfCard } from '../store/index.js';

// `top` is the row above the card that stays the view's own: a full card stops under it, and a half card's top edge
// keeps CLEAR below it while its bottom edge stays where centring put it; `left` is the strip the dock rail lies over
type Opts = { size: CardSize; win: { w: number; h: number }; half?: HalfCard; top?: number; left?: number };
const CLEAR = 8;
// the narrowest half card whose head still holds the name, the pane's menu and the card's marks
export const MIN_HALF_W = 260;

export function cardRect({ size, win, half = DEFAULT_HALF_CARD, top = 0, left = 0 }: Opts): Rect {
  if (size === 'full') return { x: left, y: top, width: Math.max(0, win.w - left), height: Math.max(0, win.h - top) };
  const width = Math.min(win.w - left, Math.max(MIN_HALF_W, Math.round(win.w * clampHalf(half.w)))), height = Math.round(win.h * clampHalf(half.h));
  const y = Math.round((win.h - height) / 2), floor = top > 0 ? top + CLEAR : 0;
  return { x: Math.max(left, Math.round((win.w - width) / 2)), y: Math.max(y, floor), width, height: height - Math.max(0, floor - y) };
}

// the grip drags the card's bottom-right corner and the card stays centred, so the card grows by
// twice what the pointer travelled; measuring the travel keeps the grip under the pointer it grabbed
export const halfCardBy = (from: HalfCard, by: { x: number; y: number }, win: { w: number; h: number }): HalfCard => ({
  w: clampHalf(from.w + (2 * by.x) / win.w),
  h: clampHalf(from.h + (2 * by.y) / win.h),
});
