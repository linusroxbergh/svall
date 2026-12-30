import type { ReactNode } from 'react';
import { IslandMark } from './Starting.js';

/** A screen or pane with nothing to show, or that stopped: what happened, what to do about it, then its buttons, primary first. */
export function State({ title, children, actions, mark = false, testid }: { title?: ReactNode; children?: ReactNode; actions?: ReactNode; mark?: boolean; testid?: string }) {
  return (
    <div className="state" data-testid={testid}>
      {mark && <IslandMark />}
      {title && <h2 className="state-title">{title}</h2>}
      {children && <div className="state-says">{children}</div>}
      {actions && <div className="state-acts">{actions}</div>}
    </div>
  );
}
