// Live proof: the Create stock item dialog asks for a GST category (HSN goods / SAC services),
// the code box follows the choice, the choice is saved on the item, and the probe is removed.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = 'https://cloudbills.in/?v=gstcat1212';
const OUT = 'previews/2026-12-12-gst-category';
mkdirSync(OUT, { recursive: true });

const ITEM = 'GST Category Probe 1212';
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
const fail = (message) => {
  throw new Error(message);
};

async function login(page) {
  await page.goto(`${BASE}#/erp/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('#cloud-login-email', 'client@cloudbills.in');
  await page.fill('#cloud-login-password', 'Client@123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/#\/erp\//, { timeout: 30000 });
  await page.waitForTimeout(1500);
}

async function dismissConflict(page) {
  const keep = page.getByRole('button', { name: 'Keep mine' });
  if (await keep.isVisible().catch(() => false)) await keep.click();
  await page.waitForTimeout(500);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.on('pageerror', (error) => console.error('PAGE ERROR', error.message));

try {
  await login(page);
  await dismissConflict(page);

  // Remove a probe left by an earlier partial run.
  await page.goto(`${BASE}#/erp/masters`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);
  await page.getByRole('tab', { name: /Inventory & stock items/i }).click();
  await page.waitForTimeout(500);
  const stale = page.getByRole('button', { name: `Delete ${ITEM}` });
  if (await stale.isVisible().catch(() => false)) {
    await stale.click();
    await page.getByRole('button', { name: 'Delete item' }).click();
    await page.waitForTimeout(800);
  }

  await page.goto(`${BASE}#/erp/voucher`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await dismissConflict(page);

  await page.getByRole('combobox', { name: 'Item 1' }).click();
  await page.getByRole('option', { name: '+ Create new stock item…' }).locator('button').click();
  await page.waitForSelector('#quick-stock-name', { timeout: 10000 });

  await page.fill('#quick-stock-name', ITEM);
  await page.selectOption('#quick-stock-gst-category', 'SAC');
  await page.waitForTimeout(300);

  const hsnLabel = await page.locator('label[for="quick-stock-hsn"]').innerText();
  if (!/SAC/i.test(hsnLabel)) fail(`code label did not follow the category, got "${hsnLabel}"`);
  const placeholder = await page.getAttribute('#quick-stock-hsn', 'placeholder');
  if (placeholder !== '9983') fail(`SAC placeholder missing, got "${placeholder}"`);
  await shot(page, '01-dialog-sac-selected');

  await page.fill('#quick-stock-hsn', '9983');
  await page.getByRole('button', { name: 'Create & add' }).click();
  await page.waitForTimeout(1500);
  await dismissConflict(page);
  if (await page.locator('#quick-stock-name').isVisible().catch(() => false)) {
    const dialogText = await page.locator('[role="dialog"]').innerText().catch(() => '');
    fail(`create dialog still open: ${dialogText.replace(/\s+/g, ' ').slice(0, 300)}`);
  }

  let lineValue = await page.getByRole('combobox', { name: 'Item 1' }).inputValue();
  if (lineValue !== ITEM) {
    await page.waitForTimeout(2000);
    lineValue = await page.getByRole('combobox', { name: 'Item 1' }).inputValue();
  }
  if (lineValue !== ITEM) fail(`line did not take the new item, got "${lineValue}"`);
  await shot(page, '02-line-uses-item');

  // The saved item remembers SAC through the full master.
  await page.goto(`${BASE}#/erp/items`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await dismissConflict(page);
  await page.fill('input[aria-label="Search items"]', ITEM);
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Alter' }).first().click();
  await page.waitForTimeout(700);
  const savedCategory = await page.locator('#item-gst-category').inputValue();
  if (savedCategory !== 'SAC') fail(`saved item category is "${savedCategory}", expected SAC`);
  const savedHsn = await page.locator('#item-hsn').inputValue();
  if (savedHsn !== '9983') fail(`saved SAC code is "${savedHsn}", expected 9983`);
  await page.locator('#item-gst-category').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shot(page, '03-item-master-remembers-sac');

  // Cleanup: delete the probe through the Masters hub.
  await page.goto(`${BASE}#/erp/masters`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);
  await dismissConflict(page);
  await page.getByRole('tab', { name: /Inventory & stock items/i }).click();
  await page.waitForTimeout(600);
  const del = page.getByRole('button', { name: `Delete ${ITEM}` });
  if ((await del.count()) !== 1) fail('probe item not found for cleanup');
  await del.click();
  await page.getByRole('button', { name: 'Delete item' }).click();
  await page.waitForTimeout(3500);
  const gone = await page.getByRole('button', { name: `Delete ${ITEM}` }).isVisible().catch(() => false);
  if (gone) fail('probe item still present after delete');
  await shot(page, '04-cleanup');

  console.log('PROOF OK — SAC category flows dialog → item → master, probe removed');
} finally {
  await browser.close();
}
