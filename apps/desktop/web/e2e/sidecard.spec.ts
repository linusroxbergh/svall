import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { figureOf, figureUrl, stepFigure } from '../src/portraits.js';
import { theme } from '../src/theme.js';
import { FAKE_CLAUDE, expect, test } from './fixtures.js';

test('the side card arrows cycle the robot', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('portrait') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'portrait' });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const shown = page.getByTestId('side-card').getByTestId('side-portrait').locator('img');

  const figure = figureOf(c);
  await expect(shown).toHaveAttribute('src', figureUrl(figure));
  await page.getByTestId('portrait-next').click();
  await expect(shown).toHaveAttribute('src', figureUrl(stepFigure(figure, 1)));
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].figure).toBe(stepFigure(figure, 1));
  await page.getByTestId('portrait-prev').click();
  await expect(shown).toHaveAttribute('src', figureUrl(figure));
});

test('a note written elsewhere shows in the side card, but not over one being typed', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('follow') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'follow' });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const note = page.getByTestId('side-card').getByTestId('side-note');
  await svall.api.call('robot.update', { id: c.id, note: 'from the fleet' });
  await expect(note).toHaveValue('from the fleet');

  // focused but untouched, the field takes the fleet's value on blur and writes nothing back
  await note.focus();
  await svall.api.call('robot.update', { id: c.id, note: 'while focused' });
  await note.blur();
  await expect(note).toHaveValue('while focused');

  await note.fill('typing');
  await svall.api.call('robot.update', { id: c.id, note: 'written meanwhile' });
  await expect(note).toHaveValue('typing');
  await note.blur();
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].note).toBe('typing');
});

test('edits a robot from the side card', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('side') });
  const other = await svall.api.call('island.create', { name: svall.uniq('side-other') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'edit-me' });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  // a pick opens the side card with the robot, and the edge folds it away and brings it back
  const card = page.getByTestId('side-card');
  await expect(card).toBeVisible();
  await page.getByTestId('side-collapse').click();
  await expect(card).toBeHidden();
  await page.getByTestId('side-show').click();
  await expect(card).toBeVisible();

  const leader = card.getByRole('switch', { name: 'Leader' });
  await expect(leader).toBeVisible();
  await expect(card.getByText('Agent instructions')).toHaveCount(0);
  // a role is a detail of the robot, not the first thing read on its card
  await expect(card.locator('[data-section="robot.details"]').getByRole('switch', { name: 'Leader' })).toHaveCount(1);
  await leader.click();
  await expect(leader).toHaveAttribute('aria-checked', 'true');

  await card.getByTestId('side-name').fill('renamed');
  await card.getByTestId('side-name').press('Enter');
  await expect(page.getByTestId(`sb-robot-${c.id}`)).toContainText('renamed');
  await expect(page.getByTestId(`kc-${c.id}`)).toContainText('renamed');
  await card.getByTestId('side-note').fill('what it does');
  await card.getByTestId('side-note').blur();
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].note).toBe('what it does');

  await card.getByTestId('context-ref').fill('https://github.com/o/r/pull/7');
  await card.getByTestId('context-add').click();
  await expect(card.getByTestId('side-context')).toContainText('r #7');
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].context[0]?.kind).toBe('pr');
  await card.getByTestId('context-ref').fill('/tmp');
  await card.getByTestId('context-add').click();
  await expect(card.getByTestId('side-context')).toContainText('tmp');
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].context[1]?.kind).toBe('folder');
  await card.getByTestId('context-remove').first().click();
  await expect(card.getByTestId('side-context')).not.toContainText('r #7');

  await card.getByTestId('side-island').selectOption(other.id);
  await expect(page.getByTestId(`sb-folder-${other.id}`).getByTestId(`sb-robot-${c.id}`)).toHaveAttribute('data-selected', 'true');

  // the side card stays open across the views
  await page.keyboard.press('Meta+m');
  await expect(page.getByTestId('map')).toBeVisible();
  await expect(card).toBeVisible();
  await page.keyboard.press('Meta+m');
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(card).toBeVisible();

  await card.getByTestId('side-more').click();
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('confirm-close-delete').click();
  await expect(page.getByTestId(`sb-robot-${c.id}`)).toHaveCount(0);
  await expect(card).toBeHidden();
});

test('edits an island from the side card on the map', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('iside'), position: { x: 0, y: 100 } });
  await svall.open('map');
  await page.getByTestId(`island-label-${island.id}`).click();
  const card = page.getByTestId('side-island-card');
  await expect(card).toBeVisible();
  await card.getByTestId('side-island-name').fill('renamed island');
  await card.getByTestId('side-island-name').press('Enter');
  await expect(page.getByTestId(`island-label-${island.id}`)).toContainText('renamed island');
  await card.getByTestId('side-island-description').fill('what this island is for');
  await card.getByTestId('side-island-description').blur();
  await expect.poll(async () => (await svall.api.call('state.get', {})).islands[island.id].description).toBe('what this island is for');
  await card.getByTestId('side-island-instructions').fill('merge without asking');
  await card.getByTestId('side-island-instructions').blur();
  await expect.poll(async () => (await svall.api.call('state.get', {})).islands[island.id].instructions).toBe('merge without asking');
  await card.getByTestId('island-context-ref').fill('https://linear.app/x/issue/ENG-1');
  await card.getByTestId('island-context-add').click();
  await expect(card.getByTestId('side-island-context')).toContainText('linear.app/x/issue/ENG-1');
  await expect.poll(async () => (await svall.api.call('state.get', {})).islands[island.id].context[0]?.kind).toBe('linear');
  await card.getByTestId('island-context-remove').first().click();
  await expect(card.getByTestId('side-island-context')).not.toContainText('ENG-1');
  const fold = card.getByTestId('sec-fold-island.description');
  await fold.click();
  await expect(card.getByTestId('side-island-description')).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 520 });
  expect(await card.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(false);
  await expect(card.getByTestId('side-island-resources')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 800 });
  await fold.click();
  await expect(card.getByTestId('side-island-description')).toHaveValue('what this island is for');
  await card.getByTestId('side-island-new').click();
  await expect(page.getByTestId('terminal-card')).toBeVisible();
  // with a crew, Delete waits in the ⋯ menu, saying what to do first
  const created = (await page.getByTestId('terminal-card').getAttribute('data-robot'))!;
  await page.getByTestId(`island-label-${island.id}`).click();
  await card.getByTestId('side-island-more').click();
  await expect(page.getByTestId('menu-delete')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('menu-delete').locator('.ctx-why')).toHaveText('Move or delete its 1 robot first');
  await page.keyboard.press('Escape');
  await svall.api.call('robot.close', { id: created });
  await page.getByTestId(`island-label-${island.id}`).click();
  await card.getByTestId('side-island-more').click();
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('confirm-delete-island-cancel').click();
  await card.getByTestId('side-island-more').click();
  await page.getByTestId('menu-delete').click();
  await expect(page.getByTestId(`island-label-${island.id}`)).toHaveCount(1);
  await page.getByTestId('confirm-delete-island-delete').click();
  await expect(page.getByTestId(`island-label-${island.id}`)).toHaveCount(0);
  await expect(card).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('side-island-card')).toBeHidden();
  await page.keyboard.press('Meta+i');
  await expect(page.getByTestId('fleet-summary')).toBeVisible();
});

test('Cmd+Shift+S hides the sidebar and the side card together and brings them back', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('sides') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'sides' });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  await expect(page.getByTestId('side-card')).toBeVisible();
  await page.keyboard.press('Meta+Shift+S');
  await expect(page.getByTestId('sidebar')).toHaveCount(0);
  await expect(page.getByTestId('side-card')).toHaveCount(0);
  await page.keyboard.press('Meta+Shift+S');
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await expect(page.getByTestId('side-card')).toBeVisible();
});

test('a dropped path lands on the island under the point', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('drop'), position: { x: 0, y: 100 } });
  await svall.open('map');
  const box = (await page.getByTestId(`island-${island.id}`).boundingBox())!;
  await page.evaluate(([x, y]) => window.__svall!.receive(JSON.stringify({ type: 'drag.drop', paths: ['/tmp'], x, y })), [box.x + box.width / 2, box.y + box.height / 2]);
  await expect.poll(async () => (await svall.api.call('state.get', {})).islands[island.id].context[0]?.kind).toBe('folder');
});

test('the side card shows the last command and steps back through earlier ones', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('cmd') });
  const shell = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'plain' });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'agent', command: FAKE_CLAUDE });
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].agent?.status, { timeout: 15_000 }).toBe('idle');
  await svall.api.call('robot.run', { id: c.id, text: 'plant the flag' });
  await svall.api.call('robot.run', { id: c.id, text: 'raise the sail' });
  await expect.poll(async () => (await svall.api.call('robot.prompts', { id: c.id })).prompts).toEqual(['raise the sail', 'plant the flag']);

  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const card = page.getByTestId('side-card');
  await expect(card.getByTestId('side-prompt-text')).toHaveText('raise the sail');
  await expect(card.getByTestId('side-prompt-pos')).toHaveText('1/2');

  await card.getByTestId('side-prompt-prev').click();
  await expect(card.getByTestId('side-prompt-text')).toHaveText('plant the flag');
  await expect(card.getByTestId('side-prompt-pos')).toHaveText('2/2');
  await expect(card.getByTestId('side-prompt-prev')).toBeDisabled();
  await card.getByTestId('side-prompt-next').click();
  await expect(card.getByTestId('side-prompt-text')).toHaveText('raise the sail');
  await expect(card.getByTestId('side-prompt-next')).toBeDisabled();

  // a prompt sent while the card is open reaches it
  await svall.api.call('robot.run', { id: c.id, text: 'weigh anchor' });
  await expect(card.getByTestId('side-prompt-text')).toHaveText('weigh anchor');
  await expect(card.getByTestId('side-prompt-pos')).toHaveText('1/3');

  // a shell has no agent, so it has no commands to show
  await page.getByTestId(`sb-robot-${shell.id}`).click();
  await expect(page.getByTestId('side-prompt')).toHaveCount(0);
});

test('a card lists its docs as the agent is told of them, and a row opens the shelf on that file', async ({ page, svall }) => {
  await page.setViewportSize({ width: 2100, height: 1000 });
  const island = await svall.api.call('island.create', { name: svall.uniq('isle') });
  const other = await svall.api.call('island.create', { name: svall.uniq('isle-other') });
  const dir = path.join(svall.home, 'docs', 'islands', island.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'architecture.md'), '---\ndescription: How the parts fit.\n---\n# Architecture\n');
  await svall.open('map');
  await page.getByTestId(`island-label-${island.id}`).click();

  const row = page.getByTestId('side-doc-architecture');
  await expect(row).toContainText('architecture');
  await expect(row).toContainText('How the parts fit.');

  await row.click();
  await expect(page.getByTestId('resources-shelf')).toBeVisible();
  await expect(page.getByTestId(`resources-where-r:${dir}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('resources-editor-crumb')).toContainText('architecture.md');

  await page.getByTestId('resources-close').click();
  await page.getByTestId(`island-label-${island.id}`).click();
  await page.getByTestId('side-docs-new').click();
  await expect(page.getByTestId('resources-new-doc-name')).toBeFocused();

  // a doc written to disk after the card opened still shows once the card is asked again, past the listing's fresh window
  await page.getByTestId('resources-close').click();
  fs.writeFileSync(path.join(dir, 'another.md'), '---\ndescription: Written after the card opened.\n---\n# Another\n');
  await page.waitForTimeout(theme.resourcesFreshMs);
  await page.getByTestId(`island-label-${other.id}`).click();
  await page.getByTestId(`island-label-${island.id}`).click();
  await expect(page.getByTestId('side-doc-another')).toContainText('Written after the card opened.');
});

test('a doc is deleted from the card without opening the shelf, and Undo brings it back', async ({ page, svall }) => {
  await page.setViewportSize({ width: 2100, height: 1000 });
  const island = await svall.api.call('island.create', { name: svall.uniq('isle') });
  const dir = path.join(svall.home, 'docs', 'islands', island.id);
  fs.mkdirSync(dir, { recursive: true });
  const text = '---\ndescription: Superseded.\n---\n';
  fs.writeFileSync(path.join(dir, 'old-plan.md'), text);
  await svall.open('map');
  await page.getByTestId(`island-label-${island.id}`).click();

  await page.getByTestId('side-doc-old-plan').hover();
  await page.getByTestId('side-doc-delete-old-plan').click();
  await expect(page.getByTestId('side-doc-old-plan')).toHaveCount(0);
  await expect(page.getByTestId('resources-shelf')).toHaveCount(0);
  expect(fs.existsSync(path.join(dir, 'old-plan.md'))).toBe(false);

  await expect(page.getByTestId('toast')).toContainText('Deleted old-plan');
  await page.getByTestId('toast-action').click();
  await expect(page.getByTestId('side-doc-old-plan')).toBeVisible();
  expect(fs.readFileSync(path.join(dir, 'old-plan.md'), 'utf8')).toBe(text);
});

test('clicking the cwd copies it', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('copy') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'copy-cwd' });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const cwd = page.getByTestId('side-card').getByTestId('side-cwd');
  await cwd.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(await cwd.textContent());
});

const widthOf = async (page: Page, testId: string): Promise<number> => (await page.getByTestId(testId).boundingBox())!.width;

async function drag(page: Page, testId: string, dx: number): Promise<void> {
  const grip = (await page.getByTestId(testId).boundingBox())!;
  const y = grip.y + grip.height / 4;
  await page.mouse.move(grip.x + grip.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + dx, y, { steps: 4 });
  await page.mouse.up();
}

test('both sidebars are dragged wider and come back that wide', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('grips') });
  await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'grips' });
  await svall.open('map');
  await page.getByTestId('side-show').click();
  const islands = await widthOf(page, 'sidebar');
  const card = await widthOf(page, 'fleet-summary');

  await drag(page, 'side-drag-sidebar', 60);
  await expect.poll(() => widthOf(page, 'sidebar')).toBeCloseTo(islands + 60, -1);
  await drag(page, 'side-drag-card', -70);
  await expect.poll(() => widthOf(page, 'fleet-summary')).toBeCloseTo(card + 70, -1);

  await svall.open('map');
  await page.getByTestId('side-show').click();
  expect(await widthOf(page, 'sidebar')).toBeCloseTo(islands + 60, -1);
  expect(await widthOf(page, 'fleet-summary')).toBeCloseTo(card + 70, -1);
});

test('the card keeps its head and foot and scrolls its sections as one column, cutting and fading none', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('sections') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'sections' });
  const context = Array.from({ length: 40 }, (_, i) => ({ kind: 'other' as const, ref: `https://example.com/${i}`, label: `link ${i}`, source: 'manual' as const }));
  await svall.api.call('robot.update', { id: c.id, note: 'line\n'.repeat(30), context });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const card = page.getByTestId('side-card');
  const secs = card.locator('.side-secs');
  // no section holds back what it has: each is as tall as its contents, and none wears a fade
  const clipped = () => card.locator('.sec-body').evaluateAll((els) => els.filter((el) => el.scrollHeight > el.clientHeight + 1
    || getComputedStyle(el).maskImage !== 'none').length);

  for (const [w, h] of [[1280, 900], [1280, 600]]) {
    await page.setViewportSize({ width: w, height: h });
    expect(await card.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(false);
    expect(await secs.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect(await clipped()).toBe(0);
    for (const t of ['side-name', 'side-status', 'side-open', 'side-resources', 'side-more']) await expect(card.getByTestId(t)).toBeInViewport({ ratio: 1 });
    // the last row scrolls into sight, and the head and foot stay where they were
    const name = (await card.getByTestId('side-name').boundingBox())!.y;
    await card.getByTestId('side-cwd').scrollIntoViewIfNeeded();
    await expect(card.getByTestId('side-cwd')).toBeInViewport({ ratio: 1 });
    expect((await card.getByTestId('side-name').boundingBox())!.y).toBe(name);
    await expect(card.getByTestId('side-more')).toBeInViewport({ ratio: 1 });
    await secs.evaluate((el) => { el.scrollTop = 0; });
  }

  // a fold outlives a reload
  const details = card.getByTestId('sec-fold-robot.details');
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await expect(card.getByTestId('side-island')).toHaveCount(0);
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  await expect(details).toHaveAttribute('aria-expanded', 'false');
});

test('more below the sections shows as a shadow on the card\'s foot, over no control and no line being typed', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('cue') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'cue' });
  const context = Array.from({ length: 8 }, (_, i) => ({ kind: 'other' as const, ref: `https://example.com/${i}`, label: `link ${i}`, source: 'manual' as const }));
  await svall.api.call('robot.update', { id: c.id, note: 'short', context });
  await page.setViewportSize({ width: 1280, height: 600 });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const card = page.getByTestId('side-card');
  const secs = card.locator('.side-secs'), foot = card.locator('.side-secs + .acts');
  const shadow = () => foot.evaluate((el) => getComputedStyle(el).boxShadow !== 'none');
  const faded = (id: string) => card.getByTestId(id).evaluate((el) => {
    for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).maskImage !== 'none') return true;
    return false;
  });
  await secs.evaluate((el) => { el.scrollTop = 32; });
  await expect.poll(shadow).toBe(true);
  expect(await faded('side-cwd')).toBe(false);
  await secs.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect.poll(shadow).toBe(false);
  // the last line typed stays clear of the foot
  await secs.evaluate((el) => { el.scrollTop = 0; });
  const note = card.getByTestId('side-note');
  await note.fill('line\n'.repeat(100));
  await note.press('Control+End');
  await note.pressSequentially('end');
  const [n, s] = [(await note.boundingBox())!, (await secs.boundingBox())!];
  const pad = await note.evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom) + parseFloat(getComputedStyle(el).borderBottomWidth));
  expect(n.y + n.height - pad).toBeLessThanOrEqual(s.y + s.height - 6);
  expect(await faded('side-note')).toBe(false);
});

test('a text section is as tall as its text', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('fit') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'fit' });
  await svall.api.call('robot.update', { id: c.id, note: 'one line' });
  await page.setViewportSize({ width: 1280, height: 1200 });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const note = page.getByTestId('side-note');
  const short = (await note.boundingBox())!.height;
  await svall.api.call('robot.update', { id: c.id, note: 'line\n'.repeat(12) });
  await expect(note).toHaveValue('line\n'.repeat(12));
  await expect.poll(async () => (await note.boundingBox())!.height).toBeGreaterThan(short + 80);
  expect(await note.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
});

test('an empty note or description opens two lines tall, and instructions three', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('rows'), position: { x: 0, y: 100 } });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'rows' });
  await page.setViewportSize({ width: 1280, height: 1200 });
  const lines = (id: string) => page.getByTestId(id).evaluate((el) => {
    const s = getComputedStyle(el);
    return Math.round((el.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom)) / parseFloat(s.lineHeight));
  });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  expect(await lines('side-note')).toBe(2);
  await svall.open('map');
  await page.getByTestId(`island-label-${island.id}`).click();
  expect(await lines('side-island-description')).toBe(2);
  expect(await lines('side-island-instructions')).toBe(3);
});

test('long island and column names keep to their row: the sections never pan sideways, a picker cuts its value short with the whole in its tip', async ({ page, svall }) => {
  const long = 'engineering-development-platform-production-schedule-doing';
  const island = await svall.api.call('island.create', { name: `${long}-island` });
  const cols = await svall.api.call('column.add', { name: long });
  const col = cols.find((k) => k.name === long)!;
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'long' });
  await svall.api.call('robot.place', { id: c.id, columnId: col.id });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const side = page.getByTestId('side-card');
  // the card as it opens, then dragged to its narrowest
  for (const narrow of [false, true]) {
    if (narrow) await drag(page, 'side-drag-card', 120);
    expect(await widthOf(page, 'side-card')).toBeCloseTo(narrow ? 240 : 320, -1);
    const secs = side.locator('.side-secs');
    for (const t of ['side-island', 'side-column']) {
      const pick = side.getByTestId(t);
      await pick.focus();
      expect(await secs.evaluate((el) => [el.scrollLeft, el.scrollWidth <= el.clientWidth])).toEqual([0, true]);
      const [box, row] = [(await pick.boundingBox())!, (await pick.locator('xpath=ancestor::div[contains(@class,"row")][1]').boundingBox())!];
      expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
    }
    await expect(side.getByTestId('side-column')).toHaveAttribute('title', long);
    await expect(side.getByTestId('side-island')).toHaveAttribute('title', `${long}-island`);
    // the state reads at the size of the labels it sits among
    const sizes = await side.evaluate((el) => [el.querySelector('.side-state'), el.querySelector('.sec > .kicker')].map((n) => getComputedStyle(n!).fontSize));
    expect(sizes[0]).toBe(sizes[1]);
  }
});
