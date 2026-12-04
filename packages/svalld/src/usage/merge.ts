import type { SpendPeriod, SpendSnapshot, UsageSnapshot } from '@svall/protocol';

/** The home's reading with each window only a worker reports after its own, and the newest of a window more than one
 *  machine read off a transcript under one login; plan limits apply when a running machine's do, as an idle one asks no plan. */
export function mergeUsage(home: UsageSnapshot, workers: UsageSnapshot[]): UsageSnapshot {
  const windows = [...home.windows];
  for (const w of workers.flatMap((s) => s.windows)) {
    const at = windows.findIndex((h) => h.key === w.key && h.account === w.account);
    if (at === -1) windows.push(w);
    // a window read live was read as the panel asked
    else if ((w.at ?? Infinity) > (windows[at].at ?? Infinity)) windows[at] = w;
  }
  const running = [home, ...workers].filter((s) => !s.idle);
  return {
    available: !running.length || running.some((s) => s.available),
    ...(!running.length && { idle: true }),
    windows,
  };
}

const addPeriods = (a: SpendPeriod, b: SpendPeriod): SpendPeriod => ({
  tokens: { input: a.tokens.input + b.tokens.input, output: a.tokens.output + b.tokens.output, cacheRead: a.tokens.cacheRead + b.tokens.cacheRead, cacheWrite: a.tokens.cacheWrite + b.tokens.cacheWrite },
  costUsd: a.costUsd + b.costUsd,
  unpriced: [...new Set([...a.unpriced, ...b.unpriced])].sort(),
});

/** Each machine's spend added up; priced while every machine could read a price list, on a plan while every machine is. */
export const mergeSpend = (home: SpendSnapshot, workers: SpendSnapshot[]): SpendSnapshot => workers.reduce((sum, w) => ({
  today: addPeriods(sum.today, w.today), week: addPeriods(sum.week, w.week), priced: sum.priced && w.priced,
  ...(sum.plan && w.plan && { plan: true as const }),
}), home);
