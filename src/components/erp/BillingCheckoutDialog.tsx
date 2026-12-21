import { Check, CreditCard, Loader2, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, buttonClasses } from '@/components/ui/Button';
import { PaymentPolicyNote } from './PaymentPolicyNote';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { useToast } from '@/components/ui/Toast';
import type { BillingCycle, ISODate, TenantClient } from '@/types/admin';
import type { BillingInvoice, PaymentMethodType, SavedPaymentMethod } from '@/types/billing';
import {
  buildRenewalInvoice,
  formatMethodLabel,
  isIntraState,
  priceFor,
  splitInclusiveTax,
} from '@/lib/billing';
import { addDays, nowISO } from '@/lib/date';
import { invoiceFilename, renderInvoiceHtml } from '@/lib/invoiceHtml';
import { uid } from '@/lib/id';
import { formatINR, formatINRDecimal } from '@/lib/money';
import { payWithRazorpay, razorpayLive, type RazorpayOrder } from '@/lib/razorpayCheckout';
import { downloadText } from '@/services/adminService';
import { request } from '@/services/cloud';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

type Step = 1 | 2 | 3 | 4;

const TYPE_LABEL: Record<PaymentMethodType, string> = {
  upi: 'UPI',
  card: 'Card',
  netbanking: 'Netbanking',
};

export function BillingCheckoutDialog({
  client,
  today,
  open,
  onClose,
}: {
  client: TenantClient;
  today: ISODate;
  open: boolean;
  onClose: () => void;
}) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [step, setStep] = useState<Step>(1);
  const [tier, setTier] = useState(client.planTier);
  const [cycle, setCycle] = useState<BillingCycle>(client.billingCycle);
  const [methodChoice, setMethodChoice] = useState('new');
  const [newType, setNewType] = useState<PaymentMethodType>('upi');
  const [newDetail, setNewDetail] = useState('');
  const [makeDefault, setMakeDefault] = useState(true);
  const [error, setError] = useState('');
  const [invoice, setInvoice] = useState<BillingInvoice | null>(null);
  const [paying, setPaying] = useState(false);
  const timer = useRef<number | null>(null);
  const live = razorpayLive();

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setTier(client.planTier);
    setCycle(client.billingCycle);
    setMethodChoice('new');
    setNewType('upi');
    setNewDetail('');
    setMakeDefault(true);
    setError('');
    setInvoice(null);
    setPaying(false);
  }, [open, client.id, client.planTier, client.billingCycle]);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  const methods = state.paymentMethods.filter((method) => method.clientId === client.id);
  const selectedPlan =
    state.plans.find((plan) => plan.tier === tier) ?? state.plans[0] ?? null;
  const total = selectedPlan ? priceFor(selectedPlan, cycle) : 0;
  const totals = splitInclusiveTax(total, isIntraState(client));

  const nextDue = addDays(today, cycle === 'yearly' ? 365 : 30);

  const validateNewMethod = (): SavedPaymentMethod | null => {
    const raw = newDetail.trim();
    if (!raw) {
      setError(`Enter your ${TYPE_LABEL[newType].toLowerCase()} details.`);
      return null;
    }
    if (newType === 'upi' && !/^[a-z0-9.\-_]{2,}@[a-z]{2,}$/i.test(raw)) {
      setError('A UPI ID looks like name@bank.');
      return null;
    }
    if (newType === 'card') {
      const digits = raw.replace(/\s+/g, '');
      if (!/^\d{12,19}$/.test(digits)) {
        setError('Enter the 12–19 digit card number.');
        return null;
      }
    }
    if (newType === 'netbanking' && raw.length < 6) {
      setError('Enter the bank and account label.');
      return null;
    }
    return {
      id: uid('pm'),
      clientId: client.id,
      type: newType,
      label: TYPE_LABEL[newType],
      detail: newType === 'card' ? `•••• ${raw.replace(/\s+/g, '').slice(-4)}` : raw,
      isDefault: makeDefault,
      addedAt: nowISO(),
    };
  };

  /** One payment, verified: the invoice, the subscription, and the receipt step. */
  const bookPayment = (methodLabel: string, gatewayRef: string | null = null) => {
    if (!selectedPlan) return;
    const now = nowISO();
    const preview = buildRenewalInvoice({
      client: { ...client, planTier: selectedPlan.tier, billingCycle: cycle },
      plan: selectedPlan,
      cycle,
      today,
      existing: state.invoices,
      status: 'paid',
      methodLabel,
      gatewayRef,
      paidAt: now,
      periodStart: today,
    });
    setInvoice(preview);
    dispatch({
      type: 'subscription/checkout',
      clientId: client.id,
      planTier: selectedPlan.tier,
      cycle,
      methodLabel,
      gatewayRef,
      today,
      now,
    });
    setStep(4);
    toast('Payment captured · subscription renewed', 'success');
  };

  const startPayment = () => {
    setError('');
    let newMethod: SavedPaymentMethod | null = null;
    let methodLabel = '';
    if (methodChoice === 'new') {
      newMethod = validateNewMethod();
      if (!newMethod) return;
      methodLabel = formatMethodLabel(newMethod) ?? newMethod.detail;
    } else {
      const saved = methods.find((method) => method.id === methodChoice);
      if (!saved) {
        setError('Choose a saved payment method.');
        return;
      }
      methodLabel = formatMethodLabel(saved) ?? saved.detail;
    }

    if (!selectedPlan) return;

    setStep(3);
    timer.current = window.setTimeout(() => {
      if (newMethod) {
        dispatch({ type: 'billing/methodAdd', method: newMethod });
      }
      bookPayment(methodLabel);
    }, 1400);
  };

  /**
   * Live mode: the server prices the order, Razorpay collects the payment, the server verifies
   * the signature against the order it stored. A closed window is a cancelled attempt and the
   * customer stays on this step; anything else says plainly that no money was taken.
   */
  const payThroughGateway = async () => {
    setError('');
    if (!selectedPlan) return;
    setPaying(true);
    try {
      const order = await request<RazorpayOrder>('/api/billing/razorpay/order', {
        method: 'POST',
        body: JSON.stringify({ planTier: selectedPlan.tier, cycle }),
      });
      if (!order.ok || !order.data?.orderId) {
        setError('The payment window could not be opened. Please try again.');
        return;
      }
      const payment = await payWithRazorpay(order.data, {
        name: client.ownerName,
        email: client.email,
        mobile: client.mobile,
        description: `${selectedPlan.name} · ${cycle}`,
      });
      if (!payment) {
        toast('Payment window closed');
        return;
      }
      const verified = await request<{ paymentId: string }>('/api/billing/razorpay/verify', {
        method: 'POST',
        body: JSON.stringify({
          razorpayOrderId: payment.razorpay_order_id,
          razorpayPaymentId: payment.razorpay_payment_id,
          razorpaySignature: payment.razorpay_signature,
        }),
      });
      if (!verified.ok || !verified.data?.paymentId) {
        setError('The payment could not be completed. No money was taken.');
        toast('Payment could not be verified', 'error');
        return;
      }
      bookPayment(`Razorpay · ${verified.data.paymentId}`, verified.data.paymentId);
    } catch {
      setError('The payment window could not be opened. Please try again.');
    } finally {
      setPaying(false);
    }
  };

  const downloadInvoice = () => {
    if (!invoice) return;
    downloadText(invoiceFilename(invoice), renderInvoiceHtml(client, invoice), 'text/html');
    toast(`Invoice ${invoice.number} downloaded`, 'success');
  };

  const footer =
    step === 1 ? (
      <>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={() => setStep(2)} disabled={!selectedPlan}>
          Continue to payment
        </Button>
      </>
    ) : step === 2 ? (
      <>
        <Button variant="secondary" onClick={() => setStep(1)} disabled={paying}>
          Back
        </Button>
        <Button onClick={live ? payThroughGateway : startPayment} disabled={paying}>
          {paying ? 'Opening Razorpay…' : `Pay ${formatINR(total)}`}
        </Button>
        <PaymentPolicyNote className="w-full" />
      </>
    ) : step === 4 ? (
      <>
        <Button variant="secondary" onClick={downloadInvoice}>
          Download invoice
        </Button>
        <Button onClick={onClose}>Done</Button>
      </>
    ) : null;

  return (
    <Dialog
      open={open}
      onClose={step === 3 ? () => undefined : onClose}
      title={step === 1 ? 'Plan & billing cycle' : step === 2 ? 'Payment' : step === 3 ? 'Processing payment' : 'Subscription renewed'}
      description={
        step === 1
          ? 'Prices include 18% GST. Your plan changes as soon as payment succeeds.'
          : step === 2
            ? live
              ? 'Secure payment by Razorpay. We verify the payment before your plan changes.'
              : 'Demo gateway · no money moves and no real card details are stored on a server.'
            : step === 3
              ? 'Contacting the mock gateway. This usually takes a moment.'
              : 'The invoice is in your billing history and ready to download.'
      }
      footer={footer}
      size="md"
    >
      <ol className="mb-4 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        {['Plan', 'Payment', 'Processing', 'Receipt'].map((label, index) => {
          const position = index + 1;
          const active = step === position;
          const done = step > position;
          return (
            <li key={label} className="flex items-center gap-2">
              <span
                className={
                  active
                    ? 'text-primary'
                    : done
                      ? 'text-brand-green'
                      : 'text-muted-foreground/70'
                }
              >
                {done ? '✓' : `0${position}`} {label}
              </span>
              {index < 3 ? <span className="text-border">—</span> : null}
            </li>
          );
        })}
      </ol>

      {step === 1 ? (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2">
            {state.plans.map((plan) => {
              const selected = plan.tier === tier;
              return (
                <button
                  key={plan.tier}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setTier(plan.tier)}
                  className={
                    selected
                      ? 'rounded-sm border border-primary bg-card p-3 text-left shadow-sm'
                      : 'rounded-sm border border-border bg-card p-3 text-left transition-colors hover:border-primary/40'
                  }
                >
                  <p className="font-serif text-base">{plan.name}</p>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{plan.tagline}</p>
                  <p className="mt-2 font-mono text-sm tabular-nums">
                    {formatINR(plan.monthlyPrice)}
                    <span className="text-[10px] text-muted-foreground"> /mo</span>
                  </p>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-muted/40 px-3 py-2.5">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Billing cycle
            </span>
            <SegmentedControl
              ariaLabel="Billing cycle"
              value={cycle}
              onChange={(value) => setCycle(value as BillingCycle)}
              items={[
                { id: 'monthly', label: 'Monthly' },
                { id: 'yearly', label: 'Yearly' },
              ]}
            />
          </div>

          <div className="rounded-sm border border-border bg-card px-4 py-3">
            <div className="flex items-baseline justify-between">
              <span className="text-sm">Due today</span>
              <span className="font-serif text-2xl tabular-nums">{formatINRDecimal(total)}</span>
            </div>
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
              Taxable {formatINRDecimal(totals.subtotal)} · GST {formatINRDecimal(totals.cgst + totals.sgst + totals.igst)} · next due {nextDue}
            </p>
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="space-y-4">
          {live ? (
            <div className="rounded-sm border border-border bg-card px-4 py-3">
              <p className="flex items-center gap-2 text-sm font-medium">
                <ShieldCheck className="size-4 text-brand-green" aria-hidden />
                Pay securely via Razorpay
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                UPI, cards, netbanking and wallets are collected inside the Razorpay window, so
                CloudBills never sees those details. Your invoice keeps only the payment reference.
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                {methods.map((method) => (
                  <label
                    key={method.id}
                    className={
                      methodChoice === method.id
                        ? 'flex cursor-pointer items-center justify-between gap-3 rounded-sm border border-primary bg-card px-3 py-2.5'
                        : 'flex cursor-pointer items-center justify-between gap-3 rounded-sm border border-border bg-card px-3 py-2.5 transition-colors hover:border-primary/40'
                    }
                  >
                    <span className="flex items-center gap-2.5">
                      <input
                        type="radio"
                        name="checkout-method"
                        value={method.id}
                        checked={methodChoice === method.id}
                        onChange={() => setMethodChoice(method.id)}
                        className="accent-[var(--color-primary)]"
                      />
                      <span>
                        <span className="block text-sm">{formatMethodLabel(method)}</span>
                        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                          {method.isDefault ? 'Default' : 'Saved'}
                        </span>
                      </span>
                    </span>
                    <CreditCard className="size-4 text-muted-foreground" />
                  </label>
                ))}
                <label
                  className={
                    methodChoice === 'new'
                      ? 'flex cursor-pointer items-center gap-2.5 rounded-sm border border-primary bg-card px-3 py-2.5'
                      : 'flex cursor-pointer items-center gap-2.5 rounded-sm border border-border bg-card px-3 py-2.5 transition-colors hover:border-primary/40'
                  }
                >
                  <input
                    type="radio"
                    name="checkout-method"
                    value="new"
                    checked={methodChoice === 'new'}
                    onChange={() => setMethodChoice('new')}
                    className="accent-[var(--color-primary)]"
                  />
                  <span className="text-sm">Add a new payment method</span>
                </label>
              </div>

              {methodChoice === 'new' ? (
                <div className="space-y-3 rounded-sm border border-border bg-muted/30 p-3">
                  <Field label="Method" htmlFor="checkout-method-type">
                    <Select
                      id="checkout-method-type"
                      value={newType}
                      onChange={(event) => setNewType(event.target.value as PaymentMethodType)}
                    >
                      <option value="upi">UPI</option>
                      <option value="card">Card</option>
                      <option value="netbanking">Netbanking</option>
                    </Select>
                  </Field>
                  <Field
                    label={
                      newType === 'upi'
                        ? 'UPI ID'
                        : newType === 'card'
                          ? 'Card number'
                          : 'Bank & account'
                    }
                    htmlFor="checkout-method-detail"
                    hint={
                      newType === 'upi'
                        ? 'Example: business@okhdfcbank'
                        : newType === 'card'
                          ? 'Only the last four digits are kept.'
                          : 'Example: HDFC Bank · Current A/c 4412'
                    }
                  >
                    <Input
                      id="checkout-method-detail"
                      value={newDetail}
                      onChange={(event) => {
                        setNewDetail(event.target.value);
                        setError('');
                      }}
                      placeholder={
                        newType === 'upi'
                          ? 'business@okhdfcbank'
                          : newType === 'card'
                            ? '4242 4242 4242 4242'
                            : 'HDFC Bank · Current A/c 4412'
                      }
                      inputMode={newType === 'card' ? 'numeric' : 'text'}
                      data-autofocus
                    />
                  </Field>
                  <Switch
                    checked={makeDefault}
                    onCheckedChange={setMakeDefault}
                    label="Make this the default method"
                    description="Auto-renewal will use this method."
                  />
                </div>
              ) : null}
            </>
          )}

          <div className="rounded-sm border border-border bg-card px-4 py-3">
            <div className="flex items-baseline justify-between">
              <span className="text-sm">
                {selectedPlan?.name} · {cycle}
              </span>
              <span className="font-serif text-xl tabular-nums">{formatINRDecimal(total)}</span>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Includes GST · billed to {client.businessName} · {client.stateCode === '27' ? 'CGST + SGST' : 'IGST'}
            </p>
          </div>

          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>
      ) : null}

      {step === 3 ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <Loader2 className="size-7 animate-spin text-primary" aria-hidden />
          <p className="font-serif text-lg">Contacting demo gateway…</p>
          <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
            Verifying {formatMethodLabel(methods.find((method) => method.id === methodChoice) ?? null) ?? 'the new payment method'} for {formatINR(total)}.
            Nothing leaves this browser.
          </p>
        </div>
      ) : null}

      {step === 4 && invoice ? (
        <div className="space-y-4">
          <div className="flex flex-col items-center gap-2 py-3 text-center">
            <span className="flex size-10 items-center justify-center rounded-sm border border-brand-green/50 bg-brand-green/10">
              <Check className="size-5 text-brand-green" aria-hidden />
            </span>
            <p className="font-serif text-lg">Payment successful</p>
            <p className="text-xs text-muted-foreground">
              {invoice.planName} · {invoice.cycle} · {formatINRDecimal(invoice.total)}
            </p>
          </div>
          <div className="rounded-sm border border-border bg-card">
            {[
              ['Invoice', invoice.number],
              ['Gateway reference', invoice.gatewayRef ?? '—'],
              ['Period', `${invoice.periodStart} → ${invoice.periodEnd}`],
              ['Paid with', invoice.methodLabel ?? (live ? 'Razorpay' : 'Demo method')],
            ].map(([label, value]) => (
              <div
                key={label}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2 last:border-b-0"
              >
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  {label}
                </span>
                <span className="font-mono text-xs tabular-nums">{value}</span>
              </div>
            ))}
          </div>
          <p className="flex items-center justify-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            <ShieldCheck className="size-3.5" aria-hidden />
            {live ? 'Razorpay · payment verified' : 'Demo gateway · simulated settlement'}
          </p>
          <a
            href="#/erp/subscription"
            onClick={onClose}
            className={buttonClasses({ variant: 'link', size: 'sm', className: 'mx-auto' })}
          >
            View billing history
          </a>
        </div>
      ) : null}
    </Dialog>
  );
}
