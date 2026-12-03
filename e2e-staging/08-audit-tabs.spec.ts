import { expect, test, type Page } from '@playwright/test';
import { attachConsole, expectNoPageOverflow, signIn, watchConsole } from './helpers';

const SCREENS = [
  'dashboard',
  'daybook',
  'voucher',
  'pos',
  'masters',
  'accounts',
  'items',
  'orders',
  'requisitions',
  'banking',
  'inventory',
  'payroll',
  'ledgers',
  'bills',
  'assets',
  'cost',
  'projects',
  'tds',
  'currency',
  'landed',
  'compliance',
  'defaults',
  'prints',
  'print-settings',
  'group',
  'gst',
  'itc',
  'statements',
  'reports',
  'audit',
  'security',
  'subscription',
  'backup',
];

async function open(page: Page, screen: string) {
  await page.evaluate((next) => {
    window.location.hash = `#/erp/${next}`;
  }, screen);
  await expect(page.locator('h1:visible').first()).toBeVisible({ timeout: 15_000 });
}

test('every tab of every workspace screen renders without errors', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const log = watchConsole(page);
  const problems: string[] = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);

  for (const screen of SCREENS) {
    await open(page, screen);
    const tabs = page.getByRole('tab');
    const count = await tabs.count();
    for (let index = 0; index < count; index += 1) {
      const tab = tabs.nth(index);
      if (!(await tab.isVisible())) continue;
      const label = ((await tab.textContent()) ?? '').replace(/\s+/g, ' ').trim();
      const before = log.pageErrors.length + log.errors.length;
      await tab.click();
      await page.waitForTimeout(120);
      const added = log.pageErrors.length + log.errors.length - before;
      if (added > 0) problems.push(`${screen} › ${label}: ${added} new error(s)`);
      try {
        await expectNoPageOverflow(page, `${screen} › ${label}`);
      } catch (error) {
        problems.push(`${screen} › ${label}: ${(error as Error).message.split('\n')[0]}`);
      }
    }
  }

  await attachConsole(testInfo, log, 'tabs');
  expect(problems, problems.join('\n')).toEqual([]);
});
