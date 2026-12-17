import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

test.describe.configure({ timeout: 120_000 });

function details(prefix: string) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    stamp,
    businessName: `${prefix} E2E ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `${prefix.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${stamp}@example.in`,
  };
}

async function signUp(page: Page, prefix: string) {
  const data = details(prefix);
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

test('create a ledger group from the Account Master picker and reuse it', async ({ page }) => {
  const data = await signUp(page, 'Picker account');
  const group = `Delhi debtors ${data.stamp}`;

  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await page.getByRole('button', { name: 'New account' }).click();
  await page.locator('#account-name').fill(`Grouped account ${data.stamp}`);

  await page.locator('#account-group').selectOption({ label: '+ Create new group…' });
  const dialog = page.getByRole('dialog', { name: 'Create ledger group' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#master-create-name')).toBeFocused();
  await dialog.locator('#master-create-name').fill(group);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog).toBeHidden();

  const selectedValue = await page.locator('#account-group').inputValue();
  expect(selectedValue.startsWith('custom:')).toBeTruthy();
  const selectedLabel = await page
    .locator('#account-group')
    .evaluate((element) => (element as HTMLSelectElement).selectedOptions[0]?.textContent ?? '');
  expect(selectedLabel).toContain(group);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(group, { exact: false }).first()).toBeVisible();

  // The custom group survives the workspace round-trip and is offered on the next account.
  await page.waitForTimeout(3500);
  await page.reload();
  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await page.getByRole('button', { name: 'New account' }).click();
  await expect(
    page.locator('#account-group option').filter({ hasText: group }),
  ).toHaveCount(1);
});

test('create an item group, unit and tax category from the Item Master pickers', async ({
  page,
}) => {
  const data = await signUp(page, 'Picker item');
  const group = `Accessories ${data.stamp}`;
  const unit = `Carton ${data.stamp}`;
  const category = `Luxury ${data.stamp}`;
  const item = `Packed shirts ${data.stamp}`;

  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(item);
  await page.locator('#item-sku').fill(`PK-${data.stamp.slice(0, 5)}`);
  await page.locator('#item-description').fill('Packed cotton shirts, 40s');
  await page.locator('#item-hsn').fill('6205');
  await page.locator('#item-opening-qty').fill('6');
  await page.locator('#item-sales-price').fill('450');

  await page.locator('#item-group').selectOption({ label: '+ Create new group…' });
  let dialog = page.getByRole('dialog', { name: 'Create item group' });
  await dialog.locator('#master-create-name').fill(group);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('#item-group')).toHaveValue(group);

  await page.locator('#item-unit').selectOption({ label: '+ Create new unit…' });
  dialog = page.getByRole('dialog', { name: 'Create unit of measure' });
  await dialog.locator('#master-create-name').fill(unit);
  await dialog.locator('#master-create-code').fill('CTN');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('#item-unit')).toHaveValue(unit);

  await page.locator('#item-tax-category').selectOption({ label: '+ Create new tax category…' });
  dialog = page.getByRole('dialog', { name: 'Create tax category' });
  await dialog.locator('#master-create-name').fill(category);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('#item-tax-category')).toHaveValue(category);

  await page
    .getByRole('button', { name: 'Save item' })
    .evaluate((element) => (element as HTMLElement).click());
  await expect(page.getByText(new RegExp(item)).first()).toBeVisible();

  // The three new master values come back after a reload, ready on the next item.
  await page.waitForTimeout(3500);
  await page.reload();
  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByRole('button', { name: 'New item' }).click();
  await expect(page.locator('#item-group option').filter({ hasText: group })).toHaveCount(1);
  await expect(page.locator('#item-unit option').filter({ hasText: unit })).toHaveCount(1);
  await expect(page.locator('#item-tax-category option').filter({ hasText: category })).toHaveCount(
    1,
  );
});

test('create the party account and stock item on the voucher, then post and reload', async ({
  page,
}) => {
  const data = await signUp(page, 'Picker voucher');
  const party = `Walk-in buyer ${data.stamp}`;
  const item = `Quick scarf ${data.stamp}`;

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });

  // Party Name is a searchable combobox with a pinned create row.
  const partyPicker = page.locator('#voucher-party');
  await partyPicker.click();
  await page
    .getByRole('listbox')
    .getByRole('button', { name: '+ Create new account…' })
    .click();
  let dialog = page.getByRole('dialog', { name: 'Create account' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#master-create-name')).toBeFocused();
  await dialog.locator('#master-create-name').fill(party);
  await dialog.getByRole('button', { name: 'Create & select' }).click();
  await expect(dialog).toBeHidden();
  await expect(partyPicker).toHaveValue(party);

  // The item picker opens the quick-create dialog, which stores the item and fills the line.
  const itemPicker = page.locator('input[id$="-item"]').first();
  await itemPicker.click();
  await page
    .getByRole('listbox')
    .getByRole('button', { name: '+ Create new stock item…' })
    .click();
  dialog = page.getByRole('dialog', { name: 'Create stock item' });
  await dialog.locator('#quick-stock-name').fill(item);
  await dialog.locator('#quick-stock-sku').fill(`QS-${data.stamp.slice(0, 5)}`);
  await dialog.locator('#quick-stock-description').fill('Handloom scarf, fringe edge');
  await dialog.locator('#quick-stock-hsn').fill('6214');
  await dialog.locator('#quick-stock-rate').fill('400');
  await dialog.getByRole('button', { name: 'Create & add' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('textarea[id$="-description"]').first()).toHaveValue(
    'Handloom scarf, fringe edge',
  );

  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.getByRole('button', { name: 'Post to ledgers' }).click();
  // The item was created with no opening stock; acknowledge that gate once and post.
  const allowOnce = page.getByRole('button', { name: 'Allow once' });
  if (await allowOnce.isVisible().catch(() => false)) {
    await allowOnce.click();
    await page.getByRole('button', { name: 'Post to ledgers' }).click();
  }
  await expect(page.getByRole('dialog').filter({ hasText: /posted/i })).toBeVisible();

  // Both masters persist and stay selectable elsewhere after a reload.
  await page.waitForTimeout(3500);
  await page.reload();
  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await page.getByLabel('Search accounts').fill(data.stamp);
  await expect(page.getByText(party, { exact: true })).toBeVisible({ timeout: 20_000 });

  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByLabel('Search items').fill(data.stamp);
  await expect(page.getByText(item, { exact: true })).toBeVisible({ timeout: 20_000 });
});

test('creating a group with a duplicate name is refused in the picker prompt', async ({
  page,
}) => {
  await signUp(page, 'Picker dupe');
  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await page.getByRole('button', { name: 'New account' }).click();
  await page.locator('#account-group').selectOption({ label: '+ Create new group…' });
  const dialog = page.getByRole('dialog', { name: 'Create ledger group' });
  await dialog.locator('#master-create-name').fill('Sundry debtors');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog.getByText('Sundry debtors already exists.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});
