import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  attachConsole,
  expectNoPageOverflow,
  readAccount,
  shotPath,
  signIn,
  watchConsole,
} from './helpers';

const run = Date.now().toString(36);

function num(value: string | undefined) {
  return Number((value ?? '').replace(/,/g, ''));
}

function count(value: number, singular: string, plural = `${singular}s`) {
  return `${value} ${value === 1 ? singular : plural}`;
}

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

interface BackupCounts {
  vouchers: number;
  ledgerEntries: number;
  accounts: number;
  items: number;
  liveVouchers: number;
}

async function exportCounts(page: Page): Promise<BackupCounts> {
  const card = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Export this workspace', level: 2 }) });
  const busy =
    (await card
      .locator('p')
      .filter({ hasText: /vouchers? · .*ledger entr(?:y|ies)/ })
      .first()
      .textContent()) ?? '';
  const tally =
    (await card
      .locator('p')
      .filter({ hasText: /ledgers? · .*items? · .*vouchers?/ })
      .first()
      .textContent()) ?? '';
  const a = busy.match(/([\d,]+)\s+vouchers?\s+·\s+([\d,]+)\s+ledger entr(?:y|ies)/);
  const b = tally.match(/([\d,]+)\s+ledgers?\s+·\s+([\d,]+)\s+items?\s+·\s+([\d,]+)\s+vouchers?/);
  expect(a, `voucher counts not found in "${busy}"`).toBeTruthy();
  expect(b, `tally counts not found in "${tally}"`).toBeTruthy();
  return {
    vouchers: num(a![1]),
    ledgerEntries: num(a![2]),
    accounts: num(b![1]),
    items: num(b![2]),
    liveVouchers: num(b![3]),
  };
}

async function openBackup(page: Page) {
  await page.evaluate(() => {
    window.location.hash = '#/erp/backup';
  });
  await expect(page.getByRole('heading', { name: 'Export this workspace', exact: true, level: 2 })).toBeVisible();
}

test('JSON backup exports, restores masters with opening stock and balances, and refuses a tampered file', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  const account = readAccount();
  const ledgerName = `Data ledger ${run}`;
  const stockName = `Data stock ${run}`;
  const extraAccount = `Data extra ${run}`;
  const extraItem = `Data extra item ${run}`;
  const buyer = `Data restore buyer ${run}`;

  await signIn(page);
  page.setViewportSize({ width: 1440, height: 900 });
  await ensureBaseCompany(page);

  // Two masters this test controls: one ledger with an opening balance, one item with opening stock.
  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await expect(
    page.getByRole('heading', { name: 'Account master', exact: true, level: 2 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'New account' }).click();
  await page.locator('#account-name').fill(ledgerName);
  await page.locator('#account-group').selectOption('debtor');
  await page.locator('#account-opening').fill('7777');
  await page.locator('#account-opening-side').selectOption('dr');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(ledgerName, { exact: true })).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await expect(page.getByRole('heading', { name: 'Item master', exact: true, level: 2 })).toBeVisible();
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(stockName);
  await page.locator('#item-hsn').fill('7323');
  await page.locator('#item-gst-rate').selectOption('18');
  await page.locator('#item-opening-qty').fill('9');
  await page.locator('#item-opening-rate').fill('250');
  await page.locator('#item-sales-price').fill('295');
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await expect(page.getByText(stockName, { exact: true })).toBeVisible();

  // The JSON export is a complete, self-describing file.
  await openBackup(page);
  const snapshot = await exportCounts(page);
  expect(snapshot.vouchers).toBeGreaterThan(0);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Export this workspace', level: 2 }) })
      .getByRole('button', { name: 'JSON', exact: true })
      .click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^nexora-.*-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const backupPath = testInfo.outputPath('workspace-backup.json');
  await download.saveAs(backupPath);
  const text = readFileSync(backupPath, 'utf8');
  expect(text).not.toContain('undefined');
  const backup = JSON.parse(text) as {
    product: string;
    kind: string;
    hash: { algorithm: string; value: string };
    totalRows: number;
    tables: { name: string; rows: number }[];
    dataset: {
      accounts: { name: string }[];
      stockItems: { name: string }[];
      vouchers: unknown[];
      ledgers: unknown[];
    };
  };
  expect(backup.product).toBe('Nexora Books');
  expect(backup.kind).toBeTruthy();
  expect(backup.hash.algorithm).toBe('sha-256');
  expect(backup.hash.value).toMatch(/^[0-9a-f]{64}$/);
  expect(backup.dataset.accounts.length).toBe(snapshot.accounts);
  expect(backup.dataset.stockItems.length).toBe(snapshot.items);
  expect(backup.dataset.vouchers.length).toBe(snapshot.vouchers);
  expect(backup.dataset.ledgers.length).toBe(snapshot.ledgerEntries);
  const tableRows = Object.fromEntries(backup.tables.map((table) => [table.name, table.rows]));
  expect(tableRows.accounts).toBe(snapshot.accounts);
  expect(tableRows.stockItems).toBe(snapshot.items);
  expect(tableRows.vouchers).toBe(snapshot.vouchers);
  expect(tableRows.ledgers).toBe(snapshot.ledgerEntries);
  expect(backup.totalRows).toBe(backup.tables.reduce((sum, table) => sum + table.rows, 0));
  expect(backup.dataset.accounts.some((row) => row.name === ledgerName)).toBe(true);
  expect(backup.dataset.stockItems.some((row) => row.name === stockName)).toBe(true);
  await expect(
    page.getByRole('status').filter({ hasText: /JSON backup downloaded · SHA-256/ }).last(),
  ).toBeVisible();
  await expectNoPageOverflow(page, 'backup screen 1440');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'backup screen 1280');
  await page.screenshot({ path: shotPath('06-data-backup'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  // Mutate: change both opening figures, add a master of each kind and post one voucher.
  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await page.getByLabel('Search accounts').fill(ledgerName);
  await page.getByRole('button', { name: `Open ${ledgerName}` }).click();
  await page.locator('#account-opening').fill('8888');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(ledgerName, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New account' }).click();
  await page.locator('#account-name').fill(extraAccount);
  await page.locator('#account-group').selectOption('creditor');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByLabel('Search accounts').fill('');
  await expect(page.getByText(extraAccount, { exact: true })).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByLabel('Search items').fill(stockName);
  await page.locator('tr').filter({ hasText: stockName }).getByRole('button', { name: 'Alter' }).click();
  await page.locator('#item-opening-qty').fill('3');
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await expect(page.getByText(stockName, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New item' }).click();
  await page.locator('#item-name').fill(extraItem);
  await page.getByRole('button', { name: 'Save item' }).evaluate((el) => (el as HTMLElement).click());
  await page.getByLabel('Search items').fill('');
  await expect(page.getByText(extraItem, { exact: true })).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await page.locator('#voucher-party').fill(buyer);
  await page.locator('#voucher-gstin').fill('27AAPFU0939F1ZV');
  await page.locator('input[id$="-ledger"]').first().fill('Consulting services');
  await page.locator('textarea[id$="-description"]').first().fill(`Restore probe ${run}`);
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('input[id$="-rate"]').first().fill('500');
  await page.locator('select[id$="-gst"]').first().selectOption('18');
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  const posted = page.getByRole('dialog').filter({ hasText: /posted/i });
  if (!(await posted.isVisible({ timeout: 4000 }).catch(() => false))) {
    const allow = page.getByRole('button', { name: 'Allow once' });
    if (await allow.isVisible({ timeout: 1500 }).catch(() => false)) await allow.click();
  }
  await expect(posted).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press('Escape');

  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await expect(page.getByText(buyer).first()).toBeVisible();
  await openBackup(page);
  const mutated = await exportCounts(page);
  expect(mutated.vouchers).toBeGreaterThan(snapshot.vouchers);
  expect(mutated.accounts).toBeGreaterThan(snapshot.accounts);
  expect(mutated.items).toBeGreaterThan(snapshot.items);

  // Re-import the same file: the manifest verifies, the dialog states the incoming rows,
  // and the restore replaces the mutated books.
  const restoreCard = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Restore a JSON backup', level: 2 }) });
  await page.locator('input[type="file"][accept*="json"]').setInputFiles(backupPath);
  const confirm = page.getByRole('dialog', { name: "Replace this workspace's books?" });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByText(/Manifest intact · SHA-256/)).toBeVisible();
  await expect(confirm.getByText(`Incoming: ${count(snapshot.vouchers, 'voucher')}`)).toBeVisible();
  await expect(confirm.getByText(`Currently posted: ${count(mutated.vouchers, 'voucher')}`)).toBeVisible();
  await confirm.getByRole('button', { name: 'Replace books' }).click();
  await expect(confirm).toBeHidden();
  await expect(
    page.getByRole('status').filter({ hasText: new RegExp(`Restored ${count(snapshot.vouchers, 'voucher')} from`) }).last(),
  ).toBeVisible();

  // Counts come back to the exported snapshot, and the restored masters carry the exported
  // opening balance and opening stock — not the values typed after the backup.
  await expect
    .poll(async () => JSON.stringify(await exportCounts(page)))
    .toBe(JSON.stringify(snapshot));

  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await page.getByLabel('Search accounts').fill(run);
  await expect(page.getByText(ledgerName, { exact: true })).toBeVisible();
  await expect(page.getByText(extraAccount, { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: `Open ${ledgerName}` }).click();
  await expect(page.locator('#account-opening')).toHaveValue('7777');
  await expect(page.locator('#account-opening-side')).toHaveValue('dr');
  await page.getByRole('button', { name: 'Quit' }).first().click();
  await expectNoPageOverflow(page, 'restored account list 1440');

  await page.evaluate(() => {
    window.location.hash = '#/erp/ledgers';
  });
  await page.getByLabel('Search ledgers').fill(ledgerName);
  await expect(page.getByText('Dr ₹7,777').first()).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/items';
  });
  await page.getByLabel('Search items').fill(run);
  await expect(page.getByText(stockName, { exact: true })).toBeVisible();
  await expect(page.getByText(extraItem, { exact: false })).toHaveCount(0);
  await page.locator('tr').filter({ hasText: stockName }).getByRole('button', { name: 'Alter' }).click();
  await expect(page.locator('#item-opening-qty')).toHaveValue('9');
  await expect(page.locator('#item-opening-rate')).toHaveValue('250');
  await page.getByRole('button', { name: 'Quit' }).first().click();
  await expectNoPageOverflow(page, 'restored item list 1280');
  await page.screenshot({ path: shotPath('06-data-restored'), fullPage: true });

  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await expect(page.getByText(buyer)).toHaveCount(0);
  await expect(page.getByText(/vouchers? · ₹/i)).toBeVisible();

  // The restored books survive the round-trip to the workspace API.
  await page.waitForTimeout(3500);
  await page.reload();
  await openBackup(page);
  await expect
    .poll(async () => JSON.stringify(await exportCounts(page)))
    .toBe(JSON.stringify(snapshot));
  await page.evaluate(() => {
    window.location.hash = '#/erp/accounts';
  });
  await page.getByLabel('Search accounts').fill(ledgerName);
  await page.getByRole('button', { name: `Open ${ledgerName}` }).click();
  await expect(page.locator('#account-opening')).toHaveValue('7777');
  await page.getByRole('button', { name: 'Quit' }).first().click();

  // An edited backup is refused with the evidence, and no confirmation dialog is offered.
  const tamperedPath = testInfo.outputPath('workspace-backup-tampered.json');
  const edited = JSON.parse(text) as typeof backup;
  edited.dataset.accounts[0].name = `${edited.dataset.accounts[0].name} (edited)`;
  writeFileSync(tamperedPath, JSON.stringify(edited, null, 2));
  await openBackup(page);
  await page.locator('input[type="file"][accept*="json"]').setInputFiles(tamperedPath);
  await expect(restoreCard.getByRole('alert')).toContainText('changed after it was written');
  await expect(page.getByRole('dialog', { name: "Replace this workspace's books?" })).toHaveCount(0);

  await expectNoPageOverflow(page, 'backup screen final 1440');
  await attachConsole(testInfo, log, 'data-backup');
  expect(log.pageErrors).toEqual([]);
});
