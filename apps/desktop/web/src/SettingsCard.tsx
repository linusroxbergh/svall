import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AGENT_LABEL, AGENT_LOGIN, AgentKind, CONTEXT_NOTICE_PCT, DORMANT_AFTER_HOURS, MODELS, fleetNameProblem, placingOn, type MachineId, type ReleaseAdvice, type PushStatus, type Result } from '@svall/protocol';
import { AgentSetup } from './AgentSetup.js';
import { loadMobileStatus, renameFleet, setContextNotice, setDormancy, setMainAgent, setModel, setPlacing, setScribe, setScribeAgent, setWorktrees } from './actions.js';
import { app, deps } from './boot.js';
import { copyText, openConfig, openUrl, shim, type MachineRow } from './bridge.js';
import { holdCutout } from './cutout.js';
import { Dialog } from './Dialog.js';
import { dockFlag, flagColours } from './dockFlag.js';
import { AS_TYPED } from './Field.js';
import { dialogKeys, useApp, useMore } from './hooks.js';
import { busyLine, plural, runningLine, splitRaw, splitSaid, withoutTokens, type HostRun } from './host.js';
import { startHost } from './hostRun.js';
import { askFleetUpgrade, upgradable } from './fleetUpgrade.js';
import { HostSetup, MachineActions, staysWhy } from './HostSetup.js';
import { CloseX } from './CloseX.js';
import { Copy, Minus, Plus } from './icons.js';
import { Group, Info } from './Info.js';
import { Keybindings } from './Keybindings.js';
import { LeaderOptions } from './Leadership.js';
import { MachineLimits } from './Limits.js';
import { chordLabel, chordsOf, keyLabel, keyTip } from './keys.js';
import { MobilePanel, MobileSwitch, PhoneAway, PhoneProblem, useMobileSwitch, usePhoneAway } from './PhonePanel.js';
import { NO_PAGE, phonesHere } from './phoneText.js';
import { homeName, machineName, myMachine } from './placement.js';
import { fleetAdvice, noRoute } from './releases.js';
import { openFleetConfig } from './resources/docs.js';
import { Said } from './Said.js';
import { directoryName, NO_AGENTS, OPACITY_PANE } from './selectors.js';
import { canFill, OPACITY, zoomBy, type KeepAwake, type NotifySettings, type Settings } from './settings.js';

const set = (patch: Partial<Settings>) => app.store.getState().setSettings(patch);
// why a control the shell answers is off in a page with no shell
const APP_ONLY = 'Works only in the Svall app.';

function Opacity({ label, name, value, info }: { label: string; name: 'cardOpacity' | 'fullOpacity'; value: number; info?: ReactNode }) {
  return (
    <div className="row">
      <span>{label}{info}</span>
      <b className="set-slider">
        <input type="range" aria-label={label} data-testid={`set-${name}`} min={OPACITY.min} max={OPACITY.max} step={OPACITY.step}
          value={value} onChange={(e) => set({ [name]: Number(e.target.value) })} />
        <span className="tnum">{Math.round(value * 100)}%</span>
      </b>
    </div>
  );
}

function Phone() {
  // a window apart from its home reads no phone link, which is the home's to serve
  const { home, dialed } = usePhoneAway();
  if (home) return <Group name="Phone link"><PhoneAway home={home} dialed={dialed} className="set-note" testid="set-mobile-away" /></Group>;
  return <PhoneRows />;
}

function PhoneRows() {
  const sw = useMobileSwitch();
  const status = sw.status;
  const home = useApp((s) => s.via && homeName(s.fleet, s.via));
  // a screenshot's grey bars stand over the link and the logins, as in the dock
  const redact = useApp((s) => !!s.phoneRedact);
  const mask = <i className="mob-mask" />;
  const [copied, setCopied] = useState(false);
  // a status not read yet reads as off, so the rows wait for the first answer
  const [asked, setAsked] = useState(false);
  const revert = useRef<number>(undefined);
  useEffect(() => { void loadMobileStatus(deps()).finally(() => setAsked(true)); return () => window.clearTimeout(revert.current); }, []);
  // the copied link pairs the phone, as the QR code does
  const copy = () => {
    if (!status) return;
    void copyText(app.bridge, status.pair ?? status.url).then(() => {
      setCopied(true);
      window.clearTimeout(revert.current);
      revert.current = window.setTimeout(() => setCopied(false), 1500);
    }, (e: Error) => app.store.getState().showToast(`Not copied: ${e.message}`));
  };
  if (!status && !asked) return <Group name="Phone link"><div className="set-note" data-testid="set-mobile-reading"><span className="move-spin" />Reading the phone link…</div></Group>;
  return (
    <Group name="Phone link">
      <div className="row">
        <span>Phone link<Info id="phone">Reachable only on your tailnet; needs <a href="https://tailscale.com/download" target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openUrl(app.bridge, e.currentTarget.href); }}>Tailscale</a> on {home ?? 'this Mac'} and the phone. After switching it off, turn notifications on again on each phone.</Info></span>
        <b>{status?.error ? <span data-testid="set-mobile-blocked">unavailable</span> : <MobileSwitch testId="set-mobile" sw={sw} />}</b>
      </div>
      {sw.busy && !status?.serving && <div className="set-note" data-testid="set-mobile-starting">Starting; the first time can take a few minutes.</div>}
      {status?.serving && (
        <>
          <div className="row">
            <span>Address</span>
            <b><button className="btn ghost set-copy" data-testid="set-mobile-url" data-tip="Copy the link" onClick={copy}><span>{redact ? mask : copied ? 'copied' : status.url}</span><Copy /></button></b>
          </div>
          <div className="row">
            <span>Connected</span>
            <b data-testid="set-mobile-here">{redact && status.phones.length ? mask : phonesHere(status.phones, true)}</b>
          </div>
        </>
      )}
      {status && (
        <div className="row">
          <span>Who can connect<Info id="phone-logins">Tailscale logins that may open this fleet. To change them, list every login in mobile.logins in fleet.json, then restart Svall.</Info></span>
          <b data-testid="set-mobile-logins">{!status.logins.length ? 'nobody yet' : redact ? mask : status.logins.join(', ')}</b>
        </div>
      )}
      {status?.serving && (
        <div className="set-qr">
          <MobilePanel compact="qr" />
          <span className="set-note">Scan the code with your phone's camera, tap Share, then Add to Home Screen, and open Svall from the new icon.</span>
        </div>
      )}
      <PhoneProblem settings />
      {status?.pageMissing && <div className="set-note" data-testid="set-mobile-nopage">{NO_PAGE}</div>}
    </Group>
  );
}

// 0 is never, the longest wait of all
const DORMANCY = [...Array.from({ length: 24 }, (_, n) => 2 * (n + 1)), 0];
const dormancyLabel = (h: number) => (h === 0 ? 'never' : h % 24 ? `${h} hours` : h === 24 ? '1 day' : `${h / 24} days`);
const rank = (h: number) => (h === 0 ? Infinity : h);

// off, then every fifth percent; a share set off the steps moves to the nearest step either side
const NOTICE = [0, ...Array.from({ length: 20 }, (_, n) => 5 * (n + 1))];

function ContextNotice() {
  const pct = useApp((s) => s.fleet.contextNoticePct ?? CONTEXT_NOTICE_PCT);
  const less = NOTICE.filter((n) => n < pct).at(-1);
  const more = NOTICE.find((n) => n > pct);
  return (
    <div className="row">
      <span>Context reminder<Info id="context-notice">Reminds each robot in its first terminal once per conversation when it uses this much context. The agent decides when to hand over. Idle robots stay idle.</Info></span>
      <b className="set-zoom">
        <button className="ib filled" data-testid="context-notice-less" aria-label="Sooner" disabled={less === undefined} onClick={() => setContextNotice(deps(), less!)}><Minus /></button>
        <span className="tnum" data-testid="context-notice-level">{pct ? `${pct}%` : 'off'}</span>
        <button className="ib filled" data-testid="context-notice-more" aria-label="Later" disabled={more === undefined} onClick={() => setContextNotice(deps(), more!)}><Plus /></button>
      </b>
    </div>
  );
}

function Dormancy() {
  const hours = useApp((s) => s.fleet.dormantAfterHours ?? DORMANT_AFTER_HOURS);
  // a wait off the steps moves to the nearest step either side
  const less = DORMANCY.filter((h) => rank(h) < rank(hours)).at(-1);
  const more = DORMANCY.find((h) => rank(h) > rank(hours));
  return (
    <div className="row">
      <span>Sleep idle robots after<Info id="dormancy">Frees memory. Opening the terminal wakes it and resumes the conversation; robots with background work stay up.</Info></span>
      <b className="set-zoom">
        <button className="ib filled" data-testid="dormancy-less" aria-label="Sooner" disabled={less === undefined} onClick={() => setDormancy(deps(), less!)}><Minus /></button>
        <span className="tnum" data-testid="dormancy-level">{dormancyLabel(hours)}</span>
        <button className="ib filled" data-testid="dormancy-more" aria-label="Later" disabled={more === undefined} onClick={() => setDormancy(deps(), more!)}><Plus /></button>
      </b>
    </div>
  );
}

function AgentOptions({ current }: { current?: AgentKind }) {
  const found = useApp((s) => s.fleet.agentsFound ?? NO_AGENTS);
  return AgentKind.options.map((k) => (
    <option key={k} value={k} disabled={!found.includes(k) && k !== current}>
      {found.includes(k) ? AGENT_LABEL[k] : `${AGENT_LABEL[k]} (not found: install it, then ${shim()} setup)`}
    </option>
  ));
}

function MainAgent() {
  const main = useApp((s) => s.fleet.mainAgent ?? 'claude');
  return (
    <div className="row">
      <span>Main agent<Info id="main-agent">The default for mission control, new robots and the scribe. You can choose a separate agent for the scribe below.</Info></span>
      <b><select className="fld inline" aria-label="Main agent" value={main} data-testid="set-main-agent"
        onChange={(e) => setMainAgent(deps(), e.target.value as AgentKind)}>
        <AgentOptions current={main} />
      </select></b>
    </div>
  );
}

function ScribeAgent() {
  const main = useApp((s) => s.fleet.mainAgent ?? 'claude');
  const pinned = useApp((s) => s.fleet.scribeAgentPinned ? s.fleet.scribeAgent : undefined);
  return (
    <div className="row">
      <span>Scribe agent<Info id="scribe-agent">Choose which agent runs each pass. A specific agent stays selected when the main agent changes.</Info></span>
      <b><select className="fld inline" aria-label="Scribe agent" value={pinned ?? ''} data-testid="set-scribe-agent"
        onChange={(e) => setScribeAgent(deps(), e.target.value ? e.target.value as AgentKind : null)}>
        <option value="">Follow main agent ({AGENT_LABEL[main]})</option>
        <AgentOptions current={pinned} />
      </select></b>
    </div>
  );
}

// the models `agent`'s CLI takes, the one set when it is none of them, and the default, which drops the pick; none for OpenCode
function ModelPick({ of, agent, model, label }: { of: 'scribe' | 'home'; agent: AgentKind; model: string | undefined; label: string }) {
  const codexModels = useApp((s) => s.fleet.codexModels);
  const models = agent === 'codex' && codexModels?.length ? codexModels : MODELS[agent];
  if (!models.length) return null;
  const options = model && !models.includes(model) ? [model, ...models] : models;
  return (
    <div className="row">
      <span>{label}</span>
      <b><select className="fld inline" aria-label={label} value={model ?? ''} data-testid={`set-${of}-model`}
        onChange={(e) => setModel(deps(), of, agent, e.target.value || undefined)}>
        <option value="">{model ? 'default' : `${AGENT_LABEL[agent]}'s own`}</option>
        {options.map((m) => <option key={m} value={m}>{m}</option>)}
      </select></b>
    </div>
  );
}

function HomeModel() {
  const main = useApp((s) => s.fleet.mainAgent ?? 'claude');
  const model = useApp((s) => s.fleet.home.model);
  return <ModelPick of="home" agent={main} model={model} label="Mission control model" />;
}

function ScribeModel() {
  const agent = useApp((s) => s.fleet.scribeAgent ?? 'claude');
  const model = useApp((s) => s.fleet.scribeModel);
  return <ModelPick of="scribe" agent={agent} model={model} label="Scribe model" />;
}

function DockFlag() {
  const multipleFleets = useApp((s) => s.multipleFleets);
  const home = useApp((s) => s.shell?.home ?? window.__svallHome);
  const name = useApp((s) => s.fleet.name);
  const settings = useApp((s) => s.settings);
  if (!home) return null;
  const { initials, colour } = dockFlag(home, name, settings, multipleFleets);
  const colours = flagColours();
  const custom = !colours.some((c) => c.value === colour);
  const automatic = settings.dockInitials === undefined && settings.dockColour === undefined;
  return (
    <Group name="Dock flag" info={<Info id="dock-flag">Two letters on the Dock icon, by default the fleet name's initials. Leave it empty to hide the flag.</Info>}
      end={<button className="btn ghost" disabled={automatic} onClick={() => set({ dockInitials: undefined, dockColour: undefined })}>Reset to automatic</button>}>
      <div className="row">
        <span>Initials</span>
        <b><input className="fld inline flag-initials" aria-label="Dock initials" {...AS_TYPED} maxLength={2} value={initials}
          // WebKit places a caret on mouseup, and maxLength would then refuse every key
          onFocus={(e) => e.currentTarget.select()} onMouseUp={(e) => { e.preventDefault(); e.currentTarget.select(); }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onChange={(e) => set({ dockInitials: e.target.value.replace(/[^a-z0-9]/gi, '').toUpperCase() })} /></b>
      </div>
      <div className="row">
        <span>Colour</span>
        <b className="flag-colours">
          {colours.map(({ label, value }) =>
            <button key={label} aria-label={label} data-tip={label} aria-pressed={colour === value} style={{ backgroundColor: value }}
              onClick={() => set({ dockColour: value })} />)}
          <label className="flag-custom" data-selected={custom} data-tip={custom ? colour : 'Custom colour'} style={{ backgroundColor: custom ? colour : undefined }}>
            {!custom && <Plus />}
            <input type="color" aria-label="Custom Dock colour" value={colour} onChange={(e) => set({ dockColour: e.target.value })} />
          </label>
        </b>
      </div>
    </Group>
  );
}

function FleetName() {
  const name = useApp((s) => s.fleet.name);
  const home = useApp((s) => s.shell?.home ?? window.__svallHome);
  const [error, setError] = useState<string>();
  const save = (input: HTMLInputElement) => {
    const next = input.value.trim();
    if (!next || next === name) { input.value = name ?? ''; setError(undefined); return; }
    const problem = fleetNameProblem(next, []);
    if (problem) { setError(problem); return; }
    renameFleet(deps(), next).then(() => setError(undefined), (e: Error) => setError(e.message));
  };
  return (
    <>
      <div className="row">
        <span>Name<Info id="fleet-name"><code>{shim()} &lt;name&gt;</code> opens this fleet from a terminal.</Info></span>
        <b><input className="fld inline" aria-label="Fleet name" data-testid="set-fleet-name" key={name} defaultValue={name ?? ''} {...AS_TYPED}
          placeholder={home ? directoryName(home) : undefined}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} onBlur={(e) => save(e.currentTarget)} /></b>
      </div>
      {error && <div className="set-note fleet-error" data-testid="set-fleet-name-error">{error}</div>}
    </>
  );
}

const when = (at: number): string => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const found = (c: NonNullable<MachineRow['check']>): string | undefined => (c.failed ? `${plural(c.failed, 'check')} failed` : c.warned ? plural(c.warned, 'warning') : undefined);
// a join's why says its fix after `; `; what ssh or the far svall said comes on the row, or after the sentence from a home that keeps it there
const DOT = { ok: 'reachable', off: 'not reachable', upgrade: 'needs an upgrade', newer: 'runs a newer release' } as const;
const UNREAD = "This Mac's list of machines could not be read";
const ROLE_TIP = { home: 'Holds the fleet and starts new robots.', worker: 'Runs robots moved to it.' } as const;

type FleetMachine = Result<'machines.list'>['machines'][number];

function Machines() {
  const machines = useApp((s) => s.machines);
  const error = useApp((s) => s.machinesError);
  const via = useApp((s) => s.via);
  const links = useApp((s) => s.fleet.machines);
  const home = useApp((s) => (s.via ? homeName(s.fleet, s.via) : 'this Mac'));
  const online = useApp((s) => s.status === 'online');
  const run = useApp((s) => (s.host?.running ? s.host : undefined));
  const busy = useApp(busyLine);
  const ask = useApp((s) => s.settingsAsk);
  const mine = useApp((s) => s.release);
  const shell = useApp((s) => s.shell);
  const adviceKey = useApp((s) => JSON.stringify([...fleetAdvice(s)]));
  const advice = useMemo(() => new Map(JSON.parse(adviceKey) as [string, ReleaseAdvice][]), [adviceKey]);
  // one upgrade takes every machine behind this Mac, home first
  const behind = useApp((s) => upgradable(s).length);
  const fleetRun = useApp((s) => s.fleetUpgrade && s.fleetUpgrade.state !== 'asking');
  const [fleetRows, setFleetRows] = useState<FleetMachine[]>();
  const [asks, setAsks] = useState(0);
  const [listFailed, setListFailed] = useState<string>();
  // Try again, until each list it asked for answers
  const [listing, setListing] = useState(false);
  const [asking, setAsking] = useState(false);
  // one limits editor at a time, whose Save is the pane's one primary: a row's Check gives way while it stands, and the others wait
  const [editingLimits, setEditingLimits] = useState<string>();
  const trying = listing || asking;
  const list = () => { app.bridge.send({ type: 'host.list' }); };
  useEffect(list, []);
  useEffect(() => setListing(false), [machines, error]);
  // the fleet's machines as its home knows them; what this machine's registry adds is how it reaches one
  useEffect(() => {
    if (!online) { setAsking(false); return; }
    let left = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    deps().api.call('machines.list', {}).then((r) => { if (!left) { setFleetRows(r.machines); setListFailed(undefined); setAsking(false); } }, (e: Error) => {
      if (left) return;
      setListFailed(e.message);
      setAsking(false);
      again = setTimeout(() => setAsks((n) => n + 1), 5000);
    });
    return () => { left = true; clearTimeout(again); };
  }, [links, online, asks]);
  const registered = new Map(machines?.map((m) => [m.id, m]));
  const known = new Set<string>(fleetRows?.map((m) => m.id));
  const rows = [
    ...fleetRows?.map((f) => {
      const r = registered.get(f.id);
      return { id: f.id, name: r?.name ?? f.name, role: f.role as string | undefined, dialsIn: f.dialsIn, robots: f.robots as number | undefined, ssh: r?.ssh, check: r?.check,
        joining: f.joining, joinRaw: f.raw, reachable: f.reachable as boolean | undefined, since: f.since, release: f.release ?? r?.check?.release, platform: f.platform };
    }) ?? [],
    // on a registry here and not yet a machine of this fleet
    ...machines?.filter((m) => m.ssh && !known.has(m.id)).map((m) => ({ id: m.id, name: m.name, role: undefined, dialsIn: undefined, robots: undefined, ssh: m.ssh, check: m.check,
      joining: undefined, joinRaw: undefined, reachable: undefined, since: undefined, release: m.check?.release, platform: undefined })) ?? [],
  ];
  // a home on this Mac with no worker is what it always was
  const shown = !via && !rows.some((r) => r.role !== 'home') ? [] : rows;
  // the registry's rows wait for the fleet's, which place them, unless the fleet's cannot be read
  const unread = online && fleetRows === undefined ? listFailed : undefined;
  // a worker's daemon answers limits only for itself, so they are read through the home
  const limits = !via || (via.online && !via.served);
  // the machine a run is on, whose row opens the panel that follows it
  const runsOn = (m: { id: string; name: string }) => !!run && !run.op.startsWith('home') && (run.args.id ? run.args.id === m.id : run.args.name === m.name || run.args.name === m.id);
  const under = (r: HostRun, name: string, id?: string) => <button className="machine-found" data-testid="machine-running" onClick={() => app.store.getState().toggleHost(true, name, undefined, id)}>{runningLine({ ...r, args: { ...r.args, name } })}</button>;
  const reading = (machines === undefined && !error && app.bridge.present) || (online && fleetRows === undefined && !unread);
  // with no machine yet, adding one is the pane's one action, under what it says, not in its heading
  const empty = !reading && !!machines && !shown.length && !error && !unread;
  const add = (cls: string, testid: string, label: string) => (
    <button className={cls} data-testid={testid} disabled={!!error} data-tip={error ? UNREAD : undefined}
      onClick={() => app.store.getState().toggleHost(true, run?.op === 'add' ? run.args.name : undefined)}>{label}</button>
  );
  return (
    <Group name="Machines" info={<Info id="machines">The home holds the fleet and starts new robots. A worker runs robots moved to it.</Info>}
      end={(!via || via.online) && !empty && add('btn sm machine-add', 'machine-add', 'Add machine…')}>
      <div data-testid="machines">
        {reading && <div className="set-note" data-testid="machines-reading"><span className="move-spin" />Reading the machines…</div>}
        {!reading && behind > 1 && !fleetRun && (
          <div className="row" data-testid="machines-upgrade-all">
            <span>{behind} machines run an older release than this Mac</span>
            <b><button className="btn sm" disabled={!!busy} data-tip={busy} onClick={() => askFleetUpgrade(app.store)}>Upgrade all…</button></b>
          </div>
        )}
        {!reading && machines && !shown.length && !error && !unread && (
          <div className="machines-empty" data-testid="machines-empty">
            <span>No other machine yet. A Linux machine can run this fleet&apos;s robots while this Mac sleeps, or run the whole fleet.</span>
            {add('btn pri', 'machine-add', 'Add a machine…')}
          </div>
        )}
        {!reading && shown.map((m) => {
          const rel = advice.get(m.id);
          const label = m.id === via?.machine || (m.role === 'home' && !via) ? 'this Mac' : m.name;
          const acts = !!m.ssh && (via ? m.role === 'home' || !!registered.get(m.id)?.far : m.role !== 'home');
          const mismatch = !!links?.[m.id as MachineId]?.mismatch;
          // a machine not in this fleet, or not joined yet, has no link to say anything of; a newer release is never fixed by an
          // upgrade from here, which refuses to take a machine back
          const dot = m.role === undefined || m.joining !== undefined ? undefined : rel?.do === 'update-here' ? 'newer' : mismatch ? 'upgrade' : !m.reachable ? 'off'
            : rel ? 'upgrade' : 'ok';
          // what an upgrade from here would install, as the advice gives it: this Mac's release, or the home's where it is ahead
          const into = rel?.do === 'upgrade' || rel?.do === 'self' ? `${rel.target}, ${rel.target === mine ? "this Mac's" : `${home}'s`} release` : undefined;
          const away = noRoute({ via, machines, machinesError: error, shell }, rel, m.id);
          const robots = m.robots ? plural(m.robots, 'robot') : '';
          const release = m.release && `release ${m.release}`;
          const meta = (m.dialsIn ? [`connects out to ${home}`, robots, release] : [m.ssh, robots, release]).filter(Boolean).join(' · ');
          const joining = m.joining ? splitSaid(m.joining, m.joinRaw) : undefined;
          // what a check found waits in the Check sheet, which lists it by checking again; the home says nothing while all is well
          const told = m.check && found(m.check);
          const listed = registered.get(m.id);
          // a machine only the fleet records keeps its record while a robot is recorded there, which the home refuses to forget
          const stays = staysWhy(listed) ?? (!listed && m.robots ? `${plural(m.robots, 'robot')} ${m.robots === 1 ? 'is' : 'are'} recorded there; delete ${m.robots === 1 ? 'it' : 'them'} first` : undefined);
          const recheck = () => { app.store.getState().toggleHost(true, m.name, undefined, m.id); startHost('doctor', { name: m.name, ...((registered.get(m.id)?.far || m.id === via?.home) && { id: m.id }) }); };
          return (
            <div key={m.id} className="machine" data-testid={`machine-${m.name}`} data-role={m.role}>
              {dot ? <i className="machine-dot" data-state={dot} role="img" aria-label={DOT[dot]} /> : <i />}
              <span className="machine-name">
                <b>{label === 'this Mac' ? 'This Mac' : label}</b>
                {(m.role === 'home' || m.role === 'worker') && <span className={m.role === 'home' ? 'badge' : 'badge quiet'} data-tip={ROLE_TIP[m.role]}>{m.role === 'home' ? 'Home' : 'Worker'}</span>}
              </span>
              {acts && <MachineActions id={m.id} name={m.name} home={m.role === 'home'} worker={!via && m.role === 'worker' && !m.dialsIn} urgent={dot === 'off' && !editingLimits} upgrade={dot === 'upgrade' && (rel?.do === 'upgrade' || !rel)} />}
              {meta && <span className="machine-meta" data-tip={m.dialsIn ? `${label === 'this Mac' ? 'This Mac' : label} connects to ${home}; nothing connects in.` : undefined}>{meta}</span>}
              {/* a Linux machine of this fleet that answers; a Mac has no such setting */}
              {limits && m.platform === 'linux' && m.role !== undefined && m.joining === undefined && m.reachable !== false && (
                <MachineLimits id={m.id as MachineId} name={m.name} ask={ask?.limits === m.id ? ask : undefined}
                  editing={editingLimits === m.id} open={(on) => setEditingLimits((was) => (on ? was ?? m.id : was === m.id ? undefined : was))}
                  other={editingLimits && editingLimits !== m.id ? shown.find((o) => o.id === editingLimits)?.name : undefined} />
              )}
              {run && runsOn(m) ? <div className="machine-said"><span>{under(run, m.name, m.id)}</span></div> : m.joining !== undefined ? (
                <div className="machine-said" data-testid={`machine-joining-${m.name}`}>
                  <span>has not joined yet</span>
                  {joining && <Said {...joining} settings mark="warn" />}
                </div>
              ) : dot === 'off' ? (
                <div className="machine-said" data-state="off">
                  <span>{m.since ? `not reachable since ${when(m.since)}` : 'not reachable'}</span>
                  {(acts || !m.ssh) && m.role === 'worker' && (
                    <span className="machine-gone">Removed it by hand?
                      <button className="btn sm" data-testid={`machine-forget-${m.name}`} disabled={!!busy || !!stays}
                        data-tip={busy ?? stays ?? 'Take it off this list; nothing on it changes'}
                        onClick={() => { const s = app.store.getState(); s.toggleHost(true, m.name, undefined, m.id); s.confirmHost({ name: m.name, forget: true, ...((!listed || listed.far) && { id: m.id }) }); }}>Forget</button>
                    </span>
                  )}
                </div>
              ) : dot === 'upgrade' ? <div className="machine-said" data-testid={`machine-release-${m.name}`}>{rel?.do === 'after-home' ? `needs an upgrade, once ${rel.home} has one`
                : rel?.do === 'self' ? `needs an update to ${into}; update Svall on it` : into ? `needs an upgrade to ${into}${away ? `; this Mac has no ssh route to it, so ${away}` : ''}` : 'needs an upgrade'}</div>
                : dot === 'newer' ? <div className="machine-said" data-testid={`machine-release-${m.name}`}>runs a newer release than this Mac&apos;s {mine}; update Svall here</div>
                : m.check && (told || m.role !== 'home') ? (
                  <div className="machine-said" data-testid={`machine-checked-${m.name}`} data-state={m.check.failed ? 'fail' : told ? 'warn' : undefined}>
                    <span>checked {when(m.check.at)} · {told && acts ? (
                      <button className="machine-found" disabled={!!busy} data-tip={busy ?? `Check ${m.name} again and list them`}
                        onClick={recheck}>{told}</button>
                    ) : told ?? 'ready'}</span>
                  </div>
                )
                : m.role === 'home' ? null
                : m.ssh ? <div className="machine-said">not checked yet</div> : null}
            </div>
          );
        })}
        {/* a machine being added has no row yet */}
        {run?.op === 'add' && !shown.some(runsOn) && <div className="set-note">{under(run, run.args.name)}</div>}
        {(error || unread) && (
          <div className="row" data-testid="machines-error">
            <div className="set-said" data-error>
              <Said line={error && unread ? 'The machines could not be read' : error ? UNREAD : "The fleet's machines could not be read"}
                raw={[error, unread].filter(Boolean).map((e) => withoutTokens(e!)).join('\n\n')} settings />
            </div>
            <b><button className="btn sm" data-testid="machines-reload" disabled={trying}
              onClick={() => { if (error) { setListing(true); list(); } if (unread) { setAsking(true); setAsks((n) => n + 1); } }}>{trying ? 'Trying…' : 'Try again'}</button></b>
          </div>
        )}
      </div>
    </Group>
  );
}

function RobotPreferences() {
  const start = useApp((s) => s.fleet.newRobotStart ?? 'shell');
  const permissions = useApp((s) => s.fleet.svallPermissions ?? false);
  const set = (p: { newRobotStart?: 'agent' | 'shell'; svallPermissions?: boolean }) => {
    const d = deps();
    d.api.call('robotPreferences.set', p).catch((e: Error) => d.store.getState().showToast(e));
  };
  return <>
    <div className="row"><span>New robots start</span><b><select className="fld inline" aria-label="New robots start" value={start} onChange={(e) => set({ newRobotStart: e.target.value as 'agent' | 'shell' })}><option value="agent">Your main agent</option><option value="shell">A shell</option></select></b></div>
    <div className="row"><span>Run svall without asking<Info id="svall-permissions">Lets agents use the svall command without a permission prompt: starting, messaging and moving robots, saving questions for you, running the scribe.</Info></span><b><button className="set-switch" role="switch" aria-label="Let robots run svall without asking" aria-checked={permissions} onClick={() => set({ svallPermissions: !permissions })} /></b></div>
  </>;
}

// a pass's error starts with the command of the agent that failed, and what that agent said after it stays behind details: one
// for want of a login says so with its login on `where`, the machine the pass ran on; any other, that the pass did not finish
const AGENT_RUN = /^(claude -p|codex exec|opencode run) (?:failed|exited \d+)(?::|$)/;
const RAN: Record<string, AgentKind> = { 'claude -p': 'claude', 'codex exec': 'codex', 'opencode run': 'opencode' };
const NO_LOGIN = /not logged in|\/login|log in|logged out|authenticat/i;
const passSaid = (message: string, scribe: AgentKind, where: string): { line: string; fix?: string; run?: string; raw?: string } => {
  const m = AGENT_RUN.exec(message);
  if (!m) return splitRaw(message);
  const agent = RAN[m[1]] ?? scribe;
  const raw = withoutTokens(message);
  if (NO_LOGIN.test(message)) return { line: `${AGENT_LABEL[agent]} is not logged in on ${where}`, fix: `Log in once: ${AGENT_LOGIN[agent]}`, run: AGENT_LOGIN[agent], raw };
  return { line: `${AGENT_LABEL[agent]} did not finish the scribe's last pass`, raw };
};

function Scribe() {
  const on = useApp((s) => !s.fleet.scribeOff && !s.fleet.scribeAsk);
  const error = useApp((s) => s.fleet.scribeError);
  const scribeAgent = useApp((s) => s.fleet.scribeAgent ?? 'claude');
  const flip = () => setScribe(deps(), !on);
  const placing = useApp((s) => placingOn(s.fleet));
  const worktrees = useApp((s) => !s.fleet.worktreesOff);
  // the machine the failed pass ran on: the worker the daemon names, else the fleet's home; none for this Mac
  const failedOn = useApp((s) => {
    const at = s.fleet.scribeError?.machine;
    if (at) return at === myMachine(s) ? undefined : machineName(s.fleet, at);
    return s.via ? homeName(s.fleet, s.via) : undefined;
  });
  const failure = error && passSaid(error.message, scribeAgent, failedOn ?? 'this Mac');
  return (
    <>
      <Group name="Fleet">
        <FleetName />
        <MainAgent />
        <HomeModel />
        <ContextNotice />
      </Group>
      {app.bridge.present && <DockFlag />}
      <Group name="New robots">
        <RobotPreferences />
        <div className="row">
          <span>Work in worktrees<Info id="worktrees">Agents create a worktree for each task and leave the main checkout alone. After verifying the merge and deployment, they remove their worktree unless they have a strong reason to keep it.</Info></span>
          <b><button className="set-switch" role="switch" aria-checked={worktrees} aria-label="Work in worktrees" data-testid="set-worktrees" onClick={() => setWorktrees(deps(), !worktrees)} /></b>
        </div>
      </Group>
      <Group name="Scribe">
        <div className="row">
          <span>Names and notes<Info id="scribe">Updates names, notes and links after an agent stops. Each pass is one headless {AGENT_LABEL[scribeAgent]} call.</Info></span>
          <b><button className="set-switch" role="switch" aria-checked={on} aria-label="Names and notes" data-testid="set-scribe" onClick={flip} /></b>
        </div>
        <div className="row" data-testid="set-placing-row" data-dim={!on}>
          <span>Auto-place<Info id="placing">Each scribe pass also picks the robot&apos;s board column. A robot moved by hand is left alone.</Info></span>
          <b>{on
            ? <button className="set-switch" role="switch" aria-checked={placing} aria-label="Board placing" data-testid="set-placing" onClick={() => setPlacing(deps(), !placing)} />
            : 'needs the scribe'}</b>
        </div>
        <ScribeAgent />
        <ScribeModel />
        {error && failure && (
          <>
            <div className="row">
              <span>Last failure</span>
              <b data-testid="set-scribe-error-at">{when(error.at)}</b>
            </div>
            <div className="set-said" data-testid="set-scribe-error" data-error><Said {...failure} on={failedOn} settings /></div>
          </>
        )}
      </Group>
      <Group name="Idle robots">
        <Dormancy />
      </Group>
    </>
  );
}

function Notifications() {
  const n = useApp((s) => s.settings.notifications);
  const permission = useApp((s) => s.notifyPermission);
  const setN = (patch: Partial<NotifySettings>) => set({ notifications: { ...n, ...patch } });
  // on is stored at once; the switch reads on only once macOS allows it too
  const shown = n.on && permission === 'granted';
  const flip = () => {
    if (shown) { setN({ on: false }); return; }
    setN({ on: true });
    if (permission !== 'granted') app.bridge.send({ type: 'notify.enable' });
  };
  const toggle = (id: string, label: string, on: boolean, change: () => void) => (
    <b><button className="set-switch" role="switch" aria-checked={on} aria-label={label} data-testid={id} onClick={change} /></b>
  );
  const event = (status: PushStatus, label: string) => {
    const on = n.statuses.includes(status);
    return (
      <div className="row">
        <span>{label}</span>
        {toggle(`set-notify-${status}`, label, on, () => setN({ statuses: on ? n.statuses.filter((x) => x !== status) : [...n.statuses, status] }))}
      </div>
    );
  };
  return (
    <Group name="Notifications">
      <div className="row">
        <span>Notifications<Info id="notify">macOS banners when a robot needs you or is done. Approve and Deny work from the banner.</Info></span>
        <b><button className="set-switch" role="switch" aria-checked={shown} aria-label="Notifications" data-testid="set-notify" disabled={permission === 'denied'}
          data-tip={permission === 'denied' ? 'macOS has them off for Svall; turn them on in System Settings' : undefined} onClick={flip} /></b>
      </div>
      {permission === 'denied' && (
        <div className="row" data-testid="set-notify-denied">
          <span>macOS</span>
          <b className="set-pair">off for Svall<button className="btn sm" data-testid="set-notify-settings" onClick={() => app.bridge.send({ type: 'notify.settings' })}>Open System Settings</button></b>
        </div>
      )}
      {shown && (
        <>
          <div className="row">
            <span>Sound</span>
            {toggle('set-notify-sound', 'Sound', n.sound, () => setN({ sound: !n.sound }))}
          </div>
          {event('blocked', 'needs you')}
          {event('done', 'is done')}
        </>
      )}
    </Group>
  );
}

function Update() {
  const version = useApp((s) => s.update);
  if (!version) return null;
  return (
    <Group name="Update">
      <div className="row">
        <span>Svall {version} is available</span>
        <b><button className="btn sm pri" data-testid="set-update" onClick={() => app.bridge.send({ type: 'update.install' })}>Update to {version}</button></b>
      </div>
    </Group>
  );
}

// kept in this window's storage, not the fleet's: another machine on the same fleet keeps its own
function Machine() {
  const { cardOpacity, fullOpacity, zoom, usageTab, autoArrange, cardLinks, robotMotion, bindings, keepAwake } = useApp((s) => s.settings);
  const zoomOut = keyLabel('zoomOut', bindings), zoomReset = keyLabel('zoomReset', bindings);
  // on its shipped chord zoom in also answers ⌘+, the name macOS gives the key
  const zoomIn = chordsOf('zoomIn', bindings).includes('cmd++') ? chordLabel('cmd++') : keyLabel('zoomIn', bindings);
  const shell = app.bridge.present;
  const via = useApp((s) => s.via);
  const machines = useApp((s) => s.fleet.machines);
  // a worker holds no fleet's config, so with no way to the home there is none to open
  const apart = !!via && (!via.online || via.served === true);
  const home = via && homeName({ machines }, via);
  return (
    <>
      <Update />
      <Group name="Display">
        <div className="row">
          <span>Zoom<Info id="zoom">{zoomOut && zoomIn ? `${zoomOut} and ${zoomIn} scale` : 'Scales'} the map, panels and terminal text.{zoomReset && ` ${zoomReset} sets 100%.`}</Info></span>
          <b className="set-zoom">
            <button className="ib filled" data-testid="zoom-out" aria-label="Zoom out" onClick={() => set({ zoom: zoomBy(zoom, -1) })}><Minus /></button>
            <span className="tnum" data-testid="zoom-level">{Math.round(zoom * 100)}%</span>
            <button className="ib filled" data-testid="zoom-in" aria-label="Zoom in" onClick={() => set({ zoom: zoomBy(zoom, 1) })}><Plus /></button>
          </b>
        </div>
        <Opacity label="Half-size terminal" name="cardOpacity" value={cardOpacity}
          info={<Info id="opacity">How much of the map shows through a terminal.</Info>} />
        <Opacity label="Full-size terminal" name="fullOpacity" value={fullOpacity} />
      </Group>
      <Group name="Map">
        <div className="row">
          <span>Arrange islands on their own<Info id="auto-arrange">Arranges islands when you come back to the map, expand a collapsed island or resize the window.</Info></span>
          <b><button className="set-switch" role="switch" aria-checked={autoArrange} aria-label="Arrange on its own" data-testid="set-auto-arrange"
            onClick={() => set({ autoArrange: !autoArrange })} /></b>
        </div>
        <div className="row">
          <span>Links beside robots<Info id="card-links">Link chips beside each robot on the map. Hovering a robot lists its links either way.</Info></span>
          <b><button className="set-switch" role="switch" aria-checked={cardLinks} aria-label="Links on cards" data-testid="set-card-links"
            onClick={() => set({ cardLinks: !cardLinks })} /></b>
        </div>
        <div className="row">
          <span>Robot motion<Info id="robot-motion">Robots on the map act now and then, and stand still while a terminal is open.</Info></span>
          <b><button className="set-switch" role="switch" aria-checked={robotMotion} aria-label="Robot motion" data-testid="set-robot-motion"
            onClick={() => set({ robotMotion: !robotMotion })} /></b>
        </div>
        <div className="row">
          <span>Usage meter<Info id="usage">A sidebar button showing plan limits and when they reset, and Claude Code's tokens and their cost today and over 7 days.</Info></span>
          <b><button className="set-switch" role="switch" aria-checked={usageTab} aria-label="Usage meter" data-testid="set-usage-tab"
            onClick={() => { if (usageTab) app.store.getState().toggleUsage(false); set({ usageTab: !usageTab }); }} /></b>
        </div>
      </Group>
      {shell && <Notifications />}
      {shell && (
        <Group name="Power">
          <div className="row">
            <span>Keep Mac awake<Info id="keep-awake">Stops idle sleep while robots work, so they keep running and your phone reaches the fleet. The screen still dims and locks, and nothing is held on battery.</Info></span>
            <b><select className="fld inline" aria-label="Keep Mac awake" value={keepAwake} data-testid="set-keep-awake"
              onChange={(e) => set({ keepAwake: e.target.value as KeepAwake })}>
              <option value="off">Off</option>
              <option value="working">While robots work</option>
              <option value="needs">While robots work or need you</option>
            </select></b>
          </div>
        </Group>
      )}
      <Group name="Config files">
        <div className="row">
          <span>Ghostty config<Info id="ghostty-config">Terminal font, colours and cursor.</Info></span>
          <b><button className="btn sm" data-testid="settings-ghostty" aria-label="Open Ghostty config" disabled={!shell}
            data-tip={shell ? undefined : APP_ONLY} onClick={() => openConfig(app.bridge, 'ghostty')}>Open</button></b>
        </div>
        <div className="row">
          <span>Fleet config<Info id="fleet-config">Mission control, fleet defaults, scribe and phone logins.</Info></span>
          <b><button className="btn sm" data-testid="settings-fleet" aria-label="Open Fleet config" disabled={!shell || apart}
            data-tip={!shell ? APP_ONLY : via?.served ? `This window has no route to ${home}, where fleet.json is.` : apart ? `${home} is not reachable; its fleet.json is there.` : undefined}
            onClick={() => (via ? void openFleetConfig(deps()) : openConfig(app.bridge, 'fleet'))}>Open</button></b>
        </div>
      </Group>
    </>
  );
}

function Browser() {
  const onePassword = useApp((s) => s.settings.onePassword);
  const op = useApp((s) => !!s.shell?.op);
  const fills = useApp(canFill);
  const shell = app.bridge.present;
  return (
    <Group name="Sign-ins">
      <div className="row">
        <span>1Password<Info id="1password">The key button by the address bar fills the saved login or one-time code.</Info></span>
        <b><button className="set-switch" role="switch" aria-checked={fills} aria-label="1Password" data-testid="set-1password" disabled={!op}
          onClick={() => set({ onePassword: !onePassword })} /></b>
      </div>
      {!op && <div className="set-note" data-testid="set-1password-needs">Needs the 1Password CLI: <code>brew install 1password-cli</code>, then switch on Integrate with 1Password CLI in 1Password&apos;s Developer settings.</div>}
      <div className="row">
        <span>Chrome cookies<Info id="cookies">A one-time copy from a Chrome profile, so your Chrome sign-ins work here too.</Info></span>
        <b><button className="btn sm" data-testid="settings-cookies" aria-label="Import Chrome cookies" disabled={!shell}
          data-tip={shell ? undefined : APP_ONLY} onClick={() => app.bridge.send({ type: 'browser.importCookies' })}>Import</button></b>
      </div>
    </Group>
  );
}

const PANES = [
  ['machine', 'General', Machine], ['browser', 'Browser', Browser], ['keyboard', 'Keyboard shortcuts', Keybindings],
  ['phone', 'Phone', Phone], ['fleet', 'Fleet', Scribe], ['leaders', 'Leaders', LeaderOptions], ['machines', 'Machines', Machines],
  ['setup', 'Agent setup', AgentSetup],
] as const;

/**
 * A modal sheet over the app. Its pane of terminal opacity leaves the terminals in sight around it (`isVeiled`), and a machine's
 * flow opened from it stands in that pane's place, with Back to the pane it came from.
 */
export function SettingsCard() {
  const bindings = useApp((s) => s.settings.bindings);
  const update = useApp((s) => s.update);
  const box = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  // the pane's cut edge fades while more of it lies below, its rows coming and going as they are read
  const panel = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const [more, readMore] = useMore(panel, 'y');
  useEffect(() => {
    const ro = new ResizeObserver(() => readMore());
    if (rows.current) ro.observe(rows.current);
    return () => ro.disconnect();
  }, []);
  // a machine's flow fills the pane, and a terminal it shows must not give up the sheet's rect
  const covered = useApp((s) => s.hostOpen);
  const hostTerminal = useApp((s) => !!s.hostTerminal);
  useEffect(() => (box.current && !covered ? holdCutout(app.bridge, box.current) : undefined), [covered]);
  const picked = useApp((s) => s.settingsPane) ?? OPACITY_PANE;
  // a window on the home holds its agent setup in the Mac's own folders; a pane that goes leaves the first in its place
  const far = useApp((st) => !!st.via);
  const tabs = PANES.filter(([p]) => p !== 'setup' || far);
  const [pane, , Shown] = tabs.find(([p]) => p === picked) ?? tabs[0];
  // the store holds the pane shown, which decides whether the terminals are veiled
  useEffect(() => { if (pane !== picked) app.store.getState().setSettingsPane(pane); }, [pane, picked]);
  // a terminal in a machine's flow hangs up what runs in it, so the panes wait for its Done or Back
  const pick = (p: string) => {
    if (hostTerminal) return;
    if (covered) app.store.getState().toggleHost(false);
    app.store.getState().setSettingsPane(p);
  };
  // the sheet takes the keys as it opens, on the pane shown, unless something in it has them already
  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) nav.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, []);
  const step = (e: React.KeyboardEvent) => {
    const at = tabs.findIndex(([p]) => p === pane);
    const to = ({ ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: tabs.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = (to + tabs.length) % tabs.length;
    pick(tabs[next][0]);
    nav.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  // the sheet takes a machine's flow with it, but not one whose terminal is in use, which only its own Done or Back ends
  const close = () => {
    if (hostTerminal) return;
    if (covered) app.store.getState().toggleHost(false);
    app.store.getState().toggleSettings(false);
  };
  // a press on a terminal drawn around the sheet never reaches the page; the shell says so, and it closes the sheet as a press on the
  // scrim does, unless a shortcut row is waiting for its chord, which that press answers
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => app.bridge.onMessage((m) => { if (m.type === 'shell.pressedAway' && !app.store.getState().capturingKey) closeRef.current(); }), []);
  return (
    // Esc goes to the page's own handler, which also answers a shortcut row waiting for its chord
    <Dialog testid="settings-sheet" panelTestid="settings" className="set-win" title="Settings" closeX={false} onClose={close} onBack={close} panelRef={box}
      head={<CloseX testid="settings-close" tip={keyTip('Close', 'toggleSettings', bindings)} label="Close the settings" onClose={close} />}
      onKeyDown={(e) => { if (e.key === 'Tab') dialogKeys(close)(e); }}>
      <nav ref={nav} className="set-nav" role="tablist" aria-orientation="vertical" onKeyDown={step}>
        {tabs.map(([p, label]) => (
          <button key={p} id={`set-tab-${p}`} className="list-row" role="tab" aria-selected={p === pane} aria-controls="set-panel" tabIndex={p === pane ? 0 : -1}
            data-testid={`settings-tab-${p}`} onClick={() => pick(p)}>
            {label}{p === 'machine' && update && <i aria-hidden="true" />}
          </button>
        ))}
      </nav>
      <div ref={panel} className="side" role="tabpanel" id="set-panel" aria-labelledby={`set-tab-${pane}`} data-testid="settings-panel" data-more={more} onScroll={readMore}>
        {/* the pane stays mounted under a machine's flow, so Back finds it as it was left */}
        <div ref={rows}><div hidden={covered}><Shown /></div>{covered && <HostSetup embedded />}</div>
      </div>
    </Dialog>
  );
}
