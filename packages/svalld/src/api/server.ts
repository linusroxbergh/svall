import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { WebSocketServer, type WebSocket } from 'ws';
import { Hello, LOGIN_REFUSED, MAX_REQUEST_BYTES, PART_BYTES, PROTOCOL_VERSION, Request, RequestPart, UNPAIRED, type Event, type HelloReply, type LimitHit, type MachineId } from '@svall/protocol';
import type { Fleet } from '../fleet.js';
import type { Fleets } from '../fleets.js';
import type { Logger } from '../log.js';
import { inCallerNames } from '../machine.js';
import type { Mobile } from '../mobile.js';
import type { Phones } from '../phones.js';
import type { RemoteWatches } from '../placement/far-viewers.js';
import type { Mirror } from '../placement/mirror.js';
import type { Placement } from '../placement/move.js';
import type { Router } from '../placement/router.js';
import type { PushStore } from '../push/store.js';
import type { CodexPaths } from '../codex/install.js';
import type { ClaudePaths } from '../paths.js';
import type { Store } from '../store.js';
import type { TerminalHub, Viewer } from '../terminals.js';
import type { FetchUsage } from '../usage/usage.js';
import type { WorkerMutations } from '../worker/mutations.js';
import type { Workspace } from '../workspace/workspace.js';
import { mobileDist, variant } from '../runtime.js';
import { answer, dispatch, type AppWindows, type Ctx } from './methods.js';
import { serveBundle } from './static.js';

// node:http's ES module face reads every export, and its WebSocket getter loads all of undici
const http: typeof import('node:http') = createRequire(import.meta.url)('node:http');

type Opts = {
  host: string; port: number; token: string;
  store: Store; fleet: Fleet; fleets: Fleets; systemInfo: Ctx['systemInfo']; diagnostics?: Ctx['diagnostics']; terminals: TerminalHub; workspace: Workspace; usage: FetchUsage; spend?: Ctx['spend']; load: Ctx['load']; mobileControl: Mobile; log: Logger;
  push: PushStore; vapidPublicKey: string; phones: Phones; claude: ClaudePaths; codex?: CodexPaths; docs?: string; agentProfiles?: string; router?: Router; placement?: Placement; links?: Ctx['links']; mutations?: WorkerMutations; retro?: Ctx['retro'];
  remoteWatches?: RemoteWatches; mirror?: Mirror; drops?: Ctx['drops']; fleetFlag?: Ctx['fleetFlag']; phone?: Ctx['phone']; limits?: Ctx['limits']; onLimitHit?: (tell: (hit: LimitHit) => void) => () => void; fleetHome?: Ctx['fleetHome']; workersOwed?: Ctx['workersOwed']; rejoinsAgain?: Ctx['rejoinsAgain']; registered?: Ctx['registered']; homeApi?: Ctx['homeApi']; setupCopy?: Ctx['setupCopy']; workerSetup?: Ctx['workerSetup']; fleetConfig?: Ctx['fleetConfig']; freeze?: Ctx['freeze']; homeChecks?: Ctx['homeChecks']; homeWaits?: Ctx['homeWaits'];
  // read on every request: the logins take this Mac's own once tailscale names it
  origins?: () => string[]; logins?: () => string[]; dist?: string; key?: () => string; pass: string; fleetName?: () => string | undefined; heartbeatMs?: number;
};

const MAX_PAYLOAD = 8 * 1024 * 1024;
const AUTH_TIMEOUT = 5000;
const HEARTBEAT_MS = 30_000;
// how often a refused phone may send the daemon to ask tailscale who owns this Mac
const LOOK_MS = 10_000;
// what a worker may do with one POST: answer the prompt a notification carried
const RPC_METHODS = new Set(['robot.answer']);
const MAX_RPC_BODY = 64 * 1024;
// the packaged app, and in a checkout the Vite dev server
const APP_ORIGINS = new Set(['svall://app', ...(variant === 'dev' ? ['http://localhost:5173', 'http://127.0.0.1:5173'] : [])]);
// tailscale serve sets this on every request it proxies, and strips any the client sent itself
const IDENTITY_HEADER = 'tailscale-user-login';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
// the cookie a phone keeps the pass in. A browser shares cookies between the ports of a host, where each fleet has its own,
// so the name carries a digest of the fleet's pass; the bare name is still read, for phones that hold it
const PASS_COOKIE = 'svall-pass';
const passCookie = (pass: string): string => `${PASS_COOKIE}-${crypto.createHash('sha256').update(pass).digest('hex').slice(0, 16)}`;
// 400 days is the most a browser keeps one
const PASS_MAX_AGE_S = 400 * 86_400;
// a page from the home's origin holds no cookie on a worker's, so its socket offers the pass as a subprotocol beside this one
const PROTOCOL = 'svall';
const PASS_PROTOCOL = 'svall.pass.';

function tokenMatches(given: string, token: string): boolean {
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(a, b);
}

/** The url with the phone key the proxy prepends taken off, or undefined when its first segment is not the key. */
export function stripKey(url: string, key: string): string | undefined {
  const q = url.indexOf('?');
  const path = q === -1 ? url : url.slice(0, q);
  const end = path.indexOf('/', 1);
  const given = Buffer.from(path.slice(1, end === -1 ? undefined : end));
  const want = Buffer.from(key);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return undefined;
  return (end === -1 ? '/' : path.slice(end)) + (q === -1 ? '' : url.slice(q));
}

const passProtocol = (req: IncomingMessage): string | undefined =>
  String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim()).find((p) => p.startsWith(PASS_PROTOCOL))?.slice(PASS_PROTOCOL.length);

export function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

const isLoopback = (address: string | undefined): boolean => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';

/** Only svalld's own page: on loopback, or on the tailnet name when proxied. Any other name could be a page made to resolve to this Mac. */
export function originAllowed(req: IncomingMessage, extra: string[] = [], proxied = false): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (APP_ORIGINS.has(origin) || extra.includes(origin)) return true;
  try { const u = new URL(origin); return u.host === req.headers.host && (proxied || LOOPBACK.has(u.hostname)); } catch { return false; }
}

type Parts = { id: number; count: number; chunks: Buffer[]; bytes: number };

/** Takes one part of a request: the whole once its last part is in, the parts so far, or why the socket closes. */
function gather(held: Parts | undefined, p: RequestPart['part']): { held?: Parts; whole?: string } | { close: [number, string] } {
  const tooLarge: { close: [number, string] } = { close: [1009, 'request too large'] };
  if (p.count > Math.ceil(MAX_REQUEST_BYTES / PART_BYTES)) return tooLarge;
  if (p.index !== (held?.chunks.length ?? 0) || (held && (held.id !== p.id || held.count !== p.count))) return { close: [4400, 'bad request'] };
  const chunk = Buffer.from(p.data, 'base64');
  const bytes = (held?.bytes ?? 0) + chunk.length;
  if (chunk.length > PART_BYTES || bytes > MAX_REQUEST_BYTES) return tooLarge;
  const next = { id: p.id, count: p.count, chunks: [...(held?.chunks ?? []), chunk], bytes };
  return next.chunks.length < p.count ? { held: next } : { whole: Buffer.concat(next.chunks).toString('utf8') };
}

/** The tailnet login the proxy vouches for, when the fleet accepts it. An empty list accepts no one. */
export function identityOf(req: IncomingMessage, logins: string[] = []): string | undefined {
  const login = req.headers[IDENTITY_HEADER];
  if (typeof login !== 'string' || !login) return undefined;
  return logins.includes(login) ? login : undefined;
}

/** `answer` takes a call a worker sends on from a CLI in one of its panes, as the app's would be, for the methods a worker may send. */
export function startApi(opts: Opts): Promise<{ port: number; close(): Promise<void>; answer(method: string, params: unknown, caller: MachineId): Promise<unknown> }> {
  const { host, port, token, store, fleet, fleets, systemInfo, diagnostics, terminals, workspace, usage, load, mobileControl, log, push, vapidPublicKey, phones, claude, codex, docs, agentProfiles, router, placement, links, mutations, remoteWatches, mirror, drops, fleetFlag, retro, phone } = opts;
  const logins = opts.logins ?? (() => []);
  const origins = opts.origins ?? (() => []);
  const dist = opts.dist ?? mobileDist();
  // a page can retry forever, so each origin or login is named once rather than once per attempt
  const refused = new Set<string>();
  // the desktop panel is the one surface that asks who is on the phone page, so the answer goes only there
  const desktops = new Set<Viewer>();
  // the app windows among them: a page's socket says where it was opened from, and a CLI's says nothing
  const pages = new Set<Viewer>();
  // a phone socket came in by the key, and turning the link on or off turns the key over: each has to come in again
  const phoneSockets = new Set<WebSocket>();
  const mobile: Mobile = {
    get: () => mobileControl.get(),
    set: async (enabled) => {
      const status = await mobileControl.set(enabled);
      for (const ws of phoneSockets) ws.close(4401, 'phone link changed');
      return status;
    },
  };
  const apps: AppWindows = { show: (p) => { for (const v of pages) v.send({ event: 'app.show', data: p }); return pages.size; } };
  const base: Omit<Ctx, 'viewer' | 'signal'> = { store, fleet, fleets, systemInfo, diagnostics, terminals, workspace, usage, spend: opts.spend, load, mobile, push, vapidPublicKey, claude, codex, docs, agentProfiles, router, placement, links, mutations, remoteWatches, mirror, drops, fleetFlag, retro, apps, phone, limits: opts.limits, fleetHome: opts.fleetHome, registered: opts.registered, homeApi: opts.homeApi, setupCopy: opts.setupCopy, workerSetup: opts.workerSetup, fleetConfig: opts.fleetConfig, freeze: opts.freeze, homeChecks: opts.homeChecks, homeWaits: opts.homeWaits, workersOwed: opts.workersOwed, rejoinsAgain: opts.rejoinsAgain };
  const unwatch = [
    phones.onChange((list) => { for (const v of desktops) v.send({ event: 'mobile.phones', data: { phones: list } }); }),
    // a limit hit is said in the desktop windows alone, as it happens
    opts.onLimitHit?.((hit) => { for (const v of desktops) v.send({ event: 'machines.limitHit', data: hit }); }) ?? (() => {}),
  ];
  // the reply never names the subprotocol that holds the pass
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, handleProtocols: (offered) => (offered.has(PROTOCOL) ? PROTOCOL : false) });
  // a phone that drops off the network sends no FIN: a socket that misses a whole beat without a pong is ended
  const answered = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!answered.delete(ws)) { ws.terminate(); continue; }
      ws.ping();
    }
  }, opts.heartbeatMs ?? HEARTBEAT_MS);

  // Anything on the machine reaches the port, so a socket there says the token — unless its path opens
  // with the key only tailscaled was handed, which proves the login header came from the proxy.
  const behindKey = (req: IncomingMessage) => { const key = opts.key?.(); return key ? stripKey(req.url ?? '/', key) : undefined; };
  // The key proves only that much: it is in the serve command's arguments, which other users on the Mac can read. A phone
  // also holds the pass, which left the Mac in the QR code alone, in the cookie /pair set from the link's fragment
  const paired = (req: IncomingMessage) => [cookieOf(req, passCookie(opts.pass)), cookieOf(req, PASS_COOKIE), passProtocol(req)].some((given) => given !== undefined && tokenMatches(given, opts.pass));
  // a request through the key proves tailscale is up, so a refused one asks it again who owns this Mac: it may not have
  // answered when the daemon started, or the Mac may be signed in as someone else since
  let lookedAt = -Infinity;
  const phoneLogin = (req: IncomingMessage) => {
    const login = identityOf(req, logins());
    if (!login && Date.now() - lookedAt >= LOOK_MS) { lookedAt = Date.now(); void mobileControl.get().catch(() => {}); }
    return login;
  };

  const server = http.createServer((req, res) => {
    const stripped = behindKey(req);
    if (stripped) req.url = stripped;
    if (req.method === 'POST' && (req.url === '/rpc' || req.url === '/pair')) {
      const login = stripped ? phoneLogin(req) : undefined;
      // a client that drops mid-body rejects the read
      (req.url === '/pair' ? pair(req, res, login) : rpc(req, res, login)).catch((e: Error) => {
        log.error(`${req.url}: ${e.message}`);
        if (!res.headersSent) res.writeHead(400).end();
      });
      return;
    }
    // a Home Screen app opens where the manifest says: a paired page's manifest leads back in with the pass
    serveBundle(req, res, dist, opts.fleetName?.(), stripped && paired(req) ? `/#${opts.pass}` : undefined);
  });

  async function body(req: IncomingMessage, res: ServerResponse): Promise<string | undefined> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_RPC_BODY) { res.writeHead(413).end(); return undefined; }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  // the page posts the pass it found in the link's fragment; the cookie it gets back is what its socket and its worker's answers carry
  async function pair(req: IncomingMessage, res: ServerResponse, login: string | undefined): Promise<void> {
    if (!login) { res.writeHead(401).end(); return; }
    if (!originAllowed(req, origins(), true)) { res.writeHead(403).end(); return; }
    const given = await body(req, res);
    if (given === undefined) return;
    if (!tokenMatches(given, opts.pass)) { res.writeHead(403).end(); return; }
    res.writeHead(204, {
      'set-cookie': `${passCookie(opts.pass)}=${opts.pass}; Path=/; Max-Age=${PASS_MAX_AGE_S}; Secure; HttpOnly; SameSite=Strict`,
      'svall-pair-cookie': 'fleet',
    }).end();
  }

  // a worker answering a notification has no socket; it posts one call, vouched for the way a phone socket is
  async function rpc(req: IncomingMessage, res: ServerResponse, login: string | undefined): Promise<void> {
    if (!login || !paired(req)) { res.writeHead(401).end(); return; }
    if (!originAllowed(req, origins(), true)) { res.writeHead(403).end(); return; }
    const text = await body(req, res);
    if (text === undefined) return;
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { res.writeHead(400).end(); return; }
    const r = Request.safeParse(parsed);
    // a worker an older svalld served answers with char.answer
    const call = r.success && r.data.method === 'char.answer' ? { ...r.data, method: 'robot.answer' } : r.data;
    if (!call || !RPC_METHODS.has(call.method)) { res.writeHead(400).end(); return; }
    const viewer: Viewer = { kind: 'phone', login, send: () => {}, backlog: () => 0 };
    const out = await dispatch(call, { ...base, viewer });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(out));
  }
  server.on('upgrade', (req, socket, head) => {
    const proxied = behindKey(req) !== undefined;
    if (!originAllowed(req, origins(), proxied)) {
      const origin = req.headers.origin ?? '';
      if (!refused.has(origin)) { refused.add(origin); log.error(`api: refused a socket from origin ${origin}`); }
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const login = proxied ? phoneLogin(req) : undefined;
    // a phone page holds no token, so one the proxy brought from a login the fleet does not take is told so at once
    if (proxied && !login) {
      const who = String(req.headers[IDENTITY_HEADER] ?? '');
      if (!refused.has(who)) { refused.add(who); log.error(`api: refused a phone socket from tailnet login ${who || '(none)'}`); }
      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => { ws.on('error', () => {}); ws.close(LOGIN_REFUSED, 'tailnet login not accepted'); });
      return;
    }
    // a phone the proxy vouches for but that holds no pass is told so, and asks for the QR code again
    if (proxied && !paired(req)) {
      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => { ws.on('error', () => {}); ws.close(UNPAIRED, 'phone not paired'); });
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => connect(ws, login, req.headers.origin !== undefined, !proxied && isLoopback(req.socket.remoteAddress)));
  });

  function connect(ws: WebSocket, login: string | undefined, page: boolean, loopback: boolean): void {
    answered.add(ws);
    ws.on('pong', () => answered.add(ws));
    let unsub: (() => void) | undefined;
    let phone: ReturnType<Phones['add']> | undefined;
    const aborter = new AbortController();
    // a phone's login answers to the fleet's list for as long as its socket lasts
    const revoked = (): boolean => {
      if (!login || logins().includes(login)) return false;
      if (ws.readyState === ws.OPEN) ws.close(4401, 'unauthorized');
      return true;
    };
    const viewer: Viewer = {
      kind: login ? 'phone' : 'app', login, loopback,
      send: (ev: Event) => { if (!revoked() && ws.readyState === ws.OPEN) ws.send(JSON.stringify(ev)); },
      backlog: () => ws.bufferedAmount,
      ...(login && { view: (robot: string | undefined) => phone?.view(robot) }),
    };
    const admit = () => {
      unsub = store.subscribe((ops) => viewer.send({ event: 'state.patch', data: { ops } }));
      if (login) { phone = phones.add(login); phoneSockets.add(ws); } else { desktops.add(viewer); if (page) pages.add(viewer); }
      ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } } satisfies HelloReply));
    };

    // the proxy has already proved who this is; a socket without that identity still has to say the token
    let authed = Boolean(login);
    let names: { home?: string; me?: string } = {};
    // a request too large for one message, as far as its parts have come; only a socket that said the token sends one
    let parts: Parts | undefined;
    const authTimer = authed ? undefined : setTimeout(() => ws.close(4401, 'unauthorized'), AUTH_TIMEOUT);
    if (login) { log.info('api: phone socket'); admit(); }

    ws.on('message', async (raw) => {
      if (revoked()) return;
      let msg: unknown;
      try { msg = JSON.parse(raw.toString()); } catch { ws.close(4400, 'bad json'); return; }
      if (!authed) {
        const hello = Hello.safeParse(msg);
        if (!hello.success || !tokenMatches(hello.data.token, token)) { ws.close(4401, 'unauthorized'); return; }
        authed = true;
        names = { home: hello.data.home, me: hello.data.me };
        clearTimeout(authTimer);
        admit();
        return;
      }
      const piece = RequestPart.safeParse(msg);
      if (piece.success) {
        const got = login ? { close: [4400, 'bad request'] as [number, string] } : gather(parts, piece.data.part);
        if ('close' in got) { ws.close(...got.close); return; }
        parts = got.held;
        if (got.whole === undefined) return;
        try { msg = JSON.parse(got.whole); } catch { ws.close(4400, 'bad json'); return; }
      }
      const req = Request.safeParse(msg);
      if (!req.success) { ws.close(4400, 'bad request'); return; }
      const res = await inCallerNames(names, () => dispatch(req.data, { ...base, viewer, signal: aborter.signal }));
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(res));
    });

    ws.on('close', () => { clearTimeout(authTimer); aborter.abort(); unsub?.(); phone?.leave(); opts.freeze?.left(viewer); desktops.delete(viewer); pages.delete(viewer); phoneSockets.delete(ws); terminals.closeAll(viewer); workspace.unwatchAll(viewer); remoteWatches?.unwatchAll(viewer); });
    ws.on('error', (e) => log.error(`ws: ${String(e)}`));
  }

  return new Promise((resolve, reject) => {
    const failed = (e: Error) => { for (const off of unwatch) off(); clearInterval(heartbeat); reject(e); };
    server.once('error', failed);
    server.listen(port, host, () => {
      const addr = server.address();
      const bound = typeof addr === 'object' && addr ? addr.port : port;
      log.info(`api listening on ${host}:${bound}`);
      server.off('error', failed);
      server.on('error', (e) => log.error(`api: ${String(e)}`));
      resolve({
        port: bound,
        answer: (method, params, caller) => answer(method, params, { ...base, viewer: { kind: 'app', send: () => {}, backlog: () => 0 } }, caller),
        close: () => new Promise((r) => {
          for (const off of unwatch) off();
          clearInterval(heartbeat);
          for (const c of wss.clients) c.terminate();
          wss.close();
          server.closeAllConnections();
          server.close(() => r());
        }),
      });
    });
  });
}
