import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { app } from './boot.js';
import { holdCutout } from './cutout.js';
import { useApp } from './hooks.js';
import { Caret, Check } from './icons.js';
import { refocusSurface } from './keyboard.js';
import type { MenuEntry } from './store/ui.js';
import { theme } from './theme.js';

const live = (it: MenuEntry): boolean => Boolean(it.run || it.items?.some((x) => x.run));
// the arrows stop on every row, a greyed one too, so its reason is read
const any = (): boolean => true;

// the next entry from `from` that can be picked, or `from` when there is none
export const step = <T,>(items: T[], from: number, by: number, ok: (it: T) => boolean): number => {
  for (let i = from + by; i >= 0 && i < items.length; i += by) if (ok(items[i]!)) return i;
  return from;
};

// a menu of choices keeps a gutter at the left of every row for the check on the one picked
export const choices = (items: MenuEntry[]): boolean => items.some((it) => it.checked !== undefined);

function Item({ id, it, active, gutter, onEnter, onLeave, onPick, rowRef }: {
  id: string; it: MenuEntry; active: boolean; gutter?: boolean; onEnter(): void; onLeave(): void; onPick(): void; rowRef?: (el: HTMLDivElement | null) => void;
}) {
  // a row that cannot run says why in itself, where the keys and a screen reader reach it too
  const why = !live(it) && it.tip;
  return (
    <div ref={rowRef} id={id} role={it.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={it.checked} className={`ctx-item menu-item${it.danger ? ' dan' : ''}`} aria-disabled={!live(it) || undefined} aria-haspopup={it.items ? 'menu' : undefined}
      data-active={active} data-testid={`menu-${it.key ?? it.title.toLowerCase()}`} data-tip={why ? undefined : it.tip}
      onPointerEnter={onEnter} onPointerLeave={onLeave} onClick={onPick}>
      {gutter && <span className="ctx-gutter">{it.checked && <span className="ctx-check" data-testid="menu-checked"><Check /></span>}</span>}
      <span className="ctx-text">{it.title}{why && <small className="ctx-why">{why}</small>}</span>
      {it.items && <span className="ctx-mark"><Caret dir="right" /></span>}
      {it.note && <small className="ctx-mark ctx-note">{it.note}</small>}
      {!gutter && it.checked && <span className="ctx-mark ctx-check" data-testid="menu-checked"><Check /></span>}
    </div>
  );
}

// a menu taller than the window scrolls inside it
const fitHeight = (el: HTMLElement, m: number) => { el.style.maxHeight = `${window.innerHeight - 2 * m}px`; };

/** An entry's items, beside it and flipped to its left where the window has no room. */
function SubMenu({ base, items, anchor, active, setActive, pick }: {
  base: string; items: MenuEntry[]; anchor: HTMLElement; active: number; setActive(i: number): void; pick(it: MenuEntry): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const m = theme.menu.margin;
    fitHeight(el, m);
    const r = anchor.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
    const right = r.right + w + m <= window.innerWidth, top = Math.max(m, Math.min(r.top, window.innerHeight - h - m));
    el.style.left = `${right ? r.right : Math.max(m, r.left - w)}px`;
    el.style.top = `${top}px`;
    el.style.setProperty('--origin', `${right ? 0 : w}px ${r.top - top}px`);
  }, [anchor]);
  useEffect(() => (box.current ? holdCutout(app.bridge, box.current) : undefined), []);
  useEffect(() => { rows.current[active]?.scrollIntoView?.({ block: 'nearest' }); }, [active]);
  const gutter = choices(items);
  return (
    <div ref={box} className="ctx-menu menu popover" role="menu" data-testid="context-submenu">
      {items.map((it, i) => (
        <Item key={i} id={`${base}-s${i}`} rowRef={(el) => { rows.current[i] = el; }} it={it} active={i === active} gutter={gutter} onEnter={() => setActive(live(it) ? i : -1)} onLeave={() => setActive(-1)} onPick={() => pick(it)} />
      ))}
    </div>
  );
}

/** A right-click's menu by the pointer. */
export function ContextMenu() {
  const menu = useApp((s) => s.menu);
  const box = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const [active, setActive] = useState(-1);
  // the entry whose items stand open beside it, and the one among them the keys are on
  const [sub, setSub] = useState(-1);
  const [subActive, setSubActive] = useState(-1);
  const base = useId();
  const items = menu?.items ?? [];
  const subItems = items[sub]?.items ?? [];

  const close = () => app.store.getState().closeMenu();
  const pick = (it: MenuEntry) => { if (!it.run) return; close(); it.run(); };
  const open = (i: number, keys: boolean) => { setSub(i); setSubActive(keys ? step(items[i]?.items ?? [], -1, 1, any) : -1); };
  const press = (i: number, keys = false) => { const it = items[i]; if (it?.items) open(i, keys); else if (it) pick(it); };

  // the menu opens down and right of the pointer, and flips where the window has no room; one taller than either side
  // slides up to fit the window, and one taller than the window takes the larger side and scrolls. Placed before the cutout measures it
  useLayoutEffect(() => {
    const el = box.current;
    if (!menu || !el) return;
    el.style.maxHeight = '';
    // a ⋯ button's menu that rises goes up from the button's top
    const up = menu.up ?? menu.y;
    const m = theme.menu.margin, w = el.offsetWidth, tall = el.offsetHeight, below = window.innerHeight - menu.y - m, above = up - m;
    const fits = tall <= window.innerHeight - 2 * m, down = tall <= below || (tall > above && below >= above);
    const room = fits ? tall : Math.max(0, down ? below : above);
    el.style.maxHeight = `${room}px`;
    const h = Math.min(tall, room);
    const top = Math.max(m, down ? Math.min(menu.y, window.innerHeight - m - h) : up - h);
    const left = Math.max(m, Math.min(menu.x, window.innerWidth - w - m));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.setProperty('--origin', `${menu.x - left}px ${menu.y - top}px`);
    setActive(menu.keys ? step(items, -1, 1, live) : -1);
    setSub(-1);
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) close(); };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('wheel', away, true);
    // its place and height were measured for the window as it was
    window.addEventListener('resize', close);
    // a press on a terminal never reaches the page; the shell answers for those
    const off = app.bridge.onMessage((m) => { if (m.type === 'shell.pressedAway') close(); });
    // a right-click leaves the keys where they were, a terminal perhaps, where Escape would reach its agent
    app.bridge.send({ type: 'term.focus' });
    const release = box.current ? holdCutout(app.bridge, box.current) : undefined;
    // the menu holds the focus while it stands, its row the keys are on read out as it moves, and gives it back unless a pick moved it
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    box.current?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('wheel', away, true);
      window.removeEventListener('resize', close);
      off();
      release?.();
      const now = document.activeElement;
      if ((!now || now === document.body || now === box.current) && back?.isConnected) back.focus({ preventScroll: true });
    };
  }, [menu]);

  useEffect(() => { rows.current[active]?.scrollIntoView?.({ block: 'nearest' }); }, [active]);

  // the card and the map read these keys too, so the menu takes them first
  useEffect(() => {
    if (!menu) return;
    const inSub = subActive >= 0;
    const enter = () => (inSub ? subItems[subActive] && pick(subItems[subActive]) : press(active, true));
    const key = (e: KeyboardEvent) => {
      const act = {
        ArrowDown: () => (inSub ? setSubActive(step(subItems, subActive, 1, any)) : (setSub(-1), setActive(step(items, active, 1, any)))),
        ArrowUp: () => (inSub ? setSubActive(step(subItems, subActive, -1, any)) : (setSub(-1), setActive(step(items, active < 0 ? items.length : active, -1, any)))),
        ArrowRight: () => { if (!inSub && items[active]?.items) open(active, true); },
        ArrowLeft: () => { if (inSub) { setSub(-1); setSubActive(-1); } },
        Enter: enter,
        ' ': enter,
        Escape: () => { close(); refocusSurface(app); },
        // the keys stay with the menu while it stands, so Tab leaves it as a dismissal does
        Tab: close,
      }[e.key];
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      act();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  if (!menu) return null;
  const anchor = rows.current[sub];
  const gutter = choices(items);
  return (
    <div ref={box} className="ctx-menu menu popover" role="menu" data-testid="context-menu" tabIndex={-1}
      aria-activedescendant={subActive >= 0 ? `${base}-s${subActive}` : active >= 0 ? `${base}-${active}` : undefined}
      onContextMenu={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
      {items.map((it, i) => (
        <Fragment key={i}>
          {it.sep && i > 0 && <div className="menu-sep" role="separator" />}
          <Item id={`${base}-${i}`} it={it} active={i === active} gutter={gutter} rowRef={(el) => { rows.current[i] = el; }}
            onEnter={() => { setActive(live(it) ? i : -1); if (it.items && live(it)) open(i, false); else setSub(-1); }}
            onLeave={() => setActive(-1)} onPick={() => press(i)} />
        </Fragment>
      ))}
      {sub >= 0 && anchor && <SubMenu base={base} items={subItems} anchor={anchor} active={subActive} setActive={setSubActive} pick={pick} />}
    </div>
  );
}
