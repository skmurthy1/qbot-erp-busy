import { describe, expect, it } from 'vitest';
import { documentMessage, mailtoLink } from './delivery';

/**
 * P-218 — the two delivery buttons say one thing.
 *
 * The e-mail path leaves through the operator's own mail client, so the only thing this module
 * can get wrong is the message and the link it hands over. Both are pinned here.
 */

const bill = {
  from: 'Nexora Textiles Pvt Ltd',
  label: 'Sales invoice',
  number: 'SAL/2026-27/0001',
  date: '2026-11-25',
  amount: '₹1,18,000',
  party: 'Coastal Exports LLC',
};

describe('the document message', () => {
  it('names the type, number, date, amount and party in one sentence', () => {
    expect(documentMessage(bill)).toBe(
      'Nexora Textiles Pvt Ltd: Sales invoice SAL/2026-27/0001 dated 2026-11-25 for ₹1,18,000 — Coastal Exports LLC.',
    );
  });
});

describe('the mail link', () => {
  it('carries the subject and body, encoded so punctuation survives the client', () => {
    const link = mailtoLink({ to: 'party@example.com', subject: 'Sales invoice SAL/1', body: 'A & B\nline two' });
    expect(link).toBe(
      `mailto:party@example.com?subject=${encodeURIComponent('Sales invoice SAL/1')}&body=${encodeURIComponent('A & B\nline two')}`,
    );
    expect(link).toContain('%26');
    expect(link).toContain('%0A');
  });

  it('opens with no recipient when none is known, and drops a blank subject', () => {
    expect(mailtoLink({ subject: '  ', body: 'Hello' })).toBe('mailto:?body=Hello');
    expect(mailtoLink({})).toBe('mailto:');
  });

  it('trims the recipient it was handed', () => {
    expect(mailtoLink({ to: '  accounts@example.com  ' })).toBe('mailto:accounts@example.com');
  });
});
