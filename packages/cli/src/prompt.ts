import readline from 'node:readline';

/** The line typed, or `closed` when input ends, as Ctrl-D ends it, before one is. */
export function ask(q: string, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stderr, closed = ''): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output });
    rl.on('close', () => resolve(closed));
    // readline takes Ctrl-C for the end of input unless this listens; it stops the command, not the question
    rl.on('SIGINT', () => process.kill(process.pid, 'SIGINT'));
    // close fires at once and resolves `closed`, so the answer has to land first
    rl.question(q, (a) => { resolve(a); rl.close(); });
  });
}
