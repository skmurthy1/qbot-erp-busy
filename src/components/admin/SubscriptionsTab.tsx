import { Copy, LogIn, MessageCircle, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { StatusDot } from '@/components/ui/StatusDot';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { ActAsDialog } from './ActAsDialog';
import type { ISODate, ReminderCandidate, SubscriptionStatus, TenantClient } from '@/types/admin';
import { processDueRenewals } from '@/lib/billing';
import { formatDate, nowISO, relativeDaysLabel } from '@/lib/date';
import { formatINR } from '@/lib/money';
import { navigate } from '@/lib/route';
import { buildManualReminder } from '@/lib/reminders';
import {
  autoDeactivate,
  daysRemaining,
  deriveStatus,
  expiryDateFor,
} from '@/lib/subscription';
import {
  copyToClipboard,
  makeReminderLog,
  openExternal,
} from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import {
  planFor,
  planPrice,
  reminderCandidates,
  statusCounts,
} from '@/state/selectors';
import { LogTable } from './LogTable';
import { ReminderQueue } from './ReminderQueue';

type Filter = 'all' | SubscriptionStatus;

export function SubscriptionsTab({ today }: { today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const [filter, setFilter] = useState<Filter>('all');
  // J-5 — every door into a client's books asks for a reason code first.
  const [actAs, setActAs] = useState<TenantClient | null>(null);

  const counts = useMemo(() => statusCounts(state.clients, today), [state.clients, today]);
  const candidates = useMemo(() => reminderCandidates(state, today), [state, today]);

  const rows = useMemo(
    () =>
      state.clients
        .filter((client) => {
          if (filter === 'all') return true;
          const status = deriveStatus(client, today);
          if (filter === 'expired') return status === 'expired' || status === 'deactivated';
          return status === filter;
        })
        .slice()
        .sort((a, b) => {
          const left = expiryDateFor(a);
          const right = expiryDateFor(b);
          return (left ?? '').localeCompare(right ?? '');
        }),
    [state.clients, filter, today],
  );

  const send = (candidate: ReminderCandidate) => {
    if (!candidate.waUrl) {
      toast('This mobile number cannot be normalised for WhatsApp.', 'error');
      return;
    }
    openExternal(candidate.waUrl);
    dispatch({ type: 'reminder/log', entry: makeReminderLog(candidate) });
    toast(`Reminder queued for ${candidate.client.businessName}`, 'success');
  };

  const manualSend = (client: TenantClient) => {
    const plan = planFor(state, client);
    const candidate = buildManualReminder(
      client,
      plan,
      state.settings,
      state.template.body,
      today,
    );
    send(candidate);
  };

  const copyMessage = async (text: string) => {
    const ok = await copyToClipboard(text);
    toast(ok ? 'Message copied' : 'Clipboard is blocked', ok ? 'success' : 'error');
  };

  const segments: { id: Filter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: state.clients.length },
    { id: 'active', label: 'Active', count: counts.active },
    { id: 'trial', label: 'Trial', count: counts.trial },
    { id: 'expiring', label: 'Expiring soon', count: counts.expiring },
    { id: 'expired', label: 'Expired / off', count: counts.expired + counts.deactivated },
    { id: 'payment_pending', label: 'Payment pending', count: counts.payment_pending },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          ariaLabel="Filter subscriptions"
          value={filter}
          onChange={(id) => setFilter(id as Filter)}
          items={segments}
        />
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          onClick={() => {
            const renewals = processDueRenewals({
              clients: state.clients,
              plans: state.plans,
              invoices: state.invoices,
              methods: state.paymentMethods,
              today,
              now: nowISO(),
            });
            const preview = autoDeactivate(renewals.clients, state.settings, today);
            dispatch({ type: 'billing/processDue', today, now: nowISO() });
            dispatch({ type: 'automation/run', today });

            const parts: string[] = [];
            if (preview.deactivatedIds.length > 0) {
              parts.push(
                `${preview.deactivatedIds.length} expired workspace${preview.deactivatedIds.length === 1 ? '' : 's'} deactivated`,
              );
            }
            if (renewals.processed.length > 0) {
              parts.push(
                `${renewals.processed.length} auto-renewal${renewals.processed.length === 1 ? '' : 's'} charged`,
              );
            }
            if (renewals.failed.length > 0) {
              parts.push(
                `${renewals.failed.length} renewal${renewals.failed.length === 1 ? '' : 's'} failed · no method`,
              );
            }
            toast(parts.length > 0 ? parts.join(' · ') : 'All workspace lifecycles are current');
          }}
        >
          <RefreshCw className="size-3.5" />
          Run checks now
        </Button>
      </div>

      {state.settings.autoReminders ? (
        <ReminderQueue candidates={candidates} onSend={send} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border bg-muted/40 px-4 py-3">
          <p className="text-sm text-muted-foreground">
            Automatic reminders are off. Turn them on to build today's queue from your rules.
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => navigate({ area: 'admin', adminTab: 'automation' })}
          >
            Open automation
          </Button>
        </div>
      )}

      <Table minWidth={900}>
        <THead>
          <tr>
            <Th>Client</Th>
            <Th>Plan</Th>
            <Th>Status</Th>
            <Th>Due / expiry</Th>
            <Th align="right">Amount</Th>
            <Th align="right">Reminders</Th>
          </tr>
        </THead>
        <tbody>
          {rows.map((client) => {
            const plan = planFor(state, client);
            const status = deriveStatus(client, today);
            const expiry = expiryDateFor(client);
            const left = daysRemaining(expiry, today);
            const amount = client.amountDue || planPrice(plan, client.billingCycle);
            const tone =
              left !== null && left < 0
                ? 'text-brand-red'
                : left !== null && left <= 3
                  ? 'text-brand-amber'
                  : 'text-muted-foreground';

            return (
              <Tr key={client.id}>
                <Td>
                  <p className="font-serif text-sm leading-tight">{client.businessName}</p>
                  <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                    {client.mobile} · {plan.name}
                  </p>
                </Td>
                <Td>
                  <p className="text-xs">
                    {plan.name} · {client.billingCycle === 'yearly' ? 'Yearly' : 'Monthly'}
                  </p>
                  <p className="mt-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                    {formatINR(planPrice(plan, client.billingCycle))}
                  </p>
                </Td>
                <Td>
                  <StatusDot status={status} />
                </Td>
                <Td>
                  <p className="font-mono text-xs tabular-nums">{expiry ? formatDate(expiry) : '—'}</p>
                  <p className={`mt-0.5 font-mono text-[10px] tabular-nums ${tone}`}>
                    {relativeDaysLabel(left)}
                  </p>
                </Td>
                <Td align="right" mono>
                  {formatINR(amount)}
                </Td>
                <Td align="right">
                  <div className="flex items-center justify-end gap-0.5">
                    <button
                      type="button"
                      onClick={() => manualSend(client)}
                      disabled={!client.isActive}
                      title="Send reminder on WhatsApp"
                      aria-label={`Send reminder to ${client.businessName}`}
                      className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                    >
                      <MessageCircle className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        copyMessage(
                          buildManualReminder(
                            client,
                            plan,
                            state.settings,
                            state.template.body,
                            today,
                          ).message,
                        )
                      }
                      title="Copy reminder message"
                      aria-label={`Copy reminder for ${client.businessName}`}
                      className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <Copy className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActAs(client)}
                      title="Access client database"
                      aria-label={`Access ${client.businessName} database`}
                      className="rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <LogIn className="size-3.5" />
                    </button>
                  </div>
                </Td>
              </Tr>
            );
          })}
          {rows.length === 0 ? (
            <tr>
              <td colSpan={6} className="px-4 py-10 text-center text-sm text-muted-foreground">
                No subscriptions in this view.
              </td>
            </tr>
          ) : null}
        </tbody>
      </Table>

      <LogTable logs={state.reminderLogs} />

      <ActAsDialog client={actAs} source="admin" onClose={() => setActAs(null)} />
    </div>
  );
}
