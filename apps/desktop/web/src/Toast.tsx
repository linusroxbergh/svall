import { useEffect, useRef, useState } from 'react';
import { app } from './boot.js';
import { copyText } from './bridge.js';
import { holdCutout } from './cutout.js';
import { useApp, useCopied } from './hooks.js';
import { splitRaw, withoutTokens } from './host.js';
import { refocusSurface } from './keyboard.js';
import { Close, Mark } from './icons.js';
import { Fix } from './Said.js';
import { theme } from './theme.js';

const CORNERS = ['bottom-left', 'bottom-right', 'top-left', 'top-right'] as const;
type Corner = (typeof CORNERS)[number];
// the toast takes the first corner the open card leaves free
export function toastCorner(card: { x: number; y: number; width: number; height: number } | undefined, host: { w: number; h: number }): Corner {
  if (!card) return 'bottom-left';
  const m = theme.card.margin;
  const free = (c: Corner) => {
    const x = c.endsWith('left') ? m : host.w - m;
    const y = c.startsWith('top') ? m : host.h - m;
    return x < card.x || x > card.x + card.width || y < card.y || y > card.y + card.height;
  };
  return CORNERS.find(free) ?? 'bottom-left';
}

// a toast can land on a terminal or a browser tab, which the shell draws above the page, so it takes a hole in them;
// one with nothing to press leaves the presses in that hole to the surface
export function Toast({ corner = 'bottom-left' }: { corner?: Corner }) {
  const live = useApp((s) => s.toast);
  // a cleared toast stays on the page while it sinks away, its hole in the surfaces given back at once
  const [last, setLast] = useState(live);
  const [copied, setCopied] = useCopied();
  if (live && live !== last) { setLast(live); setCopied(false); }
  useEffect(() => {
    if (live) return;
    const t = setTimeout(() => setLast(undefined), theme.toastLeaveMs);
    return () => clearTimeout(t);
  }, [live]);
  const toast = live ?? last;
  const ref = useRef<HTMLDivElement>(null);
  const shown = Boolean(live);
  const presses = Boolean(live?.action || live?.dismiss || live?.tone === 'error');
  useEffect(() => (shown && ref.current ? holdCutout(app.bridge, ref.current, presses) : undefined), [shown, presses, corner]);
  const [over, setOver] = useState(false);
  // a toast taken off the page from under the pointer never sees it leave
  if (over && !live) setOver(false);
  const waiting = over && live?.tone === 'error';
  useEffect(() => {
    if (!live || waiting) return;
    const t = setTimeout(() => app.store.getState().clearToast(), live.tone === 'error' ? theme.toastErrorMs : live.action || live.tone === 'info' ? theme.toastActionMs : theme.toastMs);
    return () => clearTimeout(t);
  }, [live, waiting]);
  // a press on an error takes the keys off any terminal under it; they go back as it leaves, unless they have moved on
  const pressed = useRef(false);
  useEffect(() => {
    if (live || !pressed.current) return;
    pressed.current = false;
    const at = document.activeElement;
    if (document.hasFocus() && (!at || at === document.body || ref.current?.contains(at))) refocusSurface(app);
  }, [live]);
  if (!toast) return null;
  // an error shows its sentence and what to do; what a tool said, as the daemon sent it or after the sentence, is copied, not shown
  const { line, raw } = toast.tone !== 'error' ? { line: toast.text, raw: undefined } : toast.raw ? { line: withoutTokens(toast.text), raw: withoutTokens(toast.raw) } : splitRaw(toast.text);
  return (
    <div ref={ref} className="toast" data-testid="toast" data-tone={toast.tone} data-corner={corner} data-leaving={!live || undefined} role={toast.tone === 'error' ? 'alert' : 'status'}
      onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)} onPointerDown={() => { setOver(true); pressed.current = toast.tone === 'error'; }}
      onFocus={() => setOver(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}>
      {toast.tone !== 'info' && <i className="toast-mark" aria-hidden><Mark status={toast.tone === 'ok' ? 'ok' : 'warn'} /></i>}
      <span className="toast-text" data-testid="toast-text">{line}{toast.fix && <span className="toast-fix" data-testid="toast-fix"><Fix fix={toast.fix} run={toast.run} /></span>}</span>
      {toast.action && <button className="btn sm toast-act" data-testid="toast-action" onClick={() => { pressed.current = false; app.store.getState().runToastAction(); }}>{toast.action.label}</button>}
      {raw && <button className="btn sm toast-act" data-testid="toast-copy" onClick={() => void copyText(app.bridge, raw).then(() => setCopied(true), (e: Error) => app.store.getState().showToast(`Not copied: ${e.message}`))}>{copied ? 'Copied' : 'Copy details'}</button>}
      {(toast.dismiss || toast.tone === 'error') && <button className="ib toast-act toast-dismiss" data-testid="toast-dismiss" data-tip="Dismiss" aria-label="Dismiss" onClick={() => app.store.getState().clearToast()}><Close /></button>}
    </div>
  );
}
