import fs from 'node:fs';
import { expect, test } from './fixtures.js';

test('drives the app with the Cmd chords', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('keys') });
  // the path tmux reports for the pane, which the poll writes over the one a robot was made with: /private/tmp on macOS
  const tmp = fs.realpathSync('/tmp');
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: tmp, name: 'ka' });
  await svall.open();
  await page.getByTestId(`sb-robot-${a.id}`).click();

  await page.keyboard.press('Meta+t');
  await page.getByTestId('new-robot-name').fill('kb');
  await page.getByTestId('new-robot-name').press('Enter');
  const surface = page.getByTestId('surface');
  const find = async () =>
    Object.values((await svall.api.call('state.get', {})).robots).find((c) => c.islandId === island.id && c.id !== a.id);
  await expect.poll(async () => (await find())?.id).toBeTruthy();
  const created = (await find())!;
  expect(created.cwd).toBe(tmp);
  // the new robot opens in the card over the board, and the view stays
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(surface).toHaveAttribute('data-robot', created.id);

  // Cmd+2 shows the browser beside the terminal and Cmd+1 puts it away again
  await page.keyboard.press('Meta+2');
  await expect(page.getByTestId('browser-area')).toBeVisible();
  await page.keyboard.press('Meta+1');
  await expect(page.getByTestId('browser-area')).toHaveCount(0);
  await expect(surface).toHaveAttribute('data-robot', created.id);

  // the side card edits the selection; Escape closes the card and keeps the selection
  await expect(page.getByTestId('side-card')).toBeVisible();
  await expect(page.getByTestId('side-name')).toHaveValue('kb');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('terminal-card')).toHaveCount(0);
  await expect(page.getByTestId('side-name')).toHaveValue('kb');

  await page.keyboard.press('Meta+m');
  await expect(page.getByTestId('map')).toBeVisible();
  const card = page.getByTestId('terminal-card');
  await expect(page.getByTestId(`token-${created.id}`)).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Meta+k');
  await expect(page.getByTestId(`token-${a.id}`)).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Meta+j');
  await expect(page.getByTestId(`token-${created.id}`)).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(card).toHaveAttribute('data-robot', created.id);

  await page.keyboard.press('Meta+w');
  await expect(card).toHaveCount(0);
  // closing the robot itself is confirmed: Enter deletes
  await page.keyboard.press('Meta+w');
  await expect(page.getByTestId('confirm-close')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('confirm-close')).toHaveCount(0);
  await expect(page.getByTestId(`token-${created.id}`)).toHaveCount(0);
  await expect(card).toHaveCount(0);
});

test('Cmd+W asks before deleting: Esc, Cancel and × keep the robot, Delete removes it', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('confirm') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'kc' });
  await svall.open('map');
  const token = page.getByTestId(`token-${c.id}`);
  const dialog = page.getByTestId('confirm-close');
  await token.click();

  await page.keyboard.press('Meta+w');
  await expect(dialog).toContainText('kc');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(token).toHaveAttribute('data-selected', 'true');

  await page.keyboard.press('Meta+w');
  await page.getByTestId('confirm-close-cancel').click();
  await expect(dialog).toHaveCount(0);
  await expect(token).toBeVisible();

  // Enter presses the × it reached, which keeps the robot too
  await page.keyboard.press('Meta+w');
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('confirm-close-close')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(token).toBeVisible();

  await page.keyboard.press('Meta+w');
  await page.getByTestId('confirm-close-delete').click();
  await expect(token).toHaveCount(0);
});

test('a second Cmd+W deletes like Enter', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('confirmw') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'kw' });
  await svall.open('map');
  const token = page.getByTestId(`token-${c.id}`);
  await token.click();

  await page.keyboard.press('Meta+w');
  await expect(page.getByTestId('confirm-close')).toBeVisible();
  await page.keyboard.press('Meta+w');
  await expect(page.getByTestId('confirm-close')).toHaveCount(0);
  await expect(token).toHaveCount(0);
});

test('Cmd+W on the board closes the card, then confirms with Enter and selects the next robot', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('confirmb') });
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'ba' });
  const b = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'bb' });
  await svall.open();
  await page.getByTestId(`kc-${a.id}`).dblclick();
  await expect(page.getByTestId('surface')).toHaveAttribute('data-robot', a.id);

  await page.keyboard.press('Meta+w');
  await expect(page.getByTestId('terminal-card')).toHaveCount(0);
  await page.keyboard.press('Meta+w');
  await expect(page.getByTestId('confirm-close')).toContainText('ba');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`kc-${a.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`kc-${b.id}`)).toHaveAttribute('data-selected', 'true');
});

test('Enter opens the selection after a button was pressed with the mouse', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('focus') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'kf' });
  await svall.open('map');

  await page.getByTestId(`token-${c.id}`).click();
  await expect(page.getByTestId(`token-${c.id}`)).toHaveAttribute('data-selected', 'true');
  // arrange survives its own press and moves no focus, so the button keeps it
  await page.getByTestId('home-arrange').click();

  await page.keyboard.press('Enter');
  await expect(page.getByTestId('terminal-card')).toHaveAttribute('data-robot', c.id);
});

test('Cmd+Shift+P finds a command by name and runs it, and Esc puts the palette away', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('palette') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'kp' });
  await svall.open('map');
  await page.getByTestId(`token-${c.id}`).click();

  await page.keyboard.press('Meta+Shift+P');
  await expect(page.getByTestId('palette-query')).toBeFocused();
  // the palette is modal: Tab and Shift+Tab keep the keys in its field, and the arrows still walk its list
  for (const key of ['Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await expect(page.getByTestId('palette-query')).toBeFocused();
  }
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('palette-row').nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.type('map or');
  await expect(page.getByTestId('palette-row')).toHaveText(['Map or board⌘M']);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('palette')).toHaveCount(0);
  await expect(page.getByTestId('board')).toBeVisible();

  await page.keyboard.press('Meta+Shift+P');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('palette')).toHaveCount(0);
  await expect(page.getByTestId(`kc-${c.id}`)).toHaveAttribute('data-selected', 'true');
});

test('Shift+F10 opens the menu of the card the keys are on, and its Move down steps the robot without a drag', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('menukeys') });
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'ma' });
  const b = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'mb' });
  await svall.open('board');
  await page.getByTestId(`kc-${a.id}`).click();
  await page.getByTestId(`kc-${a.id}`).focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByTestId('context-menu');
  await expect(menu).toBeVisible();
  await expect(menu).toBeFocused();
  await page.getByTestId('menu-step-on').click();
  await expect.poll(async () => Object.values((await svall.api.call('state.get', {})).robots).filter((r) => r.islandId === island.id)
    .sort((x, y) => x.cell.y - y.cell.y || x.cell.x - y.cell.x).map((r) => r.id)).toEqual([b.id, a.id]);
});
