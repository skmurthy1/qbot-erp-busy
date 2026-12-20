import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  ImagePlus,
  LifeBuoy,
  Loader2,
  Send,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { ImageLightbox, type LightboxImage } from '@/components/ui/ImageLightbox';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { useToast } from '@/components/ui/Toast';
import type { TenantClient } from '@/types/admin';
import type {
  SupportTicket,
  TicketAttachment,
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from '@/types/support';
import { cloudActive } from '@/lib/cloud';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/date';
import {
  MAX_TICKET_IMAGES,
  TICKET_IMAGE_TYPES,
  TicketImageError,
  prepareTicketImage,
  remainingTicketImageSlots,
} from '@/lib/ticketImages';
import {
  createSupportTicket,
  makeTicketMessage,
  TICKET_CATEGORY_LABEL,
  TICKET_PRIORITY_LABEL,
  TICKET_STAGES,
  TICKET_STATUS_LABEL,
  ticketAttachmentCount,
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

function ScreenshotPicker({
  inputId,
  attachments,
  slotsLeft,
  busy,
  error,
  onPick,
  onRemove,
  onView,
}: {
  inputId: string;
  attachments: TicketAttachment[];
  slotsLeft: number;
  busy: boolean;
  error: string;
  onPick: (files: File[]) => void;
  onRemove: (id: string) => void;
  onView: (attachment: TicketAttachment) => void;
}) {
  const disabled = busy || slotsLeft <= 0;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={inputId}
          type="file"
          accept={TICKET_IMAGE_TYPES.join(',')}
          multiple
          className="sr-only"
          disabled={disabled}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            if (files.length > 0) onPick(files);
          }}
        />
        <label
          htmlFor={inputId}
          aria-disabled={disabled}
          className={cn(
            'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 text-xs font-medium transition-colors hover:bg-muted',
            disabled && 'pointer-events-none opacity-50',
          )}
        >
          {busy ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <ImagePlus className="size-3.5" aria-hidden />
          )}
          {busy ? 'Preparing…' : 'Add screenshot'}
        </label>
        <span className="text-xs text-muted-foreground">
          {slotsLeft > 0
            ? `PNG, JPG, WebP or GIF · up to ${slotsLeft} · resized in this browser`
            : `${MAX_TICKET_IMAGES} of ${MAX_TICKET_IMAGES} screenshots attached`}
        </span>
      </div>
      {attachments.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label="Attached screenshots">
          {attachments.map((attachment) => (
            <li key={attachment.id} className="relative">
              <button
                type="button"
                onClick={() => onView(attachment)}
                aria-label={`View screenshot ${attachment.name}`}
                className="block overflow-hidden rounded-sm border border-border transition-colors hover:border-primary/50"
              >
                <img src={attachment.dataUrl} alt={attachment.name} className="h-16 w-24 object-cover" />
              </button>
              <button
                type="button"
                onClick={() => onRemove(attachment.id)}
                aria-label={`Remove screenshot ${attachment.name}`}
                className="absolute -right-1.5 -top-1.5 rounded-full border border-border bg-card p-0.5 text-muted-foreground shadow-sm transition-colors hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function TicketRow({ ticket, onOpen }: { ticket: SupportTicket; onOpen: () => void }) {
  const status = ticket.status;
  const shots = ticketAttachmentCount(ticket);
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
          {shots > 0 ? ` · ${shots} screenshot${shots === 1 ? '' : 's'}` : ''}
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
  const cloud = cloudActive(
    window.location.hostname,
    new URLSearchParams(window.location.search).get('cloud'),
  );

  const [view, setView] = useState<View>(() => listOrNew(initialView));
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState<TicketCategory>('billing');
  const [priority, setPriority] = useState<TicketPriority>('normal');
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState('');
  const [reply, setReply] = useState('');
  const [newImages, setNewImages] = useState<TicketAttachment[]>([]);
  const [replyImages, setReplyImages] = useState<TicketAttachment[]>([]);
  const [preparingNew, setPreparingNew] = useState(false);
  const [preparingReply, setPreparingReply] = useState(false);
  const [newImageError, setNewImageError] = useState('');
  const [replyImageError, setReplyImageError] = useState('');
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  // Bumped whenever the dialog opens or closes so a slow image resize from a closed
  // session cannot land in the next one.
  const pickToken = useRef(0);

  useEffect(() => {
    if (!open) return;
    pickToken.current += 1;
    setView(listOrNew(initialView));
    setSubject('');
    setCategory('billing');
    setPriority('normal');
    setDescription('');
    setFormError('');
    setReply('');
    setNewImages([]);
    setReplyImages([]);
    setPreparingNew(false);
    setPreparingReply(false);
    setNewImageError('');
    setReplyImageError('');
    setLightbox(null);
  }, [open, initialView]);

  useEffect(() => {
    if (open) return;
    pickToken.current += 1;
  }, [open]);

  const tickets = state.tickets
    .filter((ticket) => ticket.clientId === client.id)
    .slice()
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const openCount = tickets.filter((ticket) => ticket.status !== 'resolved').length;
  const current = view.name === 'detail' ? tickets.find((ticket) => ticket.id === view.id) : undefined;

  const openLightbox = (attachment: TicketAttachment) =>
    setLightbox({ src: attachment.dataUrl, name: attachment.name });

  const pickImages = async (target: 'new' | 'reply', files: File[]) => {
    const used = target === 'new' ? newImages.length : ticketAttachmentCount(current ?? { messages: [] }) + replyImages.length;
    const slots = remainingTicketImageSlots(used);
    const setError = target === 'new' ? setNewImageError : setReplyImageError;
    const setBusy = target === 'new' ? setPreparingNew : setPreparingReply;
    setError('');
    if (slots === 0) {
      setError(`You can attach up to ${MAX_TICKET_IMAGES} screenshots per ticket.`);
      return;
    }
    const token = pickToken.current;
    setBusy(true);
    const chosen = files.slice(0, slots);
    const ready: TicketAttachment[] = [];
    let failure = '';
    for (const file of chosen) {
      try {
        ready.push(await prepareTicketImage(file));
      } catch (error) {
        failure =
          error instanceof TicketImageError
            ? error.message
            : 'Could not read that image. Try another file.';
        break;
      }
    }
    if (pickToken.current !== token) return;
    if (ready.length > 0) {
      if (target === 'new') setNewImages((list) => [...list, ...ready].slice(0, MAX_TICKET_IMAGES));
      else setReplyImages((list) => [...list, ...ready].slice(0, MAX_TICKET_IMAGES));
    }
    setError(
      failure ||
        (files.length > chosen.length
          ? `Only ${MAX_TICKET_IMAGES} screenshots can be attached per ticket.`
          : ''),
    );
    setBusy(false);
  };

  const submitTicket = () => {
    if (preparingNew) return;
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
      attachments: newImages,
    });
    dispatch({ type: 'ticket/create', ticket });
    toast(`Ticket ${ticketReference(ticket.id)} raised`, 'success');
    setView({ name: 'detail', id: ticket.id });
    setSubject('');
    setDescription('');
    setNewImages([]);
    setNewImageError('');
  };

  const sendReply = () => {
    if (!current || preparingReply) return;
    if (!reply.trim() && replyImages.length === 0) return;
    dispatch({
      type: 'ticket/reply',
      ticketId: current.id,
      message: makeTicketMessage('client', reply, replyImages),
      status: current.status === 'resolved' ? 'open' : current.status,
    });
    setReply('');
    setReplyImages([]);
    setReplyImageError('');
    toast('Reply added to the ticket');
  };

  const footer =
    view.name === 'new' ? (
      <>
        <Button variant="secondary" onClick={() => setView({ name: 'list' })}>
          Cancel
        </Button>
        <Button onClick={submitTicket} disabled={preparingNew}>
          Raise ticket
        </Button>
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
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title={view.name === 'new' ? 'Raise a support ticket' : view.name === 'detail' ? 'Ticket detail' : 'Support tickets'}
        description={
          view.name === 'new'
            ? 'Billing, GST compliance or technical issues. Add a screenshot so support can see what went wrong.'
            : view.name === 'detail'
              ? 'Follow the status and reply without leaving the workspace.'
              : `${openCount} open · ${tickets.length} total · ${cloud ? 'CloudBills support desk' : 'demo support desk'}`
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
            <ScreenshotPicker
              inputId="ticket-screenshots"
              attachments={newImages}
              slotsLeft={remainingTicketImageSlots(newImages.length)}
              busy={preparingNew}
              error={newImageError}
              onPick={(files) => void pickImages('new', files)}
              onRemove={(id) => setNewImages((list) => list.filter((item) => item.id !== id))}
              onView={openLightbox}
            />
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              {cloud
                ? 'CloudBills support desk · ticket and screenshots are saved to your account'
                : 'Demo desk · acknowledgement is generated locally · no message is sent'}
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
                    {message.body ? (
                      <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{message.body}</p>
                    ) : null}
                    {message.attachments && message.attachments.length > 0 ? (
                      <ul className="mt-2 flex flex-wrap gap-2" aria-label="Screenshots">
                        {message.attachments.map((attachment) => (
                          <li key={attachment.id}>
                            <button
                              type="button"
                              onClick={() => openLightbox(attachment)}
                              aria-label={`View screenshot ${attachment.name}`}
                              className="block overflow-hidden rounded-sm border border-border transition-colors hover:border-primary/50"
                            >
                              <img
                                src={attachment.dataUrl}
                                alt={attachment.name}
                                className="max-h-32 w-auto"
                              />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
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
                    placeholder="Add the supplier GSTIN or any detail that helps…"
                  />
                </Field>
                <ScreenshotPicker
                  inputId="ticket-reply-screenshots"
                  attachments={replyImages}
                  slotsLeft={remainingTicketImageSlots(ticketAttachmentCount(current) + replyImages.length)}
                  busy={preparingReply}
                  error={replyImageError}
                  onPick={(files) => void pickImages('reply', files)}
                  onRemove={(id) => setReplyImages((list) => list.filter((item) => item.id !== id))}
                  onView={openLightbox}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    size="sm"
                    onClick={sendReply}
                    disabled={(!reply.trim() && replyImages.length === 0) || preparingReply}
                  >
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
      <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />
    </>
  );
}
