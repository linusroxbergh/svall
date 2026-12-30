import type { Ref } from 'react';
import { Close } from './icons.js';

/** A dialog's or panel's way out, at the right of its title; Escape does the same. */
export function CloseX({ onClose, testid, ref, tip = 'Close', label = 'Close' }: { onClose(): void; testid: string; ref?: Ref<HTMLButtonElement>; tip?: string; label?: string }) {
  return <button ref={ref} className="ib side-x" data-testid={testid} data-tip={tip} aria-label={label} onClick={onClose}><Close /></button>;
}
