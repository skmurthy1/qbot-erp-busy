import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

async function signUp(page: Page) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(`Tax Mode E2E ${stamp}`);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(`tax-${stamp}@example.in`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 20_000 });
  await cloudStatus.click();
}

test('tax mode follows the place of supply, the party and its GSTIN both ways', async ({
  page,
}) => {
  await signUp(page);

  // A Karnataka debtor with no GSTIN: the party master alone must drive the mode.
  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await page.getByRole('button', { name: 'New account' }).click();
  await page.locator('#account-name').fill('Karnataka Buyer');
  await page.locator('#account-group').selectOption('debtor');
  await page.locator('#account-state').selectOption('29');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Karnataka Buyer', { exact: true }).first()).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.locator('#voucher-party')).toBeVisible();

  await page.locator('input[id$="-ledger"]').first().fill('Consulting services');
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('input[id$="-rate"]').first().fill('1000');
  await page.locator('select[id$="-gst"]').first().selectOption('18');

  const supply = page.getByLabel('Supply type');
  const totals = page.locator('aside').filter({ hasText: 'totals' });

  // Place of supply is the company's state (Maharashtra). The Karnataka party master makes
  // it inter-state before any GSTIN is typed.
  await page.locator('#voucher-party').fill('Karnataka Buyer');
  await expect(supply).toHaveValue('inter');
  await expect(page.getByText('Inter-state · Maharashtra · IGST')).toBeVisible();
  await expect(totals.getByText('₹180.00', { exact: true })).toBeVisible();

  // A Maharashtra GSTIN typed on the voucher wins over the party master: inter → intra.
  await page.locator('#voucher-gstin').fill('27AAPFU0939F1ZV');
  await expect(supply).toHaveValue('intra');
  await expect(page.getByText('Intra-state · Maharashtra · CGST + SGST')).toBeVisible();
  await expect(totals.getByText('CGST', { exact: true })).toBeVisible();
  await expect(totals.getByText('SGST', { exact: true })).toBeVisible();
  await expect(totals.getByText('₹90.00')).toHaveCount(2);

  // Clearing it falls back to the party master → inter again.
  await page.locator('#voucher-gstin').fill('');
  await expect(supply).toHaveValue('inter');

  // A Karnataka GSTIN with a Karnataka place of supply is intra-state: inter → intra.
  await page.locator('#voucher-gstin').fill('29AAGCB7383J1Z4');
  await expect(supply).toHaveValue('inter');
  await page.locator('#voucher-place').selectOption('29');
  await expect(supply).toHaveValue('intra');
  await expect(page.getByText('Intra-state · Karnataka · CGST + SGST')).toBeVisible();
  await expect(totals.getByText('₹90.00')).toHaveCount(2);

  // A manual inter-state override must not stick once the inputs are changed again.
  await supply.selectOption('inter');
  await expect(page.getByText('Inter-state · Karnataka · IGST')).toBeVisible();
  await page.locator('#voucher-place').selectOption('07');
  await expect(page.getByText('Inter-state · Delhi · IGST')).toBeVisible();
  await page.locator('#voucher-place').selectOption('29');
  await expect(page.getByText('Intra-state · Karnataka · CGST + SGST')).toBeVisible();
  await expect(totals.getByText('₹90.00')).toHaveCount(2);

  // And the mirror: a stale intra-state override must not survive a place-of-supply change.
  await supply.selectOption('intra');
  await page.locator('#voucher-place').selectOption('07');
  await expect(supply).toHaveValue('inter');
  await expect(page.getByText('Inter-state · Delhi · IGST')).toBeVisible();
  await expect(totals.getByText('₹180.00', { exact: true })).toBeVisible();
  await page.locator('#voucher-place').selectOption('29');
  await expect(page.getByText('Intra-state · Karnataka · CGST + SGST')).toBeVisible();
});
