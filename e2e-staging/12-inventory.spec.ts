import { expect, test } from '@playwright/test';
import { attachConsole, expectNoPageOverflow, signIn, watchConsole } from './helpers';

const run = Date.now().toString(36);

test('an item and a godown enter the stock summary with their opening value', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  page.setViewportSize({ width: 1440, height: 900 });

  const godown = `QA godown ${run}`;
  const item = `Audit widget ${run}`;

  // A godown of its own, then an item parked in it with ten units at ₹100.
  await page.evaluate(() => {
    window.location.hash = '#/erp/inventory';
  });
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: /Godowns/ }).click();
  await page.getByPlaceholder('e.g. Transit godown').fill(godown);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('tr').filter({ hasText: godown }).first()).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await expect(
    page.getByRole('heading', { name: 'Item master', exact: true, level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(item);
  await page.locator('#item-description').fill('Cast component for the audit line');
  await page.locator('#item-hsn').fill('7325');
  await page.locator('#item-godown').selectOption({ label: godown });
  await page.locator('#item-opening-qty').fill('10');
  await page.locator('#item-opening-rate').fill('100');
  await page.locator('#item-gst-rate').selectOption('18');
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText(item, { exact: true }).first()).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/inventory';
  });
  await page.getByRole('tab', { name: /Stock summary/ }).click();
  const row = page.locator('tr').filter({ hasText: item }).first();
  await expect(row).toBeVisible();
  await expect(row).toContainText(godown);
  await expect(row).toContainText('10');
  await expect(row).toContainText('₹1,000.00');
  await expectNoPageOverflow(page, 'stock 1440');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'stock 1280');

  // The godown tab carries the same ten units.
  await page.getByRole('tab', { name: /Godowns/ }).click();
  const godownRow = page.locator('tr').filter({ hasText: godown }).first();
  await expect(godownRow).toBeVisible();
  await expect(godownRow).toContainText('10');

  await attachConsole(testInfo, log, 'inventory');
  expect(log.pageErrors).toEqual([]);
});
