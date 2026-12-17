// Live proof: creating a master via "Open full … Master" returns to the voucher
// it was started from, with the typed voucher intact and the new row picked up.
// Also removes the probe rows afterwards through the Masters hub.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = 'https://cloudbills.in/?v=mrproof1212';
const OUT = 'previews/2026-12-12-master-return';
mkdirSync(OUT, { recursive: true });

const ACCOUNT = 'Return Trip Probe 1212';
const ITEM = 'Return Item Probe 1212';
const PARTY = 'Proof Party 1212';
const STOCK = 'Proof Item 1212';

const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });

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

async function deleteLedger(page, name) {
  await page.getByRole('button', { name: `Delete ${name}` }).click();
  await page.getByRole('button', { name: 'Delete ledger' }).click();
  await page.waitForTimeout(600);
}

async function deleteItem(page, name) {
  await page.getByRole('button', { name: `Delete ${name}` }).click();
  await page.getByRole('button', { name: 'Delete item' }).click();
  await page.waitForTimeout(600);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (error) => console.error('PAGE ERROR', error.message));

try {
  await login(page);
  await dismissConflict(page);

  // --- Remove any probe rows left by an earlier partial run ----------------
  await page.goto(`${BASE}#/erp/masters`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await dismissConflict(page);
  for (const name of [PARTY, ACCOUNT]) {
    const del = page.getByRole('button', { name: `Delete ${name}` });
    if (await del.isVisible().catch(() => false)) await deleteLedger(page, name);
  }
  await page.getByRole('tab', { name: /Inventory & stock items/ }).click();
  await page.waitForTimeout(500);
  for (const name of [STOCK, ITEM]) {
    const del = page.getByRole('button', { name: `Delete ${name}` });
    if (await del.isVisible().catch(() => false)) await deleteItem(page, name);
  }

  // --- Park a half-typed sales voucher -------------------------------------
  await page.goto(`${BASE}#/erp/voucher`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await dismissConflict(page);

  const party = page.getByRole('combobox', { name: 'Party name' });
  await party.fill(PARTY);
  await page.getByRole('button', { name: '+ Create new account…' }).click();

  await page.getByRole('textbox', { name: 'Account name' }).fill(PARTY);
  await page.getByRole('textbox', { name: 'Qty' }).fill('2');
  await page.getByRole('textbox', { name: 'Rate ₹' }).fill('150');
  await page
    .getByRole('textbox', { name: 'Item description (optional)' })
    .fill('Parked line 1212');
  await page.getByText('Taxable ₹300.00').waitFor();
  await shot(page, '01-parked-voucher');

  // --- Account path --------------------------------------------------------
  await page.getByRole('button', { name: 'Open full Account Master' }).click();
  await page.waitForURL(/#\/erp\/accounts$/, { timeout: 15000 });
  await page.getByRole('heading', { name: 'Create account master' }).waitFor();
  if ((await page.getByRole('textbox', { name: 'Name *' }).inputValue()) !== PARTY) {
    throw new Error('Account master did not open prefilled with the typed name');
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  await shot(page, '02-account-master-prefilled');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL(/#\/erp\/voucher$/, { timeout: 15000 });
  await page.getByRole('heading', { name: 'New voucher' }).waitFor();
  if ((await party.inputValue()) !== PARTY) {
    throw new Error(`Returned voucher party is "${await party.inputValue()}", expected ${PARTY}`);
  }
  if ((await page.getByRole('textbox', { name: 'Qty' }).inputValue()) !== '2') {
    throw new Error('Qty was not preserved on return');
  }
  if ((await page.getByRole('textbox', { name: 'Rate ₹' }).inputValue()) !== '150') {
    throw new Error('Rate was not preserved on return');
  }
  if (
    (await page.getByRole('textbox', { name: 'Item description (optional)' }).inputValue()) !==
    'Parked line 1212'
  ) {
    throw new Error('Line description was not preserved on return');
  }
  await shot(page, '03-returned-account');

  // --- Item path -----------------------------------------------------------
  await page.getByRole('combobox', { name: 'Item 1' }).click();
  await page.getByRole('button', { name: '+ Create new stock item…' }).click();
  await page.getByRole('textbox', { name: 'Item name' }).fill(STOCK);
  await page.getByRole('button', { name: 'Open full item master' }).click();
  await page.waitForURL(/#\/erp\/items$/, { timeout: 15000 });
  await page.getByRole('textbox', { name: 'Name *' }).waitFor();
  if ((await page.getByRole('textbox', { name: 'Name *' }).inputValue()) !== STOCK) {
    throw new Error('Item master did not open prefilled with the typed name');
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  await shot(page, '04-item-master-prefilled');

  await page.getByRole('textbox', { name: 'Sales price', exact: true }).fill('150');
  await page.getByRole('button', { name: 'Save item' }).click();
  await page.waitForURL(/#\/erp\/voucher$/, { timeout: 15000 });
  await page.getByRole('heading', { name: 'New voucher' }).waitFor();
  if ((await page.getByRole('combobox', { name: 'Item 1' }).inputValue()) !== STOCK) {
    throw new Error('Saved item did not land on the voucher line');
  }
  if ((await page.getByRole('textbox', { name: 'Rate ₹' }).inputValue()) !== '150') {
    throw new Error('Item rate did not come across on return');
  }
  await shot(page, '05-returned-item');

  // --- Clean up every probe row through the Masters hub -------------------
  await page.goto(`${BASE}#/erp/masters`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await dismissConflict(page);
  await page.getByRole('tab', { name: /Chart of accounts/ }).click().catch(() => {});
  await page.waitForTimeout(500);
  for (const name of [PARTY, ACCOUNT]) {
    const del = page.getByRole('button', { name: `Delete ${name}` });
    if (await del.isVisible().catch(() => false)) await deleteLedger(page, name);
  }
  await page.getByRole('tab', { name: /Inventory & stock items/ }).click();
  await page.waitForTimeout(500);
  for (const name of [STOCK, ITEM]) {
    const del = page.getByRole('button', { name: `Delete ${name}` });
    if (await del.isVisible().catch(() => false)) await deleteItem(page, name);
  }
  await shot(page, '06-cleanup-masters');

  const leftovers = await page.evaluate(() =>
    [...document.querySelectorAll('tbody')].map((body) => body.innerText).join('\n'),
  );
  console.log('leftover probe mentions:', /Probe 1212|Proof (Party|Item) 1212/.test(leftovers));
  console.log('PROOF OK');
} finally {
  await browser.close();
}
