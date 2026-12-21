import { expect, test, type Locator, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

test.describe.configure({ timeout: 180_000 });

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    businessName: `Policy Co ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `policy-${stamp}@example.in`,
  };
}

async function signUp(page: Page) {
  const data = details();
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(data.businessName);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(data.mobile);
  await page.getByLabel('Email').fill(data.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 20_000 });
  await cloudStatus.click();
  await page.getByRole('button', { name: 'Got it' }).click({ timeout: 15_000 }).catch(() => {});
  return data;
}

const POLICIES = [
  ['/terms', 'Terms of service'],
  ['/refund', 'Refund & cancellation policy'],
  ['/privacy', 'Privacy policy'],
] as const;

async function expectPolicyLinks(scope: Locator) {
  for (const [href, label] of POLICIES) {
    const link = scope.locator(`a[href="${href}"]`);
    await expect(link, `${label} is linked`).toHaveText(label);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
  }
}

test('the subscription screen carries the three policies under its pay button', async ({
  page,
}) => {
  await signUp(page);
  await page.locator('aside').getByRole('link', { name: 'My subscription' }).click();
  await expect(page.getByRole('heading', { name: 'My subscription', level: 1 })).toBeVisible();

  const note = page.getByText('By paying you agree to our');
  await expect(note).toBeVisible();
  await expectPolicyLinks(note);

  // The pay button and the note sit in the same card, the button first.
  const card = note.locator('xpath=ancestor::section[1]');
  const order = await card.locator('a, button').evaluateAll((els) =>
    els.map((el) => el.getAttribute('href') ?? el.textContent?.trim().slice(0, 18)),
  );
  expect(order.findIndex((entry) => entry === '/terms')).toBeGreaterThan(
    order.findIndex((entry) => typeof entry === 'string' && entry.includes('Convert to paid')),
  );
});

test('the checkout dialog repeats the policies under the pay button', async ({ page }) => {
  await signUp(page);
  await page.locator('aside').getByRole('link', { name: 'My subscription' }).click();
  await page.getByRole('button', { name: /Convert to paid plan/ }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Continue to payment' }).click();
  await expect(dialog.getByRole('button', { name: /^Pay / })).toBeVisible();

  const note = dialog.getByText('By paying you agree to our');
  await expect(note).toBeVisible();
  await expectPolicyLinks(note);

  const footerLinks = await note.locator('xpath=..').locator('a').evaluateAll((els) =>
    els.map((el) => el.getAttribute('href')),
  );
  expect(footerLinks).toEqual(['/terms', '/refund', '/privacy']);
});
