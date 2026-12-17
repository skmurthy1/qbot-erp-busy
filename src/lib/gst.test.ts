import { describe, expect, it } from 'vitest';
import type { Voucher } from '@/types/erp';
import { computeVoucherTotals, nextVoucherNumber, voucherToLedgerEntries } from './gst';
import { round2 } from './money';

const lines = [
  { ledgerName: 'Cotton shirts', taxable: 1000, gstRate: 18 },
];

function voucher(patch: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-11-16',
    partyName: 'Mehta Garments',
    partyGstin: '27AABCM1234K1Z5',
    lines,
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: '2026-11-16T10:00:00.000Z',
    ...patch,
  };
}

describe('computeVoucherTotals', () => {
  it('splits CGST and SGST for intra-state supply', () => {
    expect(computeVoucherTotals(lines, true)).toEqual({
      subtotal: 1000,
      cgst: 90,
      sgst: 90,
      igst: 0,
      total: 1180,
    });
  });

  it('uses IGST for inter-state supply', () => {
    expect(computeVoucherTotals(lines, false)).toEqual({
      subtotal: 1000,
      cgst: 0,
      sgst: 0,
      igst: 180,
      total: 1180,
    });
  });

  it('adds multiple lines before taxing', () => {
    const totals = computeVoucherTotals(
      [
        { ledgerName: 'A', taxable: 1000, gstRate: 18 },
        { ledgerName: 'B', taxable: 500.5, gstRate: 12 },
      ],
      true,
    );
    expect(totals.subtotal).toBe(1500.5);
    expect(totals.total).toBe(1740.56);
  });
});

describe('voucherToLedgerEntries', () => {
  it('posts a balanced sales voucher', () => {
    const entries = voucherToLedgerEntries(voucher());
    const debit = entries.reduce((sum, entry) => sum + entry.debit, 0);
    const credit = entries.reduce((sum, entry) => sum + entry.credit, 0);
    expect(debit).toBe(1180);
    expect(credit).toBe(1180);
    expect(entries.some((entry) => entry.ledgerName === 'Output CGST')).toBe(true);
  });

  it('posts a balanced purchase voucher', () => {
    const entries = voucherToLedgerEntries(
      voucher({ type: 'purchase', cgst: 0, sgst: 0, igst: 180 }),
    );
    const debit = entries.reduce((sum, entry) => sum + entry.debit, 0);
    const credit = entries.reduce((sum, entry) => sum + entry.credit, 0);
    expect(debit).toBe(credit);
    expect(entries.some((entry) => entry.ledgerName === 'Input IGST')).toBe(true);
  });

  it('posts receipts through bank and party ledgers', () => {
    const entries = voucherToLedgerEntries(
      voucher({ type: 'receipt', cgst: 0, sgst: 0, igst: 0, total: 1180 }),
    );
    expect(entries).toHaveLength(2);
    expect(entries[0].ledgerName).toBe('Bank');
    expect(entries[0].debit).toBe(1180);
    expect(entries[1].credit).toBe(1180);
  });

  it('posts a rounded-down sales bill to Round Off expense and still balances', () => {
    const entries = voucherToLedgerEntries(voucher({ total: 1179 }));
    const debit = entries.reduce((sum, entry) => sum + entry.debit, 0);
    const credit = entries.reduce((sum, entry) => sum + entry.credit, 0);
    expect(round2(debit)).toBe(round2(credit));
    const roundOff = entries.find((entry) => entry.ledgerName === 'Round Off');
    expect(roundOff?.debit).toBe(1);
    expect(roundOff?.group).toBe('expense');
  });

  it('posts a rounded-up sales bill to Round Off income', () => {
    const entries = voucherToLedgerEntries(voucher({ total: 1181 }));
    const roundOff = entries.find((entry) => entry.ledgerName === 'Round Off');
    expect(roundOff?.credit).toBe(1);
    expect(roundOff?.group).toBe('income');
    const debit = entries.reduce((sum, entry) => sum + entry.debit, 0);
    const credit = entries.reduce((sum, entry) => sum + entry.credit, 0);
    expect(round2(debit)).toBe(round2(credit));
  });

  it('mirrors the round-off treatment on a purchase bill', () => {
    const down = voucherToLedgerEntries(
      voucher({ type: 'purchase', cgst: 0, sgst: 0, igst: 180, total: 1179 }),
    );
    expect(down.find((entry) => entry.ledgerName === 'Round Off')?.credit).toBe(1);
    const up = voucherToLedgerEntries(
      voucher({ type: 'purchase', cgst: 0, sgst: 0, igst: 180, total: 1181 }),
    );
    expect(up.find((entry) => entry.ledgerName === 'Round Off')?.debit).toBe(1);
  });
});

describe('nextVoucherNumber', () => {
  it('uses the financial year and per-type sequence', () => {
    expect(nextVoucherNumber([], 'sales', '2026-11-16')).toBe('SAL/2026-27/0001');
    expect(nextVoucherNumber([voucher()], 'sales', '2026-11-16')).toBe(
      'SAL/2026-27/0002',
    );
    expect(nextVoucherNumber([voucher()], 'purchase', '2027-02-01')).toBe(
      'PUR/2026-27/0001',
    );
  });
});
