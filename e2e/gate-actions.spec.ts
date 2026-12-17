import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

test.describe.configure({ timeout: 180_000 });

async function signUp(page: Page) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(`Gate Actions ${stamp}`);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(`gates-${stamp}@example.in`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 20_000 });
  await cloudStatus.click();
}

async function openVoucher(page: Page) {
  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.locator('#voucher-party')).toBeVisible();
}

async function fillSale(page: Page) {
  await openVoucher(page);
  await page.locator('#voucher-party').fill('Acme Traders');
  await page.locator('input[id$="-ledger"]').first().fill('Sales');
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('input[id$="-rate"]').first().fill('1000');
  await page.locator('select[id$="-gst"]').first().selectOption('18');
}

async function openDaybook(page: Page) {
  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await expect(page.locator('tbody button.font-mono').first()).toBeVisible();
}

async function openVoucherRow(page: Page) {
  const number = (await page.locator('tbody button.font-mono').first().innerText()).trim();
  await page.locator('tbody button.font-mono').first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return { number, dialog };
}

test('the re-approval gate action submits the altered voucher back to review', async ({ page }) => {
  await signUp(page);
  await fillSale(page);
  await page.getByRole('button', { name: 'Post to ledgers' }).click();
  await expect(page.getByText(/posted ·/)).toBeVisible();

  // Walk the voucher through the queue: submit, then approve.
  await openDaybook(page);
  let row = await openVoucherRow(page);
  const { number } = row;
  await row.dialog.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(page.getByText(/submitted for approval/)).toBeVisible();
  row = await openVoucherRow(page);
  await row.dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText(/approved by/)).toBeVisible();

  // Alter the approved voucher: the gate must offer a working submit button.
  row = await openVoucherRow(page);
  await row.dialog.getByRole('button', { name: 'Alter', exact: true }).click();
  await expect(page.locator('#voucher-party')).toBeVisible();
  await expect(page.getByText('Approved voucher altered')).toBeVisible();
  await page.getByRole('button', { name: 'Submit for re-approval' }).click();
  await expect(page.getByText(/back for re-approval/)).toBeVisible();

  // The save really moved it: the day book now shows it awaiting review.
  await openDaybook(page);
  const savedRow = page.getByRole('row').filter({ hasText: number });
  await expect(savedRow.getByText('needs review', { exact: true })).toBeVisible();
});

test('a zero-rated LUT export never trips the tax-lines gate', async ({ page }) => {
  await signUp(page);
  await fillSale(page);

  await page.getByLabel('Supply type').selectOption('export');
  await page.getByRole('checkbox', { name: /Under LUT/ }).check();
  await expect(page.getByText('Zero-rated · tax withheld')).toBeVisible();

  // Withholding tax is the point of LUT: header tax is zero by design, so the
  // line-vs-header comparison must not block the save.
  await expect(page.getByText('Tax total ≠ sum of tax lines')).toBeHidden();
  await page.getByRole('button', { name: 'Post to ledgers' }).click();
  await expect(page.getByText(/posted ·/)).toBeVisible();
});
