import type { JSX, ReactNode } from 'react';
import { Close } from '../icons.js';

export function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }): JSX.Element {
  return (
    <div className="sheet-back" onPointerDown={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onPointerDown={(e) => e.stopPropagation()}>
        <header>
          <h3>{title}</h3>
          <button type="button" className="ib touch" aria-label="Close" onClick={onClose}><Close size="lg" /></button>
        </header>
        {children}
      </div>
    </div>
  );
}
