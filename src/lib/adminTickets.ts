import type { TenantClient } from '@/types/admin';
import type {
  SupportTicket,
  TicketAttachment,
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from '@/types/support';
import { TICKET_CATEGORY_LABEL, TICKET_STATUS_LABEL, ticketReference } from './tickets';

/** One ticket as the super-admin console reads it — shaped by the server from every workspace. */
export interface AdminTicket {
  id: string;
  clientId: string;
  account: string;
  businessName: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
  messages: SupportTicket['messages'];
}

export type AdminTicketFilter = 'all' | TicketStatus;

export function ticketScreenshots(ticket: Pick<AdminTicket, 'messages'>): TicketAttachment[] {
  return ticket.messages.flatMap((message) => message.attachments ?? []);
}

export function adminTicketCounts(tickets: AdminTicket[]): Record<AdminTicketFilter, number> {
  const counts: Record<AdminTicketFilter, number> = {
    all: tickets.length,
    open: 0,
    in_progress: 0,
    resolved: 0,
  };
  for (const ticket of tickets) counts[ticket.status] += 1;
  return counts;
}

export function filterAdminTickets(
  tickets: AdminTicket[],
  query: string,
  status: AdminTicketFilter,
): AdminTicket[] {
  const needle = query.trim().toLowerCase();
  return tickets.filter((ticket) => {
    if (status !== 'all' && ticket.status !== status) return false;
    if (!needle) return true;
    const haystack = [
      ticket.subject,
      ticket.id,
      ticketReference(ticket.id),
      ticket.account,
      ticket.businessName,
      TICKET_CATEGORY_LABEL[ticket.category],
      TICKET_STATUS_LABEL[ticket.status],
      ...ticket.messages.map((message) => message.body),
    ]
      .join('\n')
      .toLowerCase();
    return haystack.includes(needle);
  });
}

/** The local/demo console has no server aggregate: it shows this workspace's own tickets. */
export function localAdminTickets(input: {
  clients: Pick<TenantClient, 'id' | 'businessName'>[];
  tickets: SupportTicket[];
}): AdminTicket[] {
  const names = new Map(input.clients.map((client) => [client.id, client.businessName]));
  return input.tickets
    .map((ticket) => ({
      id: ticket.id,
      clientId: ticket.clientId,
      account: 'This workspace',
      businessName: names.get(ticket.clientId) ?? 'Unknown company',
      subject: ticket.subject,
      category: ticket.category,
      priority: ticket.priority,
      status: ticket.status,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      messages: ticket.messages,
    }))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}
