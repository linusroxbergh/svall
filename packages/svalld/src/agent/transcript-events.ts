import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { robotSender, type AgentKind } from '@svall/protocol';
import { userSaid } from '../fleet/relay.js';
import { redact } from '../retro/redact.js';
import { answered, submitted } from './claude-transcript.js';
import { eventOf } from './codex-transcript.js';
import { digest } from './reverse-jsonl.js';

type Row = Record<string, unknown>;
const object = (v: unknown): Row => v && typeof v === 'object' ? v as Row : {};
const string = (v: unknown) => typeof v === 'string' ? v : '';
const blocks = (v: unknown) => Array.isArray(v) ? v.map(object) : [];
const printable = (v: unknown): string => typeof v === 'string' ? v : JSON.stringify(v ?? '');
const output = (v: unknown) => Array.isArray(v) ? v.map((part) => {
  if (typeof part === 'string') return part;
  const b = object(part);
  return string(b.text) || (['image', 'input_image', 'audio', 'document'].includes(string(b.type)) ? '[media omitted]' : '');
}).join('\n') : printable(v);
export const clean = (text: string) => redact(stripVTControlCharacters(text).replace(/\r\n?/g, '\n')
  .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replace(/[\ud800-\udfff]/gu, '\ufffd'));

export type Entry = {
  role: 'USER' | 'ROBOT' | 'AGENT' | 'TOOL' | 'RESULT' | 'NOTICE';
  body: string; label?: string; clipped?: boolean; legacy?: boolean;
};
export type RecordEvents = { at?: string; entries: Entry[] };

export function input(text: string): Entry {
  const from = robotSender(text);
  if (from) return { role: 'ROBOT', label: from, body: text.slice(text.indexOf('\n') + 1).replace(/^\[from robot [^\n]*\]\n/, '') };
  if (!userSaid(text) || /^(?:<task-notification>|<system-reminder>|<local-command-|<bash-(?:stdout|stderr|input)>|This session is being continued|Base directory for this skill: |\[Request interrupted by user)/.test(text))
    return { role: 'NOTICE', body: text };
  return { role: 'USER', body: text };
}

// Only resolve Svall's own launch envelope. Never follow a quoted path from a result or a pasted instruction.
export async function expandTask(text: string, tasks: string, id: string): Promise<string | undefined> {
  const match = /^Read and follow your prompt in (?:@"([^"\n]+)"|([^\n]+))$/.exec(text);
  if (!match) return text;
  const file = match[1] ?? match[2];
  const name = path.basename(file);
  if (path.dirname(file) !== tasks || !name.startsWith(id + '-') || !/^[a-z0-9]+\.md$/.test(name.slice(id.length + 1))) return;
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (stat.isFile() && stat.size <= 1024 * 1024) return await handle.readFile('utf8');
    } finally { await handle.close(); }
  } catch { /* the task may be gone */ }
}

function status(code: unknown, state?: unknown) {
  if (typeof code === 'number') return (code === 0 ? 'ok' : 'failed') + ' exit ' + code;
  if (state === 'running') return 'running';
  if (state === 'failed' || state === 'error' || state === 'declined') return 'failed';
  if (state === 'completed' || state === 'success') return 'ok';
  return 'unknown';
}

const tag = (id: unknown) => typeof id === 'string' && id ? ' #' + digest(id).slice(0, 8) : '';
const tool = (name: unknown, given: unknown, id?: unknown): Entry =>
  ({ role: 'TOOL', label: (string(name) || 'call') + tag(id), body: printable(given) });
const result = (printed: unknown, state: string, id?: unknown): Entry =>
  ({ role: 'RESULT', label: state + tag(id), body: output(printed) });

function claude(row: Row, messages: boolean): Entry[] {
  if (row.isSidechain) return [];
  const content = object(row.message).content;
  const out: Entry[] = [];
  if (row.type === 'assistant' && !row.isMeta) {
    if (typeof content === 'string') out.push({ role: 'AGENT', body: content });
    for (const b of blocks(content)) {
      if (b.type === 'text' && string(b.text).trim()) out.push({ role: 'AGENT', body: string(b.text) });
      if (b.type === 'tool_use') out.push(messages ? { role: 'TOOL', body: '' } : tool(b.name, b.input, b.id));
    }
    return out;
  }
  const said = row.isCompactSummary ? undefined : submitted(row) ?? answered(row);
  const text = said ?? (typeof content === 'string' ? content : blocks(content).filter(b => b.type === 'text').map(b => string(b.text)).join('\n'));
  if (said) out.push(input(said));
  else if (row.type === 'user' && text.trim()) {
    // Some older Claude logs have no origin. Do not promote a machine or meta entry to a submission.
    out.push(!row.isCompactSummary && !row.isMeta && !row.origin ? input(text.trim()) : { role: 'NOTICE', body: text });
  }
  if (!messages && row.type === 'user') for (const b of blocks(content)) {
    if (b.type === 'tool_result') out.push(result(b.content, b.is_error ? 'failed' : b.is_error === false ? 'ok' : 'unknown', b.tool_use_id));
  }
  return out;
}

function codex(row: Row, messages: boolean): Entry[] {
  const p = object(row.payload);
  const item = object(p.item);
  const e = eventOf(row);
  if (e && (e.kind === 'agent' || e.kind === 'user')) {
    const entry: Entry = e.kind === 'user' ? input(e.text)
      : { role: 'AGENT', body: e.text, label: item.phase === 'final_answer' ? 'final' : item.phase === 'commentary' ? 'progress' : undefined };
    return [{ ...entry, legacy: p.type !== 'item_completed' }];
  }
  if (messages) return [];
  if (e?.kind === 'tool') return [tool(e.name, e.given, p.call_id)];
  if (e?.kind === 'output') {
    const body = output(e.printed);
    const code = /^(?:Process exited with code |Exit code: )(-?\d+)\s*$/m.exec(body)?.[1];
    return [result(body, status(code === undefined ? undefined : Number(code)), p.call_id)];
  }
  if (p.type === 'item_completed' && item.type === 'McpToolCall') {
    const response = object(item.result);
    const error = object(item.error);
    return [
      tool([item.server, item.tool].filter(Boolean).join('/'), item.arguments, item.id),
      result(error.message ?? response.content, error.message || response.isError ? 'failed' : status(undefined, item.status), item.id),
    ];
  }
  if (p.type === 'item_completed' && item.type === 'CommandExecution') {
    const cmd = Array.isArray(item.command) ? item.command.map(string).join(' ') : item.command;
    const call = tool('command ' + status(item.exit_code, item.status), cmd, item.id);
    return item.aggregated_output ? [call, result(item.aggregated_output, status(item.exit_code, item.status), item.id)] : [call];
  }
  return [];
}

function opencode(row: Row, messages: boolean): Entry[] {
  if (row.kind === 'user' && string(row.text).trim()) return [input(string(row.text))];
  if (row.kind === 'agent' && string(row.text).trim()) return [{ role: 'AGENT', body: string(row.text) }];
  if (messages || (row.kind !== 'tool' && row.kind !== 'output')) return [];
  const e = row.kind === 'tool' ? tool(row.name, row.given, row.call) : result(row.printed, status(row.exitCode, row.status), row.call);
  return [{ ...e, clipped: row.clipped === true || (row.clipped === undefined && e.body.length >= 2000) }];
}

export function recordEvents(kind: AgentKind, line: string, messages: boolean): RecordEvents {
  const row: Row = JSON.parse(line);
  const time = Date.parse(string(row.timestamp));
  const entries = kind === 'claude' ? claude(row, messages) : kind === 'codex' ? codex(row, messages) : opencode(row, messages);
  return { at: Number.isFinite(time) ? new Date(time).toISOString() : undefined, entries };
}
