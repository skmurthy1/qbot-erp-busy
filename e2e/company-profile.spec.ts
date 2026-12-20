import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

test.describe.configure({ timeout: 120_000 });

function details() {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    stamp,
    businessName: `Company P ${stamp}`,
    mobile: `9${String(Date.now()).slice(-9)}`,
    email: `profile-${stamp}@example.in`,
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
  await page
    .getByRole('button', { name: 'Got it' })
    .click({ timeout: 15_000 })
    .catch(() => {});
  return data;
}

async function openProfile(page: Page) {
  await page.locator('aside').getByRole('link', { name: 'Company profile' }).click();
  await expect(page.getByRole('heading', { name: 'Company profile', level: 1 })).toBeVisible();
}

test('company profile sits under Overview, validates, saves details and the books year', async ({
  page,
}) => {
  const data = await signUp(page);

  // The sidebar entry is the second one, right under Overview.
  const navLinks = page.locator('aside nav[aria-label="Workspace sections"] a');
  await expect(navLinks.nth(0)).toHaveText('Overview');
  await expect(navLinks.nth(1)).toHaveText('Company profile');

  await openProfile(page);
  await expect(page.locator('#profile-business-name')).toHaveValue(data.businessName);
  await expect(page.locator('#profile-fy')).toHaveValue('2026-04-01');
  await expect(page.locator('#profile-period-from')).toHaveValue('2026-04-01');
  await expect(page.locator('#profile-period-to')).toHaveValue('2027-03-31');
  await expect(page.locator('#profile-period-label')).toHaveValue('FY 2026-27');

  // Bad entries are refused with the same wording as the account master.
  await page.locator('#profile-business-name').fill('');
  await page.locator('#profile-gstin').fill('29AABCS1429B1Z9');
  await page.locator('#profile-pan').fill('AAPF00939F');
  await page.locator('#profile-pincode').fill('5900');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Enter the business name.')).toBeVisible();
  await expect(page.getByText('Check character should be Q.')).toBeVisible();
  await expect(
    page.getByText('PAN must be 10 characters: five letters, four digits, then one letter (e.g. AAPFU0939F).'),
  ).toBeVisible();
  await expect(page.getByText('PIN code must be 6 digits.')).toBeVisible();
  await expect(page.getByText('Fix the highlighted fields before saving.')).toBeVisible();

  // A valid GSTIN fills the state from its first two digits.
  const updatedName = `Dolphin Traders ${data.stamp}`;
  await page.locator('#profile-business-name').fill(updatedName);
  await page.locator('#profile-short-code').fill('DOL');
  await page.locator('#profile-owner-name').fill('Kavya S');
  await page.locator('#profile-business-type').selectOption('Private Limited');
  await page.locator('#profile-mobile').fill('9876543210');
  await page.locator('#profile-email').fill('accounts@dolphin.example');
  await page.locator('#profile-gstin').fill('29AABCS1429B1ZQ');
  await expect(page.locator('#profile-state')).toHaveValue('29');
  await page.locator('#profile-pan').fill('aapfu0939f');
  await expect(page.locator('#profile-pan')).toHaveValue('AAPFU0939F');
  await page.locator('#profile-address').fill('Plot 14, MIDC');
  await page.locator('#profile-address-line2').fill('Bhagya Nagar');
  await page.locator('#profile-city').fill('Belagavi');
  await page.locator('#profile-pincode').fill('590001');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Company profile saved.', { exact: true })).toBeVisible();

  // Sidebar and top bar follow the saved name, code and GSTIN.
  await expect(page.locator('aside').getByText(updatedName, { exact: true })).toBeVisible();
  await expect(page.locator('aside').getByText('DOL · ', { exact: false })).toBeVisible();
  await expect(page.locator('aside').getByText('GSTIN 29AABCS1429B1ZQ')).toBeVisible();
  await expect(
    page.getByRole('banner').getByText(`${updatedName} · GSTIN 29AABCS1429B1ZQ`),
  ).toBeVisible();

  // The edit lands in the audit trail.
  await page.evaluate(() => {
    window.location.hash = '#/erp/audit';
  });
  const auditRow = page.locator('tbody tr', { hasText: 'Company profile changed' }).first();
  await expect(auditRow).toBeVisible();
  await expect(auditRow).toContainText('Business name');
  await expect(auditRow).toContainText('GSTIN');

  // A reload keeps everything.
  await page.waitForTimeout(3500);
  await page.reload();
  await expect(page.getByRole('banner').getByText(updatedName)).toBeVisible({ timeout: 20_000 });
  await openProfile(page);
  await expect(page.locator('#profile-business-name')).toHaveValue(updatedName);
  await expect(page.locator('#profile-gstin')).toHaveValue('29AABCS1429B1ZQ');
  await expect(page.locator('#profile-state')).toHaveValue('29');
  await expect(page.locator('#profile-pan')).toHaveValue('AAPFU0939F');
  await expect(page.locator('#profile-address-line2')).toHaveValue('Bhagya Nagar');
  await expect(page.locator('#profile-city')).toHaveValue('Belagavi');
  await expect(page.locator('#profile-pincode')).toHaveValue('590001');

  // Picking a books year fills the whole year; saving moves the working period.
  await page.locator('#profile-fy').selectOption('2025-04-01');
  await expect(page.locator('#profile-period-from')).toHaveValue('2025-04-01');
  await expect(page.locator('#profile-period-to')).toHaveValue('2026-03-31');
  await expect(page.locator('#profile-period-label')).toHaveValue('FY 2025-26');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByText('Company profile saved. Books period set to FY 2025-26.', { exact: true }),
  ).toBeVisible();
  const periodButton = page.locator('button[title="Financial period (Alt+F2)"]');
  await expect(periodButton).toContainText('FY 2025-26');

  // Any period of books can be typed: the year picker turns to "Custom period".
  await page.locator('#profile-period-from').fill('2025-07-01');
  await page.locator('#profile-period-to').fill('2026-06-30');
  await page.locator('#profile-period-label').fill('Jul 2025 – Jun 2026');
  await expect(page.locator('#profile-fy')).toHaveValue('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByText('Company profile saved. Books period set to Jul 2025 – Jun 2026.', { exact: true }),
  ).toBeVisible();
  await expect(periodButton).toContainText('Jul 2025 – Jun 2026');

  // The period change survives a reload as well.
  await page.waitForTimeout(3500);
  await page.reload();
  await expect(page.getByRole('banner').getByText(updatedName)).toBeVisible({ timeout: 20_000 });
  await openProfile(page);
  await expect(page.locator('#profile-fy')).toHaveValue('');
  await expect(page.locator('#profile-period-from')).toHaveValue('2025-07-01');
  await expect(page.locator('#profile-period-to')).toHaveValue('2026-06-30');
  await expect(page.locator('#profile-period-label')).toHaveValue('Jul 2025 – Jun 2026');

  // A period whose start is after its end is refused.
  await page.locator('#profile-period-from').fill('2026-08-01');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('The period start must be on or before the end date.')).toBeVisible();

  // Alt+G lists the new screen too.
  await page.locator('button[title="Go To any screen (Alt+G)"]').click();
  const goto = page.getByRole('dialog', { name: 'Go To' });
  await expect(goto).toBeVisible();
  await goto.getByLabel('Search screens').fill('company profile');
  await goto.getByRole('button', { name: /Company profile/ }).click();
  await expect(page.getByRole('heading', { name: 'Company profile', level: 1 })).toBeVisible();
});
