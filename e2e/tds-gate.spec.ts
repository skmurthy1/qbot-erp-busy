import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

test.describe.configure({ timeout: 180_000 });

async function signUp(page: Page) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(`TDS Gate ${stamp}`);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(`tds-${stamp}@example.in`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 20_000 });
  await cloudStatus.click();
}

test('the TDS gate action lands on the section picker and clears once chosen', async ({ page }) => {
  await signUp(page);

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.locator('#voucher-party')).toBeVisible();

  await page.getByRole('button', { name: /^Purchase\s*F9$/ }).click();
  await page.locator('#voucher-party').fill('Fixnow IT Services');
  await page.locator('input[id$="-ledger"]').first().fill('Consulting services');
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('input[id$="-rate"]').first().fill('40000');

  const gate = page.getByText('TDS section missing on a chargeable payment');
  await expect(gate).toBeVisible();

  // The gate offers a working action, not dead text: it puts focus on the picker
  // that sits on this same form, so the typed draft is never lost.
  await page.getByRole('button', { name: 'Open the TDS panel' }).click();
  await expect(page.locator('#voucher-tds-section')).toBeFocused();

  // Choosing the section clears the gate; the draft is still on screen.
  await page.locator('#voucher-tds-section').selectOption('194J');
  await expect(gate).toBeHidden();
  await expect(page.locator('#voucher-party')).toHaveValue('Fixnow IT Services');
});

test('certifying no TDS clears the gate and the supplier e-way number is kept', async ({ page }) => {
  await signUp(page);

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.locator('#voucher-party')).toBeVisible();

  await page.getByRole('button', { name: /^Purchase\s*F9$/ }).click();
  await page.locator('#voucher-party').fill('Fixnow IT Services');
  await page.locator('input[id$="-ledger"]').first().fill('Consulting services');
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('input[id$="-rate"]').first().fill('40000');

  const gate = page.getByText('TDS section missing on a chargeable payment');
  await expect(gate).toBeVisible();

  // A bill where TDS genuinely does not apply is certified, not forced into a section.
  const eway = page.locator('#voucher-eway');
  await expect(eway).toBeVisible();
  await eway.fill('123456789012');
  await page.getByLabel(/No TDS applicable on this bill/).check();
  await expect(gate).toBeHidden();

  await page.getByRole('button', { name: 'Post to ledgers' }).click();
  await expect(page.getByText(/posted ·/)).toBeVisible();

  // The certification and the supplier's number survive the save.
  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await page
    .getByRole('row')
    .filter({ hasText: 'Fixnow IT Services' })
    .locator('button.font-mono')
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Alter', exact: true }).click();
  await expect(page.locator('#voucher-eway')).toHaveValue('123456789012');
  await expect(page.getByLabel(/No TDS applicable on this bill/)).toBeChecked();
});
