import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { CloseX } from './CloseX.js';
import { dialogKeys, stop, tabbables } from './hooks.js';

/**
 * A modal dialog: a scrim, which closes it when `onBack` is given, and a panel with its title, any `head` controls and its ×.
 * Tab stays in the topmost dialog, and the focus goes back to what held it when the dialog opened if closing left it nowhere.
 */
export function Dialog({ testid, panelTestid, className = '', title, titleTestid, closeTestid = `${testid}-close`, onClose, onBack, closeX = true, closeRef, head, panelRef, onKeyDown, children }: {
  testid: string;
  panelTestid?: string;
  className?: string;
  title: ReactNode;
  titleTestid?: string;
  closeTestid?: string;
  onClose(): void;
  onBack?: () => void;
  closeX?: boolean;
  closeRef?: Ref<HTMLButtonElement>;
  head?: ReactNode;
  panelRef?: RefObject<HTMLDivElement | null>;
  onKeyDown?: (e: KeyboardEvent) => void;
  children: ReactNode;
}) {
  const id = useId();
  const own = useRef<HTMLDivElement>(null);
  const panel = panelRef ?? own;
  useModal(panel);
  return (
    <div className="modal-back" data-testid={testid} onPointerDown={onBack}>
      {/* the panel itself takes the focus a press on its ground gives it, so Tab goes on from inside */}
      <div ref={panel} className={`modal dialog ${className}`} data-testid={panelTestid} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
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

/** What makes `panel` modal for the keys: Tab stays in the topmost, and the focus goes back to its opener once it closes. */
export function useModal(panel: RefObject<HTMLElement | null>): void {
  useFocusBack();
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    open.push(el);
    if (open.length === 1) window.addEventListener('keydown', tabIn, true);
    return () => {
      open.splice(open.indexOf(el), 1);
      if (!open.length) window.removeEventListener('keydown', tabIn, true);
    };
  }, []);
}

// the open dialogs' panels, the topmost last
const open: HTMLElement[] = [];

// Tab with the focus outside the topmost dialog, as when what held it went away, goes into that dialog
function tabIn(e: globalThis.KeyboardEvent): void {
  const top = open.at(-1);
  if (e.key !== 'Tab' || !top || top.contains(document.activeElement)) return;
  e.preventDefault();
  const all = tabbables(top);
  ((e.shiftKey ? all.at(-1) : all[0]) ?? top).focus();
}

// read while rendering, before an autofocus inside the dialog takes the focus
export function useFocusBack(): void {
  const [opener] = useState(() => document.activeElement);
  useLayoutEffect(() => () => {
    if (!(opener instanceof HTMLElement) || opener === document.body) return;
    setTimeout(() => {
      if ((!document.activeElement || document.activeElement === document.body) && opener.isConnected) opener.focus({ preventScroll: true });
    });
  }, []);
}
