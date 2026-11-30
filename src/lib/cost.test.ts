import { describe, expect, it } from 'vitest';
import type { Budget, CostCentre, ErpDataset, LedgerAccount, LedgerEntry, Voucher } from '@/types/erp';
import { emptyDataset } from './dataset';
import { voucherToLedgerEntries } from './gst';
import { withLedgerExtension } from './groups';
import {
  ALLOCATION_BASES,
  ALLOCATION_METHODS,
  BUDGET_CONTROL_MODES,
  CENTRE_SEPARATOR,
  COST_CATEGORIES,
  allocatedLines,
  allocateByCostCentre,
  budgetPeriods,
  budgetVsActual,
  centreCategory,
  centreDepth,
  centreParent,
  centrePath,
  centreSubtree,
  costCentreUtilisation,
  ledgerCategoryShares,
  ledgerCostCentreFlags,
  marginalView,
  postedVouchers,
  stepDownAllocate,
} from './cost';

const FROM = '2026-04-01';
const AS_OF = '2026-12-31';

const centres: CostCentre[] = [
  { id: 'cc-works', name: 'Works', category: 'Fixed' },
  { id: 'cc-u1', name: `Works${CENTRE_SEPARATOR}Unit 1`, category: 'Direct' },
  { id: 'cc-u2', name: `Works${CENTRE_SEPARATOR}Unit 2`, category: 'Variable' },
  { id: 'cc-admin', name: 'Admin', category: 'Overhead' },
  { id: 'cc-north', name: `Sales${CENTRE_SEPARATOR}North`, category: 'Indirect' },
  { id: 'cc-rogue', name: 'Rounding shop', category: 'Not-a-category' },
];

const expenseLedgers: LedgerAccount[] = [
  'Rent',
  'Power',
  'Salaries',
  'Repairs',
  'Audit fees',
  'Insurance',
  'Old rent',
  'Fines',
].map((name, index) => ({
  id: `acc-exp-${index}`,
  name,
  group: 'expense',
  openingBalance: 0,
  openingType: 'dr',
}));

const accounts: LedgerAccount[] = [
  ...expenseLedgers,
  { id: 'acc-bank', name: 'Bank', group: 'bank', openingBalance: 0, openingType: 'dr' },
  { id: 'acc-sales', name: 'Sales', group: 'sales', openingBalance: 0, openingType: 'cr' },
];

function journal(number: string, date: string, ledgerName: string, amount: number, centre?: string): Voucher {
  return {
    id: `vch-${number}`,
    clientId: 'cl-1',
    number,
    type: 'journal',
    date,
    partyName: ledgerName,
    lines: [
      { ledgerName, taxable: amount, gstRate: 0, costCentreId: centre },
      { ledgerName: 'Bank', taxable: amount, gstRate: 0 },
    ],
    subtotal: amount,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: amount,
    createdAt: `${date}T09:00:00.000Z`,
    status: 'posted',
  };
}

const vouchers: Voucher[] = [
  journal('JV/2026-27/0001', '2026-04-10', 'Rent', 30000, 'cc-u1'),
  journal('JV/2026-27/0002', '2026-05-10', 'Power', 12000.5, 'cc-u2'),
  journal('JV/2026-27/0003', '2026-06-10', 'Salaries', 7000, 'cc-admin'),
  // Tagged by centre NAME rather than id: the drawer stores either.
  journal('JV/2026-27/0004', '2026-07-10', 'Repairs', 5000, `Works${CENTRE_SEPARATOR}Unit 1`),
  // Untagged expense: this is the named "unallocated" bucket.
  journal('JV/2026-27/0005', '2026-08-10', 'Audit fees', 4000),
  journal('JV/2026-27/0006', '2026-09-10', 'Insurance', 2000, 'cc-works'),
  // Prior year, tagged: must stay out of every FY-2026-27 figure.
  journal('JV/2025-26/0009', '2025-03-10', 'Old rent', 9999, 'cc-u1'),
];

const salesEntries: LedgerEntry[] = [
  {
    id: 'led-sales-1',
    clientId: 'cl-1',
    date: '2026-05-31',
    voucherId: 'vch-sales',
    voucherNumber: 'SV/2026-27/0001',
    ledgerName: 'Sales',
    group: 'sales',
    debit: 0,
    credit: 200000,
    narration: 'Turnover May',
  },
];

const budgets: Budget[] = [
  { id: 'bud-1', name: 'Rent FY27', from: FROM, to: AS_OF, ledgerName: 'Rent', limit: 40000, alertPercent: 80 },
  { id: 'bud-2', name: 'Indirect expenses', from: FROM, to: AS_OF, groupName: 'Indirect Expenses', limit: 200000, alertPercent: 90 },
  { id: 'bud-3', name: 'Admin payroll', from: FROM, to: AS_OF, costCentreId: 'cc-admin', ledgerName: 'Salaries', limit: 7500, alertPercent: 90 },
  { id: 'bud-4', name: 'Works spend', from: FROM, to: AS_OF, costCentreId: 'cc-works', limit: 45000, alertPercent: 90 },
  { id: 'bud-5', name: 'Unbudgeted headroom', from: FROM, to: AS_OF, ledgerName: 'Audit fees', limit: 0, alertPercent: 80 },
  { id: 'bud-6', name: 'Bad limit', from: FROM, to: AS_OF, ledgerName: 'Insurance', limit: -1000, alertPercent: 80 },
  { id: 'bud-7', name: 'Last year', from: '2025-04-01', to: '2026-03-31', ledgerName: 'Rent', limit: 100000, alertPercent: 80 },
  { id: 'bud-8', name: 'Power FY27', from: FROM, to: AS_OF, ledgerName: 'Power', limit: 20000, alertPercent: 60 },
];

function fixture(): ErpDataset {
  const base = emptyDataset('2026-11-01');
  const posted = vouchers.filter((voucher) => voucher.status === 'posted');
  const generated = posted.flatMap((voucher) => voucherToLedgerEntries(voucher, accounts));
  return {
    ...base,
    accounts,
    costCentres: centres,
    vouchers: [
      ...vouchers,
      { ...journal('JV/2026-27/0007', '2026-10-10', 'Repairs', 50000, 'cc-u1'), status: 'draft' },
    ],
    budgets,
    ledgers: [...generated, ...salesEntries],
  };
}

describe('§32.1 / §32.2 reference lists', () => {
  it('carries the six cost categories, five bases, four methods and four control modes', () => {
    expect(COST_CATEGORIES).toEqual([
      'Direct',
      'Indirect',
      'Fixed',
      'Variable',
      'Semi-variable',
      'Overhead',
    ]);
    expect(ALLOCATION_BASES.map((basis) => basis.id)).toEqual([
      'headcount',
      'area',
      'machine-hours',
      'revenue',
      'direct-cost-ratio',
    ]);
    expect(ALLOCATION_METHODS.map((method) => method.id)).toEqual([
      'direct',
      'rule',
      'recurring',
      'step-down',
    ]);
    expect(BUDGET_CONTROL_MODES.map((mode) => mode.id)).toEqual(['none', 'warn', 'approve', 'block']);
  });

  it('reads the hierarchy out of the centre name', () => {
    expect(centrePath(`Works${CENTRE_SEPARATOR}Unit 1`)).toEqual(['Works', 'Unit 1']);
    expect(centreDepth('Works')).toBe(0);
    expect(centreDepth(`Works${CENTRE_SEPARATOR}Unit 2`)).toBe(1);
    expect(centreParent(`Works${CENTRE_SEPARATOR}Unit 2`)).toBe('Works');
    expect(centreParent('Works')).toBe('');
    const names = centres.map((centre) => centre.name);
    expect(centreSubtree(names, 'Works')).toEqual([
      'Works',
      `Works${CENTRE_SEPARATOR}Unit 1`,
      `Works${CENTRE_SEPARATOR}Unit 2`,
    ]);
    expect(centreSubtree(names, '')).toEqual(names);
  });

  it('only accepts a category the schema knows', () => {
    expect(centreCategory(centres[0])).toBe('Fixed');
    expect(centreCategory(centres[5])).toBeNull();
    expect(centreCategory({ id: 'x', name: 'No category' })).toBeNull();
  });
});

describe('allocatedLines', () => {
  it('resolves a centre by id and by name, and skips drafts and tombstones', () => {
    const dataset = fixture();
    const lines = allocatedLines(dataset, { from: FROM, to: AS_OF });
    expect(lines).toHaveLength(5);
    expect(lines.map((line) => line.centreId)).toEqual([
      'cc-u1',
      'cc-u2',
      'cc-admin',
      'cc-u1',
      'cc-works',
    ]);
    expect(lines.find((line) => line.ledgerName === 'Repairs')?.centreId).toBe('cc-u1');
    expect(lines.every((line) => line.date >= FROM)).toBe(true);
    // 50,000 of Repairs sits in a draft voucher and is invisible here.
    expect(lines.reduce((sum, line) => sum + line.amount, 0)).toBe(56000.5);
    const deleted = dataset.vouchers.map((voucher) => ({ ...voucher, deleted: true }));
    expect(allocatedLines({ ...dataset, vouchers: deleted }, { from: FROM, to: AS_OF })).toEqual([]);
    expect(postedVouchers({ ...dataset, vouchers: deleted })).toEqual([]);
  });
});

describe('cost centre utilisation (P-100)', () => {
  const dataset = fixture();
  const report = costCentreUtilisation(dataset, AS_OF, { from: FROM });
  const byName = new Map(report.rows.map((row) => [row.name, row]));

  it('reconciles the tagged spend and the unallocated bucket to the ledger', () => {
    expect(report.allocated).toBe(56000.5);
    expect(report.unallocated).toBe(4000);
    expect(report.postedSpend).toBe(60000.5);
    expect(report.rows.reduce((sum, row) => sum + row.direct, 0)).toBe(report.allocated);
    const expenseMovement = dataset.ledgers
      .filter((entry) => entry.group === 'expense' && entry.date >= FROM)
      .reduce((sum, entry) => sum + entry.debit - entry.credit, 0);
    expect(expenseMovement).toBe(report.postedSpend);
    expect(report.coverage).toBe(93.33);
  });

  it('rolls children up into the parent without double counting the parent total', () => {
    const works = byName.get('Works')!;
    expect(works.depth).toBe(0);
    expect(works.direct).toBe(2000);
    expect(works.total).toBe(49000.5);
    expect(byName.get(`Works${CENTRE_SEPARATOR}Unit 1`)!.total).toBe(35000);
    expect(byName.get(`Works${CENTRE_SEPARATOR}Unit 2`)!.total).toBe(12000.5);
    expect(works.share).toBe(87.5);
    expect(works.lines).toBe(1);
    expect(works.ledgers).toEqual({ Insurance: 2000 });
    expect(works.byCategory).toEqual({ Fixed: 2000 });
    expect(byName.get('Works')!.vouchers).toEqual(['vch-JV/2026-27/0006']);
  });

  it('applies the centre budget to the subtree total it rolled up', () => {
    const works = byName.get('Works')!;
    expect(works.budget).toBe(45000);
    expect(works.utilisationPercent).toBe(108.89);
    const admin = byName.get('Admin')!;
    expect(admin.budget).toBe(7500);
    expect(admin.utilisationPercent).toBe(93.33);
  });

  it('hides an unused centre by default and shows it on demand', () => {
    expect(report.rows.map((row) => row.name)).not.toContain(`Sales${CENTRE_SEPARATOR}North`);
    const withIdle = costCentreUtilisation(dataset, AS_OF, { from: FROM, showUnused: true });
    const north = withIdle.rows.find((row) => row.name === `Sales${CENTRE_SEPARATOR}North`)!;
    expect(north).toMatchObject({ direct: 0, total: 0, unused: true, utilisationPercent: null });
    expect(withIdle.rows.length).toBe(report.rows.length + 2);
  });

  it('orders parents before children and alphabetically inside a level', () => {
    expect(report.rows.map((row) => row.name)).toEqual([
      'Admin',
      'Works',
      `Works${CENTRE_SEPARATOR}Unit 1`,
      `Works${CENTRE_SEPARATOR}Unit 2`,
    ]);
  });
});

describe('allocation maths (SPEC-161)', () => {
  it('splits to the paisa and lets one slice absorb the rounding residue', () => {
    const slices = allocateByCostCentre(100.01, [{ name: 'A' }, { name: 'B' }, { name: 'C' }]);
    expect(slices.map((slice) => slice.amount)).toEqual([33.33, 33.34, 33.34]);
    expect(slices.reduce((sum, slice) => sum + slice.amount, 0)).toBe(100.01);
    expect(slices[0].percent).toBe(33.33);
  });

  it('honours stated ratios and normalises a basis that does not total 100', () => {
    const even = allocateByCostCentre(1000, [
      { centreId: 'cc-u1', name: 'Unit 1', percent: 60 },
      { centreId: 'cc-u2', name: 'Unit 2', percent: 40 },
    ]);
    expect(even).toEqual([
      { centreId: 'cc-u1', name: 'Unit 1', amount: 600, percent: 60 },
      { centreId: 'cc-u2', name: 'Unit 2', amount: 400, percent: 40 },
    ]);
    const lopsided = allocateByCostCentre(99.99, [
      { name: 'Unit 1', percent: 2 },
      { name: 'Unit 2', percent: 1 },
    ]);
    expect(lopsided.map((slice) => slice.amount)).toEqual([66.66, 33.33]);
    expect(lopsided.reduce((sum, slice) => sum + slice.amount, 0)).toBe(99.99);
  });

  it('uses weights as the basis and can put the residue on the first slice', () => {
    const weighted = allocateByCostCentre(10, [
      { name: 'A', weight: 3 },
      { name: 'B', weight: 1 },
    ]);
    expect(weighted.map((slice) => slice.amount)).toEqual([7.5, 2.5]);
    const first = allocateByCostCentre(100.01, [{ name: 'A' }, { name: 'B' }, { name: 'C' }], {
      residualTo: 'first',
    });
    expect(first[0].amount).toBe(33.33);
    expect(first.reduce((sum, slice) => sum + slice.amount, 0)).toBe(100.01);
  });

  it('returns nothing for an empty pool or an empty target set', () => {
    expect(allocateByCostCentre(0, [{ name: 'A' }])).toEqual([]);
    expect(allocateByCostCentre(100, [])).toEqual([]);
    expect(allocateByCostCentre(100, [{ name: '  ', centreId: '' }])).toEqual([]);
  });
});

describe('step-down allocation (§32.2)', () => {
  const result = stepDownAllocate(
    { Admin: 10000, Canteen: 3000, Production: 0, Maintenance: 0 },
    ['Admin', 'Canteen'],
    {
      Admin: [{ name: 'Production' }, { name: 'Maintenance' }, { name: 'Canteen' }],
      Canteen: [{ name: 'Admin' }, { name: 'Production' }, { name: 'Maintenance' }],
    },
  );

  it('never allocates back into a pool it already drained', () => {
    expect(result.steps.map((step) => step.from)).toEqual(['Admin', 'Canteen']);
    expect(result.steps[0].distributed).toBe(10000);
    expect(result.steps[1].slices.map((slice) => slice.name)).toEqual(['Production', 'Maintenance']);
    expect(result.balances.Admin).toBe(0);
    expect(result.balances.Canteen).toBe(0);
  });

  it('conserves the money it was given', () => {
    const total = Object.values(result.balances).reduce((sum, value) => sum + value, 0);
    expect(total).toBe(13000);
    expect(result.balances.Production + result.balances.Maintenance).toBe(13000);
  });
});

describe('budget versus actual (P-099)', () => {
  const dataset = fixture();
  const rows = budgetVsActual(dataset, FROM, AS_OF);
  const named = (name: string) => rows.find((row) => row.name === name)!;

  it('measures a ledger budget against its own postings', () => {
    const rent = named('Rent FY27');
    expect(rent.scopeKind).toBe('ledger');
    expect(rent.actual).toBe(30000);
    expect(rent.limit).toBe(40000);
    expect(rent.variance).toBe(10000);
    expect(rent.variancePercent).toBe(25);
    expect(rent.consumedPercent).toBe(75);
    expect(rent.alert).toBe('watch');
    expect(rent.overAlert).toBe(false);
    expect(rent.overBudget).toBe(false);
    expect(rent.entries).toBe(1);
  });

  it('measures a group budget across every ledger in the group', () => {
    const group = named('Indirect expenses');
    expect(group.scopeKind).toBe('group');
    expect(group.actual).toBe(60000.5);
    expect(group.consumedPercent).toBe(30);
    expect(group.alert).toBe('ok');
  });

  it('measures a cost-centre budget from the tagged lines', () => {
    const payroll = named('Admin payroll');
    expect(payroll.scopeKind).toBe('cost-centre');
    expect(payroll.scope).toBe('Admin');
    expect(payroll.actual).toBe(7000);
    expect(payroll.consumedPercent).toBe(93.33);
    expect(payroll.overAlert).toBe(true);
    expect(payroll.alert).toBe('warn');
    expect(payroll.overBudget).toBe(false);
    expect(payroll.entries).toBe(1);
  });

  it('covers a parent centre budget with its children spend', () => {
    const works = named('Works spend');
    expect(works.scopeKind).toBe('cost-centre');
    expect(works.actual).toBe(49000.5);
    expect(works.limit).toBe(45000);
    expect(works.variance).toBe(-4000.5);
    expect(works.variancePercent).toBe(-8.89);
    expect(works.consumedPercent).toBe(108.89);
    expect(works.entries).toBe(4);
  });

  it('raises the over-budget alert once spend crosses the limit', () => {
    const over = named('Works spend');
    expect(over.overBudget).toBe(true);
    expect(over.overAlert).toBe(true);
    expect(over.alert).toBe('over');
    expect(named('Rent FY27').alert).toBe('watch');
    expect(named('Indirect expenses').alert).toBe('ok');
  });

  it('never divides by a zero or negative limit (TC-319)', () => {
    const zero = named('Unbudgeted headroom');
    expect(zero.limit).toBe(0);
    expect(zero.consumedPercent).toBeNull();
    expect(zero.variancePercent).toBeNull();
    expect(zero.actual).toBe(4000);
    expect(zero.overBudget).toBe(true);
    expect(zero.overAlert).toBe(true);
    expect(zero.alert).toBe('over');
    const negative = named('Bad limit');
    expect(negative.limit).toBe(-1000);
    expect(negative.consumedPercent).toBeNull();
    expect(negative.variancePercent).toBe(-300);
    expect(negative.overBudget).toBe(true);
  });

  it('lists only the budgets whose period overlaps the report window, worst first', () => {
    expect(rows.map((row) => row.name)).not.toContain('Last year');
    expect(rows.length).toBe(7);
    const percents = rows.map((row) => row.consumedPercent ?? -1);
    expect(percents).toEqual([...percents].sort((left, right) => right - left));
    expect(rows[0].name).toBe('Works spend');
    expect(rows[rows.length - 1].name).toBe('Bad limit');
  });

  it('deduplicates the period selector', () => {
    expect(budgetPeriods(fixture())).toEqual([
      { from: FROM, to: AS_OF, label: '2026-04 → 2026-12' },
      { from: '2025-04-01', to: '2026-03-31', label: '2025-04 → 2026-03' },
    ]);
    expect(
      budgetPeriods({ ...fixture(), budgets: [{ ...budgets[0], to: budgets[0].from }] }),
    ).toEqual([{ from: FROM, to: FROM, label: FROM }]);
  });
});

describe('marginal view (§32.3)', () => {
  it('drives contribution from the cost-category pools', () => {
    const view = marginalView(fixture(), { from: FROM, to: AS_OF });
    expect(view.sales).toBe(200000);
    expect(view.direct).toBe(35000);
    expect(view.variable).toBe(12000.5);
    expect(view.marginalCost).toBe(47000.5);
    expect(view.contribution).toBe(152999.5);
    expect(view.fixed).toBe(9000);
    expect(view.operatingResult).toBe(143999.5);
    expect(view.byCategory).toEqual({ Direct: 35000, Variable: 12000.5, Overhead: 7000, Fixed: 2000 });
  });
});

describe('ledger cost-centre plumbing (P-016, P-162)', () => {
  it('normalises per-ledger category percentages', () => {
    expect(ledgerCategoryShares({ xCategoryShares: [{ category: 'Fixed', percent: 70 }, { category: 'Variable', percent: 30 }] })).toEqual([
      { category: 'Fixed', percent: 70 },
      { category: 'Variable', percent: 30 },
    ]);
    expect(ledgerCategoryShares({ xCategoryShares: [{ category: 'Fixed', percent: 2 }, { category: 'Variable', percent: 1 }] })[0].percent).toBe(66.67);
    expect(ledgerCategoryShares({})).toEqual([]);
    expect(ledgerCategoryShares({ xCategoryShares: [{ category: 'Fixed', percent: 0 }] })[0].percent).toBe(0);
  });

  it('flags the ledgers that are centre-tracked or budgeted', () => {
    const tracked = withLedgerExtension(expenseLedgers[4], {
      xCostCentreTracked: true,
      xDefaultCostCentreId: 'cc-admin',
    });
    const dataset = { ...fixture(), accounts: [tracked, ...accounts.filter((a) => a.id !== tracked.id)] };
    const flags = ledgerCostCentreFlags(dataset);
    const byName = new Map(flags.map((flag) => [flag.ledgerName, flag]));
    // Rent is centre-tagged this year; Audit fees is only flagged on the master.
    expect(byName.get('Rent')).toMatchObject({ tracked: true, budgeted: true, defaultCentreId: '' });
    expect(byName.get('Audit fees')).toMatchObject({ tracked: true, budgeted: true, defaultCentreId: 'cc-admin' });
    // A prior-year posting still marks the ledger as centre-tracked.
    expect(byName.get('Old rent')).toMatchObject({ tracked: true, budgeted: true });
    // Fines has no posting at all, but the group budget covers it.
    expect(byName.get('Fines')).toMatchObject({ tracked: false, budgeted: true });
    expect(byName.get('Bank')).toMatchObject({ tracked: false, budgeted: false });
    expect(byName.get('Sales')).toMatchObject({ tracked: false, budgeted: false });
  });
});
