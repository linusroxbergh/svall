import { useEffect, useState } from 'react';
import type { UsageSnapshot, UsageWindow } from '@svall/protocol';
import { app } from './boot.js';
import { useApp } from './hooks.js';
import { resetAt, untilReset } from './usageText.js';

// how often an open panel re-reads the clock, so a countdown left in sight keeps up with it
const TICK_MS = 30_000;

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

// what each robot's sessions have cost so far by Claude Code's own reckoning, dearest first
function Costs() {
  const robots = useApp((s) => s.fleet.robots);
  const rows = Object.values(robots)
    .map((c) => ({ c, cost: (c.agent?.costUsd ?? 0) + (c.second?.agent?.costUsd ?? 0) }))
    .filter((r) => r.cost > 0)
    .sort((a, b) => b.cost - a.cost);
  if (!rows.length) return null;
  return (
    <div className="use-cost" data-testid="usage-cost">
      <div className="use-head">
        <span className="use-label">Session cost</span>
        <b className="tnum" data-testid="usage-cost-total">{usd.format(rows.reduce((n, r) => n + r.cost, 0))}</b>
      </div>
      {rows.map(({ c, cost }) => (
        <div className="use-cost-row" key={c.id} data-testid="usage-cost-row"><span>{c.name}</span><span className="tnum">{usd.format(cost)}</span></div>
      ))}
      <div className="use-reset">Each robot's current session, at Claude Code's API prices</div>
    </div>
  );
}

export function UsagePanel() {
  return <><Limits /><Costs /></>;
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
