import { memo, useEffect, useLayoutEffect, useState, type FunctionComponent, type KeyboardEvent, type RefObject, type SyntheticEvent } from 'react';
import { useStore } from 'zustand';
import { DEFAULT_SETTINGS } from './settings.js';
import { SIDE_WIDTH_RANGE, type AppActions, type AppState, type AppStore } from './store/index.js';

let current: AppStore | undefined;

export function setAppStore(store: AppStore): void { current = store; }

export function useApp<T>(selector: (s: AppState & AppActions) => T): T {
  if (!current) throw new Error('setAppStore() before rendering');
  return useStore(current, selector);
}

// a side panel holds its width on screen as the page zooms: its stored width is its width at the default zoom, and it never
// narrows past its least
export const panelPx = (side: 'sidebar' | 'card', w: number, zoom: number): number =>
  Math.max(SIDE_WIDTH_RANGE[side].min, Math.round((w * DEFAULT_SETTINGS.zoom) / zoom));

// a side panel's width, as the style of an element that reads it (base.css)
export function usePanelWidth(side: 'sidebar' | 'card'): React.CSSProperties {
  const w = useApp((s) => panelPx(side, s.sideWidths[side], s.settings.zoom));
  return { [side === 'sidebar' ? '--sb-w' : '--side-w']: `${w}px` } as React.CSSProperties;
}

export function useMeasure(on: boolean, measure: () => void): void {
  useLayoutEffect(() => {
    if (!on) return;
    measure();
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => { window.removeEventListener('scroll', measure, true); window.removeEventListener('resize', measure); };
  }, [on]);
}

// redraws every `ms`, for a label that counts from a moment no patch restates
export function useTick(ms: number): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

/** Whether a Copy button says it copied, which it takes back after a moment. */
export function useCopied(): [boolean, (copied: boolean) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return [copied, setCopied];
}

// the field is as tall as its text, up to the cap the stylesheet sets; past that it scrolls
export function useFitHeight(field: RefObject<HTMLTextAreaElement | null>, text: string): void {
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [text]);
}

type Bag = Record<string, unknown>;
const handlerOrSame = (a: unknown, b: unknown): boolean => Object.is(a, b) || (typeof a === 'function' && typeof b === 'function');
const sameItems = (a: unknown, b: unknown, same: (x: unknown, y: unknown) => boolean): boolean => {
  if (handlerOrSame(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => same((a as Bag)[k], (b as Bag)[k]));
};

/** Skips a redraw when each prop, or each item of an object or array prop, is unchanged. Handlers are never compared,
 *  so every handler given to such a component must read refs or the store, not the render that made it. */
export const memoByValue = <P extends object>(component: FunctionComponent<P>) =>
  memo(component, (a, b) => sameItems(a, b, (x, y) => sameItems(x, y, handlerOrSame)));

export const stop = (e: SyntheticEvent): void => e.stopPropagation();

// the page's own Enter and Esc would act on the map behind a dialog; Enter presses what has the focus, Esc closes it,
// and Tab goes round the dialog's controls without leaving it
export const dialogKeys = (close: () => void) => (e: KeyboardEvent): void => {
  if (e.key === 'Enter') e.stopPropagation();
  if (e.key === 'Escape') { e.stopPropagation(); close(); }
  if (e.key === 'Tab') keepTab(e);
};

const TABBABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';

/** The controls in `panel` that Tab reaches, in order. */
export const tabbables = (panel: HTMLElement): HTMLElement[] =>
  [...panel.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && (el.checkVisibility?.() ?? true));

// a panel with nothing to reach keeps the focus on itself
function keepTab(e: KeyboardEvent): void {
  const panel = e.currentTarget as HTMLElement;
  if (!panel.matches('.modal')) return;
  const all = tabbables(panel);
  const [first, last] = [all[0], all.at(-1)];
  const at = document.activeElement;
  const wrap = !first || !last ? panel : e.shiftKey ? (at === first || at === panel ? last : undefined) : at === last ? first : undefined;
  if (!wrap) return;
  e.preventDefault();
  wrap.focus();
}

// whether more of an element's content lies below it, or past its right edge, the read its scroll calls, and whether it is scrolled from the start
export function useMore(ref: RefObject<HTMLElement | null>, axis: 'x' | 'y'): [boolean, () => void, boolean] {
  const [more, setMore] = useState(false);
  const [back, setBack] = useState(false);
  const read = () => {
    const el = ref.current;
    if (!el) return;
    setMore(axis === 'y' ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    setBack((axis === 'y' ? el.scrollTop : el.scrollLeft) > 1);
  };
  // new content redraws it; the element changing size does not
  useLayoutEffect(read);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(read);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [more, read, back];
}
