import { useId, useLayoutEffect, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { CloseX } from './CloseX.js';
import { dialogKeys, stop } from './hooks.js';

/**
 * A modal dialog: a scrim, which closes it when `onBack` is given, and a panel with its title, any `head` controls and its ×.
 * Tab stays in the panel, and the focus goes back to what held it when the dialog opened if closing left it nowhere.
 */
export function Dialog({ testid, className = '', title, titleTestid, closeTestid = `${testid}-close`, onClose, onBack, closeX = true, closeRef, head, panelRef, focusable, onKeyDown, children }: {
  testid: string;
  className?: string;
  title: ReactNode;
  titleTestid?: string;
  closeTestid?: string;
  onClose(): void;
  onBack?: () => void;
  closeX?: boolean;
  closeRef?: Ref<HTMLButtonElement>;
  head?: ReactNode;
  panelRef?: Ref<HTMLDivElement>;
  focusable?: boolean;
  onKeyDown?: (e: KeyboardEvent) => void;
  children: ReactNode;
}) {
  const id = useId();
  useFocusBack();
  return (
    <div className="modal-back" data-testid={testid} onPointerDown={onBack}>
      <div ref={panelRef} className={`modal dialog ${className}`} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={focusable ? -1 : undefined}
        onPointerDown={stop} onKeyDown={onKeyDown ?? dialogKeys(onClose)}>
        <div className="modal-head">
          <h2 id={id} className="modal-title" data-testid={titleTestid}>{title}</h2>
          {head}
          {closeX && <CloseX ref={closeRef} onClose={onClose} testid={closeTestid} />}
        </div>
        {children}
      </div>
    </div>
  );
}

// read while rendering, before an autofocus inside the dialog takes the focus
function useFocusBack(): void {
  const [opener] = useState(() => document.activeElement);
  useLayoutEffect(() => () => {
    if (!(opener instanceof HTMLElement) || opener === document.body) return;
    setTimeout(() => {
      if ((!document.activeElement || document.activeElement === document.body) && opener.isConnected) opener.focus({ preventScroll: true });
    });
  }, []);
}
