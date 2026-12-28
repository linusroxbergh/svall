import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { boot, stopFleets } from './fleet-boot.js';
import { cleanHomes, hasTmux, makeHome, waitFor } from './helpers.js';

afterEach(async () => { await stopFleets(); vi.unstubAllEnvs(); cleanHomes(); });

// The first launch, exit verification, replacement launch and rollback each have their own
// bounded waits. Leave time for their errors to surface under concurrent macOS tmux tests.
it.runIf(hasTmux())('hands off a real pane through the hooks socket, in place, only once its former process exits', { timeout: 60_000 }, async ({ onTestFailed }) => {
  let stage = 'boot';
  let state: () => unknown = () => undefined;
  onTestFailed(() => { console.error('handover failure', { stage, state: state() }); });
  const dir = makeHome();
  // A node-launched Claude with a prompt line, a private transcript per launch and a different session each time.
  fs.writeFileSync(path.join(dir, 'claude'), `#!/usr/bin/env node
const fs = require('node:fs'), net = require('node:net');
const id = require('node:crypto').randomUUID();
const home = process.env.SVALL_HOME, file = process.cwd() + '/' + id + '.jsonl';
const prompt = process.argv.at(-1);
fs.writeFileSync(file, JSON.stringify({type: 'user', message: {role:'user', content:prompt}}) + '\\n');
const socket = net.createConnection(home + '/hooks.sock', () => {
  process.stdout.write('\\r\\n❯ ');
  for (const name of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
    socket.write(JSON.stringify({robotId: process.env.SVALL_ROBOT_ID, backend:'claude', pid:process.pid,
      hook:{hook_event_name:name, session_id:id, transcript_path:file, prompt_id:id, prompt}}) + '\\n');
  }
  socket.end();
});
socket.on('data', () => {});
process.stdin.resume();
`, { mode: 0o755 });
  vi.stubEnv('PATH', dir + ':' + process.env.PATH);
  const { fleet, tmux } = await boot({ runTimeoutMs: 10_000 });
  stage = 'first launch';
  const r = await fleet.createRobot({ islandId: fleet.createIsland({ name: 'handover' }).id, cwd: dir, command: 'claude --model opus', run: 'first' });
  const robot = () => fleet.robot(r.id);
  state = () => {
    const { agent, handover, handoverError, tmux } = robot();
    return { pane: tmux?.paneId, pid: agent?.pid, status: agent?.status, phase: handover?.phase, handoverError };
  };
  stage = 'first Stop hook';
  await waitFor(() => robot().agent?.status === 'done', 10_000);
  const first = robot().agent!;
  stage = 'handover';
  const result = await fleet.handover({ id: r.id, note: 'Second task' });
  stage = 'verify replacement';
  expect(robot().handoverError).toBeUndefined();
  expect(result.status).toBe('started');
  expect(result.sessionId).toBe(robot().agent?.sessionId);
  expect(result.sessionId).not.toBe(first.sessionId);
  expect(robot().checkpoint?.sessionId).toBe(first.sessionId);
  expect(robot().agent?.lastPrompt?.text).toContain('Second task');
  expect(fs.existsSync(first.transcriptPath!)).toBe(true);
  expect((await tmux.listWindows()).filter(w => w.name === r.id)).toHaveLength(1);
});
