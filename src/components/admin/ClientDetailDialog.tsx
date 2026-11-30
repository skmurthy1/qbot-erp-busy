import { ArrowUpRight, Download, LogIn } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { StatusDot } from '@/components/ui/StatusDot';
import type { ISODate, TenantClient } from '@/types/admin';
import { formatDate } from '@/lib/date';
import { formatINR } from '@/lib/money';
import { deriveStatus, expiryDateFor } from '@/lib/subscription';
import { downloadClientExport } from '@/services/adminService';
import { useAppState } from '@/state/AppStateProvider';
import { datasetFor, planFor, statsFor } from '@/state/selectors';
import { CredentialStatus } from './CredentialReveal';
import { ActAsDialog } from './ActAsDialog';

function Meta({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
        {label}
      </p>
      <p className={mono ? 'mt-0.5 font-mono text-xs tabular-nums' : 'mt-0.5 text-sm'}>
        {value}
      </p>
    </div>
  );
}

export function ClientDetailDialog({
  client,
  today,
  onClose,
}: {
  client: TenantClient | null;
  today: ISODate;
  onClose: () => void;
}) {
  const state = useAppState();
  // J-5 — the reason code is collected in ActAsDialog before the books open.
  const [actAs, setActAs] = useState(false);

  if (!client) return null;

  const plan = planFor(state, client);
  const stats = statsFor(state, client.id);
  const dataset = datasetFor(state, client.id);
  const status = deriveStatus(client, today);
  const expiry = expiryDateFor(client);

  return (
    <>
      <ActAsDialog client={actAs ? client : null} source="admin" onClose={() => setActAs(false)} />
    <Dialog
      open
      onClose={onClose}
      title={client.businessName}
      description={`${client.ownerName} · onboarded ${formatDate(client.createdAt)}`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={() => downloadClientExport(state, client, today)}>
            <Download className="size-3.5" />
            Export JSON
          </Button>
          <Button
            size="sm"
            onClick={() => setActAs(true)}
          >
            <LogIn className="size-3.5" />
            Access client database
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border bg-muted/40 px-3.5 py-2.5">
          <StatusDot status={status} />
          <span className="font-mono text-[11px] text-muted-foreground">
            {plan.name} · {client.billingCycle} · {formatINR(client.amountDue || (client.billingCycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice))}
            {expiry ? ` · ${formatDate(expiry)}` : ''}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Meta label="Mobile" value={client.mobile} mono />
          <Meta label="GSTIN" value={client.gstin || 'Unregistered'} mono />
          <Meta label="State code" value={client.stateCode} mono />
          <Meta label="Plan" value={plan.name} />
          <Meta label="Billing cycle" value={client.billingCycle === 'yearly' ? 'Yearly' : 'Monthly'} />
          <Meta label="Amount due" value={formatINR(client.amountDue)} mono />
          <Meta label="Trial ends" value={client.trialEndsAt ? formatDate(client.trialEndsAt) : '—'} mono />
          <Meta label="Next due" value={client.nextDueDate ? formatDate(client.nextDueDate) : '—'} mono />
          <Meta label="Last paid" value={client.lastPaidAt ? formatDate(client.lastPaidAt) : '—'} mono />
        </div>

        <div className="rounded-sm border border-border">
          <div className="flex items-center justify-between border-b border-border bg-muted/50 px-3.5 py-2">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              Client database · demo credentials
            </p>
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-brand-red">
              Demo
            </span>
          </div>
          <div className="grid gap-3 px-3.5 py-3 sm:grid-cols-3">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Portal ID
              </p>
              <p className="mt-0.5 font-mono text-xs">{client.credentials.portalId}</p>
            </div>
            <CredentialStatus record={client.credentials} />
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                Database
              </p>
              <p className="mt-0.5 truncate font-mono text-xs">{client.credentials.dbName}</p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 divide-x divide-border rounded-sm border border-border bg-card">
          {[
            { label: 'Vouchers', value: stats.vouchers },
            { label: 'Ledger entries', value: stats.ledgers },
            { label: 'Size', value: `${stats.sizeKb} KB` },
          ].map((item) => (
            <div key={item.label} className="px-3.5 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                {item.label}
              </p>
              <p className="mt-1 font-mono text-base tabular-nums">{item.value}</p>
            </div>
          ))}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Latest vouchers
            </p>
            <ul className="mt-1.5 space-y-1 text-xs">
              {dataset.vouchers.slice(-4).reverse().map((voucher) => (
                <li key={voucher.id} className="flex justify-between gap-3 font-mono">
                  <span className="truncate">{voucher.number}</span>
                  <span className="tabular-nums text-muted-foreground">{formatINR(voucher.total)}</span>
                </li>
              ))}
              {dataset.vouchers.length === 0 ? (
                <li className="text-muted-foreground">No vouchers yet</li>
              ) : null}
            </ul>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Notes
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              {client.notes || 'No internal notes for this workspace.'}
            </p>
            <a
              href={`mailto:${client.email}`}
              className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              {client.email}
              <ArrowUpRight className="size-3" />
            </a>
          </div>
        </div>
      </div>
    </Dialog>
    </>
  );
}
