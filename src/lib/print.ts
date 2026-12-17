import type { TenantClient } from '@/types/admin';
import type {
  Employee,
  ErpDataset,
  InvoicePrintSettings,
  PrintTemplate,
  SalaryLine,
  Voucher,
  VoucherLine,
} from '@/types/erp';
import { VOUCHER_META } from './constants';
import { formatDate } from './date';
import { formatINRDecimal } from './money';
import {
  DEFAULT_ACCENT,
  DEFAULT_LAYOUT,
  DEFAULT_MARGIN,
  DEFAULT_PAPER,
  RETAIL_LAYOUT,
  pickPrintTemplate,
  printContext,
  type PrintExtras,
  resolveTemplate,
  rupeeInWords,
  type TemplateContext,
  voucherPrintExtras,
} from './printTemplates';
import { invoiceHeading, resolveInvoicePrint } from './printSettings';
import { letterInvoiceHtml } from './printLetter';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A line's extra description, unless it only repeats the item name in another case. */
function lineDescription(line: VoucherLine): string {
  const description = (line.description ?? '').trim();
  if (!description) return '';
  return description.toLowerCase() === (line.ledgerName ?? '').trim().toLowerCase()
    ? ''
    : description;
}

/** The description with each sub-line a bill printed broken onto its own line. */
function descriptionHtml(line: VoucherLine): string {
  return lineDescription(line)
    .split(/\n+/)
    .map((part) => escapeHtml(part.trim()))
    .filter(Boolean)
    .join('<br/>');
}

/**
 * A firm's own words, resolved and then made safe for the sheet. Newlines become line
 * breaks, so a paragraph typed into the designer reads as a paragraph on the paper.
 */
function freeText(text: string, ctx: TemplateContext): string {
  const lines = resolveTemplate(text, ctx)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return '';
  return lines.map(escapeHtml).join('<br/>');
}

/**
 * P-217 — the printed voucher.
 *
 * Without a template this renders exactly the sheet the app has always printed, which is
 * the fallback a company gets before it opens the designer. With one, the layout switches
 * decide which columns and blocks appear, the heading and footer carry the firm's own
 * text through `{placeholder}` and `{#condition}` resolution, and the paper, margin and
 * accent come from the sheet rather than from this file.
 */
export function voucherHtml(
  client: TenantClient,
  voucher: Voucher,
  template?: PrintTemplate | null,
  extras?: PrintExtras,
  settingsInput?: InvoicePrintSettings,
): string {
  const settings = resolveInvoicePrint(settingsInput, client, extras);
  // The BUSY-style letter is a complete sheet of its own: it owns its paper, rules and
  // baselines, so it does not go through the flexible block renderer below.
  if (settings.layout === 'letter') {
    return letterInvoiceHtml(client, voucher, settings, extras);
  }
  // The Configure Sales Invoice screen owns the sheet: its layout decides the blocks, and
  // its heading, footer and switches carry the firm's words. A legacy template still styles
  // the designer preview and supplies paper/accent, but cannot contradict the saved sheet.
  const sheetDriven = settingsInput !== undefined;
  const flags = sheetDriven
    ? settings.layout === 'retail'
      ? RETAIL_LAYOUT
      : DEFAULT_LAYOUT
    : template
      ? template.flags
      : DEFAULT_LAYOUT;
  const toggles = settings.toggles;
  const taxEnabled = settings.taxType === 'gst';
  const accent = template?.accent ?? DEFAULT_ACCENT;
  const meta = VOUCHER_META[voucher.type];
  const ctx = printContext(client, voucher, template, extras);

  const heading = invoiceHeading(settings, voucher.type, Boolean(settings.companyGstin));
  const templateHeading = template && !sheetDriven ? freeText(template.heading, ctx) : '';
  const strap =
    templateHeading && templateHeading.trim().toLowerCase() !== heading.trim().toLowerCase()
      ? templateHeading
      : '';
  const templateFooter = template && !sheetDriven ? freeText(template.footer, ctx) : '';
  const intraState = voucher.igst <= 0.009;
  const party = voucher.partyName || '—';
  const lines = toggles.zeroAmountItems
    ? voucher.lines
    : voucher.lines.filter((line) => Math.abs(line.taxable) > 0.009);

  const partyBlock = toggles.partyDetails
    ? `<div class="party">
        <p class="label">${voucher.type === 'purchase' ? 'Supplier' : 'Billed to'}</p>
        <strong>${escapeHtml(party)}</strong>
        <p class="muted">${escapeHtml(voucher.partyGstin || 'Unregistered')}</p>
        <p class="muted">Place of supply ${escapeHtml((voucher.partyGstin?.slice(0, 2) || client.stateCode).padStart(2, '0'))}</p>
        ${
          !toggles.billingShipping && extras?.billingAddress
            ? `<p class="muted">${escapeHtml(extras.billingAddress)}</p>`
            : ''
        }
        ${
          toggles.billingShipping && extras?.billingAddress
            ? `<p class="muted"><span class="label">Billing</span> ${escapeHtml(extras.billingAddress)}</p>`
            : ''
        }
        ${
          toggles.billingShipping && extras?.shippingAddress
            ? `<p class="muted"><span class="label">Shipping</span> ${escapeHtml(extras.shippingAddress)}</p>`
            : ''
        }
      </div>`
    : '';

  const logo = settings.logo;
  const logoHtml =
    logo.enabled && logo.dataUrl && logo.printType !== 'text'
      ? `<img class="logo" src="${escapeHtml(logo.dataUrl)}" alt="" style="width:${logo.widthMm}mm;height:${logo.heightMm}mm" />`
      : '';
  const companyNameHtml =
    logo.enabled && logo.printType === 'logo' ? '' : `<h1>${escapeHtml(settings.companyName)}</h1>`;
  const companyHeader = settings.prePrintedHeader
    ? ''
    : `<div class="head ${logo.position}">
        <div class="brand">
          ${logoHtml}
          ${companyNameHtml}
          ${settings.headerLine ? `<p class="strap">${escapeHtml(settings.headerLine)}</p>` : ''}
          ${settings.companyAddress ? `<p class="muted">${escapeHtml(settings.companyAddress)}</p>` : ''}
          <p class="muted">${toggles.companyPan ? `${escapeHtml(settings.companyGstin)} · PAN ${escapeHtml(settings.companyPan)}` : settings.companyGstin ? `GSTIN ${escapeHtml(settings.companyGstin)}` : ''}</p>
        </div>
        <div class="meta">
          <h2>${escapeHtml(heading || meta.label.toUpperCase())}</h2>
          <p class="mono">${escapeHtml(voucher.number)}</p>
          <p class="muted">${formatDate(voucher.date)}</p>
          ${toggles.creationTime && voucher.createdAt ? `<p class="muted">Keyed ${escapeHtml(String(voucher.createdAt).slice(11, 16))}</p>` : ''}
        </div>
      </div>`;

  const headingBanner = settings.prePrintedHeader && heading
    ? `<p class="doc-title">${escapeHtml(heading)}</p>`
    : '';

  const stamps = [
    toggles.copyTitle ? `<p class="banner">ORIGINAL FOR ${escapeHtml(party)}</p>` : '',
    toggles.preAuthenticated ? '<p class="banner">PRE-AUTHENTICATED</p>' : '',
    toggles.quotationOrderChallan && !meta.posting ? '<p class="banner">NOT A TAX INVOICE</p>' : '',
    toggles.cancelledStamp && (voucher as unknown as { cancelled?: boolean }).cancelled
      ? '<p class="cancelled">CANCELLED</p>'
      : '',
  ]
    .filter(Boolean)
    .join('');

  const taxRows = [
    voucher.cgst ? `<tr><td>CGST</td><td class="num">${formatINRDecimal(voucher.cgst)}</td></tr>` : '',
    voucher.sgst ? `<tr><td>SGST</td><td class="num">${formatINRDecimal(voucher.sgst)}</td></tr>` : '',
    voucher.igst ? `<tr><td>IGST</td><td class="num">${formatINRDecimal(voucher.igst)}</td></tr>` : '',
  ].join('');

  const totalQty = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
  const totalsRows = `
    <tr><td>Subtotal</td><td class="num">${formatINRDecimal(voucher.subtotal)}</td></tr>
    ${flags.taxBreakup && taxEnabled ? taxRows : ''}
    ${toggles.totalsQty && totalQty > 0 ? `<tr><td>Total quantity</td><td class="num">${totalQty}</td></tr>` : ''}
    <tr class="grand"><td>Total</td><td class="num">${formatINRDecimal(voucher.total)}</td></tr>`;

  const words = `<p class="words"><strong>Amount in words:</strong> ${escapeHtml(rupeeInWords(voucher.total))}</p>`;
  const narrationBlock =
    toggles.narration && flags.narration && voucher.narration
      ? `<div class="note"><strong>Narration</strong><br/>${escapeHtml(voucher.narration)}</div>`
      : '';
  const itcBlock =
    toggles.itcEligibility && voucher.partyGstin
      ? '<p class="muted itc">Input tax credit eligible — the recipient may claim this tax against its output liability.</p>'
      : '';
  const bankBlock = settings.bankDetails
    ? `<div class="note"><strong>Bank details</strong><br/>${escapeHtml(settings.bankDetails)}</div>`
    : '';
  const declarationBlock = settings.declaration
    ? `<p class="decl"><strong>Declaration</strong> ${escapeHtml(settings.declaration)}</p>`
    : '';
  const termsBlock = settings.terms
    ? `<p class="terms"><strong>Terms &amp; conditions</strong> ${escapeHtml(settings.terms)}</p>`
    : '';
  const templateFooterBlock = templateFooter ? `<div class="foot">${templateFooter}</div>` : '';
  const dailyBlock = toggles.dailyMessage && settings.dailyMessage
    ? `<p class="daily">${escapeHtml(settings.dailyMessage)}</p>`
    : '';
  const preparedBy = toggles.userSignature
    ? `<p class="muted">Prepared by ${escapeHtml(client.ownerName)}</p>`
    : '';
  const signBlock = `<div class="sign">
      <div>Receiver's signature</div>
      <div>${escapeHtml(settings.signatory)}<br/><span class="muted">Authorised Signatory</span>${preparedBy}</div>
    </div>`;
  const eject = toggles.ejectPage ? '<div class="eject"></div>' : '';

  const hsnSummary = flags.hsn ? (() => {
    const groups = new Map<string, { taxable: number; tax: number }>();
    for (const line of lines) {
      if (!line.hsn) continue;
      const row = groups.get(line.hsn) ?? { taxable: 0, tax: 0 };
      row.taxable += line.taxable;
      row.tax += (line.taxable * line.gstRate) / 100;
      groups.set(line.hsn, row);
    }
    if (groups.size === 0) return '';
    const rows = Array.from(groups.entries())
      .map(
        ([hsn, row]) =>
          `<tr><td class="mono">${escapeHtml(hsn)}</td><td class="num">${formatINRDecimal(row.taxable)}</td><td class="num">${formatINRDecimal(row.tax)}</td></tr>`,
      )
      .join('');
    return `<table class="hsn"><thead><tr><th>HSN / SAC</th><th class="num">Taxable</th><th class="num">Tax</th></tr></thead><tbody>${rows}</tbody></table>`;
  })() : '';

  const compliance: string[] = [];
  if (voucher.rcm) {
    compliance.push('Reverse charge (RCM) — tax payable by the recipient in cash');
  }
  if (voucher.supplyType === 'export' || voucher.supplyType === 'sez') {
    compliance.push(
      voucher.lut
        ? `${voucher.supplyType === 'export' ? 'Export' : 'SEZ'} supply — zero-rated under LUT, without payment of IGST`
        : `${voucher.supplyType === 'export' ? 'Export' : 'SEZ'} supply — with payment of IGST`,
    );
  }
  const ack = voucher.einvoice;
  if (ack) {
    compliance.push(
      ack.cancelledAt
        ? `IRN ${ack.irn.slice(0, 16)}… (ACK ${ack.ackNumber}) — CANCELLED ${formatDate(
            ack.cancelledAt.slice(0, 10),
          )}${ack.cancelReason ? ` · reason code ${ack.cancelReason}` : ''}`
        : `IRN: ${escapeHtml(ack.irn)} · ACK No: ${escapeHtml(ack.ackNumber)}`,
    );
  } else if (voucher.irn) {
    compliance.push(`IRN: ${escapeHtml(voucher.irn)}`);
  }
  if (voucher.ewayBill) {
    const bill = voucher.ewayBill;
    compliance.push(
      bill.cancelledAt
        ? `e-Way Bill: ${escapeHtml(bill.number)} — CANCELLED${
            bill.cancelReason ? ` · reason code ${bill.cancelReason}` : ''
          }`
        : `e-Way Bill: ${escapeHtml(bill.number)} · Vehicle ${escapeHtml(bill.vehicle)} · valid till ${formatDate(bill.validUntil)}${
            bill.extensions?.length ? ` · extended ${bill.extensions.length}×` : ''
          }`,
    );
  } else if (voucher.ewayBillNo) {
    compliance.push(`e-Way Bill: ${escapeHtml(voucher.ewayBillNo)} · from the supplier's bill`);
  }
  const complianceBlock =
    flags.compliance && compliance.length
      ? `<div class="note"><strong>Statutory compliance</strong><br/>${compliance.map(escapeHtml).join('<br/>')}</div>`
      : '';

  const pageSize =
    settings.layout === 'retail'
      ? '80mm auto'
      : settings.layout === 'classic'
        ? 'A5'
        : template?.paper ?? DEFAULT_PAPER;
  const landscape = toggles.landscape && settings.layout !== 'retail';
  const paper = `${pageSize}${landscape ? ' landscape' : ''}`;
  const margin = toggles.fullPage ? 0 : settings.layout === 'retail' ? 4 : template?.marginMm ?? DEFAULT_MARGIN;
  const bodyClass = [
    `layout-${settings.layout}`,
    toggles.outerBox ? 'boxed' : 'plain',
    toggles.fullPage ? 'fullpage' : '',
    landscape ? 'landscape' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (settings.layout === 'retail') {
    const retailLines = lines
      .map((line) => {
        const tax = (line.taxable * line.gstRate) / 100;
        return `<tr>
          <td>${escapeHtml(line.ledgerName)}${lineDescription(line) ? `<br/><span class="muted">${descriptionHtml(line)}</span>` : ''}</td>
          <td class="num">${line.quantity ?? ''}${line.unit ? ` ${escapeHtml(line.unit)}` : ''}</td>
          <td class="num">${formatINRDecimal(line.rate ?? 0)}</td>
          ${toggles.gstSeparatelyRetail && taxEnabled ? `<td class="num">${line.gstRate}%</td>` : ''}
          <td class="num">${formatINRDecimal(line.taxable + tax)}</td>
        </tr>`;
      })
      .join('');
    const cols = 4 + (toggles.gstSeparatelyRetail && taxEnabled ? 1 : 0);
    return `<!doctype html>
<html><head><meta charset="utf-8" />
<title>${escapeHtml(voucher.number)} · ${escapeHtml(settings.companyName)}</title>
<style>
  @page { size: ${paper}; margin: ${margin}mm; }
  * { box-sizing: border-box; }
  body { font-family: "Consolas", "Courier New", monospace; color: #111; font-size: 10px; margin: 0; }
  .sheet { width: 72mm; margin: 0 auto; }
  .head { text-align: center; border-bottom: 1px dashed #555; padding-bottom: 6px; }
  .head h1 { font-size: 14px; margin: 0; letter-spacing: .04em; }
  .head .strap { margin: 2px 0; font-size: 9px; text-transform: uppercase; letter-spacing: .12em; }
  .muted { color: #555; font-size: 9px; margin: 1px 0; }
  .meta { margin-top: 6px; }
  .meta h2 { font-size: 11px; margin: 2px 0; letter-spacing: .1em; }
  .party { margin: 6px 0; }
  .label { font-size: 8px; letter-spacing: .14em; text-transform: uppercase; color: #666; }
  .banner { text-align: center; font-size: 8px; letter-spacing: .16em; border: 1px dashed #666; padding: 2px; margin: 4px 0; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  th, td { padding: 2px 1px; text-align: left; vertical-align: top; }
  th { font-size: 8px; text-transform: uppercase; letter-spacing: .08em; border-bottom: 1px dashed #666; }
  .boxed th, .boxed td { border-bottom: 1px dotted #999; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: inherit; }
  .totals { margin-top: 6px; }
  .totals td { padding: 1px 0; }
  .totals .grand td { border-top: 1px dashed #333; font-weight: 700; font-size: 11px; }
  .words { font-size: 9px; margin: 4px 0; }
  .note, .decl, .terms, .daily, .foot { font-size: 8px; margin-top: 6px; }
  .eject { page-break-after: always; }
  .pagefoot { margin-top: 4px; font-size: 8px; text-align: center; color: #555; }
</style></head>
<body class="${bodyClass}" data-layout="retail">
<div class="sheet">
  ${stamps}
  ${companyHeader}
  ${headingBanner}
  ${partyBlock}
  <table>
    <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th>${toggles.gstSeparatelyRetail && taxEnabled ? '<th class="num">GST</th>' : ''}<th class="num">Amount</th></tr></thead>
    <tbody>${retailLines || `<tr><td colspan="${cols}" class="muted">No item lines</td></tr>`}</tbody>
  </table>
  <table class="totals">${totalsRows}</table>
  ${words}
  ${narrationBlock}
  ${itcBlock}
  ${complianceBlock}
  ${bankBlock}
  ${declarationBlock}
  ${termsBlock}
  ${templateFooterBlock}
  ${dailyBlock}
  ${toggles.pageNo ? '<p class="pagefoot">Page 1 of 1</p>' : ''}
</div>
${eject}
</body></html>`;
  }

  const taxColumns = toggles.gstSeparatelyTax && taxEnabled
    ? intraState
      ? [
          { head: 'CGST', num: true, cell: (line: VoucherLine) => `<td class="num">${formatINRDecimal((line.taxable * line.gstRate) / 200)}</td>` },
          { head: 'SGST', num: true, cell: (line: VoucherLine) => `<td class="num">${formatINRDecimal((line.taxable * line.gstRate) / 200)}</td>` },
        ]
      : [{ head: 'IGST', num: true, cell: (line: VoucherLine) => `<td class="num">${formatINRDecimal((line.taxable * line.gstRate) / 100)}</td>` }]
    : [];

  const columns: { head: string; num: boolean; cell: (line: VoucherLine) => string }[] = [
    {
      head: 'Item / ledger',
      num: false,
      cell: (line) =>
        `<td>${escapeHtml(line.ledgerName)}${lineDescription(line) ? `<br/><span class="muted">${descriptionHtml(line)}</span>` : ''}</td>`,
    },
    ...(flags.hsn ? [{ head: 'HSN / SAC', num: false, cell: (line: VoucherLine) => `<td class="mono">${line.hsn ? escapeHtml(line.hsn) : '—'}</td>` }] : []),
    ...(flags.quantity ? [{ head: 'Qty', num: true, cell: (line: VoucherLine) => `<td class="num">${line.quantity ?? ''}${line.unit ? ` ${escapeHtml(line.unit)}` : ''}</td>` }] : []),
    ...(flags.rate ? [{ head: 'Rate', num: true, cell: (line: VoucherLine) => `<td class="num">${line.rate ? formatINRDecimal(line.rate) : ''}</td>` }] : []),
    ...(flags.gstColumn && taxEnabled ? [{ head: 'GST', num: true, cell: (line: VoucherLine) => `<td class="num">${line.gstRate}%</td>` }] : []),
    ...taxColumns,
    { head: 'Taxable', num: true, cell: (line: VoucherLine) => `<td class="num">${formatINRDecimal(line.taxable)}</td>` },
  ];
  const headCells = columns.map((column) => `<th${column.num ? ' class="num"' : ''}>${column.head}</th>`).join('');
  const rowHtml = (line: VoucherLine) => `<tr>${columns.map((column) => column.cell(line)).join('')}</tr>`;

  const rowsPerPage = settings.layout === 'classic' ? 12 : (template?.paper === 'A5' ? 10 : 18);
  const chunks: VoucherLine[][] = [];
  if (toggles.pageNo) {
    for (let index = 0; index < Math.max(1, lines.length); index += rowsPerPage) {
      chunks.push(lines.slice(index, index + rowsPerPage));
    }
  } else {
    chunks.push(lines);
  }

  const pages = chunks
    .map((chunk, index) => {
      const last = index === chunks.length - 1;
      const middle =
        index > 0
          ? `<div class="runhead">${escapeHtml(settings.companyName)} · ${escapeHtml(voucher.number)} · ${escapeHtml(party)}</div>`
          : `${stamps}${companyHeader}${headingBanner}${partyBlock}`;
      return `<section class="page">
        ${middle}
        ${strap ? `<p class="strap-line">${strap}</p>` : ''}
        <table class="lines">
          <thead><tr>${headCells}</tr></thead>
          <tbody>${chunk.map(rowHtml).join('') || `<tr><td colspan="${columns.length}" class="muted">No item lines</td></tr>`}</tbody>
        </table>
        ${last ? `<table class="totals">${totalsRows}</table>${words}${hsnSummary}${narrationBlock}${itcBlock}${complianceBlock}${bankBlock}${declarationBlock}${termsBlock}${templateFooterBlock}${dailyBlock}${signBlock}` : ''}
        ${toggles.pageNo ? `<p class="pagefoot">Page ${index + 1} of ${chunks.length}</p>` : ''}
      </section>${last ? '' : '<div class="pagebreak"></div>'}`;
    })
    .join('');

  const css =
    settings.layout === 'classic'
      ? `
  body { font-family: Georgia, "Times New Roman", serif; color: #11192c; }
  .head { border-bottom: 1px solid #333; }
  h1 { font-family: Georgia, serif; font-size: 19px; }
  .meta h2 { letter-spacing: .18em; font-weight: 400; font-size: 12px; }
  table.lines th { border-bottom: 1px solid #999; font-weight: 400; }
  table.lines td { border-bottom: 1px solid #eee; }
  .totals .grand td { border-top: 1px solid #333; }
  .boxed table.lines th, .boxed table.lines td { border: 1px solid #ddd; }`
      : `
  body { font-family: "Segoe UI", Arial, sans-serif; color: #11192c; }
  .head { border-bottom: 2px solid ${accent}; }
  h1 { font-size: 20px; color: ${accent}; }
  .totals .grand td { border-top: 2px solid ${accent}; }
  .boxed table.lines th, .boxed table.lines td { border: 1px solid #d8e4ef; }
  table.lines th { background: #f2f7fb; }`;

  return `<!doctype html>
<html><head><meta charset="utf-8" />
<title>${escapeHtml(voucher.number)} · ${escapeHtml(settings.companyName)}</title>
<style>
  @page { size: ${paper}; margin: ${margin}mm; }
  * { box-sizing: border-box; }
  body { font-size: 12px; margin: 0; }
  .page { position: relative; }
  .pagebreak { page-break-after: always; }
  .head { display: flex; justify-content: space-between; gap: 18px; padding-bottom: 10px; }
  .head.center { flex-direction: column; text-align: center; align-items: center; }
  .head.right { flex-direction: row-reverse; }
  .brand { display: flex; flex-direction: column; gap: 2px; }
  .head.center .brand { align-items: center; }
  .head .logo { object-fit: contain; }
  h1 { margin: 0; font-weight: 600; }
  h2 { font-size: 14px; margin: 0 0 2px; }
  .muted { color: #5b6b80; margin: 2px 0; }
  .meta { text-align: right; }
  .head.right .meta { text-align: left; }
  .doc-title { font-size: 15px; letter-spacing: .16em; font-weight: 700; text-transform: uppercase; margin: 8px 0 0; }
  .strap { margin: 4px 0 0; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: ${accent}; }
  .strap-line { margin: 8px 0 0; font-size: 10px; letter-spacing: .12em; text-transform: uppercase; color: ${accent}; }
  .banner { margin: 8px 0 0; font-size: 9px; letter-spacing: .16em; font-weight: 600; text-transform: uppercase; color: ${accent}; }
  .cancelled { display: inline-block; margin: 8px 0 0; padding: 2px 10px; border: 2px solid #b4453c; color: #b4453c; font-weight: 700; letter-spacing: .2em; transform: rotate(-4deg); }
  .party { margin: 14px 0 0; }
  .label { font-family: "Consolas", monospace; font-size: 9px; letter-spacing: .14em; text-transform: uppercase; color: #5b6b80; }
  .party .label { margin-right: 4px; }
  table { width: 100%; border-collapse: collapse; }
  table.lines { margin-top: 10px; }
  table.lines th, table.lines td { text-align: left; padding: 6px 8px; }
  table.lines th { font-size: 10px; text-transform: uppercase; letter-spacing: .08em; color: #5b6b80; border-bottom: 1px solid #d8e4ef; }
  .plain table.lines th, .plain table.lines td { border-left: 0; border-right: 0; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: "Consolas", "Courier New", monospace; }
  .totals { margin-left: auto; width: 280px; margin-top: 10px; }
  .totals td { border: 0; padding: 3px 8px; }
  .totals .grand td { font-weight: 600; font-size: 13px; }
  .words { margin: 8px 0 0; font-size: 11px; }
  .note { margin-top: 16px; border: 1px solid #d8e4ef; padding: 10px; background: #f2f7fb; }
  .decl, .terms, .daily, .foot { margin-top: 12px; font-size: 10px; color: #33445c; }
  .itc { font-size: 10px; }
  .sign { display: flex; justify-content: space-between; margin-top: 40px; }
  .sign div { width: 42%; border-top: 1px solid ${accent}; padding-top: 6px; text-align: center; font-size: 11px; }
  .runhead { font-size: 10px; color: #5b6b80; border-bottom: 1px solid #d8e4ef; padding-bottom: 6px; margin-bottom: 4px; }
  .pagefoot { margin-top: 14px; font-size: 9px; color: #5b6b80; text-align: right; }
  .eject { page-break-after: always; }
  .hsn { margin-top: 14px; width: auto; min-width: 260px; }
  .hsn th, .hsn td { padding: 3px 8px; border: 1px solid #d8e4ef; font-size: 10px; }
  .fullpage { height: 100%; }
  ${css}
</style></head>
<body class="${bodyClass}" data-layout="${settings.layout}">
  ${pages}
  ${eject}
</body></html>`;
}

export function printHtml(html: string): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.position = 'fixed';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);
  const doc = frame.contentWindow?.document;
  if (!doc) {
    frame.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  window.setTimeout(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    window.setTimeout(() => frame.remove(), 1000);
  }, 250);
}

/** P-216 / F12 printCopies — repeat the rendered page once per copy, each on its own sheet. */
export function withCopies(html: string, copies: number): string {
  const count = Math.max(1, Math.min(6, Math.floor(copies) || 1));
  if (count === 1) return html;
  const open = /<body[^>]*>/i.exec(html);
  const close = html.toLowerCase().lastIndexOf('</body>');
  if (!open || close < open.index) return html;
  const body = html.slice(open.index + open[0].length, close);
  const divider = '<div style="page-break-after: always"></div>';
  return (
    html.slice(0, open.index + open[0].length) +
    Array.from({ length: count }, () => body).join(divider) +
    html.slice(close)
  );
}

/**
 * How many sheets a print run produces. An operator who raised the F12 count above one
 * meant it, so that wins; at the default of one, the sheet's own setting decides, which is
 * what lets a firm print a two-copy invoice without touching company config per bill.
 */
export function resolveCopies(configCopies: number, template?: PrintTemplate | null): number {
  const fromConfig = Math.floor(configCopies) || 1;
  if (fromConfig > 1) return fromConfig;
  return template?.copies ?? fromConfig;
}

export function printVoucher(
  client: TenantClient,
  voucher: Voucher,
  copies = 1,
  template?: PrintTemplate | null,
  extras?: PrintExtras,
  settings?: InvoicePrintSettings,
): void {
  printHtml(
    withCopies(
      voucherHtml(client, voucher, template, extras, settings),
      resolveCopies(copies, template),
    ),
  );
}

/**
 * P-217 — print the way this company has configured it: the sheet its voucher type
 * resolves to, the company's own bank and address blocks, and the F12 copy count. Every
 * screen that prints goes through here so a voucher cannot print on one layout in the day
 * book and another from the entry screen.
 */
export function printVoucherFor(dataset: ErpDataset, client: TenantClient, voucher: Voucher): void {
  printVoucher(
    client,
    voucher,
    dataset.config.printCopies,
    pickPrintTemplate(dataset.printTemplates, voucher.type),
    voucherPrintExtras(dataset, client, voucher),
    dataset.invoicePrint,
  );
}

export function payslipHtml(
  client: TenantClient,
  employee: Employee,
  line: SalaryLine,
  monthLabel: string,
): string {
  return `<!doctype html><html><head><meta charset="utf-8"/><title>Payslip ${escapeHtml(employee.name)} · ${escapeHtml(monthLabel)}</title>
<style>
  body { font-family: Georgia, 'Times New Roman', serif; color: #11192c; margin: 32px; }
  .brand { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #11192c; padding-bottom: 8px; }
  .brand h1 { font-size: 20px; margin: 0; letter-spacing: 0.04em; }
  .brand .tag { font-family: monospace; font-size: 10px; letter-spacing: 0.2em; text-transform: uppercase; color: #666; }
  .meta { margin-top: 16px; font-size: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 4px 24px; }
  .meta span { color: #555; }
  table { width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 12px; }
  th, td { border: 1px solid #999; padding: 6px 10px; text-align: left; }
  th { background: #f2f2f2; font-family: monospace; font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; }
  td.num { text-align: right; font-family: monospace; }
  .total td { font-weight: bold; background: #f9f9f9; }
  .note { margin-top: 18px; font-size: 11px; color: #444; }
  .sign { margin-top: 40px; display: flex; justify-content: space-between; font-size: 11px; color: #333; }
</style></head><body>
  <div class="brand">
    <h1>Payslip · ${escapeHtml(monthLabel)}</h1>
    <span class="tag">CloudBills</span>
  </div>
  <div class="meta">
    <div><span>Employer:</span> ${escapeHtml(client.businessName)}</div>
    <div><span>GSTIN:</span> ${escapeHtml(client.gstin)}</div>
    <div><span>Employee:</span> ${escapeHtml(employee.name)}</div>
    <div><span>Designation:</span> ${escapeHtml(employee.designation)}</div>
    <div><span>Department:</span> ${escapeHtml(employee.department ?? '—')}</div>
    <div><span>Joined:</span> ${formatDate(employee.joinDate)}</div>
    <div><span>PAN:</span> ${escapeHtml(employee.pan ?? '—')}</div>
    <div><span>UAN:</span> ${escapeHtml(employee.uan ?? '—')}</div>
    <div><span>Bank a/c:</span> ${escapeHtml(employee.bankAccount ?? '—')}</div>
    <div><span>Paid via:</span> Bank transfer</div>
    ${
      line.workingDays
        ? `<div><span>Days payable:</span> ${line.payableDays} of ${line.workingDays}${
            line.lopDays ? ` · ${line.lopDays} unpaid` : ''
          }</div>`
        : ''
    }
  </div>
  <table>
    <thead><tr><th>Component</th><th style="text-align:right">Amount</th></tr></thead>
    <tbody>
      ${
        line.basic
          ? `<tr><td>Basic (50% of gross)</td><td class="num">${formatINRDecimal(line.basic)}</td></tr>`
          : ''
      }
      <tr><td>Gross salary</td><td class="num">${formatINRDecimal(line.gross)}</td></tr>
      <tr><td>Provident fund (12% of basic)</td><td class="num">− ${formatINRDecimal(line.pf)}</td></tr>
      <tr><td>TDS (${employee.tdsPercent}%)</td><td class="num">− ${formatINRDecimal(line.tds)}</td></tr>
      <tr class="total"><td>Net pay</td><td class="num">${formatINRDecimal(line.net)}</td></tr>
    </tbody>
  </table>
  <p class="note">This is a system-generated payslip from CloudBills and does not require a physical signature.</p>
  <div class="sign">
    <div>Employee acknowledgement</div>
    <div>For ${escapeHtml(client.businessName)}</div>
  </div>
</body></html>`;
}

export function printPayslip(
  client: TenantClient,
  employee: Employee,
  line: SalaryLine,
  monthLabel: string,
): void {
  printHtml(payslipHtml(client, employee, line, monthLabel));
}
