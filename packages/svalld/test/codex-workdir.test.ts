import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followRollout } from '../src/agent/codex-workdir.js';
import { cleanHomes, makeHome } from './helpers.js';

const ran = (cwd: string) => JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', cwd: `file://${cwd}` } } });

describe('followRollout', () => {
  afterEach(() => { vi.restoreAllMocks(); cleanHomes(); });

  it('keeps the place it found while later commands run where the session began', () => {
    const file = path.join(makeHome(), 'rollout.jsonl');
    fs.writeFileSync(file, ran('/repo/wt') + '\n');
    const first = followRollout(file, '/repo');
    expect(first).toEqual({ file, offset: fs.statSync(file).size, dir: '/repo/wt' });
    fs.appendFileSync(file, ran('/repo') + '\n');
    expect(followRollout(file, '/repo', first).dir).toBe('/repo/wt');
  });

  it('reads a line codex is still writing once it ends', () => {
    const file = path.join(makeHome(), 'rollout.jsonl');
    const line = ran('/repo/wt');
    fs.writeFileSync(file, line.slice(0, 20));
    const partial = followRollout(file, '/repo');
    expect(partial).toEqual({ file, offset: 0 });
    fs.appendFileSync(file, line.slice(20) + '\n');
    expect(followRollout(file, '/repo', partial).dir).toBe('/repo/wt');
  });

  it('reads no more than the tail of what a rollout gained since the last read', () => {
    const file = path.join(makeHome(), 'rollout.jsonl');
    fs.writeFileSync(file, ran('/repo') + '\n');
    const mark = followRollout(file, '/repo');
    // a command that printed megabytes between two hooks
    fs.appendFileSync(file, `${JSON.stringify({ type: 'event_msg', payload: { type: 'exec_output', text: 'y'.repeat(6 * 1024 * 1024) } })}\n${ran('/repo/wt')}\n`);
    const read = vi.spyOn(fs, 'readSync');
    expect(followRollout(file, '/repo', mark)).toEqual({ file, offset: fs.statSync(file).size, dir: '/repo/wt' });
    expect(read.mock.calls[0][1].byteLength).toBeLessThanOrEqual(4 * 1024 * 1024);
  });

  it('follows Codex command session snapshots and deltas, including partial lines and exits', () => {
    const file = path.join(makeHome(), 'rollout.jsonl');
    const world = (full: boolean, sessions: unknown) => JSON.stringify({ type: 'world_state', payload: { full, state: { command_sessions: { sessions } } } }) + '\n';
    fs.writeFileSync(file, world(true, { '12': { session_id: 12, status: 'Running', in_use: false }, '13': { status: 'Exited' } }));
    let mark = followRollout(file, '/repo');
    expect(mark.monitors).toEqual(['12']);
    const delta = world(false, { '12': { in_use: true }, '14': { status: 'Running' } });
    fs.appendFileSync(file, delta.slice(0, -1));
    mark = followRollout(file, '/repo', mark);
    expect(mark.monitors).toEqual(['12']);
    fs.appendFileSync(file, '\n' + world(false, { '12': { status: 'Exited' }, '14': null }));
    mark = followRollout(file, '/repo', mark);
    expect(mark.monitors).toEqual([]);
    fs.appendFileSync(file, world(true, { '15': { status: 'Running' } }) + world(true, {}));
    expect(followRollout(file, '/repo', mark).monitors).toEqual([]);
  });

  it('removes a command on its completion event before Codex publishes a new snapshot', () => {
    const file = path.join(makeHome(), 'rollout.jsonl');
    const world = { type: 'world_state', payload: { full: true, state: { command_sessions: { sessions: { '42': { status: 'Running' }, '43': { status: 'Running' } } } } } };
    fs.writeFileSync(file, JSON.stringify(world) + '\n');
    const mark = followRollout(file, '/repo');
    const completed = (id: string, type = 'CommandExecution') => JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type, process_id: id, status: 'failed' } } }) + '\n';
    fs.appendFileSync(file, completed('43', 'Other') + completed('42'));
    expect(followRollout(file, '/repo', mark).monitors).toEqual(['43']);
  });

  it('starts over on a new rollout, and holds its mark while the file cannot be read', () => {
    const home = makeHome();
    const a = path.join(home, 'a.jsonl');
    fs.writeFileSync(a, ran('/repo/wt') + '\n');
    const mark = followRollout(a, '/repo');
    const b = path.join(home, 'b.jsonl');
    fs.writeFileSync(b, ran('/repo') + '\n');
    expect(followRollout(b, '/repo', mark).dir).toBeUndefined();
    fs.rmSync(a);
    expect(followRollout(a, '/repo', mark)).toBe(mark);
  });
});
