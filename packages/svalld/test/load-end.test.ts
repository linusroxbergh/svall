import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it, onTestFinished } from 'vitest';
import { endProcs } from '../src/load/end.js';
import { readProcs, type LiveProc } from '../src/load/procs.js';

const proc = (pid: number, start = 100): LiveProc => ({ pid, ppid: 1, start, cpuNs: 0, mem: 0, path: '/bin/x', args: 'x' });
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

  it('ends a victim the helper listed when ps answers the re-reads', async () => {
    const s = setup([proc(1, 100)], [proc(1, 100)]);
    await endProcs([proc(1, 100.75)], s.read, { kill: s.kill, wait: s.wait });
    expect(s.calls).toEqual([[1, 'SIGTERM'], [1, 'SIGKILL']]);
  });

  it('reads again when a read fails', async () => {
    const s = setup([proc(1)]);
    let reads = 0;
    const read = async () => { if (reads++ % 2 === 0) throw new Error('read'); return [proc(1)]; };
    await endProcs([proc(1)], read, { kill: s.kill, wait: s.wait });
    expect(s.calls).toEqual([[1, 'SIGTERM'], [1, 'SIGKILL']]);
  });

  it('signals nothing when no read succeeds', async () => {
    const s = setup([]);
    await expect(endProcs([proc(1)], async () => { throw new Error('read'); }, { kill: s.kill, wait: s.wait })).rejects.toThrow('read');
    expect(s.calls).toEqual([]);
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

describe('endProcs on a real process read through ps', () => {
  const ps = () => readProcs(undefined);
  const stubborn = async () => {
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('up')"], { stdio: ['ignore', 'pipe', 'inherit'] });
    onTestFinished(() => { child.kill('SIGKILL'); });
    const exit = once(child, 'exit');
    await once(child.stdout, 'data');
    const row = (await ps()).find((p) => p.pid === child.pid);
    expect(row?.start).toBeGreaterThan(0);
    return { child, exit, row: row! };
  };

  it('ends a child that ignores SIGTERM', async () => {
    const { child, exit, row } = await stubborn();
    await endProcs([row], ps, { graceMs: 100 });
    expect(await exit).toEqual([null, 'SIGKILL']);
    expect(() => process.kill(child.pid!, 0)).toThrow('ESRCH');
  });

  it('leaves alone a pid whose start differs', async () => {
    const { child, row } = await stubborn();
    const sent: [number, string][] = [];
    await endProcs([{ ...row, start: row.start - 10 }], ps, { graceMs: 100, kill: (pid, sig) => { sent.push([pid, sig]); process.kill(pid, sig); } });
    expect(sent).toEqual([]);
    expect(process.kill(child.pid!, 0)).toBe(true);
  });
});
