import type { Page } from '@playwright/test';
import { WebSocketServer } from 'ws';
import { emptyState, PROTOCOL_VERSION } from '@svall/protocol';
import { expect, nativeShell, receive, sent, test } from './fixtures.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { SETTINGS_KEY } from '../src/store/index.js';

const ME = '11111111-1111-4111-8111-111111111111';
const STUDIO = '22222222-2222-4222-8222-222222222222';
const VAULT = '33333333-3333-4333-8333-333333333333';

// a daemon that greets a token and answers each method by `answer`, or with nothing to say
async function daemon(answer: (method: string) => unknown) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  wss.on('connection', (ws) => ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as { id?: number; method?: string; token?: string };
    if (msg.token !== undefined) { ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } })); return; }
    ws.send(JSON.stringify({ id: msg.id, result: answer(msg.method!) ?? {} }));
  }));
  return {
    port: (wss.address() as { port: number }).port,
    event: (event: string, data: unknown) => { for (const ws of wss.clients) ws.send(JSON.stringify({ event, data })); },
    close: async () => { for (const ws of wss.clients) ws.terminate(); await new Promise((r) => wss.close(r)); },
  };
}

test('a far home on an older release than this Mac is named in a banner with both releases, and marked with Upgrade on its Machines row', async ({ page }) => {
  // the fleet as the home holds it: this Mac and a worker on this Mac's release, the home's own release in its answer; no
  // platform, so no machine asks for its limits
  const state = { ...emptyState(), scribeAsk: undefined, placingAsk: undefined, machines: {
    [ME]: { name: 'mac', reachable: true, since: 0, release: 'v1.8.0' }, [VAULT]: { name: 'vault', reachable: true, since: 0, release: 'v1.8.0' },
  } };
  const home = await daemon((m) => (m === 'state.get' ? state : m === 'machines.list' ? { machines: [
    { id: STUDIO, name: 'studio', role: 'home', reachable: true, release: 'v1.5.0', robots: 0 },
    { id: ME, name: 'mac', role: 'worker', dialsIn: true, reachable: true, release: 'v1.8.0', robots: 0 },
    { id: VAULT, name: 'vault', role: 'worker', reachable: true, release: 'v1.8.0', robots: 0 },
  ] } : undefined));
  const local = await daemon((m) => (m === 'fleet.home' ? { machine: STUDIO, name: 'studio', mine: false, me: ME }
    : m === 'home.connection' ? { machine: STUDIO, name: 'studio', state: 'connected', ssh: 'linus@studio', controlSocket: '/tmp/m', port: home.port, token: 't', release: 'v1.5.0' }
    : m === 'system.info' ? { release: 'v1.8.0' } : m === 'state.get' ? state : undefined));
  try {
    await nativeShell(page, { port: local.port, token: 't', info: { type: 'shell.info', home: '/tmp/fleet-x', log: [], op: false } });
    await page.addInitScript(({ key, value }) => {
      try { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); } catch { /* seeded where there is a store */ }
    }, { key: SETTINGS_KEY, value: JSON.stringify(DEFAULT_SETTINGS) });
    await page.goto(`/?port=${local.port}&token=t&view=board`);
    // its Upgrade waits for this Mac's list, which names the way to studio
    await expect(page.getByTestId('release-banner')).toHaveText('studio runs an older Svall than this Mac. v1.5.0 there, v1.8.0 here.');
    await receive(page, { type: 'host.machines', machines: [{ name: 'studio', id: STUDIO, ssh: 'linus@studio', platform: 'linux-x64' }] });
    await expect(page.getByTestId('release-banner')).toHaveText('studio runs an older Svall than this Mac. v1.5.0 there, v1.8.0 here.Upgrade studio');
    await expect(page.getByTestId('release-banner')).toHaveCount(1);

    await page.getByTestId('settings-open').click();
    await page.getByTestId('settings-tab-machines').click();
    await receive(page, { type: 'host.machines', machines: [{ name: 'studio', id: STUDIO, ssh: 'linus@studio', platform: 'linux-x64' }] });
    const row = page.getByTestId('machine-studio');
    await expect(row.locator('.machine-dot')).toHaveAttribute('aria-label', 'needs an upgrade');
    await expect(row.locator('.machine-said')).toHaveText("needs an upgrade to v1.8.0, this Mac's release");
    await expect(page.getByTestId('machine-vault').locator('.machine-dot')).toHaveAttribute('aria-label', 'reachable');
    await row.getByTestId('machine-upgrade-now').click();
    expect((await sent(page)).filter((m) => m.type === 'host.start')).toEqual([{ type: 'host.start', op: 'upgrade', args: { name: STUDIO } }]);
  } finally {
    await home.close();
    await local.close();
  }
});

// this Mac as a worker that connects out to a Linux home behind it, the one machine behind, as the home's list and this Mac's give them
async function dialedHome(rows: { name: string; id: string; ssh?: string; platform: string }[], fleetHome = '/tmp/.svall') {
  const state = { ...emptyState(), scribeAsk: undefined, placingAsk: undefined, machines: { [ME]: { name: 'mac', reachable: true, since: 0, release: 'v1.9.0' } } };
  const home = await daemon((m) => (m === 'state.get' ? state : m === 'machines.list' ? { machines: [
    { id: VAULT, name: 'vault', role: 'home', reachable: true, release: 'v1.8.0', robots: 22 },
    { id: ME, name: 'mac', role: 'worker', dialsIn: true, reachable: true, release: 'v1.9.0', robots: 2 },
  ] } : undefined));
  const local = await daemon((m) => (m === 'fleet.home' ? { machine: VAULT, name: 'vault3', mine: false, me: ME }
    : m === 'home.connection' ? { machine: VAULT, name: 'vault3', state: 'connected', ssh: '100.64.0.3', controlSocket: '/tmp/m', port: home.port, token: 't', release: 'v1.8.0' }
    : m === 'system.info' ? { release: 'v1.9.0' } : m === 'state.get' ? state : undefined));
  return {
    open: async (page: Page) => {
      await nativeShell(page, { port: local.port, token: 't', info: { type: 'shell.info', home: fleetHome, log: [], op: false } });
      await page.addInitScript(({ key, value }) => {
        try { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); } catch { /* seeded where there is a store */ }
      }, { key: SETTINGS_KEY, value: JSON.stringify(DEFAULT_SETTINGS) });
      await page.goto(`/?port=${local.port}&token=t&view=board`);
      await receive(page, { type: 'host.machines', machines: rows });
    },
    machines: async (page: Page) => {
      await page.getByTestId('settings-open').click();
      await page.getByTestId('settings-tab-machines').click();
      await receive(page, { type: 'host.machines', machines: rows });
    },
    close: async () => { await home.close(); await local.close(); },
  };
}

test('a home this Mac connects out to, the one machine behind it, has Upgrade in the banner and on its row, by the route the home is dialed at', async ({ page }) => {
  // `svall host list` gives the home this fleet dials by the route its worker.json holds
  const w = await dialedHome([{ name: 'mac', id: ME, platform: 'darwin-arm64' }, { name: 'vault3', id: VAULT, ssh: '100.64.0.3', platform: 'linux' }]);
  try {
    await w.open(page);
    const banner = page.getByTestId('release-banner');
    await expect(banner).toHaveText('vault3 runs an older Svall than this Mac. v1.8.0 there, v1.9.0 here.Upgrade vault3');
    await expect(page.getByTestId('release-upgrade-all')).toHaveCount(0);

    await w.machines(page);
    const row = page.getByTestId('machine-vault3');
    await expect(row.locator('.machine-said')).toHaveText("needs an upgrade to v1.9.0, this Mac's release");
    await expect(page.getByTestId('machines-upgrade-all')).toHaveCount(0);
    await row.getByTestId('machine-upgrade-now').click();
    // by the home's id, as this Mac's list may give its name to another machine
    expect((await sent(page)).filter((m) => m.type === 'host.start')).toEqual([{ type: 'host.start', op: 'upgrade', args: { name: VAULT } }]);
  } finally {
    await w.close();
  }
});

test('a home this Mac has no ssh route to says how to upgrade it, by its id and in this fleet, in the banner and on its row', async ({ page }) => {
  const w = await dialedHome([{ name: 'mac', id: ME, platform: 'darwin-arm64' }], '/tmp/.svall-work');
  const how = `run svall -p work host upgrade ${VAULT} on a Mac with an ssh route to it, with -p naming this fleet there`;
  try {
    await w.open(page);
    await expect(page.getByTestId('release-detail')).toHaveText(`v1.8.0 there, v1.9.0 here. This Mac has no ssh route to vault3, so ${how}.`);
    await expect(page.getByTestId('release-upgrade')).toHaveCount(0);

    await w.machines(page);
    const row = page.getByTestId('machine-vault');
    await expect(row.locator('.machine-said')).toHaveText(`needs an upgrade to v1.9.0, this Mac's release; this Mac has no ssh route to it, so ${how}`);
    await expect(row.getByTestId('machine-upgrade-now')).toHaveCount(0);
  } finally {
    await w.close();
  }
});

const BOX = '44444444-4444-4444-8444-444444444444';
const ROWS = { type: 'host.machines' as const, machines: [{ name: 'vault', id: VAULT, ssh: 'linus@vault', platform: 'linux-x64' }, { name: 'box', id: BOX, ssh: 'linus@box', platform: 'linux-x64' }] };

// this Mac as the home of two workers behind it, so each worker's release reaches the window as a patch of the fleet
async function macHome() {
  const state = { ...emptyState(), scribeAsk: undefined, placingAsk: undefined, machines: {
    [VAULT]: { name: 'vault', reachable: true, since: 0, release: 'v1.7.0' }, [BOX]: { name: 'box', reachable: true, since: 0, release: 'v1.6.0' },
  } };
  const home = await daemon((m) => (m === 'state.get' ? state : m === 'fleet.home' ? { machine: ME, name: 'mac', mine: true, me: ME } : m === 'system.info' ? { release: 'v1.8.0' } : undefined));
  const answers = (id: string, release: string) => {
    (state.machines as Record<string, { release: string }>)[id].release = release;
    home.event('state.patch', { ops: [{ op: 'replace', path: `/machines/${id}/release`, value: release }] });
  };
  return { ...home, answers };
}

async function openOn(page: Page, port: number): Promise<void> {
  await nativeShell(page, { port, token: 't', info: { type: 'shell.info', home: '/tmp/fleet-x', log: [], op: false } });
  await page.addInitScript(({ key, value }) => {
    try { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); } catch { /* seeded where there is a store */ }
  }, { key: SETTINGS_KEY, value: JSON.stringify(DEFAULT_SETTINGS) });
  await page.goto(`/?port=${port}&token=t&view=board`);
  await receive(page, ROWS);
}

const starts = async (page: Page) => (await sent(page)).filter((m) => m.type === 'host.start').map((m) => (m as { args: { name: string } }).args.name);
const probe = (page: Page, status: 'ok' | 'warn', detail: string) => receive(page, { type: 'host.step', op: 'upgrade', event: { step: 'probe', status, detail } });

test('Upgrade all asks first, saying robots keep running, upgrades each worker once the one before answers, and stops at one that does not go through', async ({ page }) => {
  const home = await macHome();
  try {
    await openOn(page, home.port);
    await page.getByTestId('release-upgrade-all').click();
    await expect(page.getByTestId('fleet-upgrade-order')).toHaveText("vault and box get this Mac's release, one at a time. Robots keep running through each upgrade.");
    expect(await starts(page)).toEqual([]);
    await page.getByTestId('fleet-upgrade-go').click();
    await expect(page.getByTestId('fleet-upgrade')).toHaveCount(0);
    await expect.poll(() => starts(page)).toEqual([VAULT]);
    await expect(page.getByTestId('fleet-upgrade-banner')).toHaveText('Upgrading the fleet to v1.8.0. vault, 1 of 2.');

    await probe(page, 'ok', 'answers');
    await receive(page, { type: 'host.done', op: 'upgrade', code: 0 });
    await expect(page.getByTestId('fleet-upgrade-said')).toHaveText('vault is upgraded; waiting for it to answer on v1.8.0 before box.');
    expect(await starts(page)).toEqual([VAULT]);
    home.answers(VAULT, 'v1.8.0');
    await expect.poll(() => starts(page)).toEqual([VAULT, BOX]);
    await probe(page, 'warn', 'does not answer');
    await receive(page, { type: 'host.step', op: 'upgrade', event: { step: 'rollback', status: 'ok', detail: 'back on v1.6.0' } });
    await receive(page, { type: 'host.done', op: 'upgrade', code: 1 });
    await expect(page.getByTestId('fleet-upgrade-banner')).toHaveText("The fleet's upgrade stopped at box. Does not answer; back on v1.6.0. vault runs v1.8.0.Upgrade all…Dismiss");
    expect(await starts(page)).toEqual([VAULT, BOX]);
  } finally {
    await home.close();
  }
});

test('the last machine is waited on to answer: a reload meanwhile says the run was cut short there, and a run left alone ends once it answers', async ({ page }) => {
  const home = await macHome();
  try {
    await openOn(page, home.port);
    // vault is upgraded elsewhere while the ask is open: the chain then takes box alone, as the fleet now needs
    await page.getByTestId('release-upgrade-all').click();
    home.answers(VAULT, 'v1.8.0');
    await page.getByTestId('fleet-upgrade-go').click();
    await expect(page.getByTestId('fleet-upgrade-changed')).toHaveText('The fleet moved on while this was open; this is what it needs now.');
    await expect(page.getByTestId('fleet-upgrade-go')).toHaveText('Upgrade box');
    await page.getByTestId('fleet-upgrade-go').click();
    await expect.poll(() => starts(page)).toEqual([BOX]);
    await probe(page, 'ok', 'answers');
    await receive(page, { type: 'host.done', op: 'upgrade', code: 0 });
    await expect(page.getByTestId('fleet-upgrade-said')).toHaveText('box is upgraded; waiting for it to answer on v1.8.0.');

    await page.reload();
    await receive(page, ROWS);
    await expect(page.getByTestId('fleet-upgrade-banner')).toHaveText("The fleet's upgrade was cut short at box. The window running it closed or reloaded while waiting for box to answer on v1.8.0.Upgrade all…Dismiss");
    expect(await starts(page)).toEqual([]);

    await page.getByTestId('fleet-upgrade-again').click();
    await page.getByTestId('fleet-upgrade-go').click();
    await expect.poll(() => starts(page)).toEqual([BOX]);
    await probe(page, 'ok', 'answers');
    await receive(page, { type: 'host.done', op: 'upgrade', code: 0 });
    await expect(page.getByTestId('fleet-upgrade-said')).toHaveText('box is upgraded; waiting for it to answer on v1.8.0.');
    home.answers(BOX, 'v1.8.0');
    await expect(page.getByTestId('fleet-upgrade-banner')).toHaveCount(0);
    await expect(page.getByTestId('toast-text')).toHaveText('The fleet runs v1.8.0');
  } finally {
    await home.close();
  }
});

test('two windows of the fleet, both open before it starts, cannot both run its upgrade: the second shows the first one\'s', async ({ page }) => {
  const home = await macHome();
  const other = await page.context().newPage();
  try {
    await openOn(page, home.port);
    await openOn(other, home.port);
    await page.getByTestId('release-upgrade-all').click();
    await other.getByTestId('release-upgrade-all').click();
    await page.getByTestId('fleet-upgrade-go').click();
    await expect.poll(() => starts(page)).toEqual([VAULT]);
    await other.getByTestId('fleet-upgrade-go').click();
    await expect(other.getByTestId('fleet-upgrade-banner')).toHaveText('Another window is upgrading the fleet to v1.8.0. vault, 1 of 2.');
    expect(await starts(other)).toEqual([]);
    await expect(page.getByTestId('fleet-upgrade-banner')).toHaveText('Upgrading the fleet to v1.8.0. vault, 1 of 2.');
  } finally {
    await other.close();
    await home.close();
  }
});
