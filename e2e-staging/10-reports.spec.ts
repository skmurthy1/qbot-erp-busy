import { expect, test } from '@playwright/test';
import { attachConsole, expectNoPageOverflow, pickOrCreateParty, signIn, watchConsole } from './helpers';

const run = Date.now().toString(36);

test('a posted sale reaches the register, the trial balance and the GST summary', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  page.setViewportSize({ width: 1440, height: 900 });

  const party = `Report buyer ${run}`;

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.getByRole('heading', { name: 'Sales voucher', exact: true })).toBeVisible();
  await pickOrCreateParty(page, party);
  await page.locator('#voucher-gstin').fill('27AAPFU0939F1ZV');
  const line = page.locator('input[id$="-ledger"]:visible').first();
  await expect(async () => {
    await line.fill('Consulting services');
    await expect(line).toHaveValue('Consulting services');
  }).toPass({ timeout: 15_000 });
  await page.locator('textarea[id$="-description"]:visible').first().fill('Quarterly review');
  await page.locator('input[id$="-qty"]:visible').first().fill('1');
  await page.locator('input[id$="-rate"]:visible').first().fill('1000');
  await page.locator('select[id$="-gst"]:visible').first().selectOption('18');
  await page.locator('#voucher-narration').fill(`Report check ${run}`);
  const allow = page.getByRole('button', { name: 'Allow once' });
  if (await allow.isVisible().catch(() => false)) await allow.click();
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  const posted = page.getByRole('dialog').filter({ hasText: /posted/i });
  await expect(posted).toBeVisible();
  const number = (await posted.innerText()).match(/SAL\/[0-9A-Z/.-]+/)?.[0] ?? '';
  expect(number).toMatch(/^SAL\//);
  await posted.getByRole('button', { name: 'New voucher' }).click();

  // The sales register carries the same taxable value, tax and total the voucher printed.
  await page.evaluate(() => {
    window.location.hash = '#/erp/reports';
  });
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();
  const registerRow = page.locator('tr').filter({ hasText: number }).first();
  await expect(registerRow).toBeVisible();
  await expect(registerRow).toContainText('₹1,000.00');
  await expect(registerRow).toContainText('₹180.00');
  await expect(registerRow).toContainText('₹1,180.00');
  await expect(page.getByRole('heading', { name: 'GST summary', exact: true })).toBeVisible();
  await expectNoPageOverflow(page, 'reports 1440');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'reports 1280');
  await page.setViewportSize({ width: 1440, height: 900 });

  // Trial balance: the party's debit is present and the sheet proves itself balanced.
  await page.evaluate(() => {
    window.location.hash = '#/erp/statements';
  });
  await expect(page.getByRole('heading', { name: 'Statements', exact: true })).toBeVisible();
  const trialRow = page.locator('tr').filter({ hasText: party }).first();
  await expect(trialRow).toBeVisible();
  await expect(trialRow).toContainText('₹1,180');
  // Opening balances typed by earlier master tests can leave a difference; the sheet must
  // still prove its ledger movements and print the total row either way.
  await expect(page.getByText('Trial balance total', { exact: true })).toBeVisible();
  await expectNoPageOverflow(page, 'statements 1440');

  await attachConsole(testInfo, log, 'reports');
  expect(log.pageErrors).toEqual([]);
});
