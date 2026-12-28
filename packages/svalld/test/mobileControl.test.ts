import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import QRCode from 'qrcode';
import type { MobileStatus } from '@svall/protocol';
import { ensureBundle, fleetTarget, freePort, mobileControl, phoneKey, phoneUrl, realDeps, resolveTailscale, restartLine, serve, serveByDefault, servePort, servesOther, servesTarget, tailnetSelf, unserve, watchServed, type MobileDeps } from '../src/mobile.js';
import { Phones } from '../src/phones.js';
import { profileLabel } from '../src/profile.js';
import { WorkerPhone } from '../src/worker/phone.js';
import { mobileDist } from '../src/runtime.js';
import { movedOut } from './fleet/home-world.js';
import { cleanHomes, makeHome } from './helpers.js';

type Call = { cmd: string; args: string[] };

const HOME = '/tmp/svall-home';
const TARGET = 'http://127.0.0.1:47812/abcdef';
// what `tailscale serve status --json` says of the https ports in `web` and the proxy behind each, and of plain tcp forwards
const mappings = (web: Record<number, string>, tcp: number[] = []) => JSON.stringify({
  TCP: Object.fromEntries([...Object.keys(web).map((p) => [p, { HTTPS: true }]), ...tcp.map((p) => [p, { TCPForward: '127.0.0.1:22' }])]),
  Web: Object.fromEntries(Object.entries(web).map(([p, proxy]) => [`mac.tailnet.ts.net:${p}`, { Handlers: { '/': { Proxy: proxy } } }])),
});
const mapping = (proxy: string) => mappings({ 8443: proxy });
// what `tailscale status --json` says of a Mac signed in as owner@example.com
const SIGNED_IN = {
  BackendState: 'Running',
  Self: { DNSName: 'mac.tailnet.ts.net.', UserID: 7 },
  User: { 3: { ID: 3, LoginName: 'peer@example.com' }, 7: { ID: 7, LoginName: 'owner@example.com' } },
};
const TAGGED = { ...SIGNED_IN, Self: { ...SIGNED_IN.Self, UserID: 9, Tags: ['tag:server'] }, User: { 9: { ID: 9, LoginName: 'tagged-devices' } } };

// `served` is what 8443 proxies to, `web` what any port does, `tcp` the ports a plain tcp forward holds
function deps(opts: { served?: string; web?: Record<number, string>; tcp?: number[]; files?: Record<string, string>; status?: object } = {}): MobileDeps & { calls: Call[]; web: Record<number, string> } {
  const files = opts.files ?? { [path.join(HOME, 'port')]: '47812\n', [path.join(HOME, 'mobile-key')]: 'abcdef\n', [mobileDist()]: 'built' };
  const calls: Call[] = [];
  const web: Record<number, string> = { ...opts.web };
  if (opts.served) web[8443] = opts.served;
  const portOf = (args: string[]) => Number(args.find((a) => a.startsWith('--https='))!.slice('--https='.length));
  return {
    calls,
    web,
    run: (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd !== 'tailscale' && cmd !== 'pnpm') return Promise.reject(new Error(`no ${cmd}`));
      if (args[0] === 'serve' && args[1] === 'status') return Promise.resolve(Object.keys(web).length || opts.tcp ? mappings(web, opts.tcp) : '{}');
      if (args[0] === 'serve' && args.includes('--bg')) { web[portOf(args)] = args[args.length - 1]; return Promise.resolve(''); }
      if (args[0] === 'serve') { delete web[portOf(args)]; return Promise.resolve(''); }
      if (args[0] === 'status') return Promise.resolve(JSON.stringify(opts.status ?? SIGNED_IN));
      return Promise.resolve('1.80.0');
    },
    exists: (f) => f in files,
    read: (f) => files[f],
  };
}

// no other fleet keeps a port, and every save works
const NONE = { kept: () => [], savePort: () => true, pass: 'p4ss' };
const control = (d: MobileDeps, phones = new Phones()) =>
  mobileControl(d, { ...NONE, home: HOME, profile: 'work', logins: () => ['me@example.com'], phones, rotateKey: () => {} });

describe('resolveTailscale', () => {
  const onlyAt = (bins: string[]): MobileDeps => ({
    run: (cmd) => (bins.includes(cmd) ? Promise.resolve('1.80.0') : Promise.reject(new Error(`no ${cmd}`))),
    exists: () => true,
    read: () => undefined,
  });

  it('falls through to the CLI inside the GUI app when PATH has none', async () => {
    const inBundle = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
    await expect(resolveTailscale(onlyAt([inBundle]))).resolves.toBe(inBundle);
    await expect(resolveTailscale(onlyAt([]))).rejects.toMatchObject({ message: 'This Mac has no Tailscale', state: 'missing', said: { fix: 'Install it from tailscale.com/download and sign in' } });
  });
});

describe('tailnetSelf', () => {
  it('reads a backend that is not running as signed out, its state behind, and a status that cannot run as stopped, with what it said', async () => {
    const linux = process.platform === 'linux';
    const stopped: MobileDeps = { run: () => Promise.resolve(JSON.stringify({ BackendState: 'Stopped' })), exists: () => true, read: () => undefined };
    await expect(tailnetSelf(stopped, 'tailscale')).rejects.toMatchObject({
      message: 'Tailscale on this Mac is signed out', state: 'signedOut',
      said: linux ? { fix: 'Sign in: sudo tailscale up', run: 'sudo tailscale up', raw: 'BackendState Stopped' } : { fix: 'Sign in from the Tailscale app', raw: 'BackendState Stopped' },
    });
    const down: MobileDeps = { ...stopped, run: () => Promise.reject(new Error('Command failed: tailscale status --json\nfailed to connect to local tailscaled')) };
    await expect(tailnetSelf(down, 'tailscale')).rejects.toMatchObject({
      message: 'Tailscale is not running on this Mac', state: 'stopped',
      said: { ...(linux ? { fix: 'Start it: sudo systemctl start tailscaled', run: 'sudo systemctl start tailscaled' } : { fix: 'Open the Tailscale app' }), raw: expect.stringContaining('failed to connect') },
    });
  });

  it('names the login this Mac is signed in as, and none for a tagged Mac', async () => {
    await expect(tailnetSelf(deps(), 'tailscale')).resolves.toEqual({ host: 'mac.tailnet.ts.net', owner: 'owner@example.com' });
    await expect(tailnetSelf(deps({ status: TAGGED }), 'tailscale')).resolves.toEqual({ host: 'mac.tailnet.ts.net', owner: undefined });
  });
});

describe('serve and unserve', () => {
  const quiet = (calls: Call[]): MobileDeps => ({
    run: (cmd, args) => { calls.push({ cmd, args }); return Promise.resolve(''); },
    exists: () => true,
    read: () => undefined,
  });

  it('puts the fleet behind the port, and takes down only that mapping', async () => {
    const calls: Call[] = [];
    await serve(quiet(calls), 'tailscale', TARGET, 8443);
    await unserve(quiet(calls), 'tailscale', 8443);
    expect(calls.map((c) => c.args)).toEqual([
      ['serve', '--bg', '--yes', '--https=8443', TARGET],
      ['serve', '--https=8443', 'off'],
    ]);
  });

  it('takes a handler that is already gone for the state it was asked for', async () => {
    const absent: MobileDeps = { run: () => Promise.reject(new Error('handler does not exist')), exists: () => true, read: () => undefined };
    await expect(unserve(absent, 'tailscale', 8443)).resolves.toBe('');
    const down: MobileDeps = { ...absent, run: () => Promise.reject(new Error('tailscaled is not running')) };
    await expect(unserve(down, 'tailscale', 8443)).rejects.toThrow('tailscaled is not running');
  });
});

describe('the link the phone opens', () => {
  it('gives the private fleet the port a browser assumes, and leaves it out of the url', () => {
    expect(servePort('private')).toBe(443);
    expect(servePort('lab')).toBe(8443);
    expect(servePort('lab', 10000)).toBe(10000);
    expect(phoneUrl('mac.tailnet.ts.net', 443)).toBe('https://mac.tailnet.ts.net/');
    expect(phoneUrl('mac.tailnet.ts.net', 8443)).toBe('https://mac.tailnet.ts.net:8443/');
  });
});

describe('freePort', () => {
  it('takes the first port from 8443 up that nothing serves and no other fleet keeps', () => {
    expect(freePort('{}', [])).toBe(8443);
    expect(freePort(mapping(TARGET), [])).toBe(8444);
    // a plain tcp forward shows only under TCP, and a foreground serve only under its session
    expect(freePort(JSON.stringify({ TCP: { 8443: {}, 8445: {} } }), [8444])).toBe(8446);
    expect(freePort(JSON.stringify({ Foreground: { s1: { TCP: { 8443: {} } } } }), [])).toBe(8444);
  });
});

describe('fleetTarget', () => {
  it('names what is missing when the daemon left no port or no key', () => {
    expect(fleetTarget(deps(), HOME)).toBe(TARGET);
    const noPort = deps({ files: { [path.join(HOME, 'mobile-key')]: 'abcdef' } });
    expect(() => fleetTarget(noPort, HOME)).toThrow('The fleet is not running');
    const noKey = deps({ files: { [path.join(HOME, 'port')]: '47812' } });
    expect(() => fleetTarget(noKey, HOME)).toThrow(expect.objectContaining({ message: 'The fleet has no phone key', said: expect.objectContaining({ fix: "Restart Svall's background service, which writes one" }) }));
  });
});

describe('servesTarget', () => {
  it('counts only the mapping this fleet put on the port', () => {
    expect(servesTarget(mapping(TARGET), 'mac.tailnet.ts.net', 8443, TARGET)).toBe(true);
    // a second fleet took the port first: the phone would reach that one, not this
    expect(servesTarget(mapping('http://127.0.0.1:99999/other'), 'mac.tailnet.ts.net', 8443, TARGET)).toBe(false);
    expect(servesTarget('{}', 'mac.tailnet.ts.net', 8443, TARGET)).toBe(false);
  });
});

describe('servesOther', () => {
  it('tells this fleet\'s mapping, on whatever daemon port, from anything else on the port', () => {
    expect(servesOther(mapping('http://127.0.0.1:50001/abcdef'), 'mac.tailnet.ts.net', 8443, 'abcdef')).toBe(false);
    expect(servesOther('{}', 'mac.tailnet.ts.net', 8443, 'abcdef')).toBe(false);
    expect(servesOther(mapping('http://127.0.0.1:47900/other'), 'mac.tailnet.ts.net', 8443, 'abcdef')).toBe(true);
    expect(servesOther(mapping('http://127.0.0.1:47812/old'), 'mac.tailnet.ts.net', 8443, 'abcdef', 'http://127.0.0.1:47812/')).toBe(false);
    expect(servesOther(mapping('http://127.0.0.1:47900/other'), 'mac.tailnet.ts.net', 8443, 'abcdef', 'http://127.0.0.1:47812/')).toBe(true);
    const text = JSON.stringify({ Web: { 'mac.tailnet.ts.net:8443': { Handlers: { '/': { Text: 'hi' } } } } });
    expect(servesOther(text, 'mac.tailnet.ts.net', 8443, 'abcdef')).toBe(true);
    expect(servesOther(mappings({}, [8443]), 'mac.tailnet.ts.net', 8443, 'abcdef')).toBe(true);
    expect(servesOther(JSON.stringify({ Foreground: { s1: { TCP: { 8443: {} } } } }), 'mac.tailnet.ts.net', 8443, 'abcdef')).toBe(true);
  });
});

describe('mobileControl', () => {
  // the QR code and the copied link carry the pass; the address a push names does not
  it('reports the link and the port this fleet answers on, and the pairing link the QR code draws', async () => {
    const control_ = control(deps({ served: TARGET }));
    const status = await control_.get();
    expect(status).toMatchObject({ serving: true, url: 'https://mac.tailnet.ts.net:8443/', pair: 'https://mac.tailnet.ts.net:8443/#p4ss', port: 8443, logins: ['me@example.com'] });
    expect(status.qr).toBe(await QRCode.toDataURL('https://mac.tailnet.ts.net:8443/#p4ss', { margin: 1, width: 320 }));
    expect(control_.served()).toBe('https://mac.tailnet.ts.net:8443/');
  });

  it('lets in the logins the config names, over the Mac\'s own', async () => {
    const control_ = control(deps());
    expect((await control_.get()).logins).toEqual(['me@example.com']);
    expect(control_.logins()).toEqual(['me@example.com']);
  });

  it('lets in no one with an empty config until tailscale names the Mac\'s login, then only that one, and keeps it through a failed look', async () => {
    const d = deps();
    const control_ = mobileControl(d, { ...NONE, home: HOME, profile: 'work', logins: () => [], phones: new Phones(), rotateKey: () => {} });
    expect(control_.logins()).toEqual([]);
    expect((await control_.get()).logins).toEqual(['owner@example.com']);
    expect(control_.logins()).toEqual(['owner@example.com']);
    d.run = () => Promise.reject(new Error('tailscaled is wedged'));
    expect(await control_.get()).toMatchObject({ error: expect.any(String), logins: ['owner@example.com'] });
    expect(control_.logins()).toEqual(['owner@example.com']);
  });

  it('will not serve a tagged Mac whose config names no login, and leaves the key alone', async () => {
    const d = deps({ status: TAGGED });
    let made = 0;
    const control_ = mobileControl(d, { ...NONE, home: HOME, profile: 'work', logins: () => [], phones: new Phones(), rotateKey: () => { made++; } });
    const status = await control_.set(true);
    expect(status).toMatchObject({
      serving: false, logins: [], error: 'Tailscale names no login for this Mac', fix: "Set mobile.logins in fleet.json, then restart Svall's background service", run: restartLine('work'),
    });
    expect(d.calls.some((c) => c.args.includes('--bg'))).toBe(false);
    expect(made).toBe(0);
    expect(control_.logins()).toEqual([]);
    expect((await control(deps({ status: TAGGED })).set(true)).serving).toBe(true);
  });

  it('names the phones on the page, whether or not the link can be read', async () => {
    const phones = new Phones();
    phones.add('me@example.com');
    expect((await control(deps({ served: TARGET }), phones).get()).phones)
      .toEqual([{ login: 'me@example.com', since: expect.any(Number) }]);
    const broken: MobileDeps = { run: () => Promise.reject(new Error('nope')), exists: () => true, read: () => undefined };
    expect((await control(broken, phones).get()).phones).toHaveLength(1);
  });

  it('calls out a serve mapping standing over a checkout with no phone page', async () => {
    const files = { [path.join(HOME, 'port')]: '47812', [path.join(HOME, 'mobile-key')]: 'abcdef' };
    expect((await control(deps({ served: TARGET, files })).get()).pageMissing).toBe(true);
    // nothing is served, so there is nothing for a missing page to disappoint
    expect((await control(deps({ files })).get()).pageMissing).toBeUndefined();
    expect((await control(deps({ served: TARGET })).get()).pageMissing).toBeUndefined();
  });

  it('serves and stops on demand', async () => {
    const control_ = control(deps());
    expect((await control_.get()).serving).toBe(false);
    expect((await control_.set(true)).serving).toBe(true);
    expect((await control_.set(false)).serving).toBe(false);
  });

  it('lets two fleets that turn on together, keeping no port, pick theirs one at a time', async () => {
    const OTHER = '/tmp/svall-other';
    const mine = deps();
    const theirs = { ...deps({ files: { [path.join(OTHER, 'port')]: '47813\n', [path.join(OTHER, 'mobile-key')]: 'ghijkl\n', [mobileDist()]: 'built' } }), run: mine.run };
    let held = Promise.resolve();
    const lock = () => { const was = held; let free!: () => void; held = new Promise((r) => { free = r; }); return was.then(() => free); };
    const saved: Record<string, number[]> = { [HOME]: [], [OTHER]: [] };
    const fleet = (d: MobileDeps, home: string, other: string) => mobileControl(d, {
      home, profile: 'work', logins: () => ['me@example.com'], phones: new Phones(), rotateKey: () => {}, pass: 'p4ss',
      kept: () => saved[other], savePort: (p) => saved[home].push(p) > 0, lock,
    });
    const [a, b] = await Promise.all([fleet(mine, HOME, OTHER).set(true), fleet(theirs, OTHER, HOME).set(true)]);
    expect([a.serving, a.port, b.serving, b.port, saved]).toEqual([true, 8443, true, 8444, { [HOME]: [8443], [OTHER]: [8444] }]);
  });

  it('gives a named fleet that keeps no port the first free one, past other fleets\' kept ports, and keeps it there', async () => {
    const theirs = 'http://127.0.0.1:47900/theirs';
    const site = 'http://127.0.0.1:5199';
    const d = deps({ web: { 8443: theirs, 8444: site } });
    const saved: number[] = [];
    const control_ = mobileControl(d, { home: HOME, profile: 'work', logins: () => ['me@example.com'], phones: new Phones(), rotateKey: () => {}, pass: 'p4ss', kept: () => [8445], savePort: (p) => saved.push(p) > 0 });
    expect(await control_.set(true)).toMatchObject({ serving: true, port: 8446, url: 'https://mac.tailnet.ts.net:8446/' });
    expect(d.web).toEqual({ 8443: theirs, 8444: site, 8446: TARGET });
    expect(await control_.set(false)).toMatchObject({ serving: false, port: 8446 });
    expect(d.web).toEqual({ 8443: theirs, 8444: site });
    delete d.web[8443];
    expect(await control_.set(true)).toMatchObject({ serving: true, port: 8446 });
    expect(saved).toEqual([8446]);
  });

  it('passes over a port another fleet keeps while its link is off, and one a plain tcp forward holds', async () => {
    const kept = mobileControl(deps(), { home: HOME, profile: 'work', logins: () => ['me@example.com'], phones: new Phones(), rotateKey: () => {}, pass: 'p4ss', kept: () => [8443], savePort: () => true });
    expect(await kept.set(true)).toMatchObject({ serving: true, port: 8444 });
    expect(await control(deps({ tcp: [8443] })).set(true)).toMatchObject({ serving: true, port: 8444 });
  });

  it('keeps the private fleet on 443 while it is free or serves this fleet from an earlier daemon port', async () => {
    for (const web of [{}, { 443: 'http://127.0.0.1:51000/abcdef' }] as Record<number, string>[]) {
      const d = deps({ web });
      const saved: number[] = [];
      const control_ = mobileControl(d, { home: HOME, profile: 'private', logins: () => ['me@example.com'], phones: new Phones(), rotateKey: () => {}, pass: 'p4ss', kept: () => [], savePort: (p) => saved.push(p) > 0 });
      expect(await control_.set(true)).toMatchObject({ serving: true, port: 443, url: 'https://mac.tailnet.ts.net/' });
      expect(d.web).toEqual({ 443: TARGET });
      expect(saved).toEqual([443]);
    }
  });

  it('gives the private fleet a free port while something else serves its default, and keeps it there', async () => {
    const site = 'http://127.0.0.1:5199';
    const d = deps({ web: { 443: site } });
    const saved: number[] = [];
    const control_ = mobileControl(d, { home: HOME, profile: 'private', logins: () => ['me@example.com'], phones: new Phones(), rotateKey: () => {}, pass: 'p4ss', kept: () => [8443], savePort: (p) => saved.push(p) > 0 });
    expect(await control_.set(true)).toMatchObject({ serving: true, port: 8444, url: 'https://mac.tailnet.ts.net:8444/' });
    expect(d.web).toEqual({ 443: site, 8444: TARGET });
    expect(saved).toEqual([8444]);
  });

  it('refuses an on where something else holds a port the fleet keeps, and leaves the key alone', async () => {
    const theirs = 'http://127.0.0.1:47900/theirs';
    for (const o of [{ profile: 'work', httpsPort: 8443 }, { profile: 'private', httpsPort: 443 }]) {
      const d = deps({ web: { 8443: theirs, 443: theirs } });
      let made = 0;
      const control_ = mobileControl(d, { ...NONE, home: HOME, logins: () => ['me@example.com'], phones: new Phones(), rotateKey: () => { made++; }, ...o });
      expect(await control_.set(true)).toMatchObject({
        error: `Port ${o.httpsPort} on this Mac already serves another fleet or site`,
        fix: `Turn that one off with tailscale serve --https=${o.httpsPort} off, or set mobile.httpsPort to a free port in this fleet's node.json and restart it`,
      });
      expect(d.calls.some((c) => c.args.includes('--bg'))).toBe(false);
      expect(made).toBe(0);
    }
  });

  it('moves to a free port only once it is served there, so a failed on starts over from its own port', async () => {
    const d = deps({ served: 'http://127.0.0.1:47900/theirs' });
    const control_ = control(d);
    const run = d.run;
    d.run = (cmd, args, cwd) => (args.includes('--bg') ? Promise.reject(new Error('serve failed')) : run(cmd, args, cwd));
    expect(await control_.set(true)).toMatchObject({ port: 8443, error: 'The phone link could not start on this Mac', raw: 'serve failed' });
    d.run = run;
    delete d.web[8443];
    expect(await control_.set(true)).toMatchObject({ serving: true, port: 8443 });
  });

  it('takes nothing down on an off while another fleet serves its port', async () => {
    const d = deps({ served: 'http://127.0.0.1:47900/theirs' });
    let made = 0;
    const control_ = mobileControl(d, { ...NONE, home: HOME, profile: 'work', logins: () => ['me@example.com'], phones: new Phones(), rotateKey: () => { made++; } });
    expect(await control_.set(false)).toMatchObject({ serving: false });
    expect(d.calls.some((c) => c.args.includes('--bg') || c.args.includes('off'))).toBe(false);
    expect((await control_.get()).serving).toBe(false);
    expect(made).toBe(1);
  });

  it('keeps the port it is served on for the next start, once, and none while not served', async () => {
    const saved: number[] = [];
    const opts = { ...NONE, home: HOME, profile: 'work', logins: () => ['me@example.com'], phones: new Phones(), rotateKey: () => {}, savePort: (p: number) => saved.push(p) > 0 };
    await mobileControl(deps(), opts).get();
    expect(saved).toEqual([]);
    const control_ = mobileControl(deps({ served: TARGET }), opts);
    await control_.get();
    await control_.get();
    expect(saved).toEqual([8443]);
    await mobileControl(deps({ served: TARGET }), { ...opts, httpsPort: 8443 }).get();
    expect(saved).toEqual([8443]);
  });

  it('tries the save again on the next look when it failed', async () => {
    const tries: number[] = [];
    const control_ = mobileControl(deps({ served: TARGET }), { ...NONE, home: HOME, profile: 'work', logins: () => ['me@example.com'], phones: new Phones(), rotateKey: () => {}, savePort: (p) => tries.push(p) > 1 });
    await control_.get();
    await control_.get();
    await control_.get();
    expect(tries).toEqual([8443, 8443]);
  });

  it('moves its link to the port the daemon started on this time, and leaves another fleet\'s alone', async () => {
    const d = deps({ served: 'http://127.0.0.1:51000/abcdef' });
    expect((await control(d).get()).serving).toBe(true);
    expect(d.calls.find((c) => c.args.includes('--bg'))!.args.at(-1)).toBe(TARGET);
    const theirs = deps({ served: 'http://127.0.0.1:51000/theirs' });
    expect((await control(theirs).get()).serving).toBe(false);
    expect(theirs.calls.some((c) => c.args.includes('--bg'))).toBe(false);
  });

  it('serves the fleet behind a fresh key on every on and off, and leaves the key alone on a look', async () => {
    const files = { [path.join(HOME, 'port')]: '47812', [path.join(HOME, 'mobile-key')]: 'abcdef', [mobileDist()]: 'built' };
    const d = deps({ files });
    let made = 0;
    const control_ = mobileControl(d, { ...NONE, home: HOME, profile: 'work', logins: () => [], phones: new Phones(), rotateKey: () => { files[path.join(HOME, 'mobile-key')] = `key${++made}`; } });
    await control_.get();
    expect(made).toBe(0);
    expect((await control_.set(true)).serving).toBe(true);
    expect(d.calls.find((c) => c.args.includes('--bg'))!.args.at(-1)).toBe('http://127.0.0.1:47812/key1');
    expect((await control_.set(false)).serving).toBe(false);
    expect(made).toBe(2);
  });

  // a refused phone sends a look every few seconds, and the panel can switch the link off in the middle of one
  it('lets a look finish before an off turns the key over, so the off is the last word on the mapping', async () => {
    const files: Record<string, string> = { [path.join(HOME, 'port')]: '47812', [path.join(HOME, 'mobile-key')]: 'abcdef', [mobileDist()]: 'built' };
    const d = deps({ files, served: TARGET });
    const control_ = mobileControl(d, { ...NONE, home: HOME, profile: 'work', logins: () => [], phones: new Phones(), rotateKey: () => { files[path.join(HOME, 'mobile-key')] = 'fresh'; } });
    // the look's serve status is slow, and answers with the mapping as it stood when asked
    const run = d.run;
    let slow = true;
    d.run = (cmd, args, cwd) => {
      if (!slow || args[1] !== 'status') return run(cmd, args, cwd);
      slow = false;
      const then = run(cmd, args, cwd);
      return new Promise((r) => setTimeout(() => r(then), 30));
    };
    const [, off] = await Promise.all([control_.get(), control_.set(false)]);
    expect(off.serving).toBe(false);
    expect(d.web[8443]).toBeUndefined();
    expect(control_.served()).toBeUndefined();
  });

  // a refused phone knocks every few seconds, and a stuck tailscale must not pile its looks up
  it('answers a look asked for while another is under way with that one', async () => {
    const d = deps({ served: TARGET });
    const control_ = control(d);
    const [a, b] = await Promise.all([control_.get(), control_.get()]);
    expect(b).toBe(a);
    expect(d.calls.filter((c) => c.args[0] === 'status')).toHaveLength(1);
    await control_.get();
    expect(d.calls.filter((c) => c.args[0] === 'status')).toHaveLength(2);
  });

  it('still knows its own mapping by the daemon\'s address after a change that failed once the key had turned over', async () => {
    const files: Record<string, string> = { [path.join(HOME, 'port')]: '47812', [path.join(HOME, 'mobile-key')]: 'abcdef', [mobileDist()]: 'built' };
    const d = deps({ files, served: TARGET });
    let made = 0;
    const control_ = mobileControl(d, { ...NONE, home: HOME, profile: 'work', logins: () => [], phones: new Phones(), rotateKey: () => { files[path.join(HOME, 'mobile-key')] = `key${++made}`; } });
    const run = d.run;
    d.run = (cmd, args, cwd) => (args.at(-1) === 'off' ? Promise.reject(new Error('serve off failed')) : run(cmd, args, cwd));
    expect(await control_.set(false)).toMatchObject({ error: 'The phone link could not stop on this Mac', raw: 'serve off failed' });
    d.run = run;
    expect((await control_.set(false)).serving).toBe(false);
    expect((await control_.set(true)).serving).toBe(true);
    d.run = (cmd, args, cwd) => (args.includes('--bg') ? Promise.reject(new Error('serve failed')) : run(cmd, args, cwd));
    expect(await control_.set(true)).toMatchObject({ error: 'The phone link could not start on this Mac', raw: 'serve failed' });
    d.run = run;
    expect((await control_.set(true)).serving).toBe(true);
    expect(made).toBe(5);
  });

  it('leaves the key a served link carries alone when an on cannot reach tailscale or build the page', async () => {
    const files: Record<string, string> = { [path.join(HOME, 'port')]: '47812', [path.join(HOME, 'mobile-key')]: 'abcdef', [mobileDist()]: 'built' };
    const d = deps({ files });
    let made = 0;
    const control_ = mobileControl(d, { ...NONE, home: HOME, profile: 'work', logins: () => [], phones: new Phones(), rotateKey: () => { files[path.join(HOME, 'mobile-key')] = `key${++made}`; } });
    await control_.set(true);
    const run = d.run;
    d.run = (cmd, args, cwd) => (args[0] === 'status' ? Promise.resolve(JSON.stringify({ BackendState: 'Stopped' })) : run(cmd, args, cwd));
    expect(await control_.set(true)).toMatchObject({ error: 'Tailscale on this Mac is signed out', raw: 'BackendState Stopped' });
    d.run = (cmd, args, cwd) => (cmd === 'pnpm' ? Promise.reject(new Error('build failed')) : run(cmd, args, cwd));
    delete files[mobileDist()];
    expect(await control_.set(true)).toMatchObject({ error: 'The phone link could not start on this Mac', raw: 'build failed' });
    files[mobileDist()] = 'built';
    d.run = run;
    expect(made).toBe(1);
    expect((await control_.get()).serving).toBe(true);
  });

  it('remembers the link it last saw served, so a push can ask without running tailscale', async () => {
    const d = deps();
    const control_ = control(d);
    expect(control_.served()).toBeUndefined();
    await control_.set(true);
    const ran = d.calls.length;
    expect(control_.served()).toBe('https://mac.tailnet.ts.net:8443/');
    expect(d.calls.length).toBe(ran);
    // a look that cannot reach tailscale keeps what was seen; a change that fails leaves nothing served
    const run = d.run;
    d.run = () => Promise.reject(new Error('tailscaled is wedged'));
    await control_.get();
    expect(control_.served()).toBe('https://mac.tailnet.ts.net:8443/');
    await control_.set(true);
    expect(control_.served()).toBeUndefined();
    d.run = run;
    await control_.get();
    expect(control_.served()).toBe('https://mac.tailnet.ts.net:8443/');
    await control_.set(false);
    expect(control_.served()).toBeUndefined();
  });

  it('builds the phone page when the checkout has none', async () => {
    const d = deps({ files: { [path.join(HOME, 'port')]: '47812', [path.join(HOME, 'mobile-key')]: 'abcdef' } });
    await control(d).set(true);
    expect(d.calls.map((c) => c.cmd)).toContain('pnpm');
  });

  it('says a failed serve in its own words, the command tailscale ran behind them without the phone key', async () => {
    const d = deps();
    const ran = d.run;
    // tailscale carries the key in the target it is given, and execFile repeats the command it failed to run
    d.run = (cmd, args, cwd) => (args.includes('--bg')
      ? Promise.reject(new Error(`Command failed: ${cmd} ${args.join(' ')}`))
      : ran(cmd, args, cwd));
    const s = await control(d).set(true);
    expect(s).toMatchObject({ error: 'The phone link could not start on this Mac', raw: expect.stringContaining('Command failed: tailscale serve') });
    expect(s.raw).not.toContain('abcdef');
    expect(s).not.toHaveProperty('fix');
    // a look that cannot read what tailscale serves starts nothing, and says so
    d.run = (cmd, args, cwd) => (args[0] === 'serve' && args[1] === 'status' ? Promise.reject(new Error('serve status failed')) : ran(cmd, args, cwd));
    expect(await control(d).get()).toMatchObject({ error: 'The phone link could not be read on this Mac', raw: 'serve status failed' });
  });

  it('says a serve tailscale refuses this user as a share it does not allow, with the command that allows it', async () => {
    const d = deps();
    const ran = d.run;
    d.run = (cmd, args, cwd) => (args.includes('--bg')
      ? Promise.reject(new Error(`Command failed: ${cmd} ${args.join(' ')}\nAccess denied: serve config denied`))
      : ran(cmd, args, cwd));
    const s = await control(d).set(true);
    expect(s).toMatchObject({
      error: 'Tailscale on this Mac does not let Svall share this fleet', fix: 'Run once on this Mac: sudo tailscale set --operator=$USER', run: 'sudo tailscale set --operator=$USER',
      raw: expect.stringContaining('Access denied'),
    });
    expect(s.raw).not.toContain('abcdef');
  });

  it('hands the panel the reason instead of failing the call', async () => {
    const broken: MobileDeps = { run: () => Promise.reject(new Error('nope')), exists: () => true, read: () => undefined };
    expect(await control(broken).get()).toMatchObject({ serving: false, error: 'This Mac has no Tailscale', fix: 'Install it from tailscale.com/download and sign in' });

    const stopped = deps();
    stopped.read = () => undefined;
    expect(await control(stopped).get()).toMatchObject({ serving: false, error: 'The fleet is not running' });
  });
});

describe('tests', () => {
  // a daemon looks at its phone link as it starts, so the first tailscale on PATH must be the double
  it('find the tailscale double before any real one', () => {
    const first = (process.env.PATH ?? '').split(':').map((d) => path.join(d, 'tailscale')).find((f) => fs.existsSync(f));
    expect(fs.readFileSync(first!, 'utf8')).toContain('Test double');
  });
});

describe('phoneKey', () => {
  afterEach(cleanHomes);

  it('keeps the key it was given until it makes a new one, which it leaves in the file for tailscale serve', () => {
    const file = path.join(makeHome(), 'mobile-key');
    fs.writeFileSync(file, 'old', { mode: 0o600 });
    const key = phoneKey(file, 'old');
    expect(key.get()).toBe('old');
    key.rotate();
    expect(key.get()).toMatch(/^[0-9a-f]{48}$/);
    expect(fs.readFileSync(file, 'utf8')).toBe(key.get());
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  // the daemon and tailscale serve would answer to different keys, and the phone would reach neither
  it('keeps the key it has when the new one cannot be written', () => {
    const key = phoneKey(path.join(makeHome(), 'gone', 'mobile-key'), 'old');
    expect(() => key.rotate()).toThrow();
    expect(key.get()).toBe('old');
  });
});

describe('watchServed', () => {
  afterEach(() => { vi.useRealTimers(); });

  const looks = (answers: Partial<MobileStatus>[]) => {
    const seen: number[] = [];
    const mobile = { get: () => { seen.push(Date.now()); return Promise.resolve({ serving: true, url: 'https://mac/', port: 443, logins: [], phones: [], ...answers[seen.length - 1] }); } };
    return { seen, mobile };
  };

  // at login tailscale may still be starting, and a push waits on a look that answered
  it('looks again while a look fails and a device waits, and stops at the first answer', async () => {
    vi.useFakeTimers();
    const { seen, mobile } = looks([{ error: 'tailscale is Starting' }, { error: 'tailscale is Starting' }, {}]);
    watchServed(mobile, () => true, 1000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen).toHaveLength(3);
  });

  it('looks once when no device waits, and not again once stopped', async () => {
    vi.useFakeTimers();
    const none = looks([{ error: 'tailscale not found' }]);
    watchServed(none.mobile, () => false, 1000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(none.seen).toHaveLength(1);
    const stopped = looks([{ error: 'tailscale is Starting' }, { error: 'tailscale is Starting' }]);
    const stop = watchServed(stopped.mobile, () => true, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stopped.seen).toHaveLength(2);
  });
});

describe('serveByDefault', () => {
  afterEach(() => { vi.useRealTimers(); });

  const link = (looks: Partial<MobileStatus>[], on: Partial<MobileStatus> = {}) => {
    const seen: number[] = [];
    const sets: boolean[] = [];
    const done: MobileStatus[] = [];
    const answer = (o: Partial<MobileStatus>): MobileStatus => ({ serving: false, url: 'https://mac/', port: 443, logins: [], phones: [], ...o });
    const mobile = {
      get: () => { seen.push(Date.now()); return Promise.resolve(answer(looks[seen.length - 1] ?? {})); },
      set: (enabled: boolean) => { sets.push(enabled); return Promise.resolve(answer({ serving: true, ...on })); },
    };
    return { seen, sets, done, mobile, hear: (s: MobileStatus) => { done.push(s); } };
  };

  // at login tailscale may still be starting
  it('looks again while tailscale does not answer, saying so once, then turns the link on once', async () => {
    vi.useFakeTimers();
    const l = link([{ error: 'tailscale is Starting' }, { error: 'tailscale is Starting' }, {}]);
    serveByDefault(l.mobile, () => true, 1000, l.hear);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([l.seen.length, l.sets, l.done.map((s) => [s.serving, s.error])]).toEqual([3, [true], [[false, 'tailscale is Starting'], [true, undefined]]]);
  });

  it('leaves a link that serves as it is, saying so, and says why one did not come on', async () => {
    const served = link([{ serving: true }]);
    serveByDefault(served.mobile, () => true, 1000, served.hear);
    await vi.waitFor(() => expect(served.done).toHaveLength(1));
    const refused = link([{}], { serving: false, error: 'Tailscale on this Mac does not let Svall share this fleet' });
    serveByDefault(refused.mobile, () => true, 1000, refused.hear);
    await vi.waitFor(() => expect(refused.done).toHaveLength(1));
    expect([served.sets, served.done[0].serving, refused.done[0].error]).toEqual([[], true, 'Tailscale on this Mac does not let Svall share this fleet']);
  });

  it('turns nothing on once it is not wanted, or once stopped', async () => {
    vi.useFakeTimers();
    let wanted = true;
    const off = link([{ error: 'tailscale is Starting' }, {}]);
    serveByDefault(off.mobile, () => wanted, 1000, off.hear);
    await vi.advanceTimersByTimeAsync(0);
    wanted = false;
    await vi.advanceTimersByTimeAsync(10_000);
    const stopped = link([{ error: 'tailscale is Starting' }, {}]);
    serveByDefault(stopped.mobile, () => true, 1000, stopped.hear)();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([off.seen.length, off.sets, stopped.seen.length, stopped.sets]).toEqual([2, [], 1, []]);
  });
});

describe('ensureBundle', () => {
  afterEach(() => { delete process.env.SVALL_RELEASE_ROOT; });

  it('builds the page from the checkout when it is missing, and on request', async () => {
    const d = deps({ files: {} });
    expect((await ensureBundle(d)).missing).toBe(true);
    expect(d.calls.map((c) => c.cmd)).toEqual(['pnpm']);
    const there = deps({ files: { [mobileDist()]: 'built' } });
    expect(await ensureBundle(there)).toEqual({ dist: mobileDist(), missing: false });
    expect(there.calls).toEqual([]);
    await ensureBundle(there, { rebuild: true });
    expect(there.calls.map((c) => c.cmd)).toEqual(['pnpm']);
  });

  it('never reaches for pnpm on a release, and reports a page the release does not carry', async () => {
    process.env.SVALL_RELEASE_ROOT = '/opt/svall';
    const missing = deps({ files: {} });
    expect(await ensureBundle(missing, { rebuild: true })).toEqual({ dist: '/opt/svall/web-mobile', missing: true });
    expect(missing.calls).toEqual([]);
    const shipped = deps({ files: { '/opt/svall/web-mobile': 'built' } });
    expect(await ensureBundle(shipped, { rebuild: true })).toEqual({ dist: '/opt/svall/web-mobile', missing: false });
    expect(shipped.calls).toEqual([]);
  });
});

describe('a worker\'s phone link', () => {
  afterEach(cleanHomes);

  const SUB = { endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' }, statuses: ['blocked' as const], login: 'me@example.com', addedAt: 1 };
  const ON = { on: true, logins: ['me@example.com'], origin: 'https://mac.tailnet.ts.net:8443', vapid: { publicKey: 'pub', privateKey: 'priv' }, subscriptions: [SUB] };
  // another app serves the worker's default port, as on a machine whose 443 is a site of its own
  const SITE = 'http://127.0.0.1:8787';
  const KEY = path.join(HOME, 'mobile-key');

  // a daemon on `port` of a worker whose key file holds `key`, which every on and off turns over, keeping each port it is served on
  function worker(o: { file: string; port?: string; key?: string; saved?: number[]; web?: Record<number, string> }) {
    const files = { [path.join(HOME, 'port')]: o.port ?? '47812', [KEY]: o.key ?? 'abcdef', [mobileDist()]: 'built' };
    const d = deps({ files, web: o.web ?? { [servePort('private')]: SITE } });
    const saved = o.saved ?? [];
    const turns = { n: 0 };
    const phone = new WorkerPhone({
      file: o.file, pass: 'p4ss', log: () => {},
      link: (logins) => mobileControl(d, {
        home: HOME, profile: 'private', logins, phones: new Phones(), pass: 'p4ss', kept: () => [], httpsPort: saved.at(-1),
        rotateKey: () => { files[KEY] = `key${++turns.n}`; }, savePort: (p) => saved.push(p) > 0,
      }),
    });
    return { d, files, phone, saved, turns };
  }

  it('serves on a free port beside the site on its default, keeps the key through each resync, and its pass across an off and an on', async () => {
    const file = path.join(makeHome(), 'phone.json');
    const { d, phone, saved, turns } = worker({ file });
    expect(await phone.set(ON)).toEqual({ url: 'https://mac.tailnet.ts.net:8443/', pass: 'p4ss' });
    expect(d.web).toEqual({ [servePort('private')]: SITE, 8443: 'http://127.0.0.1:47812/key1' });
    expect(saved).toEqual([8443]);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect([phone.logins(), phone.origins(), phone.vapid(), phone.list()]).toEqual([['me@example.com'], ['https://mac.tailnet.ts.net:8443'], ON.vapid, [SUB]]);
    expect(phone.served()).toBe('https://mac.tailnet.ts.net:8443/');

    expect(await phone.set({ ...ON, subscriptions: [] })).toEqual({ url: 'https://mac.tailnet.ts.net:8443/', pass: 'p4ss' });
    expect([turns.n, d.calls.filter((c) => c.args.includes('--bg')).length, phone.list()]).toEqual([1, 1, []]);

    expect(await phone.set({ on: false })).toEqual({});
    expect(d.web).toEqual({ [servePort('private')]: SITE });
    expect([turns.n, fs.existsSync(file), phone.on, phone.logins(), phone.served()]).toEqual([2, false, false, [], undefined]);

    expect(await phone.set(ON)).toEqual({ url: 'https://mac.tailnet.ts.net:8443/', pass: 'p4ss' });
    expect(d.web[8443]).toBe('http://127.0.0.1:47812/key3');
  });

  // On promotion the startup check and the move's explicit enable can reach the link in either order.
  it.each(['get', 'enable'])('reuses the worker fallback with the fleet pairing pass and a new daemon port on %s', async (first) => {
    const d = deps({ web: { 8443: SITE, 8446: 'http://127.0.0.1:47812/worker-key' } });
    const { studio } = await movedOut(({ studio }) => {
      fs.writeFileSync(studio.paths.mobileKey, 'worker-key');
      fs.writeFileSync(studio.paths.mobilePass, 'worker-pass');
    });
    const p = studio.paths;
    fs.writeFileSync(p.port, '51000');
    const link = mobileControl({ ...d, read: realDeps().read }, {
      ...NONE, home: p.home, profile: 'work', httpsPort: 8446, logins: () => ON.logins, phones: new Phones(),
      pass: fs.readFileSync(p.mobilePass, 'utf8'), rotateKey: () => fs.writeFileSync(p.mobileKey, 'fresh-key'),
    });
    const status = first === 'get' ? await link.get() : await link.set(true);
    expect(status).toMatchObject({ serving: true, pair: 'https://mac.tailnet.ts.net:8446/#the-pass' });
    const key = first === 'get' ? 'worker-key' : 'fresh-key';
    expect(d.web).toEqual({ 8443: SITE, 8446: `http://127.0.0.1:51000/${key}` });
  });

  it('comes back on its port under the same key after its daemon restarts elsewhere, and a resync then turns nothing over', async () => {
    const file = path.join(makeHome(), 'phone.json');
    const before = worker({ file });
    await before.phone.set(ON);
    const after = worker({ file, port: '51000', key: 'key1', saved: before.saved, web: before.d.web });
    expect(after.phone.on).toBe(true);
    const stop = after.phone.watch(10_000);
    await vi.waitFor(() => expect(after.phone.served()).toBe('https://mac.tailnet.ts.net:8443/'));
    stop();
    expect(after.d.web[8443]).toBe('http://127.0.0.1:51000/key1');
    expect(await after.phone.set(ON)).toEqual({ url: 'https://mac.tailnet.ts.net:8443/', pass: 'p4ss' });
    expect(after.turns.n).toBe(0);
  });

  it('watches a link first turned on while its daemon runs, so a look tailscale fails is tried again', async () => {
    const file = path.join(makeHome(), 'phone.json');
    const { d, phone } = worker({ file, saved: [8443], web: { [servePort('private')]: SITE, 8443: 'http://127.0.0.1:47000/abcdef' } });
    const stop = phone.watch(50);
    expect(d.calls).toEqual([]);
    const run = d.run;
    d.run = () => Promise.reject(new Error('tailscaled is wedged'));
    expect(await phone.set(ON)).toEqual({ error: 'This Mac has no Tailscale', fix: 'Install it from tailscale.com/download and sign in', unseen: true });
    d.run = run;
    await vi.waitFor(() => expect(phone.served()).toBe('https://mac.tailnet.ts.net:8443/'));
    expect(d.web[8443]).toBe(TARGET);
    stop();
  });

  it('looks at nothing while its home has not turned it on, and says why tailscale would not serve', async () => {
    const file = path.join(makeHome(), 'phone.json');
    const { d, phone } = worker({ file });
    phone.watch(10_000)();
    expect(await phone.set({ on: false })).toEqual({});
    expect(d.calls).toEqual([]);
    const run = d.run;
    d.run = (cmd, args, cwd) => (args.includes('--bg') ? Promise.reject(new Error('Access denied: serve config denied')) : run(cmd, args, cwd));
    expect(await phone.set(ON)).toEqual({
      error: 'Tailscale on this Mac does not let Svall share this fleet', fix: 'Run once on this Mac: sudo tailscale set --operator=$USER', run: 'sudo tailscale set --operator=$USER',
      raw: 'Access denied: serve config denied',
    });
    await expect(phone.set({ on: true })).rejects.toThrow(/logins/);
  });
});

describe('restartLine', () => {
  it('names the service manager of the platform the daemon runs on', () => {
    expect(restartLine('private', 'linux')).toBe('systemctl --user restart svall-svalld@private.service');
    expect(restartLine('private', 'darwin')).toBe(`launchctl kickstart -k gui/$(id -u)/${profileLabel('private')}`);
  });
});
