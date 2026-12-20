import { describe, expect, it } from 'vitest';
import type { TicketAttachment } from '@/types/support';
import {
  createSupportTicket,
  makeTicketMessage,
  ticketAttachmentCount,
  ticketReference,
  ticketStageIndex,
} from './tickets';

const shot: TicketAttachment = {
  id: 'att_1',
  name: 'invoice.jpg',
  mime: 'image/jpeg',
  dataUrl: 'data:image/jpeg;base64,AAAA',
};

describe('createSupportTicket', () => {
  it('opens a ticket with the client message and a support acknowledgement', () => {
    const ticket = createSupportTicket({
      clientId: 'cl-1',
      subject: 'GST rate on shirts',
      category: 'gst',
      priority: 'high',
      description: 'Should a 5% shirt line use CGST 2.5% and SGST 2.5%?',
    });
    expect(ticket.status).toBe('open');
    expect(ticket.messages).toHaveLength(2);
    expect(ticket.messages[0].author).toBe('client');
    expect(ticket.messages[1].author).toBe('support');
    expect(ticket.messages[1].body).toContain(ticketReference(ticket.id));
    expect(ticket.messages[1].body).toContain('gst compliance');
  });

  it('trims the subject and description', () => {
    const ticket = createSupportTicket({
      clientId: 'cl-1',
      subject: '  Billing  ',
      category: 'billing',
      priority: 'normal',
      description: '  Invoice download failed.  ',
    });
    expect(ticket.subject).toBe('Billing');
    expect(ticket.messages[0].body).toBe('Invoice download failed.');
  });
});

describe('ticket screenshots', () => {
  it('keeps screenshots on the opening client message only', () => {
    const ticket = createSupportTicket({
      clientId: 'cl-1',
      subject: 'Total looks wrong',
      category: 'billing',
      priority: 'normal',
      description: 'The July invoice total is off by a hundred rupees.',
      attachments: [shot],
    });
    expect(ticket.messages[0].attachments).toEqual([shot]);
    expect(ticket.messages[1].attachments).toBeUndefined();
  });

  it('omits the attachments field when a message carries none', () => {
    const message = makeTicketMessage('client', 'No image here');
    expect('attachments' in message).toBe(false);
  });

  it('attaches screenshots added with a reply', () => {
    const message = makeTicketMessage('client', 'See the supplier bill', [shot]);
    expect(message.attachments).toEqual([shot]);
  });

  it('counts screenshots across every message of a ticket', () => {
    const ticket = createSupportTicket({
      clientId: 'cl-1',
      subject: 'Total looks wrong',
      category: 'billing',
      priority: 'normal',
      description: 'The July invoice total is off by a hundred rupees.',
      attachments: [shot],
    });
    ticket.messages.push(makeTicketMessage('client', 'One more', [shot, { ...shot, id: 'att_2' }]));
    expect(ticketAttachmentCount(ticket)).toBe(3);
    expect(
      ticketAttachmentCount(
        createSupportTicket({
          clientId: 'cl-1',
          subject: 'No image',
          category: 'other',
          priority: 'normal',
          description: 'Nothing to show for this one.',
        }),
      ),
    ).toBe(0);
  });
});

describe('ticket helpers', () => {
  it('formats a stable reference', () => {
    expect(ticketReference('tkt_ab12cd34')).toBe('TKT-12CD34');
  });

  it('maps status to tracker position', () => {
    expect(ticketStageIndex('open')).toBe(0);
    expect(ticketStageIndex('in_progress')).toBe(1);
    expect(ticketStageIndex('resolved')).toBe(2);
  });
});
