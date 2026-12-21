// The invoice a paying customer keeps must not describe itself as a demo. `renderInvoiceHtml`
// runs in the browser, so the gate is the same `razorpayKeyId()` the checkout uses; these cases
// stub it through `import.meta.env`-free module mocking to keep both branches assertable.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TenantClient } from '@/types/admin';
import type { BillingInvoice } from '@/types/billing';

const demoGate = vi.hoisted(() => ({ live: false }));

vi.mock('@/lib/demo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/demo')>();
  return { ...actual, razorpayKeyId: () => (demoGate.live ? 'rzp_live_test' : null) };
});

const { renderInvoiceHtml, invoiceFilename } = await import('./invoiceHtml');

function client(patch: Partial<TenantClient> = {}): TenantClient {
  return {
    id: 'cl-1',
    businessName: 'Sunrise Traders',
    ownerName: 'Rohit Sharma',
    mobile: '9876543210',
    email: 'sunrise@example.in',
    stateCode: '29',
    gstin: '29ABCDE1234F1Z5',
    ...patch,
  } as TenantClient;
}

function invoice(patch: Partial<BillingInvoice> = {}): BillingInvoice {
  return {
    id: 'inv-cl-1-001',
    clientId: 'cl-1',
    number: 'CB/2026-27/INV-0001',
    issuedAt: '2026-11-16',
    periodStart: '2026-11-16',
    periodEnd: '2026-12-15',
    planTier: 'individual',
    planName: 'Individual',
    cycle: 'monthly',
    subtotal: 458.72,
    cgst: 20.64,
    sgst: 20.64,
    igst: 0,
    total: 500,
    status: 'paid',
    methodLabel: 'Razorpay · pay_E2E',
    gatewayRef: 'pay_E2E',
    paidAt: '2026-11-16T10:00:00.000Z',
    ...patch,
  } as BillingInvoice;
}

afterEach(() => {
  demoGate.live = false;
});

describe('renderInvoiceHtml', () => {
  it('prints the gateway reference of the payment on a live deployment', () => {
    demoGate.live = true;
    const html = renderInvoiceHtml(client(), invoice());
    expect(html).toContain('Reference pay_E2E');
  });

  it('names the downloaded file after the product the customer bought', () => {
    expect(invoiceFilename(invoice())).toBe('cloudbills-invoice-CB-2026-27-INV-0001.html');
  });

  it('never calls a live invoice a demo', () => {
    demoGate.live = true;
    const html = renderInvoiceHtml(client(), invoice());
    expect(html).not.toContain('demo invoice');
    expect(html).not.toContain('demo billing');
    expect(html).not.toContain('>Demo<');
  });

  it('keeps the demo wording on a deployment without gateway keys', () => {
    demoGate.live = false;
    const html = renderInvoiceHtml(client(), invoice({ methodLabel: 'UPI · sunrise@okaxis' }));
    expect(html).toContain('demo invoice');
  });

  // Both found by reading the rendered document, not by a failing assertion.
  it('states the gateway reference once on a paid live invoice', () => {
    demoGate.live = true;
    const html = renderInvoiceHtml(client(), invoice());
    expect(html).toContain('Paid via Razorpay · Reference pay_E2E');
    expect(html.match(/pay_E2E/g)).toHaveLength(1);
  });

  it('points the customer at the address the site publishes', () => {
    const html = renderInvoiceHtml(client(), invoice());
    expect(html).toContain('Questions? cs@cloudbills.in');
  });

  it('says a live invoice is pending rather than demo when nothing settled', () => {
    demoGate.live = true;
    const html = renderInvoiceHtml(
      client(),
      invoice({ status: 'pending', methodLabel: null, gatewayRef: null }),
    );
    expect(html).toContain('Payment pending · no payment recorded');
    expect(html).toContain('>Pending<');
    expect(html).not.toContain('demo billing');
    expect(html).not.toContain('>Demo<');
  });
});
