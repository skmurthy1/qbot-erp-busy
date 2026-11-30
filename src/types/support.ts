import type { ISODateTime } from './admin';

export type TicketCategory = 'billing' | 'gst' | 'technical' | 'other';
export type TicketStatus = 'open' | 'in_progress' | 'resolved';
export type TicketPriority = 'normal' | 'high';
export type TicketAuthor = 'client' | 'support';

export interface TicketMessage {
  id: string;
  author: TicketAuthor;
  body: string;
  createdAt: ISODateTime;
}

export interface SupportTicket {
  id: string;
  clientId: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  messages: TicketMessage[];
}
