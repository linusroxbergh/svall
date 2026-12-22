import os from 'node:os';

const BEAT_MS = 5_000;
// a link-local IPv6 address comes and goes with every container and tunnel, and says nothing of the network
const addresses = (): string => JSON.stringify(Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal && !i.address.startsWith('fe80:')).map((i) => i!.address).sort());

/** Calls `back` at each beat that finds the network changed, or that ran late as after a sleep, until the timer is cleared. */
export function watchNetwork(back: () => void, network: () => string = addresses): NodeJS.Timeout {
  let [last, seen] = [Date.now(), network()];
  return setInterval(() => {
    const [now, net] = [Date.now(), network()];
    const changed = now - last > 2 * BEAT_MS || net !== seen;
    [last, seen] = [now, net];
    if (changed) back();
  }, BEAT_MS).unref();
}
