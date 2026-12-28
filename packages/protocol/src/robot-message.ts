import { shq } from './shell.js';
import type { Agent, FleetState, Robot } from './state.js';

// a control byte would reach the agent as a key typed past the paste's end, as Esc [201~ ends a bracketed paste
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
// a name on one line and short enough that the header outlives the 2000-character clip of a prompt read back
const NAME_MAX = 200;
const oneLine = (s: string, max = Infinity) => s.replace(/\s+/g, ' ').replace(CONTROL, '').slice(0, max);

// Names are unique across the fleet. Keep the id when the displayed name would change,
// look like an option or an id, or make the header exceed robot.send's 1024-character allowance.
export function robotNameArg(name: string): string | undefined {
  if (!name.trim() || name !== oneLine(name, NAME_MAX) || /^(?:-|c_[a-z0-9]{6}$)/.test(name)) return;
  if (name.includes('; reply with svall robot send ')) return;
  const word = shq(name);
  return name.length + word.length + 64 <= 1024 ? word : undefined;
}

/** `text` as robot `from`'s message, after a line naming the sender and how to answer it. */
export function robotMessage(from: { name: string; id: string }, text: string): string {
  const target = robotNameArg(from.name) ?? from.id;
  const sender = target === from.id ? `${oneLine(from.name, NAME_MAX)} (${from.id})` : from.name;
  return `[from robot ${sender}; reply with svall robot send ${target}]\n${text.replace(/\r\n?/g, '\n').replace(CONTROL, '')}`;
}

// Claude Code keeps a paste it shows collapsed inside <pasted_content id="…">
const WRAPPED = String.raw`^\s*(?:<pasted_content id="[^"]*">\n)?`;
const HEADER = new RegExp(String.raw`${WRAPPED}\[from robot ([^\n]{1,${NAME_MAX}}); reply with svall robot send ('[^\n]*')\](?:\n|$)`);
const BY_ID = new RegExp(String.raw`${WRAPPED}\[from robot ([^\n]*) \((c_[a-z0-9]{6})\); reply with svall robot send \2\](?:\n|$)`);
const NOTICE = new RegExp(String.raw`${WRAPPED}\[svall\] (?:robot "(?:[^"\\\n]|\\.)*"|[^\n]* \(c_[a-z0-9]{6}\)) `);

/** Read the first line only, including the id-based format in older transcripts and inboxes. */
export function parseRobotMessage(prompt: string) {
  const named = HEADER.exec(prompt);
  if (named && robotNameArg(named[1]) === named[2])
    return { name: named[1], ref: named[1], body: prompt.slice(named[0].length) };
  const old = BY_ID.exec(prompt);
  if (old) return { name: old[1] || old[2], ref: old[2], body: prompt.slice(old[0].length) };
}

/** The sender as addressed in the message, which may have since been renamed. */
export const robotSender = (prompt: string): string | undefined => parseRobotMessage(prompt)?.ref;

/** svalld's line about robot `c`, one line whatever `rest` holds. */
export const robotNotice = (c: { name: string; id: string }, rest: string): string =>
  `[svall] robot ${JSON.stringify(oneLine(c.name, NAME_MAX) || c.id)} ${oneLine(rest)}`;

/** Whether a robot or svalld typed `prompt`, rather than the user. */
export const isRobotSaid = (prompt: string): boolean => !!robotSender(prompt) || NOTICE.test(prompt);

/** The robot messages one robot takes with no prompt of the user's between them, past which the next waits on the user. */
export const RELAY_LIMIT = 200;

// text as a hook hands a prompt on, control bytes and whitespace aside
const plain = (s: string) => s.replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(/\s+/g, ' ').trim();

/** The head of a request's text, which a report on it knows the request by. */
export const says = (text: string): string => plain(text).slice(0, 80);

/** Whether `text` is the request a report knows by its head. */
export const saysIn = (r: { says?: string }, text: string): boolean => !r.says || plain(text).includes(r.says);

/** Whether `c`'s newest prompt is the request a report is owed on. An agent takes a prompt sent mid-turn into that turn,
 *  Claude Code and Codex under the turn's id, OpenCode under one of its own; a robot's message or svalld's line so taken
 *  leaves it the request's turn. */
export const reportBegan = (c: Robot): boolean => {
  const r = c.report;
  const p = c.agent?.lastPrompt;
  if (!r || !p) return false;
  if (r.prompt) return (p.id === r.prompt && saysIn(r, p.text)) || isRobotSaid(p.text);
  if (p.id === r.after) return false;
  if (!r.tagged) return saysIn(r, p.text);
  const message = parseRobotMessage(p.text);
  return !!message && message.ref === (r.sender ?? r.to) && saysIn(r, message.body);
};

/** The robot a report on `c`'s request goes to, while it is owed and that robot has an agent, live or dormant, to take it. */
export const owedTo = (f: Pick<FleetState, 'robots'>, c: Robot): Robot | undefined => {
  const to = c.report && reportBegan(c) && Object.hasOwn(f.robots, c.report.to) ? f.robots[c.report.to] : undefined;
  return to?.agent ? to : undefined;
};

/** The agent a robot's main terminal shows: one whose robot messages wait on the user asks the user, unless its agent asks first. */
export const shownAgent = (c: Robot): Agent | undefined => {
  if (!c.relayed?.held || !c.agent || c.agent.status === 'blocked') return c.agent;
  const { askedTool: _, askedFor: __, ...agent } = c.agent;
  return { ...agent, status: 'blocked', prompt: `${c.relayed.n} robot messages since your last prompt; let robots carry on?`, promptId: c.relayed.held };
};
