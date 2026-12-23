import { describe, expect, it } from 'vitest';
import { endProcs } from '../src/load/end.js';
import type { LiveProc } from '../src/load/procs.js';

const proc = (pid: number, start: LiveProc['start'] = 100): LiveProc => ({ pid, ppid: 1, start, cpuNs: 0, mem: 0, path: '/bin/x', args: 'x' });
const setup = (after: LiveProc[], before = [proc(1), proc(2)]) => {
  const calls: [number, string][] = [];
  const kill = (pid: number, sig: NodeJS.Signals) => { calls.push([pid, sig]); };
  let reads = 0;
  return { calls, kill, read: async () => reads++ === 0 ? before : after, wait: async () => {} };
};

describe('endProcs', () => {
  it('terms every victim, then kills the ones still there', async () => {
    const s = setup([proc(2)]);
    await endProcs([proc(1), proc(2)], s.read, { kill: s.kill, wait: s.wait });
    expect(s.calls).toEqual([[1, 'SIGTERM'], [2, 'SIGTERM'], [2, 'SIGKILL']]);
  });

  it('spares a reused pid', async () => {
    const s = setup([proc(2, 999)]);
    await endProcs([proc(1), proc(2)], s.read, { kill: s.kill, wait: s.wait });
    expect(s.calls).toEqual([[1, 'SIGTERM'], [2, 'SIGTERM']]);
  });

  it('spares a pid reused before TERM and a victim already gone', async () => {
    const s = setup([proc(2, 999), proc(3)], [proc(2, 999), proc(3)]);
    await endProcs([proc(1), proc(2), proc(3)], s.read, { kill: s.kill, wait: s.wait });
    expect(s.calls).toEqual([[3, 'SIGTERM'], [3, 'SIGKILL']]);
  });

  it('ignores a victim already gone', async () => {
    const calls: [number, string][] = [];
    const kill = (pid: number, sig: NodeJS.Signals) => {
      calls.push([pid, sig]);
      if (pid === 1) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    };
    await endProcs([proc(1), proc(2)], async () => [proc(1), proc(2)], { kill, wait: async () => {} });
    expect(calls).toEqual([[1, 'SIGTERM'], [2, 'SIGTERM'], [2, 'SIGKILL']]);
  });

  it('neither waits nor reads again when every victim is already gone', async () => {
    const calls: [number, string][] = [];
    const kill = (pid: number, sig: NodeJS.Signals) => {
      calls.push([pid, sig]);
      throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    };
    let waited = false;
    let reads = 0;
    await endProcs([proc(1), proc(2)], async () => { reads++; return [proc(1), proc(2)]; }, { kill, wait: async () => { waited = true; } });
    expect(reads).toBe(1);
    expect(waited).toBe(false);
    expect(calls).toEqual([[1, 'SIGTERM'], [2, 'SIGTERM']]);
  });

  it('spares a victim whose re-read row has no start time', async () => {
    const s = setup([proc(2, 0)]);
    await endProcs([proc(2, 100)], s.read, { kill: s.kill, wait: s.wait });
    expect(s.calls).toEqual([[2, 'SIGTERM']]);
  });

  it('spares a victim whose initial identity is unknown', async () => {
    const s = setup([proc(2, 0)], [proc(2, 0)]);
    await endProcs([proc(2, 0)], s.read, { kill: s.kill, wait: s.wait });
    expect(s.calls).toEqual([]);
  });

  it('spares a reused ps pid and a pid whose identity source changed', async () => {
    const start = 'Mon Dec 7 07:04:29 2026';
    const victims = [proc(1, start), proc(2, 100), proc(3, start)];
    const s = setup([proc(1, 'Mon Dec 7 07:04:30 2026'), proc(2, start), proc(3, start)], victims);
    await endProcs(victims, s.read, { kill: s.kill, wait: s.wait });
    expect(s.calls).toEqual([[1, 'SIGTERM'], [2, 'SIGTERM'], [3, 'SIGTERM'], [3, 'SIGKILL']]);
  });

  it('waits the grace period between TERM and KILL', async () => {
    const s = setup([proc(1)]);
    const log: string[] = [];
    await endProcs([proc(1)], s.read, { kill: (_pid, sig) => { log.push(sig); }, wait: async (ms) => { log.push(`wait ${ms}`); } });
    expect(log).toEqual(['SIGTERM', 'wait 3000', 'SIGKILL']);
  });

  it('does nothing without victims', async () => {
    const s = setup([]);
    let waited = false;
    await endProcs([], async () => { throw new Error('read'); }, { kill: s.kill, wait: async () => { waited = true; } });
    expect(waited).toBe(false);
    expect(s.calls).toEqual([]);
  });
});
