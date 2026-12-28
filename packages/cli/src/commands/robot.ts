import fs from 'node:fs';
import path from 'node:path';
import { homeWord } from '@svall/svalld/machine';
import { codexPaths } from '@svall/svalld/codex/install';
import { expandHome } from '@svall/svalld/paths';
import { leaderAgreement, leaderLines, leadershipOf, type LeaderSettings } from '@svall/protocol/leadership';
import { ask } from '../prompt.js';
import type { AgentStatus, Blocker, MoveSheet, Robot, SendDelivery } from '@svall/protocol';
import { Refusal, WORKTREE_ACTION, convertLine, moveSummary } from '@svall/protocol/placement';
import { RELAY_LIMIT } from '@svall/protocol/robot-message';
import { AgentKind, keptSession } from '@svall/protocol/state';
import { ApiError } from '@svall/protocol/wire';
import type { Client } from '../client.js';
import { LOCAL } from '../controller/registry.js';
import { editContext, type ContextFlags } from '../context.js';
import { printResult, table } from '../format.js';
import { readStatus, statusText, contextOf, resumeFailures, stateOf, workerRow, workerStatus } from '../render.js';
import type { There } from './host.js';
import { int, interruptChoice, point } from './parse.js';
import { robotId, islandId, machineId, NoMatch } from './resolve.js';
import { withClient, withFleet } from '../client.js';

// Codex's newest Terra, first in the model list Codex refreshes as models ship; Codex has no alias that follows it
function newestTerra(): string | undefined {
  try {
    const { models } = JSON.parse(fs.readFileSync(path.join(codexPaths().dir, 'models_cache.json'), 'utf8')) as { models: { slug: string; visibility?: string; priority?: number }[] };
    return models.filter((m) => /^[\w.-]*terra[\w.-]*$/.test(m.slug) && m.visibility === 'list').sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))[0]?.slug;
  } catch { return undefined; }
}

// what a robot's robot starts unless --command names a model: the priciest models are the user's to ask for
function robotStart(agent: string): string | undefined {
  if (agent === 'claude') return 'claude --model opus';
  const terra = agent === 'codex' ? newestTerra() : undefined;
  return terra && `codex -m ${terra}`;
}

// the robot this CLI runs in; a session an older svalld started carries SVALL_CHAR_ID
const callerRobot = (): string | undefined => process.env.SVALL_ROBOT_ID ?? process.env.SVALL_CHAR_ID;

// Agreement belongs to the user. A robot never reads a yes from stdin or changes its own role.
async function agree(c: Client, l: LeaderSettings, explicit = false): Promise<void> {
  if (callerRobot()) throw new Error('only the user can agree to leaders, outside a robot');
  if (l.agreed) return;
  const terms = leaderAgreement(l).join('\n');
  if (!explicit) {
    if (!process.stdin.isTTY) throw new Error(`${terms}\nRun svall robot leadership --agree outside a robot first.`);
    if (!/^y(es)?$/i.test((await ask(`${terms}\nAllow leaders in this fleet? [y/N] `)).trim())) throw new Error('Leader setup cancelled');
  }
  await c.call('robot.leadership.set', { agreed: true });
}

function askingRobot(): string {
  const id = callerRobot();
  if (!id || process.env.SVALL_TERM === '2') throw new Error("run this in a robot's first terminal; anywhere else, ask the user in chat alone");
  return id;
}

/** The agent `svall robot new` starts: a named one, or the main agent for a bare --agent or a --run with no --command. */
export function agentFor(o: { agent?: string | true; claude?: boolean; codex?: boolean; opencode?: boolean; command?: string; run?: string }, main: AgentKind): string | undefined {
  const named = o.agent === true ? main : o.agent ?? (o.claude ? 'claude' : o.codex ? 'codex' : o.opencode ? 'opencode' : undefined);
  return named ?? (o.run && !o.command ? main : undefined);
}

// the protocol takes no term for the main terminal, so --term 1 becomes an absent one
export function termOf(v: string | undefined): 2 | undefined {
  if (v === undefined || v === '1') return undefined;
  if (v === '2') return 2;
  throw new Error(`bad --term "${v}", expected 1 or 2`);
}

/** What a move carries, as one line, with what it does to a main checkout and to a question or a turn under way. */
function sheetLine(s: MoveSheet, repo: string | undefined, machine: string): string {
  return [
    moveSummary(s, repo, machine),
    ...(s.converts ? [convertLine(s.converts)] : []),
    ...(s.question ? ['its open question is dropped; it asks again'] : []),
    ...(s.interrupts ? ['what still runs is interrupted'] : []),
  ].join(' · ');
}

// each check that failed as one sentence and one action, the first as the refusal, as the checks or the move itself refused it
function refuseMove(r: Refusal, json: boolean): void {
  if (json) printResult({ ok: false, refusal: r }, true);
  else {
    const line = (b: Blocker, head: string): string => `${head}: ${b.reason}\n  → ${b.action}${b.action === WORKTREE_ACTION ? ' (--own-worktree)' : ''}\n`;
    process.stderr.write([line(r, 'refused'), ...(r.more ?? []).map((b) => line(b, 'and'))].join(''));
  }
  process.exitCode = 2;
}

export function robotActions(connect: () => Promise<Client>, json: () => boolean, there: (machine: string) => There | Promise<There>) {
  const printAsks = (c: Robot): void => {
    const open = c.asks?.open ?? [];
    printResult(open, json(), () => open.map((a) => `${a.n} ${a.label}: ${a.text}`).join('\n') || `${c.name} has no open asks`);
  };
  // what run and send print: delivered, queued or held, or the refusal of an agent waiting on an answer, exiting 2
  const deliver = async (send: () => Promise<{ delivery: SendDelivery }>): Promise<void> => {
    try {
      const r = await send();
      printResult(r, json(), () => (r.delivery === 'queued' ? 'queued: it goes in once the prompt line is clear'
        : r.delivery === 'held' ? `held: it has taken ${RELAY_LIMIT} robot messages since the user last prompted it; it goes in once the user lets it` : r.delivery));
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'blocked') throw e;
      process.stderr.write(`refused: ${e.message}\n`);
      process.exitCode = 2;
    }
  };

  return {
    list: (o: { island?: string; startedBy?: string }) => withFleet(connect, async (_c, state) => {
    const island = o.island ? islandId(state, o.island) : undefined;
    const by = o.startedBy ? robotId(state, o.startedBy) : undefined;
    const robots = Object.values(state.robots).filter((ch) => (!island || ch.islandId === island) && (!by || ch.startedBy === by));
    printResult(robots, json(), () => [table(robots.map((ch) => ({
      id: ch.id, island: state.islands[ch.islandId]?.name ?? ch.islandId, name: ch.leader ? `♛ ${ch.name}` : ch.name, state: stateOf(ch),
      ctx: contextOf(ch), branch: ch.repo?.branch ?? '', cwd: ch.cwd,
      cell: `${ch.cell.x},${ch.cell.y}`,
    }))), ...robots.flatMap(resumeFailures)].join('\n'));
    }),

    workers: (ref?: string) => withFleet(connect, async (_c, state) => {
      const caller = ref ?? callerRobot();
      if (!caller) throw new Error('name a robot or run svall robot workers inside one');
      const id = robotId(state, caller);
      const workers = Object.values(state.robots)
        .filter((c) => c.id !== id && (c.startedBy === id || c.report?.to === id))
        .map((c) => workerStatus(state, c));
      printResult(workers, json(), () => table(workers.map(workerRow)));
    }),

    new: async (o: { island: string; cwd: string; name?: string; agent?: string | true; claude?: boolean; codex?: boolean; opencode?: boolean; command?: string; cell?: string; run?: string; agentProfile?: string; report?: boolean; leader?: true }) => {
      if (typeof o.agent === 'string' && !AgentKind.safeParse(o.agent).success) throw new Error(`unknown agent ${o.agent}; use claude, codex or opencode`);
      const by = callerRobot();
      if (o.report && !o.run) throw new Error('--report needs --run: it reports on that prompt');
      if (o.report && !by) throw new Error('--report needs a robot to report to; run it inside one');
      // a report goes to the robot's first terminal
      if (o.report && process.env.SVALL_TERM === '2') throw new Error("start it from the robot's first terminal, where the report comes back");
      const cell = point(o.cell, '--cell');
      await withFleet(connect, async (c, state) => {
        const agent = agentFor(o, state.mainAgent ?? 'claude');
        if (o.report && !Object.hasOwn(state.robots, by!)) throw new Error(`robot ${by} is no longer in the fleet, so --report has nobody to report to`);
        // the daemon would give a taken name a number, and the name would go on reaching the robot that has it
        const name = o.name?.toLowerCase();
        const taken = name !== undefined && Object.values(state.robots).find((ch) => ch.name.toLowerCase() === name);
        if (taken) throw new Error(`robot "${taken.name}" already exists (${taken.id}); pick another name`);
        const island = islandId(state, o.island);
        const caller = by && Object.hasOwn(state.robots, by) ? state.robots[by] : undefined;
        if (process.env.SVALL_TERM === '2' && (caller?.leader || o.leader)) throw new Error("delegate from the leader's first terminal");
        if (o.leader && by && !caller) throw new Error(`robot ${by} is no longer in this fleet and cannot start a leader`);
        if (o.leader && !by) await agree(c, leadershipOf(state));
        // Leader instructions can request a model with --command. Otherwise use the agent's own default.
        const command = agent ? (by && !caller?.leader && !caller?.delegated && robotStart(agent)) || agent : o.command;
        const ch = await c.call('robot.create', {
          islandId: island, cwd: path.resolve(expandHome(o.cwd)), name: o.name, command, cell, run: o.run, agentProfile: o.agentProfile,
          ...(o.leader && { leader: true }), ...(caller && { startedBy: caller.id }), ...(o.report && { report: true }),
        });
        if (o.leader && !ch.leader) throw new Error(`robot ${ch.id} was created without the requested Leader role. Check the fleet version before continuing.`);
        printResult(ch, json(), () => ch.id);
        if (ch.runSent === false) {
          process.stderr.write(o.report ? `prompt not sent; svall robot send ${ch.id} "<prompt>" --report sends it\n` : `prompt not sent; svall robot run ${ch.id} "<prompt>" sends it\n`);
          process.exitCode = 2;
        }
      });
    },

    move: async (id: string, { island, cell, machine: to, interruptAfter, carry, ownWorktree, retry }: { island?: string; cell?: string; machine?: string; interruptAfter?: string; carry?: string[]; ownWorktree?: boolean; retry?: boolean }) => {
      if (!island && !to && !retry) throw new Error('name one of --island, --machine and --retry');
      if (retry) {
        await withFleet(connect, async (c, state) => {
          const robot = state.robots[robotId(state, id)];
          if (!robot.moving) throw new Error(`${robot.name} is in no move to retry`);
          const moveId = robot.moving.id;
          await c.call('robot.moveRetry', { moveId });
          printResult({ moveId }, json(), () => moveId);
        });
        return;
      }
      if (island) {
        await withFleet(connect, async (c, state) => {
          const ch = await c.call('robot.move', { id: robotId(state, id), islandId: islandId(state, island), cell: point(cell, '--cell') });
          printResult(ch, json(), () => `${ch.id} ${stateOf(ch)}`);
        });
        return;
      }
      const interrupt = interruptChoice(interruptAfter);
      await withFleet(connect, async (c, state) => {
        const robot = state.robots[robotId(state, id)];
        // this machine is the home, whose id its own system.info answers; a worker's daemon answers its own, which the fleet lists
        const machine = to === LOCAL ? (await c.call('system.info', {})).machineId : machineId(state, to!);
        const worker = to === LOCAL && state.machines?.[machine];
        if (worker) { refuseMove({ reason: `this terminal is on ${worker.name}`, action: `run this on ${(await c.call('fleet.home', {})).name}`, details: [] }, json()); return; }
        const params = { id: robot.id, machine, ...(carry && { carry }), ...interrupt, ...(ownWorktree && { ownWorktree }) };
        const checked = await c.call('robot.moveCheck', params);
        if (!checked.ok) { refuseMove(checked.refusal, json()); return; }
        if (!json()) process.stdout.write(`${sheetLine(checked.sheet, robot.repo && path.basename(robot.repo.mainRoot), to === LOCAL ? homeWord() : state.machines![machine].name)}\n`);
        let moveId: string;
        try {
          ({ moveId } = await c.call('robot.moveTo', params));
        } catch (e) {
          const refusal = e instanceof ApiError && e.code === 'refused' ? Refusal.safeParse(e.data?.refusal) : undefined;
          if (!refusal?.success) throw e;
          refuseMove(refusal.data, json());
          return;
        }
        // what of its agent setup will not work where it lands, which a daemon that cannot list it, as a worker's, leaves
        // unsaid; the way back to this Mac takes it all along
        const rows = to === LOCAL ? [] : (await c.call('machines.setup', { machine, robot: robot.id }).catch(() => ({ rows: [] }))).rows;
        const setup = rows.filter((r) => r.gap);
        if (setup.length && !json()) {
          const name = state.machines![machine].name;
          const { robotSetupText } = await import('./host.js');
          process.stdout.write(`${robotSetupText(setup, robot.name, name, await there(name))}\n`);
        }
        printResult({ ok: true, sheet: checked.sheet, moveId, ...(setup.length > 0 && { setup }) }, json(), () => moveId);
      });
    },

    run: (id: string, text: string[], o: { enter: boolean; term?: string }) => withFleet(connect, (c, state) =>
      deliver(() => c.call('robot.run', { id: robotId(state, id), text: text.join(' '), enter: o.enter, term: termOf(o.term) }))),

    send: (id: string, text: string[], o: { report?: boolean }) => {
      const from = callerRobot();
      if (!from) throw new Error('run this inside a robot; svall robot run types as the user');
      // the header names the robot, not the terminal, so an answer goes to its first
      if (process.env.SVALL_TERM === '2') throw new Error("send from the robot's first terminal, where an answer comes back");
      return withFleet(connect, (c, state) => deliver(() => c.call('robot.send', { id: robotId(state, id), from: robotId(state, from), text: text.join(' '), ...(o.report && { report: true }) })));
    },

    read: (ref: string, o: {
      transcript?: boolean; last?: boolean; status?: boolean; lastUser?: boolean; lines?: string; term?: string;
      detail?: 'messages' | 'tools' | 'full'; chars?: string; before?: string; after?: string;
      previous?: string;
    }) => withFleet(connect, async (c, state) => {
      const id = robotId(state, ref);
      if (o.previous && (!o.transcript || o.lines !== undefined || o.term === '2')) throw new Error('--previous requires --transcript on the main terminal without --lines');
      const term = termOf(o.term);
      const range = o.detail !== undefined || o.before !== undefined || o.after !== undefined;
      if (range && !o.transcript) throw new Error('--detail, --before and --after require --transcript');
      if (o.chars !== undefined && !o.transcript && !o.lastUser) throw new Error('--chars requires --transcript or --last-user');
      if (o.lines !== undefined && (range || o.chars !== undefined)) throw new Error('--lines cannot be used with character windows');
      if (o.status) {
        const status = readStatus(state, state.robots[id], term);
        return printResult(status, json(), () => statusText(status));
      }
      if (!o.lastUser && (!o.transcript || o.lines !== undefined)) {
        const r = await c.call('robot.read', { id, source: o.last ? 'last' : o.transcript ? 'transcript' : 'screen', lines: int(o.lines ?? '50', '--lines', { min: 1 }), term });
        return printResult(r, json(), () => r.text);
      }
      const chars = int(o.chars ?? '10000', '--chars', { min: 1, max: 100000 });
      const r = await c.call('robot.transcript', o.lastUser ? { id, term, chars, view: 'last-user' }
        : { id, term, chars, detail: o.detail, before: o.before, after: o.after, ...(o.previous && { previous: o.previous }) }).catch((e: unknown) => {
        if (e instanceof ApiError && e.code === 'unknown_method')
          throw new Error('upgrade the Svall machines on this route for bounded reads, or use --transcript --lines 50 for legacy output');
        throw e;
      });
      if (json()) return printResult(r, true);
      if ('start' in r) {
        process.stdout.write(r.text);
        if (r.partial) process.stderr.write('partial transcript: ' + r.warnings?.join(', ') + '\n');
        if (r.before) process.stderr.write('older entries available with --json and --before\n');
      } else {
        process.stdout.write(r.text || (r.latestUserMeta.source === 'none' ? '[no user request]' : '[user request unavailable]'));
        if (r.latestUserMeta.source === 'hook') process.stderr.write('pending prompt from hook\n');
        if (r.latestUserMeta.truncated) process.stderr.write('user request truncated\n');
      }
    }),

    wait: async (id: string, o: { until: string; timeout: string; term?: string }) => {
      // the client's own timer takes 31 bits of milliseconds
      const wait = { until: o.until.split(',') as AgentStatus[], timeoutMs: int(o.timeout, '--timeout', { min: 0, max: 2_000_000 }) * 1000, term: termOf(o.term) };
      const r = await withFleet(connect, async (c, state) => {
        let target: string | undefined;
        // a robot closed before the wait began is as gone as one that closes during it; stderr tells a typo apart
        try { target = robotId(state, id); } catch (e) {
          if (!(e instanceof NoMatch)) throw e;
          process.stderr.write(`svall: ${e.message}\n`);
        }
        return target === undefined ? { status: 'gone' as const } : await c.call('robot.wait', { id: target, ...wait });
      });
      printResult(r, json(), () => r.status);
      if (r.status === 'timeout') process.exitCode = 2;
      if (r.status === 'gone') process.exitCode = 3;
    },

    leadership: (o: { agree?: boolean }) => withFleet(connect, async (c, state) => {
      const l = leadershipOf(state);
      if (o.agree) { await agree(c, l, true); l.agreed = true; }
      const instructions = leaderLines(l).join('\n');
      printResult({ ...l, instructions }, json(), () => [
        ...leaderAgreement(l), l.agreed ? 'Leaders allowed' : 'To allow leaders, run svall robot leadership --agree outside a robot.', '', instructions,
      ].join('\n'));
    }),

    update: async (id: string, o: { name?: string; note?: string; noteFile?: string; island?: string; agentProfile?: string; leader?: boolean } & ContextFlags & { instructions?: string }) => {
      if (o.leader !== undefined && callerRobot()) throw new Error('only the user can change a Leader role, outside a robot');
      if (o.note !== undefined && o.noteFile) throw new Error('use --note or --note-file, not both');
      await withFleet(connect, async (c, state) => {
        const current = state.robots[robotId(state, id)];
        if (o.leader) await agree(c, leadershipOf(state));
        const ch = await c.call('robot.update', {
          id: current.id, leader: o.leader, name: o.name,
          note: o.noteFile ? fs.readFileSync(expandHome(o.noteFile), 'utf8').trim() : o.note,
          islandId: o.island && islandId(state, o.island), context: editContext(current.context, o), removed: o.drop.length ? o.drop : undefined, instructions: o.instructions, agentProfile: o.agentProfile,
        });
        if (o.leader !== undefined && !!ch.leader !== o.leader) throw new Error(`the Leader role on ${ch.id} did not change. Check the fleet version.`);
        printResult(ch, json(), () => `${ch.id} ${ch.name}`);
      });
    },

    show: (id: string) => withFleet(connect, async (c, state) => {
    const ch = state.robots[robotId(state, id)];
    const r = await c.call('robot.show', { id: ch.id });
    printResult(r, json(), () => r.text);
    }),

    ask: (o: { title: string; question: string; recommendation?: string }) => {
      const id = askingRobot();
      const question = o.question.trim();
      if (!question) throw new Error('--question cannot be empty');
      const text = o.recommendation?.trim() ? `${question}\nRecommendation: ${o.recommendation.trim()}` : question;
      return withClient(connect, async (c) => {
        const result = await c.call('robot.asks.add', { id, label: o.title, text });
        printResult(result, json(), () => `Saved ask ${result.n}. Write it in chat now too, and in this turn's final message.`);
      });
    },

    resolve: (number?: string) => {
      const id = askingRobot();
      if (number === undefined) return withFleet(connect, async (_c, state) => printAsks(state.robots[robotId(state, id)]));
      const n = int(number, 'number', { min: 1 });
      return withClient(connect, async (c) => {
        const result = await c.call('robot.asks.resolve', { id, n });
        printResult(result, json(), () => result.resolved ? `Resolved ask ${n}.` : `Ask ${n} is not open.`);
      });
    },

    asks: (id: string, o: { clear?: boolean }) => withFleet(connect, async (c, state) => {
      const ch = state.robots[robotId(state, id)];
      if (o.clear) {
        const r = await c.call('robot.asks.clear', { id: ch.id });
        const held = ch.asks?.sent?.delivery === 'queued' ? ch.asks.sent.text : undefined;
        printResult(r, json(), () => (r.text ? `cleared, and took back your message on them:\n${r.text}`
          : held ? `cleared; ${ch.name}'s machine may still hold your message on them, which goes in when its prompt line frees:\n${held}` : 'cleared'));
        return;
      }
      printAsks(ch);
    }),

    seen: (id: string) => withFleet(connect, async (c, state) => {
    const ch = await c.call('robot.seen', { id: robotId(state, id) });
    printResult(ch, json(), () => `${ch.id} ${stateOf(ch)}`);
    }),

    handover: (id: string | undefined, o: { note?: string; noteFile?: string; history?: boolean; status?: boolean; recover?: boolean }) =>
      withFleet(connect, async (c, state) => {
        const by = callerRobot();
        if (!id && !by) throw new Error('give a robot id or run inside a robot');
        const target = robotId(state, id ?? by!);
        const r = state.robots[target];
        if (o.history) {
          const entries = [...(r.checkpoint ? [r.checkpoint] : []), ...(r.history ?? []).slice().reverse()];
          return printResult(entries, json(), () => entries.map((e, i) => [
            `${!i ? 'Current' : 'Previous'} checkpoint ${new Date(e.at).toISOString()} · ${e.kind} ${e.sessionId}`,
            e.machine && `Machine ${state.machines?.[e.machine]?.name ?? e.machine}`, `Note ${e.file}`, `Conversation ${e.transcriptPath}`,
            `svall robot read ${target} --transcript --previous ${e.sessionId}`,
            'note' in e && e.note,
          ].filter(Boolean).join('\n')).join('\n\n') || 'No handovers yet');
        }
        if (o.status) {
          const status = r.handoverError ? (r.handover ? 'stalled' : 'failed') : r.handover?.phase ?? (r.checkpoint ? 'started' : 'none');
          return printResult({ status, error: r.handoverError }, json(), () => [status, r.handoverError].filter(Boolean).join(' · '));
        }
        if (target === by && process.env.SVALL_TERM === '2') throw new Error("hand over from the robot's first terminal");
        const note = o.noteFile !== undefined ? fs.readFileSync(expandHome(o.noteFile), 'utf8') : o.note === '-' ? fs.readFileSync(0, 'utf8') : o.note;
        if (note !== undefined && !note.trim()) throw new Error('the checkpoint is empty');
        const result = await c.call('robot.handover', { id: target, ...(note !== undefined && { note }),
          ...(r.agent && { sessionId: r.agent.sessionId }), ...(target === by && { self: true }), ...(o.recover && { recover: true }) });
        printResult(result, json(), () => ({
          delivered: 'Asked the agent to prepare a checkpoint.', queued: 'Queued the request to prepare a checkpoint.',
          waiting: 'Checkpoint queued. End this turn now. The handover will wait for it to finish.',
          started: `Started fresh session ${result.sessionId}.`, recovered: 'Recovered the handover.',
        })[result.status]);
      }),

    revive: (id: string, o: { fresh?: boolean; term?: string }) => {
      if (o.term !== undefined && !o.fresh) throw new Error('--term goes with --fresh');
      const term = termOf(o.term);
      return withFleet(connect, async (c, state) => {
        const target = robotId(state, id);
        const old = (term === 2 ? state.robots[target]?.second : state.robots[target])?.agent;
        const ch = o.fresh ? await c.call('robot.fresh', { id: target, ...(term && { term }) }) : await c.call('robot.revive', { id: target });
        printResult(ch, json(), () => `${ch.id} ${stateOf(ch)}${o.fresh && old ? `; ${keptSession(old)}` : ''}`);
      });
    },

    archive: (id: string) => withFleet(connect, async (c, state) => {
      const target = robotId(state, id);
      const by = callerRobot();
      if (by && (!state.robots[by]?.leader || by === target)) throw new Error('only a leader can archive another robot from inside a robot');
      if (by && (process.env.SVALL_TERM === '2' || state.robots[target]?.startedBy !== by)) {
        throw new Error("archive only workers you started, from the leader's first terminal");
      }
      await c.call('robot.archive', { id: target });
      printResult({}, json(), () => 'archived');
    }),

    close: (id: string) => withFleet(connect, async (c, state) => {
      await c.call('robot.close', { id: robotId(state, id) });
      printResult({}, json(), () => 'closed');
    }),
  };
}
