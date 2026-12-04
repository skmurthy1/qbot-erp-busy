import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    businessName: `Portal Traders ${stamp.toUpperCase()}`,
    email: `portal-${stamp}@example.in`,
  };
}

async function createWorkspace(page: Page, data: ReturnType<typeof details>) {
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(data.businessName);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(data.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: /^Cloud status:/ }).click();
  await page.getByRole('button', { name: 'Sign out' }).first().click();
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
}

test('the portal panel opens the books, the card still signs in, a wrong password stays', async ({
  page,
}) => {
  const data = details();
  await createWorkspace(page, data);
  await signOut(page);

  // The gate panel on the portal surface: a wrong password names the failure and keeps
  // the panel open.
  await page.goto('/?cloud=1#/erp');
  const panel = page.getByRole('dialog', { name: 'Sign in to your books' });
  await expect(panel).toBeVisible();
  await panel.getByLabel('Account').fill(data.email);
  await panel.getByLabel('Password', { exact: true }).fill('WrongPassword9');
  await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('That account or password is not right.');
  await expect(panel).toBeVisible();

  // The same panel with the right password lands where the sign-in card lands: on the
  // dashboard, with the company in the header.
  await panel.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByRole('banner')).toContainText(data.businessName);

  await signOut(page);

  // The page's own sign-in card is unchanged.
  await page.goto('/?cloud=1#/erp/login');
  await page.getByLabel('Email').fill(data.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByRole('banner')).toContainText(data.businessName);
});
