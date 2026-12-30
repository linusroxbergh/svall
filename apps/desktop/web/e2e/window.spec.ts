import { expect, test } from './fixtures.js';

test('a narrow window lays the side card over the work under the bar and folds the islands to the rail, both back as it widens', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('narrow') });
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a' });
  const b = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'b' });
  await svall.open('board');
  await page.getByTestId(`sb-robot-${a.id}`).click();
  const dock = page.getByTestId('side-dock'), side = page.getByTestId('side-card');
  await expect(dock).toHaveAttribute('data-over', 'false');

  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(dock).toHaveAttribute('data-over', 'true');
  const bar = (await page.locator('.kb-bar').boundingBox())!, card = (await side.boundingBox())!;
  // the board keeps the whole width beside the islands, and the card lies over its right edge under the bar
  expect(bar.x + bar.width).toBeGreaterThanOrEqual(999);
  expect(card.x + card.width).toBeGreaterThanOrEqual(999);
  expect(Math.abs(card.y - (bar.y + bar.height))).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('sidebar')).toBeVisible();

  await page.setViewportSize({ width: 850, height: 600 });
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-show')).toBeVisible();
  // the fold is the window's, not a choice to keep
  expect(await page.evaluate(() => localStorage.getItem('svall.sidebar.open'))).not.toBe('false');

  // Escape puts the card away, and the next robot picked brings it back
  await page.locator('body').click({ position: { x: 5, y: 590 } });
  await page.keyboard.press('Escape');
  await expect(side).toHaveCount(0);
  await page.getByTestId(`kc-${b.id}`).click();
  await expect(side).toBeVisible();
  // a terminal card opening sends it away, so the card's own controls stay in reach
  await page.getByTestId(`kc-${b.id}`).dblclick();
  await expect(page.getByTestId('terminal-card')).toBeVisible();
  await expect(side).toHaveCount(0);
  await page.getByTestId('card-close').click();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId('sidebar')).toBeVisible();
});

test('a split never leaves a pane narrower than it can be read: a half card too narrow grows, and the divider stops', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('panes') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'pair' });
  await page.setViewportSize({ width: 1100, height: 800 });
  await svall.open('board');
  await page.getByTestId(`kc-${c.id}`).dblclick();
  const card = page.getByTestId('terminal-card');
  await expect(card).toHaveAttribute('data-size', 'half');
  // tabs too many for the words show their glyphs, every one in view, and each still says its name
  await expect(card.locator('.ptab-l').first()).toBeHidden();
  await expect(card.getByTestId('pane-left-asks')).toHaveAccessibleName('Asks');
  await expect(card.locator('.tname')).toHaveText('pair');
  await card.getByTestId('pane-split').click();
  await expect(card).toHaveAttribute('data-size', 'full');
  // in a card that holds two panes the divider stops where the left one would get too narrow
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(card).toHaveAttribute('data-settled', 'true');
  const divider = (await card.getByTestId('pane-divider').boundingBox())!;
  await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
  await page.mouse.down();
  await page.mouse.move(0, divider.y + 40, { steps: 8 });
  await page.mouse.up();
  expect((await card.getByTestId('pane-left').boundingBox())!.width).toBeGreaterThanOrEqual(319);
});
