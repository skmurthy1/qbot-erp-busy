import { describe, expect, it } from 'vitest';
import { LEGAL_CONTACT, REFUND_DOC, TERMS_DOC, type LegalDoc } from '@/lib/legal';

function text(doc: LegalDoc): string {
  return [
    doc.kicker,
    doc.title,
    doc.lede,
    ...doc.sections.flatMap((section) => [section.label, ...section.paras, ...(section.bullets ?? [])]),
  ].join('\n');
}

describe('legal documents', () => {
  for (const [name, doc] of [
    ['terms', TERMS_DOC],
    ['refund', REFUND_DOC],
  ] as [string, LegalDoc][]) {
    it(`${name} has unique, anchor-safe section ids and a contact section last`, () => {
      const ids = doc.sections.map((section) => section.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(ids.at(-1)).toBe('contact');
      for (const section of doc.sections) {
        expect(section.label.length).toBeGreaterThan(2);
        expect(section.paras.length + (section.bullets?.length ?? 0)).toBeGreaterThan(0);
      }
    });

    it(`${name} publishes the business contact a payment gateway review looks for`, () => {
      const body = text(doc);
      for (const fact of [
        LEGAL_CONTACT.entity,
        LEGAL_CONTACT.address,
        LEGAL_CONTACT.email,
        LEGAL_CONTACT.phone,
        LEGAL_CONTACT.gstin,
      ]) {
        expect(body).toContain(fact);
      }
    });
  }

  it('states the refund window, the processing timeline and where the money goes', () => {
    const body = text(REFUND_DOC);
    expect(body).toContain('within 7 days of that payment');
    expect(body).toContain('5–7 business days');
    expect(body).toContain('to the original payment method');
  });

  it('says plainly that nothing is debited automatically and nothing is shipped', () => {
    const body = `${text(REFUND_DOC)}\n${text(TERMS_DOC)}`;
    expect(body).toContain('no card is charged automatically');
    expect(body).toContain('No physical goods are shipped');
  });

  it('keeps the commercial terms and the honest product limits in the terms of service', () => {
    const body = text(TERMS_DOC);
    for (const line of [
      '₹500 a month',
      '₹4,000 a year',
      '₹2,000 a month',
      '₹20,000 a year',
      'GST is extra where applicable',
      '7-day free trial',
      'CloudBills does not submit anything to the GST portal or the IRP',
      'not accounting or tax advice',
    ]) {
      expect(body).toContain(line);
    }
    expect(body).toContain('courts at Bengaluru, Karnataka');
  });

  it('agrees with the rest of the site on the contact details', () => {
    expect(LEGAL_CONTACT.email).toBe('cs@cloudbills.in');
    expect(LEGAL_CONTACT.phone).toBe('+91 88805 22522');
    expect(LEGAL_CONTACT.phoneHref).toBe('tel:+918880522522');
    expect(LEGAL_CONTACT.gstin).toMatch(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}$/);
  });
});
