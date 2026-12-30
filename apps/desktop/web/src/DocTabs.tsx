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

/** A strip of document tabs, which Tab enters at the open one. */
export function DocTabs({ label, testid, children }: { label: string; testid?: string; children: ReactNode }) {
  return <div className="dtabs" role="tablist" aria-label={label} data-testid={testid} onKeyDown={walkTabs}>{children}</div>;
}

/** A tab: its name a button that opens it, then what stands beside the name, as its close. */
export function DocTab({ name, active, tip, onPick, testid, dirty, children }: {
  name: string; active: boolean; tip?: string; onPick(): void; testid: string; dirty?: boolean; children?: ReactNode;
}) {
  return (
    <span className="dtab" data-testid={testid} data-active={active} data-dirty={dirty} data-tip={tip} onClick={onPick}>
      <button type="button" className="dtab-name" role="tab" aria-selected={active} tabIndex={active ? 0 : -1}>{name}</button>
      {children}
    </span>
  );
}
