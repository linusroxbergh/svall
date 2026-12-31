import { LeaderPick } from './Leadership.js';
import { useId } from 'react';
import { ROBOT_NOTE_MAX, columnOf, lastActive, type Robot, type ContextItem, type FleetState, type MachineId, type Params } from '@svall/protocol';
import { app, deps } from './boot.js';
import { copyAndSay, placeRobot, saveRobot, saveRobotContext, setStar } from './actions.js';
import { AddLink, ContextPills } from './ContextList.js';
import { FollowLine, FollowTextarea } from './Field.js';
import { useApp, usePanelWidth, useTick } from './hooks.js';
import { splitRaw } from './host.js';
import { Crown, Caret, Star } from './icons.js';
import { MachineLine, reviewText } from './indicators.js';
import { Info } from './Info.js';
import { keyTip } from './keys.js';
import { ago, hintText } from './map/tokenText.js';
import { handOver, handoverHeld, robotActions } from './menus.js';
import { MoreButton } from './MoreButton.js';
import { SetupLink, useCheck, useRoute } from './OnMachine.js';
import { buttonTry, fieldTry, heldBack, useRefusal } from './frozen.js';
import { awayLine, frozenWhy, machineOf, readOnlyLine } from './placement.js';
import { figureOf, figureUrl, stepFigure } from './portraits.js';
import { usePromptHistory } from './promptHistory.js';
import { DocsList } from './resources/DocsList.js';
import { ResourcesButton } from './ResourcesButton.js';
import { Said } from './Said.js';
import { Section, SideSecs } from './Section.js';
import { contextPctOf, inReview, islandsSorted, isUnread, mainPr, priorityOf, resumeErrorOf, slotStatus, statusName, statusOf, type DisplayStatus } from './selectors.js';

type Patch = Omit<Params<'robot.update'>, 'id'>;

// collapsing is sticky: the card stays shut until the user opens it again.
export function Collapse() {
  const bindings = useApp((s) => s.settings.bindings);
  const width = usePanelWidth('card');
  return (
    <button className="side-collapse" style={width} data-testid="side-collapse" data-tip={keyTip('Hide the side card', 'toggleSideCard', bindings)}
      aria-label="Hide the side card" onClick={() => app.store.getState().toggleSideCard(false)}><Caret dir="right" /></button>
  );
}

function LastCommand({ id, agent }: { id: string; agent: Robot['agent'] }) {
  const { list, at, step } = usePromptHistory(app.api, id, agent);
  if (!agent) return null;
  return (
    <Section name="robot.command" title="Last prompt" testid="side-prompt" head={list.length > 1 && (
      <span className="cmd-nav">
        <button className="ib xs" data-testid="side-prompt-prev" aria-label="Earlier prompt" disabled={at >= list.length - 1} onClick={() => step(1)}><Caret dir="left" /></button>
        <b className="tnum" data-testid="side-prompt-pos">{at + 1}/{list.length}</b>
        <button className="ib xs" data-testid="side-prompt-next" aria-label="Later prompt" disabled={at === 0} onClick={() => step(-1)}><Caret dir="right" /></button>
      </span>
    )}>
      <p className="cmd-text" data-testid="side-prompt-text">{list[at]?.trim().replace(/\n{3,}/g, '\n\n') ?? 'No prompt sent yet'}</p>
    </Section>
  );
}

function PortraitPicker({ id, portrait, figure, refuse }: Pick<Robot, 'id' | 'portrait' | 'figure'> & { refuse?: () => void }) {
  const step = (by: 1 | -1) => saveRobot(deps(), id, { figure: stepFigure(figureOf({ portrait, figure }), by) });
  return (
    <div className="side-portrait" data-testid="side-portrait">
      <button className="ib pnav" data-testid="portrait-prev" aria-label="Previous portrait" {...buttonTry(refuse)} onClick={() => step(-1)}><Caret dir="left" /></button>
      <img className="side-figure" src={figureUrl(figureOf({ portrait, figure }))} alt="robot" draggable={false} />
      <button className="ib pnav" data-testid="portrait-next" aria-label="Next portrait" {...buttonTry(refuse)} onClick={() => step(1)}><Caret dir="right" /></button>
    </div>
  );
}

const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// what the robot is doing, read first: its state in its colour, how long since it last did anything (counting on while a busy
// agent sends nothing), and its PR and open asks
function StatusLine({ c, status, word }: { c: Robot; status: DisplayStatus; word: string }) {
  useTick(10_000);
  const pr = inReview(c) ? mainPr(c) : undefined;
  const asks = c.asks?.open.length ?? 0;
  // the time is the terminal's that gives the state, said when that is the second one
  const second = !!c.second && slotStatus(c, 2) === status && slotStatus(c, 1) !== status;
  const agent = second ? c.second?.agent : c.agent;
  const at = agent ? lastActive(agent) : c.shell.lastOutputAt;
  return (
    <div className="side-status" data-testid="side-status">
      <span className="side-state" style={{ color: `var(--${status})` }}><i className="sdot" data-status={status} />{sentence(word)}</span>
      <span className="side-ago tnum">{ago(at)} ago{second && ' · second terminal'}</span>
      {pr && <span className="pill xs" data-testid="side-pr">{reviewText(pr)}</span>}
      {asks > 0 && <span className="pill xs" data-testid="side-asks">{asks} {asks === 1 ? 'question' : 'questions'}</span>}
    </div>
  );
}

export function SideCard({ id }: { id: string }) {
  const c = useApp((s) => s.fleet.robots[id]);
  const refuse = useRefusal(id);
  const whyId = useId();
  const home = useApp((s) => s.home);
  const homeState = home?.state;
  const readOnly = useApp((s) => { const why = frozenWhy(s, id); return why && `Read-only until ${why.once}.`; });
  const readLine = useApp((s) => readOnlyLine(s, id));
  const machines = useApp((s) => s.fleet.machines);
  const via = useApp((s) => s.via);
  const islands = useApp((s) => s.fleet.islands);
  const columns = useApp((s) => s.fleet.columns);
  const fleet = { machines, islands };
  const hover = useApp((s) => s.dropHover?.kind === 'robot' && s.dropHover.id === id);
  const failed = resumeErrorOf(c);
  const width = usePanelWidth('card');
  const hostRunning = useApp((s) => !!s.host?.running);
  // its name alone, so the starter's other changes redraw nothing here
  const by = useApp((s) => (c?.startedBy && Object.hasOwn(s.fleet.robots, c.startedBy) ? s.fleet.robots[c.startedBy].name : undefined));
  // the ids alone, so another robot's change redraws nothing here; the ones that need the user first
  const started = useApp((s) => Object.values(s.fleet.robots).filter((k) => k.startedBy === id)
    .sort((a, b) => priorityOf(a, s.fleet, s.via) - priorityOf(b, s.fleet, s.via)).map((k) => k.id).join(' '));
  // the ⋯ menu's shell on the robot's machine reads the machines list, asked for here when it lacks the machine
  useRoute(c ? machineOf(fleet, c, via) : undefined);
  if (!c) return null;

  const status = statusOf(c, fleet, via);
  const column = columnOf({ columns }, c).id;
  // a robot on a worker: its folder buttons act there or step aside, and it moves back here
  const placed = machineOf(fleet, c, via);
  const away = awayLine(fleet, c, via, home);
  const cwd = placed ? `${placed}:${c.cwd}` : c.cwd;
  // one on a worker moves back from wherever on the map it stands
  const onHome = c.machine === undefined || c.machine === via?.home;
  const accent = `var(--${status})`;
  const pct = contextPctOf(c);
  const starred = c.star !== undefined;
  const save = (patch: Patch) => saveRobot(deps(), id, patch);
  const saveContext = (context: ContextItem[], removed?: string) => saveRobotContext(deps(), id, context, removed);

  return (
    <aside className="side" style={width} data-testid="side-card" data-drop={`robot:${id}`} data-drop-hover={hover}>
      <div className="side-id">
        <div className="side-head">
          <PortraitPicker id={id} portrait={c.portrait} figure={c.figure} refuse={refuse} />
          {c.leader && <Crown />}
          <FollowLine className="h2" aria-label="Name" key={`name-${id}`} value={c.name} {...fieldTry(refuse, whyId)} data-testid="side-name"
            onSave={(v) => { const name = v.trim(); if (!name || name === c.name) return false; return save({ name }); }} />
          <button className="ib side-star" data-testid="side-star" aria-pressed={starred} data-tip={starred ? 'Unstar' : 'Star'}
            aria-label="Star" {...buttonTry(refuse)} onClick={() => setStar(deps(), id, !starred)}><Star on={starred} size="lg" /></button>
        </div>
        <StatusLine c={c} status={status}
          word={`${status === 'unknown' && readOnly && homeState && homeState !== 'unreachable' && homeState !== 'connecting' ? 'read-only' : statusName(status)}${!c.tmux && !c.second?.tmux && status !== 'unknown' && status !== 'moving' ? ' · asleep' : ''}${isUnread(c) ? ' · unread' : ''}`} />
        {placed && (
          <div className="side-runs">
            <MachineLine name={placed} className="side-on" testid="side-machine" />
            {c.machine && !onHome && !c.moving && !away && <SetupLink key={`${id}:${c.machine}:${c.placement?.generation}`} id={id} machine={c.machine} name={placed} />}
          </div>
        )}
        {placed && away && <AwayLine line={away} readOnly={readOnly} />}
        {readLine && !(placed && away && readOnly) && <div className="side-read-only" data-testid="side-read-only">{readLine}</div>}
        {c.handover && <HandoverLine c={{ ...c, handover: c.handover }} refuse={refuse} />}
        {c.repo && (
          <div className="side-branch" data-testid="side-branch">
            <button className="copy mono" data-testid="side-branch-copy" data-tip={`Copy ${c.repo.branch}`} onClick={() => void copyAndSay(deps(), c.repo!.branch)}>{c.repo.branch}</button>{c.repo.isWorktree && <span className="badge">Worktree</span>}
          </div>
        )}
        {(c.hint || status === 'blocked' || isUnread(c)) && <div className="side-hint" data-testid="side-hint" data-unread={!c.hint && status !== 'blocked' || undefined}>
          {c.hint ? hintText(c) : status === 'blocked' ? 'Answer it in its terminal' : 'Finished a turn you have not read'}</div>}
        {by && <div className="side-by" data-testid="side-started-by">Started by <RobotLink c={{ id: c.startedBy!, name: by }} /></div>}
        {c.relayed?.held && <Held id={id} n={c.relayed.n} promptId={c.relayed.held} refuse={refuse} />}
        {refuse && <span id={whyId} hidden>{refuse.why}</span>}
      </div>
      <SideSecs>
        <Section name="robot.note" title="Note" head={<Info id="robot-note">The agent gets this when it starts. Later edits arrive with your next prompt. The scribe fills it in until you do.</Info>}>
          <FollowTextarea className="fld desc" rows={2} placeholder="What this robot is doing" key={`note-${id}`} value={c.note} {...fieldTry(refuse, whyId)} maxLength={ROBOT_NOTE_MAX} data-testid="side-note"
            onSave={(v) => (v !== c.note ? save({ note: v }) : undefined)} />
        </Section>
        <Section name="robot.context" title="Links and files" head={<Info id="robot-context">The agent gets this list when it starts. Later edits arrive with your next prompt.</Info>}>
          {refuse && !c.context.length ? <div className="set-note" data-testid="side-context-empty">No links or files yet.</div> : (
            <ContextPills items={c.context} ids={{ list: 'side-context', remove: 'context-remove' }} robotId={id} onChange={refuse ? undefined : saveContext} />
          )}
          {!refuse && <AddLink id={id} ids={{ ref: 'context-ref', add: 'context-add' }} onAdd={(item) => saveContext([...c.context, item])} />}
        </Section>
        {started && (
          <Section name="robot.started" title="Robots it started">
            <div className="rows" data-testid="side-started">
              {started.split(' ').map((k) => <StartedRow key={k} id={k} machines={machines} />)}
            </div>
          </Section>
        )}
        <DocsList tier="robot" id={id} />
        <LastCommand key={id} id={id} agent={c.agent} />
        <Section name="robot.details" title="Details">
          <div className="rows">
            <div className="row"><span>Island</span>
              <b><select className="fld inline" aria-label="Island" value={c.islandId} title={islands[c.islandId]?.name} data-testid="side-island" aria-disabled={refuse && true}
                onMouseDownCapture={refuse && ((e) => { e.preventDefault(); refuse(); })} onChange={(e) => (refuse ? refuse() : save({ islandId: e.target.value }))}>
                {islandsSorted(fleet).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select></b>
            </div>
            <div className="row"><span>Column</span>
              <b>{c.columnSource === 'manual' && <small className="side-hand" data-testid="side-hand" data-tip="The scribe leaves it in this column">by hand</small>}
                <select className="fld inline" aria-label="Column" value={column} title={columnOf({ columns }, c).name} data-testid="side-column" aria-disabled={refuse && true}
                  onMouseDownCapture={refuse && ((e) => { e.preventDefault(); refuse(); })}
                  onChange={(e) => (refuse ? refuse() : void placeRobot(deps(), id, e.target.value))}>
                  {columns.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                </select></b>
            </div>
            <LeaderPick key={id} robot={c} refuse={refuse} />
            <div className="row"><span>Model</span><b className={c.agent?.model ? 'side-model mono' : 'side-model'}>{c.agent?.model
              ? <button className="copy" data-testid="side-model-copy" data-tip={`Copy ${c.agent.model}`} onClick={() => void copyAndSay(deps(), c.agent!.model!)}>{c.agent.model}</button>
              : 'no agent'}</b></div>
            <div className="row"><span>Folder</span><b className="mono">
              <button className="copy clip-head" data-tip={`Copy ${cwd}`} data-testid="side-cwd"
                onClick={() => void copyAndSay(deps(), cwd)}><bdi>{c.cwd}</bdi></button>
            </b></div>
            {pct !== undefined && (
              <div className="row"><span>Context used</span>
                <div className="meter" data-testid="side-meter">
                  <span><i style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: accent }} /></span>
                  <b className="tnum">{Math.round(pct)}%</b>
                </div>
              </div>
            )}
            {c.handoverError && <div className="row" data-testid="side-handover-error"><span>Handover stopped</span><div className="set-said" data-error><Said {...splitRaw(c.handoverError)} /></div></div>}
            {failed && <div className="row" data-testid="side-resume-error"><span>Resume failed</span><div className="set-said" data-error><Said {...splitRaw(failed)} /></div></div>}
          </div>
        </Section>
      </SideSecs>
      <div className="acts">
        {placed && away ? <AwayAction name={placed} id={c.machine} running={hostRunning} />
          : <button className="btn sm pri" data-testid="side-open" onClick={() => app.store.getState().focus(id)}>Open terminal</button>}
        <ResourcesButton root={c.repo?.mainRoot ?? c.cwd} machine={c.machine} testid="side-resources" />
        <MoreButton label={`More actions for ${c.name}`} testid="side-more" items={() => robotActions(id, { card: true })} />
      </div>
    </aside>
  );
}

const RobotLink = ({ c }: { c: Pick<Robot, 'id' | 'name'> }) => (
  <button className="copy side-link" data-tip={`Show ${c.name}`} onClick={() => app.store.getState().select(c.id)}>{c.name}</button>
);

function StartedRow({ id, machines }: { id: string; machines: FleetState['machines'] }) {
  const c = useApp((s) => s.fleet.robots[id]);
  const via = useApp((s) => s.via);
  if (!c) return null;
  const status = statusOf(c, { machines }, via);
  return (
    <div className="row"><b><RobotLink c={c} /></b>
      <span className="side-started-status"><i className="sdot" data-status={status} />{statusName(status)}{c.report ? ' · reports back' : ''}</span>
    </div>
  );
}

// robot messages waiting on the user, past the run of them a loop between robots would make
function Held({ id, n, promptId, refuse }: { id: string; n: number; promptId: string; refuse?: () => void }) {
  const answer = (a: 'approve' | 'deny') => app.api().call('robot.answer', { id, answer: a, promptId })
    .catch((e: Error) => app.store.getState().showToast(e, 'error'));
  return (
    <div className="side-away" data-testid="side-held">
      <span>{n} messages from other robots since your last prompt. The next one waits for you.</span>
      <span className="side-held-acts">
        <button className="btn sm" data-testid="side-held-let" {...buttonTry(refuse)} onClick={() => void answer('approve')}>Deliver</button>
        <button className="btn sm" data-testid="side-held-drop" {...buttonTry(refuse)} onClick={() => void answer('deny')}>Discard</button>
      </span>
    </div>
  );
}

// why the robot's machine is out of reach; the card's first button checks it
function AwayLine({ line, readOnly }: { line: string; readOnly?: string }) {
  return (
    <div className="side-away" data-testid="side-away">
      <span>{line}{readOnly && <small data-testid="side-away-read-only">{readOnly}</small>}</span>
    </div>
  );
}

// a check of the machine out of reach, whose release row offers the upgrade when it is the machine's to take;
// on this Mac's copy of the fleet it is the home that is out of reach, and the home is tried again
function AwayAction({ name, id, running }: { name: string; id?: MachineId; running: boolean }) {
  const run = useCheck(name, id);
  const copy = useApp((s) => !!s.via && !s.via.online);
  return copy ? <button className="btn sm pri" data-testid="side-away-retry" onClick={() => app.api().retryHome()}>Try again</button>
    : <button className="btn sm pri" data-testid="side-away-run" disabled={running} aria-label={`Check ${name}`}
      data-tip={`Check ${name}\nRuns the checks on ${name} now`} onClick={run}><span className="btn-label">Check {name}</span></button>;
}

// a handover under way is a state of the robot, said under its name; one stopped after the new conversation began is finished from here
function HandoverLine({ c, refuse }: { c: Robot & { handover: NonNullable<Robot['handover']> }; refuse?: () => void }) {
  const error = !!c.handoverError;
  const recover = !!c.handover.original && error;
  const held = useApp((s) => (recover ? handoverHeld(s, c) : undefined));
  return (
    <div className="side-away" data-testid="side-handover-state">
      <span>{error ? 'Handover stopped' : c.handover.phase === 'waiting' ? 'Handing over · waiting for the turn to end' : 'Handing over…'}
        {held && <small data-testid="side-handover-held">{held}</small>}</span>
      {recover && <button className="btn sm" data-testid="side-handover" data-tip="Keeps the new conversation if it started, otherwise goes back to the old one"
        {...heldBack(held)} {...buttonTry(refuse)} onClick={() => void handOver(c.id, true)}>Finish handover</button>}
    </div>
  );
}
