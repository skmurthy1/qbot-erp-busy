// GST returns maths — ported golden tests from the prototype's gstFiling.test.ts
// plus the R1 additions (cess in every head, line-taxability zero-rated/exempt
// carve-outs, GSTR-1 section split and the 3B set-off).
import { describe, expect, it } from 'vitest';
import {
  documentSummary,
  dueDate,
  filingCalendar,
  fiscalYearLabel,
  fiscalYearStartYear,
  fyPeriods,
  gstr9Summary,
  hsnSummary,
  periodBounds,
} from '../gstFiling';
import { applySetOff, gstr1Summary, gstr3bSummary, LARGE_B2C_THRESHOLD } from '../gstReturns';
import type { FilingRecord, ReturnVoucher, ReturnVoucherLine } from '../gstFiling';
import type { Taxability, VoucherType } from '../types';

const TODAY = '2026-11-26';
const FY_START = 2026;

function line(patch: Partial<ReturnVoucherLine> = {}): ReturnVoucherLine {
  return {
    description: 'Cotton shirts',
    hsn: '6109',
    unit: 'Nos',
    quantity: 1,
    taxable: 1000,
    gstRate: 18,
    cessRate: 0,
    taxability: 'RATE',
    ...patch,
  };
}

function voucher(patch: Partial<ReturnVoucher> & { type?: VoucherType } = {}): ReturnVoucher {
  const lines = patch.lines ?? [line()];
  return {
    id: 1,
    type: 'sales',
    number: 'SAL/2026-27/0001',
    date: '2026-04-10',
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
    ...patch,
    lines,
  } as ReturnVoucher;
}

/** Mirrors the prototype's demo books: one intra sale, one export (zero-rated),
 *  one RCM purchase, one input purchase, one sales credit note. */
function demoVouchers(): ReturnVoucher[] {
  return [
    voucher(),
    voucher({
      id: 2,
      number: 'SAL/2026-27/0002',
      date: '2026-05-14',
      partyName: 'Global Textiles LLC',
      partyGstin: null,
      placeOfSupplyCode: '—',
      lines: [line({ taxable: 5000, gstRate: 0, quantity: 10, taxability: 'ZERO_RATED' })],
      subtotal: 5000,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: 5000,
      lut: true,
    }),
    voucher({
      id: 3,
      type: 'purchase',
      number: 'PUR/2026-27/0001',
      date: '2026-06-05',
      partyName: 'Sri Freight Services',
      lines: [line({ taxable: 8000, gstRate: 5, cessRate: 0 })],
      subtotal: 8000,
      cgst: 200,
      sgst: 200,
      total: 8400,
      rcm: true,
    }),
    voucher({
      id: 4,
      type: 'purchase',
      number: 'PUR/2026-27/0002',
      date: '2026-10-08',
      partyName: 'Rajesh Fabric Mills',
      lines: [line({ taxable: 12000, gstRate: 18 })],
      subtotal: 12000,
      cgst: 1080,
      sgst: 1080,
      total: 14160,
    }),
    voucher({
      id: 5,
      type: 'credit_note',
      number: 'CRN/2026-27/0001',
      date: '2026-11-09',
      lines: [line({ taxable: 200, gstRate: 18 })],
      subtotal: 200,
      cgst: 18,
      sgst: 18,
      total: 236,
    }),
  ];
}

const filings: FilingRecord[] = [
  { period: '2026-04', gstr1Arn: 'ARN001', gstr3bArn: 'ARN001' },
  { period: '2026-05', gstr1Arn: 'ARN002', gstr3bArn: 'ARN002' },
];

describe('financial year helpers', () => {
  it('starts the financial year in April', () => {
    expect(fiscalYearStartYear('2026-11-26')).toBe(2026);
    expect(fiscalYearStartYear('2026-03-31')).toBe(2025);
    expect(fiscalYearStartYear('2026-04-01')).toBe(2026);
    expect(fiscalYearLabel(2025)).toBe('FY 2025-26');
    expect(periodBounds('2027-02')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(fyPeriods(2026)[0]).toBe('2026-04');
    expect(fyPeriods(2026)[11]).toBe('2027-03');
  });

  it('places statutory due dates in the following month', () => {
    expect(dueDate('2026-04', 11)).toBe('2026-05-11');
    expect(dueDate('2026-04', 20)).toBe('2026-05-20');
    expect(dueDate('2026-12', 11)).toBe('2027-01-11');
    expect(dueDate('2026-01', 31)).toBe('2026-02-28');
  });
});

describe('filingCalendar', () => {
  const calendar = filingCalendar(demoVouchers(), filings, FY_START, TODAY);

  it('builds twelve April-to-March months with due dates', () => {
    expect(calendar).toHaveLength(12);
    expect(calendar[0]).toMatchObject({
      period: '2026-04',
      label: 'April 2026',
      from: '2026-04-01',
      to: '2026-04-30',
      gstr1Due: '2026-05-11',
      gstr3bDue: '2026-05-20',
    });
    expect(calendar[11].period).toBe('2027-03');
    expect(calendar[11].gstr1Due).toBe('2027-04-11');
  });

  it('marks filed, overdue and pending months from the ARN seam', () => {
    expect(calendar[0].gstr1).toBe('filed');
    expect(calendar[0].gstr3b).toBe('filed');
    expect(calendar[1].gstr1).toBe('filed');
    expect(calendar[5].gstr1).toBe('overdue');
    expect(calendar[6].gstr3b).toBe('overdue');
    expect(calendar[7].gstr1).toBe('pending');
    expect(calendar[11].gstr3b).toBe('pending');
  });

  it('computes monthly liability including credit notes', () => {
    expect(calendar[0].liability).toEqual({
      taxable: 1000,
      cgst: 90,
      sgst: 90,
      igst: 0,
      cess: 0,
      total: 180,
    });
    expect(calendar[7].liability.taxable).toBe(-200);
    expect(calendar[7].liability.total).toBe(-36);
    expect(calendar[2].liability.total).toBe(0);
  });

  it('tracks zero-rated supplies and RCM separately', () => {
    expect(calendar[1].zeroRated).toEqual({ taxable: 5000, documents: 1 });
    expect(calendar[1].liability.taxable).toBe(0);
    expect(calendar[2].rcmLiability).toBe(400);
    expect(calendar[2].rcmItc).toBe(400);
    expect(calendar[0].nonTaxable).toBe(0);
  });
});

describe('gstr9Summary', () => {
  const summary = gstr9Summary(demoVouchers(), filings, FY_START);

  it('aggregates the financial year', () => {
    expect(summary.fyLabel).toBe('FY 2026-27');
    // Table 4 value is taxable-rate lines only: 1000, the export sits in zero-rated.
    expect(summary.outward.taxable).toBe(1000);
    expect(summary.creditNotes.taxable).toBe(-200);
    expect(summary.zeroRated).toEqual({ taxable: 5000, documents: 1 });
    expect(summary.itc.taxable).toBe(20000);
    expect(summary.rcmLiability).toBe(400);
    expect(summary.monthsFiledGstr1).toBe(2);
    expect(summary.monthsFiledGstr3b).toBe(2);
  });

  it('nets tax against ITC for the payable figure', () => {
    const outputTax = 180 - 36;
    const itcTotal = 400 + 2160;
    expect(summary.netPayable).toBe(400);
    expect(summary.carriedForward).toBe(itcTotal - outputTax);
  });
});

describe('hsnSummary', () => {
  it('groups lines by HSN × rate with credit-note negatives', () => {
    const summary = hsnSummary(demoVouchers(), '2026-04-01', '2027-03-31');
    const shirts = summary.rows.find((row) => row.hsn === '6109' && row.rate === 18);
    expect(shirts?.taxable).toBe(800);
    expect(shirts?.cgst).toBeCloseTo(72, 0);
    const exportRow = summary.rows.find((row) => row.hsn === '6109' && row.rate === 0);
    expect(exportRow?.taxable).toBe(5000);
    expect(exportRow?.quantity).toBe(10);
    expect(summary.total).toBe(144);
    expect(summary.taxable).toBe(5800);
  });

  it('splits UTGST vouchers into the CGST/UTGST pair like SGST', () => {
    const vouchers = [
      voucher({
        lines: [line({ taxable: 1000, gstRate: 18, cessRate: 4 })],
        subtotal: 1000,
        cgst: 90,
        sgst: 90,
        cess: 40,
        total: 1220,
      }),
    ];
    const summary = hsnSummary(vouchers, '2026-04-01', '2027-03-31', true);
    expect(summary.rows[0]).toMatchObject({ cgst: 90, sgst: 90, igst: 0, cess: 40, total: 220 });
  });
});

describe('documentSummary', () => {
  it('lists outward document series only', () => {
    const rows = documentSummary(demoVouchers(), '2026-04-01', '2027-03-31');
    expect(rows.map((row) => row.kind)).toEqual(['credit_note', 'sales']);
    const sales = rows.find((row) => row.kind === 'sales');
    expect(sales).toMatchObject({
      count: 2,
      fromNumber: 'SAL/2026-27/0001',
      toNumber: 'SAL/2026-27/0002',
      netValue: 6180,
      label: 'Sales',
    });
  });
});

describe('applySetOff — Rule 88A order', () => {
  const zero = { cgst: 0, sgst: 0, igst: 0, cess: 0 };

  it('spends IGST credit on IGST first, then CGST, then SGST', () => {
    const result = applySetOff({ ...zero, igst: 300, cgst: 200, sgst: 200 }, { ...zero, igst: 600 });
    expect(result.net).toMatchObject({ igst: 0, cgst: 0, sgst: 100, cess: 0, total: 100 });
    expect(result.credits.igst).toBe(0);
    expect(result.payable).toBe(100);
  });

  it('will not let CGST credit pay UTGST, but lets IGST and UTGST credit through', () => {
    const withUtgst = { ...zero, cgst: 100, sgst: 100 }; // sgst slot carries UTGST
    const cgstOnly = applySetOff(withUtgst, { ...zero, cgst: 200 }, true);
    expect(cgstOnly.net).toMatchObject({ cgst: 0, sgst: 100, total: 100 });
    const utgstCredit = applySetOff(withUtgst, { ...zero, sgst: 200 }, true);
    expect(utgstCredit.net).toMatchObject({ cgst: 0, sgst: 0, total: 0 });
    expect(utgstCredit.credits).toMatchObject({ sgst: 0, cgst: 0, total: 0 });
  });

  it('pays compensation cess only from cess credit, and uses surplus cess last', () => {
    const result = applySetOff(
      { ...zero, cess: 500, igst: 200 },
      { ...zero, cess: 700, igst: 100 },
    );
    // Cess credit 700 clears the 500 cess liability; IGST credit 100 clears half the
    // 200 IGST due; the surplus 200 cess credit finishes the job, leaving 100 cess.
    expect(result.net).toMatchObject({ cess: 0, igst: 0, total: 0 });
    expect(result.credits.cess).toBe(100);
    expect(result.credits.igst).toBe(0);
    expect(result.carriedForward).toBe(100);
    const cessOnly = applySetOff({ ...zero, cess: 500, cgst: 100 }, { ...zero, cgst: 500 });
    expect(cessOnly.net).toMatchObject({ cess: 500, cgst: 0, total: 500 });
    expect(cessOnly.credits.cgst).toBe(400);
  });

  it('explains why cash is due while credit sits idle', () => {
    // Patna's Q1: the intra liability is met by intra credit, but the IGST due has
    // no IGST credit — state credit may not touch it.
    const stranded = applySetOff(
      { cgst: 500, sgst: 500, igst: 400, cess: 0 },
      { cgst: 875, sgst: 875, igst: 0, cess: 0 },
    );
    expect(stranded.payable).toBe(400);
    expect(stranded.carriedForward).toBe(750);
    expect(stranded.cashDue).toMatch(/IGST payable in cash/);
    expect(stranded.cashDue).toMatch(/SGST credit cannot be set off/);
    // Nothing idle → no explanation needed.
    const clean = applySetOff(
      { cgst: 100, sgst: 100, igst: 0, cess: 0 },
      { cgst: 100, sgst: 100, igst: 0, cess: 0 },
    );
    expect(clean.cashDue).toBeNull();
    // Cess liability is payable only from cess credit; other credit is stranded.
    const cess = applySetOff(
      { cgst: 0, sgst: 0, igst: 0, cess: 500 },
      { cgst: 500, sgst: 0, igst: 0, cess: 0 },
    );
    expect(cess.cashDue).toMatch(/compensation cess payable in cash/);
  });

  it('treats a net-negative liability as credit already in the ledger', () => {
    const result = applySetOff({ ...zero, cgst: -45, sgst: -45 }, zero);
    expect(result.payable).toBe(0);
    expect(result.credits).toMatchObject({ cgst: 45, sgst: 45, total: 90 });
    // A debit-note reversal can pull that credit back, never below zero.
    const reversed = applySetOff({ ...zero, cgst: -45, sgst: -45 }, { ...zero, cgst: -45, sgst: -45 });
    expect(reversed.carriedForward).toBe(0);
    expect(reversed.payable).toBe(0);
  });
});

describe('gstr1Summary', () => {
  it('reports the B2B invoice in Table 4 and the rate table', () => {
    const summary = gstr1Summary(demoVouchers(), '2026-04-01', '2026-04-30');
    expect(summary.sections.map((row) => row.key)).toEqual([
      'b2b',
      'b2c_large',
      'b2c_other',
      'credit_note',
    ]);
    const b2b = summary.sections.find((row) => row.key === 'b2b')!;
    expect(b2b).toMatchObject({ documents: 1, taxable: 1000, cgst: 90, sgst: 90, igst: 0, cess: 0 });
    expect(summary.rates).toEqual([
      { rate: 18, taxable: 1000, cgst: 90, sgst: 90, igst: 0, cess: 0, tax: 180, lines: 1 },
    ]);
    expect(summary.taxable).toBe(1000);
    expect(summary.totalTax).toBe(180);
    expect(summary.invoiceCount).toBe(1);
    expect(summary.creditNoteCount).toBe(0);
  });

  it('keeps a wholly zero-rated export out of the taxable sections', () => {
    const summary = gstr1Summary(demoVouchers(), '2026-05-01', '2026-05-31');
    expect(summary.zeroRated.withLut).toEqual({ documents: 1, taxable: 5000 });
    expect(summary.zeroRated.withoutLut).toEqual({ documents: 0, taxable: 0, igst: 0 });
    expect(summary.sections.filter((row) => row.documents > 0)).toHaveLength(0);
    // Table 4 has no row: the whole document is reported in the zero-rated table.
    expect(summary.rates).toHaveLength(0);
    expect(summary.taxable).toBe(0);
  });

  it('carves exempt and non-GST lines into Table 7, not Table 4', () => {
    const mixed = voucher({
      number: 'SAL/2026-27/0009',
      date: '2026-07-15',
      lines: [line({ taxable: 1000, gstRate: 18 }), line({ hsn: '2501', taxable: 500, gstRate: 0, taxability: 'EXEMPT' })],
      subtotal: 1500,
      cgst: 90,
      sgst: 90,
      total: 1680,
    });
    const summary = gstr1Summary([mixed], '2026-07-01', '2026-07-31');
    const b2b = summary.sections.find((row) => row.key === 'b2b')!;
    expect(b2b).toMatchObject({ documents: 1, taxable: 1000, cgst: 90 });
    expect(summary.nonTaxable).toEqual({ documents: 1, taxable: 500 });
    expect(summary.rates.map((row) => row.rate)).toEqual([18]);
    expect(summary.rates.find((row) => row.rate === 18)!.taxable).toBe(1000);
  });

  it('splits large B2C inter-state invoices onto Table 6B', () => {
    const big = voucher({
      number: 'SAL/2026-27/0020',
      date: '2026-08-02',
      partyGstin: null,
      partyName: 'Walk-in customer',
      supplyType: 'inter',
      placeOfSupplyCode: '27',
      lines: [line({ taxable: LARGE_B2C_THRESHOLD, gstRate: 18 })],
      subtotal: LARGE_B2C_THRESHOLD,
      cgst: 0,
      sgst: 0,
      igst: 45000,
      total: LARGE_B2C_THRESHOLD + 45000,
    });
    const summary = gstr1Summary([big], '2026-08-01', '2026-08-31');
    expect(summary.sections.find((row) => row.key === 'b2c_large')!.documents).toBe(1);
    expect(summary.sections.find((row) => row.key === 'b2c_other')!.documents).toBe(0);
    expect(summary.rates[0]).toMatchObject({ rate: 18, igst: 45000, cgst: 0, sgst: 0 });
  });

  it('nets credit notes against the outward tables', () => {
    const summary = gstr1Summary(demoVouchers(), '2026-11-01', '2026-11-30');
    const notes = summary.sections.find((row) => row.key === 'credit_note')!;
    expect(notes).toMatchObject({ documents: 1, taxable: -200, cgst: -18, sgst: -18 });
    expect(summary.creditNoteCount).toBe(1);
    expect(summary.rates[0].taxable).toBe(-200);
  });

  it('carries cess through the rate table for a 40% slab', () => {
    const cig = voucher({
      number: 'SAL/2026-27/0030',
      date: '2026-09-09',
      lines: [line({ hsn: '2402', taxable: 1000, gstRate: 40, cessRate: 15, quantity: 100 })],
      subtotal: 1000,
      cgst: 200,
      sgst: 200,
      cess: 150,
      total: 1550,
    });
    const summary = gstr1Summary([cig], '2026-09-01', '2026-09-30');
    expect(summary.rates).toEqual([
      { rate: 40, taxable: 1000, cgst: 200, sgst: 200, igst: 0, cess: 150, tax: 550, lines: 1 },
    ]);
    expect(summary.cess).toBe(150);
    expect(summary.totalTax).toBe(550);
  });
});

describe('gstr3bSummary', () => {
  it('summarises a single month with set-off', () => {
    const summary = gstr3bSummary(demoVouchers(), '2026-10-01', '2026-10-31');
    expect(summary.outward).toMatchObject({ taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0, total: 0 });
    expect(summary.itc).toMatchObject({ taxable: 12000, cgst: 1080, sgst: 1080, total: 2160 });
    expect(summary.payable).toBe(0);
    expect(summary.carriedForward).toBe(2160);
    expect(summary.documents).toEqual({ sales: 0, creditNotes: 0, purchases: 1, debitNotes: 0 });
  });

  it('pays tax when output exceeds credit', () => {
    const vouchers = [
      voucher({ lines: [line({ taxable: 10000, gstRate: 18 })], subtotal: 10000, cgst: 900, sgst: 900, total: 11800 }),
      voucher({
        type: 'purchase',
        number: 'PUR/2026-27/0009',
        date: '2026-04-20',
        lines: [line({ taxable: 2000, gstRate: 12 })],
        subtotal: 2000,
        cgst: 120,
        sgst: 120,
        total: 2240,
      }),
    ];
    const summary = gstr3bSummary(vouchers, '2026-04-01', '2026-04-30');
    expect(summary.outwardTaxable).toBe(10000);
    expect(summary.outward.total).toBe(1800);
    expect(summary.itc.total).toBe(240);
    expect(summary.net).toMatchObject({ cgst: 780, sgst: 780, igst: 0, cess: 0, total: 1560 });
    expect(summary.payable).toBe(1560);
    expect(summary.carriedForward).toBe(0);
    expect(summary.zeroRatedTaxable).toBe(0);
    expect(summary.exemptNil).toBe(0);
  });

  it('keeps IGST credit separate and reports RCM liability', () => {
    const vouchers = [
      voucher({
        type: 'purchase',
        number: 'PUR/2026-27/0011',
        date: '2026-04-11',
        partyGstin: '10AAACF1234P1Z9',
        partyName: 'Bihar Transport Co',
        supplyType: 'inter',
        placeOfSupplyCode: '10',
        lines: [line({ hsn: '9965', taxable: 4000, gstRate: 18 })],
        subtotal: 4000,
        cgst: 0,
        sgst: 0,
        igst: 720,
        total: 4720,
        rcm: true,
      }),
    ];
    const summary = gstr3bSummary(vouchers, '2026-04-01', '2026-04-30');
    expect(summary.inwardTaxable).toBe(4000);
    expect(summary.itc.igst).toBe(720);
    expect(summary.rcm).toMatchObject({ igst: 720, total: 720 });
    expect(summary.payableRcm).toBe(720);
    expect(summary.net.igst).toBe(0);
    expect(summary.carriedForward).toBe(720);
  });

  it('excludes zero-rated and exempt value from Table 3.1(a)', () => {
    const vouchers = [
      voucher({
        number: 'SAL/2026-27/0040',
        lines: [
          line({ taxable: 2000, gstRate: 18 }),
          line({ taxable: 3000, gstRate: 0, taxability: 'ZERO_RATED' }),
          line({ taxable: 400, gstRate: 0, taxability: 'NIL' }),
        ],
        subtotal: 5400,
        cgst: 180,
        sgst: 180,
        total: 5760,
      }),
    ];
    const summary = gstr3bSummary(vouchers, '2026-04-01', '2026-04-30');
    expect(summary.outwardTaxable).toBe(2000);
    expect(summary.outward.taxable).toBe(2000);
    expect(summary.zeroRatedTaxable).toBe(3000);
    expect(summary.exemptNil).toBe(400);
    expect(summary.outward.total).toBe(360);
  });

  it('reverses ITC on debit notes and folds credit notes into outward', () => {
    const vouchers = [
      voucher({ type: 'debit_note', number: 'DBN/2026-27/0001', date: '2026-04-25', lines: [line({ taxable: 500 })], subtotal: 500, cgst: 45, sgst: 45, total: 590 }),
      voucher({ type: 'credit_note', number: 'CRN/2026-27/0002', date: '2026-04-26', lines: [line({ taxable: 500 })], subtotal: 500, cgst: 45, sgst: 45, total: 590 }),
    ];
    const summary = gstr3bSummary(vouchers, '2026-04-01', '2026-04-30');
    expect(summary.itc.total).toBe(-90);
    expect(summary.inwardTaxable).toBe(-500);
    expect(summary.outward.total).toBe(-90);
    expect(summary.outwardTaxable).toBe(-500);
    expect(summary.payable).toBe(0);
    expect(summary.documents).toEqual({ sales: 0, creditNotes: 1, purchases: 0, debitNotes: 1 });
  });

  it('aggregates the full year consistently with the calendar', () => {
    const year = gstr3bSummary(demoVouchers(), '2026-04-01', '2027-03-31');
    const calendar = filingCalendar(demoVouchers(), filings, FY_START, TODAY);
    const monthlyOutwardTax = calendar.reduce((sum, month) => sum + month.liability.total, 0);
    expect(year.outward.total).toBe(Math.round(monthlyOutwardTax * 100) / 100);
    expect(year.zeroRatedTaxable).toBe(5000);
    expect(year.outwardTaxable).toBe(800);
    expect(year.payable).toBe(0);
    expect(year.carriedForward).toBe(2560 - 144);
  });
});

describe('taxability typing', () => {
  it('accepts every code on a line without changing the maths', () => {
    const codes: Taxability[] = ['RATE', 'NIL', 'EXEMPT', 'NON_GST', 'ZERO_RATED'];
    const vouchers = codes.map((taxability, index) =>
      voucher({
        id: index + 10,
        number: `SAL/2026-27/10${index}`,
        lines: [line({ taxable: 100, gstRate: taxability === 'RATE' ? 18 : 0, taxability })],
        subtotal: 100,
        cgst: taxability === 'RATE' ? 9 : 0,
        sgst: taxability === 'RATE' ? 9 : 0,
        total: taxability === 'RATE' ? 118 : 100,
      }),
    );
    const summary = gstr1Summary(vouchers, '2026-04-01', '2026-04-30');
    expect(summary.taxable).toBe(100); // only the RATE line reaches Table 4
    expect(summary.nonTaxable.taxable).toBe(300); // NIL + EXEMPT + NON_GST
    expect(summary.zeroRated.withoutLut.taxable).toBe(100);
    expect(summary.totalTax).toBe(18);
  });
});
