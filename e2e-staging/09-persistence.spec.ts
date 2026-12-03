import { expect, test, type Page } from '@playwright/test';
import { attachConsole, signIn, watchConsole } from './helpers';

const run = Date.now().toString(36);

async function postServiceSale(page: Page, party: string, narration: string, amount: string) {
  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.getByRole('heading', { name: 'Sales voucher', exact: true })).toBeVisible();

  await page.locator('#voucher-party').fill(party);
  const line = page.locator('input[id$="-ledger"]:visible').first();
  await expect(async () => {
    await line.fill('Consulting services');
    await expect(line).toHaveValue('Consulting services');
  }).toPass({ timeout: 15_000 });
  await page.locator('textarea[id$="-description"]:visible').first().fill('Reload retainer');
  await page.locator('input[id$="-qty"]:visible').first().fill('1');
  await page.locator('input[id$="-rate"]:visible').first().fill(amount);
  await page.locator('#voucher-narration').fill(narration);

  const allow = page.getByRole('button', { name: 'Allow once' });
  if (await allow.isVisible().catch(() => false)) await allow.click();
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  const posted = page.getByRole('dialog').filter({ hasText: /posted/i });
  await expect(posted).toBeVisible();
  const text = await posted.innerText();
  const number = text.match(/SAL\/[0-9A-Z/.-]+/)?.[0] ?? '';
  expect(number).toMatch(/^SAL\//);
  return number;
}

async function openDayBook(page: Page) {
  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await expect(page.getByRole('heading', { name: 'Day book', exact: true })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('a posted voucher survives a reload that beats the save debounce', async ({ page }, testInfo) => {
  const log = watchConsole(page);
  await signIn(page);
  page.setViewportSize({ width: 1440, height: 900 });

  const party = `Reload buyer ${run}`;
  const number = await postServiceSale(page, party, `Reload check ${run}`, '1234');

  // Drop the browser copy so only the cloud row can bring the voucher back. The page
  // is reloaded in the next turn, well inside the 2.5 s save debounce.
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  await expect(page.getByRole('heading', { name: 'Sales voucher', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await openDayBook(page);
  const row = page.locator('tr').filter({ hasText: number }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Cloud conflict/i)).toHaveCount(0);

  // The same copy must come back once more with the browser cache empty.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Day book', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator('tr').filter({ hasText: number })).toHaveCount(1, { timeout: 20_000 });

  await attachConsole(testInfo, log, 'reload-persistence');
  expect(log.pageErrors).toEqual([]);
});
