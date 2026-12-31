import { FAKE_CLAUDE, expect, setMapWidth, settle, settleMap, test } from './fixtures.js';
import type { Page } from '@playwright/test';
import { cardScale, labelScale } from '../src/map/layout.js';
import { figureOf } from '../src/portraits.js';
import type { MapDump } from '../src/map/types.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { SETTINGS_KEY } from '../src/store/index.js';
import { theme, tokenPx } from '../src/theme.js';

const layoutOf = (page: Page) => page.evaluate(() => window.__map!.layout());
const dump = (page: Page) => page.evaluate(() => window.__map!.dump());
// a machine keeps the link chips off its cards until its settings turn them on
const showLinks = (page: Page) => page.addInitScript(({ key, value }) => localStorage.setItem(key, value),
  { key: SETTINGS_KEY, value: JSON.stringify({ ...DEFAULT_SETTINGS, zoom: 1, cardLinks: true }) });

test('the settle wait holds until the map stops moving, however long that takes', async ({ page }) => {
  await page.setContent('<p>map</p>');
  // a stand-in camera that eases for 1500ms, several times one settle window
  await page.evaluate(() => {
    const start = performance.now();
    (window as unknown as { __map: { layout(): unknown } }).__map = { layout: () => ({ t: Math.min(1500, Math.floor(performance.now() - start)) }) };
  });
  await settleMap(page);
  expect(await page.evaluate(() => (window as unknown as { __map: { layout(): { t: number } } }).__map.layout().t)).toBe(1500);
});

// the fit centres the islands in the window, so the water to press is the strip above them
async function dragSea(page: Page, dx: number, dy: number) {
  const sea = (await page.locator('.map-sea').boundingBox())!;
  const cx = sea.x + sea.width / 2, cy = sea.y + 64;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx / 2, cy + dy / 2, { steps: 4 });
  await page.mouse.move(cx + dx, cy + dy, { steps: 4 });
  await page.mouse.up();
}

test('renders the fleet and follows agent status', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('map'), seed: 3 });
  const shell = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'plain' });
  const agent = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'agent', command: FAKE_CLAUDE });
  await svall.open('map');

  await expect(page.getByTestId(`island-label-${island.id}`)).toContainText(island.name);
  const svg = page.getByTestId(`island-${island.id}`);
  await expect(svg).toBeVisible();
  expect(await svg.locator('path').count()).toBeGreaterThanOrEqual(5);

  const shellTok = page.getByTestId(`token-${shell.id}`);
  await expect(shellTok).toHaveAttribute('data-status', 'shell');
  await expect(shellTok.locator('.stage')).toHaveAttribute('data-figure', String(figureOf(shell)));
  const shellCell = await svall.cellOf(shell.id);
  await expect.poll(async () => (await dump(page)).tokens.find((t) => t.id === shell.id)?.cell)
    .toEqual({ x: island.position.x + shellCell.x, y: island.position.y + shellCell.y });

  const agentTok = page.getByTestId(`token-${agent.id}`);
  await expect(agentTok).toHaveAttribute('data-status', 'idle', { timeout: 15_000 });

  await svall.api.call('robot.run', { id: agent.id, text: 'block', enter: true });
  await expect(agentTok).toHaveAttribute('data-status', 'blocked', { timeout: 15_000 });
  await expect(agentTok.locator('.foot .sw')).toHaveText('needs you');

  await svall.api.call('robot.answer', { id: agent.id, answer: 'approve' });
  await expect(agentTok).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await expect(agentTok).toHaveAttribute('data-unread', 'true');
  await expect(agentTok.locator('.foot .sw')).toHaveText('done');

  const scale = (await dump(page)).scale;
  expect(scale).toBeGreaterThanOrEqual(0.5);
  expect(scale).toBeLessThanOrEqual(1.5);
});

test('a card stands its robot under the name and its foot alone says the status', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('robots'), seed: 3 });
  const agent = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'agent', command: FAKE_CLAUDE });
  await svall.open('map');

  const tok = page.getByTestId(`token-${agent.id}`);
  await expect(tok.locator('.stage')).toHaveAttribute('data-figure', String(figureOf(agent)));
  await expect(tok.locator('.stage > svg.portrait')).toBeVisible();
  await expect(tok).toHaveAttribute('data-status', 'idle', { timeout: 15_000 });
  await expect(tok.locator('.edge i')).toHaveCount(0);

  await svall.api.call('robot.run', { id: agent.id, text: 'block', enter: true });
  await expect(tok.locator('.foot .sw')).toHaveText('needs you', { timeout: 15_000 });
});

test('a map hover card with a long note and every link goes where it fits whole, beside its token when neither above nor below holds it', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('tall') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'tall' });
  const context = ['a', 'b', 'c'].map((n) => ({ kind: 'other' as const, ref: `https://example.com/${n}`, label: n, source: 'manual' as const }));
  await svall.api.call('robot.update', { id: c.id, note: 'A note long enough to wrap over six lines of the hover card. '.repeat(5), context });
  for (const height of [900, 600]) {
    await page.setViewportSize({ width: 1396, height });
    await svall.open('map');
    const card = page.getByTestId(`token-${c.id}`).locator('.card');
    await card.hover();
    const hover = page.getByTestId('hover-card');
    await expect(hover).toBeVisible();
    await expect(hover.locator('.lp')).toHaveCount(3);
    await expect(hover).not.toHaveAttribute('data-cut');
    expect(await hover.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
    await settle(hover);
    const [h, t] = [(await hover.boundingBox())!, (await card.boundingBox())!];
    expect(h.y >= 0 && h.y + h.height <= height, `${height}`).toBe(true);
    // never over the token it is about
    expect(h.x >= t.x + t.width || h.x + h.width <= t.x || h.y >= t.y + t.height || h.y + h.height <= t.y, `${height}`).toBe(true);
    await page.mouse.move(2, height - 2);
  }
});

test('a map hover card taller than the view keeps its name and hint, scrolls its body to the last link, and takes no other input', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('taller') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'taller' });
  const context = Array.from({ length: 25 }, (_, i) => ({ kind: 'other' as const, ref: `https://example.com/a-path-long-enough-for-a-row-of-its-own-${i}`, label: '', source: 'manual' as const }));
  await svall.api.call('robot.update', { id: c.id, context });
  await page.setViewportSize({ width: 900, height: 560 });
  await svall.open('map');
  const token = page.getByTestId(`token-${c.id}`).locator('.card');
  await token.hover();
  const hover = page.getByTestId('hover-card'), body = hover.locator('.hbody');
  await expect(hover).toHaveAttribute('data-cut', 'true');
  await settle(hover);
  const h = (await hover.boundingBox())!, hint = (await hover.locator('.hint').boundingBox())!;
  expect(h.y >= 0 && h.y + h.height <= 560).toBe(true);
  expect(hint.y >= h.y && hint.y + hint.height <= h.y + h.height).toBe(true);
  // the pointer crosses to the body, which stays, and the wheel brings the last link into it
  const b = (await body.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 });
  await page.mouse.wheel(0, 2000);
  await expect.poll(async () => {
    const [last, box] = [(await hover.locator('.lp').last().boundingBox())!, (await body.boundingBox())!];
    return last.y >= box.y && last.y + last.height <= box.y + box.height + 1;
  }).toBe(true);
  // past the body the map takes the pointer, under the card's name and hint as anywhere
  const under = await page.evaluate(([x, y]) => !document.elementFromPoint(x, y)!.closest('[data-testid="hover-card"]'), [hint.x + hint.width / 2, hint.y + hint.height / 2]);
  expect(under).toBe(true);
  // a press on the body or on the token sends the card away at once
  await page.mouse.down();
  await expect(hover).toHaveCount(0, { timeout: 300 });
  await page.mouse.up();
  await page.mouse.move(2, 2);
  await token.hover();
  await expect(hover).toBeVisible();
  await page.mouse.down();
  await expect(hover).toHaveCount(0, { timeout: 300 });
  await page.mouse.up();
});

test('a map hover card never stands beside a tip on its token, entered at the tip or moved to it', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('tipped') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'tipped' });
  await svall.open('map');
  const token = page.getByTestId(`token-${c.id}`), foot = page.getByTestId(`token-term-${c.id}`), hover = page.getByTestId('hover-card');
  const f = (await foot.boundingBox())!;
  await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2);
  await expect(page.getByTestId('tip')).toBeVisible();
  await page.waitForTimeout(theme.hoverDelayMs * 2);
  await expect(hover).toHaveCount(0);
  await page.mouse.move(2, 2);
  await token.locator('.nm').hover();
  await expect(hover).toBeVisible();
  await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2);
  await expect(hover).toHaveCount(0, { timeout: 300 });
  await expect(page.getByTestId('tip')).toBeVisible();
});

test('a double click on a link on a card follows the link and opens nothing', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('linked') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'linked' });
  await svall.api.call('robot.update', { id: c.id, context: [{ kind: 'other', ref: 'https://example.com/a', label: 'a', source: 'manual' }] });
  await showLinks(page);
  await svall.open('map');
  await page.getByTestId(`token-${c.id}`).locator('.rail .chip').first().dblclick();
  await expect(page.getByTestId('terminal-card')).toHaveCount(0);
});

test('the corner marks lift with their card and leave a full rail of links to click', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('robots'), seed: 3 });
  const agent = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'agent', command: FAKE_CLAUDE });
  const links = Array.from({ length: 4 }, (_, i) => ({ kind: 'other' as const, ref: `https://example.com/${i}`, label: `link ${i}`, source: 'manual' as const }));
  await svall.api.call('robot.update', { id: agent.id, context: links });
  await showLinks(page);
  await svall.open('map');
  const tok = page.getByTestId(`token-${agent.id}`);
  await expect(tok).toHaveAttribute('data-status', 'idle', { timeout: 15_000 });
  await svall.api.call('robot.run', { id: agent.id, text: 'monitor', enter: true });
  await expect(page.getByTestId(`token-monitor-${agent.id}`)).toBeVisible({ timeout: 15_000 });

  // the mark against the card's top-right corner, once the card's lift has run
  const offset = () => tok.evaluate(async (el) => {
    await Promise.all(el.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition).map((a) => a.finished));
    const c = el.querySelector('.card')!.getBoundingClientRect(), g = el.querySelector('.corner .mark')!.getBoundingClientRect();
    return { x: g.right - c.right, y: g.top - c.top };
  });
  const rest = await offset();
  await tok.locator('.card').hover();
  for (const lifted of [await offset(), (await tok.locator('.card').click(), await offset())]) {
    expect(Math.abs(lifted.x - rest.x)).toBeLessThan(1);
    expect(Math.abs(lifted.y - rest.y)).toBeLessThan(1);
  }

  await tok.locator('.chip.lk').first().click({ position: { x: 14, y: 2 } });
  await expect(page.getByTestId('link-ask')).toBeVisible();
});

test('the subagents running stand counted on the card\'s top-left corner until they stop', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('subs'), seed: 3 });
  const agent = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'agent', command: FAKE_CLAUDE });
  await svall.open('map');
  const tok = page.getByTestId(`token-${agent.id}`);
  await expect(tok).toHaveAttribute('data-status', 'idle', { timeout: 15_000 });
  await svall.api.call('robot.run', { id: agent.id, text: 'subagent', enter: true });
  const mark = page.getByTestId(`token-subs-${agent.id}`);
  await expect(mark).toHaveText('1', { timeout: 15_000 });
  await expect(mark).toHaveAttribute('data-tip', '1 subagent running');
  const left = await tok.evaluate((el) => el.querySelector('.mark.subs')!.getBoundingClientRect().left - el.querySelector('.card')!.getBoundingClientRect().left);
  expect(left).toBeLessThan(0);
  await svall.api.call('robot.run', { id: agent.id, text: 'subagent done', enter: true });
  await expect(mark).toBeHidden({ timeout: 15_000 });
});

test('mission control\'s crew stand as robots, and so does one dragged out', async ({ page, svall }) => {
  const mc = await svall.api.call('robot.create', { islandId: 'home', cwd: '/tmp', name: 'mc' });
  await svall.open('map');
  await settleMap(page);
  const figure = String(figureOf(mc));
  await expect(page.getByTestId(`token-${mc.id}`).locator('.stage')).toHaveAttribute('data-figure', figure);

  const box = (await page.getByTestId(`token-${mc.id}`).locator('.card').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y - 240, { steps: 6 });
  await expect.poll(() => page.locator('.tok.drag .stage').evaluateAll((els) => els.map((e) => e.getAttribute('data-figure')))).toEqual([figure]);
  await page.mouse.up();
});

test('a robot card plays one of its actions now and then and comes back to still', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('robots'), seed: 3 });
  const agent = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'agent', command: FAKE_CLAUDE });
  await svall.api.call('robot.update', { id: agent.id, figure: 8 });
  await svall.open('map');
  const bot = page.getByTestId(`token-${agent.id}`).locator('.stage > svg.portrait');
  await expect(bot).toHaveClass(/\br08\b/);

  // an idle robot first rests up to 3.5s, and an action lasts under 2.2s
  await expect(bot).toHaveAttribute('data-act', /\w/, { timeout: 10_000 });
  // every part at one rate, so the action takes its length give or take a tenth; read in the page while
  // data-act is set, since a 0.4s blink can end before a second call, and then wait for the next action
  const rates = await bot.evaluate(
    (el) =>
      new Promise<number[]>((done) => {
        const read = () => {
          if (el.dataset.act) done(el.getAnimations({ subtree: true }).map((a) => a.playbackRate));
          return !!el.dataset.act;
        };
        if (!read()) new MutationObserver(read).observe(el, { attributeFilter: ['data-act'] });
      }),
  );
  expect(rates.length).toBeGreaterThan(0);
  expect(new Set(rates).size).toBe(1);
  expect(rates[0]).toBeGreaterThanOrEqual(1 / 1.1);
  expect(rates[0]).toBeLessThanOrEqual(1 / 0.9);
  await expect(bot).not.toHaveAttribute('data-act', { timeout: 5_000 });
  expect(await bot.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
});

test('pans by dragging water and by wheel, clamped', async ({ page, svall }) => {
  // five islands sixteen cells apart reach far wider than the map, so the fit hits theme.scale.min
  // and the world overflows on x, leaving something to pan
  const y = 300;
  for (let i = 0; i < 5; i++) {
    await svall.api.call('island.create', { name: svall.uniq(`pan${i}`), position: { x: i * 16, y } });
  }
  await svall.open('map');
  await settleMap(page);
  expect((await layoutOf(page)).scale).toBeCloseTo(0.42, 5);

  const start = (await layoutOf(page)).ox;
  await dragSea(page, -200, 0);
  await expect.poll(async () => (await layoutOf(page)).ox).toBeLessThan(start);

  // the drag already sits on the left clamp, so the wheel only has room back the other way
  const dragged = (await layoutOf(page)).ox;
  await page.mouse.wheel(-300, 0);
  await expect.poll(async () => (await layoutOf(page)).ox).toBeGreaterThan(dragged);

  // a drag far past the world's edge stops at theme.panMargin; a second one cannot move it further
  await dragSea(page, 4000, 0);
  await settleMap(page);
  const clamped = (await layoutOf(page)).ox;
  await dragSea(page, 4000, 0);
  await settleMap(page);
  expect((await layoutOf(page)).ox).toBeCloseTo(clamped, 5);
});

test('a click on the sea deselects and closes the card', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('sea'), position: { x: 0, y: 200 } });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'c' });
  await svall.open('map');
  await settleMap(page);
  const l = await layoutOf(page);
  const cs = l.tile * l.scale;
  const p = await page.evaluate((cell) => window.__map!.screenOf(cell),
    { x: island.position.x + c.cell.x, y: island.position.y + c.cell.y });
  const box = (await page.getByTestId('map').boundingBox())!;
  await page.mouse.dblclick(box.x + p.x + cs / 2, box.y + p.y + cs / 2);
  await expect(page.getByTestId('terminal-card')).toHaveAttribute('data-robot', c.id);

  const sea = (await page.locator('.map-sea').boundingBox())!;
  await page.mouse.click(sea.x + 8, sea.y + 8);
  await expect(page.getByTestId('terminal-card')).toHaveCount(0);
  await expect(page.locator('[data-selected="true"]')).toHaveCount(0);
});

test('+ New stays live while the pointer rests on it', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('new'), position: { x: 0, y: 400 } });
  await svall.open('map');
  await settleMap(page);

  const svg = page.getByTestId(`island-${island.id}`);
  const box = (await svg.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const add = page.getByTestId(`island-new-${island.id}`);
  const target = (await add.boundingBox())!;
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
  // the island's hot grace is 400ms; the button must still take the click well past it
  await page.waitForTimeout(700);
  await add.click();
  await expect(page.locator('.tok')).toHaveCount(1);
});

test('makes an island by double-clicking the sea', async ({ page, svall }) => {
  await svall.api.call('island.create', { name: svall.uniq('seed'), position: { x: 0, y: 600 } });
  await svall.open('map');
  await settleMap(page);

  const before = Object.keys((await svall.api.call('state.get', {})).islands).length;
  const sea = (await page.locator('.map-sea').boundingBox())!;
  await page.mouse.dblclick(sea.x + 40, sea.y + sea.height - 40);
  await page.getByTestId('new-island-name').press('Enter');
  await expect.poll(async () => Object.keys((await svall.api.call('state.get', {})).islands).length).toBe(before + 1);
  await expect(page.getByTestId('side-island-card')).toBeVisible();
});

test('makes an island from the mission control row and from the sidebar', async ({ page, svall }) => {
  await svall.api.call('island.create', { name: svall.uniq('btn'), position: { x: 0, y: 1300 } });
  await svall.open('map');
  await settleMap(page);
  const count = async () => Object.keys((await svall.api.call('state.get', {})).islands).length;

  const before = await count();
  await page.getByTestId('home-new-island').click();
  await expect(page.getByTestId('new-island-name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('new-island')).toHaveCount(0);
  expect(await count()).toBe(before);
  await page.getByTestId('home-new-island').click();
  await page.getByTestId('new-island-create').click();
  await expect.poll(count).toBe(before + 1);
  await expect(page.getByTestId('side-island-card')).toBeVisible();

  await page.getByTestId('sidebar-new-island').click();
  const name = svall.uniq('picked');
  await page.getByTestId('new-island-name').fill(name);
  await page.getByTestId('new-island-at').click();
  await page.getByTestId('new-island-other').click();
  await page.getByTestId('new-island-folder').fill('relative/path');
  await page.getByTestId('new-island-create').click();
  await expect(page.getByTestId('new-island-refused')).toContainText('absolute path');
  expect(await count()).toBe(before + 1);
  await page.getByTestId('new-island-folder').fill('/tmp');
  await page.getByTestId('new-island-create').click();
  await expect(page.getByTestId('side-island-name')).toHaveValue(name);
  await expect(page.getByTestId('side-island-folder')).toHaveValue('/tmp');
  await expect.poll(count).toBe(before + 2);
});

test('the side card stays collapsed until it is opened again, or a robot is made', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('col'), position: { x: 0, y: 800 } });
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a' });
  const b = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'b' });
  await svall.open('map');
  await settleMap(page);

  await page.getByTestId(`token-${a.id}`).click();
  await expect(page.getByTestId('side-card')).toBeVisible();
  await page.getByTestId('side-collapse').click();
  await expect(page.getByTestId('side-card')).toHaveCount(0);

  // picking another robot must not bring it back
  await page.getByTestId(`token-${b.id}`).click();
  await expect(page.getByTestId('side-card')).toHaveCount(0);
  await expect(page.getByTestId('side-show')).toBeVisible();

  await page.getByTestId('side-show').click();
  await expect(page.getByTestId('side-card')).toBeVisible();
  await expect(page.getByTestId('side-name')).toHaveValue('b');

  await page.getByTestId('side-collapse').click();
  await expect(page.getByTestId('side-card')).toHaveCount(0);
  await page.getByTestId(`island-new-${island.id}`).click();
  await expect(page.getByTestId('side-card')).toBeVisible();
  const made = Object.values((await svall.api.call('state.get', {})).robots).find((c) => c.islandId === island.id && ![a.id, b.id].includes(c.id))!;
  await expect(page.getByTestId('side-name')).toHaveValue(made.name);
});

test('Rename on a sidebar row names the robot or the island in place', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('ren'), position: { x: 0, y: 0 } });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a' });
  await svall.nativeShell();
  await svall.open('map');
  const rename = async (row: string) => {
    await page.getByTestId(row).click({ button: 'right' });
    await page.getByTestId('menu-rename').click();
  };
  const state = () => svall.api.call('state.get', {});

  await rename(`sb-robot-${c.id}`);
  await expect(page.getByTestId('robot-name-input')).toBeFocused();
  await page.getByTestId('robot-name-input').fill('auth fix');
  await page.getByTestId('robot-name-input').press('Enter');
  await expect.poll(async () => (await state()).robots[c.id].name).toBe('auth fix');
  await expect(page.getByTestId(`sb-robot-${c.id}`)).toHaveText('auth fix');

  const name = svall.uniq('renamed');
  await rename(`sb-island-${island.id}`);
  await page.getByTestId('island-name-input').fill(name);
  await page.getByTestId('island-name-input').press('Enter');
  await expect.poll(async () => (await state()).islands[island.id].name).toBe(name);
});

// a press on the map calls preventDefault, so the browser moves no focus and the field hears no blur of its own
test('a rename left by a press on another robot is saved to the one it was typed for', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('rename'), position: { x: 0, y: 800 } });
  const a = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'a' });
  const b = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'b' });
  await svall.open('map');
  await settleMap(page);

  await page.getByTestId(`token-${a.id}`).click();
  await page.getByTestId('side-name').fill('auth fix');
  await page.getByTestId(`token-${b.id}`).click();
  await expect(page.getByTestId('side-name')).toHaveValue('b');
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[a.id].name).toBe('auth fix');
  expect((await svall.api.call('state.get', {})).robots[b.id].name).toBe('b');
});

test('double-clicking an island opens its card, collapsed or not', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('dbl'), position: { x: 0, y: 1000 } });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'aboard' });
  await svall.open('map');
  await settleMap(page);

  await page.getByTestId(`token-${c.id}`).click();
  await page.getByTestId('side-collapse').click();
  await expect(page.getByTestId('side-card')).toHaveCount(0);

  await page.getByTestId(`island-label-${island.id}`).dblclick();
  const card = page.getByTestId('side-island-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('side-island-name')).toHaveValue(island.name);
});

test('a hidden island leaves the map, and the sidebar brings it back to an arranged fleet', async ({ page, svall }) => {
  await svall.api.call('island.create', { name: svall.uniq('stay'), position: { x: 0, y: 0 } });
  const island = await svall.api.call('island.create', { name: svall.uniq('fold'), position: { x: 0, y: 1100 } });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'folded' });
  await svall.api.call('island.update', { id: island.id, collapsed: true });
  await svall.open('map');
  await settleMap(page);

  await expect(page.getByTestId(`island-${island.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`island-label-${island.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`token-${c.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`sb-island-${island.id}`)).toHaveAttribute('data-open', 'false');

  await page.getByTestId(`sb-island-toggle-${island.id}`).click();
  await expect(page.getByTestId(`island-${island.id}`)).toBeVisible();
  await expect(page.getByTestId(`token-${c.id}`)).toBeVisible();
  // the arrange packs it in beside the island that stayed, far from where it was left
  await expect.poll(async () => (await svall.api.call('state.get', {})).islands[island.id].position.y).toBeLessThan(100);
});

test('a robot made on a hidden island from another client brings the island back', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('fold'), position: { x: 0, y: 0 } });
  await svall.api.call('island.update', { id: island.id, collapsed: true });
  await svall.open('map');
  await settleMap(page);
  await expect(page.getByTestId(`island-${island.id}`)).toHaveCount(0);

  // as the phone or `svall robot new` makes one
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'arrived' });
  await expect(page.getByTestId(`island-${island.id}`)).toBeVisible();
  await expect(page.getByTestId(`token-${c.id}`)).toBeVisible();
  await expect(page.getByTestId(`sb-island-${island.id}`)).toHaveAttribute('data-open', 'true');
});

test('the arrange button packs the fleet together and the map zooms into it', async ({ page, svall }) => {
  const a = await svall.api.call('island.create', { name: svall.uniq('near'), position: { x: 0, y: 0 }, size: { w: 12, h: 9 } });
  const b = await svall.api.call('island.create', { name: svall.uniq('far'), position: { x: 40, y: 0 }, size: { w: 12, h: 9 } });
  const folded = await svall.api.call('island.create', { name: svall.uniq('folded'), position: { x: 0, y: 30 } });
  await svall.api.call('island.update', { id: folded.id, collapsed: true });
  await svall.api.call('robot.create', { islandId: a.id, cwd: '/tmp', name: 'aboard' });
  await svall.open('map');
  await settleMap(page);
  const spread = await dump(page);

  await page.getByTestId('map-arrange').click();
  await expect.poll(async () => (await dump(page)).islands.find((i) => i.id === b.id)?.x).toBeLessThan(20);
  await settleMap(page);
  const packed = await dump(page);

  const width = (d: MapDump) => Math.max(...d.islands.map((i) => i.x + i.w)) - Math.min(...d.islands.map((i) => i.x));
  expect(width(packed)).toBeLessThan(width(spread));
  expect(packed.islands.find((i) => i.id === a.id)!.w).toBeLessThan(12);
  expect(packed.scale).toBeGreaterThan(spread.scale);
  await expect(page.getByTestId(`island-${folded.id}`)).toHaveCount(0);
});

test('an arranged fleet leaves as much water over it as under it, at every window size', async ({ page, svall }) => {
  for (const [n, crew] of [3, 1, 2, 0, 4, 1].entries()) {
    const island = await svall.api.call('island.create', { name: svall.uniq(`even${n}`), seed: n + 1, position: { x: n * 30, y: n * 7 } });
    for (let c = 0; c < crew; c++) await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: `e${n}${c}` });
  }
  await svall.open('map');
  for (const size of [{ width: 1280, height: 800 }, { width: 1512, height: 900 }, { width: 1180, height: 760 }]) {
    await page.setViewportSize(size);
    await page.getByTestId('map-arrange').click();
    // the arrange lands a round trip later and the map eases into it, so the gaps are read until they hold
    const gaps = () => page.evaluate(() => {
      const map = document.querySelector('[data-testid="map"]')!.getBoundingClientRect();
      const row = document.querySelector('[data-testid="home-row"]')!.getBoundingClientRect();
      const tops = Array.from(document.querySelectorAll('.map-world .ilabel'), (el) => el.getBoundingClientRect().top);
      const bottoms = Array.from(document.querySelectorAll('.map-world .tok .card, .map-world .island .land'), (el) => el.getBoundingClientRect().bottom);
      return { top: Math.min(...tops) - map.top, bottom: row.top - Math.max(...bottoms) };
    });
    // the top keeps the same margin the water over mission control's row keeps
    await expect.poll(async () => { const g = await gaps(); return Math.abs(g.top - g.bottom); }, { message: `${size.width}x${size.height}` }).toBeLessThanOrEqual(8);
    await settleMap(page);
    const g = await gaps();
    expect(Math.abs(g.top - g.bottom), `${size.width}x${size.height}: ${JSON.stringify(g)}`).toBeLessThanOrEqual(8);
  }
});

test('the fleet arranges itself when the map is in full view again, and when the window settles', async ({ page, svall }) => {
  const near = await svall.api.call('island.create', { name: svall.uniq('near'), position: { x: 0, y: 0 }, size: { w: 12, h: 9 } });
  const far = await svall.api.call('island.create', { name: svall.uniq('far'), position: { x: 40, y: 0 }, size: { w: 12, h: 9 } });
  const c = await svall.api.call('robot.create', { islandId: near.id, cwd: '/tmp', name: 'aboard' });
  await svall.open('map');
  await settleMap(page);
  const farX = async () => (await dump(page)).islands.find((i) => i.id === far.id)?.x;
  const spreadAgain = async () => {
    await svall.api.call('island.update', { id: far.id, position: { x: 40, y: 0 } });
    await expect.poll(farX).toBe(40);
  };

  // a full card hides the map; leaving it packs the fleet into the room the map has again
  await page.getByTestId(`sb-robot-${c.id}`).dblclick();
  await page.keyboard.press('Meta+Enter');
  await expect(page.getByTestId('terminal-card')).toHaveAttribute('data-size', 'full');
  await page.keyboard.press('Meta+Enter');
  await expect.poll(farX).toBeLessThan(20);

  await spreadAgain();
  await page.setViewportSize({ width: 900, height: 700 });
  await expect.poll(farX).toBeLessThan(20);

  // switched off, the fleet stays where the user put it
  await spreadAgain();
  await page.keyboard.press('Meta+,');
  await page.getByTestId('set-auto-arrange').click();
  await expect(page.getByTestId('set-auto-arrange')).toHaveAttribute('aria-checked', 'false');
  await page.setViewportSize({ width: 1100, height: 800 });
  // well past the arrange debounce, so the fleet has had every chance to move
  await page.waitForTimeout(700);
  expect(await farX()).toBe(40);
});

test('a narrow map behind an open terminal does not save a tall fleet arrangement', async ({ page, svall }) => {
  const near = await svall.api.call('island.create', { name: svall.uniq('near'), position: { x: 0, y: 0 } });
  const far = await svall.api.call('island.create', { name: svall.uniq('far'), position: { x: 40, y: 0 } });
  const c = await svall.api.call('robot.create', { islandId: near.id, cwd: '/tmp', name: 'aboard' });
  await svall.open('map');
  await page.getByTestId(`sb-robot-${c.id}`).dblclick();
  await expect(page.getByTestId('terminal-card')).toHaveAttribute('data-size', 'half');
  await expect(page.getByTestId('side-card')).toBeVisible();

  // the islands fold and the side card steps aside in a window this narrow, so the map is the window
  await page.setViewportSize({ width: 190, height: 800 });
  await expect.poll(() => page.getByTestId('map').evaluate((el) => el.clientWidth)).toBeLessThan(200);
  await page.waitForTimeout(theme.autoArrangeMs + 200);
  expect((await svall.api.call('state.get', {})).islands[far.id].position.x).toBe(40);

  // A later resize with enough room still arranges the fleet.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(async () => (await svall.api.call('state.get', {})).islands[far.id].position.x).toBeLessThan(20);
});

// a card keeps its screen size at any zoom, so it reaches further over the world the further the map is zoomed
// out; what the arrangement owns is the water between islands — a card must never reach another island's label
test('an arranged fleet keeps every label pill clear of the cards around it', async ({ page, svall }) => {
  await page.setViewportSize({ width: 700, height: 900 });
  const crewed = await svall.api.call('island.create', { name: svall.uniq('robotsplayground'), position: { x: 0, y: 0 } });
  const below = await svall.api.call('island.create', { name: svall.uniq('documentation'), position: { x: 0, y: 40 } });
  const robots = [];
  for (const island of [crewed, crewed, crewed, below]) robots.push(await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp' }));
  await svall.open('map');
  await settleMap(page);

  await page.getByTestId('map-arrange').click();
  await expect.poll(async () => new Set((await dump(page)).islands.map((i) => i.y)).size).toBe(2);
  await settleMap(page);

  const boxes = await page.evaluate(() => {
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { id: el.getAttribute('data-testid') ?? '', x: r.x, y: r.y, w: r.width, h: r.height }; };
    return {
      labels: [...document.querySelectorAll('.map-world .ilabel')].map(box),
      cards: [...document.querySelectorAll('.map-world .tok')].map(box),
    };
  });
  expect(boxes.labels).toHaveLength(2);
  expect(boxes.cards).toHaveLength(4);
  const islandOf = new Map(robots.map((c) => [`token-${c.id}`, `island-label-${c.islandId}`]));
  for (const l of boxes.labels) {
    for (const c of boxes.cards) {
      if (islandOf.get(c.id) === l.id) continue;
      const clear = l.x + l.w <= c.x || c.x + c.w <= l.x || l.y + l.h <= c.y || c.y + c.h <= l.y;
      expect(clear, `label ${l.id} overlaps card ${c.id}`).toBe(true);
    }
  }
});

test('a token shows three links, and past that two and a count of the rest', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('rail'), seed: 3 });
  const links = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'other' as const, ref: `https://example.com/${i}`, label: `link ${i}`, source: 'manual' as const }));
  const three = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'three' });
  const ten = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'ten' });
  await svall.api.call('robot.update', { id: three.id, context: links(3) });
  await svall.api.call('robot.update', { id: ten.id, context: links(10) });
  await showLinks(page);
  await svall.open('map');

  await expect(page.getByTestId(`token-${three.id}`).locator('.chip.lk')).toHaveCount(3);
  await expect(page.getByTestId(`token-more-${three.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`token-${ten.id}`).locator('.chip.lk')).toHaveCount(2);
  await expect(page.getByTestId(`token-more-${ten.id}`)).toHaveText('+8');
});

test('a card keeps its links off until the settings show them', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('links'), seed: 3 });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'linked' });
  await svall.api.call('robot.update', { id: c.id, context: [{ kind: 'other', ref: 'https://example.com/a', label: 'a', source: 'manual' }] });
  await svall.open('map');

  const tok = page.getByTestId(`token-${c.id}`);
  await expect(tok.locator('.card')).toBeVisible();
  await expect(tok.locator('.chip.lk')).toHaveCount(0);
  await page.getByTestId('settings-open').click();
  await page.getByTestId('set-card-links').click();
  await expect(tok.locator('.chip.lk')).toHaveCount(1);
});

test('a crowded crew never covers the card beside it, link rails and all', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('crowd'), seed: 1, position: { x: 0, y: 0 } });
  for (let i = 0; i < 6; i++) {
    const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: `c${i}` });
    // the rail of link chips hangs off the card's right, reaching further than the card itself
    await svall.api.call('robot.update', { id: c.id, context: [{ kind: 'other', ref: `https://example.com/${i}`, label: 'x', source: 'manual' }] });
  }
  // a second island far down the map pushes the fit past the scale where cards stop shrinking, which is
  // where a card stands largest against the cells and two of them come closest to touching
  await svall.api.call('island.create', { name: svall.uniq('far'), seed: 2, position: { x: 0, y: 40 } });
  await showLinks(page);
  await svall.open('map');
  await settleMap(page);
  expect((await layoutOf(page)).scale).toBeLessThanOrEqual(theme.token.floor);

  const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('.tok')).map((el) => {
    const card = el.querySelector('.card')!.getBoundingClientRect();
    const rail = el.querySelector('.rail')?.getBoundingClientRect() ?? card;
    return {
      id: (el as HTMLElement).dataset.testid ?? '',
      x: Math.min(card.x, rail.x), y: Math.min(card.y, rail.y),
      right: Math.max(card.right, rail.right), bottom: Math.max(card.bottom, rail.bottom),
    };
  }));
  expect(boxes).toHaveLength(6);
  for (const a of boxes) for (const b of boxes) {
    if (a.id === b.id) continue;
    const clear = a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y;
    expect(clear, `${a.id} covers ${b.id}`).toBe(true);
  }
});

test('mission control cards stand as big as island cards however far the fleet zooms the map', async ({ page, svall }) => {
  const mc = await svall.api.call('robot.create', { islandId: 'home', cwd: '/tmp', name: 'mc' });
  const island = await svall.api.call('island.create', { name: svall.uniq('near'), seed: 1, position: { x: 0, y: 0 } });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'isl' });
  const cards = () => Promise.all([mc.id, c.id].map(async (id) => (await page.getByTestId(`token-${id}`).locator('.card').boundingBox())!));
  await svall.open('map');
  await settleMap(page);
  expect((await layoutOf(page)).scale).toBeGreaterThan(1);
  const [homeUp, ownUp] = await cards();
  expect(ownUp.width).toBeGreaterThan(tokenPx.w + 1);
  expect(Math.abs(homeUp.width - ownUp.width)).toBeLessThan(1);
  expect(Math.abs(homeUp.height - ownUp.height)).toBeLessThan(1);

  // a far island zooms the map out past the scale where cards stop keeping their size
  await svall.api.call('island.create', { name: svall.uniq('far'), seed: 2, position: { x: 0, y: 40 } });
  await expect.poll(async () => (await layoutOf(page)).scale).toBeLessThan(theme.token.floor);
  await settleMap(page);
  const [home, own] = await cards();
  expect(own.width).toBeLessThan(80);
  expect(Math.abs(home.width - own.width)).toBeLessThan(1);
  expect(Math.abs(home.height - own.height)).toBeLessThan(1);
});

test('a mission control squeezed by a narrow map keeps its cards apart, and the island cards at their size', async ({ page, svall }) => {
  // five crew make home 17 cells wide, too wide to stand beside the islet at full size
  const crew: string[] = [];
  for (let n = 0; n < 5; n++) crew.push((await svall.api.call('robot.create', { islandId: 'home', cwd: '/tmp', name: `mc${n}` })).id);
  const island = await svall.api.call('island.create', { name: svall.uniq('near'), seed: 1, position: { x: 0, y: 0 } });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'isl' });
  await svall.open('map');
  await setMapWidth(page, 640);
  await settleMap(page);
  const box = async (id: string) => (await page.getByTestId(`token-${id}`).locator('.card').boundingBox())!;
  await expect.poll(async () => (await box(crew[0])).width).toBeLessThan(tokenPx.w - 10);
  const home = await Promise.all(crew.map(box)), own = await box(c.id);
  for (let n = 1; n < home.length; n++) expect(home[n].x).toBeGreaterThan(home[n - 1].x + home[n - 1].width);
  expect(Math.abs(home[0].width - own.width)).toBeLessThan(1);
});

test('a zoom rescales cards and label pills, and restyles nothing inside them', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('zoom'), seed: 4, position: { x: 0, y: 0 } });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'zoomed' });
  await svall.open('map');
  await settleMap(page);
  // a zoom changes these values every frame and restyles every element holding one, so only the card,
  // the pill and the grid may hold them
  const read = () => page.evaluate(({ tok, label }) => {
    const style = (el: Element, name: string) => getComputedStyle(el).getPropertyValue(name).trim();
    const t = document.querySelector(`[data-testid="${tok}"]`)!, card = t.querySelector<HTMLElement>('.card')!;
    const pill = document.querySelector<HTMLElement>(`[data-testid="${label}"]`)!;
    // offsetWidth is the untransformed width, rounded to a whole pixel
    return {
      card: card.getBoundingClientRect().width / card.offsetWidth,
      pill: pill.getBoundingClientRect().width / pill.offsetWidth,
      inside: [style(card, '--k'), style(pill.querySelector('b')!, '--lk')],
      mapCell: style(document.querySelector('.map')!, '--cell'), rootCell: style(document.documentElement, '--cell'),
      gridCell: parseFloat(style(document.querySelector('.map-grid')!, '--cell')),
    };
  }, { tok: `token-${c.id}`, label: `island-label-${island.id}` });

  const near = (await layoutOf(page)).scale;
  expect(near).toBeGreaterThan(1);
  const up = await read();
  // mission control grows with the cards, so its slots hold them at the map's card scale
  expect(up.card).toBeCloseTo(cardScale(near), 2);
  expect(up.pill).toBeCloseTo(labelScale(near), 2);
  expect(up.inside).toEqual(['1', '1']);
  expect(up.mapCell).toBe(up.rootCell);
  expect(up.gridCell).toBeCloseTo(theme.cell * near, 3);

  // a far island zooms the map out past the scale where cards stop keeping their size
  await svall.api.call('island.create', { name: svall.uniq('far'), seed: 5, position: { x: 0, y: 40 } });
  await expect.poll(async () => (await layoutOf(page)).scale).toBeLessThan(theme.token.floor);
  await settleMap(page);
  const far = (await layoutOf(page)).scale;
  const down = await read();
  expect(down.card).toBeCloseTo(cardScale(far), 2);
  expect(down.pill).toBeCloseTo(labelScale(far), 2);
});

test('a map narrower than 480px folds mission control\'s prompts and creates into one menu beside its name', async ({ page, svall }) => {
  await svall.open('map');
  await expect(page.getByTestId('home-new')).toBeVisible();
  await expect(page.getByTestId('home-more')).toHaveCount(0);
  await setMapWidth(page, 460);
  await expect(page.getByTestId('home-new')).toHaveCount(0);
  await page.getByTestId('home-more').click();
  const menu = page.getByTestId('context-menu');
  await expect(menu.getByTestId('menu-new')).toBeVisible();
  await expect(menu.getByTestId('menu-new island')).toBeVisible();
  await menu.getByTestId('menu-new island').click();
  await expect(page.getByTestId('new-island-name')).toBeFocused();
});
