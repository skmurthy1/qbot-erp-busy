import {
  Check,
  Copy,
  Download,
  MessageCircle,
  Plus,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { StatusDot } from '@/components/ui/StatusDot';
import { Switch } from '@/components/ui/Switch';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, PlanConfig, TenantClient } from '@/types/admin';
import type { BillingEventType, PaymentMethodType, SavedPaymentMethod } from '@/types/billing';
import { formatMethodLabel } from '@/lib/billing';
import { SELLER } from '@/lib/constants';
import { formatDate, formatDateTime, nowISO } from '@/lib/date';
import { invoiceFilename, renderInvoiceHtml } from '@/lib/invoiceHtml';
import { uid } from '@/lib/id';
import { formatINR, formatINRDecimal } from '@/lib/money';
import { razorpayLive } from '@/lib/razorpayCheckout';
import { buildManualReminder } from '@/lib/reminders';
import { deriveStatus, expiryDateFor } from '@/lib/subscription';
import { buildUpiLink } from '@/lib/whatsapp';
import {
  copyToClipboard,
  downloadText,
  makeReminderLog,
  openExternal,
} from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { BillingCheckoutDialog } from './BillingCheckoutDialog';
import { PaymentPolicyNote } from './PaymentPolicyNote';

const INVOICE_TONE = {
  paid: { label: 'Paid', text: 'text-brand-green', dot: 'bg-brand-green' },
  pending: { label: 'Pending', text: 'text-brand-amber', dot: 'bg-brand-amber' },
  failed: { label: 'Failed', text: 'text-brand-red', dot: 'bg-brand-red' },
};

const EVENT_LABEL: Record<BillingEventType, string> = {
  invoice_paid: 'Payment',
  payment_failed: 'Failed attempt',
  auto_renew_scheduled: 'Auto-renew',
  auto_renew_paused: 'Paused',
  renewal_processed: 'Renewal',
  plan_changed: 'Plan change',
  method_added: 'Method added',
  method_removed: 'Method removed',
};

const METHOD_TYPES: { id: PaymentMethodType; label: string }[] = [
  { id: 'upi', label: 'UPI' },
  { id: 'card', label: 'Card' },
  { id: 'netbanking', label: 'Netbanking' },
];

export function SubscriptionPanel({
  client,
  plan,
  today,
}: {
  client: TenantClient;
  plan: PlanConfig;
  today: ISODate;
}) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [methodOpen, setMethodOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<SavedPaymentMethod | null>(null);
  const [methodType, setMethodType] = useState<PaymentMethodType>('upi');
  const [methodDetail, setMethodDetail] = useState('');
  const [methodDefault, setMethodDefault] = useState(false);
  const [methodError, setMethodError] = useState('');

  const amount =
    client.amountDue > 0
      ? client.amountDue
      : client.billingCycle === 'yearly'
        ? plan.yearlyPrice
        : plan.monthlyPrice;
  const expiry = expiryDateFor(client);
  const status = deriveStatus(client, today);

  const invoices = state.invoices
    .filter((invoice) => invoice.clientId === client.id)
    .slice()
    .sort((left, right) => right.issuedAt.localeCompare(left.issuedAt));
  const methods = state.paymentMethods
    .filter((method) => method.clientId === client.id)
    .slice()
    .sort((left, right) => Number(right.isDefault) - Number(left.isDefault));
  const events = state.billingEvents
    .filter((event) => event.clientId === client.id)
    .slice()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, 7);
  const lastGatewayPayment =
    invoices.find((invoice) => invoice.methodLabel?.startsWith('Razorpay · ')) ?? null;
  const live = razorpayLive();

  const upiUrl = buildUpiLink(
    state.settings.upiId,
    state.settings.payeeName,
    amount,
    `CloudBills ${plan.name}`,
  );
  const reminder = buildManualReminder(
    client,
    plan,
    state.settings,
    state.template.body,
    today,
  );

  const sendReminder = () => {
    if (!reminder.waUrl) {
      toast('This mobile cannot be normalised for WhatsApp.', 'error');
      return;
    }
    openExternal(reminder.waUrl);
    dispatch({ type: 'reminder/log', entry: makeReminderLog(reminder) });
    toast('WhatsApp reminder opened', 'success');
  };

  const addMethod = () => {
    const raw = methodDetail.trim();
    setMethodError('');
    if (!raw) {
      setMethodError(`Enter your ${methodType === 'upi' ? 'UPI ID' : methodType === 'card' ? 'card number' : 'bank details'}.`);
      return;
    }
    if (methodType === 'upi' && !/^[a-z0-9.\-_]{2,}@[a-z]{2,}$/i.test(raw)) {
      setMethodError('A UPI ID looks like name@bank.');
      return;
    }
    if (methodType === 'card' && !/^\d{12,19}$/.test(raw.replace(/\s+/g, ''))) {
      setMethodError('Enter the 12–19 digit card number.');
      return;
    }
    const method: SavedPaymentMethod = {
      id: uid('pm'),
      clientId: client.id,
      type: methodType,
      label: METHOD_TYPES.find((entry) => entry.id === methodType)?.label ?? 'Payment',
      detail: methodType === 'card' ? `•••• ${raw.replace(/\s+/g, '').slice(-4)}` : raw,
      isDefault: methodDefault || methods.length === 0,
      addedAt: nowISO(),
    };
    dispatch({ type: 'billing/methodAdd', method });
    toast('Payment method added', 'success');
    setMethodOpen(false);
    setMethodDetail('');
    setMethodDefault(false);
  };

  return (
    <div className="space-y-4">
      <section className="rounded-sm border border-border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border px-4 py-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              My subscription
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <h2 className="font-serif text-2xl leading-tight">{plan.name}</h2>
              <StatusDot status={status} />
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {client.billingCycle}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{plan.tagline}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {client.trialEndsAt ? (
              <Button onClick={() => setCheckoutOpen(true)}>
                <RefreshCw className="size-3.5" />
                Convert to paid plan
              </Button>
            ) : (
              <Button onClick={() => setCheckoutOpen(true)}>
                <RefreshCw className="size-3.5" />
                {client.paymentPending ? 'Pay & renew' : 'Change plan or renew'}
              </Button>
            )}
          </div>
          <PaymentPolicyNote className="w-full" />
        </div>

        <div className="grid gap-4 px-4 py-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Price incl. GST
            </p>
            <p className="mt-0.5 font-serif text-2xl tabular-nums">{formatINR(amount)}</p>
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              per {client.billingCycle === 'yearly' ? 'year' : 'month'}
            </p>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              {client.trialEndsAt ? 'Trial ends' : 'Next due'}
            </p>
            <p className="mt-0.5 font-mono text-sm tabular-nums">
              {expiry ? formatDate(expiry) : '—'}
            </p>
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {client.lastPaidAt ? `Last paid ${formatDate(client.lastPaidAt)}` : 'No payment yet'}
            </p>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Payment status
            </p>
            <p className="mt-1 text-sm">
              {client.paymentPending ? (
                <span className="text-brand-red">Outstanding · {formatINR(amount)}</span>
              ) : client.trialEndsAt ? (
                'Trial · no charge yet'
              ) : (
                <span className="text-brand-green">Current</span>
              )}
            </p>
            <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {invoices.filter((invoice) => invoice.status === 'paid').length} paid invoices
            </p>
          </div>
          <div className="sm:col-span-2 lg:col-span-1">
            {live ? (
              <>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Renewals
                </p>
                <p className="mt-1 text-sm text-brand-green">One-time payments</p>
                <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                  Nothing is charged again without you paying
                </p>
              </>
            ) : (
              <Switch
                checked={client.autoRenew}
                onCheckedChange={(checked) => {
                  dispatch({ type: 'client/update', id: client.id, patch: { autoRenew: checked } });
                  toast(checked ? 'Auto-renew enabled' : 'Auto-renew paused');
                }}
                label="Auto-renew"
                description="Charge the default method on the due date."
              />
            )}
          </div>
        </div>

        <ul className="grid gap-1.5 border-t border-border px-4 py-3 text-xs sm:grid-cols-2">
          {plan.features.map((feature) => (
            <li key={feature} className="flex gap-2">
              <Check className="mt-0.5 size-3 shrink-0 text-primary" aria-hidden />
              <span className="text-muted-foreground">{feature}</span>
            </li>
          ))}
        </ul>
      </section>

      <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <section className="min-w-0">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-serif text-lg">Invoices</h2>
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              {live ? `GST invoices · ${SELLER.name}` : 'GST invoices · demo seller'}
            </span>
          </div>
          {invoices.length === 0 ? (
            <div className="rounded-sm border border-dashed border-border bg-card px-5 py-9 text-center">
              <p className="font-serif text-base">No invoices yet</p>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                Your first invoice appears here after the trial converts or a payment succeeds.
              </p>
            </div>
          ) : (
            <Table minWidth={620}>
              <THead>
                <tr>
                  <Th>Invoice</Th>
                  <Th>Issued</Th>
                  <Th align="right">Amount</Th>
                  <Th>Status</Th>
                  <Th align="right">File</Th>
                </tr>
              </THead>
              <tbody>
                {invoices.map((invoice) => {
                  const tone = INVOICE_TONE[invoice.status];
                  return (
                    <Tr key={invoice.id}>
                      <Td mono>
                        <span className="block">{invoice.number}</span>
                        <span className="text-[10px] text-muted-foreground">
                          {invoice.planName} · {invoice.cycle}
                        </span>
                      </Td>
                      <Td mono>
                        <span className="block">{formatDate(invoice.issuedAt)}</span>
                        <span className="text-[10px] text-muted-foreground">
                          {formatDate(invoice.periodStart)}–{formatDate(invoice.periodEnd)}
                        </span>
                      </Td>
                      <Td align="right" mono>
                        {formatINRDecimal(invoice.total)}
                      </Td>
                      <Td>
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs">
                          <span className={`size-1.5 rounded-full ${tone.dot}`} />
                          <span className={`font-medium ${tone.text}`}>{tone.label}</span>
                        </span>
                        <span className="mt-0.5 block max-w-[11rem] truncate font-mono text-[9px] text-muted-foreground">
                          {invoice.methodLabel ?? 'Awaiting payment'}
                        </span>
                      </Td>
                      <Td align="right">
                        <button
                          type="button"
                          onClick={() => {
                            downloadText(
                              invoiceFilename(invoice),
                              renderInvoiceHtml(client, invoice),
                              'text/html',
                            );
                            toast(`Invoice ${invoice.number} downloaded`, 'success');
                          }}
                          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                        >
                          <Download className="size-3.5" />
                          HTML
                        </button>
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </section>

        <div className="space-y-4">
          {live ? (
            <section className="rounded-sm border border-border bg-card px-4 py-3.5">
              <h2 className="font-serif text-base">Pay with Razorpay</h2>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                UPI, cards, netbanking and wallets are collected inside the gateway window.
                CloudBills keeps only the payment reference on your invoice.
              </p>
              <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                {lastGatewayPayment
                  ? `Last payment · ${lastGatewayPayment.methodLabel}`
                  : 'No gateway payment yet'}
              </p>
            </section>
          ) : (
          <section className="rounded-sm border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div>
                <h2 className="font-serif text-base">Payment methods</h2>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Used by auto-renewal. Demo data stays local.
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => setMethodOpen(true)}>
                <Plus className="size-3.5" />
                Add
              </Button>
            </div>
            {methods.length === 0 ? (
              <p className="px-4 py-5 text-xs leading-relaxed text-muted-foreground">
                No saved method. Auto-renew will fail and mark the invoice pending until you add one.
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {methods.map((method) => (
                  <li key={method.id} className="flex items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm">{formatMethodLabel(method)}</p>
                      <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                        {method.isDefault ? 'Default' : 'Backup'} · added {formatDate(method.addedAt.slice(0, 10))}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!method.isDefault ? (
                        <button
                          type="button"
                          onClick={() => {
                            dispatch({ type: 'billing/methodDefault', id: method.id });
                            toast(`${method.label} set as default`);
                          }}
                          className="rounded-sm px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          Make default
                        </button>
                      ) : (
                        <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-brand-green">
                          Default
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setRemoveTarget(method)}
                        aria-label={`Remove ${method.label}`}
                        className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          )}

          <section className="rounded-sm border border-border bg-card">
            <div className="border-b border-border px-4 py-3">
              <h2 className="font-serif text-base">Billing activity</h2>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Renewals, plan changes and failed attempts.
              </p>
            </div>
            {events.length === 0 ? (
              <p className="px-4 py-5 text-xs text-muted-foreground">Nothing recorded yet.</p>
            ) : (
              <ul className="divide-y divide-border">
                {events.map((event) => (
                  <li key={event.id} className="px-4 py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                        {EVENT_LABEL[event.type]}
                      </p>
                      <p className="font-mono text-[9px] tabular-nums text-muted-foreground">
                        {formatDateTime(event.createdAt)}
                      </p>
                    </div>
                    <p className="mt-0.5 text-xs leading-snug">{event.message}</p>
                    {typeof event.amount === 'number' ? (
                      <p className="font-mono text-[10px] tabular-nums text-muted-foreground">
                        {formatINRDecimal(event.amount)}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-sm border border-border bg-card">
          <div className="border-b border-border px-4 py-3">
            <h2 className="font-serif text-base">Pay by UPI</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Opens your UPI app with the amount and note filled in.
            </p>
          </div>
          <div className="px-4 py-3.5">
            <p className="break-all rounded-sm bg-muted/50 px-2.5 py-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
              {upiUrl}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <a
                href={upiUrl}
                className="inline-flex h-8 items-center gap-2 rounded-sm bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
              >
                <ReceiptText className="size-3.5" />
                Open UPI app
              </a>
              <Button
                variant="secondary"
                size="sm"
                onClick={async () => {
                  const ok = await copyToClipboard(upiUrl);
                  toast(ok ? 'UPI link copied' : 'Clipboard is blocked', ok ? 'success' : 'error');
                }}
              >
                <Copy className="size-3.5" />
                Copy link
              </Button>
            </div>
            <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {state.settings.payeeName} · {state.settings.upiId}
              {live ? '' : ' · demo'}
            </p>
          </div>
        </div>

        <div className="rounded-sm border border-border bg-muted/40 px-4 py-3.5">
          <h2 className="font-serif text-base">Need a nudge?</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            Open WhatsApp with your due date, amount and payment link pre-filled.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={sendReminder}>
              <MessageCircle className="size-3.5" />
              Send on WhatsApp
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                const ok = await copyToClipboard(reminder.message);
                toast(ok ? 'Message copied' : 'Clipboard is blocked', ok ? 'success' : 'error');
              }}
            >
              <Copy className="size-3.5" />
              Copy message
            </Button>
          </div>
          <p className="mt-3 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            <ShieldCheck className="size-3.5" aria-hidden />
            {live ? 'Gateway payments · verified receipts' : 'Demo billing · local invoices'}
          </p>
        </div>
      </div>

      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        Portal {client.credentials.portalId} · DB {client.credentials.dbName} ·{' '}
        {live ? 'cloud workspace' : 'demo billing'}
      </p>

      <BillingCheckoutDialog
        client={client}
        today={today}
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
      />

      <Dialog
        open={methodOpen}
        onClose={() => setMethodOpen(false)}
        title="Add a payment method"
        description="Saved only in this browser for the demo. Card numbers are reduced to the last four digits."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setMethodOpen(false)}>
              Cancel
            </Button>
            <Button onClick={addMethod}>Save method</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Method type" htmlFor="method-type">
            <Select
              id="method-type"
              value={methodType}
              onChange={(event) => {
                setMethodType(event.target.value as PaymentMethodType);
                setMethodDetail('');
                setMethodError('');
              }}
            >
              {METHOD_TYPES.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={methodType === 'upi' ? 'UPI ID' : methodType === 'card' ? 'Card number' : 'Bank & account'}
            htmlFor="method-detail"
            hint={
              methodType === 'upi'
                ? 'Example: business@okhdfcbank'
                : methodType === 'card'
                  ? 'Only the last four digits are kept.'
                  : 'Example: HDFC Bank · Current A/c 4412'
            }
            error={methodError}
          >
            <Input
              id="method-detail"
              value={methodDetail}
              onChange={(event) => {
                setMethodDetail(event.target.value);
                setMethodError('');
              }}
              placeholder={
                methodType === 'upi'
                  ? 'business@okhdfcbank'
                  : methodType === 'card'
                    ? '4242 4242 4242 4242'
                    : 'HDFC Bank · Current A/c 4412'
              }
              data-autofocus
            />
          </Field>
          <Switch
            checked={methodDefault}
            onCheckedChange={setMethodDefault}
            label="Make this the default"
            description={
              methods.length === 0 ? 'The first method is always default.' : 'Auto-renew will use it first.'
            }
          />
        </div>
      </Dialog>

      <Dialog
        open={Boolean(removeTarget)}
        onClose={() => setRemoveTarget(null)}
        title="Remove payment method?"
        description="Auto-renewal will fall back to another saved method, or fail if none is left."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRemoveTarget(null)}>
              Keep method
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (!removeTarget) return;
                dispatch({ type: 'billing/methodRemove', id: removeTarget.id, now: nowISO() });
                toast(`${removeTarget.label} removed`);
                setRemoveTarget(null);
              }}
            >
              Remove
            </Button>
          </>
        }
      >
        <p className="text-sm">
          {removeTarget ? formatMethodLabel(removeTarget) : ''}
        </p>
        <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          Demo
        </p>
      </Dialog>
    </div>
  );
}
