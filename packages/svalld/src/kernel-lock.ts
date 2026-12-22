import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { sha256Hex } from './hash.js';
import type { Logger } from './log.js';

const SAY_WAIT_MS = 5_000;

// macOS's O_EXLOCK, which node names no constant for
const O_EXLOCK = 0x20;

/** A lock the kernel holds until let go or its process dies, however it dies; undefined while another holds it. macOS
 *  opens `file` with O_EXLOCK; Linux ignores O_EXLOCK, so there it is the abstract unix socket `name`. */
export function tryLock(file: string, name: string): Promise<(() => void) | undefined> {
  return process.platform === 'linux' ? lockSocket(name) : Promise.resolve(lockFile(file));
}

function lockFile(file: string): (() => void) | undefined {
  const { O_RDWR, O_CREAT, O_NONBLOCK } = fs.constants;
  try {
    let fd = fs.openSync(file, O_RDWR | O_CREAT | O_NONBLOCK | O_EXLOCK, 0o600);
    // once only: by a second close the number may name another open file
    return () => { if (fd >= 0) fs.closeSync(fd); fd = -1; };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EAGAIN') return undefined;
    throw e;
  }
}

// the kernel keeps an abstract socket's name only while the socket is open
function lockSocket(name: string): Promise<(() => void) | undefined> {
  const server = net.createServer((s) => s.destroy());
  return new Promise((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => (e.code === 'EADDRINUSE' ? resolve(undefined) : reject(e)));
    server.listen(`\0${name}`, () => {
      server.unref();
      resolve(() => { if (server.listening) server.close(); });
    });
  });
}

/** The lock a fleet's daemon holds for as long as it runs, so whoever holds it knows none runs and none starts. */
export const daemonLock = (home: string): Promise<(() => void) | undefined> => tryLock(path.join(home, 'daemon.lock'), `svall-svalld-${sha256Hex(fs.realpathSync(home))}`);

/** The lock each adopt, abort and status of a home move takes, so a `not adopted` can never pass a delayed adopt. */
export const homeMoveLock = (home: string): Promise<(() => void) | undefined> => tryLock(path.join(home, 'home-move.lock'), `svall-home-move-${sha256Hex(fs.realpathSync(home))}`);

/** Held while a home issues a worker a token and enrols it with that, so a person's run and the daemon's cannot cross. */
export const enrolLock = (home: string): Promise<(() => void) | undefined> => tryLock(path.join(home, 'worker-enrol.lock'), `svall-worker-enrol-${sha256Hex(fs.realpathSync(home))}`);

/** Held for the whole of one host add or upgrade of the machine `name`, in the account's registry `dir`, so no two runs install there at once. */
export const hostLock = (dir: string, name: string): Promise<(() => void) | undefined> => tryLock(path.join(dir, `host-${name}.lock`), `svall-host-${sha256Hex(`${fs.realpathSync(dir)}/${name}`)}`);

/** Holds this user's agent files for a mirror's apply or a move's trust seed, waiting while another fleet's daemon holds
 *  them, as every fleet's mirror writes the same files. Rejects once `signal` aborts before it holds them. */
export const lockAgentFiles = (homedir: string, signal?: AbortSignal, log?: Pick<Logger, 'info'>): Promise<() => void> =>
  waitLock(path.join(homedir, '.svall-mirror.lock'), `svall-mirror-${sha256Hex(fs.realpathSync(homedir))}`, signal, log);

/** Held while a fleet picks and serves its phone link's port, so two of this user's fleets cannot take the same one. */
export const lockPhonePorts = (homedir: string, log?: Pick<Logger, 'info'>): Promise<() => void> =>
  waitLock(path.join(homedir, '.svall-phone.lock'), `svall-phone-${sha256Hex(fs.realpathSync(homedir))}`, undefined, log);

async function waitLock(file: string, name: string, signal?: AbortSignal, log?: Pick<Logger, 'info'>): Promise<() => void> {
  const sayAt = Date.now() + SAY_WAIT_MS;
  let said = false;
  for (;;) {
    signal?.throwIfAborted();
    const unlock = await tryLock(file, name);
    if (unlock && signal?.aborted) unlock();
    else if (unlock) return unlock;
    if (!said && Date.now() >= sayAt) {
      said = true;
      log?.info(`still waiting for the lock ${process.platform === 'linux' ? `@${name}` : file}, which another process holds`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
