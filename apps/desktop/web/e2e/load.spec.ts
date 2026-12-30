import { FAKE_CLAUDE, expect, test } from './fixtures.js';

test('the load tab lists the robot, whose row deletes it, and Svall itself', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('load') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'busy', command: FAKE_CLAUDE });
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].agent?.kind).toBe('claude');
  await svall.open();

  const tab = page.getByTestId('load-tab');
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  await tab.click();
  const panel = page.getByTestId('load-panel');
  await expect(panel.getByTestId('load-app')).toBeVisible();
  await expect(panel.getByTestId(`load-row-${c.id}`)).toContainText('busy');
  // the fake agent runs under node, whose session svalld cannot resume
  await expect(panel.getByTestId(`load-sleep-${c.id}`)).toHaveCount(0);

  await panel.getByTestId(`load-delete-${c.id}`).click();
  await expect(page.getByTestId('confirm-close')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('confirm-close')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('Sleep and Delete each take the presses on their own side of the gap between them, inside the row\'s last column', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('loadhit') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'busy', command: FAKE_CLAUDE });
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].agent?.kind).toBe('claude');
  await svall.open();
  await page.getByTestId('load-tab').click();
  const del = page.getByTestId('load-panel').getByTestId(`load-delete-${c.id}`);
  await expect(del).toBeVisible();
  // the fake agent cannot be resumed, so a Sleep is put before Delete as the row draws one: the same classes, the same cell
  const cell = del.locator('..');
  await cell.evaluate((el) => {
    const sleep = el.lastElementChild!.cloneNode(true) as HTMLElement;
    sleep.className = 'ib xs load-ib';
    sleep.dataset.testid = 'load-sleep-stand-in';
    el.insertBefore(sleep, el.lastElementChild);
  });
  const [box, sleep, gone] = await cell.evaluate((el) => [el, ...el.children].map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
  const hit = (x: number, y: number) => page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('button')?.dataset.testid, [x, y]);
  const y = sleep.y + sleep.height / 2;
  expect(await hit(sleep.right + 0.5, y)).toBe('load-sleep-stand-in');
  expect(await hit(gone.left - 0.5, y)).toBe(`load-delete-${c.id}`);
  expect([sleep.left >= box.left, gone.right <= box.right, box.width <= 44]).toEqual([true, true, true]);
});
