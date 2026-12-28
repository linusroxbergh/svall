#!/usr/bin/env node
// Run by Claude Code and Codex from $SVALL_HOME/hooks as `agent-hook.mjs <claude|codex> <agent pid>`; forwards the hook
// payload to svalld and, on startup, prompts and tool completion, prints its reply as additionalContext. Never blocks the
// agent: exits 0 within 1.5 s of its last try at the socket.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// a session an older svalld started carries SVALL_CHAR_ID
const robotId = process.env.SVALL_ROBOT_ID ?? process.env.SVALL_CHAR_ID;
const term = process.env.SVALL_TERM === '2' ? 2 : undefined;
const backend = process.argv[2] === 'codex' ? 'codex' : 'claude';
const pid = Number(process.argv[3]) || undefined;
const home = process.env.SVALL_HOME ?? path.join(os.homedir(), '.svall');
const done = () => process.exit(0);
// the release's and Svall Dev's hooks both run for every agent, so each acts only for its own variant's homes;
// a home named like neither is a test fleet's, which Svall Dev answers
const variantOf = (h) => {
  const b = path.basename(h);
  return /^\.svall(-[a-z][a-z0-9-]*)?$/.test(b) && !/^\.svall-dev(-|$)/.test(b) ? 'release' : 'dev';
};
// argv[1], unlike import.meta.url, keeps the name of a home that is a symlink
const mine = variantOf(path.dirname(path.dirname(path.resolve(process.argv[1])))) === variantOf(home);
if (!robotId || !mine) done();
const safety = setTimeout(done, 1500);
safety.unref();

const WAITS = new Set(['SessionStart', 'UserPromptSubmit']);

// only what the daemon reads: a whole tool_input can run past the receiver's line limit, so asks keeps a little of it
const KEEP = ['hook_event_name', 'agent_id', 'session_id', 'transcript_path', 'notification_type', 'message', 'background_tasks', 'cwd', 'model', 'prompt', 'prompt_id', 'turn_id', 'tool_name', 'task_id', 'tool_input'];
// a pasted prompt runs to megabytes; only its head is ever shown, and the whole line must stay under the limit
const clip = (k, v) => (k === 'prompt' && typeof v === 'string' ? v.slice(0, 4000) : v);
const fields = (h) => {
  const out = Object.fromEntries(KEEP.filter((k) => h[k] !== undefined).map((k) => [k, clip(k, h[k])]));
  if (h.hook_event_name === 'SessionStart' && h.source === 'compact') out.source = 'compact';
  if (!term && !h.agent_id && h.hook_event_name === 'Stop' && typeof h.last_assistant_message === 'string') {
    out.last_assistant_message = h.last_assistant_message.slice(0, 4000);
  }
  return out;
};
// codex says what it asks permission for inside tool_input, which is otherwise left behind, and its own questions
// are a tool's input
const asked = (h) => {
  if (h.message) return h;
  const why = h.hook_event_name === 'PermissionRequest' ? h.tool_input?.description ?? h.tool_input?.command ?? h.tool_name
    : h.hook_event_name === 'PreToolUse' && h.tool_name === 'request_user_input' ? h.tool_input?.questions?.[0]?.question : undefined;
  const text = Array.isArray(why) ? why.join(' ') : why;
  return typeof text === 'string' && text ? { ...h, message: text.slice(0, 500) } : h;
};
// Claude Code's StopFailure names the API error that ended the turn, and carries the text it showed for it
const failed = (h) => {
  if (h.hook_event_name !== 'StopFailure' || h.message) return h;
  const text = h.last_assistant_message || h.error;
  return typeof text === 'string' && text ? { ...h, message: text.slice(0, 500) } : h;
};
// a permission request keeps of its input only the command, file or URL it asks to use, clipped; any other event none of it
const ASKS = ['command', 'file_path', 'url'];
const asks = (h) => {
  const { tool_input: input, ...rest } = h;
  const kept = h.hook_event_name !== 'PermissionRequest' ? [] : ASKS.flatMap((k) => {
    const v = Array.isArray(input?.[k]) ? input[k].join(' ') : input?.[k];
    return typeof v === 'string' && v ? [[k, v.slice(0, 500)]] : [];
  });
  return kept.length ? { ...rest, tool_input: Object.fromEntries(kept) } : rest;
};
// a Monitor's task is listed at Stop as a shell like any other, so the id it started is what tells them apart
const monitored = (h) => (h.hook_event_name === 'PostToolUse' && h.tool_name === 'Monitor' && typeof h.tool_response?.taskId === 'string'
  ? { ...h, task_id: h.tool_response.taskId } : h);

// a refused connect is tried again for up to 2 s, as a restarting daemon has no socket for a second or two; a tool call's is
// not, as the next one says the same, nor any within a minute of giving up, so a daemon that stays down holds up one hook a minute
const RETRIES = 8;
const RETRY_MS = 250;
const ONCE = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);
const DOWN = path.join(home, 'hooks.down');
const gaveUpLately = () => { try { return Date.now() - fs.statSync(DOWN).mtimeMs < 60_000; } catch { return false; } };

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  let hook = {};
  try { hook = JSON.parse(input); } catch {}
  send(hook, 0);
});

function send(hook, tries) {
  const sock = net.createConnection(path.join(home, 'hooks.sock'));
  sock.on('error', (e) => {
    if (tries >= RETRIES) { try { fs.writeFileSync(DOWN, ''); } catch {} }
    if (tries >= RETRIES || ONCE.has(hook.hook_event_name) || (e.code !== 'ENOENT' && e.code !== 'ECONNREFUSED') || gaveUpLately()) done();
    else { safety.refresh(); setTimeout(() => send(hook, tries + 1), RETRY_MS); }
  });
  sock.on('connect', () => {
    const contextReply = !term && !hook.agent_id && hook.hook_event_name === 'PostToolUse' || undefined;
    sock.write(JSON.stringify({ robotId, term, backend, pid, contextReply, hook: fields(asks(monitored(failed(asked(hook))))) }) + '\n');
    // the exit waits for the write to drain, or a large payload is truncated mid-line and dropped
    if (!contextReply && !WAITS.has(hook.hook_event_name)) { sock.end(done); return; }
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      // the reply is in hand: stop racing the safety timer against a large write
      clearTimeout(safety);
      sock.end();
      try {
        const { additionalContext } = JSON.parse(buf.slice(0, nl));
        // a synchronous write guarantees the whole reply lands before exit, unlike a pipe write racing process.exit
        if (additionalContext) fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: hook.hook_event_name, additionalContext } }));
      } catch {}
      done();
    });
    sock.on('end', done);
  });
}
