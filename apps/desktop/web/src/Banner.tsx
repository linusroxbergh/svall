import type { ReactNode } from 'react';
import { Mark } from './icons.js';

/** A strip over what it is about, marked in the tone of what it reports: under way, wanting a look, or broken. `busy`: a spinner in place of the mark. */
export function Banner({ tone, busy = tone === 'info', testid, state, children }: { tone: 'info' | 'warn' | 'dan'; busy?: boolean; testid: string; state?: string; children: ReactNode }) {
  return (
    <div className={`banner ${tone}`} data-testid={testid} data-state={state} role={tone === 'dan' ? 'alert' : 'status'}>
      <i className="banner-mark" aria-hidden>{busy ? <i className="move-spin" /> : <Mark status={tone === 'dan' ? 'blocked' : 'warn'} />}</i>
      {children}
    </div>
  );
}
