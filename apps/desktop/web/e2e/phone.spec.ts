import type { Page } from '@playwright/test';
import { WebSocketServer } from 'ws';
import { emptyState, PROTOCOL_VERSION, type AppShow, type MachineId, type MobileStatus, type PhoneSession, type SpendSnapshot } from '@svall/protocol';
import { expect, test } from './fixtures.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { SETTINGS_KEY } from '../src/store/index.js';
import { fleet } from '../test/fixtures.js';

const SERVING: MobileStatus = { serving: true, url: 'https://mac.tailnet.ts.net:8443/', port: 8443, logins: [], phones: [] };
const NONE = { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, unpriced: [] };
const SPEND: SpendSnapshot = { today: NONE, week: NONE, priced: true };
// a time as the page says one, in the page's own locale
const hhmm = (page: Page, ms: number) => page.evaluate((t) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }), ms);

// the phone link needs a tailnet, which no test machine is promised, so the daemon behind these is a stand-in
async function fakeDaemon() {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((r) => wss.once('listening', r));
  const state = { ...emptyState(), scribeAsk: undefined, placingAsk: undefined };
  const fake = {
    port: (wss.address() as { port: number }).port,
    status: SERVING,
    tell: (phones: PhoneSession[]) => {
      for (const ws of wss.clients) ws.send(JSON.stringify({ event: 'mobile.phones', data: { phones } }));
    },
    show: (data: AppShow) => { for (const ws of wss.clients) ws.send(JSON.stringify({ event: 'app.show', data })); },
    close: async () => { for (const ws of wss.clients) ws.terminate(); await new Promise((r) => wss.close(r)); },
  };
  wss.on('connection', (ws) => ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as { id?: number; method?: string; token?: string };
    if (msg.token !== undefined) { ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } })); return; }
    const me = '11111111-1111-4111-8111-111111111111';
    const result = msg.method === 'state.get' ? state : msg.method === 'fleet.home' ? { machine: me, name: 'mac', mine: true, me }
      : msg.method === 'spend.get' ? SPEND : msg.method?.startsWith('mobile.') ? fake.status : {};
    ws.send(JSON.stringify({ id: msg.id, result }));
  }));
  return fake;
}

async function open(page: Page, port: number): Promise<void> {
  await page.addInitScript(({ key, value }) => {
    try { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); } catch { /* seeded where there is a store */ }
  }, { key: SETTINGS_KEY, value: JSON.stringify(DEFAULT_SETTINGS) });
  await page.goto(`/?port=${port}&token=t&view=board`);
  await expect(page.getByTestId('board')).toBeVisible();
}

test('the phone panel says who is on the page, and hears them arrive and leave', async ({ page }) => {
  const fake = await fakeDaemon();
  try {
    await open(page, fake.port);
    // each footer control centers its glyph and puts a readable label beneath it
    for (const id of ['mobile-tab', 'usage-tab']) {
      const tab = (await page.getByTestId(id).boundingBox())!;
      const glyph = (await page.getByTestId(id).locator('svg').boundingBox())!;
      const label = (await page.getByTestId(id).locator('.use-tab-label').boundingBox())!;
      expect(Math.abs(glyph.x + glyph.width / 2 - (tab.x + tab.width / 2))).toBeLessThanOrEqual(0.5);
      expect(glyph.y + glyph.height).toBeLessThan(label.y);
      expect(label.y + label.height).toBeLessThanOrEqual(tab.y + tab.height);
    }
    await page.getByTestId('mobile-tab').click();
    const here = page.getByTestId('mobile-here');
    await expect(here).toHaveText('nobody has this open');
    await expect(here).not.toHaveAttribute('data-live', /.*/);

    const since = Date.now() - 3_600_000;
    fake.tell([{ login: 'me@example.com', since }]);
    await expect(here).toHaveText(`me@example.com connected since ${await hhmm(page, since)}`);
    await expect(here).toHaveAttribute('data-live', 'true');

    fake.tell([]);
    await expect(here).toHaveText('nobody has this open');
  } finally {
    await fake.close();
  }
});

test('a redacted phone panel shows the QR it was handed, and bars for the link and logins, until it closes', async ({ page }) => {
  const fake = await fakeDaemon();
  const [fleetQr, standIn] = ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB'];
  try {
    fake.status = { ...SERVING, qr: fleetQr, logins: ['me@example.com'] };
    await open(page, fake.port);
    fake.show({ panel: 'phone', redact: { qr: standIn } });
    await expect(page.locator('.mob-qr')).toHaveAttribute('src', standIn);
    await expect(page.getByTestId('mobile-url').locator('.mob-mask')).toHaveCount(2);
    await expect(page.getByTestId('mobile-body')).not.toContainText(SERVING.url);
    await expect(page.getByTestId('mobile-body')).not.toContainText('me@example.com');

    fake.show({ panel: 'none' });
    await page.getByTestId('mobile-tab').click();
    await expect(page.locator('.mob-qr')).toHaveAttribute('src', fleetQr);
    await expect(page.getByTestId('mobile-url')).toHaveText(SERVING.url);
    await expect(page.getByTestId('mobile-body')).toContainText('Only me@example.com can connect');
  } finally {
    await fake.close();
  }
});

test('the tab stands while the fleet is not served, and the switch in it turns the link on', async ({ page }) => {
  const fake = await fakeDaemon();
  try {
    fake.status = { serving: false, url: '', port: 8443, logins: [], phones: [] };
    await open(page, fake.port);
    const tab = page.getByTestId('mobile-tab');
    await expect(tab).toHaveAttribute('data-off', 'true');
    await tab.click();
    await expect(page.getByTestId('mobile-switch')).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('mobile-url')).toHaveCount(0);

    fake.status = SERVING;
    await page.getByTestId('mobile-switch').click();
    await expect(page.getByTestId('mobile-url')).toHaveText(SERVING.url);
    await expect(tab).not.toHaveAttribute('data-off', /.*/);
  } finally {
    await fake.close();
  }
});

test('a long address stays on one line, whole on the pointer, and the panel lists the steps to the Home Screen icon', async ({ page }) => {
  const fake = await fakeDaemon();
  try {
    const url = 'https://linuss-macbook-pro.tail1a2b3c.ts.net:8461/';
    fake.status = { ...SERVING, url };
    await open(page, fake.port);
    await page.getByTestId('mobile-tab').click();
    const link = page.getByTestId('mobile-url');
    await expect(link).toHaveText(url);
    await expect(link).toHaveAttribute('data-tip', `Copy ${url}`);
    // one line of 10.5px text and its padding; a second line would add another 12px or more
    expect((await link.boundingBox())!.height).toBeLessThan(32);
    await expect(page.getByTestId('mobile-steps').locator('li')).toHaveCount(3);
  } finally {
    await fake.close();
  }
});

test('a link that cannot start keeps Phone in the dock and its panel open, which says why in place of the off line', async ({ page }) => {
  const fake = await fakeDaemon();
  try {
    fake.status = { serving: false, url: '', port: 8443, logins: [], phones: [] };
    await open(page, fake.port);
    await page.getByTestId('mobile-tab').click();
    await expect(page.getByTestId('mobile-body')).toHaveText('Reach this fleet from your phone, over your tailnet only.');

    fake.status = { serving: false, url: '', port: 8443, logins: [], phones: [], error: 'Tailscale on mac does not let Svall share this fleet', fix: 'Run once on mac: sudo tailscale set --operator=$USER' };
    await page.getByTestId('mobile-switch').click();
    await expect(page.getByTestId('mobile-problem')).toContainText('Tailscale on mac does not let Svall share this fleet');
    await expect(page.getByTestId('mobile-problem')).toContainText('Run once on mac: sudo tailscale set --operator=$USER');
    await expect(page.getByTestId('mobile-body')).not.toContainText('Reach this fleet');
    // no toast over the panel that says it
    await expect(page.getByTestId('toast')).toHaveCount(0);
    await expect(page.getByTestId('mobile-panel')).toBeVisible();
    await expect(page.getByTestId('mobile-tab')).toHaveAttribute('aria-expanded', 'true');

    // a Mac whose tailnet is down has the tab too, and its panel says so as it opens
    fake.status = { serving: false, url: '', port: 8443, logins: [], phones: [], error: 'Tailscale is not running on mac' };
    await page.reload();
    await expect(page.getByTestId('board')).toBeVisible();
    await page.getByTestId('mobile-tab').click();
    await expect(page.getByTestId('mobile-problem')).toHaveText('Tailscale is not running on mac');
  } finally {
    await fake.close();
  }
});

test('the dock stays available when the sidebar is hidden and opens one utility at a time', async ({ page }) => {
  const fake = await fakeDaemon();
  try {
    await open(page, fake.port);
    const dock = page.getByTestId('utility-dock');
    const sidebar = (await page.getByTestId('sidebar').boundingBox())!;
    const footer = (await dock.boundingBox())!;
    expect(footer.x).toBe(0);
    expect(Math.abs(footer.width - sidebar.width)).toBeLessThanOrEqual(1);
    expect(footer.y + footer.height).toBeCloseTo(page.viewportSize()!.height, 0);

    await page.getByTestId('mobile-tab').click();
    const panel = (await page.getByTestId('mobile-panel').boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
    expect(panel.y + panel.height).toBeLessThanOrEqual(page.viewportSize()!.height);

    await page.getByTestId('sidebar-hide').click();
    await expect(dock).toHaveAttribute('data-collapsed', 'true');
    await expect(page.getByTestId('mobile-tab')).toBeVisible();
    await expect(page.getByTestId('settings-open')).toBeVisible();
    await page.getByTestId('mobile-tab').click();
    await expect(page.getByTestId('mobile-panel')).toBeVisible();
    await page.getByTestId('settings-open').click();
    await expect(page.getByTestId('mobile-panel')).toHaveCount(0);
    await expect(page.getByTestId('settings')).toBeVisible();
    // the settings sheet is modal, so the dock waits until it closes
    await page.getByTestId('settings-close').click();

    await page.setViewportSize({ width: 520, height: 620 });
    await page.getByTestId('usage-tab').click();
    const narrow = (await page.getByTestId('usage-panel').boundingBox())!;
    expect(narrow.x).toBeGreaterThanOrEqual(0);
    expect(narrow.x + narrow.width).toBeLessThanOrEqual(520);
    expect(narrow.y).toBeGreaterThanOrEqual(0);
  } finally {
    await fake.close();
  }
});

test('footer labels fit at the sidebar minimum width', async ({ page }) => {
  const fake = await fakeDaemon();
  const tabs = ['mobile-tab', 'usage-tab', 'load-tab', 'settings-open'];
  const widths = (id: string) => page.getByTestId(id).locator('.use-tab-label').evaluate((el) => ({ visible: el.clientWidth, text: el.scrollWidth }));
  try {
    await open(page, fake.port);
    for (const id of tabs) {
      const w = await widths(id);
      expect(w.visible).toBeGreaterThan(0);
      expect(w.text).toBeLessThanOrEqual(w.visible + 1);
    }
    const grip = (await page.getByTestId('side-drag-sidebar').boundingBox())!;
    const y = grip.y + grip.height / 4;
    await page.mouse.move(grip.x + grip.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(grip.x - 100, y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await page.getByTestId('sidebar').boundingBox())!.width).toBeLessThanOrEqual(181);

    // too narrow for four labels, the tabs show their glyphs alone rather than a clipped word
    for (const id of tabs) {
      const w = await widths(id);
      expect(w.text).toBeLessThanOrEqual(w.visible + 1);
    }
  } finally {
    await fake.close();
  }
});

test('the settings carry the same answer, and the panel calls out a checkout with no phone page', async ({ page }) => {
  const fake = await fakeDaemon();
  try {
    const since = Date.now();
    fake.status = { ...SERVING, phones: [{ login: 'me@example.com', since }] };
    await open(page, fake.port);
    await page.getByTestId('settings-open').click();
    await page.getByTestId('settings-tab-phone').click();
    await expect(page.getByTestId('set-mobile-here')).toHaveText(`me@example.com since ${await hhmm(page, since)}`);
    fake.tell([]);
    await expect(page.getByTestId('set-mobile-here')).toHaveText('nobody');

    fake.status = { ...SERVING, pageMissing: true };
    await page.getByTestId('settings-close').click();
    await page.getByTestId('mobile-tab').click();
    await expect(page.getByTestId('mobile-nopage')).toBeVisible();
  } finally {
    await fake.close();
  }
});

test('the phone page says over a placed robot\'s terminal that its worker is not reachable', async ({ page }) => {
  const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
  const f = fleet();
  f.machines = { [vault]: { name: 'linus-vault', reachable: false, since: Date.now() } };
  Object.assign(f.robots.c0, { name: 'ada', machine: vault });
  // the page's socket goes to the origin that served it, where Vite's own carries a token; this one is a stand-in for svalld
  // behind the proxy, which greets a phone unasked
  await page.routeWebSocket((url) => !url.searchParams.has('token'), (ws) => {
    ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } }));
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as { id: number; method: string };
      ws.send(JSON.stringify({ id: m.id, result: m.method === 'state.get' ? f : {} }));
    });
  });
  await page.goto('/mobile.html');
  await page.getByRole('button', { name: /^ada/ }).click();
  await expect(page.getByRole('status')).toHaveText('linus-vault is not reachable');
});

test('the waiting page answers a yes or no on its card, and a robot opened from it goes back to it', async ({ page }) => {
  const vault = '4b7a3c1e-2d5f-4e6a-9b8c-0f1e2d3c4b5a' as MachineId;
  const f = fleet();
  f.machines = { [vault]: { name: 'linus-vault', reachable: true, since: Date.now() } };
  const blocked = (extra: object) => ({ kind: 'claude' as const, sessionId: 's', transcriptPath: '/t', status: 'blocked' as const, lastActivityAt: 0, ...extra });
  Object.assign(f.robots.c0, { name: 'ada', machine: vault, agent: blocked({ prompt: 'Allow Bash?', askedTool: 'Bash', askedFor: 'pnpm test', promptId: 'p1' }) });
  Object.assign(f.robots.c1, { name: 'bob', agent: blocked({ prompt: 'Which auth flow?', askedTool: 'AskUserQuestion', promptId: 'q1' }) });
  const answers: unknown[] = [];
  await page.routeWebSocket((url) => !url.searchParams.has('token'), (ws) => {
    ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } }));
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as { id: number; method: string; params: unknown };
      if (m.method === 'robot.answer') answers.push(m.params);
      ws.send(JSON.stringify({ id: m.id, result: m.method === 'state.get' ? f : {} }));
    });
  });
  await page.goto('/mobile.html');
  await expect(page.getByTestId('phone-machine-c0')).toHaveText('On linus-vault');
  await expect(page.getByTestId('phone-machine-c1')).toHaveCount(0);
  await page.getByRole('button', { name: '2 need you' }).click();
  await expect(page).toHaveURL(/\/waiting$/);
  await page.getByRole('article', { name: 'ada' }).getByRole('button', { name: 'approve' }).click();
  await expect.poll(() => answers).toEqual([{ id: 'c0', answer: 'approve', promptId: 'p1' }]);

  await page.getByRole('article', { name: 'bob' }).getByRole('button', { name: /open/ }).click();
  await expect(page).toHaveURL(/\/robot\/c1$/);
  await page.getByRole('button', { name: 'Back to Needs you' }).click();
  await expect(page).toHaveURL(/\/waiting$/);
  await page.getByRole('button', { name: 'Back to fleet' }).click();
  await expect(page.getByRole('button', { name: '2 need you' })).toBeVisible();
});

for (const width of [320, 390]) {
  test(`at ${width} wide every key and Remove is a finger's target of its own, and More keys stays in reach`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    const f = fleet();
    Object.assign(f.robots.c0, { name: 'ada', context: [{ kind: 'url', ref: 'https://example.com/a', label: '', source: 'manual' }] });
    await page.routeWebSocket((url) => !url.searchParams.has('token'), (ws) => {
      ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } }));
      ws.onMessage((raw) => {
        const m = JSON.parse(String(raw)) as { id: number; method: string };
        ws.send(JSON.stringify({ id: m.id, result: m.method === 'state.get' ? f : {} }));
      });
    });
    await page.goto('/mobile.html');
    await page.getByRole('button', { name: /^ada/ }).click();
    // each target at least 44px, and a press just inside any edge of one that shows lands on it and no other
    const targets = (sel: string) => page.locator(sel).evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect();
      // a key scrolled out of the strip, or under More keys at its end, is checked once scrolled to
      const strip = el.closest('.keys')?.getBoundingClientRect() ?? r;
      const more = el.closest('.keys')?.querySelector('.more');
      const end = more && more !== el ? more.getBoundingClientRect().left : strip.right;
      const edges = r.left < strip.left || r.right > end ? [] : [[r.left + 1, r.top + r.height / 2], [r.right - 1, r.top + r.height / 2], [r.left + r.width / 2, r.top + 1], [r.left + r.width / 2, r.bottom - 1]];
      return { w: r.width, h: r.height, own: edges.every(([x, y]) => document.elementFromPoint(x, y)?.closest('button') === el), shown: edges.length > 0 };
    }));
    const keys = await targets('.keys button');
    expect(keys.length).toBe(9);
    for (const k of keys) { expect(k.w).toBeGreaterThanOrEqual(44); expect(k.h).toBeGreaterThanOrEqual(44); expect(k.own).toBe(true); }
    expect(keys.at(-1)!.shown).toBe(true);
    await page.locator('.keys').evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    const scrolled = await targets('.keys button');
    for (const k of scrolled) expect(k.own).toBe(true);
    expect(keys.every((k, i) => k.shown || scrolled[i].shown)).toBe(true);
    await page.getByRole('button', { name: 'More keys' }).click();
    await expect(page.getByRole('dialog', { name: 'Keys' })).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();

    await page.getByRole('button', { name: 'Details' }).click();
    const [remove] = await targets('.m-link button');
    expect(remove.w).toBeGreaterThanOrEqual(44);
    expect(remove.h).toBeGreaterThanOrEqual(44);
    expect(remove.own).toBe(true);
  });
}

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 700 } });

  test('a long press lays the terminal\'s text over it to select natively, until done', async ({ page }) => {
    const f = fleet();
    Object.assign(f.robots.c0, { name: 'ada' });
    const screen = Array.from({ length: 80 }, (_, i) => `line ${String(i + 1).padStart(2, '0')}`).join('\r\n');
    await page.routeWebSocket((url) => !url.searchParams.has('token'), (ws) => {
      ws.send(JSON.stringify({ id: 0, result: { ok: true, protocol: PROTOCOL_VERSION } }));
      ws.onMessage((raw) => {
        const m = JSON.parse(String(raw)) as { id: number; method: string };
        const result = m.method === 'state.get' ? f : m.method === 'term.open' ? { screen: Buffer.from(screen).toString('base64') } : {};
        ws.send(JSON.stringify({ id: m.id, result }));
      });
    });
    await page.goto('/mobile.html');
    await page.getByRole('button', { name: /^ada/ }).click();
    await expect(page.locator('.xterm-rows')).toContainText('line 80');
    // the fit settles over a few resizes, the terminal widening its host until the columns fit
    await expect.poll(() => page.locator('.screen').evaluate((el) => el.getBoundingClientRect().width)).toBe(390);

    const box = (await page.locator('.screen').boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.waitForTimeout(500);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    const frozen = page.getByTestId('phone-select');
    await expect(frozen).toContainText('line 01');
    await expect(frozen).toContainText('line 80');
    // in the terminal's own cells, scrolled to where it stood
    expect(await frozen.boundingBox()).toEqual(await page.locator('.xterm-screen').boundingBox());
    expect(await frozen.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0);

    await frozen.dblclick({ position: { x: 5, y: 5 } });
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('line');

    await page.getByRole('button', { name: 'done' }).click();
    await expect(frozen).toHaveCount(0);
  });
});
