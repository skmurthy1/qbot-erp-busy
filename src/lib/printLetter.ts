import type { TenantClient } from '@/types/admin';
import type { InvoicePrintSettings, Voucher, VoucherLine } from '@/types/erp';
import { round2 } from './money';
import { invoiceHeading } from './printSettings';
import { rupeeInWordsBusy, type PrintExtras } from './printTemplates';
import { stateCodeFromGstin, stateName } from './states';

/**
 * P-217 — the BUSY-style letter tax invoice.
 *
 * Reproduces the sheet firms already send: US Letter, one ruled frame, the company
 * letterhead and Original Copy line at the top, a two-column bill/ship block, the item
 * table with S.N. / Description of Goods / HSN-SAC Code / Qty. / Unit / List Price /
 * Discount / Price / Amount(₹), the Add : CGST/SGST/IGST strip, the rate-wise tax
 * summary, the amount in words and the Terms & Conditions / signature foot.
 *
 * The measurements are the sample's own: 558.5pt of content across a 612pt Letter page,
 * column rules at 22.6/187.6/231.7/271.9/308.2/372.5/424.8/489.1pt, 0.36pt rules and
 * 10pt/8pt/7pt type. The sheet is a fixed 728.4pt tall so the totals, tax summary and
 * foot land on the same baselines as the sample; long item lists paginate with the
 * letterhead, column header and page total repeated on every page.
 */

const ROW_H = 18;
const BODY_H = 251.6;
const MAX_LINES_PER_PAGE = 10;
/** Four lines of a 165pt column at 8pt Arial, the width the sample gives the goods. */
const NAME_CHARS = 36;

const COLUMNS = [22.6, 165, 44.1, 40.2, 36.3, 64.3, 52.3, 64.3, 69.4];
const COLGROUP = `<colgroup>${COLUMNS.map((width) => `<col style="width:${width}pt" />`).join('')}</colgroup>`;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const AMOUNT = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function money(value: number): string {
  return AMOUNT.format(Number.isFinite(value) ? value : 0);
}

function percent(rate: number): string {
  return `${rate.toFixed(2)} %`;
}

/** dd-mm-yyyy, the way a BUSY invoice stamps its Dated line. */
function letterDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : iso;
}

/** `( 12:49 PM )` beside the date, from the voucher's created-at stamp. */
function letterTime(iso?: string): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const hour = at.getHours();
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const display = hour % 12 || 12;
  return `${String(display).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')} ${suffix}`;
}

interface RateBucket {
  rate: number;
  taxable: number;
}

function rateBuckets(lines: VoucherLine[]): RateBucket[] {
  const buckets = new Map<number, RateBucket>();
  for (const line of lines) {
    const rate = Number(line.gstRate) || 0;
    const bucket = buckets.get(rate) ?? { rate, taxable: 0 };
    bucket.taxable = round2(bucket.taxable + (Number(line.taxable) || 0));
    buckets.set(rate, bucket);
  }
  return Array.from(buckets.values()).sort((left, right) => left.rate - right.rate);
}

function addressHtml(value?: string): string {
  if (!value) return '';
  return value
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `<div class="paddr">${escapeHtml(line)}</div>`)
    .join('');
}

/**
 * One page. Six fixed blocks sum to the sample's 728.4pt content height, so the ruled
 * frame closes where it does on the paper the firm already uses.
 */
function sheet(page: string, pageCount: number, pageNo: number): string {
  return `<section class="sheet" data-layout="letter">
    ${page}
    ${pageCount > 1 ? `<p class="pageno">Page ${pageNo} of ${pageCount}</p>` : ''}
  </section>`;
}function letterhead(settings: InvoicePrintSettings, heading: string): string {
  const logo = settings.logo;
  const showLogo = logo.enabled && logo.dataUrl && logo.printType !== 'text';
  const prePrinted = settings.prePrintedHeader;
  return `<header class="head">
    ${settings.toggles.copyTitle ? '<p class="copy">Original Copy</p>' : ''}
    ${showLogo ? `<img class="logo" src="${escapeHtml(logo.dataUrl)}" alt="" style="width:${logo.widthMm}mm;height:${logo.heightMm}mm" />` : ''}
    <p class="doctitle">${escapeHtml(heading || 'TAX INVOICE')}</p>
    ${
      prePrinted
        ? ''
        : `<p class="coname">${escapeHtml(settings.companyName)}</p>
          ${settings.companyAddress ? `<div class="addr">${addressHtml(settings.companyAddress)}</div>` : ''}
          ${settings.companyGstin ? `<p class="gstin">GSTIN : ${escapeHtml(settings.companyGstin)}</p>` : ''}`
    }
  </header>`;
}

function metaBlock(
  voucher: Voucher,
  extras: PrintExtras | undefined,
  client: TenantClient,
): string {
  const code =
    extras?.partyStateCode ||
    stateCodeFromGstin(voucher.partyGstin ?? '') ||
    (client.stateCode ?? '').trim();
  const place = code ? `${stateName(code)} (${code})` : '';
  const time = letterTime(voucher.createdAt);
  return `<div class="meta">
    <div class="mcol">
      <div class="mrow"><span class="mlabel">Invoice No.</span><span>: ${escapeHtml(voucher.number)}</span></div>
      <div class="mrow"><span class="mlabel">Dated</span><span>: ${escapeHtml(letterDate(voucher.date))}${time ? `&nbsp;&nbsp;( ${escapeHtml(time)} )` : ''}</span></div>
    </div>
    <div class="mcol right">
      <div class="mrow"><span class="mlabel">Place of Supply</span><span>: ${escapeHtml(place)}</span></div>
      <div class="mrow"><span class="mlabel">Reverse Charge</span><span>: ${voucher.rcm ? 'Y' : 'N'}</span></div>
    </div>
  </div>`;
}

function partyBlock(
  voucher: Voucher,
  extras: PrintExtras | undefined,
): string {
  const billing = extras?.billingAddress;
  const shipping = extras?.shippingAddress ?? billing;
  const gstin = voucher.partyGstin ?? '';
  const column = (label: string, address?: string) => `
      <p class="plabel">${label} :</p>
      <p class="pname">${escapeHtml(voucher.partyName || '—')}</p>
      ${addressHtml(address)}
      <div class="gstinrow"><span class="glabel">GSTIN / UIN</span><span>: ${escapeHtml(gstin)}</span></div>`;
  return `<div class="parties">
    <div class="pcol">${column('Billed to', billing)}</div>
    <div class="pcol right">${column('Shipped to', shipping)}</div>
  </div>`;
}

/**
 * The height one line takes on the ruled body. A plain line is the sample's 18pt row;
 * a description adds its own 8.5pt line. Both text columns are clamped in CSS to the
 * line counts counted here, so the totals never drift off their sample baselines.
 */
function lineHeight(line: VoucherLine): number {
  const nameLines = Math.min(2, Math.max(1, Math.ceil(text(line.ledgerName).length / NAME_CHARS)));
  const descLines = text(line.description) ? 1 : 0;
  return Math.max(ROW_H, 7 + 9 * nameLines + 8.5 * descLines + 0.36);
}

function itemRow(line: VoucherLine, index: number): string {
  const quantity =
    line.quantity !== undefined && line.quantity !== null && Number(line.quantity) !== 0
      ? String(line.quantity)
      : '--';
  const unit = text(line.unit) || '--';
  const rate =
    line.rate !== undefined && line.rate !== null ? money(Number(line.rate)) : '--';
  const qty = Number(line.quantity) || 0;
  const discount = Number(line.discount) || 0;
  const gross = (Number(line.rate) || 0) * qty;
  const discountLabel = discount > 0 && gross > 0 ? percent((discount / gross) * 100) : '0.00 %';
  const price = qty > 0 ? money((Number(line.taxable) || 0) / qty) : '--';
  return `<tr class="line" style="height:${lineHeight(line).toFixed(2)}pt">
    <td class="c-sn">${index}.</td>
    <td class="c-desc"><div class="name">${escapeHtml(line.ledgerName)}</div>${line.description ? `<div class="desc">${escapeHtml(line.description)}</div>` : ''}</td>
    <td class="c-hsn">${escapeHtml(text(line.hsn))}</td>
    <td class="c-qty">${escapeHtml(quantity)}</td>
    <td class="c-unit">${escapeHtml(unit)}</td>
    <td class="c-list">${rate}</td>
    <td class="c-disc">${discountLabel}</td>
    <td class="c-price">${price}</td>
    <td class="c-amount">${money(Number(line.taxable) || 0)}</td>
  </tr>`;
}

function itemsTable(chunk: VoucherLine[], startIndex: number): string {
  const rows = chunk.map((line, index) => itemRow(line, startIndex + index + 1)).join('');
  const used = chunk.reduce((sum, line) => sum + lineHeight(line), 0);
  const filler = Math.max(0, BODY_H - used);
  const fillerRow = `<tr class="filler"><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td style="height:${filler.toFixed(1)}pt"></td></tr>`;
  return `<table class="items">
    ${COLGROUP}
    <thead><tr>
      <th class="c-sn">S.N.</th>
      <th class="c-desc">Description of Goods</th>
      <th class="c-hsn">HSN/SAC<br />Code</th>
      <th class="c-qty">Qty.</th>
      <th class="c-unit">Unit</th>
      <th class="c-list">List Price</th>
      <th class="c-disc">Discount</th>
      <th class="c-price">Price</th>
      <th class="c-amount">Amount(₹)</th>
    </tr></thead>
    <tbody>${rows}${fillerRow}</tbody>
  </table>`;
}

function taxLabelCells(label: string, rate: number): string {
  return `<td colspan="8"><div class="taxlabel"><span class="tl-add">Add : ${escapeHtml(label)}</span><span class="tl-at">@</span><span class="tl-pct">${percent(rate)}</span></div></td>`;
}

function totalsBlock(
  voucher: Voucher,
  buckets: RateBucket[],
  page: number,
  pageCount: number,
  pageTaxable: number,
): string {
  const intra = !(voucher.igst > 0.009);
  const taxEnabled = voucher.cgst + voucher.sgst + voucher.igst > 0.004;
  const rows: string[] = [];
  if (page < pageCount) {
    rows.push(
      `<tr class="sub"><td colspan="8"><div class="taxlabel"><span class="tl-add">Page total</span><span></span><span></span></div></td><td class="amt">${money(pageTaxable)}</td></tr>`,
    );
  } else {
    rows.push(`<tr class="sub"><td colspan="8"></td><td class="amt">${money(voucher.subtotal)}</td></tr>`);
    if (taxEnabled) {
      const taxed = buckets.filter((bucket) => bucket.rate > 0);
      const source = taxed.length ? taxed : [{ rate: 0, taxable: voucher.subtotal }];
      for (const bucket of source) {
        const amount = round2((bucket.taxable * bucket.rate) / (intra ? 200 : 100));
        if (intra) {
          rows.push(`<tr class="tax">${taxLabelCells('CGST', bucket.rate / 2)}<td class="amt">${money(amount)}</td></tr>`);
          rows.push(`<tr class="tax lasttax">${taxLabelCells('SGST', bucket.rate / 2)}<td class="amt">${money(amount)}</td></tr>`);
        } else {
          rows.push(`<tr class="tax lasttax">${taxLabelCells('IGST', bucket.rate)}<td class="amt">${money(amount)}</td></tr>`);
        }
      }
    } else {
      rows.push('<tr class="lasttax"><td colspan="8"></td><td class="amt"></td></tr>');
    }
    const roundOff = round2(voucher.total - (voucher.subtotal + voucher.cgst + voucher.sgst + voucher.igst));
    if (Math.abs(roundOff) > 0.004) {
      rows.push(
        `<tr class="tax"><td colspan="8"><div class="roundlabel">Round Off</div></td><td class="amt">${roundOff > 0 ? '+' : '−'}${money(Math.abs(roundOff))}</td></tr>`,
      );
    }
  }
  rows.push(
    `<tr class="grand"><td colspan="8" class="grandlabel">Grand Total ₹</td><td class="amt">${money(voucher.total)}</td></tr>`,
  );
  return `<div class="totalswrap"><table class="totals">${COLGROUP}<tbody>${rows.join('')}</tbody></table></div>`;
}

function taxSummary(
  voucher: Voucher,
  buckets: RateBucket[],
): string {
  const intra = !(voucher.igst > 0.009);
  if (voucher.cgst + voucher.sgst + voucher.igst <= 0.004) return '';
  const source = buckets.length ? buckets : [{ rate: 0, taxable: voucher.subtotal }];
  const header = intra
    ? '<tr><th>Tax Rate</th><th>Taxable Amt.</th><th>CGST Amt.</th><th>SGST Amt.</th><th>Total Tax</th></tr>'
    : '<tr><th>Tax Rate</th><th>Taxable Amt.</th><th colspan="2">IGST Amt.</th><th>Total Tax</th></tr>';
  const rows = source
    .map((bucket) => {
      const tax = round2((bucket.taxable * bucket.rate) / 100);
      if (intra) {
        const half = round2(tax / 2);
        return `<tr><td>${bucket.rate}%</td><td>${money(bucket.taxable)}</td><td>${money(half)}</td><td>${money(half)}</td><td>${money(tax)}</td></tr>`;
      }
      return `<tr><td>${bucket.rate}%</td><td>${money(bucket.taxable)}</td><td colspan="2">${money(tax)}</td><td>${money(tax)}</td></tr>`;
    })
    .join('');
  return `<div class="summary"><table class="taxsum">
    <colgroup><col style="width:48.3pt" /><col style="width:53.3pt" /><col style="width:44.5pt" /><col style="width:47.5pt" /><col style="width:69pt" /></colgroup>
    <thead>${header}</thead><tbody>${rows}</tbody></table></div>`;
}

function wordsBlock(voucher: Voucher): string {
  return `<div class="words">${escapeHtml(rupeeInWordsBusy(voucher.total))}</div>`;
}

function termsList(terms: string): string {
  return terms
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => `<p class="term">${index + 1}. ${escapeHtml(line)}</p>`)
    .join('');
}

function footerBlock(settings: InvoicePrintSettings): string {
  const signatory = settings.signatory.trim();
  const forLine = /^for\s/i.test(signatory)
    ? `for ${signatory.replace(/^for\s+/i, '')}`
    : `for ${settings.companyName}`;
  return `<footer class="foot">
    <div class="fleft">
      <p class="flabel">Terms &amp; Conditions</p>
      <p class="eo">E.&amp; O.E.</p>
      ${termsList(settings.terms)}
    </div>
    <div class="fright">
      <div class="frtop"><span>Receiver's Signature</span><span class="colon">:</span></div>
      <div class="frbot">
        <p class="for">${escapeHtml(forLine)}</p>
        <p class="auth">Authorised Signatory</p>
      </div>
    </div>
  </footer>`;
}

function continuationTail(): string {
  return `<div class="tail">
    <div class="contfoot"><span>Continued overleaf</span></div>
  </div>`;
}

const CSS = `
  @page { size: Letter portrait; margin: 32.4pt 21.1pt 31.2pt 32.4pt; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: Arial, "Liberation Sans", Helvetica, sans-serif; font-size: 8pt; color: #000; background: #fff; }
  .sheet { position: relative; width: 558.5pt; height: 728.4pt; margin: 0 auto; border: 0.36pt solid #000; overflow: hidden; }
  .sheet + .sheet { break-before: page; page-break-before: always; }

  .head { position: relative; height: 89.6pt; border-bottom: 0.36pt solid #000; padding-top: 16.8pt; text-align: center; }
  .copy { position: absolute; top: 3.5pt; right: 6.7pt; margin: 0; font-size: 10pt; }
  .logo { position: absolute; left: 4.56pt; top: 4.56pt; object-fit: contain; }
  .doctitle { margin: 0; font-size: 11pt; font-weight: bold; line-height: 12.9pt; text-decoration: underline; }
  .coname { margin: 0; font-size: 18pt; font-weight: bold; line-height: 20pt; }
  .addr { width: 430pt; margin: -1.3pt auto 0; font-size: 10pt; line-height: 11.86pt; }
  .paddr { margin: 0; font-size: 10pt; line-height: 11.86pt; }
  .pcol .paddr { max-width: 212pt; }
  .gstin { margin: 0; padding-bottom: 5.5pt; font-size: 10pt; font-weight: bold; line-height: 12.1pt; }

  .meta { display: grid; grid-template-columns: 275pt 1fr; height: 35.7pt; border-bottom: 0.36pt solid #000; padding-top: 5.5pt; font-size: 10pt; line-height: 11.9pt; }
  .meta .right, .pcol.right { border-left: 0.36pt solid #000; }
  .meta .mcol { padding-left: 4.56pt; }
  .meta .mcol.right { padding-left: 3.2pt; }
  .mrow { display: flex; white-space: nowrap; }
  .mlabel { flex: 0 0 85.4pt; }
  .right .mlabel { flex-basis: 82.3pt; }

  .parties { display: grid; grid-template-columns: 275pt 1fr; height: 93.2pt; border-bottom: 0.36pt solid #000; padding-top: 6.3pt; font-size: 10pt; line-height: 11.86pt; overflow: hidden; }
  .pcol { padding-left: 4.56pt; padding-right: 3pt; }
  .pcol.right { padding-left: 3pt; }
  .plabel { margin: 0; font-weight: bold; }
  .pname { margin: 0; }
  .gstinrow { display: flex; white-space: nowrap; }
  .glabel { flex: 0 0 85.4pt; }

  table { border-collapse: collapse; }
  .items { width: 100%; table-layout: fixed; }
  .items th, .items td { padding: 0; font-size: 8pt; vertical-align: top; }
  .items th { height: 35.2pt; padding-top: 7.2pt; font-weight: bold; text-align: left; line-height: 9.7pt; border-bottom: 0.36pt solid #000; }
  .items td { height: ${ROW_H}pt; padding-top: 7pt; line-height: 9pt; }
  .items th + th, .items td + td { border-left: 0.36pt solid #000; }
  .items tbody tr.line + tr.line td { border-top: 0.36pt solid #000; }
  .items tbody tr.filler td { border-bottom: 0.36pt solid #000; }
  .items th.c-sn { font-size: 7pt; }
  .items .c-sn { text-align: right; padding-right: 3.6pt; }
  .items th.c-sn { padding-right: 3.6pt; }
  .items .c-desc { padding-left: 2.6pt; padding-right: 2pt; }
  .items .c-hsn { padding-left: 1.7pt; }
  .items .c-qty { text-align: right; padding-right: 2.1pt; }
  .items .c-unit { padding-left: 1.9pt; }
  .items .c-list { text-align: right; padding-right: 2.1pt; }
  .items .c-disc { padding-left: 3.4pt; }
  .items .c-price { text-align: right; padding-right: 2.4pt; }
  .items .c-amount { text-align: right; padding-right: 7.1pt; }
  .items .name { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .items .desc { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 7pt; line-height: 8.5pt; }

  .totalswrap { height: 68.5pt; }
  .totals { width: 100%; height: 100%; table-layout: fixed; }
  .totals td { padding: 0; font-size: 8pt; vertical-align: middle; }
  .totals td.amt { border-left: 0.36pt solid #000; text-align: right; padding-right: 6.4pt; }
  .totals tr.sub { height: 16pt; }
  .totals tr.sub td.amt { font-weight: bold; }
  .totals tr.tax { height: 13pt; }
  .totals tr.tax.lasttax td { border-bottom: 0.36pt solid #000; }
  .totals tr.grand { height: 22pt; }
  .totals tr.grand td { font-weight: bold; }
  .totals tr.grand td.amt { border-bottom: 0.36pt solid #000; }
  .taxlabel { display: grid; grid-template-columns: 313.4pt 129.8pt 45.9pt; height: 100%; align-items: center; }
  .tl-add { text-align: right; }
  .tl-at { padding-left: 105.5pt; }
  .totals td.grandlabel { text-align: right; padding-right: 10.8pt; }
  .roundlabel { text-align: right; padding-right: 105pt; }

  .summary { height: 43.4pt; padding-top: 8.2pt; }
  .taxsum { border-collapse: collapse; }
  .taxsum th { font-size: 7pt; font-weight: bold; text-align: left; padding: 0 2pt 2pt 1.5pt; white-space: nowrap; }
  .taxsum td { font-size: 8pt; padding: 1pt 2pt 0 1.5pt; white-space: nowrap; }
  .taxsum th:first-child, .taxsum td:first-child { padding-left: 4.6pt; }
  .taxsum th:last-child, .taxsum td:last-child { padding-left: 1.6pt; }
  .words { height: 18pt; padding-left: 4.56pt; font-size: 10pt; font-weight: bold; line-height: 12.1pt; }

  .foot { display: grid; grid-template-columns: 247pt 1fr; height: 93.2pt; border-top: 0.36pt solid #000; }
  .fleft { padding: 3pt 45pt 0 4.56pt; font-size: 8pt; line-height: 11.88pt; overflow: hidden; }
  .flabel { margin: 0 0 1pt; font-size: 7pt; font-weight: bold; }
  .eo { margin: 0; }
  .term { margin: 0; }
  .fright { display: flex; flex-direction: column; border-left: 0.36pt solid #000; }
  .frtop { height: 33.8pt; padding: 3pt 6.7pt 0 2pt; font-size: 7pt; font-weight: bold; border-bottom: 0.36pt solid #000; }
  .frtop .colon { margin-left: 7pt; font-size: 8pt; }
  .frbot { flex: 1; display: flex; flex-direction: column; justify-content: space-between; padding: 6pt 6.7pt 5pt; text-align: right; }
  .for, .auth { margin: 0; font-size: 10pt; font-weight: bold; }

  .pageno { position: absolute; right: 6.7pt; bottom: 2.4pt; margin: 0; font-size: 7pt; }
  .tail { height: 153.5pt; display: flex; flex-direction: column; }
  .contfoot { margin-top: auto; display: flex; justify-content: space-between; padding: 0 6.7pt 4.4pt 4.56pt; border-top: 0.36pt solid #000; font-size: 8pt; }

  @media screen {
    body { padding: 12pt 0; }
  }
`;

export function letterInvoiceHtml(
  client: TenantClient,
  voucher: Voucher,
  settings: InvoicePrintSettings,
  extras?: PrintExtras,
): string {
  const lines = settings.toggles.zeroAmountItems
    ? voucher.lines
    : voucher.lines.filter((line) => Math.abs(line.taxable) > 0.009);
  const buckets = rateBuckets(lines);
  const heading =
    invoiceHeading(settings, voucher.type, Boolean(settings.companyGstin)) || 'TAX INVOICE';

  const chunks: { lines: VoucherLine[]; start: number }[] = [];
  let chunk: VoucherLine[] = [];
  let start = 0;
  let used = 0;
  lines.forEach((line, index) => {
    const height = lineHeight(line);
    if (chunk.length && (chunk.length >= MAX_LINES_PER_PAGE || used + height > BODY_H + 0.01)) {
      chunks.push({ lines: chunk, start });
      chunk = [];
      start = index;
      used = 0;
    }
    chunk.push(line);
    used += height;
  });
  chunks.push({ lines: chunk, start });
  const pageCount = chunks.length;

  const pages = chunks.map((chunk, pageIndex) => {
    const last = pageIndex === pageCount - 1;
    const pageTaxable = round2(chunk.lines.reduce((sum, line) => sum + (Number(line.taxable) || 0), 0));
    const body = `
      ${letterhead(settings, heading)}
      ${metaBlock(voucher, extras, client)}
      ${partyBlock(voucher, extras)}
      ${itemsTable(chunk.lines, chunk.start)}
      ${totalsBlock(voucher, buckets, pageIndex + 1, pageCount, pageTaxable)}
      ${
        last
          ? `${taxSummary(voucher, buckets)}${wordsBlock(voucher)}${footerBlock(settings)}`
          : continuationTail()
      }`;
    return sheet(body, pageCount, pageIndex + 1);
  });

  return `<!doctype html>
<html><head><meta charset="utf-8" />
<title>${escapeHtml(voucher.number)} · ${escapeHtml(settings.companyName)}</title>
<style>${CSS}</style></head>
<body data-layout="letter">${pages.join('')}</body></html>`;
}
