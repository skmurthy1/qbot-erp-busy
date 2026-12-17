import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  LifeBuoy,
  Send,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { useToast } from '@/components/ui/Toast';
import type { TenantClient } from '@/types/admin';
import type { SupportTicket, TicketCategory, TicketPriority, TicketStatus } from '@/types/support';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/date';
import {
  createSupportTicket,
  makeTicketMessage,
  TICKET_CATEGORY_LABEL,
  TICKET_PRIORITY_LABEL,
  TICKET_STAGES,
  TICKET_STATUS_LABEL,
  ticketReference,
  ticketStageIndex,
} from '@/lib/tickets';
import { useAppDispatch, useAppState } from '@/state/AppStateProvider';

type View = { name: 'list' } | { name: 'new' } | { name: 'detail'; id: string };

function listOrNew(view: 'list' | 'new'): View {
  return view === 'new' ? { name: 'new' } : { name: 'list' };
}

function TicketTracker({ status }: { status: TicketStatus }) {
  const current = ticketStageIndex(status);
  return (
    <ol className="grid grid-cols-3 gap-1" aria-label={`Ticket status: ${TICKET_STATUS_LABEL[status]}`}>
      {TICKET_STAGES.map((stage, index) => {
        const reached = index <= current;
        const active = index === current;
        return (
          <li key={stage.id} className="min-w-0">
            <div className="flex items-center gap-1">
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  active
                    ? 'bg-primary'
                    : reached
                      ? 'bg-brand-green'
                      : 'bg-border',
                )}
              />
              <span
                className={cn(
                  'h-px flex-1',
                  index === TICKET_STAGES.length - 1
                    ? 'bg-transparent'
                    : reached
                      ? 'bg-brand-green/50'
                      : 'bg-border',
                )}
              />
            </div>
            <p
              className={cn(
                'mt-1.5 truncate font-mono text-[9px] uppercase tracking-[0.12em]',
                active ? 'text-primary' : reached ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {stage.label}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function TicketRow({ ticket, onOpen }: { ticket: SupportTicket; onOpen: () => void }) {
  const status = ticket.status;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full rounded-sm border border-border bg-card px-3.5 py-3 text-left transition-colors hover:border-primary/40 hover:bg-muted/30"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{ticket.subject}</p>
          <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
            {ticketReference(ticket.id)} · {TICKET_CATEGORY_LABEL[ticket.category]} ·{' '}
            {TICKET_PRIORITY_LABEL[ticket.priority]}
          </p>
        </div>
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs">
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
        <span className="font-mono text-[9px] tabular-nums text-muted-foreground">
          Updated {formatDateTime(ticket.updatedAt)} · {ticket.messages.length} message
          {ticket.messages.length === 1 ? '' : 's'}
        </span>
      </div>
    </button>
  );
}

export function SupportTicketDialog({
  client,
  open,
  onClose,
  initialView = 'list',
}: {
  client: TenantClient;
  open: boolean;
  onClose: () => void;
  initialView?: 'list' | 'new';
}) {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { toast } = useToast();

  const [view, setView] = useState<View>(() => listOrNew(initialView));
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState<TicketCategory>('billing');
  const [priority, setPriority] = useState<TicketPriority>('normal');
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState('');
  const [reply, setReply] = useState('');

  useEffect(() => {
    if (!open) return;
    setView(listOrNew(initialView));
    setSubject('');
    setCategory('billing');
    setPriority('normal');
    setDescription('');
    setFormError('');
    setReply('');
  }, [open, initialView]);

  const tickets = state.tickets
    .filter((ticket) => ticket.clientId === client.id)
    .slice()
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const openCount = tickets.filter((ticket) => ticket.status !== 'resolved').length;
  const current = view.name === 'detail' ? tickets.find((ticket) => ticket.id === view.id) : undefined;

  const submitTicket = () => {
    setFormError('');
    if (!subject.trim()) {
      setFormError('Add a short subject so support can route the ticket.');
      return;
    }
    if (description.trim().length < 12) {
      setFormError('Describe the issue in at least a sentence.');
      return;
    }
    const ticket = createSupportTicket({
      clientId: client.id,
      subject,
      category,
      priority,
      description,
    });
    dispatch({ type: 'ticket/create', ticket });
    toast(`Ticket ${ticketReference(ticket.id)} raised`, 'success');
    setView({ name: 'detail', id: ticket.id });
    setSubject('');
    setDescription('');
  };

  const sendReply = () => {
    if (!current || !reply.trim()) return;
    dispatch({
      type: 'ticket/reply',
      ticketId: current.id,
      message: makeTicketMessage('client', reply),
      status: current.status === 'resolved' ? 'open' : current.status,
    });
    setReply('');
    toast('Reply added to the ticket');
  };

  const footer =
    view.name === 'new' ? (
      <>
        <Button variant="secondary" onClick={() => setView({ name: 'list' })}>
          Cancel
        </Button>
        <Button onClick={submitTicket}>Raise ticket</Button>
      </>
    ) : view.name === 'detail' ? (
      <>
        <Button variant="secondary" onClick={() => setView({ name: 'list' })}>
          Back to tickets
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </>
    ) : (
      <>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
        <Button onClick={() => setView({ name: 'new' })}>New ticket</Button>
      </>
    );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={view.name === 'new' ? 'Raise a support ticket' : view.name === 'detail' ? 'Ticket detail' : 'Support tickets'}
      description={
        view.name === 'new'
          ? 'Billing, GST compliance or technical issues. Replies land in this tracker.'
          : view.name === 'detail'
            ? 'Follow the status and reply without leaving the workspace.'
            : `${openCount} open · ${tickets.length} total · demo support desk`
      }
      size="lg"
      footer={footer}
    >
      {view.name === 'list' ? (
        <div className="space-y-3">
          {tickets.length === 0 ? (
            <div className="rounded-sm border border-dashed border-border px-4 py-8 text-center">
              <LifeBuoy className="mx-auto size-5 text-muted-foreground" aria-hidden />
              <p className="mt-2 font-serif text-base">No tickets yet</p>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                Raise a query about an invoice, a GST rate or a screen that will not behave.
                You will get a reference number immediately.
              </p>
            </div>
          ) : (
            tickets.map((ticket) => (
              <TicketRow
                key={ticket.id}
                ticket={ticket}
                onOpen={() => setView({ name: 'detail', id: ticket.id })}
              />
            ))
          )}
        </div>
      ) : null}

      {view.name === 'new' ? (
        <div className="space-y-3">
          <Field label="Subject" htmlFor="ticket-subject" error={formError && !subject.trim() ? formError : undefined}>
            <Input
              id="ticket-subject"
              value={subject}
              onChange={(event) => {
                setSubject(event.target.value);
                setFormError('');
              }}
              placeholder="Invoice total looks wrong for July"
              data-autofocus
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Category" htmlFor="ticket-category">
              <Select
                id="ticket-category"
                value={category}
                onChange={(event) => setCategory(event.target.value as TicketCategory)}
              >
                {(Object.keys(TICKET_CATEGORY_LABEL) as TicketCategory[]).map((key) => (
                  <option key={key} value={key}>
                    {TICKET_CATEGORY_LABEL[key]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Priority" htmlFor="ticket-priority">
              <Select
                id="ticket-priority"
                value={priority}
                onChange={(event) => setPriority(event.target.value as TicketPriority)}
              >
                <option value="normal">Normal</option>
                <option value="high">High · blocks work</option>
              </Select>
            </Field>
          </div>
          <Field
            label="What happened?"
            htmlFor="ticket-description"
            hint="Include voucher or invoice numbers where you can."
            error={formError && subject.trim() ? formError : undefined}
          >
            <textarea
              id="ticket-description"
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                setFormError('');
              }}
              rows={5}
              className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground transition-colors placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none"
              placeholder="When I open My Subscription, the July invoice shows IGST even though the buyer is in Maharashtra…"
            />
          </Field>
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Demo desk · acknowledgement is generated locally · no message is sent
          </p>
        </div>
      ) : null}

      {view.name === 'detail' && current ? (
        <div className="space-y-4">
          <div>
            <button
              type="button"
              onClick={() => setView({ name: 'list' })}
              className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="size-3.5" />
              All tickets
            </button>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="font-serif text-lg leading-tight">{current.subject}</h3>
                <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                  {ticketReference(current.id)} · {TICKET_CATEGORY_LABEL[current.category]} ·{' '}
                  {TICKET_PRIORITY_LABEL[current.priority]}
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                <CircleDot className="size-3" aria-hidden />
                {TICKET_STATUS_LABEL[current.status]}
              </span>
            </div>
          </div>

          <div className="rounded-sm border border-border bg-muted/30 px-3.5 py-3">
            <TicketTracker status={current.status} />
          </div>

          <ul className="space-y-2.5">
            {current.messages.map((message) => {
              const support = message.author === 'support';
              return (
                <li
                  key={message.id}
                  className={cn(
                    'rounded-sm border px-3.5 py-2.5',
                    support
                      ? 'border-primary/25 bg-primary/[0.04]'
                      : 'border-border bg-card',
                  )}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">
                      {support ? 'CloudBills support' : 'You'}
                    </p>
                    <p className="font-mono text-[9px] tabular-nums text-muted-foreground">
                      {formatDateTime(message.createdAt)}
                    </p>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{message.body}</p>
                </li>
              );
            })}
          </ul>

          {current.status !== 'resolved' ? (
            <div className="space-y-2">
              <Field label="Reply" htmlFor="ticket-reply">
                <textarea
                  id="ticket-reply"
                  value={reply}
                  onChange={(event) => setReply(event.target.value)}
                  rows={3}
                  className="w-full rounded-sm border border-border bg-card px-3 py-2 text-sm text-foreground transition-colors placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none"
                  placeholder="Add the supplier GSTIN or a screenshot reference…"
                />
              </Field>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button size="sm" onClick={sendReply} disabled={!reply.trim()}>
                  <Send className="size-3.5" />
                  Send reply
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    dispatch({
                      type: 'ticket/status',
                      ticketId: current.id,
                      status: 'resolved',
                      now: new Date().toISOString(),
                    });
                    toast('Ticket marked resolved', 'success');
                  }}
                >
                  <CheckCircle2 className="size-3.5" />
                  Mark resolved
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-brand-green/30 bg-brand-green/[0.06] px-3.5 py-3">
              <p className="flex items-center gap-2 text-xs">
                <CheckCircle2 className="size-4 text-brand-green" aria-hidden />
                Resolved. Reply to reopen it with the tracker.
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  dispatch({
                    type: 'ticket/status',
                    ticketId: current.id,
                    status: 'open',
                    now: new Date().toISOString(),
                  });
                  toast('Ticket reopened');
                }}
              >
                Reopen
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}
