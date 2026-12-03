import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    stamp,
    businessName: `Account E2E ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `account-${stamp}@example.in`,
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
  return data;
}

test('create an account master, see it in the list, open it and use it on a voucher', async ({
  page,
}) => {
  const data = await signUp(page);
  const party = `Mehta Garments ${data.stamp}`;

  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await expect(
    page.getByRole('heading', { name: 'Account master', exact: true, level: 2 }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'New account' }).click();
  await expect(page.getByRole('heading', { name: 'Create account master', exact: true })).toBeVisible();

  await page.locator('#account-name').fill(party);
  await page.locator('#account-alias').fill('Mehta');
  await page.locator('#account-print-name').fill(`${party} Pvt Ltd`);
  await page.locator('#account-group').selectOption('debtor');
  await page.locator('#account-opening').fill('25000');
  await page.locator('#account-opening-side').selectOption('cr');
  await page.locator('#account-previous-year').fill('1200');
  await page.locator('#account-previous-year-side').selectOption('dr');
  await page.locator('#account-address1').fill('14, Fashion Street');
  await page.locator('#account-address2').fill('Shivajinagar');
  await page.locator('#account-country').fill('India');
  await page.locator('#account-state').selectOption('27');
  await page.locator('#account-pincode').fill('411001');
  await page.locator('#account-distance').fill('18');
  await page.locator('#account-gstin').fill('27AAPFU0939F1ZV');
  await page.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(page.getByText(/Valid GSTIN · Maharashtra \(27\)/)).toBeVisible();
  await page.locator('#account-pan').fill('AABCM1234K');
  await page.locator('#account-email').fill('accounts@mehta.in');
  await page.locator('#account-mobile').fill('9876543210');
  await page.locator('#account-whatsapp').fill('919876543210');
  await page.locator('#account-contact-person').fill('Ravi Mehta');
  await page.locator('#account-bank-name').fill('HDFC Bank');
  await page.locator('#account-bank-account').fill('501000123456');
  await page.locator('#account-ifsc').fill('HDFC0001234');
  await page.locator('#account-notes').fill('Net 30; deliver on Mondays.');
  await page.getByRole('button', { name: 'Add field' }).click();
  await page.getByLabel('Extra field 1 label').fill('Route');
  await page.getByLabel('Extra field 1 value').fill('West');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Account master', exact: true, level: 2 }),
  ).toBeVisible();
  await expect(page.getByText(party, { exact: true })).toBeVisible();

  // Reload: the account survives the workspace round-trip, then search narrows the list.
  // The cloud writer debounces for 2.5 s, so let that write land before reloading —
  // on a deployed host the reload replaces local state with the stored document.
  await page.waitForTimeout(3500);
  await page.reload();
  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await expect(page.getByText(party, { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Search accounts').fill(data.stamp);
  await expect(page.getByText(party, { exact: true })).toBeVisible();
  await expect(page.getByText('1 shown')).toBeVisible();

  // Open the stored master and check the full field set came back.
  await page.getByRole('button', { name: `Open ${party}` }).click();
  await expect(page.locator('#account-name')).toHaveValue(party);
  await expect(page.locator('#account-gstin')).toHaveValue('27AAPFU0939F1ZV');
  await expect(page.locator('#account-email')).toHaveValue('accounts@mehta.in');
  await expect(page.locator('#account-bank-name')).toHaveValue('HDFC Bank');
  await expect(page.locator('#account-notes')).toHaveValue('Net 30; deliver on Mondays.');
  await page.locator('#account-alias').fill('Mehta & Co');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Mehta & Co', { exact: false }).first()).toBeVisible();

  // The sales voucher offers the new debtor as a party — one model, not a parallel one.
  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.locator('#voucher-party')).toBeVisible();
  await expect(page.locator(`#voucher-parties option[value="${party}"]`)).toHaveCount(1);
});

test('the create-stock-item dialog keeps each keystroke in the field being typed', async ({
  page,
}) => {
  await signUp(page);
  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });

  const itemPicker = page.locator('input[id$="-item"]').first();
  await itemPicker.click();
  await page
    .getByRole('listbox')
    .getByRole('button', { name: '+ Create new stock item…' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Create stock item' });
  await expect(dialog).toBeVisible();

  // Name keeps the initial focus.
  await expect(page.locator('#quick-stock-name')).toBeFocused();

  await page.locator('#quick-stock-sku').click();
  await page.keyboard.type('CS-001');
  await expect(page.locator('#quick-stock-sku')).toHaveValue('CS-001');
  await expect(page.locator('#quick-stock-name')).toHaveValue('');

  await page.locator('#quick-stock-hsn').click();
  await page.keyboard.type('6205');
  await expect(page.locator('#quick-stock-hsn')).toHaveValue('6205');
  await expect(page.locator('#quick-stock-name')).toHaveValue('');

  await page.locator('#quick-stock-rate').click();
  await page.keyboard.type('499');
  await expect(page.locator('#quick-stock-rate')).toHaveValue('499');
  await expect(page.locator('#quick-stock-name')).toHaveValue('');

  await page.locator('#quick-stock-name').click();
  await page.keyboard.type('Cotton shirts');
  await expect(page.locator('#quick-stock-name')).toHaveValue('Cotton shirts');
  await expect(page.locator('#quick-stock-sku')).toHaveValue('CS-001');
  await expect(page.locator('#quick-stock-hsn')).toHaveValue('6205');
});
