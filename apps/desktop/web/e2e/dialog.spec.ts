import { expect, nativeShell, test } from './fixtures.js';
import type { Locator, Page } from '@playwright/test';

// whether the focus is inside `dialog`
const inside = (dialog: Locator) => dialog.evaluate((el) => el.contains(document.activeElement));

async function staysIn(page: Page, dialog: Locator) {
  // a press on the title leaves no control focused; Shift+Tab and Tab go on from inside the dialog
  await dialog.getByRole('heading').first().click();
  await page.keyboard.press('Shift+Tab');
  expect(await inside(dialog)).toBe(true);
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    expect(await inside(dialog)).toBe(true);
  }
  // a focused control that goes away leaves the focus nowhere, and Tab brings it back in
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Shift+Tab');
  expect(await inside(dialog)).toBe(true);
}

test('Tab stays in New robot after a press on its title', async ({ page, svall }) => {
  await svall.api.call('island.create', { name: svall.uniq('tab') });
  await svall.open();
  await page.keyboard.press('Meta+t');
  const dialog = page.getByTestId('new-robot').getByRole('dialog');
  await expect(dialog).toBeVisible();
  await staysIn(page, dialog);
});

test('a machine\'s page in Settings keeps Tab in the sheet, and Escape goes back to the pane with the focus on Add machine', async ({ page, svall }) => {
  await nativeShell(page, { port: svall.port, token: svall.token, info: { type: 'shell.info', home: '/tmp/fleet-x', log: [], op: false } });
  await svall.open();
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-tab-machines').click();
  const add = page.getByTestId('machine-add');
  await add.focus();
  await page.keyboard.press('Enter');
  // the page stands in the pane, inside the one dialog, with nothing of the app behind it reached
  await expect(page.getByTestId('settings-panel').getByTestId('host-setup')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await staysIn(page, page.getByTestId('settings'));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('host-setup')).toHaveCount(0);
  await expect(page.getByTestId('settings')).toBeVisible();
  await expect(add).toBeFocused();
});
