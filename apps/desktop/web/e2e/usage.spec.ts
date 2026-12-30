import { FAKE_CLAUDE, expect, test } from './fixtures.js';
import type { ToShell } from '../src/bridge.js';

test('the usage tab tells nothing until it is opened, then reads the plan limits', async ({ page, svall }) => {
  await svall.open();
  const tab = page.getByTestId('usage-tab');
  await expect(tab).toBeVisible();
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  // shut, the corner carries no reading of its own
  await expect(page.getByTestId('usage-panel')).toHaveCount(0);
  await expect(page.locator('.use')).not.toContainText('%');

  // a plan shows only while an agent runs on it
  await tab.click();
  await expect(page.getByTestId('usage-idle')).toHaveText('No agent is running.');
  await page.keyboard.press('Escape');
  const island = await svall.api.call('island.create', { name: svall.uniq('use') });
  const agent = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'agent', command: FAKE_CLAUDE });
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[agent.id].agent?.kind).toBe('claude');

  await tab.click();
  // the login the limits belong to sits small under the title
  await expect(page.getByTestId('usage-account')).toHaveText('linus@example.com');
  const rows = page.getByTestId('usage-windows').locator('.use-win');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Session');
  await expect(rows.nth(0)).toContainText('35%');
  await expect(rows.nth(1)).toContainText('Week');
  await expect(rows.nth(1)).toContainText('56%');
  await expect(rows.nth(2)).toContainText('Fable');
  await expect(rows.nth(2)).toContainText('52%');
  // each window spells its reset out as a day, date and clock time, then how long that is away
  await expect(rows.nth(1).locator('.use-reset'))
    .toHaveText(/^resets (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2} · in 4d 9h$/);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('usage-panel')).toHaveCount(0);

  await tab.click();
  await expect(page.getByTestId('usage-panel')).toBeVisible();
  await page.mouse.click(400, 400);
  await expect(page.getByTestId('usage-panel')).toHaveCount(0);
});

test('the panel takes a hole in the terminal rather than the whole of it', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('use') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a' });
  const { sent, receive } = await svall.nativeShell();
  await svall.open();
  await page.getByTestId(`kc-${c.id}`).dblclick();
  const mark = async () => (await sent()).length;
  const since = async (from: number) => (await sent()).slice(from).filter((m) => !('id' in m) || m.id === c.id).map((m) => m.type);
  const cutout = async () => {
    const all = await sent();
    return all.filter((m) => m.type === 'shell.cutout').at(-1) as Extract<ToShell, { type: 'shell.cutout' }> | undefined;
  };
  await expect.poll(async () => (await sent()).some((m) => m.type === 'term.show' && m.id === c.id)).toBe(true);
  // the panel grows as its readings land, and the hole follows it a frame later
  const panel = page.getByTestId('usage-panel');
  const holeFits = async (i: number) => {
    const box = (await panel.boundingBox())!, r = (await cutout())?.rects[i];
    return !!r && [r.x - box.x, r.y - box.y, r.width - box.width, r.height - box.height].every((d) => Math.abs(d) < 0.5);
  };

  const opened = await mark();
  const tab = page.getByTestId('usage-tab');
  await tab.click();
  await expect(panel).toBeVisible();
  // the shell draws the terminal above the page: the panel is on top of the rect the terminal gives up
  await expect.poll(async () => (await cutout())?.rects.length).toBe(1);
  await expect.poll(() => holeFits(0)).toBe(true);
  // the rest of the terminal stays where it was, and so does the browser tab beside it
  expect(await since(opened)).not.toContain('term.hide');
  // the keys leave the terminal, or the panel could not be answered at all
  expect(await since(opened)).toContain('term.focus');

  const escaped = await mark();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // the hole is handed back, and Esc is a close of its own: the keyboard goes with it
  await expect.poll(async () => (await cutout())?.rects).toEqual([]);
  expect(await since(escaped)).not.toContain('term.hide');
  expect(await since(escaped)).toContain('term.focus');

  await tab.click();
  await expect(panel).toBeVisible();
  // a field of the side card's that the panel does not reach over
  const note = page.getByTestId('side-card').getByTestId('side-note');
  const clicked = await mark();
  await note.click();
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => (await cutout())?.rects).toEqual([]);
  // the click that closed the panel is also the one that chose where the keys go
  expect(await since(clicked)).not.toContain('term.focus');
  await expect(note).toBeFocused();

  // a press that landed on a surface never reaches the page; the shell answers for it
  await tab.click();
  await expect(panel).toBeVisible();
  const touched = await mark();
  await receive({ type: 'shell.pressedAway' });
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => (await cutout())?.rects).toEqual([]);
  expect(await since(touched)).not.toContain('term.focus');

  // a browser tab is drawn above the page the same way, and is left standing the same way
  await receive({ type: 'key', chord: 'cmd+l' });
  await expect(page.getByTestId('browser-surface')).toBeVisible();
  const paned = await mark();
  await tab.click();
  await expect(panel).toBeVisible();
  await expect.poll(async () => (await cutout())?.rects.length).toBe(1);
  expect((await sent()).slice(paned).map((m) => m.type)).not.toContain('browser.hide');

  await page.keyboard.press('Escape');
  await page.getByTestId('sidebar-hide').click();
  // With the sidebar folded away, the compact rail itself needs a hole in a native surface, as does the tab that brings the sidebar back
  const holeOf = async (box: { x: number; y: number; width: number; height: number }) => (await cutout())?.rects.find((r) =>
    [r.x - box.x, r.y - box.y, r.width - box.width, r.height - box.height].every((d) => Math.abs(d) < 1));
  const rail = (await page.getByTestId('utility-dock').boundingBox())!;
  const lip = (await page.getByTestId('sidebar-show').boundingBox())!;
  await expect.poll(async () => (await cutout())?.rects.length).toBe(2);
  expect(await holeOf(rail)).toBeTruthy();
  expect(await holeOf(lip)).toBeTruthy();

  // the panel beside the rail takes a hole of its own, and the terminal above the rail stays
  await tab.click();
  await expect(panel).toBeVisible();
  await expect.poll(async () => (await cutout())?.rects.length).toBe(3);
  await expect.poll(async () => !!(await holeOf((await panel.boundingBox())!))).toBe(true);
  expect(await holeOf(rail)).toBeTruthy();
});
