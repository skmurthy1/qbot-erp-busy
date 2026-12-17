import { describe, expect, it } from 'vitest';
import type { ErpDataset, Voucher, VoucherLine } from '@/types/erp';
import { defaultConfig, defaultFeatures, defaultPeriodLock } from '@/lib/dataset';
import { defaultCurrencies } from '@/lib/fx';
import {
  documentSummary,
  eWayBillNumber,
  eWayValidUntil,
  filingCalendar,
  fiscalYearLabel,
  fiscalYearStartYear,
  gstr9Summary,
  hsnSummary,
  quarterCalendar,
  quarterFor,
  qrmpGstr3bDay,
} from './gstFiling';

const TODAY = '2026-11-23';

function line(patch: Partial<VoucherLine> = {}): VoucherLine {
  return { ledgerName: 'Cotton shirts', taxable: 1000, gstRate: 18, hsn: '6109', ...patch };
}

function voucher(patch: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-04-10',
    partyName: 'Mehta Garments',
    partyGstin: '27AABCM1234K1Z5',
    lines: [line()],
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: '2026-04-10T10:00:00.000Z',
    ...patch,
  };
}

function dataset(patch: Partial<ErpDataset> = {}): ErpDataset {
  return {
    units: [],
    attributes: [],
    vouchers: [],
    ledgers: [],
    accounts: [],
    stockItems: [],
    godowns: [],
    employees: [],
    salaryRuns: [],
    attendance: [],
    orders: [],
    requisitions: [],
    audit: [],
    period: { from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' },
    gstr2b: [],
    gstFilings: [],
    brs: { lines: [], matches: [] },
    ...patch,
    costCentres: patch.costCentres ?? [],
    budgets: patch.budgets ?? [],
    fixedAssets: patch.fixedAssets ?? [],
    tdsChallans: patch.tdsChallans ?? [],
    interestSchemes: patch.interestSchemes ?? [],
    features: patch.features ?? defaultFeatures(),
    config: patch.config ?? defaultConfig(),
    periodLock: patch.periodLock ?? defaultPeriodLock(),
    operators: patch.operators ?? [],
    currencies: patch.currencies ?? defaultCurrencies(),
    fxRates: patch.fxRates ?? [],
    landedCosts: patch.landedCosts ?? [],
    defaults: patch.defaults ?? [],
    ewaySets: patch.ewaySets ?? [],
    printTemplates: patch.printTemplates ?? [],
  };
}

function demoDataset(): ErpDataset {
  return dataset({
    vouchers: [
      voucher({ date: '2026-04-10' }),
      voucher({
        id: 'v-export',
        number: 'SAL/2026-27/0002',
        date: '2026-05-14',
        partyName: 'Global Textiles LLC',
        partyGstin: undefined,
        lines: [line({ taxable: 5000, gstRate: 0, quantity: 10, unit: 'Nos' })],
        subtotal: 5000,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: 5000,
        supplyType: 'export',
        lut: true,
      }),
      voucher({
        id: 'v-rcm',
        number: 'PUR/2026-27/0001',
        type: 'purchase',
        date: '2026-06-05',
        partyName: 'Sri Freight Services',
        lines: [line({ taxable: 8000, gstRate: 5 })],
        subtotal: 8000,
        cgst: 200,
        sgst: 200,
        igst: 0,
        total: 8400,
        rcm: true,
      }),
      voucher({
        id: 'v-purchase',
        number: 'PUR/2026-27/0002',
        type: 'purchase',
        date: '2026-10-08',
        partyName: 'Rajesh Fabric Mills',
        lines: [line({ taxable: 12000, gstRate: 18 })],
        subtotal: 12000,
        cgst: 1080,
        sgst: 1080,
        igst: 0,
        total: 14160,
      }),
      voucher({
        id: 'v-cn',
        number: 'CRN/2026-27/0001',
        type: 'credit_note',
        date: '2026-11-09',
        partyName: 'Mehta Garments',
        lines: [line({ taxable: 200, gstRate: 18 })],
        subtotal: 200,
        cgst: 18,
        sgst: 18,
        igst: 0,
        total: 236,
      }),
    ],
    gstFilings: [
      {
        period: '2026-04',
        gstr1: { filedAt: '2026-05-11T10:30:00.000Z', ackNumber: 'ARN001' },
        gstr3b: { filedAt: '2026-05-20T11:15:00.000Z', ackNumber: 'ARN001' },
      },
      {
        period: '2026-05',
        gstr1: { filedAt: '2026-06-11T10:30:00.000Z', ackNumber: 'ARN002' },
        gstr3b: { filedAt: '2026-06-20T11:15:00.000Z', ackNumber: 'ARN002' },
      },
    ],
  });
}

describe('fiscalYearStartYear', () => {
  it('starts the financial year in April', () => {
    expect(fiscalYearStartYear('2026-11-23')).toBe(2026);
    expect(fiscalYearStartYear('2026-03-31')).toBe(2025);
    expect(fiscalYearStartYear('2026-04-01')).toBe(2026);
    expect(fiscalYearLabel(2025)).toBe('FY 2025-26');
  });
});

describe('filingCalendar', () => {
  const calendar = filingCalendar(demoDataset(), 2026, TODAY);

  it('builds twelve April-to-March months with statutory due dates', () => {
    expect(calendar).toHaveLength(12);
    expect(calendar[0].period).toBe('2026-04');
    expect(calendar[0].label).toBe('April 2026');
    expect(calendar[0].from).toBe('2026-04-01');
    expect(calendar[0].to).toBe('2026-04-30');
    expect(calendar[0].gstr1Due).toBe('2026-05-11');
    expect(calendar[0].gstr3bDue).toBe('2026-05-20');
    expect(calendar[11].period).toBe('2027-03');
    expect(calendar[11].gstr1Due).toBe('2027-04-11');
  });

  it('marks filed, overdue and pending months', () => {
    expect(calendar[0].gstr1).toBe('filed');
    expect(calendar[0].gstr3b).toBe('filed');
    expect(calendar[1].gstr1).toBe('filed');
    expect(calendar[5].gstr1).toBe('overdue');
    expect(calendar[5].gstr3b).toBe('overdue');
    expect(calendar[6].gstr1).toBe('overdue');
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
      total: 180,
    });
    expect(calendar[7].liability.taxable).toBe(-200);
    expect(calendar[7].liability.total).toBe(-36);
    expect(calendar[2].liability.total).toBe(0);
  });

  it('tracks zero-rated supplies and RCM liability separately', () => {
    expect(calendar[1].zeroRated).toEqual({ taxable: 5000, documents: 1 });
    expect(calendar[2].rcmLiability).toBe(400);
    expect(calendar[2].rcmItc).toBe(400);
  });
});

describe('quarterFor', () => {
  it('maps each month to its GST quarter', () => {
    expect(quarterFor('2026-04')).toMatchObject({
      start: '2026-04', end: '2026-06', index: 0, from: '2026-04-01', to: '2026-06-30',
    });
    expect(quarterFor('2026-11')).toMatchObject({
      start: '2026-10', end: '2026-12', index: 1, from: '2026-10-01', to: '2026-12-31',
    });
    expect(quarterFor('2027-02')).toMatchObject({
      start: '2027-01', end: '2027-03', index: 1,
    });
    expect(qrmpGstr3bDay('29AABCM1234K1Z5')).toBe(22);
    expect(qrmpGstr3bDay('07AABCM1234K1Z5')).toBe(24);
  });
});

describe('quarterCalendar', () => {
  const quarters = quarterCalendar(demoDataset(), 2026, TODAY, '29');

  it('builds four quarters with QRMP due dates', () => {
    expect(quarters).toHaveLength(4);
    expect(quarters[0]).toMatchObject({
      period: '2026-06', label: 'Q1 · April – June 2026',
      gstr1Due: '2026-07-13', gstr3bDue: '2026-07-22',
    });
    expect(quarters[2]).toMatchObject({
      period: '2026-12', gstr1Due: '2027-01-13', gstr3bDue: '2027-01-22',
      from: '2026-10-01', to: '2026-12-31',
    });
  });

  it('uses the 24th for states outside the early group', () => {
    const late = quarterCalendar(demoDataset(), 2026, TODAY, '07');
    expect(late[0].gstr3bDue).toBe('2026-07-24');
  });

  it('rolls monthly liability into the quarter and keeps its IFF windows', () => {
    const q1 = quarters[0];
    expect(q1.liability).toEqual({
      taxable: 6000, cgst: 90, sgst: 90, igst: 0, total: 180,
    });
    expect(q1.rcmLiability).toBe(400);
    expect(q1.zeroRated).toEqual({ taxable: 5000, documents: 1 });
    expect(q1.iffWindows).toEqual([
      { period: '2026-04', label: 'April 2026', due: '2026-05-13', pmt06Due: '2026-05-25', closed: true },
      { period: '2026-05', label: 'May 2026', due: '2026-06-13', pmt06Due: '2026-06-25', closed: true },
    ]);
    expect(quarters[3].iffWindows[1].closed).toBe(false);
  });

  it('marks a quarter filed from the stamp on its closing month', () => {
    const filed = quarterCalendar(
      dataset({
        gstFilings: [{ period: '2026-06', gstr1: { filedAt: '2026-07-10T10:00:00.000Z' } }],
      }),
      2026,
      TODAY,
      '29',
    );
    expect(filed[0].gstr1).toBe('filed');
    expect(filed[0].gstr3b).toBe('overdue');
    expect(filed[1].gstr1).toBe('overdue');
    expect(filed[2].gstr1).toBe('pending');
  });
});

describe('gstr9Summary', () => {
  const summary = gstr9Summary(demoDataset(), 2026);

  it('aggregates the financial year', () => {
    expect(summary.fyLabel).toBe('FY 2026-27');
    expect(summary.outward.taxable).toBe(6000);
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
  it('groups lines by HSN and rate with credit-note negatives', () => {
    const summary = hsnSummary(demoDataset(), '2026-04-01', '2027-03-31');
    const shirts = summary.rows.find((row) => row.hsn === '6109' && row.rate === 18);
    expect(shirts).toBeDefined();
    expect(shirts?.taxable).toBe(800);
    expect(shirts?.cgst).toBeCloseTo(72, 0);
    const exportRow = summary.rows.find((row) => row.hsn === '6109' && row.rate === 0);
    expect(exportRow).toBeDefined();
    expect(exportRow?.taxable).toBe(5000);
    expect(exportRow?.quantity).toBe(10);
    expect(summary.total).toBe(72 + 72);
  });
});

describe('documentSummary', () => {
  it('lists outward document series only', () => {
    const rows = documentSummary(demoDataset(), '2026-04-01', '2027-03-31');
    const kinds = rows.map((row) => row.kind);
    expect(kinds).toEqual(['credit_note', 'sales']);
    const sales = rows.find((row) => row.kind === 'sales');
    expect(sales?.count).toBe(2);
    expect(sales?.fromNumber).toBe('SAL/2026-27/0001');
    expect(sales?.toNumber).toBe('SAL/2026-27/0002');
    expect(sales?.netValue).toBe(6180);
  });
});

describe('eWayBillNumber', () => {
  it('creates a deterministic 15-digit number', () => {
    const sample = voucher({ total: 50000 });
    const first = eWayBillNumber(sample);
    const second = eWayBillNumber(sample);
    expect(first).toBe(second);
    expect(first).toMatch(/^\d{15}$/);
    expect(eWayValidUntil(voucher({ date: '2026-11-20' }))).toBe('2026-11-21');
  });
});
