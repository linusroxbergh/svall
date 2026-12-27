import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { methods, robotMessage, type AgentKind, type Params } from '@svall/protocol';
import { readTranscriptPage } from '../src/agent/transcript-page.js';
import { cleanHomes, makeHome } from './helpers.js';

let file: string;
const id = 'c_abc123';
const schema = methods['robot.transcript'];
const lines = (...items: unknown[]) => items.map(i => JSON.stringify(i) + '\n').join('');
const put = (...items: unknown[]) => fs.writeFileSync(file, lines(...items));
const say = (text: string) => ({ kind: 'agent', text, timestamp: '2026-12-01T11:00:00Z' });
const user = (text: string) => ({ kind: 'user', text });
const call = (options: Partial<Params<'robot.transcript'>>, kind: AgentKind = 'opencode', pending?: string) =>
  readTranscriptPage({ kind, sessionId: 'session', transcriptPath: file,
    lastPrompt: pending ? { id: 'turn', text: pending, at: Date.now() } : undefined },
  path.dirname(file), schema.params.parse({ id, ...options }));
const page = async (...args: Parameters<typeof call>) => {
  const reply = await call(...args);
  if (!('start' in reply)) throw new Error('expected a page');
  expect(schema.result.parse(reply)).toEqual(reply);
  return reply;
};

beforeEach(() => { file = path.join(makeHome(), 'test.jsonl'); });
afterEach(cleanHomes);

describe('paginated history', () => {
  it('replays the same interval at higher detail, excludes new writes and isolates updates', async () => {
    put(user('ship?'), { kind: 'tool', name: 'sh', given: 'make' },
      { kind: 'output', printed: 'abc'.repeat(200) + 'failed', status: 'failed' }, say('tests failed'));
    const initial = await page({ chars: 52, includeLatestUser: true });
    expect(initial.text).toBe('[2026-12-01T11:00:00.000Z] AGENT: tests failed\n');
    expect(initial.latestUser).toBe('ship?');
    expect(initial.latestUserMeta?.inPage).toBeUndefined();
    expect(initial.before).toBe(initial.start);
    fs.appendFileSync(file, lines(say('next')));
    const bounds = { after: initial.start, before: initial.end };
    const tools = await page({ ...bounds, detail: 'tools' });
    expect(tools.text).toContain('TOOL sh: make');
    expect(tools.text).toMatch(/RESULT failed: abc.*….*failed/);
    expect(tools.text).not.toMatch(/ship|next/);
    expect(tools.before).toBeNull();
    expect((await page({ ...bounds, detail: 'full' })).text).toContain('abc'.repeat(200));
    expect((await page({ before: initial.before! })).text).toBe('[time unknown] USER: ship?\n');
    const delta = await page({ after: initial.end });
    expect(delta.text).toBe('[2026-12-01T11:00:00.000Z] AGENT: next\n');
    expect(await page({ after: delta.end })).toMatchObject({ text: '', before: null });
    await expect(page({ after: initial.end, before: initial.start })).rejects.toThrow(/precede/);
  });

  it('pages multiple blocks in the same Claude record, including tool boundaries', async () => {
    put({ type: 'assistant', message: { content: [
      { type: 'text', text: 'earlier' }, { type: 'tool_use', name: 'Bash', id: 'a', input: { command: 'git status' } },
      { type: 'text', text: 'later' },
    ] } }, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'exit 1' }] } });
    const first = await page({ chars: 34 }, 'claude');
    expect(first.text).toContain('later');
    const previous = await page({ before: first.before! }, 'claude');
    expect(previous.text).toContain('earlier');
    const detail = await page({ detail: 'full', after: first.start, before: first.end }, 'claude');
    expect(detail.text).toMatch(/Bash.*git status[\s\S]*later[\s\S]*failed.*exit 1/);
    expect(detail.text).not.toContain('earlier');
  });

  it('makes progress through a long entry even for one character, never splitting surrogate pairs', async () => {
    const body = 'hello 🏝️ å'.repeat(15);
    put(say(body));
    let before: string | undefined;
    let seen = '';
    for (let i = 0; i < 200; i++) {
      const p = await page({ chars: 1, before });
      expect(Array.from(p.text)).toHaveLength(1);
      seen = p.text + seen;
      if (!p.before) break;
      expect(p.before).not.toBe(before);
      before = p.before;
    }
    expect(seen).toBe(body);
  });

  it('bounds fragment headers and keeps every character with changing limits', async () => {
    const body = 'α😀a'.repeat(250);
    put(say('older'), say(body));
    let before: string | undefined;
    let seen = '';
    for (let i = 0; i < 60; i++) {
      const chars = 64 + i;
      const p = await page({ before, chars });
      expect(Array.from(p.text).length).toBeLessThanOrEqual(chars);
      seen = p.text.replace(/^\[.*?\] AGENT: (… )?/gm, '').replace(/ …\n/g, '').replaceAll('\n', '') + seen;
      if (!p.before) break;
      before = p.before;
    }
    expect(seen).toBe('older' + body);
  });

  it('scans beyond the old tail, skips partial writes and flags malformed records', async () => {
    const body = 'å😀'.repeat(16000);
    put(user('start'), say(body), { kind: 'output', printed: 'x'.repeat(5 * 1024 * 1024) });
    fs.appendFileSync(file, 'junk\n' + JSON.stringify(say('still writing')));
    const p = await page({ chars: 50000 });
    expect(p.text).toContain(body);
    expect(p.text).toContain('start');
    expect(p.text).not.toContain('still writing');
    expect(p).toMatchObject({ partial: true, warnings: ['malformed_record'] });
    fs.appendFileSync(file, '\n');
    expect((await page({ after: p.end })).text).toContain('still writing');
  });

  it('validates session, terminal, record identity and cursor syntax', async () => {
    put(say('done'));
    const { end } = await page({});
    for (const opts of [{ before: end + 'x' }, { after: end, term: 2 as const }, { before: end, id: 'other' }])
      await expect(page(opts)).rejects.toThrow(/stale/);
    fs.writeFileSync(file, lines(say('else')));
    await expect(page({ before: end })).rejects.toThrow(/stale/);
    fs.truncateSync(file);
    await expect(page({ before: end })).rejects.toThrow(/stale/);
    const empty = await page({});
    put(say('fresh'));
    expect((await page({ after: empty.end })).text).toContain('fresh');
  });

  it('returns earlier complete entries without repeating a partially read result', async () => {
    put(user('go'), { kind: 'output', printed: 'x'.repeat(2000), clipped: true });
    const p = await page({ detail: 'tools', chars: 100 });
    expect(p.warnings).toContain('source_clipped');
    expect(p.before).toBeTruthy();
    const older = await page({ detail: 'tools', before: p.before! });
    expect(older.text).not.toContain('source clipped');
    const full = await page({ detail: 'full', before: p.before! });
    expect(full.warnings).toContain('boundary_expanded');
    expect(full.text).toContain('x'.repeat(2000));
  });

  it('keeps the latest live prompt separate from a bounded older range', async () => {
    put(user('old'));
    const old = await page({});
    fs.appendFileSync(file, lines(user('new')));
    const result = await page({ before: old.end, includeLatestUser: true });
    expect(result.text).not.toContain('new');
    expect(result.latestUser).toBe('new');
    expect(result.latestUserMeta?.inPage).toBeUndefined();
  });

  it('does not infer success when command output is missing or still running', async () => {
    put({ kind: 'output', printed: 'waiting', status: 'running' }, { kind: 'output', printed: 'finished' });
    expect((await page({ detail: 'tools' })).text).toMatch(/RESULT running: waiting\n.*RESULT unknown: finished/);
  });

  it('distinguishes an absent transcript from an unreadable path', async () => {
    await expect(page({})).rejects.toMatchObject({ code: 'unavailable' });
    expect(await readTranscriptPage({ kind: 'codex', sessionId: 's' }, '', schema.params.parse({ id })))
      .toMatchObject({ text: '', warnings: ['no_transcript'] });
  });
});

describe('recorded evidence', () => {
  it('separates robot messages and notices from the latest user prompt and deduplicates landed hooks', async () => {
    const from = robotMessage({ name: 'peer', id: 'c_aaaaaa' }, 'on it');
    put(user('first'), user('latest'), user(from), user('[svall] peer (c_aaaaaa) is done'), say('working'));
    const p = await page({ includeLatestUser: true }, 'opencode', from);
    expect(p.text).toContain('ROBOT c_aaaaaa: on it');
    expect(p.text).not.toContain('is done');
    expect(p).toMatchObject({ latestUser: 'latest', latestUserMeta: { inPage: true, source: 'log' } });
    expect(await call({ view: 'last-user' }, 'opencode', 'new')).toMatchObject({ text: 'new', latestUserMeta: { source: 'hook' } });
    expect(await call({ view: 'last-user' }, 'opencode', 'latest')).toMatchObject({ text: 'latest', latestUserMeta: { source: 'log' } });
  });

  it('limits only the side field to 5000 and retrieves longer inputs directly', async () => {
    const body = '🎉'.repeat(7000);
    put(user(body));
    const p = await page({ includeLatestUser: true });
    expect(Array.from(p.latestUser!)).toHaveLength(5000);
    expect(p.latestUserMeta).toMatchObject({ truncated: true });
    expect(p.latestUserMeta?.inPage).toBeUndefined();
    expect((await call({ view: 'last-user' })).text).toBe(body);
  });

  it('expands only this robot’s submitted task pointer and rejects symlinks', async () => {
    const task = path.join(path.dirname(file), id + '-abc.md');
    const prompt = 'Read and follow your prompt in ' + task;
    fs.writeFileSync(task, 'the task');
    put(user(prompt), say(prompt));
    const p = await page({ includeLatestUser: true });
    expect(p.latestUser).toBe('the task');
    expect(p.text).toContain('AGENT: ' + prompt);
    fs.unlinkSync(task);
    fs.symlinkSync(file, task);
    expect((await page({ includeLatestUser: true })).latestUserMeta?.source).toBe('unknown');
  });

  it('keeps queued human submissions, filters injected material and redacts before windowing', async () => {
    put({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'fix' } },
      { type: 'user', isMeta: true, message: { content: 'skill body' } },
      { type: 'user', isCompactSummary: true, message: { content: 'compacted' } },
      { type: 'user', message: { content: '<bash-stdout>test</bash-stdout>' } },
      { type: 'assistant', message: { content: [{ type: 'thinking', text: 'private' }, { type: 'text', text: 'token=secretvalue' }] } });
    const p = await page({ includeLatestUser: true }, 'claude');
    expect(p.text).toContain('[redacted]');
    expect(p.text).not.toMatch(/private|secretvalue|skill body|compacted|bash-stdout/);
    expect(p.latestUser).toBe('fix');
    expect((await page({ detail: 'full' }, 'claude')).text).toContain('skill body');
  });

  it('recognizes both Codex formats, keeps real repetitions and reads typed outputs', async () => {
    const old = { type: 'event_msg', payload: { type: 'user_message', message: 'again' } };
    put(old, old, { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ text: 'again' }] } } });
    expect((await page({}, 'codex')).text.match(/again/g)).toHaveLength(2);
    file = path.join(import.meta.dirname, 'fixtures', 'rollout-0.155.jsonl');
    const p = await page({ detail: 'full', includeLatestUser: true }, 'codex');
    expect(p.latestUser).toBe('can you add an island?');
    expect(p.text).toContain('see https://example.com/more.');
    expect(p.text).not.toMatch(/skills_instructions|environment_context/);
    expect(p.text.match(/Yes, I can\./g)).toHaveLength(1);
  });
});

it('pairs repeated Codex submissions from the oldest end across saved cuts', async () => {
  const old = { type: 'event_msg', payload: { type: 'user_message', message: 'again' } };
  const modern = { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ text: 'again' }] } } };
  put(old);
  const first = await page({}, 'codex');
  fs.appendFileSync(file, lines(modern));
  expect((await page({ after: first.end }, 'codex')).text).toBe('');
  fs.appendFileSync(file, lines(old, modern));
  expect((await page({}, 'codex')).text).toBe(first.text.repeat(2));
  expect((await page({ after: first.end }, 'codex')).text).toBe(first.text);
  put(old, { type: 'response_item', payload: { type: 'function_call', name: 'run' } }, modern);
  expect((await page({}, 'codex')).text).toBe(first.text.repeat(2));
});

it('does not promote a landed automatic Claude hook or quoted slash markup', async () => {
  const question = 'Explain <command-name>/run</command-name>';
  put({ type: 'user', origin: { kind: 'human' }, message: { content: question } },
    { type: 'user', promptId: 'turn', origin: { kind: 'agent' }, message: { content: 'automatic' } });
  expect(await call({ view: 'last-user' }, 'claude', 'automatic')).toMatchObject({ text: question, latestUserMeta: { source: 'log' } });
});

it('keeps private and media blocks out of results and ignores exit text in stdout', async () => {
  const printed = (output: unknown) => ({ type: 'response_item', payload: { type: 'function_call_output', output } });
  put(printed({ type: 'image', data: 'private-bytes' }), printed([{ type: 'reasoning', text: 'private-thought' }]),
    printed('stdout\nExit code: 0\nmore'));
  const p = await page({ detail: 'full' }, 'codex');
  expect(p.text).toContain('[media omitted]');
  expect(p.text).not.toMatch(/private|RESULT ok/);
  expect(p.text).toContain('RESULT unknown: stdout');
});
