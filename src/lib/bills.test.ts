import { describe, expect, it } from 'vitest';
import type { ErpDataset, LedgerAccount, Voucher } from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { emptyDataset } from '@/lib/dataset';
import {
  ADVANCE_REF,
  ALLOCATION_TOLERANCE,
  DEFAULT_AGEING_BANDS,
  DEFAULT_CREDIT_DAYS,
  ON_ACCOUNT_REF,
  ageBuckets,
  ageingAdvances,
  ageingCsvRows,
  applyAllocation,
  bandKeysFor,
  billsCsvRows,
  buildBills,
  creditExposure,
  partyOutstanding,
  planAllocation,
  rule37ACandidates,
  settleAmount,
  sortForAllocation,
  type BillRow,
} from '@/lib/bills';

function voucher(patch: Partial<Voucher> & { id: string; type: Voucher['type'] }): Voucher {
  return {
    clientId: 'cl-1',
    number: `INV/${patch.id}`,
    date: '2026-08-01',
    partyName: 'Alpha Traders',
    narration: '',
    lines: [],
    subtotal: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 0,
    createdAt: '2026-08-01T10:00:00.000Z',
    ...patch,
  };
}

function datasetWith(vouchers: Voucher[], accounts: LedgerAccount[] = []): ErpDataset {
  const base = emptyDataset('2026-11-26');
  return { ...base, vouchers, accounts: [...base.accounts, ...accounts] };
}

const AS_OF = '2026-11-26' as ISODate;

function rowsOf(dataset: ErpDataset, options: { asOf?: ISODate; ageingBasis?: 'due-date' | 'invoice-date' } = {}) {
  return buildBills(dataset, { asOf: options.asOf ?? AS_OF, ageingBasis: options.ageingBasis }).bills;
}

function bill(dataset: ErpDataset, id: string): BillRow {
  const row = rowsOf(dataset).find((item) => item.id === `bill-${id}`);
  if (!row) throw new Error(`bill for ${id} not built`);
  return row;
}

function debtor(name: string, creditLimit: number): LedgerAccount {
  return {
    id: `l-${name}`,
    name,
    group: 'Sundry Debtors',
    openingBalance: 0,
    creditLimit,
  } as unknown as LedgerAccount;
}

describe('buildBills — §20.1 the open-bill view', () => {
  it('turns a sales invoice into a receivable and a purchase into a payable', () => {
    const dataset = datasetWith([
      voucher({ id: 's1', type: 'sales', number: 'S/1', total: 11800, subtotal: 10000, igst: 1800 }),
      voucher({ id: 'p1', type: 'purchase', number: 'P/1', partyName: 'Beta Supplies', total: 5900 }),
    ]);
    const rows = rowsOf(dataset);
    expect(rows).toHaveLength(2);
    expect(bill(dataset, 's1')).toMatchObject({
      billType: 'invoice',
      kind: 'invoice',
      direction: 'receivable',
      gross: 11800,
      outstanding: 11800,
      status: 'open',
      disposition: 'full',
    });
    expect(bill(dataset, 'p1')).toMatchObject({ direction: 'payable', gross: 5900 });
  });

  it('ignores tombstoned and draft vouchers but keeps legacy unstatused ones', () => {
    const dataset = datasetWith([
      voucher({ id: 'a', type: 'sales', total: 100 }),
      voucher({ id: 'b', type: 'sales', total: 200, deleted: true }),
      voucher({ id: 'c', type: 'sales', total: 300, status: 'draft' }),
      voucher({ id: 'd', type: 'sales', total: 400, status: 'posted' }),
    ]);
    expect(rowsOf(dataset).map((row) => row.id)).toEqual(['bill-a', 'bill-d']);
  });

  it('carries a credit note as a negative receivable so party totals net down', () => {
    const dataset = datasetWith([
      voucher({ id: 's1', type: 'sales', number: 'S/1', total: 1000 }),
      voucher({
        id: 'cn1',
        type: 'credit_note',
        number: 'CN/1',
        total: 250,
        lines: [{ ledgerName: 'Sales Account', taxable: 250, gstRate: 18 }],
      }),
    ]);
    expect(bill(dataset, 's1')).toMatchObject({ direction: 'receivable', outstanding: 1000 });
    expect(bill(dataset, 'cn1')).toMatchObject({ kind: 'credit-note', gross: -250, outstanding: -250 });
    const [row] = ageBuckets(rowsOf(dataset), AS_OF);
    expect(row.total).toBe(750);
    expect(row.openCount).toBe(2);
  });

  it('carries a debit note as a negative payable so supplier totals net down', () => {
    const dataset = datasetWith([
      voucher({ id: 'p1', type: 'purchase', partyName: 'Beta Supplies', number: 'P/1', total: 10000 }),
      voucher({
        id: 'dn1',
        type: 'debit_note',
        partyName: 'Beta Supplies',
        number: 'DBN/1',
        total: 2500,
        lines: [{ ledgerName: 'Consulting services', taxable: 2118.64, gstRate: 18 }],
      }),
    ]);
    expect(bill(dataset, 'dn1')).toMatchObject({
      kind: 'debit-note',
      direction: 'payable',
      gross: -2500,
      outstanding: -2500,
    });
    const [payable] = ageBuckets(rowsOf(dataset), AS_OF, DEFAULT_AGEING_BANDS, {
      direction: 'payable',
    });
    expect(payable.total).toBe(7500);
    expect(
      partyOutstanding(rowsOf(dataset), 'Beta Supplies', { direction: 'payable' }).outstanding,
    ).toBe(7500);
  });

  it('splits a partly applied receipt into a part-billed bill and an on-account money row (§20.1 / P-077)', () => {
    const dataset = datasetWith([
      voucher({ id: 's1', type: 'sales', number: 'S/1', date: '2026-09-01', dueDate: '2026-10-01', total: 10000 }),
      voucher({
        id: 'r1',
        type: 'receipt',
        number: 'R/1',
        date: '2026-10-05',
        total: 7000,
        allocations: [{ billType: 'invoice', refNumber: 's/1', refDate: '2026-09-01', amount: 6000 }],
      }),
    ]);
    const rows = rowsOf(dataset);
    const { unallotted } = buildBills(dataset, { asOf: AS_OF });
    expect(rows.map((row) => row.id)).toEqual(['bill-s1', 'bill-r1-unallotted']);
    expect(bill(dataset, 's1')).toMatchObject({
      allocated: 6000,
      outstanding: 4000,
      status: 'part-billed',
      disposition: 'partial',
      lastAllocationDate: '2026-10-05',
    });
    expect(rows[1]).toMatchObject({
      billType: 'on-account',
      disposition: 'on-account',
      outstanding: -1000,
      number: 'R/1 (unallotted)',
    });
    expect(unallotted).toBe(1000);
  });

  it('reads an unallotted receipt as an advance once the party has no open bills', () => {
    const dataset = datasetWith([
      voucher({ id: 's1', type: 'sales', number: 'S/1', total: 10000, status: 'posted' }),
      voucher({
        id: 'r1',
        type: 'receipt',
        number: 'R/1',
        total: 10000,
        allocations: [{ billType: 'invoice', refNumber: 'S/1', refDate: '2026-08-01', amount: 10000 }],
      }),
      voucher({ id: 'r2', type: 'receipt', number: 'R/2', date: '2026-11-01', total: 2500 }),
    ]);
    const money = rowsOf(dataset).find((row) => row.billType !== 'invoice');
    expect(money).toMatchObject({ billType: 'advance', disposition: 'advance', outstanding: -2500 });
  });

  it('settles a bill within the ±₹1 tolerance instead of leaving a rupee open', () => {
    const dataset = datasetWith([
      voucher({ id: 's1', type: 'sales', number: 'S/1', total: 1000 }),
      voucher({
        id: 'r1',
        type: 'receipt',
        number: 'R/1',
        total: 999.4,
        allocations: [{ billType: 'invoice', refNumber: 'S/1', refDate: '2026-08-01', amount: 999.4 }],
      }),
    ]);
    expect(bill(dataset, 's1')).toMatchObject({ status: 'settled', outstanding: 0 });
    expect(ALLOCATION_TOLERANCE).toBe(1);
  });

  it('freezes a disputed bill and marks a bill carrying a reason as a write-off', () => {
    const dataset = datasetWith([
      voucher({ id: 's1', type: 'sales', total: 1000, narration: 'Goods under dispute, held' }),
      voucher({ id: 's2', type: 'sales', number: 'S/2', total: 500, deleted: true, deleteReason: 'Bad debt' }),
      voucher({ id: 's3', type: 'sales', number: 'S/3', total: 700, deleteReason: 'Written off as bad debt' }),
    ]);
    expect(bill(dataset, 's1')).toMatchObject({ status: 'frozen', frozenReason: 'Under dispute' });
    expect(bill(dataset, 's3')).toMatchObject({ status: 'write-off', writeOffReason: 'Written off as bad debt' });
    // A tombstone never reaches the register at all.
    expect(rowsOf(dataset).map((row) => row.id)).not.toContain('bill-s2');
  });
});

describe('ageing — §20.4', () => {
  const rowAged = (age: number) => {
    const date = new Date(Date.UTC(2026, 10, 26));
    date.setUTCDate(date.getUTCDate() - age);
    const invoiceDate = date.toISOString().slice(0, 10) as ISODate;
    return buildBills(
      datasetWith([voucher({ id: 'v', type: 'sales', number: 'S/1', date: invoiceDate, total: 1000 })]),
      { asOf: AS_OF },
    ).bills[0];
  };

  it('bands sit on the documented edges 30/60/90/180', () => {
    expect(DEFAULT_AGEING_BANDS).toEqual([30, 60, 90, 180]);
    expect(bandKeysFor()).toEqual(['0-30', '31-60', '61-90', '91-180', '>180']);
    const edges: [number, string][] = [
      [30, '0-30'],
      [31, '31-60'],
      [60, '31-60'],
      [61, '61-90'],
      [90, '61-90'],
      [91, '91-180'],
      [180, '91-180'],
      [181, '>180'],
    ];
    for (const [age, band] of edges) expect(rowAged(age).band).toBe(band);
    // A bill dated today is not yet ageing, and one not yet due says so.
    expect(rowAged(0).band).toBe('0-30');
  });

  it('ages on the due date by default and on the invoice date when asked', () => {
    const dataset = datasetWith([
      voucher({ id: 'v', type: 'sales', number: 'S/1', date: '2026-05-01', dueDate: '2026-05-31', total: 1000 }),
    ]);
    expect(bill(dataset, 'v')).toMatchObject({ ageDays: 179, dueDateSource: 'voucher' });
    expect(buildBills(dataset, { asOf: AS_OF, ageingBasis: 'invoice-date' }).bills[0].ageDays).toBe(209);
  });

  it('falls back to the credit-days window when the invoice carries no due date', () => {
    const dataset = datasetWith([voucher({ id: 'v', type: 'sales', date: '2026-11-20', total: 500 })]);
    const row = bill(dataset, 'v');
    expect(DEFAULT_CREDIT_DAYS).toBe(30);
    // The projected due date is shown, but with no terms on the bill the ageing
    // anchor is the invoice date (§20.4), so it is six days old already.
    expect(row).toMatchObject({ dueDate: '2026-12-20', dueDateSource: 'credit-days', ageDays: 6, band: '0-30' });
  });

  it('says Not due while the bill is still inside its credit period', () => {
    const dataset = datasetWith([
      voucher({ id: 'v', type: 'sales', number: 'S/1', date: '2026-11-20', dueDate: '2026-12-20', total: 500 }),
    ]);
    expect(bill(dataset, 'v')).toMatchObject({ band: 'Not due', ageDays: 0 });
  });

  it('builds the party × band matrix and flags the credit limit', () => {
    const dataset = datasetWith(
      [
        voucher({ id: 'a1', type: 'sales', partyName: 'Alpha', number: 'A/1', date: '2026-04-01', dueDate: '2026-05-01', total: 5000 }),
        voucher({ id: 'a2', type: 'sales', partyName: 'Alpha', number: 'A/2', date: '2026-11-01', dueDate: '2026-11-20', total: 2000 }),
        voucher({ id: 'b1', type: 'sales', partyName: 'Beta', number: 'B/1', date: '2026-08-01', dueDate: '2026-09-10', total: 1500 }),
        voucher({ id: 'c1', type: 'purchase', partyName: 'Alpha', number: 'C/1', total: 9000 }),
      ],
      [debtor('Alpha', 6000)],
    );
    const bills = rowsOf(dataset);
    const receivable = ageBuckets(bills, AS_OF, DEFAULT_AGEING_BANDS, { creditLimits: { Alpha: 6000 } });
    expect(receivable.map((row) => row.partyName)).toEqual(['Alpha', 'Beta']);
    const alpha = receivable[0];
    expect(alpha.total).toBe(7000);
    expect(alpha.overLimit).toBe(true);
    expect(alpha.bands['>180']).toBe(5000);
    expect(alpha.bands['61-90']).toBe(0);
    expect(alpha.openCount).toBe(2);
    // Payables are a separate matrix row for the same party.
    const payable = ageBuckets(bills, AS_OF, DEFAULT_AGEING_BANDS, { direction: 'payable' });
    expect(payable.map((row) => row.partyName)).toEqual(['Alpha']);
    expect(ageingCsvRows(receivable)[0]).toEqual([
      'Party',
      'Side',
      '0-30',
      '31-60',
      '61-90',
      '91-180',
      '>180',
      'Not due',
      'Total',
      'Overdue',
      'Open bills',
      'Credit limit',
      'Over limit',
    ]);
    expect(ageingCsvRows(receivable)[1].slice(0, 2)).toEqual(['Alpha', 'receivable']);
    expect(billsCsvRows(bills.filter((row) => row.partyName === 'Beta'))[1]).toEqual([
      'Beta',
      'B/1',
      '2026-08-01',
      '2026-09-10',
      'voucher',
      'full',
      'open',
      1500,
      0,
      1500,
      77,
      '61-90',
    ]);
  });

  it('leaves the advance rows out of the matrix when the desk wants bills only', () => {
    const dataset = datasetWith([
      voucher({ id: 's1', type: 'sales', number: 'S/1', date: '2026-10-01', dueDate: '2026-10-31', total: 4000 }),
      voucher({ id: 'r1', type: 'receipt', number: 'R/1', date: '2026-11-01', total: 1000 }),
    ]);
    const bills = rowsOf(dataset);
    const withAdvances = ageBuckets(bills, AS_OF)[0];
    const billsOnly = ageBuckets(bills, AS_OF, DEFAULT_AGEING_BANDS, { includeAdvances: false })[0];
    expect(withAdvances.total).toBe(3000);
    expect(withAdvances.bands['0-30']).toBe(3000);
    expect(billsOnly.total).toBe(4000);
    expect(billsOnly.bands['0-30']).toBe(4000);
    expect(partyOutstanding(bills, 'Alpha Traders')).toMatchObject({
      outstanding: 3000,
      advances: 1000,
      overdue: 4000,
      openCount: 1,
    });
  });
});

describe('allocation methods — §20.2 / UI-340', () => {
  const base: Voucher[] = [
    voucher({ id: 'old', type: 'sales', number: 'S/1', date: '2026-05-01', dueDate: '2026-05-31', total: 4000 }),
    voucher({ id: 'mid', type: 'sales', number: 'S/2', date: '2026-07-01', dueDate: '2026-07-31', total: 3000 }),
    voucher({ id: 'new', type: 'sales', number: 'S/3', date: '2026-10-01', dueDate: '2026-10-31', total: 2000 }),
    voucher({
      id: 'cn',
      type: 'credit_note',
      number: 'CN/1',
      date: '2026-09-01',
      dueDate: '2026-09-15',
      total: 500,
      lines: [{ ledgerName: 'Sales Account', taxable: 500, gstRate: 18 }],
    }),
  ];
  const bills = buildBills(datasetWith(base), { asOf: AS_OF }).bills;
  const receipt = voucher({ id: 'r9', type: 'receipt', number: 'R/9', date: AS_OF, total: 4200 });

  it('consumes credit notes before invoices under FIFO', () => {
    expect(sortForAllocation(bills, 'fifo').map((row) => row.number)).toEqual(['CN/1', 'S/1', 'S/2', 'S/3']);
  });

  it('reverses the invoice order under LIFO and orders by invoice date under by-date', () => {
    expect(sortForAllocation(bills, 'lifo').map((row) => row.number)).toEqual(['CN/1', 'S/3', 'S/2', 'S/1']);
    expect(sortForAllocation(bills, 'by-date').map((row) => row.number)).toEqual(['CN/1', 'S/1', 'S/2', 'S/3']);
    expect(sortForAllocation(bills, 'draft')).toEqual(sortForAllocation(bills, 'fifo'));
  });

  it('returns nothing for an unknown specific reference so it can fall to on-account', () => {
    expect(sortForAllocation(bills, 'specific', 'S/99')).toEqual([]);
    expect(sortForAllocation(bills, 'specific', 's/2').map((row) => row.number)).toEqual(['S/2']);
  });

  it('applies a receipt across bills in the chosen order', () => {
    const plan = planAllocation(receipt, bills, 4200, 'fifo');
    expect(plan.picked.map((row) => [row.number, row.amount])).toEqual([
      ['CN/1', 500],
      ['S/1', 3700],
    ]);
    expect(plan).toMatchObject({ applied: 4200, residual: 0, overAllocated: false });
    expect(plan.allocations).toHaveLength(2);
  });

  it('stores the surplus as an on-account row so the allocations add back up', () => {
    const plan = planAllocation(receipt, bills, 99999, 'fifo');
    expect(plan.applied).toBe(9500);
    expect(plan.residual).toBe(90499);
    expect(plan.residualKind).toBe('on-account');
    expect(plan.allocations.at(-1)).toMatchObject({ billType: 'on-account', refNumber: ON_ACCOUNT_REF, amount: 90499 });
  });

  it('calls the whole receipt an advance when nothing is open', () => {
    const plan = planAllocation(receipt, [], 1500, 'fifo');
    expect(plan).toMatchObject({ applied: 0, residual: 1500, residualKind: 'advance' });
    // The remainder is still stored as a row, so the allocations add back up to
    // the money being settled (§20.2).
    expect(plan.allocations).toEqual([
      { billType: 'advance', refNumber: ADVANCE_REF, refDate: AS_OF, amount: 1500 },
    ]);
    expect(plan.picked).toEqual([]);
  });

  it('hands the voucher exactly the BillAllocation rows it stores (P-077)', () => {
    // FIFO: the credit note first, then the oldest due date, and every row names
    // the bill it consumed with that bill's own invoice date.
    expect(applyAllocation(receipt, bills, 4200, 'fifo')).toEqual([
      { billType: 'invoice', refNumber: 'CN/1', refDate: '2026-09-01', amount: 500 },
      { billType: 'invoice', refNumber: 'S/1', refDate: '2026-05-01', amount: 3700 },
    ]);
    // By-due-date orders the same way here because the due dates are in the same
    // sequence as the invoice dates; the newest-first method does not.
    expect(applyAllocation(receipt, bills, 4200, 'lifo').map((row) => row.refNumber)).toEqual([
      'CN/1',
      'S/3',
      'S/2',
    ]);
    // The same call twice is the same answer — the maths is deterministic.
    expect(applyAllocation(receipt, bills, 4200, 'fifo')).toEqual(
      applyAllocation(receipt, bills, 4200, 'fifo'),
    );
    // Over-payment with bills open parks the remainder on account; with nothing
    // open the whole receipt is an advance.
    expect(applyAllocation(receipt, bills, 9800, 'fifo').at(-1)).toMatchObject({
      billType: 'on-account',
      refNumber: ON_ACCOUNT_REF,
      refDate: AS_OF,
      amount: 300,
    });
    expect(applyAllocation(receipt, [], 1500, 'fifo')).toEqual([
      { billType: 'advance', refNumber: ADVANCE_REF, refDate: AS_OF, amount: 1500 },
    ]);
    // Allocations always add back to the money the desk entered (§20.2).
    const sum = applyAllocation(receipt, bills, 6000, 'fifo').reduce((acc, row) => acc + row.amount, 0);
    expect(sum).toBe(6000);
  });

  it('blocks when manual picks spend more than the money entered (SPEC-130)', () => {
    const plan = planAllocation(receipt, bills, 4200, 'manual', { picks: { 'S/1': 5000 } });
    expect(plan.overAllocated).toBe(true);
    expect(plan.applied).toBe(4000);
    expect(plan.residual).toBe(200);
    expect(plan.allocations.some((row) => row.billType === 'invoice')).toBe(true);
  });

  it('defaults the Settle amount to everything overdue, or the oldest bill', () => {
    const overdue = settleAmount(bills, 'Alpha Traders', { asOf: AS_OF });
    // Everything in the window is due, and the credit note nets down the money
    // the desk has to ask for (4000 + 3000 + 2000 − 500).
    expect(overdue.amount).toBe(8500);
    expect(overdue.bills.map((row) => row.number)).toEqual(['CN/1', 'S/1', 'S/2', 'S/3']);
    const capped = settleAmount(bills, 'Alpha Traders', { limit: 1000 });
    expect(capped.amount).toBe(1000);
    const fresh = settleAmount(
      buildBills(datasetWith([voucher({ id: 'n1', type: 'sales', number: 'N/1', date: AS_OF, dueDate: '2026-12-31', total: 900 })]), { asOf: AS_OF }).bills,
      'Alpha Traders',
    );
    expect(fresh).toMatchObject({ amount: 900 });
    expect(fresh.bills.map((row) => row.number)).toEqual(['N/1']);
  });
});

describe('credit control — §20.5', () => {
  const dataset = datasetWith(
    [
      voucher({ id: 's1', type: 'sales', partyName: 'Alpha', number: 'A/1', date: '2026-04-01', dueDate: '2026-05-01', total: 9000 }),
      voucher({ id: 's2', type: 'sales', partyName: 'Alpha', number: 'A/2', date: '2026-11-20', dueDate: '2026-12-20', total: 2000 }),
      voucher({ id: 'b1', type: 'sales', partyName: 'Beta', number: 'B/1', total: 4000 }),
    ],
    [debtor('Alpha', 10000), debtor('Beta', -1)],
  );

  it('reports utilisation and the over-limit flag', () => {
    expect(creditExposure(dataset, 'Alpha', AS_OF)).toMatchObject({
      outstanding: 11000,
      overdue: 9000,
      creditLimit: 10000,
      utilisationPct: 110,
      overLimit: true,
      blocked: false,
    });
  });

  it('treats a credit limit of -1 as a hard block', () => {
    expect(creditExposure(dataset, 'Beta', AS_OF)).toMatchObject({
      blocked: true,
      overLimit: false,
      creditLimit: null,
    });
  });

  it('ignores payables when measuring what a party owes', () => {
    const withPurchase = datasetWith([
      voucher({ id: 'p1', type: 'purchase', partyName: 'Gamma', number: 'G/1', total: 8000 }),
    ]);
    expect(creditExposure(withPurchase, 'Gamma', AS_OF).outstanding).toBe(0);
  });

  it('proposes Rule 37A reversals only for payables past 180 days and totals the ITC at risk', () => {
    const ds = datasetWith([
      voucher({
        id: 'p1',
        type: 'purchase',
        partyName: 'Old Supplier',
        number: 'P/1',
        date: '2026-01-05',
        total: 11800,
        subtotal: 10000,
        igst: 1800,
      }),
      voucher({ id: 'p2', type: 'purchase', partyName: 'New Supplier', number: 'P/2', date: '2026-11-01', total: 5900 }),
    ]);
    const found = rule37ACandidates(ds, AS_OF);
    expect(found.bills.map((row) => row.partyName)).toEqual(['Old Supplier']);
    expect(found.itcAtRisk).toBe(1800);
  });

  it('lists unapplied advances and flags the ones carried over from before the year', () => {
    const ds = datasetWith([
      voucher({ id: 's0', type: 'sales', partyName: 'Alpha', number: 'A/0', date: '2026-01-01', dueDate: '2026-02-01', total: 20000 }),
      voucher({ id: 'r1', type: 'receipt', partyName: 'Alpha', number: 'R/1', date: '2026-03-01', total: 5000 }),
      voucher({
        id: 'r2',
        type: 'receipt',
        partyName: 'Beta',
        number: 'R/2',
        date: '2026-11-01',
        total: 5000,
        allocations: [{ billType: 'invoice', refNumber: 'B/1', refDate: '2026-10-01', amount: 5000 }],
      }),
      voucher({ id: 'b1', type: 'sales', partyName: 'Beta', number: 'B/1', date: '2026-10-01', dueDate: '2026-11-01', total: 5000 }),
    ]);
    const stale = ageingAdvances(ds, AS_OF, '2026-04-01');
    expect(stale.map((row) => [row.partyName, row.amount, row.stale])).toEqual([['Alpha', 5000, true]]);
    expect(stale[0].ageDays).toBe(270);
    expect(stale[0].number).toBe('R/1 (unallotted)');
  });
});
