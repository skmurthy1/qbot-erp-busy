import type {
  BillingCycle,
  ISODate,
  ISODateTime,
  PlanConfig,
  TenantClient,
} from '@/types/admin';
import type {
  BillingEvent,
  BillingInvoice,
  InvoiceTotals,
  SavedPaymentMethod,
} from '@/types/billing';
import { INVOICE_GST_RATE, SELLER } from './constants';
import { addDays, addMonths, financialYearLabel } from './date';
import { round2 } from './money';
import { expiryDateFor } from './subscription';

export function priceFor(plan: PlanConfig, cycle: BillingCycle): number {
  return cycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice;
}

export function advanceCycle(iso: ISODate, cycle: BillingCycle): ISODate {
  return addMonths(iso, cycle === 'yearly' ? 12 : 1);
}

export function splitInclusiveTax(total: number, intraState: boolean): InvoiceTotals {
  const safeTotal = round2(total);
  const subtotal = round2(safeTotal / (1 + INVOICE_GST_RATE / 100));
  const tax = round2(safeTotal - subtotal);
  if (intraState) {
    const cgst = round2(tax / 2);
    return { subtotal, cgst, sgst: round2(tax - cgst), igst: 0, total: safeTotal };
  }
  return { subtotal, cgst: 0, sgst: 0, igst: tax, total: safeTotal };
}

export function isIntraState(client: TenantClient): boolean {
  return client.stateCode === SELLER.stateCode;
}

export function invoiceLabel(
  existing: BillingInvoice[],
  clientId: string,
  issuedAt: ISODate,
): string {
  const sequence = existing.filter((invoice) => invoice.clientId === clientId).length + 1;
  return `CB/${financialYearLabel(issuedAt)}/INV-${String(sequence).padStart(4, '0')}`;
}

export function renewalBase(client: TenantClient, today: ISODate): ISODate {
  const expiry = expiryDateFor(client);
  if (!expiry) return today;
  return expiry > today ? expiry : today;
}

export function nextDueAfter(client: TenantClient, today: ISODate): ISODate {
  return advanceCycle(renewalBase(client, today), client.billingCycle);
}

export function formatMethodLabel(method: SavedPaymentMethod | null | undefined): string | null {
  if (!method) return null;
  const kind = method.type === 'upi' ? 'UPI' : method.type === 'card' ? 'Card' : 'Netbanking';
  return `${kind} · ${method.detail}`;
}

export function maskUpi(user: string, host: string): string {
  const visible = user.slice(0, 2);
  return `${visible}${'•'.repeat(Math.max(2, Math.min(6, user.length - 2)))}@${host}`;
}

export function maskCard(last4: string): string {
  return `•••• ${last4}`;
}

export function buildRenewalInvoice(args: {
  client: TenantClient;
  plan: PlanConfig;
  cycle: BillingCycle;
  today: ISODate;
  existing: BillingInvoice[];
  status: BillingInvoice['status'];
  methodLabel: string | null;
  gatewayRef?: string | null;
  paidAt?: ISODateTime | null;
  periodStart?: ISODate;
}): BillingInvoice {
  const { client, plan, cycle, today, existing, status, methodLabel } = args;
  const periodStart = args.periodStart ?? renewalBase(client, today);
  const totals = splitInclusiveTax(priceFor(plan, cycle), isIntraState(client));
  const sequence = existing.filter((invoice) => invoice.clientId === client.id).length + 1;
  const stamp = today.replace(/-/g, '');
  return {
    id: `inv-${client.id}-${String(sequence).padStart(3, '0')}`,
    clientId: client.id,
    number: invoiceLabel(existing, client.id, today),
    issuedAt: today,
    periodStart,
    periodEnd: addDays(advanceCycle(periodStart, cycle), -1),
    planTier: plan.tier,
    planName: plan.name,
    cycle,
    ...totals,
    status,
    methodLabel,
    gatewayRef:
      status === 'paid' ? (args.gatewayRef ?? `pay_demo_${stamp}_${sequence}`) : null,
    paidAt: args.paidAt ?? (status === 'paid' ? `${today}T09:00:00.000Z` : null),
  };
}

export function paymentEvent(
  invoice: BillingInvoice,
  createdAt: ISODateTime,
): BillingEvent {
  const paid = invoice.status === 'paid';
  return {
    id: `evt-${invoice.id}-${paid ? 'paid' : 'failed'}`,
    clientId: invoice.clientId,
    type: paid ? 'invoice_paid' : 'payment_failed',
    message: paid
      ? `Invoice ${invoice.number} paid${invoice.methodLabel ? ` via ${invoice.methodLabel}` : ''}`
      : `Payment attempt for ${invoice.number} failed`,
    amount: invoice.total,
    createdAt,
  };
}

export function processDueRenewals(args: {
  clients: TenantClient[];
  plans: PlanConfig[];
  invoices: BillingInvoice[];
  methods: SavedPaymentMethod[];
  today: ISODate;
  now: ISODateTime;
}): {
  clients: TenantClient[];
  invoices: BillingInvoice[];
  events: BillingEvent[];
  processed: BillingInvoice[];
  failed: BillingInvoice[];
} {
  const { plans, methods, today, now } = args;
  const newInvoices: BillingInvoice[] = [];
  const events: BillingEvent[] = [];
  const processed: BillingInvoice[] = [];
  const failed: BillingInvoice[] = [];
  let ledger = [...args.invoices];

  const clients = args.clients.map((client) => {
    if (!client.isActive || !client.autoRenew || client.trialEndsAt) return client;
    if (!client.nextDueDate || client.nextDueDate > today) return client;
    if (ledger.some((invoice) => invoice.clientId === client.id && invoice.status === 'pending')) {
      return client;
    }

    const plan = plans.find((entry) => entry.tier === client.planTier) ?? plans[0];
    if (!plan) return client;
    const method =
      methods.find((entry) => entry.clientId === client.id && entry.isDefault) ??
      methods.find((entry) => entry.clientId === client.id) ??
      null;
    const invoice = buildRenewalInvoice({
      client,
      plan,
      cycle: client.billingCycle,
      today,
      existing: ledger,
      status: method ? 'paid' : 'failed',
      methodLabel: formatMethodLabel(method),
      paidAt: method ? now : null,
    });
    ledger = [invoice, ...ledger];
    newInvoices.push(invoice);
    events.push(paymentEvent(invoice, now));

    if (!method) {
      failed.push(invoice);
      return { ...client, paymentPending: true };
    }

    processed.push(invoice);
    const nextDueDate = nextDueAfter(client, today);
    events.push({
      id: `evt-${invoice.id}-renewal`,
      clientId: client.id,
      type: 'renewal_processed',
      message: `${plan.name} ${client.billingCycle} renewal charged · next due ${nextDueDate}`,
      amount: invoice.total,
      createdAt: now,
    });
    return {
      ...client,
      nextDueDate,
      lastPaidAt: today,
      amountDue: priceFor(plan, client.billingCycle),
      paymentPending: false,
      isActive: true,
    };
  });

  return { clients, invoices: newInvoices, events, processed, failed };
}
