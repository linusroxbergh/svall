import readline from 'node:readline';

/** The line typed, or `closed` when input ends, as Ctrl-D or Ctrl-C ends it, before one is. */
export function ask(q: string, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stderr, closed = ''): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output });
    rl.on('close', () => resolve(closed));
    // close fires at once and resolves `closed`, so the answer has to land first
    rl.question(q, (a) => { resolve(a); rl.close(); });
  });
}
