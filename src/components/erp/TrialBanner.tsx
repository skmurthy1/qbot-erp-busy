import { AlertTriangle, MessageCircle, ReceiptText } from 'lucide-react';
import { Button, buttonClasses } from '@/components/ui/Button';
import type { ISODate, PlanConfig, TenantClient } from '@/types/admin';
import { cn } from '@/lib/cn';
import { daysBetween, formatDate } from '@/lib/date';
import { formatINR } from '@/lib/money';
import { buildManualReminder } from '@/lib/reminders';
import { razorpayLive } from '@/lib/razorpayCheckout';
import { expiryDateFor, trialDaysLeft } from '@/lib/subscription';
import { copyToClipboard, makeReminderLog, openExternal } from '@/services/adminService';
import { useToast } from '@/components/ui/Toast';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

export function TrialBanner({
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
  const live = razorpayLive();

  const reminder = buildManualReminder(
    client,
    plan,
    state.settings,
    state.template.body,
    today,
  );

  const sendReminder = async () => {
    if (!reminder.waUrl) {
      const ok = await copyToClipboard(reminder.message);
      toast(ok ? 'Message copied — paste it into WhatsApp' : 'Clipboard is blocked', ok ? 'success' : 'error');
      return;
    }
    openExternal(reminder.waUrl);
    dispatch({ type: 'reminder/log', entry: makeReminderLog(reminder) });
    toast('WhatsApp reminder opened', 'success');
  };

  let tone: 'danger' | 'warning' | 'neutral' | null = null;
  let message = '';
  let detail = '';

  const trialLeft = trialDaysLeft(client, today);
  const expiry = expiryDateFor(client);
  const dueLeft = expiry ? daysBetween(today, expiry) : null;

  if (!client.isActive) {
    tone = 'danger';
    message = 'Workspace paused';
    detail = 'Your CloudBills workspace is inactive. Contact support to restore portal access.';
  } else if (client.paymentPending) {
    tone = 'danger';
    message = `Payment pending · ${formatINR(client.amountDue)}`;
    detail = expiry
      ? `The last invoice was due on ${formatDate(expiry)}. Settle it to keep reminders and portal access current.`
      : 'Settle the pending invoice to keep the workspace current.';
  } else if (trialLeft !== null) {
    tone = trialLeft <= 3 ? 'danger' : 'warning';
    message =
      trialLeft < 0
        ? `Trial ended on ${formatDate(expiry ?? today)}`
        : `Trial · ${trialLeft} day${trialLeft === 1 ? '' : 's'} left`;
    detail = `You are on ${plan.name}. ${
      live
        ? `Pay ${formatINR(planPriceFor(plan, client))} per ${client.billingCycle === 'yearly' ? 'year' : 'month'} when you convert — nothing is charged on its own.`
        : `After the trial, the plan bills at ${formatINR(planPriceFor(plan, client))} per ${client.billingCycle === 'yearly' ? 'year' : 'month'}.`
    }`;
  } else if (expiry && dueLeft !== null && dueLeft <= 7) {
    tone = dueLeft < 0 ? 'danger' : 'warning';
    message =
      dueLeft < 0
        ? `Subscription overdue by ${Math.abs(dueLeft)}d`
        : `Next payment · ${formatINR(client.amountDue)} due in ${dueLeft}d`;
    detail = `Due ${formatDate(expiry)} · ${plan.name} ${client.billingCycle} plan.`;
  }

  if (!tone) return null;

  return (
    <section
      aria-label="Subscription and trial status"
      className={cn(
        'border-b px-4 py-2.5',
        tone === 'danger'
          ? 'border-brand-red/30 bg-brand-red/[0.06]'
          : tone === 'warning'
            ? 'border-brand-amber/40 bg-highlight/60'
            : 'border-border bg-muted/40',
      )}
    >
      <div className="mx-auto flex max-w-[1180px] flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <AlertTriangle
            aria-hidden
            className={cn(
              'mt-0.5 size-4 shrink-0',
              tone === 'danger' ? 'text-brand-red' : 'text-brand-amber',
            )}
          />
          <div className="min-w-0">
            <p className="text-sm font-medium leading-tight">{message}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <a href={reminder.upiUrl} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
            <ReceiptText className="size-3.5" />
            Pay via UPI
          </a>
          <Button size="sm" onClick={sendReminder}>
            <MessageCircle className="size-3.5" />
            Send reminder
          </Button>
        </div>
      </div>
    </section>
  );
}

function planPriceFor(plan: PlanConfig, client: TenantClient): number {
  return client.billingCycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice;
}
