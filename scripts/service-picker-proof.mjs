// Live proof: services billed on earlier invoices (free-text ledger lines) are offered in the
// voucher line item picker, searchable by name, and fill the line when chosen. No test data is
// written — the demo company already carries "Freight charges" on a saved purchase invoice.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = 'https://cloudbills.in/?v=svcpick1212c';
const OUT = 'previews/2026-12-12-service-picker';
mkdirSync(OUT, { recursive: true });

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

  await page.goto(`${BASE}#/erp/voucher`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1600);
  await dismissConflict(page);

  const itemField = page.getByRole('combobox', { name: 'Item 1' });
  await itemField.waitFor({ timeout: 15000 });
  await itemField.click();
  await page.waitForTimeout(500);

  const listbox = page.getByRole('listbox', { name: /Item 1 suggestions/i });
  const allText = await listbox.innerText();
  if (!/Cotton shirts/i.test(allText)) fail('stock items missing from the open list');
  if (!/Freight charges · service/i.test(allText)) fail('saved service "Freight charges" missing from the open list');
  await shot(page, '01-open-list-stock-and-services');

  await itemField.fill('freight');
  await page.waitForTimeout(500);
  const filteredText = await listbox.innerText();
  if (!/Freight charges · service/i.test(filteredText)) fail('typed search did not find Freight charges');
  const option = page.getByRole('option', { name: /Freight charges · service/i });
  if ((await option.count()) !== 1) fail('expected exactly one Freight charges row');
  await shot(page, '02-search-freight');

  await option.locator('button').click();
  await page.waitForTimeout(600);

  const ledgerField = page.locator('input[id$="-ledger"]').first();
  const filled = await ledgerField.inputValue();
  if (filled !== 'Freight charges') fail(`"Service or ledger name" not filled, got "${filled}"`);

  const qty = await page.locator('input[id$="-qty"]').first().inputValue();
  const rate = await page.locator('input[id$="-rate"]').first().inputValue();
  if (rate !== '8000') fail(`rate not carried from last use, got "${rate}"`);

  // Show the whole line so the filled service, qty and rate are visible in one frame.
  await page.mouse.wheel(0, 260);
  await page.waitForTimeout(400);
  await shot(page, '03-line-filled-from-service');

  console.log(`picked service; qty=${qty} rate=${rate} ledger=${filled}`);
  console.log('PROOF OK');
} finally {
  await browser.close();
}
