import { expect, test, type Page } from '@playwright/test';
import {
  attachConsole,
  expectNoPageOverflow,
  readAccount,
  shotPath,
  signIn,
  watchConsole,
} from './helpers';

const account = readAccount();
const run = Date.now().toString(36);

async function acceptWithGate(page: Page) {
  await page.locator('h2').first().click();
  await page.keyboard.press('Control+a');
  const posted = page.getByRole('dialog').filter({ hasText: /posted/i });
  if (await posted.isVisible({ timeout: 1500 }).catch(() => false)) return;
  const allow = page.getByRole('button', { name: 'Allow once' });
  if (await allow.isVisible({ timeout: 1500 }).catch(() => false)) {
    await allow.click();
    await page.keyboard.press('Control+a');
  }
}

test.describe.configure({ mode: 'serial' });

test('sales voucher: pickers, lines, GST modes, shortcuts, numbering, ledger and outstanding', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  page.setViewportSize({ width: 1440, height: 900 });

  const party = `Walk-in buyer ${run}`;
  const item = `Quick scarf ${run}`;

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.getByRole('heading', { name: 'Sales voucher', exact: true })).toBeVisible();

  // F2 puts the keyboard on the date; F8/F9 switch the voucher type.
  await page.locator('h2').first().click();
  await page.keyboard.press('F2');
  await expect(page.locator('#voucher-date')).toBeFocused();
  await page.locator('h2').first().click();
  await page.keyboard.press('F9');
  await expect(page.getByRole('heading', { name: 'Purchase voucher', exact: true })).toBeVisible();
  await page.keyboard.press('F8');
  await expect(page.getByRole('heading', { name: 'Sales voucher', exact: true })).toBeVisible();

  // Party Name is a searchable combobox whose create row stores a real ledger.
  const partyPicker = page.locator('#voucher-party');
  await partyPicker.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.getByRole('listbox').getByRole('button', { name: '+ Create new account…' }).click();
  let dialog = page.getByRole('dialog', { name: 'Create account' });
  await expect(dialog).toBeVisible();
  await dialog.locator('#master-create-name').fill(party);
  await dialog.getByRole('button', { name: 'Create & select' }).click();
  await expect(dialog).toBeHidden();
  await expect(partyPicker).toHaveValue(party);

  // Item picker quick-add: the values typed in the prompt land on the line.
  const itemPicker = page.locator('input[id$="-item"]').first();
  await itemPicker.click();
  await page.getByRole('listbox').getByRole('button', { name: '+ Create new stock item…' }).click();
  dialog = page.getByRole('dialog', { name: 'Create stock item' });
  await dialog.locator('#quick-stock-name').fill(item);
  await dialog.locator('#quick-stock-sku').fill(`QS-${run.slice(0, 4)}`);
  await dialog.locator('#quick-stock-description').fill('Handloom scarf, fringe edge');
  await dialog.locator('#quick-stock-hsn').fill('6214');
  await dialog.locator('#quick-stock-rate').fill('400');
  await dialog.locator('#quick-stock-gst').selectOption('18');
  await dialog.getByRole('button', { name: 'Create & add' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('textarea[id$="-description"]').first()).toHaveValue(
    'Handloom scarf, fringe edge',
  );
  await expect(page.locator('input[id$="-hsn"]').first()).toHaveValue('6214');
  await expect(page.locator('input[id$="-rate"]').first()).toHaveValue('400');
  await expect(page.locator('select[id$="-gst"]').first()).toHaveValue('18');
  await page.locator('input[id$="-qty"]').first().fill('2');

  // Adding and removing lines, and the line-table undo stack.
  await page.getByRole('button', { name: 'Add line' }).click();
  await expect(page.locator('input[id$="-item"]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove line 2' }).click();
  await expect(page.locator('input[id$="-item"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.locator('h2').first().click();
  await page.keyboard.press('Control+z');
  await expect(page.locator('input[id$="-item"]')).toHaveCount(1);

  // The description is mandatory on a service line (a stock line inherits the item
  // master's description). Acknowledge the stock gate first, then the blank line stops
  // the save with its reason; filling it and removing the row lets the sale continue.
  const allowOnce = page.getByRole('button', { name: 'Allow once' });
  if (await allowOnce.isVisible().catch(() => false)) await allowOnce.click();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.locator('input[id$="-ledger"]').first().fill('Consulting services');
  await page.locator('input[id$="-qty"]').nth(1).fill('1');
  await page.locator('input[id$="-rate"]').nth(1).fill('100');
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'Add an item description on every line — it prints on the invoice.',
  );
  await page.locator('textarea[id$="-description"]').nth(1).fill('Temporary service line');
  await page.getByRole('button', { name: 'Remove line 2' }).click();
  await expect(page.locator('textarea[id$="-description"]')).toHaveCount(1);

  // GST follows the party GSTIN and the place of supply both ways.
  const supply = page.getByLabel('Supply type');
  const totals = page.locator('aside').filter({ hasText: 'totals' });
  await page.locator('#voucher-gstin').fill('29AAGCB7383J1Z4');
  await expect(supply).toHaveValue('inter');
  await expect(page.getByText('Inter-state · Maharashtra · IGST')).toBeVisible();
  await expect(totals.getByText('₹144.00', { exact: true })).toBeVisible();
  await page.locator('#voucher-place').selectOption('29');
  await expect(supply).toHaveValue('intra');
  await expect(page.getByText('Intra-state · Karnataka · CGST + SGST')).toBeVisible();
  await expect(totals.getByText('₹72.00')).toHaveCount(2);
  await page.locator('#voucher-place').selectOption('27');
  await expect(supply).toHaveValue('inter');
  await expect(page.getByText('Inter-state · Maharashtra · IGST')).toBeVisible();
  await page.locator('#voucher-gstin').fill('27AAPFU0939F1ZV');
  await expect(supply).toHaveValue('intra');
  await expect(page.getByText('Intra-state · Maharashtra · CGST + SGST')).toBeVisible();
  await expect(totals.getByText('₹72.00')).toHaveCount(2);
  await expectNoPageOverflow(page, 'voucher 1440');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'voucher 1280');
  await page.screenshot({ path: shotPath('03-voucher'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  // Ctrl+A accepts; a negative-stock gate can be acknowledged once, as on screen.
  await page.locator('#voucher-narration').fill(`Scarf sale ${run}`);
  await acceptWithGate(page);
  const posted = page.getByRole('dialog').filter({ hasText: /posted/i });
  await expect(posted).toBeVisible();
  const firstText = await posted.innerText();
  const firstNumber = firstText.match(/SAL\/[0-9A-Z/.-]+/)?.[0] ?? '';
  expect(firstNumber).toMatch(/^SAL\//);
  await expect(posted.getByText(/Balanced ledger entries are in the day book/)).toBeVisible();

  // A second voucher takes the next number in the same series.
  await posted.getByRole('button', { name: 'New voucher' }).click();
  await expect(posted).toBeHidden();
  await expect(page.getByRole('heading', { name: 'New voucher' })).toBeVisible();
  await page.locator('#voucher-party').fill(party);
  const partyOption = page.getByRole('option', { name: party, exact: true });
  if (await partyOption.isVisible({ timeout: 1500 }).catch(() => false)) {
    await partyOption.click();
  } else {
    await page.locator('#voucher-party').press('Enter');
  }
  await expect(page.locator('#voucher-party')).toHaveValue(party);
  await page.locator('input[id$="-ledger"]:visible').first().fill('Consulting services');
  await page.locator('textarea[id$="-description"]:visible').first().fill('Advisory retainer');
  await page.locator('input[id$="-qty"]:visible').first().fill('1');
  await page.locator('input[id$="-rate"]:visible').first().fill('500');
  await expect(page.locator('#voucher-party')).toHaveValue(party);
  await page.locator('select[id$="-gst"]:visible').first().selectOption('18');
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  const posted2 = page.getByRole('dialog').filter({ hasText: /posted/i });
  await expect(posted2).toBeVisible();
  const secondText = await posted2.innerText();
  const secondNumber = secondText.match(/SAL\/[0-9A-Z/.-]+/)?.[0] ?? '';
  expect(Number(secondNumber.split('/').pop())).toBe(Number(firstNumber.split('/').pop()) + 1);
  await posted2.getByRole('link', { name: 'View day book' }).click();

  // Ledger balances and bill-wise outstanding both carry the two postings: 944 + 590.
  await page.evaluate(() => {
    window.location.hash = '#/erp/ledgers';
  });
  await page.getByLabel('Search ledgers').fill(party);
  await expect(page.getByText(party).first()).toBeVisible();
  await expect(page.getByText('Dr ₹1,534').first()).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = '#/erp/bills';
  });
  await page.getByLabel('Filter bills').fill(party);
  await expect(page.getByText(party).first()).toBeVisible();
  await expect(page.getByText('₹944.00').first()).toBeVisible();
  await expect(page.getByText('₹590.00').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Ageing' }).click();
  await expect(page.getByText(party).first()).toBeVisible();
  await expect(page.getByText('₹1,534', { exact: true }).first()).toBeVisible();
  await expectNoPageOverflow(page, 'outstanding 1440');

  await attachConsole(testInfo, log, 'voucher');
  expect(log.pageErrors).toEqual([]);
});

test('tax-inclusive item prices become the taxable rate on the voucher', async ({ page }, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  const item = `Incl bottle ${run}`;

  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(item);
  await page.locator('#item-description').fill('Insulated bottle, 750 ml');
  await page.locator('#item-hsn').fill('7323');
  await page.locator('#item-gst-rate').selectOption('18');
  await page.locator('#item-opening-qty').fill('20');
  await page.locator('#item-sales-price').fill('1180');
  await page.locator('#item-tax-inclusive-sale').check();
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await expect(page.getByText(item, { exact: true })).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await page.locator('#voucher-party').fill(`Inclusive buyer ${run}`);
  const itemPicker = page.locator('input[id$="-item"]').first();
  await itemPicker.click();
  await itemPicker.fill(item);
  await itemPicker.press('Enter');
  await expect(page.locator('textarea[id$="-description"]').first()).toHaveValue(
    'Insulated bottle, 750 ml',
  );
  await expect(page.locator('input[id$="-hsn"]').first()).toHaveValue('7323');
  await expect(page.locator('input[id$="-rate"]').first()).toHaveValue('1000');
  await expect(page.locator('select[id$="-gst"]').first()).toHaveValue('18');
  await page.locator('input[id$="-qty"]').first().fill('1');
  const totals = page.locator('aside').filter({ hasText: 'totals' });
  await expect(totals.getByText('₹1,180.00', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  const posted = page.getByRole('dialog').filter({ hasText: /posted/i });
  await expect(posted).toBeVisible();
  await expect(posted.getByText(/₹1,180\.00/).first()).toBeVisible();

  await attachConsole(testInfo, log, 'tax-inclusive');
  expect(log.pageErrors).toEqual([]);
});

test('a data-entry operator saves a draft and the owner posts it from the day book', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  const operator = `Entry clerk ${run}`;

  // Add a data-entry operator: it can create vouchers but not post them.
  await page.evaluate(() => {
    window.location.hash = '#/erp/security';
  });
  await page.getByRole('button', { name: 'Add operator' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add an operator' });
  await dialog.locator('#opr-name').fill(operator);
  await dialog.locator('#opr-login').fill(`clerk${run}`);
  await dialog.locator('#opr-role').selectOption('data_entry');
  await dialog.locator('#opr-pin').fill('2468');
  await dialog.getByRole('button', { name: 'Add operator' }).click();
  await expect(page.getByText(operator).first()).toBeVisible();

  await page.locator('h2').first().click();
  await page.keyboard.press('Alt+o');
  const operatorDialog = page.getByRole('dialog', { name: 'Change operator' });
  await operatorDialog.getByRole('button', { name: new RegExp(operator) }).click();
  await operatorDialog.locator('#operator-pin').fill('2468');
  await operatorDialog.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTitle('Change operator (Alt+O)')).toContainText(operator);

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await page.locator('#voucher-party').fill(`Draft buyer ${run}`);
  const serviceLine = page.locator('input[id$="-ledger"]:visible').first();
  // Switching to the restricted operator re-renders the entry form after its first paint;
  // fill the service name until the live input keeps it.
  await expect(async () => {
    await serviceLine.fill('Consulting services');
    await expect(serviceLine).toHaveValue('Consulting services');
  }).toPass({ timeout: 15_000 });
  await page.locator('textarea[id$="-description"]').first().fill('Draft retainer');
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('input[id$="-rate"]').first().fill('3000');
  await page.locator('select[id$="-gst"]').first().selectOption('18');
  await expect(page.getByText(/saves as a draft/)).toBeVisible();
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  const saved = page.getByRole('dialog').filter({ hasText: /saved/i });
  await expect(saved).toBeVisible();
  const savedText = await saved.innerText();
  const number = savedText.match(/SAL\/[0-9A-Z/.-]+/)?.[0] ?? '';
  expect(number).toMatch(/^SAL\//);
  expect(savedText).not.toMatch(/SAL\/[0-9A-Z/.-]+ posted/);

  // Back to the company login, which may post, then the day book moves it.
  await page.keyboard.press('Escape');
  await page.locator('h2').first().click();
  await page.keyboard.press('Alt+o');
  await operatorDialog.getByRole('button', { name: 'Company login' }).click();
  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  const row = page.locator('tr').filter({ hasText: number }).first();
  await expect(row).toBeVisible();
  await expect(row.getByText(/draft/i).first()).toBeVisible();
  await row.getByRole('button', { name: number }).click();
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: `${number} posted` })).toBeVisible();
  await expect(
    page.locator('tr').filter({ hasText: number }).first().getByText(/saved/i),
  ).toBeVisible();

  await attachConsole(testInfo, log, 'draft-post');
  expect(log.pageErrors).toEqual([]);
});
