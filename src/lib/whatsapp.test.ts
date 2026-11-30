import { describe, expect, it } from 'vitest';
import { buildUpiLink, buildWaLink, interpolate, normalizeIndianMobile, partyPhone, waShareLink } from './whatsapp';

describe('normalizeIndianMobile', () => {
  it('accepts ten-digit numbers', () => {
    expect(normalizeIndianMobile('98765 43210')).toBe('919876543210');
  });

  it('accepts country code and leading zero forms', () => {
    expect(normalizeIndianMobile('+91 98765-43210')).toBe('919876543210');
    expect(normalizeIndianMobile('09876543210')).toBe('919876543210');
  });

  it('rejects invalid numbers', () => {
    expect(normalizeIndianMobile('12345')).toBeNull();
    expect(normalizeIndianMobile('5876543210')).toBeNull();
  });
});

describe('interpolate', () => {
  it('replaces known placeholders and keeps unknown ones', () => {
    expect(
      interpolate('Hello {client_name}, due {due_date}. {unknown}', {
        client_name: 'Sunrise',
        due_date: '19 Nov 2026',
      }),
    ).toBe('Hello Sunrise, due 19 Nov 2026. {unknown}');
  });
});

describe('buildWaLink', () => {
  it('normalizes and encodes the message', () => {
    const link = buildWaLink('9876543210', 'Pay ₹999 & confirm');
    expect(link).toBe(
      'https://wa.me/919876543210?text=Pay%20%E2%82%B9999%20%26%20confirm',
    );
  });

  it('returns an empty string for invalid numbers', () => {
    expect(buildWaLink('123', 'hello')).toBe('');
  });
});

describe('buildUpiLink', () => {
  it('builds a UPI intent with amount and currency', () => {
    const link = buildUpiLink('nexora@upi', 'Nexora Softwares', 999, 'Professional plan');
    expect(link).toContain('upi://pay?');
    expect(link).toContain('pa=nexora%40upi');
    expect(link).toContain('am=999.00');
    expect(link).toContain('cu=INR');
  });
});

describe('waShareLink', () => {
  it('addresses the party when the number is usable', () => {
    expect(waShareLink('98765 43210', 'Bill 42')).toBe('https://wa.me/919876543210?text=Bill%2042');
  });

  it('falls back to the WhatsApp picker when the number is missing or wrong', () => {
    expect(waShareLink(null, 'Bill 42')).toBe('https://wa.me/?text=Bill%2042');
    expect(waShareLink('123', 'Bill 42')).toBe('https://wa.me/?text=Bill%2042');
    expect(waShareLink(undefined, 'Bill 42')).toBe('https://wa.me/?text=Bill%2042');
  });
});

describe('partyPhone', () => {
  const accounts = [
    { name: 'Sunrise Traders', phone: '9876543210' },
    { name: 'No Number Co' },
  ];

  it('finds the master phone by the voucher party name', () => {
    expect(partyPhone(accounts, 'Sunrise Traders')).toBe('9876543210');
  });

  it('returns null for an unknown or missing party', () => {
    expect(partyPhone(accounts, 'No Number Co')).toBeNull();
    expect(partyPhone(accounts, 'Somebody Else')).toBeNull();
    expect(partyPhone(accounts, '')).toBeNull();
    expect(partyPhone(accounts, undefined)).toBeNull();
  });
});
