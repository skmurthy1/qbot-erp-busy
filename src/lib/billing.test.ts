import { describe, expect, it } from 'vitest';
import { sealCredential } from './credentials';
import type { PlanConfig, TenantClient } from '@/types/admin';
import type { SavedPaymentMethod } from '@/types/billing';
import {
  advanceCycle,
  buildRenewalInvoice,
  invoiceLabel,
  processDueRenewals,
  splitInclusiveTax,
} from './billing';
import { DEFAULT_PLANS } from './constants';
import { reducer } from '@/state/reducer';
import { createSeedState } from '@/services/seed';

function client(patch: Partial<TenantClient> = {}): TenantClient {
  return {
    id: 'cl-1',
    businessName: 'Sunrise Traders',
    ownerName: 'Rohit Sharma',
    mobile: '9876543210',
    email: 'sunrise@example.in',
    gstin: '27AABCS1429B1Z1',
    stateCode: '27',
    planTier: 'starter',
    billingCycle: 'monthly',
    trialStartedAt: null,
    trialEndsAt: null,
    nextDueDate: '2026-11-16',
    lastPaidAt: null,
    amountDue: 999,
    paymentPending: false,
    autoRenew: true,
    isActive: true,
    createdAt: '2026-01-01',
    credentials: { portalId: 'NX-1001', ...sealCredential('secret'), dbName: 'nx_sunrise' },
    ...patch,
  };
}

function plan(patch: Partial<PlanConfig> = {}): PlanConfig {
  return { ...DEFAULT_PLANS[0], ...patch };
}

const upiMethod: SavedPaymentMethod = {
  id: 'pm-1',
  clientId: 'cl-1',
  type: 'upi',
  label: 'UPI',
  detail: 'sunrise@okaxis',
  isDefault: true,
  addedAt: '2026-01-05T09:00:00.000Z',
};

describe('splitInclusiveTax', () => {
  it('splits an intra-state GST-inclusive price into CGST and SGST', () => {
    expect(splitInclusiveTax(1180, true)).toEqual({
      subtotal: 1000,
      cgst: 90,
      sgst: 90,
      igst: 0,
      total: 1180,
    });
  });

  it('uses IGST for an inter-state price', () => {
    expect(splitInclusiveTax(1180, false)).toEqual({
      subtotal: 1000,
      cgst: 0,
      sgst: 0,
      igst: 180,
      total: 1180,
    });
  });

  it('keeps components summing back to the price', () => {
    const totals = splitInclusiveTax(999, true);
    expect(totals.subtotal + totals.cgst + totals.sgst + totals.igst).toBeCloseTo(999, 2);
  });
});

describe('advanceCycle', () => {
  it('clamps month-end dates', () => {
    expect(advanceCycle('2026-01-31', 'monthly')).toBe('2026-02-28');
    expect(advanceCycle('2026-01-31', 'yearly')).toBe('2027-01-31');
  });
});

describe('buildRenewalInvoice', () => {
  it('builds a paid monthly renewal invoice', () => {
    const invoice = buildRenewalInvoice({
      client: client(),
      plan: plan(),
      cycle: 'monthly',
      today: '2026-11-16',
      existing: [],
      status: 'paid',
      methodLabel: 'UPI · sunrise@okaxis',
      paidAt: '2026-11-16T10:00:00.000Z',
    });
    expect(invoice.number).toBe('CB/2026-27/INV-0001');
    expect(invoice.id).toBe('inv-cl-1-001');
    expect(invoice.periodStart).toBe('2026-11-16');
    expect(invoice.periodEnd).toBe('2026-12-15');
    expect(invoice.total).toBe(500);
    expect(invoice.gatewayRef).toBe('pay_demo_20261116_1');
  });

  it('records the gateway reference of the payment that actually settled', () => {
    const invoice = buildRenewalInvoice({
      client: client(),
      plan: plan(),
      cycle: 'monthly',
      today: '2026-11-16',
      existing: [],
      status: 'paid',
      methodLabel: 'Razorpay · pay_E2E',
      gatewayRef: 'pay_E2E',
      paidAt: '2026-11-16T10:00:00.000Z',
    });
    expect(invoice.gatewayRef).toBe('pay_E2E');
  });

  it('bills a yearly cycle across twelve months', () => {
    const invoice = buildRenewalInvoice({
      client: client({ billingCycle: 'yearly' }),
      plan: plan(),
      cycle: 'yearly',
      today: '2026-11-16',
      existing: [],
      status: 'pending',
      methodLabel: null,
    });
    expect(invoice.periodEnd).toBe('2027-11-15');
    expect(invoice.total).toBe(4000);
    expect(invoice.gatewayRef).toBeNull();
  });

  it('sequences invoice numbers per client', () => {
    const first = buildRenewalInvoice({
      client: client(),
      plan: plan(),
      cycle: 'monthly',
      today: '2026-11-16',
      existing: [],
      status: 'paid',
      methodLabel: null,
    });
    expect(invoiceLabel([first], 'cl-1', '2026-11-16')).toBe('CB/2026-27/INV-0002');
  });
});

/**
 * The receipt the customer keeps is built by the reducer, not by the dialog's preview, so the
 * gateway reference has to survive the dispatch — a live invoice that prints `pay_demo_…`
 * claims a payment that never happened.
 */
describe('the invoice a checkout stores', () => {
  const seed = createSeedState('2026-11-16');
  const client = seed.clients[0];
  const plan = seed.plans.find((entry) => entry.tier === client.planTier) ?? seed.plans[0];

  const checkout = (gatewayRef?: string) =>
    reducer(seed, {
      type: 'subscription/checkout',
      clientId: client.id,
      planTier: plan.tier,
      cycle: 'monthly',
      methodLabel: gatewayRef ? `Razorpay · ${gatewayRef}` : 'UPI · sunrise@okaxis',
      gatewayRef,
      today: '2026-11-16',
      now: '2026-11-16T10:00:00.000Z',
    }).invoices[0];

  it('keeps the gateway reference of the verified payment', () => {
    expect(checkout('pay_E2E').gatewayRef).toBe('pay_E2E');
  });

  it('still stamps a demo reference for a checkout with no gateway payment', () => {
    expect(checkout().gatewayRef).toMatch(/^pay_demo_20261116_\d+$/);
  });
});

describe('processDueRenewals', () => {
  const baseArgs = {
    plans: [plan()],
    invoices: [],
    today: '2026-11-16',
    now: '2026-11-16T10:00:00.000Z',
  };

  it('charges the saved method and advances the due date', () => {
    const result = processDueRenewals({
      ...baseArgs,
      clients: [client()],
      methods: [upiMethod],
    });
    expect(result.processed).toHaveLength(1);
    expect(result.failed).toHaveLength(0);
    expect(result.invoices[0].status).toBe('paid');
    expect(result.clients[0].nextDueDate).toBe('2026-12-16');
    expect(result.clients[0].lastPaidAt).toBe('2026-11-16');
    expect(result.events.map((event) => event.type)).toEqual([
      'invoice_paid',
      'renewal_processed',
    ]);
  });

  it('marks the client payment pending when no method is saved', () => {
    const result = processDueRenewals({
      ...baseArgs,
      clients: [client()],
      methods: [],
    });
    expect(result.failed).toHaveLength(1);
    expect(result.clients[0].paymentPending).toBe(true);
    expect(result.clients[0].nextDueDate).toBe('2026-11-16');
    expect(result.events.map((event) => event.type)).toEqual(['payment_failed']);
  });

  it('skips clients that are not due, are trials or have auto-renew off', () => {
    const result = processDueRenewals({
      ...baseArgs,
      clients: [
        client({ id: 'cl-later', nextDueDate: '2026-12-01' }),
        client({ id: 'cl-trial', trialEndsAt: '2026-11-20' }),
        client({ id: 'cl-off', autoRenew: false }),
      ],
      methods: [upiMethod],
    });
    expect(result.invoices).toHaveLength(0);
    expect(result.clients.every((entry) => entry.nextDueDate !== '2026-12-16')).toBe(true);
  });

  it('does not double-charge an invoice that is still pending', () => {
    const pending = buildRenewalInvoice({
      client: client(),
      plan: plan(),
      cycle: 'monthly',
      today: '2026-11-16',
      existing: [],
      status: 'pending',
      methodLabel: null,
    });
    const result = processDueRenewals({
      ...baseArgs,
      clients: [client()],
      methods: [upiMethod],
      invoices: [pending],
    });
    expect(result.invoices).toHaveLength(0);
    expect(result.clients[0].nextDueDate).toBe('2026-11-16');
  });
});
