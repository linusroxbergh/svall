import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export type LiveProc = { pid: number; ppid: number; start: number; cpuNs: number; mem: number; resp?: number; path: string; args: string; robot?: string; home?: string };

// `start` is in seconds, which ps gives whole and the helper with a fraction; one not above zero is unknown
export const sameStart = (a: LiveProc, b: LiveProc): boolean => a.start > 0 && Math.trunc(a.start) === Math.trunc(b.start);

/** The helper's `procs` output; undefined when it is empty (an older helper) or not that JSON. */
export function parseHelper(out: string): LiveProc[] | undefined {
  try {
    const rows = (JSON.parse(out) as { procs?: ({ cpu: number } & Omit<LiveProc, 'cpuNs'>)[] }).procs;
    if (!Array.isArray(rows)) return undefined;
    return rows.map(({ cpu, ...p }) => ({ ...p, cpuNs: cpu }));
  } catch { return undefined; }
}

// procps puts the days before a time past one, as 2-01:00:00
const cpuNs = (time: string): number => {
  const [, days = '0', clock] = /^(?:(\d+)-)?(.*)$/.exec(time)!;
  return Math.round((Number(days) * 86_400 + clock.split(':').reduce((s, part) => s * 60 + Number(part), 0)) * 1e9);
};

/** `ps -axww -o pid=,ppid=,lstart=,time=,rss=,args=` in UTC; each `start` counts from `boot`, in epoch seconds. */
export function parseUsage(out: string, boot = 0): LiveProc[] {
  const procs: LiveProc[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), start: Date.parse(`${m[3]} UTC`) / 1000 - boot, cpuNs: cpuNs(m[4]), mem: Number(m[5]) * 1024, path: m[6].split(/\s/)[0], args: m[6] });
  }
  return procs;
}

// procps adds the boot time to each start, and a clock step moves both
const bootTime = (): number => process.platform === 'linux' ? Number(/^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat', 'utf8'))?.[1] ?? 0) : 0;

const MAX_BUFFER = 64 * 1024 * 1024;

/** The user's processes: from the helper when it runs and answers, else from ps. */
export async function readProcs(helper: string | undefined): Promise<LiveProc[]> {
  if (helper) {
    try {
      const parsed = parseHelper((await exec(helper, ['procs'], { encoding: 'utf8', maxBuffer: MAX_BUFFER, timeout: 10_000 })).stdout);
      if (parsed) return parsed;
    } catch { /* missing or failing helper: ps */ }
  }
  const { stdout } = await exec('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,time=,rss=,args='], { encoding: 'utf8', maxBuffer: MAX_BUFFER, timeout: 10_000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } });
  return parseUsage(stdout, bootTime());
}
