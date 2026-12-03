import { expect, test } from '@playwright/test';
import {
  attachConsole,
  expectNoPageOverflow,
  readAccount,
  shotPath,
  signIn,
  watchConsole,
} from './helpers';

const account = readAccount();
const stamp = account.stamp;
const run = Date.now().toString(36);

const party = `Mehta Garments ${stamp} ${run}`;
const group = `Delhi debtors ${stamp} ${run}`;
const fullItem = `Inclusive Widget ${stamp} ${run}`;
const alias = `Alias ${stamp} ${run}`;

test.describe.configure({ mode: 'serial' });

test('account master: minimal, all fields, validation, duplicate, inline group, search and edit', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  page.setViewportSize({ width: 1440, height: 900 });

  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await expect(
    page.getByRole('heading', { name: 'Account master', exact: true, level: 2 }),
  ).toBeVisible();

  // Minimal record: only name and group are required.
  await page.getByRole('button', { name: 'New account' }).click();
  await page.locator('#account-name').fill(`Minimal Co ${stamp} ${run}`);
  await page.locator('#account-group').selectOption('debtor');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(`Minimal Co ${stamp} ${run}`, { exact: true })).toBeVisible();

  // Validation: a bad GSTIN, e-mail and mobile are refused with a reason.
  await page.getByRole('button', { name: 'New account' }).click();
  await page.locator('#account-name').fill(`Validation Co ${stamp} ${run}`);
  await page.locator('#account-group').selectOption('creditor');
  await page.locator('#account-gstin').fill('27AAPFU0939F1ZZ');
  await page.locator('#account-email').fill('not-an-email');
  await page.locator('#account-mobile').fill('12345');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/Check character should be/)).toBeVisible();
  await expect(page.getByText('Enter a valid e-mail, for example name@example.in.')).toBeVisible();
  await expect(page.getByText(/Enter a 10-digit Indian mobile number/)).toBeVisible();
  await page.getByRole('button', { name: 'Quit' }).first().click();

  // Inline group from the form, persisted in the same slice as the account.
  await page.getByRole('button', { name: 'New account' }).click();
  await page.locator('#account-name').fill(`Grouped account ${stamp} ${run}`);
  await page.locator('#account-group').selectOption({ label: '+ Create new group…' });
  const groupDialog = page.getByRole('dialog', { name: 'Create ledger group' });
  await groupDialog.locator('#master-create-name').fill(group);
  await groupDialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(groupDialog).toBeHidden();
  await expect(page.locator('#account-group')).toHaveValue(/^custom:/);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(group, { exact: false }).first()).toBeVisible();

  // Full record with every panel that matters to a transaction.
  await page.getByRole('button', { name: 'New account' }).click();
  await expect(page.getByRole('heading', { name: 'Create account master', exact: true })).toBeVisible();
  await page.locator('#account-name').fill(party);
  await page.locator('#account-alias').fill(`Mehta ${stamp} ${run}`);
  await page.locator('#account-print-name').fill(`${party} Pvt Ltd`);
  await page.locator('#account-group').selectOption('debtor');
  await page.locator('#account-opening').fill('25000');
  await page.locator('#account-opening-side').selectOption('cr');
  await page.locator('#account-address1').fill('14, Fashion Street');
  await page.locator('#account-address2').fill('Shivajinagar');
  await page.locator('#account-state').selectOption('27');
  await page.locator('#account-pincode').fill('411001');
  await page.locator('#account-gstin').fill('27AAPFU0939F1ZV');
  await page.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(page.getByText(/Valid GSTIN · Maharashtra/)).toBeVisible();
  await page.locator('#account-pan').fill('AABCM1234K');
  await page.locator('#account-email').fill('accounts@mehta.in');
  await page.locator('#account-mobile').fill('9876543210');
  await page.locator('#account-contact-person').fill('Ravi Mehta');
  await page.locator('#account-bank-name').fill('HDFC Bank');
  await page.locator('#account-bank-account').fill('501000123456');
  await page.locator('#account-ifsc').fill('HDFC0001234');
  await page.locator('#account-notes').fill('Net 30; deliver on Mondays.');
  await expectNoPageOverflow(page, 'account form 1440');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'account form 1280');
  await page.screenshot({ path: shotPath('02-account-form'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(party, { exact: true })).toBeVisible();

  // A duplicate name is refused instead of silently creating a second ledger.
  await page.getByRole('button', { name: 'New account' }).click();
  await page.locator('#account-name').fill(party);
  await page.locator('#account-group').selectOption('debtor');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('An account with this name already exists.')).toBeVisible();
  await page.getByRole('button', { name: 'Quit' }).first().click();

  // Search narrows the list; the full record comes back and can be edited.
  await page.getByLabel('Search accounts').fill(stamp);
  await expect(page.getByText(party, { exact: true })).toBeVisible();
  await expectNoPageOverflow(page, 'account list 1440');
  await page.getByRole('button', { name: `Open ${party}` }).click();
  await expect(page.locator('#account-name')).toHaveValue(party);
  await expect(page.locator('#account-gstin')).toHaveValue('27AAPFU0939F1ZV');
  await expect(page.locator('#account-email')).toHaveValue('accounts@mehta.in');
  await expect(page.locator('#account-bank-name')).toHaveValue('HDFC Bank');
  await expect(page.locator('#account-notes')).toHaveValue('Net 30; deliver on Mondays.');
  await page.locator('#account-alias').fill(`Mehta & Co ${stamp} ${run}`);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(`Mehta & Co ${stamp} ${run}`, { exact: false }).first()).toBeVisible();

  // The new master survives the workspace round-trip.
  await page.waitForTimeout(3500);
  await page.reload();
  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await expect(page.getByText(party, { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'New account' }).click();
  await expect(page.locator('#account-group option').filter({ hasText: group })).toHaveCount(1);
  await page.getByRole('button', { name: 'Quit' }).first().click();

  await attachConsole(testInfo, log, 'account-master');
  expect(log.pageErrors).toEqual([]);
});

test('item master: minimal, duplicate, full, HSN and numeric checks, image, aliases, search and edit', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  page.setViewportSize({ width: 1440, height: 900 });

  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await expect(
    page.getByRole('heading', { name: 'Item master', exact: true, level: 2 }),
  ).toBeVisible();

  // Minimal record.
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(`Minimal Item ${stamp} ${run}`);
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await expect(page.getByText(`Minimal Item ${stamp} ${run}`, { exact: true })).toBeVisible();

  // Duplicate is refused.
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(`Minimal Item ${stamp} ${run}`);
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await expect(page.getByRole('alert')).toContainText('A stock item with this name already exists.');

  // HSN and numeric validation.
  await page.locator('#item-name').fill(`Bad HSN ${stamp} ${run}`);
  await page.locator('#item-hsn').fill('12');
  await page.locator('#item-opening-qty').fill('12.3.4');
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await expect(page.getByRole('alert')).toContainText('HSN / SAC is 4, 6 or 8 digits under GST.');
  await page.locator('#item-hsn').fill('6205');
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await expect(page.getByRole('alert')).toContainText('Opening stock qty must be a number.');
  await page.getByRole('button', { name: 'Quit' }).first().click();

  // Full record: prices, opening stock, aliases, notes, image and tax-inclusive flag.
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(fullItem);
  await page.locator('#item-sku').fill(`INC-${run.slice(0, 4)}`);
  await page.locator('#item-description').fill('Steel water bottle, 1 litre');
  await page.locator('#item-hsn').fill('7323');
  await page.locator('#item-gst-rate').selectOption('18');
  await page.locator('#item-opening-qty').fill('10');
  await page.locator('#item-opening-rate').fill('800');
  await page.locator('#item-sales-price').fill('1180');
  await page.locator('#item-purchase-price').fill('800');
  await page.locator('#item-mrp').fill('1250');

  await page.getByRole('button', { name: 'Multiple Alias' }).click();
  await page.locator('#item-aliases').fill(`${alias}, Bottle ${stamp}`);
  await page.getByRole('button', { name: 'Notes' }).click();
  await page.locator('#item-notes').fill('Stack upright; scratch-prone.');
  await page.getByRole('button', { name: 'Item Image' }).click();
  await page.locator('#item-image-file').setInputFiles('e2e-staging/fixtures/tiny.png');
  await expect(page.getByRole('img', { name: 'Item' })).toBeVisible();
  await page.locator('#item-tax-inclusive-sale').check();
  await expectNoPageOverflow(page, 'item form 1440');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'item form 1280');
  await page.screenshot({ path: shotPath('02-item-form'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await expect(page.getByText(fullItem, { exact: true })).toBeVisible();

  // Search by an alias, open and edit the record.
  await page.getByLabel('Search items').fill(alias);
  await expect(page.getByText(fullItem, { exact: true })).toBeVisible();
  await expectNoPageOverflow(page, 'item list 1440');
  await page.locator('tr').filter({ hasText: fullItem }).getByRole('button', { name: 'Alter' }).click();
  await expect(page.locator('#item-name')).toHaveValue(fullItem);
  await expect(page.locator('#item-hsn')).toHaveValue('7323');
  await expect(page.locator('#item-sales-price')).toHaveValue('1180');
  await page.getByRole('button', { name: 'Multiple Alias' }).click();
  await expect(page.locator('#item-aliases')).toHaveValue(`${alias}, Bottle ${stamp}`);
  await page.getByRole('button', { name: 'Notes' }).click();
  await expect(page.locator('#item-notes')).toHaveValue('Stack upright; scratch-prone.');
  await expect(page.locator('#item-tax-inclusive-sale')).toBeChecked();
  await page.locator('#item-alias').fill(`Bottle ${stamp} ${run}`);
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await expect(page.getByText(`Bottle ${stamp} ${run}`, { exact: false }).first()).toBeVisible();

  // Reload: masters, opening stock and the image are intact.
  await page.waitForTimeout(3500);
  await page.reload();
  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await expect(page.getByText(fullItem, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('10', { exact: true }).first()).toBeVisible();
  await page.locator('tr').filter({ hasText: fullItem }).getByRole('button', { name: 'Alter' }).click();
  await page.getByRole('button', { name: 'Item Image' }).click();
  await expect(page.getByRole('img', { name: 'Item' })).toBeVisible();
  await page.getByRole('button', { name: 'Quit' }).first().click();

  await attachConsole(testInfo, log, 'item-master');
  expect(log.pageErrors).toEqual([]);
});
