import { ArrowRight, BookOpenCheck, CreditCard, LifeBuoy, PlusSquare, Scale } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { KpiCard } from '@/components/ui/KpiCard';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { buttonClasses } from '@/components/ui/Button';
import type { ISODate, PlanConfig, TenantClient } from '@/types/admin';
import { formatShortDate, startOfMonth } from '@/lib/date';
import { countOf } from '@/lib/count';
import { cloudActive } from '@/lib/cloud';
import { VOUCHER_META } from '@/lib/constants';
import { activeVouchers } from '@/lib/dataset';
import { formatINR, round2 } from '@/lib/money';
import { useAppState } from '@/state/AppStateProvider';
import { datasetFor } from '@/state/selectors';
import { SupportTicketDialog } from './SupportTicketDialog';

export function ErpDashboard({
  client,
  plan,
  today,
}: {
  client: TenantClient;
  plan: PlanConfig;
  today: ISODate;
}) {
  const state = useAppState();
  const dataset = datasetFor(state, client.id);
  const monthStart = startOfMonth(today);
  const [supportOpen, setSupportOpen] = useState(false);
  const cloud =
    typeof window !== 'undefined' &&
    cloudActive(window.location.hostname, new URLSearchParams(window.location.search).get('cloud'));

  const openTickets = state.tickets.filter(
    (ticket) => ticket.clientId === client.id && ticket.status !== 'resolved',
  ).length;

  const monthVouchers = activeVouchers(dataset).filter((voucher) => voucher.date >= monthStart);
  const sales = round2(
    monthVouchers.filter((voucher) => voucher.type === 'sales').reduce((sum, voucher) => sum + voucher.total, 0),
  );
  const purchases = round2(
    monthVouchers.filter((voucher) => voucher.type === 'purchase').reduce((sum, voucher) => sum + voucher.total, 0),
  );
  const receivables = round2(
    dataset.ledgers
      .filter((entry) => entry.group === 'debtor')
      .reduce((sum, entry) => sum + entry.debit - entry.credit, 0),
  );
  const outputTax = round2(
    monthVouchers
      .filter((voucher) => voucher.type === 'sales')
      .reduce((sum, voucher) => sum + voucher.cgst + voucher.sgst + voucher.igst, 0),
  );
  const inputTax = round2(
    monthVouchers
      .filter((voucher) => voucher.type === 'purchase')
      .reduce((sum, voucher) => sum + voucher.cgst + voucher.sgst + voucher.igst, 0),
  );
  const gstPayable = round2(outputTax - inputTax);

  const recent = activeVouchers(dataset)
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 6);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard
          label="Sales · MTD"
          value={formatINR(sales)}
          note={countOf(monthVouchers.filter((voucher) => voucher.type === 'sales').length, 'sales voucher')}
        />
        <KpiCard
          label="Purchases · MTD"
          value={formatINR(purchases)}
          note={countOf(monthVouchers.filter((voucher) => voucher.type === 'purchase').length, 'purchase voucher')}
        />
        <KpiCard label="Receivables" value={formatINR(receivables)} note="Debtor ledger balance" />
        <KpiCard
          label="GST payable · MTD"
          value={formatINR(gstPayable)}
          note={gstPayable < 0 ? 'Input credit carried forward' : 'Output tax less input tax'}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-4">
        <a
          href="#/erp/voucher"
          className="group rounded-sm border border-border bg-card px-4 py-3.5 transition-colors hover:border-primary/40 hover:bg-muted/30"
        >
          <div className="flex items-center justify-between">
            <p className="font-serif text-base">New sales voucher</p>
            <span className="rounded-sm border border-border px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground">
              F8
            </span>
          </div>
          <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
            Post with CGST/SGST split
            <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
          </p>
        </a>
        <a
          href="#/erp/daybook"
          className="group rounded-sm border border-border bg-card px-4 py-3.5 transition-colors hover:border-primary/40 hover:bg-muted/30"
        >
          <div className="flex items-center justify-between">
            <p className="font-serif text-base">Day book</p>
            <BookOpenCheck className="size-4 text-muted-foreground" />
          </div>
          <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
            {countOf(activeVouchers(dataset).length, 'voucher')} posted
          </p>
        </a>
        <a
          href="#/erp/ledgers"
          className="group rounded-sm border border-border bg-card px-4 py-3.5 transition-colors hover:border-primary/40 hover:bg-muted/30"
        >
          <div className="flex items-center justify-between">
            <p className="font-serif text-base">Ledgers</p>
            <Scale className="size-4 text-muted-foreground" />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Dr / Cr by account</p>
        </a>
        <a
          href="#/erp/subscription"
          className="group rounded-sm border border-border bg-card px-4 py-3.5 transition-colors hover:border-primary/40 hover:bg-muted/30"
        >
          <div className="flex items-center justify-between">
            <p className="font-serif text-base">My subscription</p>
            <CreditCard className="size-4 text-muted-foreground" />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {plan.name} · {client.billingCycle} · invoices
          </p>
        </a>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border bg-muted/40 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <LifeBuoy className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="text-xs text-muted-foreground">
            Billing, GST or technical question?{' '}
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-foreground">
              · {openTickets} open ticket{openTickets === 1 ? '' : 's'}
            </span>
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setSupportOpen(true)}>
          <LifeBuoy className="size-3.5" />
          Support tickets
        </Button>
      </div>

      <section>
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-serif text-lg">Recent vouchers</h2>
          <a href="#/erp/daybook" className="text-xs text-primary hover:underline">
            Open day book →
          </a>
        </div>

        {recent.length === 0 ? (
          <div className="rounded-sm border border-dashed border-border bg-card px-5 py-10 text-center">
            <p className="font-serif text-lg">Your day book is empty.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Post the first sales or purchase voucher to start the ledger.
            </p>
            <a href="#/erp/voucher" className={buttonClasses({ size: 'sm', className: 'mt-4' })}>
              <PlusSquare className="size-3.5" />
              New voucher
            </a>
          </div>
        ) : (
          <Table minWidth={720}>
            <THead>
              <tr>
                <Th>Voucher</Th>
                <Th>Type</Th>
                <Th>Date</Th>
                <Th>Party</Th>
                <Th align="right">Amount</Th>
              </tr>
            </THead>
            <tbody>
              {recent.map((voucher) => (
                <Tr key={voucher.id}>
                  <Td mono>{voucher.number}</Td>
                  <Td>{VOUCHER_META[voucher.type].label}</Td>
                  <Td mono>{formatShortDate(voucher.date)}</Td>
                  <Td>
                    <p className="text-xs">{voucher.partyName}</p>
                    <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">
                      {voucher.partyGstin || 'Unregistered'}
                    </p>
                  </Td>
                  <Td align="right" mono>
                    {formatINR(voucher.total)}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>

      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        {cloud ? 'Cloud workspace' : 'Demo workspace'} · {plan.name} · {client.billingCycle} billing ·{' '}
        {cloud ? 'saved to your account' : 'data stored locally'}
      </p>

      <SupportTicketDialog
        client={client}
        open={supportOpen}
        onClose={() => setSupportOpen(false)}
      />
    </div>
  );
}
