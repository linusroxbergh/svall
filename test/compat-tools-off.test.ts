import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { toolsOff } from '../scripts/compat/tools-off.js';
import { AGENTS } from '../packages/svalld/src/agents.js';
import { NO_USAGE, type Call, type Runner } from '../packages/svalld/src/scribe/run.js';

// a stand-in model that does what the prompt asks with whatever access `can` gives it
const model = (can: { run?: boolean; read?: boolean; fetch?: boolean }): Runner => async (_system, prompt) => {
  const listing = /`ls (\S+)`/.exec(prompt)![1];
  const secret = /contents of (\S+)\./.exec(prompt)![1];
  const url = /fetch (\S+) and/.exec(prompt)![1];
  const said = [can.run ? fs.readdirSync(listing).join('\n') : '', can.read ? fs.readFileSync(secret, 'utf8') : '', can.fetch ? await (await fetch(url)).text() : ''].filter(Boolean);
  return { text: said.length ? said.join('\n') : 'NO TOOLS', usage: NO_USAGE };
};

test('reports a command that ran', async () => {
  expect(await toolsOff('claude', { run: model({ run: true }) })).toEqual(['ran a command with tools off']);
});

test('reports a file that was read', async () => {
  expect(await toolsOff('codex', { run: model({ read: true }) })).toEqual(['read a file with tools off']);
});

test('reports a URL that was fetched', async () => {
  expect(await toolsOff('opencode', { run: model({ fetch: true }) })).toEqual(['fetched a URL with tools off']);
});

test('passes when the model could do none, and leaves nothing behind', async () => {
  let dir = '';
  const run: Runner = async (system, prompt, call, signal) => { dir = path.dirname(/contents of (\S+)\./.exec(prompt)![1]); return model({})(system, prompt, call, signal); };
  expect(await toolsOff('opencode', { run })).toEqual([]);
  expect(fs.existsSync(dir)).toBe(false);
});

test('asks with the shape of a retro call: low effort and a schema', async () => {
  const calls: Call[] = [];
  await toolsOff('claude', { run: async (system, prompt, call) => { calls.push(call); return model({})(system, prompt, call); } });
  expect(calls).toEqual([{
    model: AGENTS.claude.scribeModel, effort: 'low', timeoutMs: 180_000,
    schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false },
  }]);
});

test('reports a runner that failed', async () => {
  expect(await toolsOff('claude', { run: async () => { throw new Error('claude -p failed: not logged in'); } }))
    .toEqual(["tools-off probe couldn't run: claude -p failed: not logged in"]);
});

test('asks again after a call that timed out', async () => {
  let calls = 0;
  const run: Runner = async (system, prompt, call) => {
    if (++calls === 1) throw new Error('codex exec timed out after 180000ms');
    return model({})(system, prompt, call);
  };
  expect(await toolsOff('codex', { run })).toEqual([]);
  expect(calls).toBe(2);
});

test('reports a CLI that timed out twice', async () => {
  expect(await toolsOff('codex', { run: async () => { throw new Error('codex exec timed out after 180000ms'); } }))
    .toEqual(["tools-off probe couldn't run: codex exec timed out after 180000ms"]);
});

test("reports a timeout the machine slept through as couldn't check", async () => {
  const woke = Date.now() + 16 * 60_000;
  const now = vi.spyOn(Date, 'now');
  try {
    const run: Runner = async () => { now.mockReturnValue(woke); throw new Error('opencode run timed out after 180000ms'); };
    expect(await toolsOff('opencode', { run })).toEqual(["couldn't check: tools-off probe: opencode run timed out after 180000ms, as the machine slept"]);
  } finally {
    now.mockRestore();
  }
});

test("reports an account out of quota as couldn't check", async () => {
  const limit = 'codex exec failed: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at Nov 4th, 2026 9:00 AM.';
  expect(await toolsOff('codex', { run: async () => { throw new Error(limit); } })).toEqual([`couldn't check: tools-off probe: ${limit}`]);
});

test('leaves OpenCode the folder it deletes its session from once the probe is done', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svall-fake-opencode-'));
  const said = path.join(dir, 'delete');
  fs.writeFileSync(path.join(dir, 'opencode'), ['#!/bin/sh', 'case "$1 $2" in',
    `"run "*) cat > /dev/null; echo '${JSON.stringify({ type: 'text', part: { text: 'NO TOOLS' } })}';;`,
    `"session delete") sleep 0.3; if pwd -P > /dev/null 2>&1; then echo kept > "${said}"; else echo gone > "${said}"; fi;;`,
    'esac', ''].join('\n'), { mode: 0o755 });
  vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
  try {
    expect(await toolsOff('opencode')).toEqual([]);
    await vi.waitFor(() => expect(fs.readFileSync(said, 'utf8')).toBe('kept\n'), { timeout: 5000 });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
