import { expect, test } from './fixtures.js';

test('a narrow window lays the side card over the work under the bar and folds the islands to the rail, both back as it widens', async ({ page, svall }) => {
  test.setTimeout(120_000);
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
  test.setTimeout(120_000);
  const island = await svall.api.call('island.create', { name: svall.uniq('panes') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'pair' });
  await page.setViewportSize({ width: 1300, height: 800 });
  await svall.open('board');
  await page.getByTestId(`kc-${c.id}`).dblclick();
  const card = page.getByTestId('terminal-card');
  await expect(card).toHaveAttribute('data-size', 'half');
  // a head too narrow for the words shows the glyphs, and narrower still the pane's glyph and a menu, each with its name
  await expect(card.locator('.ptab-l').first()).toBeHidden();
  const narrowHead = await card.getByTestId('pane-left-kinds').isVisible();
  if (narrowHead) await expect(card.getByTestId('pane-left-kinds')).toHaveAccessibleName('Pane: Terminal');
  else await expect(card.getByTestId('pane-left-asks')).toHaveAccessibleName('Questions');
  await expect(card.locator('.tname')).toHaveText('pair');
  await card.getByTestId('pane-split').click();
  await expect(card).toHaveAttribute('data-size', 'full');
  // in a card that holds two panes the divider stops where the left one would get too narrow
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(card).toHaveAttribute('data-settled', 'true', { timeout: 15_000 });
  const divider = (await card.getByTestId('pane-divider').boundingBox())!;
  await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
  await page.mouse.down();
  await page.mouse.move(0, divider.y + 40, { steps: 8 });
  await page.mouse.up();
  expect((await card.getByTestId('pane-left').boundingBox())!.width).toBeGreaterThanOrEqual(319);
});

test('islands closed by hand in a narrow window stay closed as it widens, and after a reload', async ({ page, svall }) => {
  test.setTimeout(120_000);
  await svall.open('board');
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.setViewportSize({ width: 899, height: 700 });
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await page.getByTestId('sidebar-show').click();
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await page.getByTestId('sidebar-hide').click();
  await page.setViewportSize({ width: 900, height: 700 });
  await page.waitForTimeout(200);
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
});

test('a side card put away for a terminal card in a narrow window comes back as it widens, and Escape takes one card at a time', async ({ page, svall }) => {
  test.setTimeout(120_000);
  const island = await svall.api.call('island.create', { name: svall.uniq('stow') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'stowed' });
  await page.setViewportSize({ width: 1100, height: 800 });
  await svall.open('board');
  await page.getByTestId(`kc-${c.id}`).dblclick();
  const card = page.getByTestId('terminal-card'), side = page.getByTestId('side-card');
  await expect(card).toBeVisible();
  await expect(side).toBeVisible();
  await page.setViewportSize({ width: 1099, height: 800 });
  await expect(side).toHaveCount(0);
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(side).toBeVisible();

  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(side).toHaveCount(0);
  await page.getByTestId('side-show').click();
  await expect(side).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await expect(side).toHaveCount(0);
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});

test('a split keeps both panes readable as the window narrows, shows one when two cannot fit, and both again as it widens', async ({ page, svall }) => {
  test.setTimeout(240_000);
  const island = await svall.api.call('island.create', { name: svall.uniq('resize') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'resized' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await svall.open('board');
  await page.getByTestId(`kc-${c.id}`).dblclick();
  const card = page.getByTestId('terminal-card');
  await page.getByTestId('card-size').click();
  await card.getByTestId('pane-split').click();
  await card.getByTestId('pane-right-files').click();
  await expect(card).toHaveAttribute('data-settled', 'true', { timeout: 15_000 });
  const divider = (await card.getByTestId('pane-divider').boundingBox())!;
  await page.mouse.move(divider.x + divider.width / 2, divider.y + 200);
  await page.mouse.down();
  await page.mouse.move(0, divider.y + 200, { steps: 8 });
  await page.mouse.up();
  const width = (side: string) => card.evaluate((el, s) => el.querySelector(`[data-testid="pane-${s}"]`)?.getBoundingClientRect().width ?? 0, side);
  // every control of a pane's head is shown and lies inside the pane; what is not is named
  const inside = (side: string, ids: string[]) => expect.poll(() => card.evaluate((el, [s, want]) => {
    const pane = el.querySelector(`[data-testid="pane-${s}"]`)?.getBoundingClientRect();
    if (!pane) return 'no pane';
    return (want as string[]).filter((id) => {
      const b = el.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
      return !b || b.width === 0 || b.left < pane.left - 1 || b.right > pane.right + 1;
    }).join(',');
  }, [side, ids] as const), { timeout: 30_000 }).toBe('');

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect.poll(async () => Math.min(await width('left'), await width('right')), { timeout: 30_000 }).toBeGreaterThanOrEqual(319);
  await inside('left', ['pane-left-terminal', 'pane-left-asks', 'pane-left-close']);
  await inside('right', ['pane-right-files', 'pane-right-close', 'card-close']);

  // beside the islands at 900 the card cannot hold two: the pane last filled shows alone, its controls whole
  await page.setViewportSize({ width: 900, height: 900 });
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await expect(card.getByTestId('pane-left')).toHaveCount(0);
  await expect(card.getByTestId('pane-right-files')).toHaveAttribute('data-active', 'true');
  await inside('right', ['pane-right-files', 'pane-right-asks', 'pane-hidden-close', 'card-close']);
  // a small half card there shows the same pane with its tabs in a menu, and offers no split it could never hold
  await page.getByTestId('card-size').click();
  await expect(card).toHaveAttribute('data-size', 'half');
  // the card eases to its half size, and a press taken before it lands would fall on the board, which closes the card
  const gripAt = () => page.getByTestId('card-grip').evaluate((el) => { const r = el.getBoundingClientRect(); return `${r.x},${r.y},${r.width},${r.height}`; });
  await expect.poll(async () => { const a = await gripAt(); await page.waitForTimeout(300); return a === await gripAt(); }, { timeout: 30_000 }).toBe(true);
  const grip = (await page.getByTestId('card-grip').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x - 150, grip.y, { steps: 6 });
  await page.mouse.up();
  await expect(card.getByTestId('pane-right-kinds')).toBeVisible();
  await inside('right', ['pane-right-kinds', 'pane-hidden-close', 'card-close']);

  // with room again the split half card fills the window and both panes come back, each readable
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(card).toHaveAttribute('data-size', 'full', { timeout: 30_000 });
  await expect(card.getByTestId('pane-left')).toBeVisible();
  await expect(card.getByTestId('pane-right-files')).toHaveAttribute('data-active', 'true');
  await expect.poll(async () => Math.min(await width('left'), await width('right')), { timeout: 30_000 }).toBeGreaterThanOrEqual(319);
  await inside('left', ['pane-left-terminal', 'pane-left-asks', 'pane-left-close']);
});

test('the keys walk a long island menu to its last island, which stays in view, and pick it', async ({ page, svall }) => {
  test.setTimeout(120_000);
  const islands = [];
  for (let i = 0; i < 32; i++) islands.push(await svall.api.call('island.create', { name: svall.uniq(`isle ${String(i).padStart(2, '0')}`) }));
  await page.setViewportSize({ width: 1286, height: 800 });
  await svall.open('board');
  await page.getByTestId('board-island').focus();
  await page.keyboard.press('Enter');
  const menu = page.getByTestId('context-menu');
  await expect(menu).toBeVisible();
  // a menu measured for a window that then changes size goes, and opens again measured for the new one
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(menu).toHaveCount(0);
  await page.getByTestId('board-island').focus();
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  const items = await menu.getByRole('menuitemradio').count();
  for (let i = 0; i < items; i++) await page.keyboard.press('ArrowDown');
  const active = menu.locator('[data-active="true"]');
  await expect(active).toHaveCount(1);
  const box = (await active.boundingBox())!, menuBox = (await menu.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(700);
  expect(box.y + box.height).toBeLessThanOrEqual(menuBox.y + menuBox.height + 1);
  const last = (await active.textContent())!;
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('board-island')).toContainText(last.replace(/\d+$/, '').trim());
});

for (const split of [false, true]) {
  test(`the tabs that bring folded panels back are reached by the pointer over a full card${split ? ' split in two' : ''}`, async ({ page, svall }) => {
    test.setTimeout(240_000);
    const island = await svall.api.call('island.create', { name: svall.uniq('edge') });
    const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'edged' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await svall.open('board');
    await page.getByTestId(`kc-${c.id}`).dblclick();
    const card = page.getByTestId('terminal-card'), side = page.getByTestId('side-card');
    await page.getByTestId('card-size').click();
    await expect(card).toHaveAttribute('data-size', 'full');
    if (split) await card.getByTestId('pane-split').click();

    for (const w of [1099, 1000]) {
      await page.setViewportSize({ width: w, height: 900 });
      await expect(side).toHaveCount(0, { timeout: 15_000 });
      // a real click, which the card would take were it on top
      await page.getByTestId('side-show').click({ timeout: 15_000 });
      await expect(side).toBeVisible();
      await page.getByTestId('side-collapse').click();
    }
    for (const w of [899, 720]) {
      await page.setViewportSize({ width: w, height: 900 });
      await expect(page.getByTestId('sidebar')).toHaveCount(0, { timeout: 15_000 });
      await page.getByTestId('sidebar-show').click({ timeout: 15_000 });
      await expect(page.getByTestId('sidebar')).toBeVisible();
      await page.getByTestId('sidebar-hide').click();
      await page.setViewportSize({ width: 1100, height: 900 });
      await page.getByTestId('sidebar-show').click({ timeout: 15_000 });
    }
    await expect(card).toBeVisible();
  });
}

test('the dock rail keeps off the board\'s columns at any horizontal scroll', async ({ page, svall }) => {
  await svall.open('board');
  const cols = page.locator('.kb-cols');
  for (const width of [600, 800]) {
    await page.setViewportSize({ width, height: 600 });
    await expect(page.getByTestId('sidebar')).toHaveCount(0);
    expect(await cols.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    for (const by of [0, 125]) {
      await cols.evaluate((el, x) => { el.scrollLeft = x; }, by);
      const rail = (await page.locator('.use-tabs').boundingBox())!;
      expect((await cols.boundingBox())!.x).toBeGreaterThanOrEqual(rail.x + rail.width - 1);
      // beside the rail, at its height, a press lands on the board, and over it on the rail
      const at = { x: rail.x + rail.width + 4, y: rail.y + rail.height / 2 };
      expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.kb-cols'), at)).toBe(true);
      expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.use-tabs'), { x: rail.x + 20, y: at.y })).toBe(true);
    }
  }
});
