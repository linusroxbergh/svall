import { useEffect, useState } from 'react';
import type { SpendSnapshot, TokenCounts, UsageSnapshot, UsageWindow } from '@svall/protocol';
import { app } from './boot.js';
import { useApp } from './hooks.js';
import { resetAt, tokensText, untilReset } from './usageText.js';

// how often an open panel re-reads the clock, so a countdown left in sight keeps up with it
const TICK_MS = 30_000;
const SPEND_MS = 60_000;

function Limit({ label, pct, resetsAt, now }: { label: string; pct: number; resetsAt?: string; now: number }) {
  const width = Math.min(100, Math.max(0, pct));
  return (
    <div className="use-win" data-testid="usage-window">
      <div className="use-head">
        <span className="use-label">{label}</span>
        <b className="tnum">{Math.round(width)}%</b>
      </div>
      <span className="meter"><span><i style={{ width: `${width}%`, background: width >= 90 ? 'var(--blocked)' : 'var(--sand)' }} /></span></span>
      {resetsAt && <div className="use-reset">resets {resetAt(resetsAt)} · in {untilReset(resetsAt, now)}</div>}
    </div>
  );
}

// each login's windows together, in the order the fleet read them; windows whose login is unknown come first, under no name
function byLogin(windows: UsageWindow[]): [string | undefined, UsageWindow[]][] {
  const groups = new Map<string | undefined, UsageWindow[]>([[undefined, []]]);
  for (const w of windows) groups.set(w.account, [...groups.get(w.account) ?? [], w]);
  return [...groups].filter(([, ws]) => ws.length);
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const KINDS: [keyof TokenCounts, string][] = [['input', 'Input'], ['output', 'Output'], ['cacheRead', 'Cache read'], ['cacheWrite', 'Cache write']];
const total = (t: TokenCounts): number => t.input + t.output + t.cacheRead + t.cacheWrite;

// Claude Code's tokens today and this week on every machine of the fleet, and what they cost at API list prices, for a login billed per token
function Spend() {
  const [spend, setSpend] = useState<SpendSnapshot>();
  const [error, setError] = useState<string>();
  const machines = useApp((s) => s.fleet.machines);
  useEffect(() => {
    let live = true;
    const read = () => app.api().call('spend.get', {})
      .then((s) => { if (live) { setSpend(s); setError(undefined); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    void read();
    const every = setInterval(() => void read(), SPEND_MS);
    return () => { live = false; clearInterval(every); };
  }, []);

  // a reading already shown stays over a later failure
  if (error && !spend) return <div className="use-spend use-note" data-error data-testid="spend-error">{error}</div>;
  if (!spend) return <div className="use-spend use-note" data-testid="spend-loading">Reading token usage…</div>;
  if (spend.plan) return null;
  const { today, week } = spend;
  const unpriced = [...new Set([...today.unpriced, ...week.unpriced])];
  const where = spend.unread?.length ? `Claude Code billed per token on every machine but ${spend.unread.map((m) => machines?.[m]?.name ?? m).join(', ')}` : 'Claude Code billed per token on every machine';
  const row = (label: string, a: string, b: string, sub?: boolean) => (
    <div className="use-spend-row" data-sub={sub || undefined} key={label}><span>{label}</span><b className="tnum">{a}</b><b className="tnum">{b}</b></div>
  );
  return (
    <div className="use-spend" data-testid="spend">
      <div className="use-spend-row use-spend-head"><span /><span>Today</span><span>7 days</span></div>
      {row('Cost', spend.priced ? usd.format(today.costUsd) : '–', spend.priced ? usd.format(week.costUsd) : '–')}
      {row('Tokens', tokensText(total(today.tokens)), tokensText(total(week.tokens)))}
      {KINDS.map(([k, label]) => row(label, tokensText(today.tokens[k]), tokensText(week.tokens[k]), true))}
      <div className="use-reset" data-testid="spend-note">
        {spend.priced ? `${where}, at API list prices` : `${where}; the price list could not be read`}
        {spend.priced && unpriced.length > 0 && `. No price yet for ${unpriced.join(', ')}, so its tokens add no cost`}
      </div>
    </div>
  );
}

export function UsagePanel() {
  return <><Limits /><Spend /></>;
}

function Limits() {
  const [snapshot, setSnapshot] = useState<UsageSnapshot>();
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let live = true;
    app.api().call('usage.get', {})
      .then((s) => { if (live) setSnapshot(s); })
      .catch((e: Error) => { if (live) setError(e.message); });
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => { live = false; clearInterval(tick); };
  }, []);

  if (error) return <div className="use-note" data-error data-testid="usage-error">{error}</div>;
  if (!snapshot) return <div className="use-note" data-testid="usage-loading">Reading your limits…</div>;
  if (!snapshot.available) return <div className="use-note" data-testid="usage-none">Plan limits don't apply to this login.</div>;
  // a plan shows only while an agent runs on it, and codex reports its limits with its first turn
  if (snapshot.idle) return <div className="use-note" data-testid="usage-idle">No agent is running.</div>;
  if (!snapshot.windows.length) return <div className="use-note" data-testid="usage-waiting">No plan limits reported yet.</div>;
  return (
    <div data-testid="usage-windows">
      {byLogin(snapshot.windows).map(([account, windows]) => (
        <div className="use-login" key={account ?? ''}>
          {account && <div className="use-account" data-testid="usage-account">{account}</div>}
          <div className="use-wins">
            {windows.map((w) => <Limit key={w.key} label={w.label} pct={w.pct} resetsAt={w.resetsAt} now={now} />)}
          </div>
        </div>
      ))}
    </div>
  );
}
