import { expect, test } from './fixtures.js';
import type { ToShell } from '../src/bridge.js';

test('a link asks where it should open, and opening it here puts it in the robot\'s browser', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('lnk') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'reader' });
  await svall.api.call('robot.update', { id: c.id, context: [{ kind: 'other', ref: 'https://example.com/docs', label: 'docs', source: 'manual' }] });
  await svall.open();
  await page.getByTestId(`kc-${c.id}`).click();

  // a folder has one place to go, so only a web link raises the prompt
  await expect(page.getByTestId('link-ask')).toHaveCount(0);
  await page.getByTestId('side-context').locator('a').first().click();
  const ask = page.getByTestId('link-ask');
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('example.com/docs');
  // beside the side card, level with the link, so it covers neither the list nor its Add field
  const box = (await ask.boundingBox())!, side = (await page.getByTestId('side-card').boundingBox())!;
  const link = (await page.getByTestId('side-context').locator('a').first().boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(side.x);
  expect(Math.round(box.y)).toBe(Math.round(link.y));

  // a click anywhere else puts it away without opening anything
  await page.mouse.click(5, 5);
  await expect(ask).toHaveCount(0);
  expect((await svall.api.call('state.get', {})).robots[c.id].browser).toBeUndefined();

  // opening it here shows the browser beside the terminal with the link as its tab
  await page.getByTestId('side-context').locator('a').first().click();
  await page.getByTestId('link-ask-here').click();
  await expect(page.getByTestId('link-ask')).toHaveCount(0);
  await expect(page.getByTestId('browser-area')).toBeVisible();
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].browser?.tabs.map((t) => t.url))
    .toEqual(['https://example.com/docs']);
});

test('a link followed in a terminal asks over the terminal, with the keys, and hands them back', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('lnk') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'reader' });
  const { sent, receive } = await svall.nativeShell();
  await svall.open('map');
  const token = page.getByTestId(`token-${c.id}`);
  await token.dblclick();
  const card = page.getByTestId('terminal-card');
  await expect(card).toHaveAttribute('data-settled', 'true');
  // the shell's hole shows the page, so the ask must be drawn above the card that stands under the terminal
  const at = (await card.getByTestId('surface').boundingBox())!;
  const mark = async () => (await sent()).length;
  const since = async (from: number) => (await sent()).slice(from);
  const cutout = async () => (await sent()).filter((m) => m.type === 'shell.cutout').at(-1) as Extract<ToShell, { type: 'shell.cutout' }> | undefined;
  const follow = (url: string) => receive({ type: 'term.openUrl', id: c.id, url, x: at.x + 40, y: at.y + 40 });
  const ask = page.getByTestId('link-ask');

  let from = await mark();
  await follow('https://example.com/a');
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('example.com/a');
  // it eases in from a smaller scale, so its box is measured once that has finished
  await ask.evaluate(async (el) => { await Promise.all(el.getAnimations().map((a) => a.finished)); });
  const box =(await ask.boundingBox())!, surface = (await card.getByTestId('surface').boundingBox())!;
  expect(box.x >= surface.x && box.y >= surface.y && box.x + box.width <= surface.x + surface.width && box.y + box.height <= surface.y + surface.height).toBe(true);
  // the terminal is drawn above the page, so the ask takes a hole in it where it stands, and the keys, or Esc would reach the agent
  await expect.poll(async () => (await cutout())?.rects.map((r) => [r.x, r.y, r.width, r.height].map(Math.round)))
    .toEqual([[box.x, box.y, box.width, box.height].map(Math.round)]);
  expect(await since(from)).toContainEqual({ type: 'term.focus' });
  from = await mark();
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect.poll(async () => (await cutout())?.rects).toEqual([]);
  expect(await since(from)).toContainEqual({ type: 'term.focus', id: c.id });

  // a press on the terminal never reaches the page; the shell answers for it
  await follow('https://example.com/b');
  await expect(ask).toBeVisible();
  await receive({ type: 'shell.pressedAway' });
  await expect(ask).toHaveCount(0);

  // its × does what Esc does
  await follow('https://example.com/x');
  await expect(ask).toBeVisible();
  from = await mark();
  await page.getByTestId('link-ask-close').click();
  await expect(ask).toHaveCount(0);
  expect(await since(from)).toContainEqual({ type: 'term.focus', id: c.id });

  await follow('https://example.com/c');
  from = await mark();
  await page.getByTestId('link-ask-outside').click();
  await expect(ask).toHaveCount(0);
  expect(await since(from)).toEqual(expect.arrayContaining([{ type: 'openUrl', url: 'https://example.com/c' }, { type: 'term.focus', id: c.id }]));
  expect((await svall.api.call('state.get', {})).robots[c.id].browser).toBeUndefined();

  await follow('https://example.com/d');
  await page.getByTestId('link-ask-here').click();
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].browser?.tabs.map((t) => t.url))
    .toContain('https://example.com/d');
});

test('a svall link followed in a terminal selects the robot or island it names', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('lnk') });
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'reader' });
  const b = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'writer' });
  const { receive } = await svall.nativeShell();
  await svall.open('map');
  const token = page.getByTestId(`token-${a.id}`);
  await token.dblclick();
  const card = page.getByTestId('terminal-card');
  await expect(card).toHaveAttribute('data-robot', a.id);
  const follow = (url: string) => receive({ type: 'term.openUrl', id: a.id, url, x: 0, y: 0 });

  await follow(`https://svall.dev/robot/${b.id}`);
  await expect(card).toHaveAttribute('data-robot', b.id);
  await follow(`svall://island/${island.id}`);
  await expect(page.getByTestId(`sb-island-${island.id}`)).toHaveAttribute('data-selected', 'true');
  await expect(page.getByTestId('link-ask')).toHaveCount(0);
});
