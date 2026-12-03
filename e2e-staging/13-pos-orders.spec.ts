import { expect, test } from '@playwright/test';
import { attachConsole, expectNoPageOverflow, signIn, watchConsole } from './helpers';

const run = Date.now().toString(36);

test('a POS counter sale and a converted order both reach the day book', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  page.setViewportSize({ width: 1440, height: 900 });

  const item = `Counter widget ${run}`;
  const party = `Walk-in ${run}`;

  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await expect(
    page.getByRole('heading', { name: 'Item master', exact: true, level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(item);
  await page.locator('#item-hsn').fill('7325');
  await page.locator('#item-opening-qty').fill('5');
  await page.locator('#item-opening-rate').fill('100');
  await page.locator('#item-gst-rate').selectOption('18');
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText(item, { exact: true }).first()).toBeVisible();

  // One tap on the tile, one on Settle: a sale plus its cash receipt, ₹1,180 in all.
  await page.evaluate(() => {
    window.location.hash = '#/erp/pos';
  });
  await expect(
    page.getByRole('heading', { name: 'POS billing', exact: true, level: 1 }),
  ).toBeVisible();
  await page.getByPlaceholder('Name, SKU or HSN').fill(item);
  await page.getByRole('button', { name: new RegExp(item) }).click();
  await page.getByLabel(`Quantity of ${item}`).fill('10');
  await expect(page.getByText('₹1,000.00').first()).toBeVisible();
  await expect(page.getByText('₹90.00').first()).toBeVisible();
  await expect(page.getByText('₹1,180.00').first()).toBeVisible();
  await page.getByRole('button', { name: 'Settle', exact: true }).click();
  const lastBill = page.getByText(/^Last: /);
  await expect(lastBill).toBeVisible();
  const billText = await lastBill.innerText();
  const billNumber = billText.match(/Last:\s*(\S+)/)?.[1] ?? '';
  expect(billNumber).not.toBe('');
  await expectNoPageOverflow(page, 'pos 1440');

  // A quotation with the same item, converted with the row action.
  await page.evaluate(() => {
    window.location.hash = '#/erp/orders';
  });
  await expect(
    page.getByRole('heading', { name: 'Orders & challans', exact: true, level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'New order' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Create order document' });
  await expect(dialog).toBeVisible();
  await dialog.locator('#order-party').fill(party);
  const itemSelect = dialog.locator('select[id$="-item"]');
  const itemOption = (await itemSelect.locator('option').allTextContents()).find((text) =>
    text.includes(item),
  );
  if (!itemOption) throw new Error(`No order option for ${item}`);
  await itemSelect.selectOption({ label: itemOption });
  await dialog.locator('input[id$="-qty"]').fill('2');
  await dialog.getByRole('button', { name: /^Save quotation$/ }).click();
  await expect(dialog).toBeHidden();
  const orderRow = page.locator('tr').filter({ hasText: party }).first();
  await expect(orderRow).toBeVisible();
  await expect(orderRow).toContainText('Quotation');
  await expect(orderRow).toContainText('₹236');
  await orderRow.getByRole('button', { name: /Convert .* to voucher/ }).click();
  await expect(page.getByText(/billed as/)).toBeVisible();

  // Day book carries the POS sale, its receipt and the converted order.
  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await expect(page.getByRole('heading', { name: 'Day book', exact: true, level: 1 })).toBeVisible();
  const dayBook = page.locator('tr').filter({ hasText: billNumber }).first();
  await expect(dayBook).toBeVisible();
  await expect(page.locator('tr').filter({ hasText: 'Counter sale' }).first()).toBeVisible();
  await expect(page.locator('tr').filter({ hasText: party }).first()).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'orders 1280');

  await attachConsole(testInfo, log, 'pos-orders');
  expect(log.pageErrors).toEqual([]);
});
