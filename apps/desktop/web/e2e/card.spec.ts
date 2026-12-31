import { spacedCells } from '@svall/protocol';
import { expect, settle, settleMap, test, type Svall } from './fixtures.js';
import type { Page } from '@playwright/test';

// tokens.css --bar-h: the row a card keeps clear for the view switch
const BAR = 52;

// a patch can still move the camera after one settle, so the point is only trusted once two settled reads agree
async function figurePoint(page: Page, cell: { x: number; y: number }) {
  for (let last = ''; ;) {
    await settleMap(page);
    const p = await page.evaluate((c) => { const l = window.__map!.layout(), at = window.__map!.screenOf(c); return { x: at.x + l.scale * l.tile / 2, y: at.y + l.scale * l.tile / 2 }; }, cell);
    const box = (await page.getByTestId('map').boundingBox())!;
    const point = { x: box.x + p.x, y: box.y + p.y };
    if (JSON.stringify(point) === last) return point;
    last = JSON.stringify(point);
  }
}

const worldCellOf = async (svall: Svall, island: { position: { x: number; y: number } }, id: string) => {
  const cell = await svall.cellOf(id);
  return { x: island.position.x + cell.x, y: island.position.y + cell.y };
};

test('the first half card fills most of the map, a margin all round', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('first'), seed: 2, position: { x: 0, y: 80 } });
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a' });
  await svall.open('map', { firstRun: true });
  // figurePoint reads the map at 100%
  await page.keyboard.press('Meta+0');
  const pa = await figurePoint(page, await worldCellOf(svall, island, a.id));
  await page.mouse.dblclick(pa.x, pa.y);
  const card = page.getByTestId('terminal-card');
  await expect(card).toHaveAttribute('data-settled', 'true');
  await expect.poll(async () => {
    const map = (await page.getByTestId('map').boundingBox())!, half = (await card.boundingBox())!;
    // its top edge keeps clear of the view switch's row, and the margin below it is the one centring gives
    return [Math.round((half.width / map.width) * 100), Math.round(half.y - map.y) >= BAR + 8, Math.round(((map.y + map.height - half.y - half.height) / map.height) * 100)];
  }).toEqual([94, true, 4]);
});

test('opens, switches, resizes and closes the terminal card; Cmd+M round-trips to the board', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('card'), seed: 2, position: { x: 0, y: 80 } });
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a' });
  const b = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'b' });
  await svall.open('map');
  await expect(page.getByTestId(`token-${a.id}`)).toBeVisible();
  const cellA = await worldCellOf(svall, island, a.id);
  const pa = await figurePoint(page, cellA);
  await page.mouse.dblclick(pa.x, pa.y);
  const card = page.getByTestId('terminal-card');
  await expect(card).toHaveAttribute('data-robot', a.id);
  await expect(card).toHaveAttribute('data-size', 'half');
  // the header names the robot and nothing else about where it stands
  const header = card.locator('.phead');
  await expect(header.locator('.tname')).toHaveText('a');
  await expect(header).not.toContainText(island.name);
  await expect(header.locator('.tisl, .tbr')).toHaveCount(0);
  // the half card is centred across the map, and its top edge stays clear of the view switch's row, once its ease has ended
  const offCentre = async () => {
    const map = (await page.getByTestId('map').boundingBox())!, half = (await card.boundingBox())!;
    return Math.max(Math.abs(half.x + half.width / 2 - (map.x + map.width / 2)), Math.max(0, map.y + BAR + 8 - half.y));
  };
  await expect.poll(offCentre).toBeLessThanOrEqual(2);
  await expect(page.getByTestId('surface')).toHaveAttribute('data-robot', a.id);
  await expect(page.getByTestId('surface')).toContainText('terminal · a');

  await page.keyboard.press('Meta+j');
  await expect(card).toHaveAttribute('data-robot', b.id);
  await expect(card).toHaveAttribute('data-settled', 'true');
  await page.keyboard.press('Meta+Enter');
  await expect(card).toHaveAttribute('data-size', 'full');
  // the full card takes the map edge to edge under the row the view switch keeps
  await expect.poll(async () => {
    const map = (await page.getByTestId('map').boundingBox())!, full = (await card.boundingBox())!;
    return Math.max(Math.abs(full.x - map.x), Math.abs(full.y - map.y - BAR), Math.abs(full.width - map.width), Math.abs(full.height - map.height + BAR));
  }).toBeLessThanOrEqual(1);
  await page.getByTestId('view-board').click({ trial: true });
  await page.getByTestId('card-size').click();
  await expect(card).toHaveAttribute('data-size', 'half');
  await page.keyboard.press('Meta+w');
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[b.id]).toBeTruthy();

  await page.keyboard.press('Enter');
  await expect(card).toHaveAttribute('data-robot', b.id);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await page.getByTestId(`island-label-${island.id}`).click();
  await expect(page.getByTestId('side-island-card')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('side-island-card')).toBeHidden();

  const pa2 = await figurePoint(page, cellA);
  await page.mouse.click(pa2.x, pa2.y);
  await page.keyboard.press('Meta+m');
  await expect(page.getByTestId('board')).toBeVisible();
  // the selection goes along, and Enter opens its card over the board as over the map
  await expect(page.getByTestId(`kc-${a.id}`)).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(card).toHaveAttribute('data-robot', a.id);
  await page.keyboard.press('Meta+m');
  await expect(page.getByTestId('map')).toBeVisible();
  // and the card comes back to the map with it
  await expect(card).toHaveAttribute('data-robot', a.id);

  await page.keyboard.press('Meta+t');
  await page.getByTestId('new-robot-name').fill('c');
  await page.getByTestId('new-robot-name').press('Enter');
  await expect(card).not.toHaveAttribute('data-robot', a.id);
  const created = await page.getByTestId('terminal-card').getAttribute('data-robot');
  expect(created).not.toBe(a.id);
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[created!]?.islandId).toBe(island.id);
});

test('an open card follows the selection, from the sidebar and from the map', async ({ page, svall }) => {
  // a wide island keeps the left robot clear of the half card, which sits over the middle of the map
  const island = await svall.api.call('island.create', { name: svall.uniq('follow'), seed: 2, size: { w: 20, h: 3 }, position: { x: 0, y: 160 } });
  const cells = spacedCells(island.size, 3).sort((p, q) => p.x - q.x);
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a', cell: cells[0] });
  const b = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'b', cell: cells[cells.length - 1] });
  await svall.open('map');
  const card = page.getByTestId('terminal-card');
  await page.getByTestId(`sb-robot-${a.id}`).dblclick();
  await expect(card).toHaveAttribute('data-robot', a.id);

  await page.getByTestId(`sb-robot-${b.id}`).click();
  await expect(card).toHaveAttribute('data-robot', b.id);

  const pa = await figurePoint(page, await worldCellOf(svall, island, a.id));
  await settle(card);
  expect(pa.x).toBeLessThan((await card.boundingBox())!.x);
  await page.mouse.click(pa.x, pa.y);
  await expect(card).toHaveAttribute('data-robot', a.id);

  // with no card open a single click still only selects
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await page.getByTestId(`sb-robot-${b.id}`).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId(`token-${b.id}`)).toHaveAttribute('data-selected', 'true');
});

test('the half card keeps the size it was dragged to, for the next robot too', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('grip'), seed: 2, position: { x: 0, y: 80 } });
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a' });
  const b = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'b' });
  await svall.open('map');
  const pa = await figurePoint(page, await worldCellOf(svall, island, a.id));
  await page.mouse.dblclick(pa.x, pa.y);
  const card = page.getByTestId('terminal-card');
  await expect(card).toHaveAttribute('data-settled', 'true');
  // opening the card selected the robot, which opened the side card; close it so the map stops resizing
  await page.keyboard.press('Meta+i');
  await expect(page.getByTestId('side-card')).toBeHidden();
  await settleMap(page);
  await settle(card);
  const before = (await card.boundingBox())!;
  const grip = (await page.getByTestId('card-grip').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  // the card stays centred, so each edge moves half as far as the grip
  await page.mouse.move(grip.x + 80, grip.y + 60, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await card.boundingBox())!.width).toBeGreaterThan(before.width + 100);
  const grown = (await card.boundingBox())!;
  await page.keyboard.press('Meta+j');
  await expect(card).toHaveAttribute('data-robot', b.id);
  await expect.poll(async () => Math.round((await card.boundingBox())!.width)).toBe(Math.round(grown.width));
  await expect.poll(async () => Math.round((await card.boundingBox())!.height)).toBe(Math.round(grown.height));

  // the grip takes the arrows too: Left narrows the card and Up shortens it, as the pointer would
  const keyGrip = page.getByTestId('card-grip');
  await keyGrip.focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowUp');
  await expect.poll(async () => (await card.boundingBox())!.width).toBeLessThan(grown.width - 20);
  await expect.poll(async () => (await card.boundingBox())!.height).toBeLessThan(grown.height - 10);
  await expect(keyGrip).toHaveAttribute('aria-valuetext', /% of the map wide, \d+% tall$/);
});

test('a click selects and a double click opens, in the sidebar, on the map and on the board', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('reclick') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'again' });
  await svall.open('map');
  const card = page.getByTestId('terminal-card');

  // a second click on the selected robot still only selects
  await page.getByTestId(`sb-robot-${c.id}`).click();
  await expect(page.getByTestId('side-name')).toHaveValue('again');
  await page.getByTestId(`sb-robot-${c.id}`).click();
  await page.getByTestId(`token-${c.id}`).click();
  await expect(card).toHaveCount(0);

  await page.getByTestId(`sb-robot-${c.id}`).dblclick();
  await expect(card).toHaveAttribute('data-robot', c.id);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await page.getByTestId(`token-${c.id}`).dblclick();
  await expect(card).toHaveAttribute('data-robot', c.id);
  await page.keyboard.press('Escape');

  await svall.open('board');
  await page.getByTestId(`kc-${c.id}`).click();
  await page.getByTestId(`kc-${c.id}`).click();
  await expect(card).toHaveCount(0);
  await page.getByTestId(`kc-${c.id}`).dblclick();
  await expect(card).toHaveAttribute('data-robot', c.id);
});

test('a double click on a control inside a row or a card is the control\'s, and opens nothing', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('inner') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'inner' });
  await svall.open('map');
  const card = page.getByTestId('terminal-card');
  const row = page.getByTestId(`sb-robot-${c.id}`);

  // the star in the tree row, and in its Starred row once starred
  await row.hover();
  await page.getByTestId(`sb-robot-star-${c.id}`).dblclick();
  await expect(page.getByTestId(`sb-star-${c.id}`)).toBeVisible();
  await page.getByTestId(`sb-star-${c.id}`).hover();
  await page.getByTestId(`sb-star-toggle-${c.id}`).dblclick();
  // a word picked in the rename field
  await row.click({ button: 'right' });
  await page.getByTestId('menu-rename').click();
  await page.getByTestId('robot-name-input').dblclick();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  // the row's ⋯ opens its menu, and a double click on it opens no terminal
  await row.hover();
  await page.getByTestId(`sb-robot-more-${c.id}`).dblclick();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);

  await svall.open('board');
  await page.getByTestId(`kc-${c.id}`).hover();
  await page.getByTestId(`kc-more-${c.id}`).dblclick();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await page.getByTestId(`kc-${c.id}`).click({ button: 'right' });
  await page.getByTestId('menu-rename').click();
  await page.getByTestId(`kc-name-input-${c.id}`).dblclick();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});
