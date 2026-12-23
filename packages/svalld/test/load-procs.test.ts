import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHelper, parsePs, readProcs } from '../src/load/procs.js';

describe('parseHelper', () => {
  it('is undefined for output that is not the procs JSON', () => {
    expect(parseHelper('')).toBeUndefined();
    expect(parseHelper('nope')).toBeUndefined();
    expect(parseHelper('{"other":1}')).toBeUndefined();
  });

  it('maps cpu to cpuNs and keeps the marks', () => {
    const out = JSON.stringify({ procs: [{ pid: 5, ppid: 1, start: 7, cpu: 900, mem: 4096, resp: 2, path: '/bin/zsh', args: '-zsh', robot: 'c_a', home: '/h' }] });
    expect(parseHelper(out)).toEqual([{ pid: 5, ppid: 1, start: 7, cpuNs: 900, mem: 4096, resp: 2, path: '/bin/zsh', args: '-zsh', robot: 'c_a', home: '/h' }]);
  });
});

describe('parsePs', () => {
  it('reads a ps row', () => {
    expect(parsePs('  42     1 Mon Dec  7 07:04:29 2026 32:36.80  442544 /usr/bin/x -y\n')).toEqual([
      { pid: 42, ppid: 1, start: 'Mon Dec 7 07:04:29 2026', cpuNs: 1956.8e9, mem: 442544 * 1024, path: '/usr/bin/x', args: '/usr/bin/x -y' },
    ]);
  });

  it('reads h:mm:ss times', () => {
    expect(parsePs('7 1 Mon Dec 7 07:04:29 2026 1:02:03.50 10 x')[0].cpuNs).toBe(3723.5e9);
  });

  it("reads procps's times past a day", () => {
    expect(parsePs('7 1 Mon Dec 7 07:04:29 2026 2-01:00:00 10 x')[0].cpuNs).toBe((2 * 86_400 + 3600) * 1e9);
  });
});

describe('readProcs', () => {
  it('falls back to ps when the helper is missing', async () => {
    const procs = await readProcs('/nonexistent');
    expect(procs.length).toBeGreaterThan(0);
    const self = procs.find((p) => p.pid === process.pid);
    expect(self?.start).toEqual(expect.any(String));
    expect((await readProcs(undefined)).find((p) => p.pid === process.pid)?.start).toBe(self?.start);
  });

  it('gives up on a ps that does not answer within 10 s', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svall-ps-'));
    fs.writeFileSync(path.join(dir, 'ps'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${dir}:${PATH}`;
    try {
      await expect(readProcs(undefined)).rejects.toMatchObject({ killed: true });
    } finally {
      process.env.PATH = PATH;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
