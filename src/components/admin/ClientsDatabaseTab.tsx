import {
  Download,
  Eye,
  KeyRound,
  LogIn,
  Power,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { StatusDot } from '@/components/ui/StatusDot';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import type { ISODate, SubscriptionStatus, TenantClient } from '@/types/admin';
import { relativeDaysLabel, formatDate } from '@/lib/date';
import { formatINR } from '@/lib/money';
import { daysRemaining, deriveStatus, expiryDateFor } from '@/lib/subscription';
import {
  copyToClipboard,
  downloadClientExport,
  newCredentialPassword,
} from '@/services/adminService';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';
import { planFor, statsFor, statusCounts } from '@/state/selectors';
import { ClientDetailDialog } from './ClientDetailDialog';
import { ActAsDialog } from './ActAsDialog';

type StatusFilter = 'all' | SubscriptionStatus;

function RowAction({
  label,
  onClick,
  destructive = false,
  children,
}: {
  label: string;
  onClick: () => void;
  destructive?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={
        destructive
          ? 'rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-brand-red/10 hover:text-brand-red'
          : 'rounded-sm p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
      }
    >
      {children}
    </button>
  );
}

const MCA_CHECKS = [
  ['Company master', 'CIN, incorporation date and registered office'],
  ['Director KYC', 'DIN status and DIR-3 KYC filings'],
  ['Annual filings', 'AOC-4 and MGT-7 submission history'],
  ['Charge register', 'Registered charges and satisfaction filings'],
  ['Auditor record', 'ADT-1 appointment and auditor details'],
];

export function ClientsDatabaseTab({ today }: { today: ISODate }) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [confirmToggle, setConfirmToggle] = useState<TenantClient | null>(null);
  const [confirmReset, setConfirmReset] = useState<TenantClient | null>(null);
  const [newPassword, setNewPassword] = useState<{ client: TenantClient; password: string } | null>(null);
  const [auditClient, setAuditClient] = useState<TenantClient | null>(null);
  // J-5 — opening a client's books asks for a reason code first; see ActAsDialog.
  const [actAs, setActAs] = useState<TenantClient | null>(null);

  const counts = useMemo(() => statusCounts(state.clients, today), [state.clients, today]);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return state.clients.filter((client) => {
      if (filter !== 'all' && deriveStatus(client, today) !== filter) return false;
      if (!needle) return true;
      return (
        client.businessName.toLowerCase().includes(needle) ||
        client.mobile.includes(needle) ||
        client.gstin.toLowerCase().includes(needle) ||
        client.ownerName.toLowerCase().includes(needle)
      );
    });
  }, [state.clients, today, filter, query]);

  const detail = detailId ? state.clients.find((client) => client.id === detailId) ?? null : null;

  const segments = [
    { id: 'all', label: 'All', count: state.clients.length },
    ...(
      [
        ['active', 'Active'],
        ['trial', 'Trial'],
        ['expiring', 'Expiring'],
        ['expired', 'Expired'],
        ['payment_pending', 'Pending'],
        ['deactivated', 'Off'],
      ] as [SubscriptionStatus, string][]
    ).map(([id, label]) => ({ id, label, count: counts[id] })),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[15rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search name, mobile or GSTIN"
            aria-label="Search clients"
            className="pl-9"
          />
        </div>
        <SegmentedControl
          ariaLabel="Filter clients by subscription status"
          value={filter}
          onChange={(id) => setFilter(id as StatusFilter)}
          items={segments}
        />
        <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          {rows.length} of {state.clients.length} workspaces
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-sm border border-dashed border-border bg-card px-6 py-12 text-center">
          <p className="font-serif text-lg">No workspaces match this view.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Try a different search term or status filter.
          </p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-4"
            onClick={() => {
              setQuery('');
              setFilter('all');
            }}
          >
            Clear filters
          </Button>
        </div>
      ) : (
        <Table minWidth={1040}>
          <THead>
            <tr>
              <Th>Client</Th>
              <Th>Plan</Th>
              <Th>Status</Th>
              <Th>Due</Th>
              <Th>Database</Th>
              <Th align="right">Actions</Th>
            </tr>
          </THead>
          <tbody>
            {rows.map((client) => {
              const plan = planFor(state, client);
              const stats = statsFor(state, client.id);
              const status = deriveStatus(client, today);
              const expiry = expiryDateFor(client);
              const left = daysRemaining(expiry, today);

              return (
                <Tr key={client.id}>
                  <Td>
                    <p className="font-serif text-sm leading-tight">{client.businessName}</p>
                    <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      {client.mobile} · {client.gstin || 'UNREGISTERED'}
                    </p>
                  </Td>
                  <Td>
                    <p className="text-xs">{plan.name}</p>
                    <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {client.billingCycle === 'yearly' ? 'Yearly' : 'Monthly'} · {formatINR(client.amountDue)}
                    </p>
                  </Td>
                  <Td>
                    <StatusDot status={status} />
                  </Td>
                  <Td>
                    <p className="font-mono text-xs tabular-nums">{expiry ? formatDate(expiry) : '—'}</p>
                    <p className="mt-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                      {relativeDaysLabel(left)}
                    </p>
                  </Td>
                  <Td mono>
                    {stats.vouchers} vch · {stats.ledgers} led · {stats.sizeKb} KB
                  </Td>
                  <Td align="right">
                    <div className="flex items-center justify-end gap-0.5">
                      <RowAction label="View client details" onClick={() => setDetailId(client.id)}>
                        <Eye className="size-3.5" />
                      </RowAction>
                      <RowAction
                        label="Access client database"
                        onClick={() => setActAs(client)}
                      >
                        <LogIn className="size-3.5" />
                      </RowAction>
                      <RowAction
                        label={client.isActive ? 'Deactivate workspace' : 'Activate workspace'}
                        onClick={() => {
                          if (client.isActive) {
                            setConfirmToggle(client);
                          } else {
                            dispatch({ type: 'client/toggle', id: client.id });
                            toast(`${client.businessName} reactivated`, 'success');
                          }
                        }}
                        destructive={client.isActive}
                      >
                        <Power className="size-3.5" />
                      </RowAction>
                      <RowAction label="Reset credentials" onClick={() => setConfirmReset(client)}>
                        <KeyRound className="size-3.5" />
                      </RowAction>
                      <RowAction
                        label="Export client JSON"
                        onClick={() => {
                          downloadClientExport(state, client, today);
                          toast(`Exported ${client.businessName}`, 'success');
                        }}
                      >
                        <Download className="size-3.5" />
                      </RowAction>
                      <RowAction label="MCA audit check" onClick={() => setAuditClient(client)}>
                        <ShieldCheck className="size-3.5" />
                      </RowAction>
                    </div>
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}

      <ClientDetailDialog client={detail} today={today} onClose={() => setDetailId(null)} />

      <ActAsDialog client={actAs} source="admin" onClose={() => setActAs(null)} />

      <Dialog
        open={Boolean(confirmToggle)}
        onClose={() => setConfirmToggle(null)}
        title="Deactivate workspace?"
        description={confirmToggle?.businessName}
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirmToggle(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                if (!confirmToggle) return;
                dispatch({ type: 'client/toggle', id: confirmToggle.id });
                toast(`${confirmToggle.businessName} deactivated`, 'success');
                setConfirmToggle(null);
              }}
            >
              Deactivate
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-muted-foreground">
          The client keeps its vouchers and ledgers, but the portal signs out and reminders
          stop until the workspace is reactivated. This does not delete any data.
        </p>
      </Dialog>

      <Dialog
        open={Boolean(confirmReset)}
        onClose={() => setConfirmReset(null)}
        title="Reset portal password?"
        description={confirmReset?.businessName}
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirmReset(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (!confirmReset) return;
                const password = newCredentialPassword();
                dispatch({ type: 'client/resetCredentials', id: confirmReset.id, password });
                setNewPassword({ client: confirmReset, password });
                setConfirmReset(null);
              }}
            >
              Generate new password
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-muted-foreground">
          A new demo password is generated and shown once. The client's day book and ledger
          data are untouched.
        </p>
      </Dialog>

      <Dialog
        open={Boolean(newPassword)}
        onClose={() => setNewPassword(null)}
        title="New password generated"
        description={newPassword ? `Portal ${newPassword.client.credentials.portalId}` : undefined}
        size="sm"
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                if (!newPassword) return;
                const ok = await copyToClipboard(newPassword.password);
                toast(ok ? 'Password copied' : 'Clipboard is blocked', ok ? 'success' : 'error');
              }}
            >
              Copy password
            </Button>
            <Button size="sm" onClick={() => setNewPassword(null)}>
              Done
            </Button>
          </>
        }
      >
        {newPassword ? (
          <>
            <div className="rounded-sm border border-border bg-muted/50 px-3 py-3 text-center">
              <p className="font-mono text-lg tracking-wide">{newPassword.password}</p>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              Shown once. This demo stores the password in local storage, so treat it as
              sample data only.
            </p>
          </>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(auditClient)}
        onClose={() => setAuditClient(null)}
        title="MCA audit check"
        description={auditClient ? auditClient.businessName : undefined}
        footer={
          <Button variant="secondary" size="sm" onClick={() => setAuditClient(null)}>
            Close
          </Button>
        }
      >
        <p className="text-sm leading-relaxed text-muted-foreground">
          MCA Rule 3-aligned record checks require a live MCA V3 connection. This demo
          workspace has no credentials, so every check reports as not connected.
        </p>
        <ul className="mt-4 divide-y divide-border rounded-sm border border-border">
          {MCA_CHECKS.map(([title, detail]) => (
            <li key={title} className="flex items-start justify-between gap-4 px-3.5 py-2.5">
              <div>
                <p className="text-sm font-medium">{title}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
              </div>
              <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                Not connected
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-brand-red">
          <ShieldAlert className="size-3" />
          Demo only · no external requests made
        </p>
      </Dialog>
    </div>
  );
}
