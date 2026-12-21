import type { TenantClient } from '@/types/admin';
import type { BillingInvoice } from '@/types/billing';
import { SELLER } from './constants';
import { formatDate } from './date';
import { formatINRDecimal } from './money';
import { razorpayLive } from './razorpayCheckout';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function invoiceFilename(invoice: BillingInvoice): string {
  const safe = invoice.number.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '');
  return `cloudbills-invoice-${safe || invoice.id}.html`;
}

/**
 * A gateway label already ends with the payment id, which the footer prints as the
 * reference; keeping both would state the same number twice on the customer's copy.
 */
function paymentMethodLabel(methodLabel: string, gatewayRef: string | null): string {
  const suffix = gatewayRef ? ` · ${gatewayRef}` : '';
  return suffix && methodLabel.endsWith(suffix) ? methodLabel.slice(0, -suffix.length) : methodLabel;
}

export function renderInvoiceHtml(client: TenantClient, invoice: BillingInvoice): string {
  const taxRows = (
    [
      ['CGST', invoice.cgst],
      ['SGST', invoice.sgst],
      ['IGST', invoice.igst],
    ] as [string, number][]
  ).filter(([, value]) => value > 0);
  const live = razorpayLive();

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(invoice.number)} · CloudBills</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #eef4fa; color: #11192c; font: 14px/1.55 "IBM Plex Sans", Arial, sans-serif; }
  .sheet { max-width: 760px; margin: 32px auto; background: #ffffff; border: 1px solid #cfdfeb; padding: 40px 44px; position: relative; }
  .head { display: flex; justify-content: space-between; gap: 24px; border-bottom: 2px solid #1d4582; padding-bottom: 18px; }
  .brand { font: 600 26px/1.1 Georgia, serif; letter-spacing: .02em; }
  .brand small { display: block; margin-top: 4px; font: 400 10px/1.4 monospace; letter-spacing: .2em; text-transform: uppercase; color: #5b6b80; }
  .meta { text-align: right; font: 12px/1.6 monospace; color: #4a5a70; }
  .meta strong { display: block; font-size: 15px; color: #11192c; }
  h1 { font: 400 28px/1.2 Georgia, serif; margin: 26px 0 2px; }
  .status { display: inline-block; margin-top: 6px; padding: 3px 8px; border: 1px solid currentColor; font: 600 10px/1.4 monospace; letter-spacing: .16em; text-transform: uppercase; }
  .paid { color: #0f7f5f; } .pending { color: #8a6a2c; } .failed { color: #b4453c; }
  .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; margin: 26px 0; }
  .label { font: 400 10px/1.4 monospace; letter-spacing: .18em; text-transform: uppercase; color: #5b6b80; margin-bottom: 6px; }
  .party p { margin: 2px 0; }
  .mono { font-family: "IBM Plex Mono", monospace; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; margin-top: 10px; }
  th { text-align: left; font: 500 10px/1.4 monospace; letter-spacing: .14em; text-transform: uppercase; color: #5b6b80; border-bottom: 1px solid #cfdfeb; padding: 8px 6px; }
  td { padding: 9px 6px; border-bottom: 1px solid #e3edf6; }
  td.num, th.num { text-align: right; font-family: "IBM Plex Mono", monospace; font-variant-numeric: tabular-nums; }
  .totals { width: 300px; margin-left: auto; margin-top: 16px; }
  .totals div { display: flex; justify-content: space-between; padding: 4px 0; }
  .totals .grand { border-top: 2px solid #1d4582; margin-top: 6px; padding-top: 8px; font-size: 16px; font-weight: 600; }
  .foot { margin-top: 34px; border-top: 1px solid #cfdfeb; padding-top: 14px; font: 10px/1.6 monospace; color: #5b6b80; letter-spacing: .05em; }
  .demo { position: absolute; inset: auto 44px 44px auto; font: 600 42px/1 monospace; letter-spacing: .24em; color: rgba(46, 42, 92, .06); text-transform: uppercase; pointer-events: none; }
  @media print { body { background: #fff; } .sheet { margin: 0; border: 0; } }
</style>
</head>
<body>
  <main class="sheet">
    <div class="head">
      <div class="brand">CloudBills<small>GST billing · accounting · returns</small></div>
      <div class="meta"><strong>TAX INVOICE</strong>${escapeHtml(invoice.number)}<br />${escapeHtml(formatDate(invoice.issuedAt))}</div>
    </div>

    <h1>Subscription invoice</h1>
    <span class="status ${invoice.status}">${escapeHtml(invoice.status)}</span>

    <div class="parties">
      <div class="party">
        <p class="label">From</p>
        <p><strong>${escapeHtml(SELLER.name)}</strong></p>
        <p>${escapeHtml(SELLER.address)}</p>
        <p class="mono">GSTIN ${escapeHtml(SELLER.gstin)}</p>
      </div>
      <div class="party">
        <p class="label">Bill to</p>
        <p><strong>${escapeHtml(client.businessName)}</strong></p>
        <p>${escapeHtml(client.ownerName)}</p>
        <p class="mono">${escapeHtml(client.gstin || 'Unregistered · B2C')}</p>
        <p class="mono">Place of supply ${escapeHtml(client.stateCode)}</p>
      </div>
    </div>

    <table>
      <thead><tr><th>Description</th><th>Period</th><th class="num">Amount</th></tr></thead>
      <tbody>
        <tr>
          <td>${escapeHtml(invoice.planName)} plan · ${escapeHtml(invoice.cycle)} billing</td>
          <td class="mono">${escapeHtml(formatDate(invoice.periodStart))} – ${escapeHtml(formatDate(invoice.periodEnd))}</td>
          <td class="num">${escapeHtml(formatINRDecimal(invoice.subtotal))}</td>
        </tr>
      </tbody>
    </table>

    <div class="totals">
      <div><span>Taxable value</span><span class="mono">${escapeHtml(formatINRDecimal(invoice.subtotal))}</span></div>
      ${taxRows
        .map(
          ([label, value]) =>
            `<div><span>${escapeHtml(label)} (9%)</span><span class="mono">${escapeHtml(formatINRDecimal(Number(value)))}</span></div>`,
        )
        .join('')}
      <div class="grand"><span>Total</span><span class="mono">${escapeHtml(formatINRDecimal(invoice.total))}</span></div>
    </div>

    <p class="foot">
      ${invoice.methodLabel
        ? `Paid via ${escapeHtml(paymentMethodLabel(invoice.methodLabel, invoice.gatewayRef ?? null))} · Reference ${escapeHtml(invoice.gatewayRef ?? '—')}`
        : live
          ? 'Payment pending · no payment recorded against this invoice'
          : 'Payment pending · CloudBills demo billing'}<br />
      Prices include GST at ${SELLER.stateCode === client.stateCode ? 'CGST + SGST' : 'IGST'} rates. ${
        live
          ? 'Issued by CloudBills for the plan period shown.'
          : 'This is a demo invoice generated locally.'
      }<br />
      Questions? ${escapeHtml(SELLER.email)}
    </p>
    <span class="demo">${invoice.status === 'paid' ? 'Paid' : live ? 'Pending' : 'Demo'}</span>
  </main>
</body>
</html>`;
}
