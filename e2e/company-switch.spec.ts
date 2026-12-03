import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

test.describe.configure({ timeout: 120_000 });

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    stamp,
    businessName: `Company A ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `company-${stamp}@example.in`,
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

async function createItem(page: Page, name: string, sku: string) {
  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(name);
  await page.locator('#item-sku').fill(sku);
  await page.locator('#item-description').fill(`${name} description`);
  await page.locator('#item-hsn').fill('6205');
  await page.locator('#item-opening-qty').fill('4');
  await page.locator('#item-sales-price').fill('199');
  await page
    .getByRole('button', { name: 'Save item' })
    .evaluate((element) => (element as HTMLElement).click());
  await expect(page.getByText(new RegExp(name)).first()).toBeVisible();
}

async function openCompanies(page: Page) {
  await page.locator('button[title="Select company (F3)"]').click();
  await expect(page.getByRole('dialog', { name: 'Select company' })).toBeVisible();
}

test('create a second company, keep the books apart, and switch back after a reload', async ({
  page,
}) => {
  const data = await signUp(page);
  const companyB = `Company B ${data.stamp}`;
  const itemA = `Alpha item ${data.stamp}`;
  const itemB = `Beta item ${data.stamp}`;

  await createItem(page, itemA, `AA-${data.stamp.slice(0, 5)}`);

  // F3 opens a searchable list with the create form.
  await openCompanies(page);
  const dialog = page.getByRole('dialog', { name: 'Select company' });
  await dialog.locator('#company-search').fill(data.stamp);
  await expect(dialog.getByText(data.businessName, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Create new company' }).click();

  // The short code is suggested from the name; a bad GSTIN is refused.
  await dialog.locator('#company-name').fill(companyB);
  await expect(dialog.locator('#company-code')).toHaveValue('CBM');
  await dialog.locator('#company-gstin').fill('27BAD');
  await dialog.getByRole('button', { name: 'Create company' }).click();
  await expect(dialog.getByText('GSTIN must look like 27AABCS1429B1Z1.')).toBeVisible();
  await dialog.locator('#company-gstin').fill('27AAPFU0939F1ZV');
  await dialog.locator('#company-fy-start').fill('2025-04-01');
  await dialog.locator('#company-state').selectOption('27');
  await dialog.getByRole('button', { name: 'Create company' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('aside').getByText(companyB, { exact: true })).toBeVisible();
  await expect(page.locator('aside').getByText('GSTIN 27AAPFU0939F1ZV')).toBeVisible();

  // The new company starts with empty books and can create its own masters.
  await createItem(page, itemB, `BB-${data.stamp.slice(0, 5)}`);
  await page.getByLabel('Search items').fill(data.stamp);
  await expect(page.getByText(itemB, { exact: true })).toBeVisible();
  await expect(page.getByText(itemA, { exact: true })).toHaveCount(0);

  // A duplicate short code is refused before anything is created.
  await openCompanies(page);
  await dialog.getByRole('button', { name: 'Create new company' }).click();
  await dialog.locator('#company-name').fill(`Company C ${data.stamp}`);
  await dialog.locator('#company-code').fill('CBM');
  await dialog.getByRole('button', { name: 'Create company' }).click();
  await expect(dialog.getByText('CBM is already used by another company.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // Switching back shows the first company's item and not the second's.
  await expect(dialog.getByText('Current', { exact: true })).toBeVisible();
  await dialog.getByText(data.businessName, { exact: true }).click();
  await expect(page.locator('aside').getByText(data.businessName, { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByLabel('Search items').fill(data.stamp);
  await expect(page.getByText(itemA, { exact: true })).toBeVisible();
  await expect(page.getByText(itemB, { exact: true })).toHaveCount(0);

  // A reload keeps the company that was last open and its own books.
  await page.waitForTimeout(3500);
  await page.reload();
  await expect(page.locator('aside').getByText(data.businessName, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByLabel('Search items').fill(data.stamp);
  await expect(page.getByText(itemA, { exact: true })).toBeVisible();

  // Switching to B after the reload still shows only B's books.
  await openCompanies(page);
  await dialog.getByText(companyB, { exact: true }).click();
  await expect(page.locator('aside').getByText(companyB, { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByLabel('Search items').fill(data.stamp);
  await expect(page.getByText(itemB, { exact: true })).toBeVisible();
  await expect(page.getByText(itemA, { exact: true })).toHaveCount(0);
});
