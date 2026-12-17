import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

test.describe.configure({ timeout: 90_000 });

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    stamp,
    businessName: `Item E2E ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `item-${stamp}@example.in`,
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
  // The workspace-ready card appears once the first cloud copy lands; it covers the page.
  await page
    .getByRole('button', { name: 'Got it' })
    .click({ timeout: 15_000 })
    .catch(() => {});
  return data;
}

test('create and alter a full item master, then let a voucher line pick it up', async ({ page }) => {
  const data = await signUp(page);
  const name = `Handloom scarves ${data.stamp}`;
  const sku = `HS-${data.stamp.slice(0, 5).toUpperCase()}`;
  const description = 'Handloom silk scarf, 180 cm, fringe edge';

  await page.evaluate(() => {
    window.location.hash = '#/erp/inventory';
  });
  await page.getByRole('button', { name: 'Item master' }).click();
  await expect(
    page.getByRole('heading', { name: 'Item master', exact: true, level: 2 }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(name);
  await page.locator('#item-alias').fill('Silk scarf');
  await page.locator('#item-print-name').fill(`${name} (handloom)`);
  await page.locator('#item-group').selectOption('');
  await page.locator('#item-sku').fill(sku.toLowerCase());
  await page.locator('#item-unit').selectOption('Pcs');
  await page.locator('#item-opening-qty').fill('24');
  await page.locator('#item-opening-rate').fill('210');
  await page.locator('#item-opening-value').fill('5040');
  await page.locator('#item-description').fill(description);
  await page.locator('#item-gst-rate').selectOption('12');
  await page.locator('#item-sales-price').fill('245');
  await page.locator('#item-purchase-price').fill('180');
  await page.locator('#item-mrp').fill('299');

  // Validate rejects a bad length and accepts a real HSN.
  await page.locator('#item-hsn').fill('62');
  await page.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(page.getByText('HSN / SAC is 4, 6 or 8 digits under GST.').first()).toBeVisible();
  await page.locator('#item-hsn').fill('6214');
  await page.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(page.getByText('HSN / SAC 6214 looks valid.')).toBeVisible();

  await page.getByRole('button', { name: 'Save item' }).evaluate((element) => (element as HTMLElement).click());
  await expect(page.getByText(`“${name}” is in the item master and ready to pick on a voucher.`)).toBeVisible();
  await expect(page.getByRole('cell', { name: new RegExp(name) })).toBeVisible();

  // The stored master comes back after a reload and the search finds it by alias.
  await page.waitForTimeout(3500);
  await page.reload();
  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByLabel('Search items').fill('Silk scarf');
  await expect(page.getByText(name, { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: 'Alter' }).click();
  await expect(page.locator('#item-name')).toHaveValue(name);
  await expect(page.locator('#item-hsn')).toHaveValue('6214');
  await expect(page.locator('#item-description')).toHaveValue(description);
  await expect(page.locator('#item-sales-price')).toHaveValue('245');
  await page.locator('#item-alias').fill('Silk scarf, stole');
  await page.getByRole('button', { name: 'Save item' }).evaluate((element) => (element as HTMLElement).click());
  await expect(page.getByText('“' + name + '” is saved. Existing vouchers keep the description and rate they carried.')).toBeVisible();

  // Picking the item on a voucher fills description, HSN, unit price and GST rate.
  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  const itemPicker = page.locator('input[id$="-item"]').first();
  await expect(itemPicker).toBeVisible();
  await itemPicker.click();
  await itemPicker.fill(name);
  await itemPicker.press('Enter');
  await expect(page.locator('textarea[id$="-description"]').first()).toHaveValue(description);
  await expect(page.locator('input[id$="-hsn"]').first()).toHaveValue('6214');
  await expect(page.locator('select[id$="-gst"]').first()).toHaveValue('12');
  await expect(page.locator('input[id$="-rate"]').first()).toHaveValue('245');

  await page.locator('input[id$="-qty"]').first().fill('2');
  await page.locator('#voucher-party').fill('Mehta Garments');
  await page.getByRole('button', { name: 'Post to ledgers' }).click();

  const posted = page.getByRole('dialog').filter({ hasText: /posted|saved/i });
  await expect(posted).toBeVisible();
  await posted.getByRole('button', { name: 'Print', exact: true }).click();

  const print = page.getByRole('dialog', { name: 'Print invoice' });
  await expect(print).toBeVisible();
  const preview = page.frameLocator('iframe[title="Invoice print preview"]');
  await expect(preview.getByText(description)).toBeVisible();
  await expect(preview.getByText(/TAX INVOICE|BILL OF SUPPLY/).first()).toBeVisible();

  // All four sheets render, and the choice is remembered as the workspace layout.
  await expect(page.locator('[data-layout-option]')).toHaveCount(4);
  await page.locator('[data-layout-option="retail"]').click();
  await expect(page.locator('[data-layout-option="retail"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(preview.getByText(description)).toBeVisible();
  await page.locator('[data-layout-option="classic"]').click();
  await expect(preview.getByText(description)).toBeVisible();
  await expect(page.locator('[data-layout-option="classic"]')).toHaveAttribute('aria-pressed', 'true');
});

test('print settings apply the saved heading and layout to the voucher preview', async ({ page }) => {
  await signUp(page);

  await page.evaluate(() => {
    window.location.hash = '#/erp/print-settings';
  });
  await expect(
    page.getByRole('heading', { name: 'Print settings', exact: true, level: 2 }),
  ).toBeVisible();

  await page.locator('[data-layout-option="retail"]').click();
  await page.locator('#cfg-heading-mode').selectOption('custom');
  await page.locator('#cfg-custom-heading').fill('CASH MEMO');
  await page.getByRole('switch', { name: 'Print narration' }).click();
  await expect(page.getByRole('switch', { name: 'Print narration' })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await page.getByRole('button', { name: 'Save settings' }).evaluate((element) => (element as HTMLElement).click());
  await expect(page.getByText('Print settings saved.')).toBeVisible();

  // The workspace document holds the settings across a reload.
  await page.waitForTimeout(3500);
  await page.reload();
  await page.evaluate(() => {
    window.location.hash = '#/erp/print-settings';
  });
  await expect(page.locator('[data-layout-option="retail"]')).toHaveAttribute(
    'aria-pressed',
    'true',
    { timeout: 20_000 },
  );
  await expect(page.locator('#cfg-heading-mode')).toHaveValue('custom');
  await expect(page.locator('#cfg-custom-heading')).toHaveValue('CASH MEMO');
  await expect(page.getByRole('switch', { name: 'Print narration' })).toHaveAttribute(
    'aria-checked',
    'false',
  );

  // A posted voucher prints through the same saved settings. The item carries opening
  // stock so the sale does not trip the negative-stock save gate.
  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill('Linen shirts');
  await page.locator('#item-sku').fill('LS-001');
  await page.locator('#item-description').fill('Mens cotton shirt, 40s');
  await page.locator('#item-opening-qty').fill('10');
  await page.locator('#item-sales-price').fill('420');
  await page.locator('#item-hsn').fill('6205');
  await page.locator('#item-gst-rate').selectOption('18');
  await page.getByRole('button', { name: 'Save item' }).evaluate((element) => (element as HTMLElement).click());
  await expect(page.getByText('“Linen shirts” is in the item master and ready to pick on a voucher.')).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  const itemPicker = page.locator('input[id$="-item"]').first();
  await itemPicker.click();
  await itemPicker.fill('Linen shirts');
  await itemPicker.press('Enter');
  await expect(page.locator('textarea[id$="-description"]').first()).toHaveValue(
    'Mens cotton shirt, 40s',
  );
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('#voucher-party').fill('Mehta Garments');
  await page.getByRole('button', { name: 'Post to ledgers' }).click();

  const posted = page.getByRole('dialog').filter({ hasText: /posted|saved/i });
  await posted.getByRole('button', { name: 'Print', exact: true }).click();
  const print = page.getByRole('dialog', { name: 'Print invoice' });
  await expect(print).toBeVisible();
  await expect(page.locator('[data-layout-option="retail"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const preview = page.frameLocator('iframe[title="Invoice print preview"]');
  await expect(preview.getByText('CASH MEMO')).toBeVisible();
  await expect(preview.getByText('Mens cotton shirt, 40s')).toBeVisible();
});
