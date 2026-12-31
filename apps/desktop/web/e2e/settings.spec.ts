import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures.js';

test('the settings open from the sidebar, zoom the page and are remembered', async ({ page, svall }) => {
  await svall.open();
  await expect(page.getByTestId('new-island')).toHaveCount(0);
  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('settings')).toBeVisible();

  await page.getByTestId('zoom-in').click();
  await expect(page.getByTestId('zoom-level')).toHaveText('110%');
  // no shell in a browser: CSS carries the zoom
  await expect.poll(() => page.evaluate(() => document.documentElement.style.zoom)).toBe('1.1');
  await page.keyboard.press('Meta+-');
  await page.keyboard.press('Meta+-');
  await expect(page.getByTestId('zoom-level')).toHaveText('90%');
  await page.keyboard.press('Meta+0');
  await expect(page.getByTestId('zoom-level')).toHaveText('100%');

  await page.getByTestId('set-cardOpacity').fill('0.5');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings')).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId('board')).toBeVisible();
  await page.keyboard.press('Meta+,');
  await expect(page.getByTestId('set-cardOpacity')).toHaveValue('0.5');
});

test('each control keeps its explanation behind the mark until it is hovered', async ({ page, svall }) => {
  await svall.open();
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-tab-fleet').click();

  const tip = page.locator('#set-tip-dormancy');
  await expect(tip).toBeHidden();
  await page.getByTestId('set-info-dormancy').hover();
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('Frees memory');
  const panel = (await page.getByTestId('settings').boundingBox())!;
  const box = (await tip.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(panel.y);
  expect(box.y + box.height).toBeLessThanOrEqual(panel.y + panel.height);
  // the tip stays up while the pointer crosses into it, so a link inside is reachable
  await tip.hover();
  await expect(tip).toBeVisible();

  await page.getByTestId('dormancy-level').hover();
  await expect(tip).toBeHidden();
});

test('the tip waits before it closes, so the pointer can reach it from the mark', async ({ page, svall }) => {
  await svall.open();
  await page.getByTestId('settings-open').click();

  const tip = page.locator('#set-tip-zoom');
  const mark = page.getByTestId('set-info-zoom');
  await mark.hover();
  await expect(tip).toBeVisible();
  // the gap between the mark and the tip belongs to neither, so the crossing goes through it
  const box = (await mark.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 3);
  await tip.hover();
  await expect(tip).toBeVisible();

  // parked outside both, it closes
  await page.getByTestId('zoom-level').hover();
  await expect(tip).toBeHidden();
});

test('a tip too tall for the room left to it is capped, not spilled', async ({ page, svall }) => {
  await page.setViewportSize({ width: 1280, height: 200 });
  await svall.open();
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-tab-phone').click();

  const tip = page.locator('#set-tip-phone');
  await page.getByTestId('set-info-phone').hover();
  await expect(tip).toBeVisible();
  const panel = (await page.getByTestId('settings').boundingBox())!;
  const box = (await tip.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(panel.y);
  expect(box.y + box.height).toBeLessThanOrEqual(panel.y + panel.height);
});

test('the usage meter can leave the dock, and stays gone across a reload', async ({ page, svall }) => {
  await svall.open();
  await expect(page.getByTestId('usage-tab')).toBeVisible();
  await page.getByTestId('usage-tab').click();
  await expect(page.getByTestId('usage-panel')).toBeVisible();

  await page.getByTestId('settings-open').click();
  const meter = page.getByTestId('set-usage-tab');
  await expect(meter).toHaveAttribute('aria-checked', 'true');
  await meter.click();
  // the panel goes with its dock button; Phone still answers for this machine's tailnet
  await expect(page.getByTestId('usage-tab')).toHaveCount(0);
  await expect(page.getByTestId('usage-panel')).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(page.getByTestId('usage-tab')).toHaveCount(0);
});

test('the scribe switches on and off for the whole fleet', async ({ page, svall }) => {
  await svall.open();
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-tab-fleet').click();
  const scribe = page.getByTestId('set-scribe');
  await expect(scribe).toHaveAttribute('aria-checked', 'false');
  await scribe.click();
  await expect(scribe).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => (await svall.api.call('state.get', {})).scribeOff).toBeUndefined();
  await scribe.click();
  await expect(scribe).toHaveAttribute('aria-checked', 'false');
  await expect.poll(async () => (await svall.api.call('state.get', {})).scribeOff).toBe(true);
});

test('board placing sits under the scribe, and needs it', async ({ page, svall }) => {
  await svall.open();
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-tab-fleet').click();
  const row = page.getByTestId('set-placing-row');
  await expect(page.locator('.row:has([data-testid="set-scribe"]) + .row')).toHaveAttribute('data-testid', 'set-placing-row');
  await expect(row).toHaveAttribute('data-dim', 'true');
  await expect(row.locator('b')).toHaveText('needs the scribe');
  await expect(page.getByTestId('set-placing')).toHaveCount(0);

  await page.getByTestId('set-scribe').click();
  await expect(row).toHaveAttribute('data-dim', 'false');
  const placing = page.getByTestId('set-placing');
  await expect(placing).toHaveAttribute('aria-checked', 'false');
  await placing.click();
  await expect(placing).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => (await svall.api.call('state.get', {})).placingOff).toBeUndefined();
  await placing.click();
  await expect(placing).toHaveAttribute('aria-checked', 'false');
  await expect.poll(async () => (await svall.api.call('state.get', {})).placingOff).toBe(true);
});

test('a new fleet asks once before the scribe runs, and the settings show its last failure', async ({ page, svall }) => {
  await svall.stopDaemon();
  const file = path.join(svall.home, 'state.json');
  const { scribeOff: _off, ...state } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...state, scribeAsk: true, scribeError: { message: 'claude -p failed: Not logged in', at: Date.now() } }));
  await svall.startDaemon();
  await svall.open();
  const ask = page.getByTestId('scribe-ask');
  await expect(ask).toBeVisible();
  await ask.getByTestId('scribe-ask-on').click();
  await expect(ask).toHaveCount(0);
  await expect.poll(async () => { const s = await svall.api.call('state.get', {}); return [s.scribeAsk, s.scribeOff]; }).toEqual([undefined, undefined]);
  await page.reload();
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(page.getByTestId('scribe-ask')).toHaveCount(0);
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-tab-fleet').click();
  await expect(page.getByTestId('set-scribe')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('set-scribe-error')).toContainText('Not logged in');
});

test('the sheet keeps inside a small window at the largest page zoom', async ({ page, svall }) => {
  await page.setViewportSize({ width: 900, height: 560 });
  await svall.open();
  await page.evaluate(() => document.documentElement.style.setProperty('zoom', '1.5'));
  await page.getByTestId('settings-open').click();
  const win = page.getByTestId('settings');
  await expect.poll(() => win.evaluate((el) => el.getAnimations().length)).toBe(0);
  const box = (await win.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(900);
  expect(box.y + box.height).toBeLessThanOrEqual(560);
});

test('the settings sheet veils an open terminal on every pane but the one whose sliders set its opacity', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('veil') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'veiled' });
  const { sent } = await svall.nativeShell();
  await svall.open();
  await page.getByTestId(`kc-${c.id}`).dblclick();
  const last = async () => (await sent()).filter((m) => (m.type === 'term.show' || m.type === 'term.hide') && m.id === c.id).at(-1)?.type;
  await expect.poll(last).toBe('term.show');
  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('settings-tab-machine')).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(300);
  expect(await last()).toBe('term.show');
  await page.getByTestId('settings-tab-browser').click();
  await expect.poll(last).toBe('term.hide');
  await page.getByTestId('settings-tab-machine').click();
  await expect.poll(last).toBe('term.show');
  await page.getByTestId('settings-tab-keyboard').click();
  await expect.poll(last).toBe('term.hide');
  await page.getByTestId('settings-close').click();
  await expect.poll(last).toBe('term.show');
});

test('the shell is told the opacity, the zoom and which config to open', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('set') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a' });
  const { sent, receive } = await svall.nativeShell();
  await svall.open();
  const chord = (key: string) => receive({ type: 'key', chord: key });
  const shown = async () => (await sent()).filter((m) => m.type === 'term.show' && m.id === c.id).at(-1) as { opacity?: number } | undefined;
  // the full card wears the full opacity
  await page.getByTestId(`kc-${c.id}`).dblclick();
  await page.getByTestId('card-size').click();
  await expect.poll(shown).toBeTruthy();

  await chord('cmd+,');
  await expect(page.getByTestId('settings')).toBeVisible();
  // the terminals give up the window's rect, so it is seen and pressed over them; it scales in, so it is measured settled
  await expect.poll(() => page.getByTestId('settings').evaluate((el) => el.getAnimations().length)).toBe(0);
  const win = (await page.getByTestId('settings').boundingBox())!;
  await expect.poll(async () => (await sent()).filter((m) => m.type === 'shell.cutout').at(-1))
    .toMatchObject({ rects: expect.arrayContaining([expect.objectContaining({ width: win.width, height: win.height })]) });
  await page.getByTestId('set-fullOpacity').fill('0.8');
  await expect.poll(async () => (await shown())?.opacity).toBe(0.8);

  await chord('cmd+=');
  await expect.poll(async () => (await sent()).filter((m) => m.type === 'zoom').at(-1)).toEqual({ type: 'zoom', factor: 1.1, fontDelta: 1.5 });

  await page.getByTestId('settings-ghostty').click();
  expect(await page.locator('#set-tip-fleet-config').textContent()).not.toMatch(/[Pp]ort/);
  await page.getByTestId('settings-fleet').click();
  expect((await sent()).filter((m) => m.type === 'openConfig')).toEqual([{ type: 'openConfig', which: 'ghostty' }, { type: 'openConfig', which: 'fleet' }]);

  await page.getByTestId('settings-tab-browser').click();
  await page.getByTestId('settings-cookies').click();
  expect((await sent()).at(-1)).toEqual({ type: 'browser.importCookies' });

  // the switch waits for a shell that has found the 1Password CLI, and the pane grows its fill button with it
  await expect(page.getByTestId('set-1password')).toBeDisabled();
  await receive({ type: 'shell.info', home: '/tmp/fleet-x', log: [], op: true });
  await page.getByTestId('set-1password').click();
  await expect(page.getByTestId('set-1password')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('settings-close').click();
  await chord('cmd+b');
  // the pane opens on the start page; with that tab closed the button has nothing to fill
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].browser?.tabs.length).toBe(1);
  const start = (await svall.api.call('state.get', {})).robots[c.id].browser!.tabs[0];
  await expect(page.getByTestId('browser-fill')).toBeEnabled();
  await page.getByTestId(`btab-close-${start.id}`).click();
  await expect(page.getByTestId('browser-empty')).toBeVisible();
  await expect(page.getByTestId('browser-fill')).toBeDisabled();
  // with a tab under it the button asks the shell to fill that tab
  await chord('cmd+l');
  await page.getByTestId('browser-address').fill('example.com');
  await page.getByTestId('browser-address').press('Enter');
  await expect(page.getByTestId('browser-surface')).toBeVisible();
  const tab = (await svall.api.call('state.get', {})).robots[c.id].browser!.active;
  await page.getByTestId('browser-fill').click();
  expect((await sent()).at(-1)).toEqual({ type: 'browser.fill', tab });
});

test('the first launch on a machine leaves the settings closed, at their defaults, and so does the next', async ({ page, svall }) => {
  await svall.open('board', { firstRun: true });
  await expect(page.getByTestId('settings')).toHaveCount(0);
  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('zoom-level')).toHaveText('90%');
  await page.getByTestId('settings-close').click();

  await page.reload();
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(page.getByTestId('settings')).toHaveCount(0);
});

test('a press beside the settings sheet puts it away, and the app behind takes the next one', async ({ page, svall }) => {
  await svall.open('map');
  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('settings')).toBeVisible();
  // the sheet is modal: the sidebar under its scrim takes no press while it stands
  await page.getByTestId('settings-sheet').click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId('settings')).toHaveCount(0);
  await page.getByTestId('sidebar-new-island').click();
  await page.getByTestId('new-island-create').click();
  await expect(page.getByTestId('side-island-card')).toBeVisible();
});

test('the keyboard rows take a new chord, ask before a taken one, clear and put back', async ({ page, svall }) => {
  await svall.open();
  await page.getByTestId('side-show').click();
  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('key-toggleSideCard')).toHaveCount(0);
  await page.getByTestId('settings-tab-keyboard').click();

  const side = page.getByTestId('key-toggleSideCard');
  await expect(side).toHaveText('⌘I');
  await side.click();
  await expect(side).toHaveText('press a key');
  await page.keyboard.press('Meta+y');
  await expect(side).toHaveText('⌘Y');

  // the side card must not have flipped shut under the rebind
  await expect(page.getByTestId('side-collapse')).toBeVisible();
  await page.getByTestId('key-reset-toggleSideCard').click();
  await expect(side).toHaveText('⌘I');

  // a chord another row answers names it and waits
  await side.click();
  await page.keyboard.press('Meta+m');
  await expect(page.getByTestId('key-ask-toggleSideCard')).toContainText('⌘M is taken by Map or board');
  await page.getByTestId('key-take-toggleSideCard').click();
  await expect(side).toHaveText('⌘M');
  await expect(page.getByTestId('key-toggleView')).toHaveText('—');

  await page.getByTestId('key-clear-toggleSideCard').click();
  await expect(side).toHaveText('—');

  // Escape answers the row that is waiting before it closes the settings
  await side.click();
  await expect(side).toHaveText('press a key');
  await page.keyboard.press('Escape');
  await expect(side).toHaveText('—');
  await expect(page.getByTestId('settings')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings')).toHaveCount(0);
});

test('the fleet is renamed from the settings, and a name that will not do is never sent', async ({ page, svall }) => {
  await svall.open();
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-tab-fleet').click();
  const field = page.getByTestId('set-fleet-name');
  await field.fill('Big Base');
  await field.press('Enter');
  await expect(page.getByTestId('set-fleet-name-error')).toContainText('lowercase');
  const name = svall.uniq('crew');
  await field.fill(name);
  await field.press('Enter');
  await expect.poll(async () => (await svall.api.call('state.get', {})).name).toBe(name);
  await expect(page.getByTestId('set-fleet-name-error')).toHaveCount(0);
  expect(JSON.parse(fs.readFileSync(path.join(svall.home, 'fleet.json'), 'utf8')).name).toBe(name);
  // the specs after this one know the fleet by its directory
  await svall.api.call('fleet.rename', { name: path.basename(svall.home) });
});

test('closing the settings while a row waits for a key leaves the other chords working', async ({ page, svall }) => {
  await svall.open();
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-tab-keyboard').click();
  await page.getByTestId('key-quit').click();
  await expect(page.getByTestId('key-quit')).toHaveText('press a key');

  await page.getByTestId('settings-close').click();
  await expect(page.getByTestId('settings')).toHaveCount(0);
  await page.keyboard.press('Meta+m');
  await expect(page.getByTestId('map')).toBeVisible();
});

test('the sheet stands at one size in the middle of the window with no grip, and every pane lines up with the nav and the ×', async ({ page, svall }) => {
  await svall.open();
  await page.getByTestId('settings-open').click();
  const win = page.getByTestId('settings');
  await expect.poll(() => win.evaluate((el) => el.getAnimations().length)).toBe(0);
  const box = (await win.boundingBox())!;
  expect(box).toMatchObject({ width: 760, height: 600 });
  const view = page.viewportSize()!;
  expect(Math.abs(box.x + box.width / 2 - view.width / 2)).toBeLessThan(1);
  expect(Math.abs(box.y + box.height / 2 - view.height / 2)).toBeLessThan(1);
  await expect(page.getByTestId('settings-grip')).toHaveCount(0);

  // a text's baseline: a zero-height box set on it, in a wrapper that lays out as the text did
  const lines = () => page.evaluate(() => {
    const baseline = (el: Element) => {
      const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent!.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }).nextNode()!;
      const wrap = document.createElement('span');
      t.parentNode!.insertBefore(wrap, t);
      wrap.appendChild(t);
      const probe = wrap.appendChild(document.createElement('span'));
      probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      const y = probe.getBoundingClientRect().top;
      wrap.replaceWith(t);
      return y;
    };
    const side = document.querySelector('.set-win .side')!;
    const right = side.getBoundingClientRect().left + side.clientWidth - parseFloat(getComputedStyle(side).paddingRight);
    return {
      nav: baseline(document.querySelector('.set-nav [role="tab"]')!), kicker: baseline(document.querySelector('.set-win .side :is(.set-group > .kicker, .key-scope)')!),
      x: document.querySelector('.set-win > .modal-head .side-x svg path')!.getBoundingClientRect().right, right,
      rows: [...new Set([...document.querySelectorAll('.set-win .side .row')].map((r) => r.getBoundingClientRect().height))],
    };
  });
  for (const tab of await page.getByRole('tab').all()) {
    await tab.click();
    const m = await lines();
    expect(Math.abs(m.kicker - m.nav), `${await tab.textContent()} ${m.kicker - m.nav}`).toBeLessThan(0.5);
    expect(m.right - m.x).toBeGreaterThanOrEqual(0);
    expect(m.right - m.x).toBeLessThan(1.5);
    expect(m.rows.every((h) => h === 30), `${await tab.textContent()} rows ${m.rows}`).toBe(true);
  }
});

test('the panes are tabs the arrows move through', async ({ page, svall }) => {
  await svall.open();
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-tab-machine').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('settings-tab-browser')).toBeFocused();
  await expect(page.getByTestId('settings-tab-browser')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'set-tab-browser');
  await page.keyboard.press('End');
  await expect(page.getByRole('tab').last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('settings-tab-machine')).toBeFocused();
  await expect(page.getByTestId('settings-tab-machine')).toHaveAttribute('aria-selected', 'true');
});
