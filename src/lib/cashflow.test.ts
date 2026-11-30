import { describe, expect, it } from 'vitest';
import type { ErpDataset, LedgerAccount, LedgerEntry, LedgerGroup, Voucher } from '@/types/erp';
import { emptyDataset } from './dataset';
import type { GroupNature } from './groups';
import {
  cashBalanceAt,
  cashFlowCsv,
  cashFlowStatement,
  classifyLedgerName,
  monthlySeries,
  ratioSheet,
} from './cashflow';

/**
 * §23.4 / §23.5 — the cash-flow engine and the ratio sheet. The tests here are
 * deliberately arithmetic: a reviewer should be able to follow every number back
 * to the postings above it, because "generated, not typed" only earns trust if
 * the generation is checkable.
 */

const FROM = '2025-04-01';
const TO = '2026-03-31';

function account(
  id: string,
  name: string,
  group: LedgerGroup,
  patch: Partial<LedgerAccount> = {},
): LedgerAccount {
  return { id, name, group, openingBalance: 0, openingType: 'dr', ...patch };
}

function entry(
  id: string,
  voucherId: string,
  voucherNumber: string,
  date: string,
  ledgerName: string,
  group: LedgerGroup,
  debit: number,
  credit: number,
): LedgerEntry {
  return {
    id,
    clientId: 'c-1',
    voucherId,
    voucherNumber,
    date,
    ledgerName,
    group,
    debit,
    credit,
    narration: '',
  };
}

function voucher(id: string, number: string, type: Voucher['type'], date: string, narration = ''): Voucher {
  return {
    id,
    clientId: 'c-1',
    number,
    type,
    date,
    partyName: 'Fixture',
    lines: [],
    subtotal: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: 0,
    narration,
    createdAt: `${date}T09:00:00.000Z`,
    status: 'posted',
  };
}

/**
 * One financial year of a small trader:
 *
 *  Apr 01  capital introduced          500,000 Dr Bank / Cr Capital
 *  Apr 10  sales invoice               118,000 Dr Debtors / Cr Sales 100,000 + GST 18,000
 *  Apr 20  collection                  118,000 Dr Bank / Cr Debtors
 *  Apr 15  purchase on credit          218,000 Dr Purchases 200,000 + GST 18,000 / Cr Creditors
 *  Apr 25  payment to supplier         218,000 Dr Creditors / Cr Bank
 *  May 05  rent paid in cash            50,000 Dr Rent / Cr Cash
 *  Jun 01  machine bought             300,000 Dr Machinery / Cr Bank
 *  Mar 31  depreciation (journal)       30,000 Dr Depreciation / Cr Accumulated Depreciation
 *
 * Cash & bank close at 50,000 (100,000 bank less 50,000 till).
 */
function tradingDataset(patch: Partial<ErpDataset> = {}): ErpDataset {
  const base = emptyDataset('2026-04-30');
  const accounts: LedgerAccount[] = [
    account('a-capital', 'Capital Account', 'capital'),
    account('a-bank', 'Bank', 'bank'),
    account('a-cash', 'Cash', 'cash'),
    account('a-debtors', 'Sundry Debtors', 'debtor'),
    account('a-creditors', 'Sundry Creditors', 'creditor'),
    account('a-sales', 'Sales', 'sales'),
    account('a-purchase', 'Purchases', 'purchase'),
    account('a-rent', 'Rent', 'expense'),
    account('a-machine', 'Machinery', 'asset'),
    account('a-depexp', 'Depreciation', 'expense'),
  ];
  const vouchers: Voucher[] = [
    voucher('v-capital', 'JV-1', 'journal', '2025-04-01', 'Capital introduced'),
    voucher('v-sale', 'INV-1', 'sales', '2025-04-10', 'Invoice 1'),
    voucher('v-collect', 'RCPT-1', 'receipt', '2025-04-20', 'Against INV-1'),
    voucher('v-purchase', 'PUR-1', 'purchase', '2025-04-15', 'Supplier bill'),
    voucher('v-pay', 'PMT-1', 'payment', '2025-04-25', 'Supplier paid'),
    voucher('v-rent', 'PMT-2', 'payment', '2025-05-05', 'Shop rent'),
    voucher('v-machine', 'PMT-3', 'payment', '2025-06-01', 'CNC machine'),
    voucher('v-dep', 'JV-2', 'journal', '2026-03-31', 'Depreciation for FY 2025-26'),
  ];
  const ledgers: LedgerEntry[] = [
    entry('l-1', 'v-capital', 'JV-1', '2025-04-01', 'Bank', 'bank', 500000, 0),
    entry('l-2', 'v-capital', 'JV-1', '2025-04-01', 'Capital Account', 'capital', 0, 500000),
    entry('l-3', 'v-sale', 'INV-1', '2025-04-10', 'Sundry Debtors', 'debtor', 118000, 0),
    entry('l-4', 'v-sale', 'INV-1', '2025-04-10', 'Sales', 'sales', 0, 100000),
    entry('l-5', 'v-sale', 'INV-1', '2025-04-10', 'Output CGST', 'gst', 0, 9000),
    entry('l-6', 'v-sale', 'INV-1', '2025-04-10', 'Output SGST', 'gst', 0, 9000),
    entry('l-7', 'v-collect', 'RCPT-1', '2025-04-20', 'Bank', 'bank', 118000, 0),
    entry('l-8', 'v-collect', 'RCPT-1', '2025-04-20', 'Sundry Debtors', 'debtor', 0, 118000),
    entry('l-9', 'v-purchase', 'PUR-1', '2025-04-15', 'Purchases', 'purchase', 200000, 0),
    entry('l-10', 'v-purchase', 'PUR-1', '2025-04-15', 'Input CGST', 'gst', 9000, 0),
    entry('l-11', 'v-purchase', 'PUR-1', '2025-04-15', 'Input SGST', 'gst', 9000, 0),
    entry('l-12', 'v-purchase', 'PUR-1', '2025-04-15', 'Sundry Creditors', 'creditor', 0, 218000),
    entry('l-13', 'v-pay', 'PMT-1', '2025-04-25', 'Sundry Creditors', 'creditor', 218000, 0),
    entry('l-14', 'v-pay', 'PMT-1', '2025-04-25', 'Bank', 'bank', 0, 218000),
    entry('l-15', 'v-rent', 'PMT-2', '2025-05-05', 'Rent', 'expense', 50000, 0),
    entry('l-16', 'v-rent', 'PMT-2', '2025-05-05', 'Cash', 'cash', 0, 50000),
    entry('l-17', 'v-machine', 'PMT-3', '2025-06-01', 'Machinery', 'asset', 300000, 0),
    entry('l-18', 'v-machine', 'PMT-3', '2025-06-01', 'Bank', 'bank', 0, 300000),
    entry('l-19', 'v-dep', 'JV-2', '2026-03-31', 'Depreciation', 'expense', 30000, 0),
    entry('l-20', 'v-dep', 'JV-2', '2026-03-31', 'Accumulated Depreciation', 'asset', 0, 30000),
  ];
  return { ...base, accounts, vouchers, ledgers, ...patch };
}

describe('bucket classification (§23.4 mapping)', () => {
  const bucketOf = (
    name: string,
    opts: { group?: string; scheduleIII?: string; nature?: GroupNature | '' } = {},
  ) =>
    classifyLedgerName(name, () => ({
      group: opts.group ?? '',
      scheduleIII: opts.scheduleIII ?? '—',
      nature: opts.nature ?? '',
    })).bucket;

  it('routes a bank overdraft to financing, never to cash', () => {
    expect(bucketOf('HDFC Bank OD Account', { nature: 'liability' })).toBe('financing');
    expect(bucketOf('State Bank Cash Credit', { nature: 'liability' })).toBe('financing');
    expect(bucketOf('Term Loan from SBI', { nature: 'liability' })).toBe('financing');
  });

  it('sends duty ledgers to working capital so GST stays inside operating', () => {
    expect(bucketOf('Output CGST', { group: 'Indirect Payables (Duties & Taxes)', nature: 'liability' })).toBe('working');
    expect(bucketOf('TDS Payable', { group: 'Indirect Payables (Duties & Taxes)', nature: 'liability' })).toBe('working');
  });

  it('buckets the profit and loss account by its nature', () => {
    expect(bucketOf('Rent', { nature: 'expense' })).toBe('pnl');
    expect(bucketOf('Commission Received', { nature: 'income' })).toBe('pnl');
  });

  it('reads the Schedule III line for the capital and financing blocks', () => {
    expect(bucketOf('Computers', { scheduleIII: 'PPE', nature: 'asset' })).toBe('capital');
    expect(bucketOf('Goodwill', { scheduleIII: 'Intangibles', nature: 'asset' })).toBe('capital');
    expect(bucketOf('Share Capital', { scheduleIII: 'Equity share capital / Reserves', nature: 'equity' })).toBe('financing');
    expect(bucketOf('Cash-in-Hand', { scheduleIII: 'Cash and cash equivalents', nature: 'asset' })).toBe('cash');
  });

  it('leaves a ledger with no nature and no resolvable group unmapped', () => {
    expect(bucketOf('Mystery Balance')).toBe('unmapped');
  });
});

describe('indirect cash flow (SPEC-138)', () => {
  it('ties operating + investing + financing to the cash movement to the paisa', () => {
    const result = cashFlowStatement(tradingDataset(), { from: FROM, to: TO });
    expect(result.openingCash).toBe(0);
    expect(result.closingCash).toBe(50000);
    expect(result.profitBeforeTax).toBe(-180000);
    expect(result.nonCashAddBacks).toBe(30000);
    expect(result.workingCapitalMovement).toBe(0);
    expect(result.operatingTotal).toBe(-150000);
    expect(result.investingTotal).toBe(-300000);
    expect(result.financingTotal).toBe(500000);
    expect(result.netMovement).toBe(50000);
    expect(result.difference).toBe(0);
    expect(result.reconciled).toBe(true);
    expect(result.exportable).toBe(true);
    expect(result.sections.map((section) => section.total)).toEqual([-150000, -300000, 500000]);
  });

  it('adds depreciation back once and keeps it out of investing', () => {
    const result = cashFlowStatement(tradingDataset(), { from: FROM, to: TO });
    const investing = result.sections.find((section) => section.id === 'investing');
    expect(investing?.lines.find((line) => line.key === 'capex')?.amount).toBe(-300000);
    expect(investing?.lines.find((line) => line.key === 'disposal')?.amount).toBe(0);
    const operating = result.sections.find((section) => section.id === 'operating');
    expect(operating?.lines.find((line) => line.key === 'addback')?.amount).toBe(30000);
  });

  it('prints the identity gap instead of hiding it when a ledger has no bucket', () => {
    const dataset = tradingDataset();
    // A legacy posting whose ledger group no longer resolves into the tree —
    // exactly the case the blueprint refuses to paper over.
    dataset.ledgers.push(
      entry('l-21', 'v-rent', 'PMT-2', '2025-05-20', 'Old Party Balances', 'party' as LedgerGroup, 5000, 0),
      entry('l-22', 'v-rent', 'PMT-2', '2025-05-20', 'Cash', 'cash', 0, 5000),
    );
    const result = cashFlowStatement(dataset, { from: FROM, to: TO });
    expect(result.unmapped).toHaveLength(1);
    expect(result.unmapped[0].ledgerName).toBe('Old Party Balances');
    expect(result.unmapped[0].movement).toBe(5000);
    const gap = result.lines.find((line) => line.key === 'unmapped');
    expect(gap?.amount).toBe(-5000);
    expect(gap?.note).toContain('Old Party Balances');
    expect(result.exportable).toBe(false);
    expect(result.netMovement).toBe(45000);
    expect(result.closingCash).toBe(45000);
    expect(result.difference).toBe(0);
  });

  it('shows a gap when the closing cash disagrees with the sections', () => {
    const dataset = tradingDataset();
    // Money that left the bank with no other leg — an unbalanced, impossible
    // posting, kept here only to prove the gate fires.
    dataset.ledgers.push(entry('l-23', 'v-rent', 'PMT-9', '2025-07-07', 'Bank', 'bank', 0, 12000));
    const result = cashFlowStatement(dataset, { from: FROM, to: TO });
    expect(result.difference).toBe(-12000);
    expect(result.reconciled).toBe(false);
    expect(result.exportable).toBe(false);
  });

  it('agrees with the cash balance the balance sheet would carry', () => {
    const dataset = tradingDataset();
    const result = cashFlowStatement(dataset, { from: FROM, to: TO });
    expect(cashBalanceAt(dataset, TO)).toBe(result.closingCash);
    // The statement's opening is the balance the day before the period starts.
    expect(cashBalanceAt(dataset, '2025-03-31')).toBe(result.openingCash);
  });

  it('respects the period window', () => {
    const result = cashFlowStatement(tradingDataset(), { from: FROM, to: '2025-06-30' });
    expect(result.operatingTotal).toBe(-150000);
    expect(result.investingTotal).toBe(-300000);
    expect(result.netMovement).toBe(50000);
    expect(result.difference).toBe(0);
  });
});

describe('direct cash flow (§23.4 "as a view, not a replacement")', () => {
  it('reaches the same three section totals from the counter sides', () => {
    const result = cashFlowStatement(tradingDataset(), { from: FROM, to: TO, method: 'direct' });
    expect(result.method).toBe('direct');
    expect(result.operatingTotal).toBe(-150000);
    expect(result.investingTotal).toBe(-300000);
    expect(result.financingTotal).toBe(500000);
    expect(result.netMovement).toBe(50000);
    expect(result.difference).toBe(0);
    const operating = result.sections.find((section) => section.id === 'operating');
    expect(operating?.lines.map((line) => line.label)).toEqual([
      'Receipts from customers',
      'Payments to suppliers',
      'Operating expenses paid',
    ]);
    expect(operating?.lines.map((line) => line.amount)).toEqual([118000, -218000, -50000]);
  });

  it('does not treat a bank-to-cash transfer as a receipt and a payment', () => {
    const dataset = tradingDataset();
    dataset.vouchers.push(voucher('v-contra', 'CON-1', 'contra', '2025-08-01', 'Cash withdrawn from bank'));
    dataset.ledgers.push(
      entry('l-24', 'v-contra', 'CON-1', '2025-08-01', 'Cash', 'cash', 20000, 0),
      entry('l-25', 'v-contra', 'CON-1', '2025-08-01', 'Bank', 'bank', 0, 20000),
    );
    const direct = cashFlowStatement(dataset, { from: FROM, to: TO, method: 'direct' });
    const labels = direct.sections.flatMap((section) => section.lines.map((line) => line.label));
    expect(labels).not.toContain('Cash-to-bank transfers');
    expect(labels).not.toContain('Counter-party: Bank');
    expect(direct.netMovement).toBe(50000);
    expect(direct.difference).toBe(0);
    expect(direct.closingCash).toBe(50000);
  });
});

describe('monthly series and ratios (§23.5)', () => {
  /** A trader carrying real balances: 236,000 receivables, 118,000 payables, 60,000 stock. */
  function balanceDataset(): ErpDataset {
    const base = tradingDataset({ accounts: [], ledgers: [], vouchers: [] });
    const accounts: LedgerAccount[] = [
      account('b-capital', 'Capital Account', 'capital'),
      account('b-bank', 'Bank', 'bank'),
      account('b-debtors', 'Sundry Debtors', 'debtor'),
      account('b-creditors', 'Sundry Creditors', 'creditor'),
      account('b-stock', 'Stock-in-Hand', 'stock'),
      account('b-sales', 'Sales', 'sales'),
      account('b-purchase', 'Purchases', 'purchase'),
      account('b-interest', 'Interest on Term Loan', 'expense'),
      account('b-loan', 'Term Loan A/c', 'liability'),
      account('b-ocgst', 'Output CGST', 'gst'),
      account('b-ocsgst', 'Output SGST', 'gst'),
      account('b-icgst', 'Input CGST', 'gst'),
      account('b-isgst', 'Input SGST', 'gst'),
    ];
    const vouchers: Voucher[] = [
      voucher('w-cap', 'JV-1', 'journal', '2025-04-01', 'Capital introduced'),
      voucher('w-loan', 'JV-2', 'journal', '2025-04-01', 'Term loan drawn'),
      voucher('w-inv', 'INV-1', 'sales', '2025-04-10', 'Two invoices'),
      voucher('w-pur', 'PUR-1', 'purchase', '2025-04-12', 'Goods bought'),
      voucher('w-stock', 'PUR-2', 'purchase', '2025-04-14', 'Stock bought for cash'),
      voucher('w-int', 'PMT-1', 'payment', '2025-04-30', 'Interest paid'),
    ];
    const ledgers: LedgerEntry[] = [
      entry('e-1', 'w-cap', 'JV-1', '2025-04-01', 'Bank', 'bank', 500000, 0),
      entry('e-2', 'w-cap', 'JV-1', '2025-04-01', 'Capital Account', 'capital', 0, 500000),
      entry('e-3', 'w-loan', 'JV-2', '2025-04-01', 'Bank', 'bank', 100000, 0),
      entry('e-4', 'w-loan', 'JV-2', '2025-04-01', 'Term Loan A/c', 'liability', 0, 100000),
      entry('e-5', 'w-inv', 'INV-1', '2025-04-10', 'Sundry Debtors', 'debtor', 236000, 0),
      entry('e-6', 'w-inv', 'INV-1', '2025-04-10', 'Sales', 'sales', 0, 200000),
      entry('e-7', 'w-inv', 'INV-1', '2025-04-10', 'Output CGST', 'gst', 0, 18000),
      entry('e-8', 'w-inv', 'INV-1', '2025-04-10', 'Output SGST', 'gst', 0, 18000),
      entry('e-9', 'w-pur', 'PUR-1', '2025-04-12', 'Purchases', 'purchase', 100000, 0),
      entry('e-10', 'w-pur', 'PUR-1', '2025-04-12', 'Input CGST', 'gst', 9000, 0),
      entry('e-11', 'w-pur', 'PUR-1', '2025-04-12', 'Input SGST', 'gst', 9000, 0),
      entry('e-12', 'w-pur', 'PUR-1', '2025-04-12', 'Sundry Creditors', 'creditor', 0, 118000),
      entry('e-13', 'w-stock', 'PUR-2', '2025-04-14', 'Stock-in-Hand', 'stock', 60000, 0),
      entry('e-14', 'w-stock', 'PUR-2', '2025-04-14', 'Bank', 'bank', 0, 60000),
      entry('e-15', 'w-int', 'PMT-1', '2025-04-30', 'Interest on Term Loan', 'expense', 20000, 0),
      entry('e-16', 'w-int', 'PMT-1', '2025-04-30', 'Bank', 'bank', 0, 20000),
    ];
    return { ...base, accounts, vouchers, ledgers };
  }

  it('gives one snapshot per month-end across the year', () => {
    const series = monthlySeries(balanceDataset(), FROM, TO);
    expect(series.map((row) => row.month)).toEqual([
      '2025-04', '2025-05', '2025-06', '2025-07', '2025-08', '2025-09',
      '2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03',
    ]);
    expect(series[0]).toEqual({ month: '2025-04', receivables: 236000, payables: 118000, inventories: 60000 });
  });

  it('keeps GST out of trade payables', () => {
    const series = monthlySeries(balanceDataset(), FROM, TO);
    // Creditors 118,000 only — Output CGST/SGST (36,000) are duties, not trade.
    expect(series[0].payables).toBe(118000);
  });

  it('computes the working-capital ratios from the averages', () => {
    const ratios = ratioSheet(balanceDataset(), { from: FROM, to: TO, cogs: 100000 });
    expect(ratios.monthsMeasured).toBe(12);
    expect(ratios.revenue).toBe(200000);
    expect(ratios.costOfGoodsSold).toBe(100000);
    expect(ratios.receivables).toBe(236000);
    expect(ratios.payables).toBe(118000);
    expect(ratios.inventories).toBe(60000);
    expect(ratios.cash).toBe(520000);
    expect(ratios.receivableDays).toBe(430.7);
    expect(ratios.payableDays).toBe(430.7);
    expect(ratios.inventoryDays).toBe(219);
    expect(ratios.cashConversionCycle).toBe(219);
    expect(ratios.inventoryTurnover).toBe(1.67);
  });

  it('computes the profitability and gearing ratios', () => {
    const ratios = ratioSheet(balanceDataset(), { from: FROM, to: TO, cogs: 100000 });
    expect(ratios.interestExpense).toBe(20000);
    expect(ratios.ebit).toBe(100000);
    expect(ratios.grossMarginPercent).toBe(50);
    expect(ratios.operatingMarginPercent).toBe(50);
    expect(ratios.netMarginPercent).toBe(40);
    expect(ratios.equity).toBe(500000);
    expect(ratios.borrowings).toBe(100000);
    expect(ratios.debtEquity).toBe(0.2);
    expect(ratios.interestCover).toBe(5);
    expect(ratios.currentRatio).toBeGreaterThan(1);
    expect(ratios.quickRatio).toBeLessThan(ratios.currentRatio ?? 0);
  });

  it('returns null rather than dividing by a zero base', () => {
    const empty = emptyDataset('2026-04-30');
    const ratios = ratioSheet(empty, { from: FROM, to: TO });
    expect(ratios.currentRatio).toBeNull();
    expect(ratios.receivableDays).toBeNull();
    expect(ratios.inventoryTurnover).toBeNull();
    expect(ratios.interestCover).toBeNull();
    expect(ratios.debtEquity).toBeNull();
    expect(ratios.monthsMeasured).toBe(12);
  });
});

describe('export rows', () => {
  it('carries the identity and the gate onto the CSV', () => {
    const result = cashFlowStatement(tradingDataset(), { from: FROM, to: TO });
    const rows = cashFlowCsv(result);
    expect(rows[0]).toEqual(['Cash flow statement', 'Indirect method', FROM, TO]);
    expect(rows[1]).toEqual(['Line', 'Amount']);
    expect(rows.some((row) => row[0] === 'Closing cash & bank' && row[1] === 50000)).toBe(true);
    expect(rows.some((row) => row[0] === 'Identity difference' && row[1] === 0)).toBe(true);
    expect(rows.at(-1)).toEqual(['Exportable', 'yes']);
  });
});
