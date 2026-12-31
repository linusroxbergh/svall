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
  return { port: (wss.address() as { port: number }).port, close: async () => { for (const ws of wss.clients) ws.terminate(); await new Promise((r) => wss.close(r)); } };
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
    expect((await sent(page)).filter((m) => m.type === 'host.start')).toEqual([{ type: 'host.start', op: 'upgrade', args: { name: 'studio' } }]);
  } finally {
    await home.close();
    await local.close();
  }
});

test('Upgrade all asks first, saying robots keep running, then upgrades the home and each worker in turn, and stops at one that does not go through', async ({ page }) => {
  const BOX = '44444444-4444-4444-8444-444444444444';
  const state = { ...emptyState(), scribeAsk: undefined, placingAsk: undefined, machines: {
    [ME]: { name: 'mac', reachable: true, since: 0, release: 'v1.8.0' }, [VAULT]: { name: 'vault', reachable: true, since: 0, release: 'v1.7.0' },
    [BOX]: { name: 'box', reachable: true, since: 0, release: 'v1.6.0' },
  } };
  const home = await daemon((m) => (m === 'state.get' ? state : undefined));
  const local = await daemon((m) => (m === 'fleet.home' ? { machine: STUDIO, name: 'studio', mine: false, me: ME }
    : m === 'home.connection' ? { machine: STUDIO, name: 'studio', state: 'connected', ssh: 'linus@studio', controlSocket: '/tmp/m', port: home.port, token: 't', release: 'v1.5.0' }
    : m === 'system.info' ? { release: 'v1.8.0' } : m === 'state.get' ? state : undefined));
  try {
    await nativeShell(page, { port: local.port, token: 't', info: { type: 'shell.info', home: '/tmp/fleet-x', log: [], op: false } });
    await page.addInitScript(({ key, value }) => {
      try { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); } catch { /* seeded where there is a store */ }
    }, { key: SETTINGS_KEY, value: JSON.stringify(DEFAULT_SETTINGS) });
    await page.goto(`/?port=${local.port}&token=t&view=board`);
    await receive(page, { type: 'host.machines', machines: [{ name: 'studio', id: STUDIO, ssh: 'linus@studio', platform: 'linux-x64' },
      { name: 'vault', id: VAULT, ssh: 'linus@vault', platform: 'linux-x64', far: true }, { name: 'box', id: BOX, ssh: 'linus@box', platform: 'linux-x64', far: true }] });
    const starts = async () => (await sent(page)).filter((m) => m.type === 'host.start').map((m) => (m as { args: { name: string } }).args.name);

    await page.getByTestId('release-upgrade-all').click();
    await expect(page.getByTestId('fleet-upgrade-order')).toHaveText("studio, vault, and box get this Mac's release, one at a time, studio first as its workers take its release. Robots keep running through each upgrade.");
    expect(await starts()).toEqual([]);
    await page.getByTestId('fleet-upgrade-go').click();
    await expect(page.getByTestId('fleet-upgrade')).toHaveCount(0);
    expect(await starts()).toEqual([STUDIO]);
    await expect(page.getByTestId('release-progress')).toHaveText('Upgrading the fleet: studio, 1 of 3.');

    await receive(page, { type: 'host.done', op: 'upgrade', code: 0 });
    await expect.poll(starts).toEqual([STUDIO, VAULT]);
    await receive(page, { type: 'host.step', op: 'upgrade', event: { step: 'probe', status: 'fail', detail: 'does not answer' } });
    await receive(page, { type: 'host.step', op: 'upgrade', event: { step: 'rollback', status: 'ok', detail: 'back on v1.7.0' } });
    await receive(page, { type: 'host.done', op: 'upgrade', code: 1 });
    await expect(page.getByTestId('release-progress')).toHaveText("The fleet's upgrade stopped at vault: does not answer. box stays as it was.");
    expect(await starts()).toEqual([STUDIO, VAULT]);
  } finally {
    await home.close();
    await local.close();
  }
});
