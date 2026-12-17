import { useEffect, useRef, useState } from 'react';
import { askRows, asksView, codeSpans, sinceWords } from './asks.js';
import { app, deps } from './boot.js';
import { useApp, useTick } from './hooks.js';
import { Close } from './icons.js';
import { clock } from './phoneText.js';

// the sends whose text has gone back to the box, by robot, so a failed one comes back once
const restored = new Map<string, number>();

const Plain = ({ text }: { text: string }) => <>{codeSpans(text).map((p, i) => (p.code ? <code key={i}>{p.text}</code> : <span key={i}>{p.text}</span>))}</>;

type Props = { id: string; aside?: boolean };

// the questions the scribe lifted from a robot's own words, and one box that answers them all as the user's prompt
export function AsksPane({ id, aside }: Props) {
  const c = useApp((s) => s.fleet.robots[id]);
  const scribeOff = useApp((s) => !!(s.fleet.scribeOff || s.fleet.scribeAsk));
  const draft = useApp((s) => s.askDrafts[id] ?? '');
  const [refused, setRefused] = useState<string>();
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useTick(60_000);
  const asks = c?.asks;
  const sent = asks?.sent;
  const view = asksView(asks);
  const open = !!asks?.open.length;
  const error = refused ?? (sent?.delivery === 'failed' ? sent.error : undefined);
  // a draft or a reason outlives the asks it was written for
  const boxed = open || !!draft || !!error;
  const setDraft = (text: string) => app.store.getState().setAskDraft(id, text);

  // the box takes the keys as the pane opens, and as it shows later only when no other field has them
  const mounted = useRef(false);
  useEffect(() => {
    const s = app.store.getState();
    const idle = !document.activeElement || document.activeElement === document.body;
    if (!aside && !s.settingsOpen && !s.keepPageFocus && (!mounted.current || idle)) box.current?.focus();
    mounted.current = true;
  }, [id, aside, boxed]);
  // a send that failed puts its text back in the box, once
  useEffect(() => {
    if (sent?.delivery !== 'failed' || restored.get(id) === sent.at) return;
    restored.set(id, sent.at);
    const cur = app.store.getState().askDrafts[id] ?? '';
    if (!cur.includes(sent.text)) setDraft(cur ? `${sent.text}\n${cur}` : sent.text);
  }, [id, sent?.at, sent?.delivery]);

  const send = () => {
    const raw = app.store.getState().askDrafts[id] ?? '';
    const text = raw.trim();
    if (!open || !text || busy) return;
    setBusy(true);
    setRefused(undefined);
    // what was typed while it was on its way stays
    const sentOff = () => { const cur = app.store.getState().askDrafts[id] ?? ''; setDraft(cur.startsWith(raw) ? cur.slice(raw.length).trimStart() : cur); };
    deps().api.call('robot.asks.send', { id, text })
      .then(sentOff, (e: Error) => setRefused(e.message))
      .finally(() => setBusy(false));
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  // the shell takes ⌘↩ before the page sees it, and hands it to a field that sends on it
  useEffect(() => {
    const el = box.current;
    const on = () => sendRef.current();
    el?.addEventListener('chordsend', on);
    return () => el?.removeEventListener('chordsend', on);
  }, [boxed]);

  const dismiss = (numbers: number[]) => {
    setBusy(true);
    setRefused(undefined);
    deps().api.call('robot.asks.dismiss', { id, numbers })
      .catch((e: Error) => app.store.getState().showToast(e))
      .finally(() => setBusy(false));
  };

  const takeBack = () => {
    setRefused(undefined);
    deps().api.call('robot.asks.unsend', { id }).then(({ text }) => {
      const cur = app.store.getState().askDrafts[id] ?? '';
      setDraft(cur ? `${text}\n${cur}` : text);
    }, (e: Error) => setRefused(e.message));
  };

  if (!c) return null;
  if (view === 'empty' && !boxed) {
    return (
      <div className="asks-empty" data-testid="asks-empty">
        <div><b>Nothing waits on you here.</b>{scribeOff ? 'The scribe is off, so questions are not lifted. Turn it on in Settings.' : `What ${c.name} raises next will show in this pane.`}</div>
      </div>
    );
  }
  return (
    <div className="asks" data-testid="asks">
      <div className="asks-list">
        {asks && askRows(asks).map((r, i) => (r.kind === 'raised'
          ? <div key={`at${r.at}`} className="asks-meta asks-raised">
              <span>Raised {clock(r.at)}, {sinceWords(r.at)}</span>
              {i === 0 && asks.open.length > 1 && <button className="asks-link" disabled={busy}
                onClick={() => dismiss(asks.open.map((q) => q.n))}>Dismiss all</button>}
            </div>
          : r.kind === 'settled'
            ? <div key={r.n} className="asks-q settled" data-testid="ask-settled"><span className="asks-n">{r.n}</span><div><b>{r.label}</b> · settled</div></div>
            : <div key={r.ask.n} className="asks-q" data-testid="ask-open">
                <span className="asks-n">{r.ask.n}</span>
                <div><b>{r.ask.label}:</b> <Plain text={r.ask.text} /></div>
                <button className="ib" aria-label={`Dismiss ask ${r.ask.n}`} data-tip="Dismiss ask" disabled={busy}
                  onClick={() => dismiss([r.ask.n])}><Close /></button>
              </div>))}
        {sent && sent.delivery !== 'failed' && (
          <div className="asks-said me" data-testid="asks-sent">
            <span className="asks-meta">
              You, {clock(sent.at)} · {sent.delivery === 'queued'
                ? <>queued, goes in when its prompt line frees · <button className="asks-link" data-testid="asks-take-back" onClick={takeBack}>take back</button></>
                : `delivered ${clock(sent.deliveredAt ?? sent.at)}`}
            </span>
            <span>{sent.text}</span>
          </div>
        )}
        {sent?.reply && (
          <div className="asks-said" data-testid="asks-reply">
            <span className="asks-meta">{c.name}, {clock(sent.reply.at)}</span>
            <span><Plain text={sent.reply.text} /></span>
          </div>
        )}
      </div>
      {boxed && (
        <div className="asks-box">
          {error && <div className="banner dan" data-testid="asks-refused"><span>Not sent: {error}</span></div>}
          <div className="asks-meta">{open ? <>To <b>{c.name}</b>, typed into its terminal</> : 'No open asks to answer.'}</div>
          <div className="asks-row">
            <textarea ref={box} className="fld" data-testid="asks-box" data-send-chord="cmd+enter" rows={3} value={draft} placeholder={`Message ${c.name}`}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && e.metaKey) { e.preventDefault(); e.stopPropagation(); send(); } }} />
            <button className="btn pri" data-testid="asks-send" disabled={!open || busy || !draft.trim()} onClick={send}>Send</button>
          </div>
        </div>
      )}
    </div>
  );
}
