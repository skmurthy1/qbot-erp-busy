import type {
  SupportTicket,
  TicketAttachment,
  TicketCategory,
  TicketMessage,
  TicketPriority,
  TicketStatus,
} from '@/types/support';
import { nowISO } from './date';
import { uid } from './id';

export const TICKET_STAGES: { id: TicketStatus; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'resolved', label: 'Resolved' },
];

export const TICKET_CATEGORY_LABEL: Record<TicketCategory, string> = {
  billing: 'Billing',
  gst: 'GST compliance',
  technical: 'Technical',
  other: 'Other',
};

export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
};

export const TICKET_PRIORITY_LABEL: Record<TicketPriority, string> = {
  normal: 'Normal',
  high: 'High',
};

export function ticketStageIndex(status: TicketStatus): number {
  return TICKET_STAGES.findIndex((stage) => stage.id === status);
}

export function ticketReference(id: string): string {
  return `TKT-${id.replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase()}`;
}

export function makeTicketMessage(
  author: TicketMessage['author'],
  body: string,
  attachments: TicketAttachment[] = [],
): TicketMessage {
  return {
    id: uid('msg'),
    author,
    body: body.trim(),
    createdAt: nowISO(),
    ...(attachments.length ? { attachments: attachments.slice() } : {}),
  };
}

/** How many screenshots a ticket carries across its whole thread. */
export function ticketAttachmentCount(ticket: Pick<SupportTicket, 'messages'>): number {
  return ticket.messages.reduce((total, message) => total + (message.attachments?.length ?? 0), 0);
}

export function createSupportTicket(args: {
  clientId: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  description: string;
  attachments?: TicketAttachment[];
}): SupportTicket {
  const createdAt = nowISO();
  const id = uid('tkt');
  return {
    id,
    clientId: args.clientId,
    subject: args.subject.trim(),
    category: args.category,
    priority: args.priority,
    status: 'open',
    createdAt,
    updatedAt: createdAt,
    messages: [
      makeTicketMessage('client', args.description, args.attachments ?? []),
      makeTicketMessage(
        'support',
        `Namaste, your ${TICKET_CATEGORY_LABEL[args.category].toLowerCase()} ticket is in the queue. A CloudBills specialist will reply within one business day. Your reference is ${ticketReference(id)}.`,
      ),
    ],
  };
}
