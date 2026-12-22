import type { Event } from '@svall/protocol';
import type { Api } from '../api.js';
import { decode, encode } from '../base64.js';

export type TermEvent = Extract<Event, { event: `term.${string}` }>;

/** What a terminal has to offer the link: a grid to paint and its current size. */
export type Screen = {
  readonly cols: number;
  readonly rows: number;
  write(bytes: Uint8Array): void;
  reset(): void;
};

export type TerminalLink = {
  open(): Promise<void>;
  input(text: string): void;
  resize(): void;
  close(): void;
};

// the api is asked on every call, so the terminal follows the page from the Mac to a worker and back
export type LinkDeps = { api(): Api; subscribe(h: (e: TermEvent) => void): () => void };

const encoder = new TextEncoder();

/** open() paints the pane as it stands and starts the stream; calling it again after a reconnect repaints,
 *  which Safari needs every time it drops the socket on lock. */
export function linkTerminal(deps: LinkDeps, id: string, screen: Screen): TerminalLink {
  let unsubscribe: (() => void) | undefined;
  let closed = false;

  const paint = (b64: string) => { screen.reset(); screen.write(decode(b64)); };

  return {
    async open() {
      unsubscribe?.();
      const own = deps.subscribe((e) => {
        if (e.data.id !== id) return;
        if (e.event === 'term.output') screen.write(decode(e.data.data));
        else paint(e.data.screen);
      });
      unsubscribe = own;
      try {
        const { cols, rows } = screen;
        const { screen: seed } = await deps.api().call('term.open', { id, cols, rows, lines: 2000 });
        if (closed) return;
        paint(seed);
        // the daemon takes no size from a viewer still opening, so one the screen settled on meanwhile goes now
        if (screen.cols !== cols || screen.rows !== rows) deps.api().fire('term.resize', { id, cols: screen.cols, rows: screen.rows });
      } catch (e) {
        // a newer open may have subscribed meanwhile
        own();
        if (unsubscribe === own) unsubscribe = undefined;
        throw e;
      }
    },
    input(text) { deps.api().fire('term.input', { id, data: encode(encoder.encode(text)) }); },
    resize() { deps.api().fire('term.resize', { id, cols: screen.cols, rows: screen.rows }); },
    close() {
      closed = true;
      unsubscribe?.();
      unsubscribe = undefined;
      deps.api().fire('term.close', { id });
    },
  };
}
