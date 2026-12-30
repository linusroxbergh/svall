import type { KeyboardEvent, ReactNode } from 'react';

// the arrows, Home and End move to a tab and open it, as a tab strip does
const KEYS: Record<string, (i: number, n: number) => number> = {
  ArrowLeft: (i, n) => (i - 1 + n) % n, ArrowRight: (i, n) => (i + 1) % n, Home: () => 0, End: (_, n) => n - 1,
};

/** The keys of a tab strip on its tablist: they move to a tab and open it. */
export function walkTabs(e: KeyboardEvent<HTMLElement>): void {
  const to = KEYS[e.key];
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const at = tabs.indexOf(e.target as HTMLElement);
  if (!to || at < 0) return;
  // the page's own arrows would walk the robots as well
  e.preventDefault();
  e.stopPropagation();
  const next = tabs[to(at, tabs.length)]!;
  next.focus();
  next.click();
}

/** The ids that tie a strip's tabs to the panel the open one shows, from an id of the strip's own. */
export const tabId = (base: string, key: string): string => `${base}-tab-${encodeURIComponent(key)}`;
export const panelId = (base: string): string => `${base}-panel`;
export const panelOf = (base: string, open?: string) =>
  (open === undefined ? {} : { role: 'tabpanel', id: panelId(base), 'aria-labelledby': tabId(base, open) });

/** A strip of document tabs, which Tab enters at the open one; `end` holds its own buttons, outside the tabs. */
export function DocTabs({ label, testid, end, children }: { label: string; testid?: string; end?: ReactNode; children: ReactNode }) {
  return (
    <div className="dtabs" data-testid={testid}>
      <div className="dtabs-list" role="tablist" aria-label={label} onKeyDown={walkTabs}>{children}</div>
      {end}
    </div>
  );
}

/** A tab: its name a button that opens it, then what stands beside the name; its close is a press, or Delete on the tab. */
export function DocTab({ base, tabKey, name, active, tip, onPick, onClose, testid, dirty, children }: {
  base: string; tabKey: string; name: string; active: boolean; tip?: string; onPick(): void; onClose(): void; testid: string; dirty?: boolean; children?: ReactNode;
}) {
  return (
    <span className="dtab" data-testid={testid} data-active={active} data-dirty={dirty} data-tip={tip} onClick={onPick}>
      <button type="button" className="dtab-name" role="tab" id={tabId(base, tabKey)} aria-selected={active} aria-controls={active ? panelId(base) : undefined}
        tabIndex={active ? 0 : -1} onKeyDown={(e) => { if ((e.key === 'Delete' || e.key === 'Backspace') && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); onClose(); } }}>{name}</button>
      {children}
    </span>
  );
}
