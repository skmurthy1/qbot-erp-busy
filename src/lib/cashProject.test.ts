import { describe, expect, it } from 'vitest';
import type {
  CashPlan,
  Employee,
  ErpDataset,
  ErpOrder,
  ScenarioCashAssumptions,
  Voucher,
  VoucherLine,
} from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { datasetLedgersFor, emptyDataset } from '@/lib/dataset';
import { cashBalanceAt } from '@/lib/cashflow';
import { DEFAULT_CASH_ASSUMPTIONS } from './scenarios';
import {
  MAX_PROJECTION_MONTHS,
  SOURCE_RULES,
  cashPlanOccurrences,
  cashProjectCsv,
  partyLagStats,
  projectCashFlow,
  projectionHeadline,
  type CashProjection,
  type ProjectionOptions,
} from './cashProject';
import type { BillRow } from './bills';

/**
 * P-096 — the engine that has no evidence, only dates. These cases exist to hold the three
 * rules the module states: every rupee names its source, measured beats assumed and says which,
 * and nothing is counted twice or dropped silently. The double-count case (a cheque in hand and
 * the bill it settles) is the one that matters most, because a forecast that double-counts is
 * worse than no forecast.
 */

const TODAY = '2026-11-25';

function line(patch: Partial<VoucherLine> = {}): VoucherLine {
  return { ledgerName: 'Cotton shirts', taxable: 1000, gstRate: 18, hsn: '6109', ...patch };
}

function voucher(patch: Partial<Voucher> = {}): Voucher {
  return {
    id: 'v-1',
    clientId: 'cl-1',
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-10-10' as ISODate,
    partyName: 'Mehta Garments',
    partyGstin: '27AABCM1234K1Z5',
    lines: [line()],
    subtotal: 1000,
    cgst: 90,
    sgst: 90,
    igst: 0,
    total: 1180,
    createdAt: '2026-10-10T10:00:00.000Z',
    status: 'posted',
    ...patch,
  };
}

function invoice(number: string, due: ISODate, over: Partial<Voucher> = {}): Voucher {
  return voucher({
    id: `v-${number}`,
    number,
    type: 'sales',
    date: '2026-11-01' as ISODate,
    dueDate: due,
    ...over,
  });
}

function receipt(patch: Partial<Voucher> = {}): Voucher {
  return voucher({
    type: 'receipt',
    number: 'RCP/2026-27/0001',
    date: TODAY as ISODate,
    subtotal: 1180,
    cgst: 0,
    sgst: 0,
    total: 1180,
    paymentMode: 'bank',
    lines: [line({ ledgerName: 'Bank', taxable: 1180, gstRate: 0, hsn: undefined })],
    ...patch,
  });
}

function employee(patch: Partial<Employee> = {}): Employee {
  return {
    id: 'emp-1',
    clientId: 'cl-1',
    name: 'Anitha R',
    designation: 'Accountant',
    joinDate: '2025-04-01' as ISODate,
    monthlySalary: 50000,
    tdsPercent: 10,
    active: true,
    ...patch,
  };
}

function plan(patch: Partial<CashPlan> = {}): CashPlan {
  return {
    id: 'cp-1',
    name: 'Term loan EMI',
    direction: 'out',
    amount: 42000,
    cadence: 'monthly',
    anchor: '2026-11-05' as ISODate,
    active: true,
    createdBy: 'Meena',
    createdAt: '2026-11-01T10:00:00.000Z',
    ...patch,
  };
}

function order(patch: Partial<ErpOrder> = {}): ErpOrder {
  return {
    id: 'or-1',
    clientId: 'cl-1',
    kind: 'sales_order',
    number: 'SO/2026-27/0004',
    date: '2026-11-20' as ISODate,
    partyName: 'Nakshatra Retail',
    lines: [line({ taxable: 40000 })],
    total: 40000,
    status: 'open',
    createdAt: '2026-11-20T10:00:00.000Z',
    ...patch,
  };
}

function books(patch: Partial<ErpDataset> = {}): ErpDataset {
  const base = emptyDataset(TODAY);
  const dataset: ErpDataset = {
    ...base,
    vouchers: patch.vouchers ?? [],
    employees: patch.employees ?? [],
    salaryRuns: patch.salaryRuns ?? [],
    orders: patch.orders ?? [],
    cashPlans: patch.cashPlans ?? [],
    gstFilings: patch.gstFilings ?? [],
  };
  return { ...dataset, ledgers: datasetLedgersFor(dataset) };
}

/** The engine takes a complete assumption set; a test usually wants to nudge one number in it. */
type RunOverrides = Omit<Partial<ProjectionOptions>, 'assumptions'> & {
  assumptions?: Partial<ScenarioCashAssumptions>;
};

function run(dataset: ErpDataset, over: RunOverrides = {}): CashProjection {
  // The engine demands a complete assumption set — the screen hands it one merged off the
  // scenario — so a test that overrides one number still has to carry the other four.
  const { assumptions, ...rest } = over;
  return projectCashFlow(dataset, {
    today: TODAY,
    months: 3,
    ...rest,
    assumptions: { ...DEFAULT_CASH_ASSUMPTIONS, ...assumptions },
  });
}

const settled = (patch: Partial<BillRow>): BillRow =>
  ({
    id: `bill-${patch.partyName ?? 'p'}-${patch.dueDate ?? 'd'}`,
    voucherId: 'v',
    billType: 'invoice',
    kind: 'invoice',
    number: 'SAL/1',
    date: '2026-09-01' as ISODate,
    dueDate: '2026-09-30' as ISODate,
    dueDateSource: 'voucher',
    creditDays: 0,
    partyName: 'Mehta Garments',
    direction: 'receivable',
    gross: 1000,
    allocated: 1000,
    outstanding: 0,
    disposition: 'full',
    status: 'settled',
    ageDays: 0,
    band: 'Not due',
    ...patch,
  }) as BillRow;

describe('what this firm actually does with money (P-096 rule 2)', () => {
  it('needs three settled bills before it will describe the firm as a whole', () => {
    const two = [
      settled({ dueDate: '2026-09-30' as ISODate, lastAllocationDate: '2026-10-04' as ISODate }),
      settled({ dueDate: '2026-08-31' as ISODate, lastAllocationDate: '2026-08-31' as ISODate }),
    ];
    expect(partyLagStats(two, 'in').overall).toBeNull();
    const third = settled({
      dueDate: '2026-07-31' as ISODate,
      lastAllocationDate: '2026-08-09' as ISODate,
    });
    const three = partyLagStats([...two, third], 'in').overall;
    // Lags 4, 0 and 9 — the middle of the behaviour, not the average of it.
    expect(three?.median).toBe(4);
    expect(three?.samples).toBe(3);
    expect(three?.scope).toBe('all parties');
  });

  it('names a party from two samples and refuses to invent a pattern from one', () => {
    const rows = [
      settled({ partyName: 'Global Textiles', dueDate: '2026-09-30' as ISODate, lastAllocationDate: '2026-10-10' as ISODate }),
      settled({ partyName: 'Global Textiles', dueDate: '2026-08-30' as ISODate, lastAllocationDate: '2026-08-31' as ISODate }),
      settled({ partyName: 'One-Off Traders', dueDate: '2026-07-30' as ISODate, lastAllocationDate: '2026-08-20' as ISODate }),
    ];
    const stats = partyLagStats(rows, 'in');
    expect(stats.byParty.get('Global Textiles')?.median).toBe(6);
    expect(stats.byParty.has('One-Off Traders')).toBe(false);
  });

  it('keeps money coming in apart from money going out', () => {
    const rows = [
      settled({ direction: 'payable', dueDate: '2026-09-30' as ISODate, lastAllocationDate: '2026-09-25' as ISODate }),
      settled({ direction: 'payable', dueDate: '2026-08-30' as ISODate, lastAllocationDate: '2026-08-29' as ISODate }),
      settled({ direction: 'payable', dueDate: '2026-07-30' as ISODate, lastAllocationDate: '2026-07-28' as ISODate }),
    ];
    expect(partyLagStats(rows, 'in').overall).toBeNull();
    expect(partyLagStats(rows, 'out').overall?.median).toBe(-2);
  });

  it('never measures a bill that is not closed', () => {
    const rows = [
      settled({ status: 'open', outstanding: 500 }),
      settled({ status: 'open', outstanding: 500, dueDate: '2026-08-01' as ISODate }),
      settled({ status: 'write-off', dueDate: '2026-07-01' as ISODate }),
    ];
    expect(partyLagStats(rows, 'in').overall).toBeNull();
    expect(partyLagStats(rows.map((row) => ({ ...row, lastAllocationDate: undefined })), 'in').overall).toBeNull();
  });
});

describe('a plan row that repeats (P-096)', () => {
  it('lands a monthly plan on the same day of each month', () => {
    const dates = cashPlanOccurrences(plan({ anchor: '2026-11-05' as ISODate }), '2026-11-26' as ISODate, '2027-02-28' as ISODate);
    expect(dates).toEqual(['2026-12-05', '2027-01-05', '2027-02-05']);
  });

  it('steps a quarterly plan three months at a time from its anchor', () => {
    const dates = cashPlanOccurrences(
      plan({ cadence: 'quarterly', anchor: '2026-11-15' as ISODate }),
      '2026-11-26' as ISODate,
      '2027-05-31' as ISODate,
    );
    expect(dates).toEqual(['2027-02-15', '2027-05-15']);
  });

  it('pulls a day-of-month the month does not have back to its last day, the way a bank does', () => {
    const dates = cashPlanOccurrences(
      plan({ anchor: '2026-12-31' as ISODate }),
      '2026-12-26' as ISODate,
      '2027-03-31' as ISODate,
    );
    expect(dates).toEqual(['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31']);
  });

  it('treats a one-off as exactly one date, inside the window or not at all', () => {
    const once = plan({ cadence: 'once', anchor: '2027-01-20' as ISODate });
    expect(cashPlanOccurrences(once, '2026-12-26' as ISODate, '2027-03-31' as ISODate)).toEqual(['2027-01-20']);
    expect(cashPlanOccurrences(once, '2027-02-01' as ISODate, '2027-03-31' as ISODate)).toEqual([]);
  });
});

describe('money the books have already decided (path A)', () => {
  it('projects a receipt whose banking day has not arrived, on the cheque date', () => {
    const dataset = books({
      vouchers: [
        receipt({ id: 'r-future', date: '2026-11-24' as ISODate, cheque: { number: '004599', date: '2026-12-12' as ISODate } }),
      ],
    });
    const projection = run(dataset);
    const item = projection.items.find((row) => row.source === 'booked');
    expect(item?.date).toBe('2026-12-12');
    expect(item?.direction).toBe('in');
    expect(item?.amount).toBe(1180);
    expect(item?.confidence).toBe('measured');
    expect(item?.detail).toContain('chq 004599');
    // A cheque already banked is not a future movement, and it says so under the chart.
    const bounced = books({
      vouchers: [
        receipt({ id: 'r-cancel', date: '2026-11-24' as ISODate, cheque: { number: '004600', date: '2026-12-12' as ISODate, status: 'cancelled' } }),
      ],
    });
    const second = run(bounced);
    expect(second.items.filter((row) => row.source === 'booked')).toHaveLength(0);
    expect(second.excluded.blockedInstruments).toEqual({ count: 1, value: 1180 });
  });

  it('leaves money that has already moved in the opening balance instead of projecting it', () => {
    const dataset = books({ vouchers: [receipt({ id: 'r-past', date: '2026-11-20' as ISODate })] });
    const projection = run(dataset);
    expect(projection.items.filter((row) => row.source === 'booked')).toHaveLength(0);
    expect(projection.opening).toBe(cashBalanceAt(dataset, TODAY));
    expect(projection.opening).toBe(1180);
  });

  it('never projects a contra, because the same rupee would be counted on both sides', () => {
    const dataset = books({
      vouchers: [
        voucher({
          id: 'c-1',
          type: 'contra',
          number: 'CON/2026-27/0001',
          date: '2026-12-01' as ISODate,
          subtotal: 5000,
          cgst: 0,
          sgst: 0,
          total: 5000,
          lines: [line({ ledgerName: 'Cash', taxable: 5000, gstRate: 0, hsn: undefined })],
        }),
      ],
    });
    const projection = run(dataset);
    expect(projection.items).toHaveLength(0);
  });
});

describe('the bill list, without counting a rupee twice (path B)', () => {
  it('takes a settled cheque off the receivable it was allotted to', () => {
    const dataset = books({
      vouchers: [
        invoice('SAL/2026-27/0101', '2026-12-10'),
        receipt({
          id: 'r-settle',
          number: 'RCP/2026-27/0101',
          date: '2026-12-05' as ISODate,
          cheque: { number: '004700', date: '2026-12-05' as ISODate },
          allocations: [
            { billType: 'invoice', refNumber: 'SAL/2026-27/0101', refDate: '2026-11-01' as ISODate, amount: 1180 },
          ],
        }),
      ],
    });
    const projection = run(dataset);
    // The bill no longer appears: the cheque the books already hold consumed it.
    expect(projection.items.filter((row) => row.source === 'bills')).toHaveLength(0);
    const booked = projection.items.find((row) => row.source === 'booked');
    expect(booked?.amount).toBe(1180);
    expect(projection.totals.in).toBe(1180);
    expect(booked?.basis).toContain('already settled');
    // The GST on that invoice is still owed, and is projected on its own date.
    expect(projection.items.find((row) => row.source === 'gst')?.amount).toBe(180);
  });

  it('still projects a settlement whose cheque has not yet been banked', () => {
    const dataset = books({
      vouchers: [
        invoice('SAL/2026-27/0102', '2026-12-10'),
        receipt({
          id: 'r-today',
          number: 'RCP/2026-27/0102',
          date: '2026-11-24' as ISODate,
          cheque: { number: '004701', date: '2026-12-20' as ISODate },
          allocations: [
            { billType: 'invoice', refNumber: 'SAL/2026-27/0102', refDate: '2026-11-01' as ISODate, amount: 1180 },
          ],
        }),
      ],
    });
    const projection = run(dataset);
    const booked = projection.items.find((row) => row.source === 'booked');
    // The voucher was entered on the 24th; the bank moves the money on the 20th.
    expect(booked?.date).toBe('2026-12-20');
    expect(projection.items.filter((row) => row.source === 'bills')).toHaveLength(0);
  });

  it('projects what is still outstanding, and says which lag it used', () => {
    const dataset = books({
      vouchers: [
        // Two settled bills give the party a measured behaviour of +4 days.
        invoice('SAL/2026-27/0001', '2026-09-30', { date: '2026-09-01' as ISODate }),
        receipt({ id: 'r-a', number: 'RCP/01', date: '2026-10-04' as ISODate, allocations: [{ billType: 'invoice', refNumber: 'SAL/2026-27/0001', refDate: '2026-09-01' as ISODate, amount: 1180 }] }),
        invoice('SAL/2026-27/0002', '2026-10-31', { date: '2026-10-01' as ISODate }),
        receipt({ id: 'r-b', number: 'RCP/02', date: '2026-11-04' as ISODate, allocations: [{ billType: 'invoice', refNumber: 'SAL/2026-27/0002', refDate: '2026-10-01' as ISODate, amount: 1180 }] }),
        // The open bill is the one being projected.
        invoice('SAL/2026-27/0003', '2026-12-20', { date: '2026-12-01' as ISODate }),
      ],
    });
    const projection = run(dataset);
    const item = projection.items.find((row) => row.source === 'bills');
    expect(item?.confidence).toBe('measured');
    expect(item?.date).toBe('2026-12-24');
    expect(item?.basis).toContain('measured from 2 settled bills');
    expect(item?.amount).toBe(1180);
  });

  it('falls back to the scenario assumption for a party with no history', () => {
    const dataset = books({ vouchers: [invoice('SAL/2026-27/0021', '2026-12-20', { date: '2026-12-01' as ISODate })] });
    expect(run(dataset, { assumptions: { receivableLagDays: 0 } }).items.find((row) => row.source === 'bills')?.date).toBe('2026-12-20');
    const late = run(dataset, { assumptions: { receivableLagDays: 10 } }).items.find((row) => row.source === 'bills');
    expect(late?.date).toBe('2026-12-30');
    expect(late?.confidence).toBe('assumed');
    expect(late?.basis).toContain('from the scenario assumption');
  });

  it('does not project a bill whose due date the firm has already missed at a date it has missed', () => {
    const dataset = books({ vouchers: [invoice('SAL/2026-27/0031', '2026-10-15', { date: '2026-10-01' as ISODate })] });
    const item = run(dataset).items.find((row) => row.source === 'bills');
    expect(item?.date).toBe('2026-11-26');
    expect(item?.basis).toContain('Overdue since 2026-10-15');
  });

  it('counts what it refuses instead of dropping it', () => {
    const dataset = books({
      vouchers: [
        invoice('SAL/2026-27/0041', '2026-12-10', { deleteReason: 'Written off after arbitration' }),
        invoice('SAL/2026-27/0042', '2026-12-12', { narration: 'Amount under dispute with the buyer' }),
        // Cash received with nothing to allot it against: not a future inflow.
        receipt({ id: 'r-adv', number: 'RCP/2026-27/0042', date: '2026-11-10' as ISODate, total: 5000, subtotal: 5000, lines: [line({ ledgerName: 'Bank', taxable: 5000, gstRate: 0, hsn: undefined })] }),
        // A supplier document the firm owes.
        voucher({ id: 'v-pur', type: 'purchase', number: 'PUR/2026-27/0043', date: '2026-11-18' as ISODate, partyName: 'Rajesh Fabric Mills', dueDate: '2026-12-18' as ISODate, subtotal: 2000, cgst: 180, sgst: 180, total: 2360 }),
      ],
    });
    const projection = run(dataset);
    expect(projection.excluded.writtenOff).toEqual({ count: 1, value: 1180 });
    expect(projection.excluded.frozen).toEqual({ count: 1, value: 1180 });
    expect(projection.excluded.advances).toEqual({ count: 1, value: 5000 });
    const out = projection.items.find((row) => row.source === 'bills' && row.direction === 'out');
    expect(out?.amount).toBe(2360);
    expect(out?.party).toBe('Rajesh Fabric Mills');
  });

  it('takes a bad-debt cover off inflows and never off outflows', () => {
    const dataset = books({
      vouchers: [
        invoice('SAL/2026-27/0051', '2026-12-10'),
        voucher({ id: 'v-pur2', type: 'purchase', number: 'PUR/2026-27/0051', date: '2026-11-18' as ISODate, partyName: 'Rajesh Fabric Mills', dueDate: '2026-12-18' as ISODate, subtotal: 2000, cgst: 180, sgst: 180, total: 2360 }),
      ],
    });
    const projection = run(dataset, { assumptions: { badDebtPercent: 25 } });
    const inflow = projection.items.find((row) => row.source === 'bills' && row.direction === 'in');
    const outflow = projection.items.find((row) => row.source === 'bills' && row.direction === 'out');
    expect(inflow?.amount).toBe(885);
    expect(outflow?.amount).toBe(2360);
    // A 100 % cover is a decision to expect nothing, not a negative receivable.
    expect(run(dataset, { assumptions: { badDebtPercent: 100 } }).items.filter((row) => row.source === 'bills' && row.direction === 'in')).toHaveLength(0);
  });
});

describe('salaries (path C)', () => {
  it('projects net pay at month end and the deducted amounts on their own date', () => {
    const dataset = books({ employees: [employee()] });
    const projection = run(dataset, { months: 2 });
    const net = projection.items.find((row) => row.id === `pr-${TODAY.slice(0, 7)}`);
    expect(net?.amount).toBe(42000);
    expect(net?.date).toBe('2026-11-30');
    expect(net?.confidence).toBe('assumed');
    const charges = projection.items.find((row) => row.id === `pf-${TODAY.slice(0, 7)}`);
    expect(charges?.amount).toBe(8000);
    expect(charges?.date).toBe('2026-12-15');
  });

  it('skips a month somebody has already paid, and counts an employee who has not joined yet', () => {
    const payVoucher = voucher({
      id: 'v-pay',
      type: 'payment',
      number: 'PAY/2026-27/0011',
      date: '2026-11-24' as ISODate,
      subtotal: 42000,
      cgst: 0,
      sgst: 0,
      total: 42000,
      paymentMode: 'bank',
      lines: [line({ ledgerName: 'Bank', taxable: 42000, gstRate: 0, hsn: undefined })],
    });
    const dataset = books({
      employees: [employee(), employee({ id: 'emp-2', name: 'Feroz K', joinDate: '2027-01-15' as ISODate })],
      vouchers: [payVoucher],
      salaryRuns: [
        {
          id: 'sr-11',
          clientId: 'cl-1',
          month: '2026-11',
          processedAt: '2026-11-30T10:00:00.000Z',
          lines: [],
          totalGross: 50000,
          totalPf: 3000,
          totalTds: 5000,
          totalNet: 42000,
          voucherId: payVoucher.id,
        },
      ],
    });
    const projection = run(dataset, { months: 3 });
    expect(projection.items.find((row) => row.id === 'pr-2026-11')).toBeUndefined();
    // December still has one employee; January has both.
    expect(projection.items.find((row) => row.id === 'pr-2026-12')?.detail).toBe('1 employee');
    expect(projection.items.find((row) => row.id === 'pr-2027-01')?.detail).toBe('2 employees');
    expect(projection.items.find((row) => row.id === 'pr-2027-01')?.amount).toBe(84000);
  });

  it('still projects a salary run whose pay voucher is dated ahead of today', () => {
    // A run raised on the 30th has not taken money out of the bank yet on the 25th, so the
    // projection has to keep the outflow — otherwise the month looks paid for twice over.
    const payVoucher = voucher({
      id: 'v-pay-future',
      type: 'payment',
      number: 'PAY/2026-27/0012',
      date: '2026-11-30' as ISODate,
      subtotal: 42000,
      cgst: 0,
      sgst: 0,
      total: 42000,
      paymentMode: 'bank',
      lines: [line({ ledgerName: 'Bank', taxable: 42000, gstRate: 0, hsn: undefined })],
    });
    const dataset = books({
      employees: [employee()],
      vouchers: [payVoucher],
      salaryRuns: [
        {
          id: 'sr-12',
          clientId: 'cl-1',
          month: '2026-11',
          processedAt: '2026-11-24T10:00:00.000Z',
          lines: [],
          totalGross: 50000,
          totalPf: 3000,
          totalTds: 5000,
          totalNet: 42000,
          voucherId: payVoucher.id,
        },
      ],
    });
    const projection = run(dataset, { months: 2 });
    expect(projection.items.find((row) => row.id === 'pr-2026-11')).toBeTruthy();
    // November net + its deposit + December net. December's deposit falls past the horizon and
    // is not invented into the sheet.
    expect(projection.items.filter((row) => row.source === 'payroll')).toHaveLength(3);
  });

  it('invents nothing for a firm with no payroll', () => {
    expect(run(books()).items.filter((row) => row.source === 'payroll')).toHaveLength(0);
  });
});

describe('GST the firm owes (path D)', () => {
  const april = invoice('SAL/2026-27/0201', '2026-04-30', { date: '2026-04-10' as ISODate });

  it('projects the net liability of a closed month from the same summary the return is filed from', () => {
    const projection = run(books({ vouchers: [april] }));
    const item = projection.items.find((row) => row.source === 'gst');
    expect(item?.amount).toBe(180);
    expect(item?.direction).toBe('out');
    expect(item?.detail).toBe('GSTR-3B April 2026');
    expect(item?.confidence).toBe('measured');
  });

  it('honours a payment stamp: settled money is not projected again', () => {
    const dataset = books({
      vouchers: [april],
      gstFilings: [{ period: '2026-04', gstr3b: { filedAt: '2026-05-19T10:00:00.000Z', ackNumber: '12000000000000', paid: 180 } }],
    });
    expect(run(dataset).items.find((row) => row.source === 'gst')).toBeUndefined();

    const partial = books({
      vouchers: [april],
      gstFilings: [{ period: '2026-04', gstr3b: { filedAt: '2026-05-19T10:00:00.000Z', paid: 100 } }],
    });
    const item = run(partial).items.find((row) => row.source === 'gst');
    expect(item?.amount).toBe(80);
    expect(item?.basis).toContain('Filed with a payment of 100.00');
  });
});

describe('the plan book (path E)', () => {
  it('projects each occurrence and skips a paused plan out loud', () => {
    const dataset = books({
      cashPlans: [
        plan({ id: 'cp-emi' }),
        plan({ id: 'cp-rent', name: 'Warehouse rent', amount: 25000, anchor: '2026-11-01' as ISODate, active: false }),
        plan({ id: 'cp-div', name: 'Dividend instalment', direction: 'in', amount: 10000, cadence: 'once', anchor: '2027-01-10' as ISODate }),
        plan({ id: 'cp-old', name: 'Old one-off', cadence: 'once', anchor: '2026-02-02' as ISODate }),
      ],
    });
    const projection = run(dataset, { months: 3 });
    const emi = projection.items.filter((row) => row.detail === 'Term loan EMI');
    // A three-month horizon struck on 2026-11-25 ends on 2027-01-31, so February's instalment
    // is not this sheet's business.
    expect(emi.map((row) => row.date)).toEqual(['2026-12-05', '2027-01-05']);
    expect(emi[0].basis).toContain('Monthly plan from 2026-11-05');
    expect(projection.items.find((row) => row.detail === 'Warehouse rent')).toBeUndefined();
    expect(projection.excluded.pausedPlans).toBe(1);
    expect(projection.items.find((row) => row.detail === 'Dividend instalment')?.direction).toBe('in');
    expect(projection.excluded.stalePlanRows).toBe(1);
  });
});

describe('orders, which are wishes (path F)', () => {
  it('stays out of the projection until the scenario asks for it', () => {
    const dataset = books({ orders: [order()] });
    expect(run(dataset).items.filter((row) => row.source === 'order')).toHaveLength(0);
    const item = run(dataset, { assumptions: { includeUnbilledOrders: true } }).items.find((row) => row.source === 'order');
    expect(item?.amount).toBe(40000);
    expect(item?.confidence).toBe('assumed');
    expect(item?.basis).toContain('An order is a wish, not a receivable');
  });

  it('nets what has already been raised against the order', () => {
    const dataset = books({
      orders: [order({ id: 'or-2' })],
      vouchers: [voucher({ id: 'v-bill', number: 'SAL/2026-27/0090', date: '2026-11-22' as ISODate, orderId: 'or-2', total: 15000 })],
    });
    const item = run(dataset, { assumptions: { includeUnbilledOrders: true } }).items.find((row) => row.source === 'order');
    expect(item?.amount).toBe(25000);
    // A closed or cancelled order is history, not a wish.
    const done = books({ orders: [order({ id: 'or-3', status: 'closed' })] });
    expect(run(done, { assumptions: { includeUnbilledOrders: true } }).items.filter((row) => row.source === 'order')).toHaveLength(0);
  });
});

describe('the arithmetic of the sheet (P-096 rule 3)', () => {
  const busy = () =>
    books({
      employees: [employee()],
      vouchers: [
        invoice('SAL/2026-27/0301', '2026-12-10'),
        voucher({ id: 'v-p3', type: 'purchase', number: 'PUR/2026-27/0301', date: '2026-11-18' as ISODate, partyName: 'Rajesh Fabric Mills', dueDate: '2026-12-15' as ISODate, subtotal: 2000, cgst: 180, sgst: 180, total: 2360 }),
        receipt({ id: 'r-f2', date: '2026-11-20' as ISODate }),
        // Money the firm has already committed, with a banking day still ahead: this is the
        // projection's only wholly measured inflow.
        receipt({
          id: 'r-f3',
          number: 'RCP/2026-27/0301',
          date: '2026-11-24' as ISODate,
          cheque: { number: '004801', date: '2026-12-08' as ISODate },
        }),
      ],
      cashPlans: [plan({ id: 'cp-emi' })],
      orders: [order()],
      gstFilings: [],
    });

  it('keeps every month\'s opening equal to the last month\'s closing', () => {
    const projection = run(busy(), { months: 4, assumptions: { includeUnbilledOrders: true } });
    expect(projection.buckets).toHaveLength(4);
    projection.buckets.forEach((bucket, index) => {
      expect(bucket.closing).toBeCloseTo(round(bucket.opening + bucket.in - bucket.out), 2);
      expect(bucket.net).toBeCloseTo(round(bucket.in - bucket.out), 2);
      if (index > 0) expect(bucket.opening).toBe(projection.buckets[index - 1].closing);
    });
    expect(projection.totals.closing).toBe(projection.buckets[3].closing);
    expect(projection.totals.in).toBeCloseTo(round(projection.buckets.reduce((s, b) => s + b.in, 0)), 2);
  });

  it('sorts the movements by day and names a source for every one', () => {
    const projection = run(busy(), { months: 4 });
    const dates = projection.items.map((row) => row.date);
    expect([...dates].sort()).toEqual(dates);
    for (const item of projection.items) {
      expect(SOURCE_RULES[item.source]).toBeTruthy();
      expect(item.amount).toBeGreaterThan(0);
      expect(item.basis.length).toBeGreaterThan(12);
    }
  });

  it('breaks a month down into the sources that move it', () => {
    const projection = run(busy(), { months: 3 });
    const december = projection.buckets.find((row) => row.period === '2026-12');
    expect(december?.sources.map((row) => row.source)).toEqual(expect.arrayContaining(['bills', 'plan', 'payroll']));
    const firstMonth = projection.buckets[0];
    expect(firstMonth.from).toBe(TODAY);
    expect(firstMonth.label).toContain('(from the 1st)');
  });

  it('says how much of the forecast is measured rather than assumed', () => {
    const projection = run(busy(), { months: 3 });
    const total = projection.items.reduce((sum, row) => sum + row.amount, 0);
    expect(projection.coverage.measured + projection.coverage.assumed).toBeCloseTo(round(total), 2);
    expect(projection.coverage.measured).toBeGreaterThan(0);
  });

  it('finds the worst month and the first day the balance goes under the minimum', () => {
    const projection = run(busy(), { months: 3 });
    const lowest = Math.min(...projection.buckets.map((row) => row.closing));
    expect(projection.worst.closing).toBe(lowest);
    // Salaries land on the 30th against an opening the books overstate by a post-dated cheque.
    expect(projection.booksOpening).toBe(2360);
    expect(projection.unbankedAdjustment).toBe(1180);
    expect(projection.opening).toBe(1180);
    expect(projection.breach?.date).toBe('2026-11-30');
    expect(projection.breach?.days).toBe(5);
    expect(projection.breach?.shortfall).toBeGreaterThan(0);
    expect(projectionHeadline(projection)).toContain('falls below the minimum');

    // Raise the minimum and the breach cannot move later than it already was.
    const tight = run(busy(), { months: 3, assumptions: { minCashBalance: 60000 } });
    expect(tight.breach!.date <= projection.breach!.date).toBe(true);

    // A firm with money in and nothing to pay has no breach to report.
    const calm = run(books({ vouchers: [receipt({ id: 'r-past2', date: '2026-11-20' as ISODate })] }), { months: 3 });
    expect(calm.breach).toBeNull();
    expect(projectionHeadline(calm)).toContain('stays above the minimum');
  });

  it('clamps the horizon to something a screen can show', () => {
    expect(run(busy(), { months: 0 }).buckets).toHaveLength(1);
    expect(run(busy(), { months: 999 }).buckets).toHaveLength(MAX_PROJECTION_MONTHS);
    expect(run(busy()).buckets).toHaveLength(3);
  });

  it('carries the basis line so a scenario\'s projection can be told apart', () => {
    expect(run(busy(), { basis: 'Management reading — drafts posted' }).basis).toContain('Management reading');
    expect(run(busy()).basis).toBe('Books as posted');
  });

  it('writes an export whose totals are the same numbers the screen showed', () => {
    const projection = run(busy(), { months: 2 });
    const rows = cashProjectCsv(projection);
    expect(rows[0][0]).toBe('Cash-flow projection');
    // The opening line is the corrected one, and the correction is written next to it so the
    // workbook agrees with the screen instead of quietly differing by a cheque.
    expect(rows.some((row) => row[0] === 'Opening cash and bank' && row[1] === projection.opening)).toBe(true);
    expect(rows.some((row) => row[0] === 'Ledger showed' && row[1] === projection.booksOpening)).toBe(true);
    const monthHeader = rows.findIndex((row) => row[0] === 'Month');
    expect(rows[monthHeader]).toEqual(['Month', 'Opening', 'In', 'Out', 'Net', 'Closing']);
    expect(rows.slice(monthHeader + 1, monthHeader + 1 + projection.buckets.length).at(-1)?.slice(0, 6)).toEqual(
      projection.buckets.at(-1) ? [
        projection.buckets.at(-1)!.label,
        projection.buckets.at(-1)!.opening,
        projection.buckets.at(-1)!.in,
        projection.buckets.at(-1)!.out,
        projection.buckets.at(-1)!.net,
        projection.buckets.at(-1)!.closing,
      ] : [],
    );
    const movementHeader = rows.findIndex((row) => row[0] === 'Date');
    expect(rows.slice(movementHeader + 1, movementHeader + 1 + projection.items.length)).toHaveLength(projection.items.length);
    expect(rows.find((row) => row[0] === 'Written off')).toBeTruthy();
    // Nothing was invented for a movement the sheet refused to count.
    expect(rows.some((row) => row[0] === 'Documents held for approval')).toBe(true);
  });
});

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
