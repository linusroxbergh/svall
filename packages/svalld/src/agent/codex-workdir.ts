import fs from 'node:fs';
import { lastWorkdir } from './codex-transcript.js';
import { jsonLines } from './jsonl.js';

// the most of a rollout read at once, from its end: a completed command carries its whole output, so one line can
// run to hundreds of kilobytes, and what a command printed between two hooks to many megabytes
const MAX_READ = 4 * 1024 * 1024;

/** How far a rollout has been read, and the newest directory outside the session's that a command ran in. */
export type RolloutMark = { file: string; offset: number; dir?: string; monitors?: string[] };

/** The mark moved to the rollout's last whole line, taking up any command that ran outside `home` on the way. */
export function followRollout(file: string, home: string, mark?: RolloutMark): RolloutMark {
  let fd: number | undefined;
  try {
    const size = fs.statSync(file).size;
    const same = mark?.file === file && mark.offset <= size;
    const start = Math.max(same ? mark.offset : 0, size - MAX_READ);
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size - start);
    const read = fs.readSync(fd, buf, 0, buf.length, start);
    // a line codex is still writing is read again once it ends
    const end = buf.subarray(0, read).lastIndexOf(0x0a) + 1;
    const text = buf.toString('utf8', 0, end);
    const dir = lastWorkdir(text, home) ?? (same ? mark.dir : undefined);
    let monitors = same && start === mark.offset ? mark.monitors : undefined;
    for (const line of jsonLines<{ type?: string; payload?: { type?: string; item?: { type?: string; process_id?: string }; full?: boolean; state?: { command_sessions?: { sessions?: Record<string, { status?: string } | null> } } } }>(text)) {
      // Codex writes this on process exit, before its next model-context snapshot updates the session status.
      const item = line.payload?.item;
      if (line.type === 'event_msg' && line.payload?.type === 'item_completed' && item?.type === 'CommandExecution' && typeof item.process_id === 'string') {
        if (monitors?.includes(item.process_id)) monitors = monitors.filter((id) => id !== item.process_id);
        continue;
      }
      if (line.type !== 'world_state') continue;
      const sessions = line.payload?.state?.command_sessions?.sessions;
      if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) continue;
      const live = new Set(line.payload?.full ? [] : monitors ?? []);
      for (const [id, session] of Object.entries(sessions)) {
        if (!/^\d{1,20}$/.test(id)) continue;
        if (session?.status === 'Running') live.add(id);
        else if (session === null || session?.status === 'Exited') live.delete(id);
      }
      monitors = [...live].slice(-20);
    }
    return { file, offset: start + end, ...(dir && { dir }), ...(monitors && { monitors }) };
  } catch {
    return mark?.file === file ? mark : { file, offset: 0 };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
