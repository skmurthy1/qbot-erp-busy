import { expect, test, type Page } from '@playwright/test';
import {
  attachConsole,
  expectNoPageOverflow,
  pickOrCreateParty,
  readAccount,
  shotPath,
  signIn,
  watchConsole,
} from './helpers';

const run = Date.now().toString(36);

async function openCompanies(page: Page) {
  await page.locator('h1').first().click();
  await page.keyboard.press('F3');
  const dialog = page.getByRole('dialog', { name: 'Select company' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function switchCompany(page: Page, name: string) {
  const dialog = await openCompanies(page);
  const row = dialog.getByRole('button').filter({ hasText: name }).first();
  await expect(row).toBeVisible();
  if (/current/i.test(await row.innerText())) {
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  } else {
    await row.click();
  }
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('banner')).toContainText(name);
}

test('F3 company selector, creation validation, empty books and isolated switches', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  const account = readAccount();
  await signIn(page);

  await switchCompany(page, account.businessName);
  const dialog = await openCompanies(page);

  // F3 search filters by name or code, and says so when nothing matches.
  await dialog.locator('#company-search').fill(account.businessName.slice(-8));
  await expect(dialog.getByRole('button').filter({ hasText: account.businessName }).first()).toBeVisible();
  await dialog.locator('#company-search').fill('no-such-company-here');
  await expect(dialog.getByText(/No company matches/)).toBeVisible();
  await dialog.locator('#company-search').fill('');

  const baseRow = dialog.getByRole('button').filter({ hasText: account.businessName }).first();
  const baseCode = (await baseRow.innerText()).split('\n')[1]?.split(' · ')[0]?.trim() ?? '';
  expect(baseCode).not.toBe('');

  // Duplicate code and malformed GSTIN are refused before a company is written.
  await dialog.getByRole('button', { name: 'Create new company' }).click();
  await dialog.locator('#company-name').fill(`QA duplicate ${run}`);
  await dialog.locator('#company-code').fill(baseCode);
  await dialog.getByRole('button', { name: 'Create company' }).click();
  await expect(dialog.getByRole('alert')).toContainText('already used by another company');

  const second = `QA Second ${run}`;
  const secondCode = `Q${run.slice(-5).toUpperCase()}`;
  await dialog.locator('#company-name').fill(second);
  await dialog.locator('#company-code').fill(secondCode);
  await dialog.locator('#company-gstin').fill('27BADGSTIN');
  await dialog.getByRole('button', { name: 'Create company' }).click();
  await expect(dialog.getByRole('alert')).toContainText('GSTIN must look like');

  await dialog.locator('#company-gstin').fill('27AABCM1234K1Z5');
  await dialog.locator('#company-state').selectOption('29');
  await dialog.locator('#company-fy-start').fill('2026-04-01');
  await dialog.getByRole('button', { name: 'Create company' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'created with empty books' })).toBeVisible();
  await expect(page.getByRole('banner')).toContainText(second);
  await expect(page.getByTitle('Financial period (Alt+F2)')).toContainText('FY 2026-27');
  await expect(page.getByText('Your day book is empty.')).toBeVisible();
  await expect(page.getByText(/0 vouchers posted/)).toBeVisible();

  // One voucher in the new company, then the same screens under the base company.
  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.getByRole('heading', { name: 'Sales voucher', exact: true })).toBeVisible();
  await pickOrCreateParty(page, `Isolated buyer ${run}`);
  const isolatedLine = page.locator('input[id$="-ledger"]:visible').first();
  await expect(async () => {
    await isolatedLine.fill('Consulting services');
    await expect(isolatedLine).toHaveValue('Consulting services');
  }).toPass({ timeout: 15_000 });
  await page.locator('textarea[id$="-description"]').first().fill('Isolated line');
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('input[id$="-rate"]').first().fill('100');
  await page.locator('select[id$="-gst"]').first().selectOption('18');
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  await expect(page.getByRole('dialog').filter({ hasText: /posted/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(3000);

  await switchCompany(page, account.businessName);
  await expect(page.getByRole('banner')).toContainText(account.businessName);
  await expect(page.getByText(`Isolated buyer ${run}`)).toHaveCount(0);
  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await expect(page.getByText(`Isolated buyer ${run}`)).toHaveCount(0);
  await expect(page.getByText(/vouchers? · ₹/i)).toBeVisible();
  await expectNoPageOverflow(page, 'company switch base 1440');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'company switch base 1280');
  await page.screenshot({ path: shotPath('05-company-base'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  await switchCompany(page, second);
  await expect(page.getByRole('banner')).toContainText(second);
  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await expect(page.getByText(`Isolated buyer ${run}`)).toBeVisible();
  await expect(page.getByRole('cell', { name: /^1 vouchers?$/i })).toBeVisible();

  // The active company survives a reload, and the base company comes back the same way.
  await page.reload();
  await expect(page.getByRole('banner')).toContainText(second, { timeout: 30_000 });
  await expect(page.getByText(`Isolated buyer ${run}`)).toBeVisible();
  // The switch writes the new session before the banner moves, so a reload straight
  // after the click must keep the base company without waiting for the debounce.
  await page.route('**/api/workspace', async (route) => {
    if (route.request().method() === 'PUT') {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    await route.continue();
  });
  const switchDialog = await openCompanies(page);
  await switchDialog
    .getByRole('button')
    .filter({ hasText: account.businessName })
    .first()
    .click();
  await expect(switchDialog.getByText('Switching…')).toBeVisible();
  await expect(switchDialog).toBeHidden();
  await expect(page.getByRole('banner')).toContainText(account.businessName);
  await page.unroute('**/api/workspace');
  await page.reload();
  await expect(page.getByRole('banner')).toContainText(account.businessName, { timeout: 30_000 });

  await attachConsole(testInfo, log, 'company');
  expect(log.pageErrors).toEqual([]);
});
