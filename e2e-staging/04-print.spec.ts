import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
  attachConsole,
  expectNoPageOverflow,
  pickOrCreateParty,
  shotPath,
  signIn,
  watchConsole,
} from './helpers';

const run = Date.now().toString(36);

async function installPrintRecorder(page: Page) {
  await page.addInitScript(() => {
    const record = () => {
      const html = document.documentElement.outerHTML;
      (window as unknown as Record<string, unknown>).__printedFrameHtml = html;
      try {
        (window.parent as unknown as Record<string, unknown>).__lastPrintHtml = html;
      } catch {
        // Cross-origin frames cannot reach the parent; the frame copy above is enough.
      }
    };
    window.print = record;
  });
}

async function capturePrint(page: Page, trigger: () => Promise<void>): Promise<string> {
  await page.evaluate(() => {
    delete (window as unknown as Record<string, unknown>).__lastPrintHtml;
  });
  await trigger();
  await page.waitForFunction(
    () => typeof (window as unknown as Record<string, unknown>).__lastPrintHtml === 'string',
    undefined,
    { timeout: 8_000 },
  );
  return page.evaluate(
    () => (window as unknown as Record<string, unknown>).__lastPrintHtml as string,
  );
}

async function pdfText(
  page: Page,
  html: string,
  layout: 'gst' | 'classic' | 'retail',
  testInfo: TestInfo,
): Promise<string> {
  const sheet = await page.context().newPage();
  await sheet.setContent(html, { waitUntil: 'load' });
  const path = testInfo.outputPath(`${layout}.pdf`);
  await sheet.pdf({
    path,
    printBackground: true,
    ...(layout === 'retail'
      ? { width: '80mm', height: '220mm' }
      : layout === 'classic'
        ? { format: 'A5' as const }
        : { format: 'A4' as const }),
  });
  await sheet.close();
  return execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
}

async function setSwitch(page: Page, name: RegExp, on: boolean) {
  const control = page.getByRole('switch', { name });
  await expect(control).toBeVisible();
  if ((await control.getAttribute('aria-checked')) !== String(on)) await control.click();
}

async function printFromDayBook(page: Page, number: string): Promise<string> {
  await page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  const row = page.locator('tr').filter({ hasText: number }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: number }).click();
  const html = await capturePrint(page, async () => {
    await page.getByRole('button', { name: 'Print', exact: true }).click();
  });
  await page.keyboard.press('Escape');
  return html;
}

test('print layouts, settings, logo and Save as PDF', async ({ page }, testInfo) => {
  const log = watchConsole(page);
  await installPrintRecorder(page);
  await signIn(page);
  const party = `Print buyer ${run}`;
  const narration = `Print narration ${run}`;

  // The company GSTIN is what auto-heading checks; set it through the print settings screen.
  await page.evaluate(() => {
    window.location.hash = '#/erp/print-settings';
  });
  await expect(page.getByRole('heading', { name: 'Print settings', exact: true, level: 2 })).toBeVisible();
  const companyGstin = `27AAPFU0939F1Z${run.slice(-1).toUpperCase()}`;
  await page.locator('#cfg-company-gstin').fill(companyGstin);
  await page.locator('#cfg-company-pan').fill(`QA${run}`);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /Print settings saved/ }).last()).toBeVisible();

  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await pickOrCreateParty(page, party);
  await page.locator('#voucher-gstin').fill('27AAPFU0939F1ZV');
  await page.locator('input[id$="-ledger"]').first().fill('Consulting services');
  await page.locator('textarea[id$="-description"]').first().fill(`Print QA ${run}`);
  await page.locator('input[id$="-qty"]').first().fill('1');
  await page.locator('input[id$="-rate"]').first().fill('1000');
  await page.locator('select[id$="-gst"]').first().selectOption('18');
  await page.locator('#voucher-narration').fill(narration);
  await page.getByRole('button', { name: 'Accept voucher' }).click();
  const posted = page.getByRole('dialog').filter({ hasText: /posted/i });
  await expect(posted).toBeVisible();
  const number = (await posted.innerText()).match(/SAL\/[0-9A-Z/.-]+/)?.[0] ?? '';
  expect(number).toMatch(/^SAL\//);
  await posted.getByRole('button', { name: 'Print', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Print invoice' });
  await expect(dialog).toBeVisible();
  const layouts = [
    { id: 'gst' as const, paper: /@page \{ size: A4/ },
    { id: 'classic' as const, paper: /@page \{ size: A5/ },
    { id: 'retail' as const, paper: /@page \{ size: 80mm auto/ },
  ];

  for (const layout of layouts) {
    await dialog.locator(`[data-layout-option="${layout.id}"]`).click();
    const preview = page.locator('iframe[title="Invoice print preview"]');
    const html = (await preview.getAttribute('srcdoc')) ?? '';
    expect(html).toContain(`data-layout="${layout.id}"`);
    expect(html).toMatch(layout.paper);
    expect(html).toContain('TAX INVOICE');
    expect(html).toContain(number);
    expect(html).toContain(party);
    expect(html).toContain('₹1,180.00');
    const text = await pdfText(page, html, layout.id, testInfo);
    expect(text).toContain(number);
    expect(text).toContain(party);
    expect(text).toContain('We declare that this invoice');
    expect(text).toContain('Goods once sold');
  }
  await expectNoPageOverflow(page, 'print dialog 1440');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoPageOverflow(page, 'print dialog 1280');
  await page.screenshot({ path: shotPath('04-print-layouts'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  const savedPdfHtml = await capturePrint(page, async () => {
    await dialog.getByRole('button', { name: 'Save as PDF' }).click();
  });
  await expect(page.getByRole('status').filter({ hasText: /Save as PDF/ })).toBeVisible();
  expect(savedPdfHtml).toContain(number);
  expect(savedPdfHtml).toContain(party);
  const pdfFromButton = await pdfText(page, savedPdfHtml, 'gst', testInfo);
  expect(pdfFromButton).toContain(number);
  expect(pdfFromButton).toContain(party);
  expect(pdfFromButton).toContain('Goods once sold');

  const printedHtml = await capturePrint(page, async () => {
    await dialog.getByRole('button', { name: 'Print', exact: true }).click();
  });
  expect(printedHtml).toContain(number);

  // Settings: every switch below has to reach the same sheet the print button uses.
  await dialog.getByRole('button', { name: 'Print settings' }).click();
  await expect(page.getByRole('heading', { name: 'Print settings', exact: true, level: 2 })).toBeVisible();
  await page.locator('[data-layout-option="gst"]').click();
  await setSwitch(page, /Print copy title/, true);
  await setSwitch(page, /Print company PAN/, true);
  await setSwitch(page, /Print GST separately with items \(tax invoice\)/, true);
  await setSwitch(page, /Print narration/, true);
  await setSwitch(page, /Print user signature/, true);
  await setSwitch(page, /Print landscape mode/, true);
  await setSwitch(page, /Print page no\. in multi-page invoice/, true);
  await setSwitch(page, /Print daily message/, true);
  await setSwitch(page, /Print a logo/, true);
  await page.locator('#cfg-company-pan').fill('AAACN1234F');
  await page.locator('#cfg-bank').fill('HDFC Bank · A/c 50210 · IFSC HDFC0001234');
  await page.locator('#cfg-terms').fill(`QA terms ${run}. Goods once sold will not be taken back.`);
  await page.locator('#cfg-signatory').fill(`QA Signatory ${run}`);
  await page.locator('#cfg-daily-message').fill(`QA daily ${run}`);
  await page.locator('#cfg-logo-file').setInputFiles(
    join(process.cwd(), 'e2e-staging', 'fixtures', 'tiny.png'),
  );
  const settingsPreview = page.locator('iframe[title="Print settings preview"]');
  const settingsHtml = (await settingsPreview.getAttribute('srcdoc')) ?? '';
  expect(settingsHtml).toContain('ORIGINAL FOR');
  expect(settingsHtml).toContain('PAN AAACN1234F');
  expect(settingsHtml).toContain('HDFC Bank');
  expect(settingsHtml).toContain(`QA terms ${run}`);
  expect(settingsHtml).toContain(`QA Signatory ${run}`);
  expect(settingsHtml).toContain('Prepared by');
  expect(settingsHtml).toContain('Page 1 of 1');
  expect(settingsHtml).toContain('data:image/png;base64');
  expect(settingsHtml).toContain('<th class="num">CGST</th>');
  expect(settingsHtml).toContain('<th class="num">SGST</th>');
  expect(settingsHtml).toMatch(/@page \{ size: A4 landscape/);
  expect(settingsHtml).toContain('class="layout-gst boxed landscape"');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /Print settings saved/ }).last()).toBeVisible();

  const withSettings = await printFromDayBook(page, number);
  expect(withSettings).toContain('ORIGINAL FOR');
  expect(withSettings).toContain('PAN AAACN1234F');
  expect(withSettings).toContain('HDFC Bank');
  expect(withSettings).toContain(`QA terms ${run}`);
  expect(withSettings).toContain(`QA Signatory ${run}`);
  expect(withSettings).toContain('Prepared by');
  expect(withSettings).toContain('Page 1 of 1');
  expect(withSettings).toContain('data:image/png;base64');
  expect(withSettings).toContain(`<strong>Narration</strong>`);
  expect(withSettings).toContain('<th class="num">CGST</th>');
  expect(withSettings).toContain('landscape');
  const settingsPdf = await pdfText(page, withSettings, 'gst', testInfo);
  expect(settingsPdf).toContain('PAN AAACN1234F');
  expect(settingsPdf).toContain(`QA terms ${run}`);
  expect(settingsPdf).toContain('Page 1 of 1');

  // The same switches, off, take the blocks back out.
  await page.evaluate(() => {
    window.location.hash = '#/erp/print-settings';
  });
  await setSwitch(page, /Print copy title/, false);
  await setSwitch(page, /Print narration/, false);
  await setSwitch(page, /Print company PAN/, false);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /Print settings saved/ }).last()).toBeVisible();
  const withoutSettings = await printFromDayBook(page, number);
  expect(withoutSettings).not.toContain('ORIGINAL FOR');
  expect(withoutSettings).not.toContain('<strong>Narration</strong>');
  expect(withoutSettings).not.toContain('PAN AAACN1234F');
  expect(withoutSettings).toContain('HDFC Bank');

  await attachConsole(testInfo, log, 'print');
  expect(log.pageErrors).toEqual([]);
});

test('a template that says BILL OF SUPPLY never overrides a sales tax invoice heading', async ({
  page,
}, testInfo) => {
  const log = watchConsole(page);
  await installPrintRecorder(page);
  await signIn(page);

  await page.evaluate(() => {
    window.location.hash = '#/erp/prints';
  });
  await page.getByRole('button', { name: 'New sheet' }).click();
  await page.locator('#tpl-name').fill(`Conflict sheet ${run}`);
  await page.getByRole('button', { name: 'Sales', exact: true }).click();
  await page.locator('#tpl-heading').fill('BILL OF SUPPLY');
  await page.getByRole('button', { name: 'Save sheet' }).click();
  await expect(page.getByRole('status').filter({ hasText: /is saved/ })).toBeVisible();

  const daybook = page.evaluate(() => {
    window.location.hash = '#/erp/daybook';
  });
  await daybook;
  const row = page.locator('tr').filter({ hasText: /SAL\/2026-27\// }).first();
  await expect(row).toBeVisible();
  const number = (await row.getByRole('button').first().innerText()).trim();
  const html = await printFromDayBook(page, number);
  expect(html).toContain('<h2>TAX INVOICE</h2>');
  expect(html).not.toContain('BILL OF SUPPLY');
  expect(html).toContain(number);

  await attachConsole(testInfo, log, 'template-conflict');
  expect(log.pageErrors).toEqual([]);
});
