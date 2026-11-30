// Voucher lifecycle rules (§17.4) — the reason gate, the status gate, the
// financial-year wall, the before/after summary that goes into the audit trail,
// and how a cancelled document shows up in GSTR-1 Table 10.
import { describe, expect, it } from 'vitest';
import { documentSummary, liveForReturn, type ReturnVoucher } from '../gstFiling';
import {
  MIN_REASON_LENGTH,
  canApply,
  checkReason,
  crossFinancialYearBlocker,
  describeChange,
  totalsDelta,
  type VoucherSnapshot,
} from '../voucherLifecycle';

function snap(patch: Partial<VoucherSnapshot> = {}): VoucherSnapshot {
  return {
    number: 'SAL/2026-27/0007',
    date: '2026-06-12',
    subtotal: 10000,
    cgst: 900,
    sgst: 900,
    igst: 0,
    cess: 0,
    total: 11800,
    lineCount: 2,
    ...patch,
  };
}

function doc(patch: Partial<ReturnVoucher> = {}): ReturnVoucher {
  return {
    id: 1,
    type: 'sales',
    number: 'SAL/2026-27/0001',
    date: '2026-06-10',
    partyName: 'Mehta Garments',
    partyGstin: '27AABCM1234K1Z5',
    placeOfSupplyCode: '27',
    supplyType: 'intra',
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    cess: 0,
    total: 1180,
    rcm: false,
    lut: false,
    lines: [
      {
        description: 'Cotton shirts',
        hsn: '6109',
        unit: 'Nos',
        quantity: 1,
        taxable: 1000,
        gstRate: 18,
        cessRate: 0,
        taxability: 'RATE',
      },
    ],
    ...patch,
  } as ReturnVoucher;
}

describe('checkReason', () => {
  it('refuses a missing or one-word reason for either action', () => {
    expect(checkReason('', 'alter').ok).toBe(false);
    expect(checkReason('   ', 'cancel').ok).toBe(false);
    expect(checkReason(null, 'alter').message).toContain('alter reason is required');
    expect(checkReason('ok', 'cancel').ok).toBe(false);
    expect(checkReason('no', 'cancel').message).toContain(String(MIN_REASON_LENGTH));
  });

  it('returns the cleaned reason so the caller stores what it validated', () => {
    const result = checkReason('  Wrong   qty  billed ,  corrected  ', 'alter');
    expect(result.ok).toBe(true);
    expect(result.message).toBe('Wrong qty billed , corrected');
  });
});

describe('canApply', () => {
  it('lets a saved voucher be altered and cancelled', () => {
    expect(canApply('saved', 'alter').ok).toBe(true);
    expect(canApply('saved', 'cancel').ok).toBe(true);
  });

  it('refuses to alter or double-cancel a cancelled voucher', () => {
    expect(canApply('cancelled', 'alter').message).toMatch(/cannot be altered/);
    expect(canApply('cancelled', 'cancel').message).toMatch(/already cancelled/);
  });

  it('refuses any future status it does not know', () => {
    expect(canApply('locked', 'alter').ok).toBe(false);
    expect(canApply('locked', 'cancel').ok).toBe(false);
  });
});

describe('crossFinancialYearBlocker', () => {
  it('allows a move inside the same financial year', () => {
    expect(crossFinancialYearBlocker('2026-04-02', '2027-03-30').ok).toBe(true);
  });

  it('blocks crossing the 31-Mar / 1-Apr line and names both years', () => {
    const blocked = crossFinancialYearBlocker('2026-03-30', '2026-04-02');
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toContain('FY 2025-26');
    expect(blocked.message).toContain('FY 2026-27');
    expect(blocked.message).toMatch(/cancel it and post a new voucher/i);
  });
});

describe('totalsDelta / describeChange', () => {
  it('reports the signed movement of taxable, tax and total', () => {
    const delta = totalsDelta(snap(), snap({ subtotal: 8000, cgst: 720, sgst: 720, total: 9440, lineCount: 3 }));
    expect(delta).toEqual({ subtotal: -2000, tax: -360, total: -2360, lines: 1 });
  });

  it('lists only what actually moved', () => {
    const changes = describeChange(snap(), snap({ date: '2026-06-20', subtotal: 9000, cgst: 810, sgst: 810, total: 10620 }));
    expect(changes).toContain('date 2026-06-12 → 2026-06-20');
    expect(changes.some((row) => row.includes('taxable −1000.00'))).toBe(true);
    expect(changes.some((row) => row.includes('total −1180.00'))).toBe(true);
    expect(changes.some((row) => row.includes('lines'))).toBe(false);
  });

  it('says so when only the reference or narration changed', () => {
    expect(describeChange(snap(), snap())).toEqual([
      'no amount or line changed (reference / narration only)',
    ]);
  });
});

describe('cancelled documents in Table 10', () => {
  const series = [
    doc({ id: 1, number: 'SAL/2026-27/0001', date: '2026-06-10' }),
    doc({ id: 2, number: 'SAL/2026-27/0002', date: '2026-06-14', cancelled: true }),
    doc({ id: 3, number: 'SAL/2026-27/0003', date: '2026-06-20' }),
  ];

  it('keeps the cancelled number inside the reported range', () => {
    const [row] = documentSummary(series, '2026-04-01', '2026-06-30');
    expect(row.fromNumber).toBe('SAL/2026-27/0001');
    expect(row.toNumber).toBe('SAL/2026-27/0003');
    expect(row.count).toBe(2);
    expect(row.cancelledCount).toBe(1);
  });

  it('excludes the cancelled value from the net series value', () => {
    const [row] = documentSummary(series, '2026-04-01', '2026-06-30');
    expect(row.netValue).toBe(2360);
  });

  it('drops cancelled vouchers from every money table via liveForReturn', () => {
    expect(liveForReturn(series).map((v) => v.id)).toEqual([1, 3]);
    expect(liveForReturn([doc(), doc({ id: 9 })])).toHaveLength(2);
  });
});
