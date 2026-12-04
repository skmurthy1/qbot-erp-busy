import { describe, expect, it } from 'vitest';
import type { BankStatementLine, BrsMatch, ErpDataset, LedgerAccount, LedgerEntry } from '@/types/erp';
import { defaultConfig, defaultFeatures, defaultPeriodLock } from '@/lib/dataset';
import { defaultCurrencies } from '@/lib/fx';
import {
  autoMatches,
  bankBookEntries,
  bankOpeningBalance,
  bankRows,
  bookRows,
  brsSummary,
  matchCandidates,
  parseBankCsv,
} from './brs';

function entry(patch: Partial<LedgerEntry>): LedgerEntry {
  return {
    id: 'le-1',
    clientId: 'cl-1',
    voucherId: 'v-1',
    date: '2026-11-02',
    ledgerName: 'Bank',
    group: 'bank',
    voucherNumber: 'RCP/2026-27/0001',
    narration: 'Receipt from Mehta Garments UTR8831',
    debit: 0,
    credit: 0,
    ...patch,
  };
}

function bankLine(patch: Partial<BankStatementLine>): BankStatementLine {
  return {
    id: 'bnk-1',
    date: '2026-11-02',
    narration: 'UPI MEHTA GARMENTS',
    ref: 'UTR8831',
    debit: 0,
    credit: 0,
    ...patch,
  };
}

function dataset(entries: LedgerEntry[], accounts: LedgerAccount[] = []): ErpDataset {
  return {
    units: [],
    attributes: [],
    vouchers: [],
    ledgers: entries,
    accounts,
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
    costCentres: [],
    budgets: [],
    fixedAssets: [],
    tdsChallans: [],
    interestSchemes: [],
    features: defaultFeatures(),
    config: defaultConfig(),
    periodLock: defaultPeriodLock(),
    operators: [],
    currencies: defaultCurrencies(),
    fxRates: [],
    landedCosts: [],
    defaults: [],
    ewaySets: [],
    printTemplates: [],
  };
}

describe('brs', () => {
  const credit = entry({ id: 'le-in', debit: 24500, credit: 0 });
  const debit = entry({ id: 'le-out', debit: 0, credit: 8400, date: '2026-11-05', narration: 'Payment to Anand Pharma CHQ 000431', voucherNumber: 'PAY/2026-27/0001' });
  const entries = [credit, debit];

  it('filters ledger entries to bank-group ones sorted by date', () => {
    const ds = dataset([
      entry({ id: 'le-sales', group: 'sales', debit: 100 }),
      debit,
      credit,
    ]);
    expect(bankBookEntries(ds).map((row) => row.id)).toEqual(['le-in', 'le-out']);
  });

  it('nets bank account opening balances by opening type', () => {
    const accounts: LedgerAccount[] = [
      {
        id: 'a1',
        name: 'Bank',
        group: 'bank',
        openingBalance: 270000,
        openingType: 'dr',
        isSystem: true,
      },
      {
        id: 'a2',
        name: 'Bank overdraft',
        group: 'bank',
        openingBalance: 20000,
        openingType: 'cr',
        isSystem: true,
      },
    ];
    expect(bankOpeningBalance(dataset([], accounts))).toBe(250000);
  });

  it('matches book debit against bank credit with narration and date scoring', () => {
    const ds = dataset(entries);
    const lines = [
      bankLine({ id: 'b-in', credit: 24500, narration: 'UPI MEHTA GARMENTS UTR8831' }),
      bankLine({
        id: 'b-out',
        debit: 8400,
        narration: 'CHQ 000431 ANAND PHARMA',
        date: '2026-11-04',
      }),
      bankLine({ id: 'b-other', credit: 9999 }),
    ];
    const candidates = matchCandidates(ds, lines, []);
    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({ bookEntryId: 'le-in', bankLineId: 'b-in' });

    const matches = autoMatches(ds, lines, []);
    expect(matches).toEqual([
      { bookEntryId: 'le-in', bankLineId: 'b-in' },
      { bookEntryId: 'le-out', bankLineId: 'b-out' },
    ]);

    const summary = brsSummary(ds, lines, matches);
    expect(summary.matchedCount).toBe(2);
    expect(summary.difference).toBe(-9999);
    expect(summary.unreconciledBank.count).toBe(1);
  });

  it('ignores amount matches beyond seven days and already-matched rows', () => {
    const ds = dataset([entry({ id: 'le-late', debit: 1000, date: '2026-11-01' })]);
    const lines = [bankLine({ id: 'b-late', credit: 1000, date: '2026-11-20' })];
    expect(matchCandidates(ds, lines, [])).toHaveLength(0);

    const match: BrsMatch = { bookEntryId: 'le-late', bankLineId: 'b-late' };
    expect(autoMatches(ds, lines, [match])).toEqual([match]);
  });

  it('reports open book and bank rows through the row helpers', () => {
    const ds = dataset(entries);
    const lines = [bankLine({ id: 'b-in', credit: 24500 })];
    const matches: BrsMatch[] = [{ bookEntryId: 'le-in', bankLineId: 'b-in' }];

    expect(bookRows(ds, matches)).toEqual([
      { entry: credit, matchedLineId: 'b-in' },
      { entry: debit, matchedLineId: null },
    ]);
    expect(bankRows(lines, matches)).toEqual([
      { line: lines[0], matchedBookId: 'le-in' },
    ]);
    const summary = brsSummary(ds, lines, matches);
    expect(summary.unreconciledBook).toEqual({ count: 1, value: 8400 });
    expect(summary.bankBalance).toBe(24500);
  });

  it('parses a bank CSV with headers, quoted narrations and d/m/y dates', () => {
    const csv = [
      'Date,Narration,Reference,Debit,Credit',
      '02/11/2026,"UPI, NEEMUCH TEXTILES",UTR8831,,24500.00',
      '05-11-2026,CHQ 000431 Anand Pharma,000431,"8,400.00",',
      ',,,,',
    ].join('\n');
    const lines = parseBankCsv(csv);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      date: '2026-11-02',
      narration: 'UPI, NEEMUCH TEXTILES',
      ref: 'UTR8831',
      credit: 24500,
      debit: 0,
    });
    expect(lines[1]).toMatchObject({ date: '2026-11-05', debit: 8400 });
  });

  it('parses an amount-plus-type CSV without debit/credit columns', () => {
    const csv = [
      'Txn date,Particulars,Amount,Type',
      '2026-11-08,NEFT Deccan Hardware,5154.00,Dr',
      '2026-11-09,Cash deposit,12000,Cr',
    ].join('\n');
    const lines = parseBankCsv(csv);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ debit: 5154, credit: 0, narration: 'NEFT Deccan Hardware' });
    expect(lines[1]).toMatchObject({ debit: 0, credit: 12000 });
  });

  it('reads a signed amount column as withdrawals and deposits', () => {
    const csv = [
      'Date,Narration,Amount',
      '2026-11-05,ATM withdrawal,-2500',
      '2026-11-06,Salary credit,50000',
    ].join('\n');
    const lines = parseBankCsv(csv);
    expect(lines[0]).toMatchObject({ debit: 2500, credit: 0 });
    expect(lines[1]).toMatchObject({ debit: 0, credit: 50000 });
  });

  it('honours Dr/Cr written into the amount cell or a one-letter type column', () => {
    const suffixed = parseBankCsv(
      ['Date,Narration,Amount', '2026-11-05,ATM withdrawal,2500 Dr', '2026-11-06,Salary,50000Cr'].join(
        '\n',
      ),
    );
    expect(suffixed[0]).toMatchObject({ debit: 2500, credit: 0 });
    expect(suffixed[1]).toMatchObject({ debit: 0, credit: 50000 });

    const typed = parseBankCsv(
      ['Date,Narration,Amount,Type', '2026-11-05,ATM,2500,D', '2026-11-06,Salary,5000,C'].join('\n'),
    );
    expect(typed[0]).toMatchObject({ debit: 2500, credit: 0 });
    expect(typed[1]).toMatchObject({ debit: 0, credit: 5000 });
  });

  it('ignores Dr/Cr markers in the Debit/Credit columns rather than reading zero', () => {
    const csv = [
      'Date,Narration,Debit,Credit',
      '2026-11-05,ATM withdrawal,"2,500.00 Dr",',
      '2026-11-06,Salary,,50000.00 Cr',
    ].join('\n');
    const lines = parseBankCsv(csv);
    expect(lines[0]).toMatchObject({ debit: 2500, credit: 0 });
    expect(lines[1]).toMatchObject({ debit: 0, credit: 50000 });
  });

  it('does not mistake an Address column for the Dr column', () => {
    const csv = [
      'Date,Narration,Address,Debit,Credit',
      '2026-11-05,ATM withdrawal,12 MG Road,2500,',
      '2026-11-06,Salary,12 MG Road,,50000',
    ].join('\n');
    const lines = parseBankCsv(csv);
    expect(lines[0]).toMatchObject({ debit: 2500, credit: 0 });
    expect(lines[1]).toMatchObject({ debit: 0, credit: 50000 });
  });

  it('drops rows carrying impossible calendar dates', () => {
    const csv = [
      'Date,Narration,Debit,Credit',
      '2026-13-40,Bad month,100,',
      '2026-02-30,Bad day,200,',
      '2026-11-05,Good row,300,',
    ].join('\n');
    expect(parseBankCsv(csv).map((line) => line.date)).toEqual(['2026-11-05']);
  });

  it('returns nothing for CSVs without a usable date column', () => {
    expect(parseBankCsv('Narration,Extra\nNo date here,1')).toEqual([]);
    expect(parseBankCsv('')).toEqual([]);
  });
});
