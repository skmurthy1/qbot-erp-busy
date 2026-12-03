import { describe, expect, it } from 'vitest';
import { countOf } from '@/lib/count';

describe('countOf', () => {
  it('keeps the singular for one and pluralises everything else', () => {
    expect(countOf(0, 'voucher')).toBe('0 vouchers');
    expect(countOf(1, 'voucher')).toBe('1 voucher');
    expect(countOf(2, 'voucher')).toBe('2 vouchers');
  });

  it('accepts an irregular plural', () => {
    expect(countOf(1, 'ledger entry', 'ledger entries')).toBe('1 ledger entry');
    expect(countOf(3, 'ledger entry', 'ledger entries')).toBe('3 ledger entries');
  });
});
