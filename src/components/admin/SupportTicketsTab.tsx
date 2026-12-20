import { Building2, LifeBuoy, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ImageLightbox, type LightboxImage } from '@/components/ui/ImageLightbox';
import { Input } from '@/components/ui/Input';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { TicketAttachment, TicketStatus } from '@/types/support';
import {
  adminTicketCounts,
  filterAdminTickets,
  localAdminTickets,
  ticketScreenshots,
  type AdminTicket,
  type AdminTicketFilter,
} from '@/lib/adminTickets';
import { cloudMessage } from '@/lib/cloud';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/date';
import {
  TICKET_CATEGORY_LABEL,
  TICKET_PRIORITY_LABEL,
  TICKET_STATUS_LABEL,
  ticketReference,
} from '@/lib/tickets';
import { cloudAdminTickets } from '@/services/cloud';
import { useAppState } from '@/state/AppStateProvider';

function StatusPill({ status }: { status: TicketStatus }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
      <span
        className={cn(
          'size-1.5 rounded-full',
          status === 'resolved'
            ? 'bg-brand-green'
            : status === 'in_progress'
              ? 'bg-brand-amber'
              : 'bg-primary',
        )}
      />
      {TICKET_STATUS_LABEL[status]}
    </span>
  );
}

function AdminTicketRow({
  ticket,
  selected,
  onSelect,
  onView,
}: {
  ticket: AdminTicket;
  selected: boolean;
  onSelect: () => void;
  onView: (attachment: TicketAttachment) => void;
}) {
  const shots = ticketScreenshots(ticket);
  return (
    <div
      className={cn(
        'rounded-sm border bg-card transition-colors',
        selected ? 'border-primary/60 ring-1 ring-primary/20' : 'border-border hover:border-primary/40',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="w-full px-3.5 py-3 text-left"
      >
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 truncate text-sm font-medium">{ticket.subject}</p>
          <StatusPill status={ticket.status} />
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Building2 className="size-3" aria-hidden />
            {ticket.businessName || 'Unknown company'}
          </span>
          <span aria-hidden>·</span>
          <span className="truncate">{ticket.account}</span>
        </p>
        <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
          {ticketReference(ticket.id)} · {TICKET_CATEGORY_LABEL[ticket.category]} ·{' '}
          {TICKET_PRIORITY_LABEL[ticket.priority]}
        </p>
        <p className="mt-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[9px] tabular-nums text-muted-foreground">
          <span>Updated {formatDateTime(ticket.updatedAt)}</span>
          <span>
            {ticket.messages.length} message{ticket.messages.length === 1 ? '' : 's'} · {shots.length}{' '}
            screenshot{shots.length === 1 ? '' : 's'}
          </span>
        </p>
      </button>
      {shots.length > 0 ? (
        <div className="flex flex-wrap gap-2 border-t border-border px-3.5 py-2.5">
          {shots.map((shot) => (
            <button
              key={shot.id}
              type="button"
              title={shot.name}
              onClick={() => onView(shot)}
              aria-label={`View screenshot ${shot.name}`}
              className="block overflow-hidden rounded-sm border border-border transition-colors hover:border-primary/50"
            >
              <img src={shot.dataUrl} alt={shot.name} className="h-14 w-20 object-cover" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function AdminTicketDetail({
  ticket,
  onView,
}: {
  ticket: AdminTicket;
  onView: (attachment: TicketAttachment) => void;
}) {
  return (
    <article className="rounded-sm border border-border bg-card">
      <header className="border-b border-border px-4 py-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="font-serif text-xl leading-tight">{ticket.subject}</h2>
          <StatusPill status={ticket.status} />
        </div>
        <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
          {ticketReference(ticket.id)} · {TICKET_CATEGORY_LABEL[ticket.category]} ·{' '}
          {TICKET_PRIORITY_LABEL[ticket.priority]}
        </p>
        <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
          <div className="flex min-w-0 gap-2">
            <dt className="shrink-0 text-muted-foreground">Account</dt>
            <dd className="min-w-0 truncate font-medium">{ticket.account}</dd>
          </div>
          <div className="flex min-w-0 gap-2">
            <dt className="shrink-0 text-muted-foreground">Company</dt>
            <dd className="min-w-0 truncate font-medium">{ticket.businessName || 'Unknown company'}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-muted-foreground">Raised</dt>
            <dd className="tabular-nums">{formatDateTime(ticket.createdAt)}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-muted-foreground">Updated</dt>
            <dd className="tabular-nums">{formatDateTime(ticket.updatedAt)}</dd>
          </div>
        </dl>
      </header>
      <div className="px-4 py-3.5">
        {ticket.messages.length === 0 ? (
          <p className="text-xs text-muted-foreground">No messages on this ticket.</p>
        ) : (
          <ol className="space-y-2.5">
            {ticket.messages.map((message) => {
              const support = message.author === 'support';
              return (
                <li
                  key={message.id}
                  className={cn(
                    'rounded-sm border px-3.5 py-2.5',
                    support ? 'border-primary/25 bg-primary/[0.04]' : 'border-border bg-muted/20',
                  )}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                      {support
                        ? 'CloudBills support'
                        : `${ticket.businessName || ticket.account} · client`}
                    </p>
                    <p className="font-mono text-[9px] tabular-nums text-muted-foreground">
                      {formatDateTime(message.createdAt)}
                    </p>
                  </div>
                  {message.body ? (
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{message.body}</p>
                  ) : null}
                  {message.attachments && message.attachments.length > 0 ? (
                    <ul className="mt-2 flex flex-wrap gap-2" aria-label="Screenshots">
                      {message.attachments.map((attachment) => (
                        <li key={attachment.id}>
                          <button
                            type="button"
                            title={attachment.name}
                            onClick={() => onView(attachment)}
                            aria-label={`View screenshot ${attachment.name}`}
                            className="block overflow-hidden rounded-sm border border-border transition-colors hover:border-primary/50"
                          >
                            <img
                              src={attachment.dataUrl}
                              alt={attachment.name}
                              className="max-h-48 w-auto"
                            />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </article>
  );
}

export function SupportTicketsTab({ cloud }: { cloud: boolean }) {
  const state = useAppState();
  const [remote, setRemote] = useState<AdminTicket[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<AdminTicketFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);

  // Below lg the detail panel sits under the list, so opening a row scrolls it into view.
  const selectTicket = (id: string) => {
    setSelectedId(id);
    if (window.matchMedia('(max-width: 1023px)').matches) {
      window.requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const result = await cloudAdminTickets();
    setLoading(false);
    if (result.ok && result.data) {
      setRemote(result.data.tickets);
      return;
    }
    if (result.status === 401 || result.error === 'login_required') {
      setError('Sign in to your CloudBills account, then refresh this page.');
      return;
    }
    if (result.status === 403 || result.error === 'not_allowed') {
      setError(
        'This account is not on the super-admin list. Add its email to NEXORA_SUPER_ADMIN_ACCOUNTS on the server.',
      );
      return;
    }
    setError(cloudMessage(result.error));
  }, []);

  useEffect(() => {
    if (cloud) void load();
  }, [cloud, load]);

  const local = useMemo(
    () => (cloud ? [] : localAdminTickets({ clients: state.clients, tickets: state.tickets })),
    [cloud, state.clients, state.tickets],
  );
  const tickets = cloud ? (remote ?? []) : local;
  const filtered = useMemo(() => filterAdminTickets(tickets, query, status), [tickets, query, status]);
  const counts = useMemo(() => adminTicketCounts(tickets), [tickets]);
  const selected = filtered.find((ticket) => ticket.id === selectedId) ?? filtered[0] ?? null;

  const filterItems = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'open', label: 'Open', count: counts.open },
    { id: 'in_progress', label: 'In progress', count: counts.in_progress },
    { id: 'resolved', label: 'Resolved', count: counts.resolved },
  ];

  const openLightbox = (attachment: TicketAttachment) =>
    setLightbox({ src: attachment.dataUrl, name: attachment.name });

  return (
    <section aria-label="Support tickets">
      {!cloud ? (
        <p className="mb-4 rounded-sm border border-border bg-muted/40 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
          Local demo data · tickets saved in this browser workspace only. On cloudbills.in this
          screen lists tickets raised by every account.
        </p>
      ) : null}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search subject, account, reference…"
            aria-label="Search tickets"
            className="pl-9"
          />
        </div>
        <SegmentedControl
          items={filterItems}
          value={status}
          onChange={(id) => setStatus(id as AdminTicketFilter)}
          ariaLabel="Filter tickets by status"
        />
        {cloud ? (
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
            Refresh
          </Button>
        ) : null}
      </div>

      {cloud && error ? (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-brand-red/30 bg-brand-red/[0.06] px-3.5 py-3 text-sm"
        >
          <span>{error}</span>
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
            Retry
          </Button>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        <div className="space-y-2">
          {cloud && loading && remote === null ? (
            <div className="rounded-sm border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
              Loading tickets from every account…
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-sm border border-dashed border-border px-4 py-8 text-center">
              <LifeBuoy className="mx-auto size-5 text-muted-foreground" aria-hidden />
              <p className="mt-2 font-serif text-base">
                {tickets.length === 0 ? 'No tickets raised yet' : 'No tickets match'}
              </p>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                {tickets.length === 0
                  ? 'When a client raises a ticket in their workspace, it appears here with any screenshots attached.'
                  : 'Try a different search or status.'}
              </p>
            </div>
          ) : (
            filtered.map((ticket) => (
              <AdminTicketRow
                key={ticket.id}
                ticket={ticket}
                selected={selected?.id === ticket.id}
                onSelect={() => selectTicket(ticket.id)}
                onView={openLightbox}
              />
            ))
          )}
        </div>
        <div ref={detailRef} className="scroll-mt-24">
          {selected ? <AdminTicketDetail ticket={selected} onView={openLightbox} /> : null}
        </div>
      </div>

      <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />
    </section>
  );
}
