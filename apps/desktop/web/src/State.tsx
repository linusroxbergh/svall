import type { AriaRole, ReactNode } from 'react';
import { IslandMark } from './Starting.js';

/**
 * A screen or pane with nothing to show, waiting, or stopped: what happened, what to do about it, then its buttons, primary
 * first. `mark`: the island, still, or with its contours washing out while something starts.
 */
export function State({ title, children, actions, mark, role, className, testid }: {
  title?: ReactNode; children?: ReactNode; actions?: ReactNode; mark?: 'still' | 'waves'; role?: AriaRole; className?: string; testid?: string;
}) {
  return (
    <div className={className ? `state ${className}` : 'state'} role={role} data-testid={testid}>
      {mark && <IslandMark waves={mark === 'waves'} />}
      {title && <h2 className="state-title">{title}</h2>}
      {children && <div className="state-says">{children}</div>}
      {actions && <div className="state-acts">{actions}</div>}
    </div>
  );
}
