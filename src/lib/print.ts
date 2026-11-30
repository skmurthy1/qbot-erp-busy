import type { TenantClient } from '@/types/admin';
import type { Employee, ErpDataset, PrintTemplate, SalaryLine, Voucher, VoucherLine } from '@/types/erp';
import { VOUCHER_META } from './constants';
import { formatDate } from './date';
import { formatINRDecimal } from './money';
import {
  companyPrintProfile,
  DEFAULT_ACCENT,
  DEFAULT_LAYOUT,
  DEFAULT_MARGIN,
  DEFAULT_PAPER,
  pickPrintTemplate,
  printContext,
  type PrintExtras,
  resolveTemplate,
  type TemplateContext,
} from './printTemplates';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

interface LineColumn {
  /** The layout switch that owns this column; `null` means the column is always there. */
  flag: keyof typeof DEFAULT_LAYOUT | null;
  head: string;
  num: boolean;
  cell: (line: VoucherLine) => string;
}

/**
 * Rule 46 wants the item, its HSN where applicable, the quantity, the rate, the tax rate
 * and the taxable value. Which of those a firm prints is the template's call, so the
 * columns come from the flags — and the header row is generated from the same list, which
 * is what keeps a hidden column from shifting every value one cell to the left.
 */
const LINE_COLUMNS: LineColumn[] = [
  { flag: null, head: 'Item / ledger', num: false, cell: (line) => `<td>${escapeHtml(line.ledgerName)}</td>` },
  {
    flag: 'hsn',
    head: 'HSN / SAC',
    num: false,
    cell: (line) => `<td class="mono">${line.hsn ? escapeHtml(line.hsn) : '—'}</td>`,
  },
  {
    flag: 'quantity',
    head: 'Qty',
    num: true,
    cell: (line) =>
      `<td class="num">${line.quantity ?? ''}${line.unit ? ` ${escapeHtml(line.unit)}` : ''}</td>`,
  },
  {
    flag: 'rate',
    head: 'Rate',
    num: true,
    cell: (line) => `<td class="num">${line.rate ? formatINRDecimal(line.rate) : ''}</td>`,
  },
  { flag: 'gstColumn', head: 'GST', num: true, cell: (line) => `<td class="num">${line.gstRate}%</td>` },
  {
    flag: null,
    head: 'Taxable',
    num: true,
    cell: (line) => `<td class="num">${formatINRDecimal(line.taxable)}</td>`,
  },
];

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
): string {
  const meta = VOUCHER_META[voucher.type];
  const flags = template ? template.flags : DEFAULT_LAYOUT;
  const ctx = printContext(client, voucher, template, extras);
  const accent = template?.accent ?? DEFAULT_ACCENT;
  const paper = template?.paper ?? DEFAULT_PAPER;
  const margin = template?.marginMm ?? DEFAULT_MARGIN;
  const on = (flag: keyof typeof DEFAULT_LAYOUT) => flags[flag];

  const taxRows = [
    voucher.cgst ? `<tr><td>CGST</td><td class="num">${formatINRDecimal(voucher.cgst)}</td></tr>` : '',
    voucher.sgst ? `<tr><td>SGST</td><td class="num">${formatINRDecimal(voucher.sgst)}</td></tr>` : '',
    voucher.igst ? `<tr><td>IGST</td><td class="num">${formatINRDecimal(voucher.igst)}</td></tr>` : '',
  ].join('');

  const columns = LINE_COLUMNS.filter((column) => column.flag === null || on(column.flag));
  const headCells = columns
    .map((column) => `<th${column.num ? ' class="num"' : ''}>${column.head}</th>`)
    .join('');
  const lineRows = voucher.lines
    .map((line) => `<tr>${columns.map((column) => column.cell(line)).join('')}</tr>`)
    .join('');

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
        : `e-Way Bill: ${escapeHtml(bill.number)} · Vehicle ${escapeHtml(
            bill.vehicle,
          )} · valid till ${formatDate(bill.validUntil)}${
            bill.extensions?.length ? ` · extended ${bill.extensions.length}×` : ''
          }`,
    );
  }
  const complianceBlock =
    on('compliance') && compliance.length
      ? `<div class="note"><strong>Statutory compliance</strong><br/>${compliance.map(escapeHtml).join('<br/>')}</div>`
      : '';

  const narrationBlock =
    on('narration') && voucher.narration
      ? `<div class="note"><strong>Narration</strong><br/>${escapeHtml(voucher.narration)}</div>`
      : '';

  // Printed only when the sheet asks for it and the company has a bank ledger with an
  // account number — a cash-only firm gets nothing rather than an empty box.
  const bank = extras?.bank;
  const bankBlock =
    on('bankDetails') && (bank?.accountNo || bank?.ifsc || bank?.bankName)
      ? `<div class="note"><strong>Bank details</strong><br/>${[
          bank.bankName ? escapeHtml(bank.bankName) : '',
          bank.accountNo ? `A/c ${escapeHtml(bank.accountNo)}` : '',
          bank.ifsc ? `IFSC ${escapeHtml(bank.ifsc)}` : '',
        ]
          .filter(Boolean)
          .join(' · ')}</div>`
      : '';

  const headingText = template ? freeText(template.heading, ctx) : '';
  const footerText = template ? freeText(template.footer, ctx) : '';
  const wordsLine = on('amountInWords')
    ? `<p class="words"><strong>Amount in words:</strong> ${escapeHtml(ctx.values.amount_words ?? '')}</p>`
    : '';
  const originalLine = on('originalFor')
    ? `<p class="banner">${escapeHtml(resolveTemplate('ORIGINAL FOR {party_name}', ctx))}</p>`
    : '';
  const addressLine = extras?.address
    ? `<p class="muted" style="margin:2px 0 0">${escapeHtml(extras.address)}</p>`
    : '';

  return `<!doctype html>
<html><head><meta charset="utf-8" />
<title>${escapeHtml(voucher.number)} · ${escapeHtml(client.businessName)}</title>
<style>
  @page { size: ${paper}; margin: ${margin}mm; }
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #2b2621; font-size: 12px; margin: 0; }
  h1 { font-size: 20px; margin: 0; font-weight: 600; color: ${accent}; }
  h2 { font-size: 14px; margin: 0 0 2px; }
  .head { display: flex; justify-content: space-between; border-bottom: 2px solid ${accent}; padding-bottom: 10px; }
  .muted { color: #77706a; }
  .meta { text-align: right; }
  .banner { margin: 10px 0 0; font-size: 10px; letter-spacing: .16em; font-weight: 600; color: ${accent}; }
  .strap { margin: 8px 0 0; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: ${accent}; }
  .grid { display: flex; justify-content: space-between; gap: 24px; margin: 14px 0; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #ded7cd; }
  th { font-size: 10px; text-transform: uppercase; letter-spacing: .08em; color: #77706a; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: "Consolas", "Courier New", monospace; }
  .totals { margin-left: auto; width: 270px; margin-top: 10px; }
  .totals td { border: 0; padding: 3px 8px; }
  .totals .grand td { border-top: 2px solid ${accent}; font-weight: 600; font-size: 13px; }
  .words { margin: 8px 0 0; font-size: 11px; }
  .note { margin-top: 18px; border: 1px solid #ded7cd; padding: 10px; background: #faf7f2; }
  .foot { margin-top: 18px; font-size: 11px; color: #4b453f; }
  .sign { display: flex; justify-content: space-between; margin-top: 46px; }
  .sign div { width: 40%; border-top: 1px solid ${accent}; padding-top: 6px; text-align: center; font-size: 11px; }
</style></head>
<body>
  ${originalLine}
  <div class="head">
    <div>
      <h1>${escapeHtml(client.businessName)}</h1>
      <p class="muted" style="margin:4px 0 0">GSTIN ${escapeHtml(client.gstin)} · State ${escapeHtml(client.stateCode)}</p>
      ${addressLine}
      <p class="muted" style="margin:2px 0 0">Nexora Books demo workspace</p>
    </div>
    <div class="meta">
      <h2>${meta.label.toUpperCase()}</h2>
      <p style="margin:2px 0">${escapeHtml(voucher.number)}</p>
      <p class="muted" style="margin:2px 0">${formatDate(voucher.date)}</p>
    </div>
  </div>
  ${headingText ? `<p class="strap">${headingText}</p>` : ''}
  <div class="grid">
    <div>
      <p class="muted" style="margin:0 0 2px">Party</p>
      <strong>${escapeHtml(voucher.partyName || '—')}</strong>
      <p class="muted" style="margin:2px 0">${escapeHtml(voucher.partyGstin || 'Unregistered')}</p>
    </div>
    <div class="meta">
      <p class="muted" style="margin:0 0 2px">Voucher type</p>
      <strong>${meta.label}</strong>
      <p class="muted" style="margin:2px 0">${voucher.posting === false ? 'Non-posting document' : 'Posted to ledgers'}</p>
    </div>
  </div>
  <table>
    <thead><tr>${headCells}</tr></thead>
    <tbody>${lineRows || `<tr><td colspan="${columns.length}" class="muted">No item lines</td></tr>`}</tbody>
  </table>
  <table class="totals">
    <tr><td>Subtotal</td><td class="num">${formatINRDecimal(voucher.subtotal)}</td></tr>
    ${on('taxBreakup') ? taxRows : ''}
    <tr class="grand"><td>Total</td><td class="num">${formatINRDecimal(voucher.total)}</td></tr>
  </table>
  ${wordsLine}
  ${narrationBlock}
  ${complianceBlock}
  ${bankBlock}
  ${footerText ? `<div class="foot">${footerText}</div>` : ''}
  ${
    on('signature')
      ? `<div class="sign">
    <div>Receiver's signature</div>
    <div>For ${escapeHtml(client.businessName)}</div>
  </div>`
      : ''
  }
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
  const open = html.indexOf('<body>');
  const close = html.lastIndexOf('</body>');
  if (open < 0 || close < open) return html;
  const body = html.slice(open + 6, close);
  const divider = '<div style="page-break-after: always"></div>';
  return (
    html.slice(0, open + 6) + Array.from({ length: count }, () => body).join(divider) + html.slice(close)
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
): void {
  printHtml(
    withCopies(voucherHtml(client, voucher, template, extras), resolveCopies(copies, template)),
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
    companyPrintProfile(dataset, client),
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
  body { font-family: Georgia, 'Times New Roman', serif; color: #1a1a1a; margin: 32px; }
  .brand { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #1a1a1a; padding-bottom: 8px; }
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
    <span class="tag">Nexora Books</span>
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
  <p class="note">This is a system-generated payslip from Nexora Books and does not require a physical signature.</p>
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
