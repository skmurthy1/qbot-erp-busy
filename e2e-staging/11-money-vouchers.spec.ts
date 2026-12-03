import { expect, test, type Page } from '@playwright/test';
import { attachConsole, expectNoPageOverflow, signIn, watchConsole } from './helpers';

const run = Date.now().toString(36);

async function typeShortcut(page: Page, key: string, heading: string) {
  await page.locator('h2').first().click();
  await page.keyboard.press(key);
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
}

async function postedNumber(page: Page, prefix: string) {
  const posted = page.getByRole('dialog').filter({ hasText: /posted/i });
  await expect(posted).toBeVisible();
  const text = await posted.innerText();
  const match = text.match(new RegExp(`${prefix}\\/[0-9A-Z/.-]+`));
  expect(match?.[0]).toBeTruthy();
  await posted.getByRole('button', { name: 'New voucher' }).click();
  await expect(posted).toBeHidden();
  return match![0];
}

async function accept(page: Page, prefix: string) {
  const allow = page.getByRole('button', { name: 'Allow once' });
  if (await allow.isVisible().catch(() => false)) await allow.click();
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  return postedNumber(page, prefix);
}

test('receipt, payment, contra, journal, credit and debit notes post real documents', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  page.setViewportSize({ width: 1440, height: 900 });
  const numbers: string[] = [];

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.getByRole('heading', { name: 'Sales voucher', exact: true })).toBeVisible();

  // Receipt: cash received from a party.
  await typeShortcut(page, 'F6', 'Receipt voucher');
  await page.locator('#voucher-party').fill(`Audit receipt ${run}`);
  await page.locator('#voucher-mode').selectOption('cash');
  await page.locator('#voucher-amount').fill('500');
  numbers.push(await accept(page, 'RCP'));

  // Payment: cash paid to a party.
  await typeShortcut(page, 'F5', 'Payment voucher');
  await page.locator('#voucher-party').fill(`Audit payment ${run}`);
  await page.locator('#voucher-mode').selectOption('cash');
  await page.locator('#voucher-amount').fill('300');
  numbers.push(await accept(page, 'PAY'));

  // Contra: cash deposited into bank.
  await typeShortcut(page, 'F4', 'Contra voucher');
  await page.locator('#contra-from').fill('Cash');
  await page.locator('#contra-to').fill('Bank');
  await page.locator('#contra-amount').fill('250');
  numbers.push(await accept(page, 'CON'));

  // Journal: rent paid in cash.
  await typeShortcut(page, 'F7', 'Journal voucher');
  await page.locator('#journal-debit').fill('Office rent');
  await page.locator('#journal-credit').fill('Cash');
  await page.locator('#journal-amount').fill('400');
  numbers.push(await accept(page, 'JV'));

  // Credit note against a sale, with GST.
  await typeShortcut(page, 'Control+F8', 'Credit note voucher');
  await page.locator('#voucher-party').fill(`Audit credit ${run}`);
  await page.locator('#voucher-gstin').fill('27AAPFU0939F1ZV');
  const creditLine = page.locator('input[id$="-ledger"]:visible').first();
  await expect(async () => {
    await creditLine.fill('Consulting services');
    await expect(creditLine).toHaveValue('Consulting services');
  }).toPass({ timeout: 15_000 });
  await page.locator('textarea[id$="-description"]:visible').first().fill('Rate correction');
  await page.locator('input[id$="-qty"]:visible').first().fill('1');
  await page.locator('input[id$="-rate"]:visible').first().fill('100');
  await page.locator('select[id$="-gst"]:visible').first().selectOption('18');
  numbers.push(await accept(page, 'CRN'));

  // Debit note against a purchase, with GST.
  await typeShortcut(page, 'Control+F9', 'Debit note voucher');
  await page.locator('#voucher-party').fill(`Audit debit ${run}`);
  await page.locator('#voucher-gstin').fill('27AAPFU0939F1ZV');
  const debitLine = page.locator('input[id$="-ledger"]:visible').first();
  await expect(async () => {
    await debitLine.fill('Consulting services');
    await expect(debitLine).toHaveValue('Consulting services');
  }).toPass({ timeout: 15_000 });
  await page.locator('textarea[id$="-description"]:visible').first().fill('Short supply');
  await page.locator('input[id$="-qty"]:visible').first().fill('1');
  await page.locator('input[id$="-rate"]:visible').first().fill('50');
  await page.locator('select[id$="-gst"]:visible').first().selectOption('18');
  numbers.push(await accept(page, 'DBN'));

  // All six documents are in the day book, numbered in their own series.
  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await expect(page.getByRole('heading', { name: 'Day book', exact: true })).toBeVisible();
  for (const number of numbers) {
    await expect(page.locator('tr').filter({ hasText: number }).first()).toBeVisible();
  }
  await expectNoPageOverflow(page, 'daybook 1440');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'daybook 1280');

  await attachConsole(testInfo, log, 'money-vouchers');
  expect(log.pageErrors).toEqual([]);
  expect(log.errors).toEqual([]);
});
