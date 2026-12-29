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
  expect((await leader.boundingBox())!.y).toBeLessThan((await card.getByTestId('sec-fold-robot.note').boundingBox())!.y);
  await leader.click();
  await expect(leader).toHaveAttribute('aria-checked', 'true');

  await card.getByTestId('side-name').fill('renamed');
  await card.getByTestId('side-name').press('Enter');
  await expect(page.getByTestId(`sb-robot-${c.id}`)).toContainText('renamed');
  await expect(page.getByTestId(`kc-${c.id}`)).toContainText('renamed');
  await card.getByTestId('side-note').fill('what it does');
  await card.getByTestId('side-note').blur();
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].note).toBe('what it does');

  await card.getByTestId('sec-fold-robot.instructions').click();
  await card.getByTestId('side-instructions').fill('merge without asking');
  await card.getByTestId('side-instructions').blur();
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].instructions).toBe('merge without asking');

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

  await card.getByTestId('side-close').click();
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
  await expect(card.getByTestId('side-island-delete')).toHaveCount(0);
  const created = (await page.getByTestId('terminal-card').getAttribute('data-robot'))!;
  await svall.api.call('robot.close', { id: created });
  await page.getByTestId(`island-label-${island.id}`).click();
  await expect(card.getByTestId('side-island-delete')).toBeVisible();
  await card.getByTestId('side-island-delete').click();
  await page.getByTestId('confirm-delete-island-cancel').click();
  await card.getByTestId('side-island-delete').click();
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

test('a robot takes an agent profile in the side card, and the shelf shows what it says', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('profile') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'profiled' });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const card = page.getByTestId('side-card');
  await expect(card.getByText('Agent instructions', { exact: true })).toBeVisible();

  const pick = card.getByTestId('side-agent-profile');
  await pick.click();
  await expect(card.getByRole('listbox')).toBeVisible();
  await pick.click();
  await expect(card.getByRole('listbox')).toHaveCount(0);
  await pick.click();
  await card.getByTestId('side-agent-profile-opt-reviewer').click();
  await expect(pick).toHaveText('reviewer');
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].agentProfile).toBe('reviewer');
  await expect(card.getByTestId('side-agent-profile-hint')).toContainText('Independently reviews completed code');
  expect((await svall.api.call('robot.show', { id: c.id })).text).toContain('Agent profile: reviewer — follow this role.');

  await card.getByTestId('side-agent-profile-view').click();
  await expect(page.getByTestId('resources-editor-crumb')).toHaveText(/Profiles\s*\/\s*.+\s*\/\s*Agent profiles\s*\/\s*reviewer\.md/);
  await expect(page.getByTestId('resources-doc-description')).toHaveValue(/Independently reviews completed code/);
  await expect(page.locator('.res-editor .cm-content')).toContainText('You are an independent code reviewer.');
  await page.getByTestId('resources-close').click();

  // the menu's keys stay out of the page's: Escape shuts the menu and leaves the card open
  await pick.focus();
  await page.keyboard.press('ArrowDown');
  await expect(card.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card.getByRole('listbox')).toHaveCount(0);
  await expect(card).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(pick).toHaveText('No profile');
  await expect.poll(async () => (await svall.api.call('state.get', {})).robots[c.id].agentProfile).toBeUndefined();
  await expect(card.getByTestId('side-agent-profile-hint')).toHaveCount(0);
});

test('a profile whose file is gone is named missing, and the brief goes without it', async ({ page, svall }) => {
  const file = path.join(svall.home, 'agent-profiles', 'fleeting.md');
  fs.writeFileSync(file, '---\ndescription: here for a moment\n---\n\nYou are fleeting.\n');
  const island = await svall.api.call('island.create', { name: svall.uniq('gone') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'bereft', agentProfile: 'fleeting' });
  fs.rmSync(file);
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const card = page.getByTestId('side-card');
  await expect(card.getByTestId('side-agent-profile')).toHaveText('fleeting (missing)');
  await expect(card.getByTestId('side-agent-profile-hint')).toHaveText('fleeting.md is not in the agent profiles folder');
  await expect(card.getByTestId('side-agent-profile-view')).toHaveCount(0);
  expect((await svall.api.call('robot.show', { id: c.id })).text).not.toContain('Agent profile');
});

test('the card never scrolls: a section folds, a dragged one keeps its height, and a double-click fits it again', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('sections') });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'sections' });
  const context = Array.from({ length: 40 }, (_, i) => ({ kind: 'other' as const, ref: `https://example.com/${i}`, label: `link ${i}`, source: 'manual' as const }));
  await svall.api.call('robot.update', { id: c.id, note: 'line\n'.repeat(30), context });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  const card = page.getByTestId('side-card');
  const scrolls = () => card.evaluate((el) => el.scrollHeight > el.clientHeight);

  // more than fits: the sections share the card, and Finder and Resources stay in sight
  expect(await scrolls()).toBe(false);
  await expect(card.getByTestId('side-finder')).toBeInViewport({ ratio: 1 });
  await expect(card.getByTestId('side-resources')).toBeInViewport({ ratio: 1 });
  await expect(card.getByTestId('side-close')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 520 });
  expect(await scrolls()).toBe(false);
  await expect(card.getByTestId('side-finder')).toBeInViewport({ ratio: 1 });
  // in a short window every title and edge is still in sight, and the island field at the bottom is still reachable
  for (const el of await card.locator('[data-testid^="sec-fold-"], [data-testid^="sec-grip-"]').all()) await expect(el).toBeInViewport();
  await card.getByTestId('side-island').focus();
  await expect(card.getByTestId('side-island')).toBeInViewport();
  await expect(card.getByTestId('sec-fold-robot.note')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 800 });

  const details = card.getByTestId('sec-fold-robot.details');
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await expect(card.getByTestId('side-island')).toHaveCount(0);
  await expect(card.getByTestId('side-finder')).toBeInViewport({ ratio: 1 });

  const grip = card.getByTestId('sec-grip-robot.note');
  const note = grip.locator('..');
  const before = (await note.boundingBox())!.height;
  const at = (await grip.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2 + 80, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await note.boundingBox())!.height).toBeCloseTo(before + 80, -1);
  await expect(note).toHaveAttribute('data-fit', 'false');
  expect(await scrolls()).toBe(false);

  // the fold and the height outlive a reload
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  expect((await note.boundingBox())!.height).toBeCloseTo(before + 80, -1);

  await grip.dblclick();
  await expect(note).toHaveAttribute('data-fit', 'true');
  await expect.poll(async () => (await note.boundingBox())!.height).toBeCloseTo(before, -1);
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

test('an empty note or description opens six lines tall, and instructions three', async ({ page, svall }) => {
  const island = await svall.api.call('island.create', { name: svall.uniq('rows'), position: { x: 0, y: 100 } });
  const c = await svall.api.call('robot.create', { islandId: island.id, cwd: '/tmp', name: 'rows' });
  await page.setViewportSize({ width: 1280, height: 1200 });
  const lines = (id: string) => page.getByTestId(id).evaluate((el) => {
    const s = getComputedStyle(el);
    return Math.round((el.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom)) / parseFloat(s.lineHeight));
  });
  await svall.open();
  await page.getByTestId(`sb-robot-${c.id}`).click();
  expect(await lines('side-note')).toBe(6);
  await page.getByTestId('sec-fold-robot.instructions').click();
  expect(await lines('side-instructions')).toBe(3);
  await svall.open('map');
  await page.getByTestId(`island-label-${island.id}`).click();
  expect(await lines('side-island-description')).toBe(6);
  expect(await lines('side-island-instructions')).toBe(3);
});
