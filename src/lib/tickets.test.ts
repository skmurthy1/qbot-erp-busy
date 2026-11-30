import { describe, expect, it } from 'vitest';
import { createSupportTicket, ticketReference, ticketStageIndex } from './tickets';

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
