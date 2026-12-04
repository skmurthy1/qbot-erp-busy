import { expect, test, type Dialog, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

test.describe.configure({ timeout: 180_000 });

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    stamp,
    businessName: `Guard Books ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `guard-${stamp}@example.in`,
  };
}

async function signUp(page: Page) {
  const data = details();
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(data.businessName);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(data.mobile);
  await page.getByLabel('Email').fill(data.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 20_000 });
  await cloudStatus.click();
  await page
    .getByRole('button', { name: 'Got it' })
    .click({ timeout: 15_000 })
    .catch(() => {});
  return data;
}

async function openCompanies(page: Page) {
  await page.locator('button[title="Select company (F3)"]').click();
  return page.getByRole('dialog', { name: 'Select company' });
}

async function createSecondCompany(page: Page, name: string) {
  const dialog = await openCompanies(page);
  await dialog.getByRole('button', { name: 'Create new company' }).click();
  await dialog.locator('#company-name').fill(name);
  await dialog.locator('#company-gstin').fill('27AAPFU0939F1ZV');
  await dialog.locator('#company-fy-start').fill('2025-04-01');
  await dialog.locator('#company-state').selectOption('27');
  await dialog.getByRole('button', { name: 'Create company' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('aside').getByText(name, { exact: true })).toBeVisible();
}

async function openVoucher(page: Page) {
  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.locator('#voucher-party')).toBeVisible();
}

test('an unsaved voucher is guarded on company switch and on reload', async ({ page }) => {
  const data = await signUp(page);
  const companyB = `Guard Second ${data.stamp}`;
  await createSecondCompany(page, companyB);

  // The second company is active. Type a party into the voucher form but do not save.
  await openVoucher(page);
  await page.locator('#voucher-party').click();
  await page.locator('#voucher-party').fill('Unsaved Buyer');
  await expect(page.locator('#voucher-party')).toHaveValue('Unsaved Buyer');
  await page.waitForTimeout(150);

  // Switching company asks first. Refusing keeps both the company and the typing.
  const companyDialog = await openCompanies(page);
  const messages: string[] = [];
  page.once('dialog', async (dialog: Dialog) => {
    messages.push(`${dialog.type()}:${dialog.message()}`);
    await dialog.dismiss();
  });
  await companyDialog.getByText(data.businessName, { exact: true }).click();
  await expect.poll(() => messages.length).toBe(1);
  expect(messages[0]).toContain('confirm:');
  expect(messages[0]).toMatch(/unsaved changes/i);
  await expect(page.locator('aside').getByText(companyB, { exact: true })).toBeVisible();
  await expect(page.locator('#voucher-party')).toHaveValue('Unsaved Buyer');

  // Accepting the same prompt completes the switch.
  page.once('dialog', async (dialog: Dialog) => dialog.accept());
  await companyDialog.getByText(data.businessName, { exact: true }).click();
  await expect(page.locator('aside').getByText(data.businessName, { exact: true })).toBeVisible({
    timeout: 20_000,
  });

  // A clean form reloads without a beforeunload prompt.
  await openVoucher(page);
  await page.locator('#voucher-party').click();
  const cleanDialogs: string[] = [];
  const cleanHandler = (dialog: Dialog) => {
    cleanDialogs.push(dialog.type());
    void dialog.dismiss();
  };
  page.on('dialog', cleanHandler);
  await page.reload({ waitUntil: 'domcontentloaded' });
  page.off('dialog', cleanHandler);
  await expect(page.locator('#voucher-party')).toHaveValue('', { timeout: 20_000 });
  expect(cleanDialogs).not.toContain('beforeunload');

  // A dirty form asks before the reload; accepting lets the page go.
  await page.locator('#voucher-party').click();
  await page.locator('#voucher-party').fill('Reload Buyer');
  await expect(page.locator('#voucher-party')).toHaveValue('Reload Buyer');
  await page.waitForTimeout(150);

  const dirtyDialogs: string[] = [];
  const dirtyHandler = (dialog: Dialog) => {
    dirtyDialogs.push(dialog.type());
    void dialog.accept();
  };
  page.on('dialog', dirtyHandler);
  await page.reload({ waitUntil: 'domcontentloaded' });
  page.off('dialog', dirtyHandler);
  expect(dirtyDialogs).toContain('beforeunload');
  await expect(page.locator('#voucher-party')).toHaveValue('', { timeout: 20_000 });

  // The reloaded (clean) form switches company without a prompt.
  const unexpected: string[] = [];
  const unexpectedHandler = (dialog: Dialog) => {
    unexpected.push(dialog.type());
    void dialog.dismiss();
  };
  const secondDialog = await openCompanies(page);
  page.on('dialog', unexpectedHandler);
  await secondDialog.getByText(companyB, { exact: true }).click();
  page.off('dialog', unexpectedHandler);
  await expect(page.locator('aside').getByText(companyB, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  expect(unexpected).toEqual([]);
});
