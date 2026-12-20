import { describe, expect, it } from 'vitest';
import type { SupportTicket } from '@/types/support';
import {
  adminTicketCounts,
  filterAdminTickets,
  localAdminTickets,
  ticketScreenshots,
  type AdminTicket,
} from './adminTickets';

function adminTicket(over: Partial<AdminTicket> = {}): AdminTicket {
  return {
    id: 'tkt_abc12345',
    clientId: 'cl_1',
    account: 'client@cloudbills.in',
    businessName: 'Acme Traders',
    subject: 'Invoice total looks wrong for July',
    category: 'billing',
    priority: 'normal',
    status: 'open',
    createdAt: '2026-12-20T09:00:00.000Z',
    updatedAt: '2026-12-20T09:00:00.000Z',
    messages: [
      {
        id: 'msg_1',
        author: 'client',
        body: 'The IGST line shows up for a Maharashtra buyer.',
        createdAt: '2026-12-20T09:00:00.000Z',
        attachments: [
          {
            id: 'att_1',
            name: 'july-invoice.jpg',
            mime: 'image/jpeg',
            dataUrl: 'data:image/jpeg;base64,AAAA',
          },
        ],
      },
    ],
    ...over,
  };
}

const tickets: AdminTicket[] = [
  adminTicket(),
  adminTicket({
    id: 'tkt_def67890',
    account: 'superadmin@cloudbills.in',
    businessName: 'CloudBills Demo',
    subject: 'Purchase voucher will not open',
    category: 'technical',
    status: 'in_progress',
    updatedAt: '2026-12-20T11:00:00.000Z',
    messages: [
      {
        id: 'msg_2',
        author: 'client',
        body: 'The purchase voucher opens to a blank screen.',
        createdAt: '2026-12-20T11:00:00.000Z',
      },
    ],
  }),
  adminTicket({
    id: 'tkt_9999aaaa',
    account: 'kavyashree9886@gmail.com',
    businessName: 'dolphin',
    subject: 'invoice',
    category: 'other',
    status: 'resolved',
    updatedAt: '2026-12-19T11:00:00.000Z',
    messages: [],
  }),
];

describe('admin ticket list', () => {
  it('counts tickets per status', () => {
    expect(adminTicketCounts(tickets)).toEqual({ all: 3, open: 1, in_progress: 1, resolved: 1 });
  });

  it('filters by status', () => {
    expect(filterAdminTickets(tickets, '', 'open').map((t) => t.id)).toEqual(['tkt_abc12345']);
    expect(filterAdminTickets(tickets, '', 'resolved').map((t) => t.id)).toEqual(['tkt_9999aaaa']);
    expect(filterAdminTickets(tickets, '', 'all')).toHaveLength(3);
  });

  it('searches subject, account, business name, reference and message text', () => {
    expect(filterAdminTickets(tickets, 'purchase voucher', 'all').map((t) => t.id)).toEqual([
      'tkt_def67890',
    ]);
    expect(filterAdminTickets(tickets, 'KAVYASHREE', 'all').map((t) => t.id)).toEqual([
      'tkt_9999aaaa',
    ]);
    expect(filterAdminTickets(tickets, 'acme', 'all').map((t) => t.id)).toEqual(['tkt_abc12345']);
    expect(filterAdminTickets(tickets, 'TKT-99AAAA', 'all').map((t) => t.id)).toEqual(['tkt_9999aaaa']);
    expect(filterAdminTickets(tickets, 'maharashtra', 'all').map((t) => t.id)).toEqual([
      'tkt_abc12345',
    ]);
  });

  it('combines search and status and tolerates blank queries', () => {
    expect(filterAdminTickets(tickets, '   ', 'all')).toHaveLength(3);
    expect(filterAdminTickets(tickets, 'invoice', 'open').map((t) => t.id)).toEqual(['tkt_abc12345']);
    expect(filterAdminTickets(tickets, 'nothing matches this', 'all')).toEqual([]);
  });

  it('flattens every screenshot attached to a thread', () => {
    expect(ticketScreenshots(tickets[0]).map((shot) => shot.name)).toEqual(['july-invoice.jpg']);
    expect(ticketScreenshots(tickets[2])).toEqual([]);
  });
});

describe('localAdminTickets', () => {
  it('lists the workspace tickets with company names, newest first', () => {
    const ticket = (
      id: string,
      clientId: string,
      updatedAt: string,
      withShot: boolean,
    ): SupportTicket => ({
      id,
      clientId,
      subject: `Subject ${id}`,
      category: 'billing',
      priority: 'normal',
      status: 'open',
      createdAt: updatedAt,
      updatedAt,
      messages: [
        {
          id: 'msg_1',
          author: 'client',
          body: 'Something broke.',
          createdAt: updatedAt,
          ...(withShot
            ? {
                attachments: [
                  {
                    id: 'att_1',
                    name: 'shot.jpg',
                    mime: 'image/jpeg',
                    dataUrl: 'data:image/jpeg;base64,AAAA',
                  },
                ],
              }
            : {}),
        },
      ],
    });
    const rows = localAdminTickets({
      clients: [
        { id: 'cl_1', businessName: 'Acme Traders' },
        { id: 'cl_2', businessName: 'Dolphin Foods' },
      ],
      tickets: [
        ticket('tkt_old111', 'cl_1', '2026-12-18T09:00:00.000Z', false),
        ticket('tkt_new222', 'cl_2', '2026-12-20T09:00:00.000Z', true),
      ],
    });
    expect(rows.map((row) => row.id)).toEqual(['tkt_new222', 'tkt_old111']);
    expect(rows[0]).toMatchObject({ account: 'This workspace', businessName: 'Dolphin Foods' });
    expect(rows[0].messages[0].attachments?.[0].name).toBe('shot.jpg');
    expect(rows[1]).toMatchObject({ account: 'This workspace', businessName: 'Acme Traders' });
  });
});
