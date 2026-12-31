import { useRef, type ReactNode } from 'react';
import { app } from './boot.js';
import { commitFocused } from './Field.js';
import { useApp, useMore } from './hooks.js';
import { Caret } from './icons.js';
import type { Section as Fold } from './store/index.js';

const OPEN: Fold = {};
const SHUT: Fold = { shut: true };

/** A part of a side card, as tall as its contents: the title folds it. `shut`, folded until first opened. */
export function Section({ name, title, head, testid, shut, children }: { name: string; title: string; head?: ReactNode; testid?: string; shut?: boolean; children: ReactNode }) {
  const fold = useApp((s) => s.sections[name]) ?? (shut ? SHUT : OPEN);
  const open = !fold.shut;
  // shut at some point while mounted, so an opening drops the body in where a card appearing on it does not
  const wasShut = useRef(!open);
  if (!open) wasShut.current = true;
  return (
    <section className="sec" data-testid={testid} data-section={name} data-open={open}>
      <div className="kicker">
        <button type="button" className="sec-fold" data-testid={`sec-fold-${name}`} aria-expanded={open}
          onClick={() => { commitFocused(); app.store.getState().setSection(name, { ...fold, shut: open }); }}><Caret dir={open ? 'down' : 'right'} />{title}</button>
        {head}
      </div>
      {open && <div className="sec-body" data-opened={wasShut.current || undefined}>{children}</div>}
    </section>
  );
}

/** A side card's sections between its head and foot, one scrolling column that fades at its foot while more lies below. */
export function SideSecs({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, read] = useMore(ref, 'y');
  return <div ref={ref} className="side-secs" data-more={more} onScroll={read}>{children}</div>;
}
