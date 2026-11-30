import { describe, expect, it } from 'vitest';
import {
  CREDITOR_LINE,
  DEBTOR_LINE,
  combineBalanceSheet,
  combineProfitAndLoss,
  combineTrialBalance,
  compareCompanies,
  consolidatedReport,
  eliminationTotals,
  groupCompanies,
  groupReadiness,
  interCompanyPairs,
  intraGroupSales,
  type GroupCompany,
} from '@/lib/companyGroup';
import { emptyDataset } from '@/lib/dataset';
import { balanceSheet } from '@/lib/accounts';
import { round2 } from '@/lib/money';
import { createSeedState } from '@/services/seed';
import type { ISODate, TenantClient } from '@/types/admin';
import type { CompanyGroup } from '@/types/state';
import type { ErpDataset, LedgerAccount, LedgerEntry, LedgerGroup, Voucher, VoucherType } from '@/types/erp';

/**
 * P-215 / P-102 / P-107 — reading several companies together.
 *
 * The figures here are deliberately small and round so a broken merge shows up as a wrong
 * digit rather than a rounding argument. Each company is built from opening balances and
 * dated ledger entries rather than vouchers, because the merge reads the same
 * `accountBalances` the single-company statements do.
 */

const TODAY = '2026-11-17';
const FY_FROM = '2026-04-01';
const NOW = '2026-11-17T09:00:00.000Z';

function dataset(overrides: Partial<ErpDataset> = {}): ErpDataset {
  return {
    ...emptyDataset(TODAY),
    accounts: [],
    stockItems: [],
    currencies: [],
    printTemplates: [],
    defaults: [],
    ...overrides,
  };
}

/** Debit-positive, credit-negative, the way `accountBalances` signs an opening. */
function acc(name: string, group: LedgerGroup, signed: number, gstin?: string): LedgerAccount {
  return {
    id: `acc-${name.toLowerCase().replace(/\W+/g, '-')}`,
    name,
    group,
    openingBalance: Math.abs(signed),
    openingType: signed < 0 ? 'cr' : 'dr',
    ...(gstin ? { gstin } : {}),
  };
}

function entry(date: ISODate, ledgerName: string, group: LedgerGroup, debit: number, credit: number): LedgerEntry {
  return { id: `${ledgerName}-${date}`, clientId: 'any', date, voucherId: 'v', voucherNumber: 'V-1', ledgerName, group, debit, credit, narration: '' };
}

function voucher(partial: Partial<Voucher> & { type: VoucherType; partyName: string; subtotal: number; total: number }): Voucher {
  return {
    id: partial.id ?? `vch-${partial.number ?? Math.random().toString(36).slice(2, 7)}`,
    clientId: 'any',
    number: partial.number ?? 'SAL/2026-27/0001',
    date: partial.date ?? '2026-11-10',
    partyGstin: partial.partyGstin,
    lines: partial.lines ?? [],
    cgst: 0,
    sgst: 0,
    igst: 0,
    createdAt: NOW,
    status: 'posted',
    ...partial,
  } as Voucher;
}

function company(clientId: string, name: string, gstin: string, data: Partial<ErpDataset> = {}): GroupCompany {
  return { clientId, name, gstin, dataset: dataset(data) };
}

describe('groupCompanies and readiness', () => {
  const clients = [
    { id: 'cl-a', businessName: 'Alpha Mills', gstin: '27AAA' },
    { id: 'cl-b', businessName: 'Beta Traders', gstin: '29BBB' },
  ] as unknown as TenantClient[];
  const erpData = { 'cl-a': dataset(), 'cl-b': dataset() } as Record<string, ErpDataset>;
  const group: CompanyGroup = { id: 'cg-1', name: 'Set', clientIds: ['cl-a', 'cl-b'], createdAt: NOW };

  it('reads members in order and skips companies that are gone', () => {
    const rows = groupCompanies(clients, erpData, ['cl-b', 'cl-a', 'cl-missing']);
    expect(rows.map((row) => row.name)).toEqual(['Beta Traders', 'Alpha Mills']);
    expect(rows[0].gstin).toBe('29BBB');
  });

  it('skips a member whose dataset is missing', () => {
    expect(groupCompanies(clients, { 'cl-a': dataset() }, ['cl-a', 'cl-b'])).toHaveLength(1);
  });

  it('asks for a second company before it will print group figures', () => {
    expect(groupReadiness(undefined, [])).toContain('Pick or create a group');
    expect(groupReadiness(group, [company('cl-a', 'Alpha Mills', '27AAA')])).toContain('at least two companies');
    expect(groupReadiness(group, [])).toContain('2 member companies are no longer available');
    expect(groupReadiness(group, groupCompanies(clients, erpData, group.clientIds))).toBeNull();
  });
});

describe('combineTrialBalance', () => {
  // Each company's own book balances — debits and credits add to the same figure — because a
  // group trial balance is only worth printing when a difference means something.
  const alpha = company('cl-a', 'Alpha Mills', '27AAA1111A1Z5', {
    accounts: [
      acc('Capital', 'capital', -100000),
      acc('Bank Charges', 'expense', 5000),
      acc('Union Bank', 'bank', 60000),
      acc('Cash', 'cash', 8000),
      acc('Kiran Textiles', 'creditor', -20000, '27AACCK7788R1Z2'),
      acc('Rent', 'expense', 15000),
      acc('Sunrise Traders', 'debtor', 20000, '27AABCS1429B1Z1'),
    ],
    ledgers: [entry('2026-11-05', 'Union Bank', 'bank', 12000, 0)],
  });
  const beta = company('cl-b', 'Beta Traders', '29BBB2222B1Z9', {
    accounts: [
      acc('Capital', 'capital', -40000),
      acc('Bank Charges', 'expense', 2500),
      acc('HDFC Bank', 'bank', 30000),
      acc('Rent', 'expense', 5000),
      acc('Kiran Textiles', 'creditor', -5000),
      acc('Sunrise Traders', 'debtor', 16500, '27AABCS1429B1Z1'),
    ],
    ledgers: [entry('2026-12-01', 'HDFC Bank', 'bank', 0, 9000)],
  });

  it('merges the same head across companies and records how many carry it', () => {
    const merged = combineTrialBalance([alpha, beta]);
    // `debit`/`credit` are the period movement; the trial-balance columns are the signed net
    // split into the debit or the credit side. Bank Charges here is all opening, no movement.
    const charges = merged.rows.find((row) => row.name === 'Bank Charges');
    expect(charges).toMatchObject({ opening: 7500, debit: 0, net: 7500, debitBalance: 7500, creditBalance: 0, companies: 2 });
    const capital = merged.rows.find((row) => row.name === 'Capital');
    expect(capital).toMatchObject({ creditBalance: 140000, net: -140000, companies: 2 });
    expect(merged.rows.find((row) => row.name === 'Rent')?.companies).toBe(2);
    expect(merged.rows.find((row) => row.name === 'Cash')?.companies).toBe(1);
  });

  it('stacks balance-sheet heads ahead of profit and loss heads', () => {
    const names = combineTrialBalance([alpha, beta]).rows.map((row) => row.name);
    expect(names.indexOf('Capital')).toBeLessThan(names.indexOf('Bank Charges'));
    expect(names.indexOf('Union Bank')).toBeLessThan(names.indexOf('Rent'));
  });

  it('totals debit and credit and reports the difference', () => {
    const merged = combineTrialBalance([alpha, beta]);
    expect(merged.debitTotal).toBe(165000);
    expect(merged.creditTotal).toBe(165000);
    expect(merged.difference).toBe(0);
    expect(merged.companies).toBe(2);
  });

  it('groups the totals by ledger group in reading order', () => {
    const byGroup = combineTrialBalance([alpha, beta]).byGroup;
    expect(byGroup.map((row) => row.group)).toEqual(['capital', 'creditor', 'bank', 'cash', 'debtor', 'expense']);
    expect(byGroup.find((row) => row.group === 'expense')).toMatchObject({ label: 'Expenses', debit: 27500, credit: 0 });
    expect(byGroup.find((row) => row.group === 'capital')).toMatchObject({ debit: 0, credit: 140000 });
    expect(byGroup.find((row) => row.group === 'debtor')).toMatchObject({ debit: 36500 });
  });

  it('folds entries before the window into opening and drops entries after it', () => {
    const merged = combineTrialBalance([alpha, beta], { from: '2026-11-01', to: '2026-11-30' });
    const union = merged.rows.find((row) => row.name === 'Union Bank');
    expect(union).toMatchObject({ opening: 60000, debit: 12000, net: 72000 });
    // Beta's December payment is outside the window, so it never becomes movement or opening.
    expect(merged.rows.find((row) => row.name === 'HDFC Bank')).toMatchObject({ opening: 30000, debit: 0, credit: 0 });
  });

  it('reads a single company as its own trial balance', () => {
    const merged = combineTrialBalance([alpha]);
    expect(merged.companies).toBe(1);
    expect(merged.rows.find((row) => row.name === 'Rent')?.net).toBe(15000);
    expect(merged.rows.some((row) => row.name === 'Capital')).toBe(true);
  });
});

describe('combineBalanceSheet', () => {
  // Alpha earns 40,000 of revenue in the year and carries no capital: the profit is its
  // whole equity. Beta is capitalised at 30,000 and has spent 5,000 on stock.
  const alpha = company('cl-a', 'Alpha', '27AAA', {
    accounts: [acc('Cash', 'cash', 20000), acc('Deccan Hardware', 'debtor', 30000, '29CCC'), acc('Kiran Textiles', 'creditor', -10000, '29BBB'), acc('Sales', 'sales', 0)],
    ledgers: [entry('2026-05-04', 'Sales', 'sales', 0, 40000)],
  });
  const beta = company('cl-b', 'Beta', '29BBB', {
    accounts: [acc('Capital', 'capital', -30000), acc('Bank', 'bank', 15000), acc('Alpha', 'debtor', 10000, '27AAA'), acc('Purchases', 'purchase', 0)],
    ledgers: [entry('2026-05-06', 'Purchases', 'purchase', 5000, 0)],
  });

  it('adds the same line from both companies', () => {
    const sheet = combineBalanceSheet([alpha, beta], TODAY);
    expect(sheet.assets.find((line) => line.label === 'Cash and bank')?.amount).toBe(35000);
    expect(sheet.liabilities.find((line) => line.label === 'Capital accounts')?.amount).toBe(30000);
  });

  it('subtracts the eliminated balance from debtors and creditors', () => {
    const plain = combineBalanceSheet([alpha, beta], TODAY);
    const eliminated = combineBalanceSheet([alpha, beta], TODAY, { receivables: 10000, payables: 10000 });
    expect(plain.assets.find((line) => line.label === DEBTOR_LINE)?.amount).toBe(40000);
    expect(eliminated.assets.find((line) => line.label === DEBTOR_LINE)?.amount).toBe(30000);
    expect(eliminated.liabilities.find((line) => line.label === CREDITOR_LINE)).toBeUndefined();
    expect(eliminated.eliminatedPayables).toBe(10000);
    expect(eliminated.totalAssets - eliminated.totalLiabilities).toBe(plain.totalAssets - plain.totalLiabilities);
  });

  it('drops a line the elimination empties out', () => {
    const sheet = combineBalanceSheet([alpha, beta], TODAY, { receivables: 40000, payables: 10000 });
    expect(sheet.assets.some((line) => line.label === DEBTOR_LINE)).toBe(false);
    expect(sheet.eliminatedReceivables).toBe(40000);
  });

  it('carries the profit of every company and keeps each company imbalance visible', () => {
    const sheet = combineBalanceSheet([alpha, beta], TODAY);
    expect(sheet.netProfit).toBe(35000);
    expect(sheet.perCompanyDifference).toBeCloseTo(0, 2);
    expect(sheet.difference).toBeCloseTo(Math.abs(sheet.totalAssets - sheet.totalLiabilities), 2);
    expect(sheet.totalAssets).toBe(75000);
    expect(sheet.totalLiabilities).toBe(75000);

    // Lopsided holds 5,000 of cash against 500 of billed revenue, so its own sheet is short
    // by 4,500. The group total is signed, not absolute: a lopsided company has to show up as
    // exactly the amount the group figure is wrong by.
    const lopsided = company('cl-c', 'Lopsided', '27CCC', {
      accounts: [acc('Cash', 'cash', 5000), acc('Sales', 'sales', 0)],
      ledgers: [entry('2026-05-09', 'Sales', 'sales', 0, 500)],
    });
    const mixed = combineBalanceSheet([alpha, lopsided], TODAY);
    expect(mixed.perCompanyDifference).toBe(4500);
  });
});

describe('combineProfitAndLoss', () => {
  const alpha = company('cl-a', 'Alpha', '27AAA', {
    accounts: [acc('Sales', 'sales', -100000), acc('Rent', 'expense', 30000), acc('Interest income', 'income', -5000)],
    ledgers: [entry('2026-05-01', 'Sales', 'sales', 0, 100000), entry('2026-05-02', 'Rent', 'expense', 30000, 0), entry('2026-05-03', 'Interest income', 'income', 0, 5000)],
  });
  const beta = company('cl-b', 'Beta', '29BBB', {
    ledgers: [entry('2026-05-01', 'Sales', 'sales', 0, 40000), entry('2026-06-01', 'Wages', 'expense', 15000, 0)],
  });

  it('adds each statement line across the group and keeps the per-company split', () => {
    const pnl = combineProfitAndLoss([alpha, beta], FY_FROM, TODAY);
    const revenue = pnl.lines.find((line) => line.key === 'revenue');
    expect(revenue?.byCompany).toEqual({ 'cl-a': 100000, 'cl-b': 40000 });
    expect(revenue?.total).toBe(140000);
    expect(pnl.netRevenue).toBe(140000);
    expect(pnl.expenses).toBe(45000);
    expect(pnl.otherIncome).toBe(5000);
    expect(pnl.netProfit).toBe(100000);
  });

  it('names the lines in reading order with gross profit above the expense block', () => {
    const keys = combineProfitAndLoss([alpha], FY_FROM, TODAY).lines.map((line) => line.key);
    expect(keys).toEqual([
      'revenue',
      'salesReturns',
      'netRevenue',
      'openingStock',
      'purchases',
      'closingStock',
      'costOfGoodsSold',
      'grossProfit',
      'expenses',
      'otherIncome',
      'netProfit',
    ]);
  });
});

describe('compareCompanies', () => {
  const left = {
    name: 'Alpha',
    values: [
      { key: 'revenue', label: 'Revenue', amount: 100000 },
      { key: 'expenses', label: 'Expenses', amount: 40000 },
      { key: 'otherIncome', label: 'Other income', amount: 0 },
    ],
  };
  const right = {
    name: 'Beta',
    values: [
      { key: 'revenue', label: 'Revenue (gross sales)', amount: 60000 },
      { key: 'expenses', label: 'Expenses', amount: 55000 },
      { key: 'fixedAssets', label: 'Assets bought', amount: 9000 },
    ],
  };

  it('reads a head missing on one side as zero, not as absent', () => {
    const result = compareCompanies(left, right);
    expect(result.rows.find((row) => row.key === 'fixedAssets')).toMatchObject({ a: 0, b: 9000, percent: null });
    expect(result.rows.find((row) => row.key === 'otherIncome')).toMatchObject({ a: 0, b: 0, difference: 0, percent: 0 });
  });

  it('sorts by the biggest movement and points at it', () => {
    const result = compareCompanies(left, right);
    expect(result.rows.map((row) => row.key)).toEqual(['revenue', 'expenses', 'fixedAssets', 'otherIncome']);
    expect(result.biggest?.key).toBe('revenue');
    expect(result.biggest?.difference).toBe(-40000);
    expect(result.rows[2]).toMatchObject({ key: 'fixedAssets', a: 0, b: 9000 });
  });

  it('computes the percentage against the first company, on the absolute base', () => {
    const result = compareCompanies(left, right);
    expect(result.rows.find((row) => row.key === 'expenses')?.percent).toBe(37.5);
    const shrinking = compareCompanies(
      { name: 'A', values: [{ key: 'k', label: 'K', amount: -20000 }] },
      { name: 'B', values: [{ key: 'k', label: 'K', amount: -25000 }] },
    );
    expect(shrinking.rows[0].difference).toBe(-5000);
    expect(shrinking.rows[0].percent).toBe(-25);
  });

  it('keeps the left-hand label when both sides name the head differently', () => {
    expect(compareCompanies(left, right).rows.find((row) => row.key === 'revenue')?.label).toBe('Revenue');
  });

  it('totals both columns and survives an empty side', () => {
    const result = compareCompanies(left, { name: 'Empty', values: [] });
    expect(result.aTotal).toBe(140000);
    expect(result.bTotal).toBe(0);
    expect(result.rows).toHaveLength(3);
    expect(compareCompanies({ name: 'x', values: [] }, { name: 'y', values: [] }).biggest).toBeNull();
  });
});

describe('interCompanyPairs', () => {
  const sunrise = company('cl-sunrise', 'Sunrise Traders', '27AABCS1429B1Z1', {
    accounts: [
      acc('Kiran Textiles', 'creditor', -40000, '27AACCK7788R1Z2'),
      acc('Sunrise Traders', 'creditor', -5000, '27AABCS1429B1Z1'),
      acc('Anand Pharma', 'debtor', 12000, '29AAGCA9911J1Z4'),
      acc('Freight (to Kiran)', 'expense', 8000, '27AACCK7788R1Z2'),
    ],
  });
  const kiran = company('cl-kiran', 'Kiran Textiles', '27AACCK7788R1Z2', {
    accounts: [acc('Sunrise Traders', 'debtor', 40000, '27AABCS1429B1Z1')],
  });
  const anand = company('cl-anand', 'Anand Pharma', '29AAGCA9911J1Z4', {
    accounts: [acc('Sunrise Traders', 'creditor', -7000, '27AABCS1429B1Z1')],
  });

  it('nets a two-sided balance that agrees and reports nothing open', () => {
    const pairs = interCompanyPairs([sunrise, kiran], TODAY);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ payerId: 'cl-sunrise', payeeId: 'cl-kiran', receivable: 40000, payable: 40000, eliminate: 40000, unreconciled: 0, unreconciledSide: 'none' });
  });

  it('eliminates only the agreed part when the two sides disagree', () => {
    const pairs = interCompanyPairs([sunrise, kiran, anand], TODAY);
    const withAnand = pairs.find((pair) => pair.payeeId === 'cl-anand' || pair.payerId === 'cl-anand');
    expect(withAnand).toMatchObject({ receivable: 12000, payable: 7000, eliminate: 7000, unreconciled: 5000, unreconciledSide: 'receivable' });
  });

  it('reports a one-sided balance as an open item rather than eliminating it', () => {
    const pairs = interCompanyPairs([sunrise], TODAY);
    expect(pairs).toHaveLength(0);
    const alone = interCompanyPairs([sunrise, company('cl-kiran', 'Kiran Textiles', '27AACCK7788R1Z2', {})], TODAY);
    const pair = alone.find((row) => row.payeeId === 'cl-kiran');
    expect(pair).toMatchObject({ receivable: 0, payable: 40000, eliminate: 0, unreconciled: 40000, unreconciledSide: 'payable' });
  });

  it('never matches a company against its own books', () => {
    const pairs = interCompanyPairs([sunrise], TODAY);
    expect(pairs.some((pair) => pair.payerId === pair.payeeId)).toBe(false);
  });

  it('ignores a non-party ledger that happens to carry the GSTIN', () => {
    const pairs = interCompanyPairs([sunrise, kiran], TODAY);
    expect(pairs.find((pair) => pair.payeeId === 'cl-kiran')?.payable).toBe(40000);
  });

  it('ignores case, spacing and a zero balance', () => {
    const holder = company('cl-s', 'S', ' 27aabcs1429b1z1 ', {
      accounts: [acc('Kiran Textiles', 'creditor', -1, ' 27aacck7788r1z2 '), acc('Dormant', 'debtor', 0, '29CCC')],
    });
    const other = company('cl-k', 'K', '27AACCK7788R1Z2', { accounts: [acc('S', 'debtor', 1, '27AABCS1429B1Z1')] });
    const pairs = interCompanyPairs([holder, other], TODAY);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ eliminate: 1, unreconciledSide: 'none' });
  });

  it('adds up several ledgers held for the same company', () => {
    const holder = company('cl-s', 'Sunrise', '27AAA', {
      accounts: [acc('Kiran Textiles', 'creditor', -30000, '29BBB'), acc('Kiran Jobwork', 'creditor', -10000, '29BBB')],
    });
    const kiran = company('cl-k', 'Kiran', '29BBB', { accounts: [acc('Sunrise', 'debtor', 40000, '27AAA')] });
    const pairs = interCompanyPairs([holder, kiran], TODAY);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ payable: 40000, receivable: 40000, eliminate: 40000 });
  });

  it('totals the eliminations and the open items across the group', () => {
    const pairs = interCompanyPairs([sunrise, kiran, anand], TODAY);
    expect(eliminationTotals(pairs)).toMatchObject({ pairs: 2, receivables: 47000, payables: 47000, unreconciled: 5000 });
  });
});

describe('intraGroupSales', () => {
  const kiramGstin = '27AACCK7788R1Z2';
  const sunrise = company('cl-sunrise', 'Sunrise Traders', '27AABCS1429B1Z1', {
    vouchers: [
      voucher({ type: 'sales', partyName: 'Kiran Textiles', partyGstin: kiramGstin, subtotal: 50000, total: 59000, number: 'SAL-1', date: '2026-10-05' }),
      voucher({ type: 'sales', partyName: 'Kiran Textiles', partyGstin: kiramGstin, subtotal: 20000, total: 23600, number: 'SAL-2', date: '2026-11-05' }),
      voucher({ type: 'credit_note', partyName: 'Kiran Textiles', partyGstin: kiramGstin, subtotal: 5000, total: 5900, number: 'CRN-1', date: '2026-11-06' }),
      voucher({ type: 'sales', partyName: 'Mehta Garments', partyGstin: '27AABCM1234K1Z5', subtotal: 99000, total: 116820, number: 'SAL-3', date: '2026-11-07' }),
      voucher({ type: 'sales', partyName: 'Kiran Textiles', partyGstin: kiramGstin, subtotal: 7000, total: 8260, number: 'SAL-4', date: '2026-11-08', status: 'draft' }),
    ],
  });
  const kiran = company('cl-kiran', 'Kiran Textiles', kiramGstin, {
    vouchers: [voucher({ type: 'sales', partyName: 'Kiran Textiles', partyGstin: kiramGstin, subtotal: 12000, total: 14160, number: 'SAL-9', date: '2026-11-09' })],
  });

  it('counts only the bills a member sent to another member, inside the window', () => {
    const sales = intraGroupSales([sunrise, kiran], FY_FROM, TODAY);
    expect(sales).toHaveLength(1);
    expect(sales[0]).toMatchObject({ sellerId: 'cl-sunrise', buyerId: 'cl-kiran', value: 65000, count: 3 });
  });

  it('subtracts credit notes and leaves outside parties alone', () => {
    const sales = intraGroupSales([sunrise, kiran], FY_FROM, TODAY);
    expect(sales[0].value).toBe(50000 + 20000 - 5000);
  });

  it('never counts a company selling to itself', () => {
    const sales = intraGroupSales([kiran], FY_FROM, TODAY);
    expect(sales).toEqual([]);
  });

  it('drops drafts and respects the period', () => {
    expect(intraGroupSales([sunrise, kiran], '2026-11-01', TODAY)).toMatchObject([{ value: 15000, count: 2 }]);
  });

  it('ignores a voucher with no party GSTIN', () => {
    const loose = company('cl-l', 'Loose', '27LLL', {
      vouchers: [voucher({ type: 'sales', partyName: 'Kiran Textiles', subtotal: 4000, total: 4720, number: 'SAL-7' })],
    });
    expect(intraGroupSales([loose, kiran], FY_FROM, TODAY)).toEqual([]);
  });
});

describe('consolidatedReport', () => {
  /**
   * Three companies that trade with each other, each one balanced on its own:
   * Sunrise bills Kiran 50,000 and owes Kiran 40,000, and sells 12,000 to Anand while Anand
   * only acknowledges 7,000 of it. Both sides of every rupee are booked once — an opening for
   * the balance-sheet heads and a dated entry for the revenue and expense heads, which is how
   * the real statements read them.
   */
  const build = () => {
    const sunrise = company('cl-sunrise', 'Sunrise Traders', '27AABCS1429B1Z1', {
      accounts: [
        acc('Capital', 'capital', -62000),
        acc('Bank', 'bank', 200000),
        acc('Cash', 'cash', 10000),
        acc('Kiran Textiles', 'creditor', -40000, '27AACCK7788R1Z2'),
        acc('Anand Pharma', 'debtor', 12000, '29AAGCA9911J1Z4'),
        acc('Sales', 'sales', 0),
        acc('Rent', 'expense', 0),
      ],
      ledgers: [entry('2026-05-04', 'Sales', 'sales', 0, 150000), entry('2026-05-05', 'Rent', 'expense', 30000, 0)],
      vouchers: [voucher({ type: 'sales', partyName: 'Kiran Textiles', partyGstin: '27AACCK7788R1Z2', subtotal: 50000, total: 59000, number: 'SAL-1', date: '2026-10-05' })],
    });
    const kiran = company('cl-kiran', 'Kiran Textiles', '27AACCK7788R1Z2', {
      accounts: [
        acc('Capital', 'capital', -40000),
        acc('Bank', 'bank', 30000),
        acc('Sunrise Traders', 'debtor', 40000, '27AABCS1429B1Z1'),
        acc('Sales', 'sales', 0),
        acc('Purchases', 'purchase', 0),
      ],
      ledgers: [entry('2026-06-04', 'Sales', 'sales', 0, 50000), entry('2026-06-05', 'Purchases', 'purchase', 20000, 0)],
    });
    const anand = company('cl-anand', 'Anand Pharma', '29AAGCA9911J1Z4', {
      accounts: [
        acc('Capital', 'capital', -8000),
        acc('Bank', 'bank', 30000),
        acc('Sunrise Traders', 'creditor', -7000, '27AABCS1429B1Z1'),
        acc('Sales', 'sales', 0),
        acc('Rent', 'expense', 0),
      ],
      ledgers: [entry('2026-07-02', 'Sales', 'sales', 0, 20000), entry('2026-07-03', 'Rent', 'expense', 5000, 0)],
    });
    return [sunrise, kiran, anand];
  };
  const report = () => consolidatedReport(build(), { asOf: TODAY, from: FY_FROM, to: TODAY });

  it('strips the agreed inter-company balance out of both sides', () => {
    const result = report();
    expect(result.totals).toMatchObject({ pairs: 2, receivables: 47000, payables: 47000, unreconciled: 5000 });
    expect(result.sheet.eliminatedReceivables).toBe(47000);
    // Only the 5,000 Sunrise and Anand cannot agree survives as a third-party receivable.
    expect(result.sheet.assets.find((line) => line.label === DEBTOR_LINE)?.amount).toBe(5000);
    expect(result.sheet.liabilities.some((line) => line.label === CREDITOR_LINE)).toBe(false);
  });

  it('adds the companies up and keeps the group in balance', () => {
    const result = report();
    expect(result.trial.rows.find((line) => line.name === 'Capital')?.net).toBe(-110000);
    expect(result.trial.difference).toBe(0);
    expect(result.sheet.totalAssets).toBe(275000);
    expect(result.sheet.totalLiabilities).toBe(275000);
    expect(result.pnl.netProfit).toBe(165000);
    expect(result.sheet.netProfit).toBe(165000);
  });

  it('shows revenue billed inside the group and the external top line', () => {
    const result = report();
    expect(result.pnl.grossRevenue).toBe(220000);
    expect(result.intraGroupRevenue).toBe(50000);
    expect(result.externalRevenue).toBe(170000);
    expect(result.sales[0]).toMatchObject({ sellerName: 'Sunrise Traders', buyerName: 'Kiran Textiles', value: 50000 });
  });

  it('writes a note for the open item and the intra-group revenue, and no others', () => {
    const notes = report().notes.join(' ');
    expect(notes).toContain('₹5,000.00 of intra-group balance does not agree on both sides');
    expect(notes).toContain('₹50,000.00 was billed by one company in the group to another');
    expect(notes).not.toContain('out of balance');
    expect(notes).not.toContain('No company in the group has posted');
  });

  it('says how far the companies are out of balance between them', () => {
    const broken = company('cl-broken', 'Broken Books', '27ZZZ', { accounts: [acc('Cash', 'cash', 9000)] });
    const notes = consolidatedReport([...build(), broken], { asOf: TODAY, from: FY_FROM, to: TODAY }).notes.join(' ');
    expect(notes).toContain('The companies are out of balance by ₹9,000.00 between them');
  });

  it('says so plainly when the group has billed nothing', () => {
    const quiet = [company('cl-a', 'Alpha', '27AAA', { accounts: [acc('Cash', 'cash', 100)] }), company('cl-b', 'Beta', '29BBB', { accounts: [acc('Cash', 'cash', 200)] })];
    const result = consolidatedReport(quiet, { asOf: TODAY, from: FY_FROM, to: TODAY });
    expect(result.notes.join(' ')).toContain('No company in the group has posted a sales voucher');
    expect(result.pairs).toEqual([]);
    expect(result.totals.pairs).toBe(0);
  });
});

describe('the seeded demo group', () => {
  // P-215 — the Murthy group ships in the demo data, so the screen opens on figures rather than
  // on an empty table. These read the real seed, which is the only place the cross-company
  // documents exist: Sunrise draws fabric from Kiran and cartons from Deccan, and has settled
  // part of the Deccan bill that Deccan has not banked.
  const state = createSeedState(TODAY);
  const group = state.companyGroups.find((row) => row.id === 'cg-murthy');
  const companies = groupCompanies(state.clients, state.erpData, group?.clientIds ?? []);
  const report = consolidatedReport(companies, { asOf: TODAY, from: FY_FROM, to: TODAY });

  it('reads every member the group names', () => {
    expect(group?.clientIds).toHaveLength(3);
    expect(companies.map((row) => row.name)).toEqual(['Sunrise Traders', 'Kiran Textiles', 'Deccan Hardware']);
  });

  it('finds the balances the members hold against each other', () => {
    expect(report.pairs.length).toBeGreaterThan(0);
    expect(report.totals.receivables).toBeGreaterThan(0);
    expect(report.totals.payables).toBe(report.totals.receivables);
    expect(report.sheet.eliminatedReceivables).toBe(report.totals.receivables);
  });

  it('reports what the two sides cannot agree on instead of writing it off', () => {
    const open = report.pairs.filter((pair) => pair.unreconciled > 0);
    expect(open.length).toBeGreaterThan(0);
    expect(report.notes.join(' ')).toContain('does not agree on both sides');
  });

  it('counts the bills the members sent each other', () => {
    expect(report.intraGroupRevenue).toBeGreaterThan(0);
    // The seeded rotation also sends Sunrise's own bills to a sister concern, so all three
    // members appear as sellers. What must never appear is a company billing itself.
    expect(report.sales.every((row) => row.sellerId !== row.buyerId)).toBe(true);
    expect(new Set(report.sales.map((row) => row.sellerName))).toEqual(
      new Set(['Sunrise Traders', 'Kiran Textiles', 'Deccan Hardware']),
    );
    expect(report.externalRevenue).toBe(round2(report.pnl.netRevenue - report.intraGroupRevenue));
  });

  it('leaves each member in balance, which is what the group sheet is built from', () => {
    // The demo companies carry opening stock. Before the balance sheet learned about the
    // stock adjustment every one of them was short by that value, and the group sheet inherited
    // three times the difference (₹8,05,800.00) on top of the members' own books.
    for (const company of companies) {
      expect(balanceSheet(company.dataset, TODAY).difference).toBe(0);
    }
    expect(report.sheet.perCompanyDifference).toBe(0);
    expect(report.sheet.difference).toBe(0);
    expect(report.sheet.totalAssets).toBe(report.sheet.totalLiabilities);
  });

  it('explains a combined line that falls below zero instead of hiding it', () => {
    const minus = report.sheet.liabilities.filter((row) => row.amount < 0);
    expect(minus.map((row) => row.label)).toEqual(['Creditors / payables']);
    expect(report.notes.join(' ')).toContain('Creditors / payables shows as a minus');
    // The figure is not the elimination overshooting: one member's own sheet already nets to
    // a minus on that head, so the group is only adding up what the members hold.
    expect(minus[0].amount).toBeCloseTo(
      companies.reduce(
        (sum, company) =>
          sum +
          (balanceSheet(company.dataset, TODAY).liabilities.find((row) => row.label === CREDITOR_LINE)?.amount ?? 0),
        0,
      ) - report.totals.payables,
      2,
    );
  });
});
