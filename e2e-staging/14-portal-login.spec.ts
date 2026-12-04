import { expect, test, type Page } from '@playwright/test';
import { PASSWORD, attachConsole, expectNoPageOverflow, watchConsole } from './helpers';

const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const businessName = `Portal QA ${stamp.toUpperCase()}`;
const email = `portal-${stamp}@example.in`;

async function signOut(page: Page) {
  await page.getByRole('button', { name: /^Cloud status:/ }).click();
  await page.getByRole('button', { name: 'Sign out' }).first().click();
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
}

test('the portal panel opens the books, the card still signs in, a wrong password stays', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  page.setViewportSize({ width: 1440, height: 900 });

  // A workspace of this spec's own, so the suite's shared account is never disturbed.
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(businessName);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await signOut(page);

  // The gate panel on the portal surface. A wrong password names the failure and keeps
  // the panel open.
  await page.goto('/?cloud=1#/erp');
  const panel = page.getByRole('dialog', { name: 'Sign in to your books' });
  await expect(panel).toBeVisible();
  await panel.getByLabel('Account').fill(email);
  await panel.getByLabel('Password', { exact: true }).fill('WrongPassword9');
  await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('That account or password is not right.');
  await expect(panel).toBeVisible();

  // The same panel with the right password now opens the books, with the company in the
  // header — the same landing the sign-in card gives.
  await panel.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole('banner')).toContainText(businessName);
  await expectNoPageOverflow(page, 'portal panel dashboard');

  await signOut(page);
  await expectNoPageOverflow(page, 'portal panel login');

  // The page's own sign-in card is unchanged.
  await page.goto('/?cloud=1#/erp/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole('banner')).toContainText(businessName);

  // A first sign-up probes /api/workspace before the row exists and logs its 404; that
  // is the designed adopt-local-state path, so only uncaught errors fail the flow.
  await attachConsole(testInfo, log, 'portal-login');
  expect(log.pageErrors, `uncaught page errors: ${log.pageErrors.join(' | ')}`).toEqual([]);
});
