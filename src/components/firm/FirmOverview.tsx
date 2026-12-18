import { ArrowRight, Building2, KeyRound, LogIn, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { KpiCard } from '@/components/ui/KpiCard';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import type { CaFirm, ISODate, TenantClient } from '@/types/admin';
import { clientUsers, firmCapacity, firmClients } from '@/lib/cafirm';
import { formatDate } from '@/lib/date';
import { isDemoMode } from '@/lib/demo';
import { navigate } from '@/lib/route';
import { useAppState } from '@/state/AppStateProvider';
import { ActAsDialog } from '@/components/admin/ActAsDialog';

export function FirmOverview({ firm, today }: { firm: CaFirm; today: ISODate }) {
  const state = useAppState();

  const clients = useMemo(() => firmClients(state.clients, firm.id), [state.clients, firm.id]);
  const capacity = useMemo(() => firmCapacity(firm, state.clients), [firm, state.clients]);
  const activeCount = clients.filter((client) => client.isActive).length;
  const userCount = clients.reduce((sum, client) => sum + clientUsers(client).length, 0);
  const voucherCount = clients.reduce(
    (sum, client) => sum + (state.erpData[client.id]?.vouchers.length ?? 0),
    0,
  );

  const recent = useMemo(
    () =>
      clients
        .slice()
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, 6),
    [clients],
  );

  const [actAs, setActAs] = useState<TenantClient | null>(null);

  const openClient = (client: TenantClient) => {
    setActAs(client);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl leading-tight">{firm.name}</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Firm ID {firm.loginId} · {capacity.count} of {capacity.max} client firms
            used · since {formatDate(firm.createdAt)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href="#/firm/clients"
            className="inline-flex h-9 items-center gap-1.5 rounded-sm bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            <Building2 className="size-3.5" />
            Manage client firms
          </a>
          <Button variant="secondary" size="sm" onClick={() => navigate({ area: 'firm', firmTab: 'users' })}>
            <KeyRound className="size-3.5" />
            All logins
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card lg:grid-cols-4 lg:divide-y-0">
        <KpiCard
          label="Client firms"
          value={`${capacity.count} / ${capacity.max}`}
          note={`${capacity.remaining} slots remaining`}
        />
        <KpiCard label="Active books" value={activeCount} note="Open for posting" />
        <KpiCard label="Client logins" value={userCount} note="User IDs you issued" />
        <KpiCard label="Vouchers" value={voucherCount} note="Across client books" />
      </div>

      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary transition-[width]"
          style={{ width: `${Math.min(100, (capacity.count / capacity.max) * 100)}%` }}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <div className="rounded-sm border border-border bg-card">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <div>
              <h3 className="text-sm font-medium">Recent client firms</h3>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Open any book with complete access — no approval needed.
              </p>
            </div>
            <a
              href="#/firm/clients"
              className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              View all
              <ArrowRight className="size-3" />
            </a>
          </div>
          {recent.length === 0 ? (
            <div className="px-4 py-8 text-center">
              <p className="text-sm font-medium">No client firms yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Create your first firm and issue a client login.
              </p>
              <a
                href="#/firm/clients"
                className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-sm bg-primary px-3 text-xs font-medium text-primary-foreground"
              >
                <Building2 className="size-3.5" />
                New client firm
              </a>
            </div>
          ) : (
            <Table minWidth={620} className="border-0">
              <THead>
                <Tr>
                  <Th>Client firm</Th>
                  <Th>Logins</Th>
                  <Th>Status</Th>
                  <Th align="right">Open</Th>
                </Tr>
              </THead>
              <tbody>
                {recent.map((client) => (
                  <Tr key={client.id}>
                    <Td>
                      <p className="font-medium">{client.businessName}</p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {client.ownerName} · {client.credentials.portalId}
                      </p>
                    </Td>
                    <Td mono>{clientUsers(client).length}</Td>
                    <Td>
                      <span
                        className={
                          client.isActive
                            ? 'font-mono text-[10px] uppercase tracking-[0.12em] text-primary'
                            : 'font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground'
                        }
                      >
                        {client.isActive ? 'Active' : 'Paused'}
                      </span>
                    </Td>
                    <Td align="right">
                      <Button size="sm" variant="secondary" onClick={() => openClient(client)}>
                        <LogIn className="size-3.5" />
                        Open
                      </Button>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </div>

        <div className="space-y-4">
          <div className="rounded-sm border border-border bg-card p-4">
            <h3 className="text-sm font-medium">How your access works</h3>
            <ol className="mt-3 space-y-3 text-xs leading-relaxed text-muted-foreground">
              <li className="flex gap-2.5">
                <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 font-mono text-[10px] text-primary">
                  1
                </span>
                One CloudBills sign-in covers the whole practice — no per-client approval.
              </li>
              <li className="flex gap-2.5">
                <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 font-mono text-[10px] text-primary">
                  2
                </span>
                Create up to {capacity.max.toLocaleString('en-IN')} client firms from this
                console and set each client&apos;s user ID and password.
              </li>
              <li className="flex gap-2.5">
                <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 font-mono text-[10px] text-primary">
                  3
                </span>
                Open any client book whenever you need to review, post entries or file GST
                returns.
              </li>
            </ol>
          </div>

          <div className="rounded-sm border border-border bg-card p-4">
            <div className="flex items-center gap-2">
              <Users className="size-4 text-primary" />
              <h3 className="text-sm font-medium">Practice details</h3>
            </div>
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Partner</dt>
                <dd className="font-medium">{firm.ownerName}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Mobile</dt>
                <dd className="font-mono">{firm.mobile}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Email</dt>
                <dd className="truncate">{firm.email || '—'}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Login ID</dt>
                <dd className="font-mono">{firm.loginId}</dd>
              </div>
            </dl>
          </div>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {isDemoMode()
          ? `Demo console · ${today} · Credentials are stored as digests in this browser only.`
          : `${today} · Credentials are stored as digests, and the books save to your CloudBills account.`}
      </p>

      <ActAsDialog
        client={actAs}
        source="cafirm"
        caFirmId={firm.id}
        actorName={firm.name}
        onClose={() => setActAs(null)}
      />
    </div>
  );
}
