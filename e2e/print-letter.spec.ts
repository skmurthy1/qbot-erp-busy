import { execFileSync } from 'node:child_process';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';
const PREVIEW = 'iframe[title="Invoice print preview"]';

// The sheet's own column widths, in points, from the sample. 96 CSS pixels make 72pt,
// so each width lands at width * 4/3 px in the browser.
const COLUMNS = [22.6, 165, 44.1, 40.2, 36.3, 64.3, 52.3, 64.3, 69.4];
const PX_PER_PT = 96 / 72;

test.describe.configure({ timeout: 180_000 });

async function signUp(page: Page) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await page.goto('/?cloud=1#/erp/signup');
  await page.getByLabel('Business name').fill(`Letter Print ${stamp}`);
  await page.getByLabel('Owner name').fill('Asha Rao');
  await page.getByLabel('Mobile').fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByLabel('Email').fill(`letter-${stamp}@example.in`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /Create workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  const cloudStatus = page.getByRole('button', { name: /^Cloud status:/ });
  await cloudStatus.click();
  await expect(page.getByText(/Saved \d|Cloud copy active/)).toBeVisible({ timeout: 20_000 });
  await cloudStatus.click();
}

async function setCompanyGstin(page: Page) {
  await page.evaluate(() => {
    window.location.hash = '#/erp/print-settings';
  });
  await expect(
    page.getByRole('heading', { name: 'Print settings', exact: true, level: 2 }),
  ).toBeVisible();
  await page.locator('#cfg-company-gstin').fill('27AAPFU0939F1ZV');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Print settings saved.')).toBeVisible();
}

async function postVoucher(page: Page) {
  await page.evaluate(() => {
    window.location.hash = '#/erp/voucher';
  });
  await expect(page.locator('#voucher-party')).toBeVisible();
  await page.locator('#voucher-party').fill('Nexora Print Buyer');
  await page.locator('#voucher-gstin').fill('27AAPFU0939F1ZV');
  await page
    .locator('#voucher-party-address')
    .fill('Westline Towers, 14 MG Road\nBengaluru 560001');
  await page.locator('input[id$="-ledger"]').first().fill('Consulting services');
  await page.locator('textarea[id$="-description"]').first().fill('Annual maintenance, 2026-27');
  await page.locator('input[id$="-hsn"]').first().fill('998313');
  await page.locator('input[id$="-qty"]').first().fill('2');
  await page.locator('input[id$="-rate"]').first().fill('500');
  await page.locator('select[id$="-gst"]').first().selectOption('18');
  await page.getByRole('button', { name: 'Post to ledgers' }).click();
  await expect(page.getByRole('dialog').filter({ hasText: /posted/i })).toBeVisible();
}

async function openLetterPreview(page: Page): Promise<string> {
  await page.getByRole('dialog').filter({ hasText: /posted/i }).getByRole('button', { name: 'Print', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Print invoice' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('[data-layout-option]')).toHaveCount(4);
  await page.locator('[data-layout-option="letter"]').click();
  await expect(page.locator('[data-layout-option="letter"]')).toHaveAttribute('aria-pressed', 'true');
  const preview = page.frameLocator(PREVIEW);
  await expect(preview.getByText('Original Copy')).toBeVisible();
  await expect(preview.getByText('TAX INVOICE')).toBeVisible();
  const html = await page.locator(PREVIEW).getAttribute('srcdoc');
  expect(html).toBeTruthy();
  return html as string;
}

function hasTool(command: string, versionFlag: string): boolean {
  try {
    execFileSync(command, [versionFlag], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function renderPdf(page: Page, html: string, testInfo: TestInfo) {
  const sheet = await page.context().newPage();
  await sheet.setContent(html, { waitUntil: 'load' });
  const path = testInfo.outputPath('letter-invoice.pdf');
  await sheet.pdf({ path, preferCSSPageSize: true, printBackground: true });
  await sheet.close();
  return path;
}

test('the letter sheet prints from the voucher preview with the sample geometry', async ({
  page,
}, testInfo) => {
  await signUp(page);
  await setCompanyGstin(page);
  await postVoucher(page);
  const html = await openLetterPreview(page);

  // The literal labels the sample carries, not paraphrases.
  for (const label of [
    'Original Copy',
    'TAX INVOICE',
    'Invoice No.',
    'Dated',
    'Place of Supply',
    'Reverse Charge',
    'Billed to :',
    'Shipped to :',
    'GSTIN / UIN',
    'Description of Goods',
    'HSN/SAC',
    'List Price',
    'Amount(₹)',
    'Grand Total ₹',
    'Tax Rate',
    'Taxable Amt.',
    'CGST Amt.',
    'SGST Amt.',
    'Total Tax',
    'Terms &amp; Conditions',
    'E.&amp; O.E.',
    "Receiver's Signature",
    'Authorised Signatory',
  ]) {
    expect(html).toContain(label);
  }
  expect(html).toContain('data-layout="letter"');
  expect(html).toContain('Annual maintenance, 2026-27');
  expect(html).toContain('Westline Towers, 14 MG Road');
  expect(html).toContain('Bengaluru 560001');

  // The nine columns keep the sample's order and widths.
  const headers = [
    'S.N.',
    'Description of Goods',
    'HSN/SAC Code',
    'Qty.',
    'Unit',
    'List Price',
    'Discount',
    'Price',
    'Amount(₹)',
  ];

  // Position check on the rendered sheet: one 558.5pt x 728.4pt frame and the nine
  // column boxes sized to the sample's rules.
  const sheetPage = await page.context().newPage();
  await sheetPage.setContent(html, { waitUntil: 'load' });
  await sheetPage.emulateMedia({ media: 'print' });
  const frame = await sheetPage.evaluate(() => {
    const rect = (selector: string) => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      return box ? { top: box.top, width: box.width, height: box.height } : null;
    };
    return {
      sheet: rect('.sheet'),
      row: rect('.items tbody tr.line'),
      totals: rect('.totalswrap'),
      summary: rect('.summary'),
      foot: rect('.foot'),
    };
  });
  expect(frame.sheet?.width).toBeCloseTo(558.5 * PX_PER_PT, 0);
  expect(frame.sheet?.height).toBeCloseTo(728.4 * PX_PER_PT, 0);
  // A line with a description takes its extra 8.5pt line, and the filler gives that
  // height back so the totals, summary and foot stay on the sample's baselines.
  const near = (value: number | undefined, points: number) =>
    expect(Math.abs((value ?? 0) - points * PX_PER_PT)).toBeLessThan(2);
  near(frame.row?.height, 7 + 9 + 8.5 + 0.36);
  near(frame.totals?.top, 505.7);
  near(frame.summary?.top, 574.2);
  near(frame.foot?.top, 635.6);
  near(frame.foot?.height, 93.2);

  const boxes = await sheetPage.locator('.items thead th').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        text: (element as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
        left: rect.left,
        width: rect.width,
      };
    }),
  );
  expect(boxes).toHaveLength(COLUMNS.length);
  expect(boxes.map((box) => box.text)).toEqual(headers);
  boxes.forEach((box, index) => {
    expect(box.width).toBeCloseTo(COLUMNS[index] * PX_PER_PT, 0);
    if (index > 0) expect(box.left).toBeGreaterThan(boxes[index - 1].left);
  });
  await sheetPage.close();

  // A real PDF from the same markup: Letter media box, one page, and extracted text.
  const path = await renderPdf(page, html, testInfo);
  if (hasTool('pdfinfo', '-v')) {
    const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' });
    expect(info).toMatch(/Page size:\s+612 x 792 pts \(letter\)/);
    expect(info).toMatch(/Pages:\s+1/);
  }

  if (hasTool('pdftotext', '-v')) {
    const text = execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
    for (const label of [
      'Original Copy',
      'TAX INVOICE',
      'Invoice No.',
      'Description of Goods',
      'HSN/SAC',
      'List Price',
      'Grand Total',
      'Tax Rate',
      'Terms & Conditions',
      'Authorised Signatory',
    ]) {
      expect(text).toContain(label);
    }
    expect(text).toMatch(/Rupees .+ Only/);
  }
});

