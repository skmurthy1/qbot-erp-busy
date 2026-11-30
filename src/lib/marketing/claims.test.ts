import { describe, expect, it } from 'vitest';
import { hasHardViolation, lintPost, lintText } from './claims';

function ruleIds(text: string): string[] {
  return lintText(text).map((violation) => violation.ruleId);
}

describe('hard claims', () => {
  it('blocks filing and registration wording', () => {
    expect(ruleIds('We file GST returns for you.')).toContain('X-01');
    expect(ruleIds('GSTN ready from day one')).toContain('X-01');
    expect(ruleIds('MCA compliant books')).toContain('X-02');
  });

  it('blocks automation, guarantee and pricing absolutes', () => {
    expect(ruleIds('Automated WhatsApp reminders')).toContain('X-03');
    expect(ruleIds('Save 10 hours every month')).toContain('X-07');
    expect(ruleIds('100% accurate, zero errors')).toContain('X-07');
    expect(ruleIds('Free forever and no hidden costs')).toContain('X-08');
  });

  it('blocks security, privacy and tax promises', () => {
    expect(ruleIds('Bank-grade security with 256-bit encryption')).toContain('X-06');
    expect(ruleIds('Your data is backed up nightly')).toContain('X-12');
    expect(ruleIds('DPDP compliant by design')).toContain('X-13');
    expect(ruleIds('Guaranteed GST savings; avoid penalties')).toContain('X-15');
  });

  it('blocks demo credentials and invoice-generation claims', () => {
    expect(ruleIds('Use OTP 4321 to sign in')).toContain('X-14');
    expect(ruleIds('PIN 987654 for the demo')).toContain('X-14');
    expect(ruleIds('Generate GST tax invoices in one click')).toContain('X-17');
    expect(ruleIds('Print customer invoices instantly')).toContain('X-17');
  });

  it('blocks displacing the accountant and live payment claims', () => {
    expect(ruleIds('Replaces your CA completely')).toContain('X-09');
    expect(ruleIds('Payments are live today')).toContain('X-11');
  });
});

describe('soft warnings', () => {
  it('warns on invented proof and awards', () => {
    const found = lintText('Trusted by 4000 businesses and award-winning support');
    expect(found.map((item) => item.ruleId)).toEqual(['X-04', 'X-05']);
    expect(found.every((item) => item.severity === 'soft')).toBe(true);
    expect(hasHardViolation(found)).toBe(false);
  });

  it('warns on competitor disparagement and HSN overclaim', () => {
    expect(ruleIds('Tally is outdated')).toContain('X-10');
    expect(ruleIds('HSN on every line')).toContain('X-16');
  });

  it('flags unresolved [CONFIRM] placeholders', () => {
    const found = lintText('Sync with the bank [CONFIRM: which banks]');
    expect(found[0]?.ruleId).toBe('PLACEHOLDER');
    expect(found[0]?.severity).toBe('soft');
  });
});

describe('approved phrasing and empty input', () => {
  it('does not flag the register’s suggested replacements', () => {
    const approved = [
      'GST-ready vouchers and a netted summary your CA files from.',
      'Click-to-send WhatsApp reminders you review before sending.',
      'A 14-day trial; plans from ₹499/month, GST extra.',
      'Gives your CA cleaner books to work from.',
      'Post once, review before sending, built to keep Dr = Cr.',
      'Taxable value and GST rate on every line.',
    ].join(' ');
    expect(lintText(approved)).toEqual([]);
  });

  it('returns nothing for blank copy', () => {
    expect(lintText('   ')).toEqual([]);
  });

  it('deduplicates the same match within a field and across fields', () => {
    const found = lintPost({
      hook: 'Free forever',
      caption: 'Free forever',
      cta: 'Free forever',
      hashtags: ['#freeforever'],
    });
    expect(found).toHaveLength(3);
    expect(new Set(found.map((item) => item.field))).toEqual(
      new Set(['hook', 'caption', 'cta']),
    );
  });

  it('reports the field and suggestion for each violation', () => {
    const [found] = lintText('GSTN', 'hook');
    expect(found).toMatchObject({
      ruleId: 'X-01',
      severity: 'hard',
      field: 'hook',
      match: 'GSTN',
    });
    expect(found.suggestion).toContain('GST-ready vouchers');
  });
});
