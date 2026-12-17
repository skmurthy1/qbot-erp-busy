import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    stamp,
    businessName: `E2E Traders ${stamp}`,
    ownerName: 'Asha Rao',
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `e2e-${stamp}@example.in`,
    cloudAccount: `e2e-${stamp}@example.in`,
  };
}

async function portalIdFor(page: Page, businessName: string): Promise<string | null> {
  return page.evaluate((name) => {
    const raw = window.localStorage.getItem('nexora.state.v1');
    if (!raw) return null;
    const state = JSON.parse(raw) as {
      clients?: { businessName?: string; credentials?: { portalId?: string } }[];
    };
    const client = state.clients?.find((entry) => entry.businessName === name);
    return client?.credentials?.portalId ?? null;
  }, businessName);
}

test('register a workspace, sign in, raise an invoice, and export it', async ({ page }) => {
  const data = details();

  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(data.businessName);
  await page.getByLabel('Owner name').fill(data.ownerName);
  await page.getByLabel('Mobile').fill(data.mobile);
  await page.getByLabel('Email').fill(data.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();

  // One form creates the account and stores its first workspace; there is no second
  // cloud sign-up gate and no portal ID to hunt for.
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByText('Workspace ready')).toBeVisible();
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 20_000 });
  await cloudStatus.click();

  await expect.poll(() => portalIdFor(page, data.businessName)).not.toBeNull();
  const portalId = await portalIdFor(page, data.businessName);
  expect(portalId).toMatch(/^NX-\d{4}$/);

  await cloudStatus.click();
  await page.getByRole('button', { name: 'Sign out' }).first().click();
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await page.getByLabel('Email').fill(data.cloudAccount);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await page.locator('#voucher-party').fill('E2E Customer');
  await page.getByLabel('Service or ledger name').fill('Consulting services');
  await page.locator('textarea[id$="-description"]').first().fill('Advisory retainer, March');
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('input[id$="-rate"]').first().fill('2500');
  await page.getByRole('button', { name: 'Post to ledgers' }).click();
  await expect(page.getByText('Balanced ledger entries are in the day book')).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/backup';
  });
  await expect(page.getByRole('heading', { name: 'Export this workspace' })).toBeVisible();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'JSON', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^nexora-.+-backup-\d{4}-\d{2}-\d{2}\.json$/);

  const filePath = await download.path();
  expect(filePath).not.toBeNull();
  const backup = JSON.parse(readFileSync(filePath as string, 'utf8')) as {
    kind: string;
    client: { businessName: string };
    dataset: { vouchers: { partyName: string; total: number }[] };
  };
  expect(backup.kind).toBe('workspace-backup');
  expect(backup.client.businessName).toBe(data.businessName);
  expect(backup.dataset.vouchers.some((voucher) => voucher.partyName === 'E2E Customer')).toBe(true);
});

test('a password-reset request never reveals whether the account exists', async ({ page }) => {
  const data = details();
  const resetAccount = `reset-${data.stamp}@example.in`;

  // The single registration form creates the account and the workspace in one step.
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(data.businessName);
  await page.getByLabel('Owner name').fill(data.ownerName);
  await page.getByLabel('Mobile').fill(data.mobile);
  await page.getByLabel('Email').fill(resetAccount);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

  await page.getByRole('button', { name: /^Cloud status:/ }).click();
  await page.getByRole('button', { name: 'Sign out' }).first().click();
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  // The test server has no SMTP, so forgot-password is a uniform 503 worded the same
  // way for every account — still no way to learn whether an account exists.
  await dialog.getByLabel('Account or email').fill(resetAccount);
  await dialog.getByRole('button', { name: 'Email me a reset link' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Password email is unavailable right now.');

  await dialog.getByLabel('Account or email').fill(`missing-${data.stamp}@example.in`);
  await dialog.getByRole('button', { name: 'Email me a reset link' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Password email is unavailable right now.');
});
