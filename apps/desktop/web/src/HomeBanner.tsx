import { useEffect, useMemo, useRef, useState } from 'react';
import { crewAway, homeMoveStands, type ReleaseAdvice, type ReleaseGap } from '@svall/protocol';
import { interruptOf, KEPT } from './blockers.js';
import { Banner } from './Banner.js';
import { app } from './boot.js';
import { copyText, type HostStep } from './bridge.js';
import { useApp, useCopied } from './hooks.js';
import { startHost } from './hostRun.js';
import { machineNames, onThisMac, plainStep, splitRaw } from './host.js';
import { copiedAt, machineOf, myMachine } from './placement.js';
import { askFleetUpgrade, dismissFleetUpgrade, elsewhere, upgradable } from './fleetUpgrade.js';
import { fleetAdvice, fleetGaps, noRoute } from './releases.js';
import { Fix } from './Said.js';

const WAIT_MS = 5000;

const ended = (t: string): string => (/[.!?…]$/.test(t) ? t : `${t}.`);
// a run from a banner goes through Svall's background service, so it waits while the window has lost it
const OFFLINE = "Lost the connection to Svall's background service";

// a run that failed, in the window's words: why, then what to do here, unless that was said elsewhere; what a tool said waits behind the pointer
function Failed({ step, alone = false, plain = onThisMac, testid }: { step: HostStep; alone?: boolean; plain?: (text: string) => string; testid: string }) {
  const { line, raw } = splitRaw(plain(step.detail ?? step.step));
  const todo = !alone && (step.say ?? step.action);
  return <span className="banner-sub" data-testid={testid} data-tip={step.raw ?? raw}>{todo ? `${ended(line)} ${ended(plain(todo))}` : ended(line)}</span>;
}

/** A move of the fleet's home that nothing is driving: this Mac's daemon waits on how it ends, and a person finishes it or calls it off. */
export function HomeMoveBanner() {
  const moving = useApp((s) => s.homeMove);
  // this Mac by its id, which a window that no longer follows another home still knows
  const here = useApp((s) => !!s.homeMove && s.homeMove.to === myMachine(s));
  const online = useApp((s) => s.status === 'online');
  const run = useApp((s) => (s.host?.op === 'home' || s.host?.op === 'home-retry' || s.host?.op === 'home-abort' ? s.host : undefined));
  const sheet = useApp((s) => s.homeSheet);
  useEffect(() => {
    if (!online) return;
    let left = false;
    const said = (m?: typeof moving) => { if (!left) app.store.getState().setHomeMove(m); };
    // a poll that fails says nothing of the move, whose last answer stands
    const look = () => { void (app.api().local ?? app.api()).call('fleet.homeMove', { op: 'status' }).then((r) => said(r.moving), () => undefined); };
    look();
    const timer = setInterval(look, WAIT_MS);
    return () => { left = true; clearInterval(timer); };
  }, [online]);
  if (!moving || sheet) return null;
  const running = run?.running === true;
  const failed = running ? undefined : run?.steps.filter((s) => s.status === 'fail').at(-1);
  const { name } = moving;
  // the fact, where the machine taking the fleet says the move stands, and what that means here
  const [fact, stands, rest] = moving.unmarked ? ['The move to this Mac did not finish.', undefined, `${moving.from ?? 'Its old home'} is still the home.`]
    : moving.phase === 'unreachable' ? [`${name} is not reachable.`, `The move to ${name} waits for it; this Mac takes no changes until then.`, undefined]
      : [`The fleet is moving to ${here ? 'this Mac' : name}.`, moving.phase && homeMoveStands(moving.phase, name),
        `${here ? moving.from ?? 'Its old home' : 'This Mac'} takes no changes until the move ends; robots keep running.`];
  return (
    <Banner tone={moving.unmarked ? 'warn' : moving.phase === 'unreachable' ? 'dan' : 'info'} busy={running || (!moving.unmarked && moving.phase !== 'unreachable')} testid="home-move-banner">
      <span>
        <b>{fact}</b>
        {' '}
        {/* a press that failed is the news, in place of how the move stands */}
        {failed ? <Failed step={failed} alone={run?.op === 'home'} testid="home-move-failed" /> : (
          <span className="banner-sub">
            {stands && <span data-testid="home-move-answer" data-tip={moving.answer}>{stands}</span>}
            {stands && rest && ' '}
            {rest}
          </span>
        )}
      </span>
      {!moving.unmarked && <button className="btn sm pri" data-testid="home-move-retry" disabled={running || !online} data-tip={online ? undefined : OFFLINE} onClick={() => startHost('home-retry', { name: '' })}>{run?.op === 'home-retry' && running ? 'Finishing…' : 'Finish the move'}</button>}
      <button className={moving.unmarked ? 'btn sm pri' : 'btn sm'} data-testid="home-move-abort" disabled={running || !online} data-tip={!online ? OFFLINE : moving.unmarked ? undefined : `Can be cancelled only while ${here ? 'this Mac has' : `${name} is reachable and has`} not taken the fleet`} onClick={() => startHost('home-abort', { name: '' })}>
        {run?.op === 'home-abort' && running ? (moving.unmarked ? 'Dismissing…' : 'Cancelling the move…') : moving.unmarked ? 'Dismiss' : 'Cancel the move'}
      </button>
    </Banner>
  );
}

/** Mission control's robots a move that stopped left away from the home, and the way to bring them back. */
export function CrewAwayBanner() {
  const names = useApp((s) => new Intl.ListFormat('en').format(crewAway(s.fleet).map((r) => r.name)));
  const one = useApp((s) => crewAway(s.fleet).length === 1);
  // a move sends them to one machine
  const where = useApp((s) => { const at = crewAway(s.fleet)[0]; return at && (machineOf(s.fleet, at, s.via) ?? 'this Mac'); });
  const run = useApp((s) => (s.host?.op === 'home-crew' ? s.host : undefined));
  // a move that stands holds them where they are, so bringing them back could only fail
  const busy = useApp((s) => s.homeSheet !== undefined || s.homeMove !== undefined || (s.host?.running === true && s.host.op.startsWith('home')));
  const online = useApp((s) => s.status === 'online');
  const running = run?.running === true;
  if (!names || (busy && !running)) return null;
  const failed = running ? undefined : run?.steps.filter((s) => s.status === 'fail').at(-1);
  // one at work held them back: the next press carries the move sheet's choice, in its words
  const chosen = failed?.say ? interruptOf(failed.say) : undefined;
  return (
    <Banner tone="warn" busy={running} testid="crew-away-banner">
      <span>
        <b>Mission control's {names} {one ? 'is' : 'are'} still on {where}.</b>
        {' '}
        {failed ? <Failed step={failed} alone={chosen !== undefined} testid="crew-away-failed" /> : <span className="banner-sub">A move that stopped left {one ? 'it' : 'them'} there.</span>}
      </span>
      <button className="btn sm pri" data-testid="crew-away-back" disabled={running || !online} data-tip={online ? undefined : OFFLINE} onClick={() => startHost('home-crew', { name: '', ...(chosen && { interrupt: true }) })}>
        {running ? `Bringing ${one ? 'it' : 'them'} back…` : chosen ? KEPT[chosen] : `Bring ${one ? 'it' : 'them'} back`}
      </button>
    </Banner>
  );
}

// a sentence the daemon gives in lower case, as the line under a banner's fact
const sentence = (t: string): string => ended(`${t[0].toUpperCase()}${t.slice(1)}`);

// the ssh a line tells a person to run once on this Mac, which Copy beside the banner's buttons copies
const sshIn = (t?: string): string | undefined => (t ? /\bssh \S+/.exec(t)?.[0] : undefined);

// a command copied for a terminal on this Mac, where the window opens none, as a problem's Copy does
function CopyCommand({ run }: { run: string }) {
  const [copied, setCopied] = useCopied();
  return (
    <button className="btn sm" data-testid="home-copy" data-tip={`Copy ${run} to run in a terminal on this Mac`}
      onClick={() => void copyText(app.bridge, run).then(() => setCopied(true), (e: Error) => app.store.getState().showToast(`Not copied: ${e.message}`))}>{copied ? 'Copied' : 'Copy'}</button>
  );
}

// a sentence the daemon ends on the ids it compared, which the window keeps to a tip
const ids = (t: string): [string, string?] => { const m = / \(([^()]+ there, [^()]+ here)\)$/.exec(t); return m ? [t.slice(0, m.index), m[1]] : [t]; };

/** How this window stands with a fleet's home on another machine; nothing while it follows one, or has yet to hear. */
export function HomeBanner() {
  const home = useApp((s) => s.home);
  const fallback = useApp((s) => !!s.via && !s.via.online);
  const copied = useApp((s) => (s.via && !s.via.online ? s.fleet.machines?.[s.via.home]?.snapshot?.at : undefined));
  const machine = useApp((s) => s.via?.home);
  const run = useApp((s) => (s.host?.op === 'upgrade' && s.host.args.name === s.via?.home ? s.host : undefined));
  const machines = useApp((s) => s.machines);
  const running = run?.running === true;
  const was = useRef(running);
  const [asking, setAsking] = useState(false);
  const retry = () => { setAsking(true); void app.api().retryHome().finally(() => setAsking(false)); };
  // an upgrade that ran through or not says so by what the home answers next
  useEffect(() => {
    if (was.current && !running) void app.api().retryHome();
    was.current = running;
  }, [running]);
  // the release this Mac runs, beside the home's, while the two differ
  const [mine, setMine] = useState<string>();
  const gap = home?.state === 'version' && home.release !== undefined;
  useEffect(() => {
    if (!gap) return;
    let live = true;
    (app.api().local ?? app.api()).call('system.info', {}).then((i) => { if (live) setMine(i.release); }, () => {});
    return () => { live = false; };
  }, [gap]);
  if (!home || !fallback || (home.state !== 'unreachable' && home.state !== 'auth' && home.state !== 'version' && home.state !== 'mismatch' && home.state !== 'machine')) return null;
  const { name, state, detail, newer, release } = home;
  const upgrades = state === 'version' && !newer;
  const failed = running ? undefined : run?.steps.filter((s) => s.status === 'fail').at(-1);
  const age = copied !== undefined && copiedAt(copied);
  // what the window shows meanwhile: this Mac's copy of the fleet
  const meanwhile = `${age ? `Showing the fleet as of ${age}; robots` : 'Robots'} on this Mac keep working.`;
  const ssh = state === 'auth' ? sshIn(detail) : undefined;
  const [fact, sub] = state === 'auth' ? [`This Mac cannot log in to ${name}.`, detail && <Fix fix={sentence(detail)} run={ssh} />]
    : state === 'version' && release ? [`${name} runs ${newer ? 'a newer' : 'an older'} Svall than this Mac.`, `${release} there${mine ? `, ${mine} here` : ''}.`]
      : state === 'version' ? [detail ?? `${name} runs another version of Svall`, undefined]
        : state === 'mismatch' ? [detail ?? `${name} holds a different fleet than this Mac expects`, meanwhile]
          : state === 'machine' ? [detail ?? `${name} is a different machine than this Mac expects`, meanwhile]
            : [`${name} is not reachable.`, meanwhile];
  const [said, compared] = ids(fact);
  return (
    <Banner tone={state === 'unreachable' ? 'dan' : 'warn'} busy={running || asking} testid="home-banner" state={state}>
      <span>
        <b data-tip={compared}>{ended(said)}</b>
        {sub && <>{' '}<span className="banner-sub" data-testid={state === 'auth' ? 'home-detail' : 'home-age'} data-tip={state === 'unreachable' ? detail : undefined}>{sub}</span></>}
        {failed && <>{' '}<Failed step={failed} alone plain={(t) => plainStep(t, machineNames(machines))} testid="home-upgrade-failed" /></>}
      </span>
      {ssh && <CopyCommand run={ssh} />}
      {upgrades && <button className="btn sm pri" data-testid="home-upgrade" disabled={running} onClick={() => startHost('upgrade', { name: machine! })}>{running ? `Upgrading ${name}…` : `Upgrade ${name}`}</button>}
      <button className={upgrades ? 'btn sm' : 'btn sm pri'} data-testid="home-retry" disabled={running || asking} onClick={retry}>{asking ? 'Trying…' : 'Try again'}</button>
    </Banner>
  );
}

/** The fleet's machines on another release than this Mac's, in one banner while this window follows the fleet, and the upgrade
 *  of the first of them; a newer one is this Mac's to update. */
export function ReleaseBanner() {
  const online = useApp((s) => s.status === 'online');
  const mine = useApp((s) => s.release);
  useEffect(() => {
    if (!online) return;
    let live = true;
    (app.api().local ?? app.api()).call('system.info', {}).then((i) => { if (live) app.store.getState().setRelease(i.release); }, () => {});
    return () => { live = false; };
  }, [online]);
  // a home this window cannot follow is the home banner's
  const key = useApp((s) => (s.via && !s.via.online ? '[]' : JSON.stringify(fleetGaps(s).map((g) => ({ ...g, advice: fleetAdvice(s).get(g.id) })))));
  const gaps = useMemo(() => JSON.parse(key) as (ReleaseGap & { advice?: ReleaseAdvice })[], [key]);
  // the upgrade goes to the first machine the advice has upgraded from here, the home before its workers
  const first = gaps.find((g) => g.advice?.do === 'upgrade');
  const own = gaps.filter((g) => g.advice?.do === 'self').map((g) => g.name);
  // the route this Mac's registry gives it, none known until the list is read
  const route = useApp((s) => !!first && !!s.machines?.find((m) => m.id === first.id)?.ssh);
  const away = useApp((s) => {
    const how = first && noRoute(s, first.advice, first.id);
    return how && `This Mac has no ssh route to ${first.name}, so ${how}${s.via ? '.' : ' in Settings.'}`;
  });
  const run = useApp((s) => (s.host?.op === 'upgrade' && first && (s.host.args.id === first.id || s.host.args.name === first.name) ? s.host : undefined));
  const busy = useApp((s) => s.host?.running === true);
  const update = useApp((s) => s.update);
  // one upgrade takes every machine an upgrade from here reaches, where there is more than one
  const many = useApp((s) => upgradable(s).length > 1);
  const fleetRun = useApp((s) => s.fleetUpgrade);
  useEffect(() => { if (key !== '[]') app.bridge.send({ type: 'host.list' }); }, [key]);
  // the fleet's upgrade has a banner of its own while it runs, and once it stopped
  if (!mine || !gaps.length || (fleetRun && fleetRun.state !== 'asking')) return null;
  const running = run?.running === true;
  const failed = running ? undefined : run?.steps.filter((x) => x.status === 'fail').at(-1);
  const newer = gaps.some((g) => g.advice?.do === 'update-here');
  const older = gaps.some((g) => g.gap === 'older');
  const only = gaps.length === 1 ? gaps[0] : undefined;
  const fact = only ? `${only.name} runs ${only.gap === 'newer' ? 'a newer' : 'an older'} Svall than this Mac.`
    : `${gaps.length} machines run ${newer && older ? 'another' : newer ? 'a newer' : 'an older'} Svall than this Mac.`;
  const there = only ? `${only.release} there, ${mine} here.` : `${new Intl.ListFormat('en').format(gaps.map((g) => `${g.name} on ${g.release}`))}; ${mine} here.`;
  const todo = newer ? (older ? 'Update Svall on this Mac first.' : update ? undefined : 'Update Svall on this Mac.')
    : [own.length ? `Update Svall on ${new Intl.ListFormat('en').format(own)}.` : '',
      first?.home && !many && gaps.some((g) => g.advice?.do === 'after-home') ? `Upgrade ${first.name} first: its workers take its release.` : '',
      !many && away ? away : ''].filter(Boolean).join(' ') || undefined;

  const upgrade = () => { app.store.getState().toggleHost(true, first!.name, undefined, first!.id); startHost('upgrade', { name: first!.name, id: first!.id }); };
  return (
    <Banner tone="warn" busy={running} testid="release-banner" state={newer ? 'newer' : 'older'}>
      <span>
        <b>{fact}</b>
        {' '}
        <span className="banner-sub" data-testid="release-detail">{todo ? `${there} ${todo}` : there}</span>
        {failed && <>{' '}<Failed step={failed} alone testid="release-failed" /></>}
      </span>
      {newer && update && <button className="btn sm pri" data-testid="release-update" onClick={() => app.bridge.send({ type: 'update.install' })}>Update to {update}</button>}
      {!newer && many && (
        <button className="btn sm pri" data-testid="release-upgrade-all" disabled={busy} data-tip={busy ? 'Another machine run is under way' : undefined}
          onClick={() => askFleetUpgrade(app.store)}>Upgrade all…</button>
      )}
      {!newer && !many && first && route && (
        <button className="btn sm pri" data-testid="release-upgrade" disabled={busy} data-tip={busy && !running ? 'Another machine run is under way' : `Install ${first.advice?.do === 'upgrade' ? first.advice.target : mine} on ${first.name}`} onClick={upgrade}>
          {running ? `Upgrading ${first.name}…` : `Upgrade ${first.name}`}
        </button>
      )}
    </Banner>
  );
}

/** The fleet's upgrade while it runs, in this window or another, and how it ended short of done: where it stopped and why, or
 *  that the window running it went, with what it upgraded and what it left; shown whether or not the home answers meanwhile. */
export function FleetUpgradeBanner() {
  const u = useApp((s) => (s.fleetUpgrade?.state !== 'asking' ? s.fleetUpgrade : undefined));
  const again = useApp((s) => upgradable(s).length > 0 && !s.host?.running);
  // a record another window wrote may hold anything: one that names no machine shows nothing
  const at = u?.machines[u.at];
  if (!u || !at) return null;
  const list = (ns: string[]) => new Intl.ListFormat('en').format(ns);
  const left = u.machines.slice(u.at + 1).map((m) => m.name);
  const done = u.done ?? [];
  const going = u.state === 'running' || u.state === 'waiting';
  const other = elsewhere(app.store, u);
  const fact = other ? `Another window is upgrading the fleet to ${u.release}.` : going ? `Upgrading the fleet to ${u.release}.`
    : u.state === 'interrupted' ? `The fleet's upgrade was cut short at ${at.name}.` : `The fleet's upgrade stopped at ${at.name}.`;
  const how = u.state === 'waiting' ? `${at.name} is upgraded; waiting for it to answer on ${u.release}${left.length ? ` before ${left[0]}` : ''}.`
    : `${at.name}, ${u.at + 1} of ${u.machines.length}.`;
  const sub = going ? how
    : [u.state === 'interrupted' ? `The window running it closed or reloaded ${u.was === 'waiting' ? `while waiting for ${at.name} to answer on ${u.release}` : `while ${at.name} was upgrading, which may still be finishing`}.`
      : `${(u.why ?? 'it stopped').replace(/^./, (c) => c.toUpperCase()).replace(/\.$/, '')}.`,
    done.length ? `${list(done)} ${done.length === 1 ? 'runs' : 'run'} ${u.release}.` : '',
    left.length ? `${list(left)} ${left.length === 1 ? 'was' : 'were'} not started.` : ''].filter(Boolean).join(' ');
  return (
    <Banner tone={going ? 'info' : 'warn'} busy={going} testid="fleet-upgrade-banner" state={other ? 'elsewhere' : u.state}>
      <span><b>{fact}</b>{' '}<span className="banner-sub" data-testid="fleet-upgrade-said">{sub}</span></span>
      {!going && again && <button className="btn sm pri" data-testid="fleet-upgrade-again" onClick={() => askFleetUpgrade(app.store)}>Upgrade all…</button>}
      {!going && <button className="btn sm" data-testid="fleet-upgrade-dismiss" onClick={() => void dismissFleetUpgrade(app.store)}>Dismiss</button>}
    </Banner>
  );
}
