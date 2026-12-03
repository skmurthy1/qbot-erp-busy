import { expect, test, type Page } from '@playwright/test';
import {
  attachConsole,
  expectNoPageOverflow,
  readAccount,
  shotPath,
  signIn,
  watchConsole,
} from './helpers';

/**
 * Every workspace route, rendered on staging with a real session. The point is not to
 * re-test each module's behaviour (the numbered sweeps do that) but to prove that every
 * screen mounts, names itself, survives two desktop widths and logs no errors.
 */
const SCREENS: { screen: string; title: string }[] = [
  { screen: 'dashboard', title: 'Overview' },
  { screen: 'daybook', title: 'Day book' },
  { screen: 'voucher', title: 'New voucher' },
  { screen: 'pos', title: 'POS billing' },
  { screen: 'masters', title: 'Masters' },
  { screen: 'accounts', title: 'Account master' },
  { screen: 'items', title: 'Item master' },
  { screen: 'orders', title: 'Orders & challans' },
  { screen: 'requisitions', title: 'Purchase indents' },
  { screen: 'banking', title: 'Banking' },
  { screen: 'inventory', title: 'Inventory' },
  { screen: 'payroll', title: 'Payroll' },
  { screen: 'ledgers', title: 'Ledgers' },
  { screen: 'bills', title: 'Outstanding' },
  { screen: 'assets', title: 'Fixed assets' },
  { screen: 'cost', title: 'Cost centres' },
  { screen: 'projects', title: 'Projects & tasks' },
  { screen: 'tds', title: 'TDS & TCS' },
  { screen: 'currency', title: 'Currency & forex' },
  { screen: 'landed', title: 'Landed cost' },
  { screen: 'compliance', title: 'Compliance documents' },
  { screen: 'defaults', title: 'Default accounting entries' },
  { screen: 'prints', title: 'Print templates' },
  { screen: 'print-settings', title: 'Print settings' },
  { screen: 'group', title: 'Company group' },
  { screen: 'gst', title: 'GST returns' },
  { screen: 'itc', title: 'ITC workbench' },
  { screen: 'statements', title: 'Statements' },
  { screen: 'reports', title: 'Reports' },
  { screen: 'audit', title: 'Audit trail' },
  { screen: 'security', title: 'Security control' },
  { screen: 'subscription', title: 'My subscription' },
  { screen: 'backup', title: 'Data & backup' },
];

async function ensureBaseCompany(page: Page) {
  const account = readAccount();
  if (
    (await page.getByRole('banner').innerText()).toLowerCase().includes(account.businessName.toLowerCase())
  )
    return;
  await page.locator('h1').first().click();
  await page.keyboard.press('F3');
  const dialog = page.getByRole('dialog', { name: 'Select company' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button').filter({ hasText: account.businessName }).first().click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('banner')).toContainText(account.businessName);
}

test('every workspace screen mounts, names itself and fits 1440 and 1280', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const log = watchConsole(page);
  const problems: string[] = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await ensureBaseCompany(page);
  await expect(page.getByRole('navigation', { name: 'Workspace sections' })).toBeVisible();

  for (const { screen, title } of SCREENS) {
    const before = log.pageErrors.length + log.errors.length;
    await page.evaluate((next) => {
      window.location.hash = `#/erp/${next}`;
    }, screen);
    const heading = page.locator('h1:visible').first();
    try {
      await expect(heading).toBeVisible({ timeout: 15_000 });
      const text = (await heading.textContent())?.trim() ?? '';
      if (!text) problems.push(`${screen}: empty h1`);
      else if (text !== title) problems.push(`${screen}: heading "${text}" instead of "${title}"`);
      await expectNoPageOverflow(page, `${screen} 1440`);
      await page.setViewportSize({ width: 1280, height: 900 });
      await expectNoPageOverflow(page, `${screen} 1280`);
      await page.setViewportSize({ width: 1440, height: 900 });
      const added = log.pageErrors.length + log.errors.length - before;
      if (added > 0) problems.push(`${screen}: ${added} new console/page error(s)`);
      await page.screenshot({ path: shotPath(`audit-${screen}`), fullPage: true });
      console.log(`audited ${screen}`);
    } catch (error) {
      problems.push(`${screen}: ${(error as Error).message.split('\n')[0]}`);
      console.log(`failed ${screen}`);
    }
  }

  await attachConsole(testInfo, log, 'all-screens');
  expect(problems, problems.join('\n')).toEqual([]);
});
