import { expect, test } from '@playwright/test';
import {
  PASSWORD,
  attachConsole,
  expectNoPageOverflow,
  saveAccount,
  shotPath,
  watchConsole,
  type Account,
} from './helpers';

const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const account: Account = {
  stamp,
  email: `qa-${stamp}@example.in`,
  password: PASSWORD,
  businessName: `QA Trading ${stamp.toUpperCase()}`,
};

test.describe.configure({ mode: 'serial' });

test('auth: signup, session reload, logout, wrong password, duplicate email, login', async ({
  page,
}, testInfo) => {
  const consoleLog = watchConsole(page);
  page.setViewportSize({ width: 1440, height: 900 });

  await page.goto('/?cloud=1#/erp/signup');
  await expect(page.getByRole('heading', { name: /Start \d+ days on Nexora Books/ })).toBeVisible();
  await page.getByLabel('Business name').fill(account.businessName);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await expectNoPageOverflow(page, 'signup 1440');
  await page.screenshot({ path: shotPath('01-signup'), fullPage: true });
  await page.getByRole('button', { name: /Create workspace/ }).click();

  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 30_000 });
  await cloudStatus.click();
  saveAccount(account);
  await expectNoPageOverflow(page, 'dashboard 1440');
  await expectNoPageOverflow(page, 'dashboard 1280');
  await page.screenshot({ path: shotPath('01-dashboard'), fullPage: true });

  // Session and local copy survive a full reload.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
    timeout: 30_000,
  });

  // Sign out returns to the cloud sign-in screen.
  await cloudStatus.click();
  await page.getByRole('button', { name: 'Sign out' }).first().click();
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'login 1280');
  await page.screenshot({ path: shotPath('01-login'), fullPage: true });

  // A wrong password is refused in place, with a usable route to recovery.
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill('WrongPassword9');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('That email and password do not match an account.');
  await page.screenshot({ path: shotPath('01-wrong-password'), fullPage: true });

  // A duplicate signup cannot mint a second account: with a different password it is
  // refused and pointed at sign-in. (Same password would prove ownership and open the
  // existing company — the account is never duplicated either way.)
  await page.evaluate(() => {
    window.location.hash = '#/erp/signup';
  });
  await expect(page.getByRole('heading', { name: /Start \d+ days on Nexora Books/ })).toBeVisible();
  await page.getByLabel('Business name').fill(`Duplicate ${stamp}`);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`8${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill('DifferentPass9!x');
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('alert')).toContainText('already exists for this email');

  // The correct password signs back into the same company.
  await page.evaluate(() => {
    window.location.hash = '#/erp/login';
  });
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(account.businessName).first()).toBeVisible();

  // The duplicate attempt left exactly one company in the account.
  const companyCount = await page.evaluate(() => {
    const raw = window.localStorage.getItem('nexora.state.v1');
    return raw ? (JSON.parse(raw) as { clients?: unknown[] }).clients?.length ?? 0 : 0;
  });
  expect(companyCount).toBe(1);

  await page.waitForTimeout(3000);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(account.businessName).first()).toBeVisible();

  await attachConsole(testInfo, consoleLog, 'auth');
  expect(consoleLog.pageErrors, `uncaught page errors: ${consoleLog.pageErrors.join(' | ')}`).toEqual(
    [],
  );
});
