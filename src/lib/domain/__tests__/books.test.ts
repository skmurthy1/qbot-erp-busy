// Books of account tests — the R1 register rows (R-004 cash, R-005/R-006 bank,
// R-020 group summary, R-021 masters usage, R-028 register roll-up). The rule a CA
// checks by hand is the rule these assert: a book's closing balance is the same
// number the trial balance prints, and a parent equals the sum of its children.
import { describe, expect, it } from 'vitest';

import { bankBook, cashBook, groupSummary, ledgerUsage, moneyBook, voucherTypeRollup } from '../books';
import { accountBalances, trialBalance, type ErpDataset, type ProjectedEntry } from '../accounts';
import type { LedgerGroup } from '../types';

let voucherSeq = 900;

function account(
  id: number,
  name: string,
  group: LedgerGroup,
  opening = 0,
  openingIsCredit = false,
): ErpDataset['accounts'][number] {
  return { id, name, group, openingBalance: opening, openingIsCredit, isSystem: false };
}

interface PostOptions {
  voucherId?: number;
  voucherType?: string;
  number?: string;
  party?: string;
  ref?: string;
}

/** Posts one half of a double entry. Debits are positive in `dr`, credits in `cr`. */
function post(
  dataset: ErpDataset,
  date: string,
  ledgerId: number,
  side: 'dr' | 'cr',
  amount: number,
  options: PostOptions = {},
): void {
  const target = dataset.accounts.find((a) => a.id === ledgerId)!;
  const voucherId = options.voucherId ?? ++voucherSeq;
  // The voucher's own type, exactly as the projection reads it: every leg of a
  // contra is a contra, not just the first one posted.
  const existing = dataset.vouchers.find((v) => v.id === voucherId);
  const voucherType = options.voucherType ?? existing?.type ?? 'journal';
  const entry: ProjectedEntry = {
    date,
    ledgerId,
    ledgerName: target.name,
    group: target.group,
    debit: side === 'dr' ? amount : 0,
    credit: side === 'cr' ? amount : 0,
    voucherId,
    voucherType,
    voucherNumber: options.number ?? `JV/${voucherId}`,
    partyName: options.party ?? null,
    refNumber: options.ref ?? null,
    narration: null,
  };
  dataset.entries.push(entry);
  if (!dataset.vouchers.some((v) => v.id === voucherId)) {
    dataset.vouchers.push({ id: voucherId, type: entry.voucherType, date });
  }
}

function emptyDataset(accounts: ErpDataset['accounts']): ErpDataset {
  return { accounts, entries: [], vouchers: [], stockItems: [], stockMovements: [] };
}

/** A trading set with a cash ledger, two bank ledgers and enough spread across
 *  groups that the group summary has real children to add up. */
function buildDataset(): ErpDataset {
  const dataset = emptyDataset([
    account(1, 'Cash-in-hand', 'cash', 5000),
    account(2, 'HDFL Current A/c', 'bank', 20000),
    account(3, 'ICICI Savings A/c', 'bank', 0),
    account(4, 'Sharma Traders', 'debtor', 15000),
    account(5, 'Modern Supplies', 'creditor', 12000, true),
    account(6, 'Sales', 'sales', 0),
    account(7, 'Purchases', 'purchase', 0),
    account(8, 'CGST', 'gst', 0),
    account(9, 'SGST', 'gst', 0),
    account(10, 'Rent', 'expense', 0),
    account(11, 'Capital', 'capital', 28000, true),
    account(12, 'Unused Loan A/c', 'liability', 0),
  ]);

  // Sales receipt into cash, with tax.
  post(dataset, '2026-04-05', 1, 'dr', 11800, { voucherId: 501, voucherType: 'sales', number: 'SAL/2026-27/0001', party: 'Sharma Traders', ref: 'INV-1' });
  post(dataset, '2026-04-05', 6, 'cr', 10000, { voucherId: 501 });
  post(dataset, '2026-04-05', 8, 'cr', 900, { voucherId: 501 });
  post(dataset, '2026-04-05', 9, 'cr', 900, { voucherId: 501 });

  // Purchase paid from the HDFC account.
  post(dataset, '2026-04-10', 7, 'dr', 20000, { voucherId: 502, voucherType: 'purchase', number: 'PUR/2026-27/0001', party: 'Modern Supplies' });
  post(dataset, '2026-04-10', 2, 'cr', 23600, { voucherId: 502 });
  post(dataset, '2026-04-10', 8, 'dr', 1800, { voucherId: 502 });
  post(dataset, '2026-04-10', 9, 'dr', 1800, { voucherId: 502 });

  // Contra: cash deposited into the ICICI account.
  post(dataset, '2026-04-20', 3, 'dr', 4000, { voucherId: 503, voucherType: 'contra', number: 'CON/2026-27/0001' });
  post(dataset, '2026-04-20', 1, 'cr', 4000, { voucherId: 503 });

  // Expense from cash.
  post(dataset, '2026-05-02', 10, 'dr', 3000, { voucherId: 504, voucherType: 'payment', number: 'PAY/2026-27/0001', party: 'Landlord' });
  post(dataset, '2026-05-02', 1, 'cr', 3000, { voucherId: 504 });

  // Receipt from the debtor into HDFC.
  post(dataset, '2026-05-15', 2, 'dr', 9000, { voucherId: 505, voucherType: 'receipt', number: 'RCP/2026-27/0001', party: 'Sharma Traders' });
  post(dataset, '2026-05-15', 4, 'cr', 9000, { voucherId: 505 });

  return dataset;
}

describe('cash book (R-004)', () => {
  it('day-ends on the same balance the trial balance prints', () => {
    const dataset = buildDataset();
    const book = cashBook(dataset, '2026-04-01', '2026-05-31');
    const tb = trialBalance(dataset, '2026-05-31');
    const cashRow = tb.rows.find((row) => row.name === 'Cash-in-hand')!;

    expect(book.sections).toHaveLength(1);
    expect(book.closing).toBe(cashRow.net);
    expect(book.closing).toBe(5000 + 11800 - 4000 - 3000);
  });

  it('keeps the running balance inside each section', () => {
    const book = cashBook(buildDataset(), '2026-04-01', '2026-05-31');
    const section = book.sections[0];
    expect(section.lines.map((line) => line.running)).toEqual([16800, 12800, 9800]);
    expect(section.closing).toBe(section.opening + section.receipts - section.payments);
  });

  it('summarises by day and ties the day totals to the book totals', () => {
    const book = cashBook(buildDataset(), '2026-04-01', '2026-05-31');
    expect(book.days.map((day) => day.date)).toEqual(['2026-04-05', '2026-04-20', '2026-05-02']);
    expect(book.days.reduce((sum, d) => sum + d.receipts, 0)).toBe(book.receipts);
    expect(book.days.reduce((sum, d) => sum + d.payments, 0)).toBe(book.payments);
    expect(book.days[book.days.length - 1].balance).toBe(book.closing);
  });

  it('reports contra as a memo so receipts minus payments still ties', () => {
    const book = cashBook(buildDataset(), '2026-04-01', '2026-05-31');
    expect(book.transfers).toBe(4000);
    expect(book.opening + book.receipts - book.payments).toBe(book.closing);
    expect(book.sections[0].lines.filter((line) => line.isTransfer)).toHaveLength(1);
  });

  it('names the other side of the entry when the voucher has no party', () => {
    const book = cashBook(buildDataset(), '2026-04-01', '2026-05-31');
    const lines = book.sections[0].lines;
    // The contra was raised with no party, so the particulars column reads off the
    // journals: the other leg is the ICICI account the cash went into.
    const contra = lines.find((line) => line.isTransfer)!;
    expect(contra.party).toBe('');
    expect(contra.particulars).toBe('ICICI Savings A/c');
    // A voucher that does name a party keeps it — the fallback never overwrites.
    expect(lines[0].particulars).toBe('Sharma Traders');
    // And the tax legs are not printed as parties.
    expect(contra.particulars).not.toContain('CGST');
  });

  it('names the tax head when the other side is nothing but tax', () => {
    const dataset = buildDataset();
    // A challan payment: cash out, two GST heads in, no party anywhere.
    post(dataset, '2026-05-20', 8, 'dr', 900, { voucherId: 510, voucherType: 'payment', number: 'PAY/2026-27/0002' });
    post(dataset, '2026-05-20', 9, 'dr', 900, { voucherId: 510 });
    post(dataset, '2026-05-20', 1, 'cr', 1800, { voucherId: 510 });
    const line = cashBook(dataset, '2026-05-01', '2026-05-31').sections[0].lines.find(
      (row) => row.voucherId === 510,
    )!;
    expect(line.party).toBe('');
    expect(line.particulars).toBe('CGST, SGST');
  });

  it('folds entries before the period into the opening balance', () => {
    const dataset = buildDataset();
    const book = cashBook(dataset, '2026-05-01', '2026-05-31');
    // April's receipt, contra and the master opening all sit in the opening line.
    expect(book.opening).toBe(12800);
    expect(book.receipts).toBe(0);
    expect(book.payments).toBe(3000);
    expect(book.closing).toBe(9800);
  });

  it('shows a ledger that only has a balance brought forward', () => {
    const dataset = buildDataset();
    // June has no cash movement at all. Tally still opens the page with the b/f
    // figure, so the ledger must not vanish just because its master opening is 0
    // and the period is empty — the selection follows the brought-forward balance.
    dataset.accounts.find((a) => a.id === 1)!.openingBalance = 0;
    const book = cashBook(dataset, '2026-06-01', '2026-06-30');
    expect(book.sections.map((section) => section.ledgerName)).toEqual(['Cash-in-hand']);
    // 11,800 receipt − 4,000 contra out − 3,000 payment, and no master opening.
    expect(book.opening).toBe(4800);
    expect(book.receipts).toBe(0);
    expect(book.payments).toBe(0);
    expect(book.closing).toBe(4800);
    expect(book.days).toHaveLength(0);
  });
});

describe('bank book (R-005 / R-006)', () => {
  it('lists every bank account when no ledger is picked', () => {
    const book = bankBook(buildDataset(), '2026-04-01', '2026-05-31');
    expect(book.groups).toEqual(['bank']);
    expect(book.sections.map((section) => section.ledgerName)).toEqual([
      'HDFL Current A/c',
      'ICICI Savings A/c',
    ]);
    // HDFC: 20,000 opening − 23,600 purchase paid + 9,000 receipt = 5,400.
    // ICICI: 4,000 contra in. The book is the sum of both.
    expect(book.closing).toBe(9400);
    expect(book.opening + book.receipts - book.payments).toBe(book.closing);
  });

  it('narrows to a single account with a running balance per line', () => {
    const hdfc = buildDataset().accounts.find((a) => a.name === 'HDFL Current A/c')!;
    const book = bankBook(buildDataset(), '2026-04-01', '2026-05-31', hdfc.id);
    expect(book.sections).toHaveLength(1);
    const section = book.sections[0];
    expect(section.opening).toBe(20000);
    expect(section.lines.map((line) => line.running)).toEqual([-3600, 5400]);
    expect(section.receipts).toBe(9000);
    expect(section.payments).toBe(23600);
    expect(section.closing).toBe(5400);
  });

  it('carries the voucher identity a bank statement needs', () => {
    const book = bankBook(buildDataset(), '2026-05-01', '2026-05-31');
    const line = book.sections[0].lines[0];
    expect(line).toMatchObject({
      voucherNumber: 'RCP/2026-27/0001',
      voucherType: 'receipt',
      party: 'Sharma Traders',
    });
  });

  it('hides an account with no opening and no activity', () => {
    const dataset = buildDataset();
    dataset.accounts.push(account(13, 'Yes Bank Dead A/c', 'bank', 0));
    const book = moneyBook(dataset, { from: '2026-04-01', to: '2026-05-31', groups: ['bank'] });
    expect(book.sections.map((s) => s.ledgerName)).not.toContain('Yes Bank Dead A/c');
  });
});

describe('group summary (R-020)', () => {
  it('adds children into every group, side and grand total', () => {
    const summary = groupSummary(buildDataset(), '2026-04-01', '2026-05-31');
    for (const side of summary.sides) {
      for (const field of ['opening', 'debit', 'credit', 'closing'] as const) {
        expect(side[field]).toBeCloseTo(side.groups.reduce((sum, g) => sum + g[field], 0), 2);
      }
      for (const group of side.groups) {
        expect(group.closing).toBeCloseTo(group.ledgers.reduce((sum, l) => sum + l.closing, 0), 2);
        expect(group.debit).toBeCloseTo(group.ledgers.reduce((sum, l) => sum + l.debit, 0), 2);
        expect(group.ledgerCount).toBe(group.ledgers.length);
      }
    }
    expect(summary.debit).toBeCloseTo(summary.sides.reduce((sum, s) => sum + s.debit, 0), 2);
    expect(summary.credit).toBeCloseTo(summary.sides.reduce((sum, s) => sum + s.credit, 0), 2);
  });

  it('prints the closing balances the trial balance prints', () => {
    const dataset = buildDataset();
    const summary = groupSummary(dataset, '2026-04-01', '2026-05-31');
    const tb = trialBalance(dataset, '2026-05-31');
    const ledgers = summary.sides.flatMap((side) => side.groups.flatMap((group) => group.ledgers));

    // closing is signed Dr+, so the trial balance's two columns are its halves.
    expect(ledgers.filter((l) => l.closing > 0).reduce((s, l) => s + l.closing, 0)).toBeCloseTo(tb.debitTotal, 2);
    expect(ledgers.filter((l) => l.closing < 0).reduce((s, l) => s - l.closing, 0)).toBeCloseTo(tb.creditTotal, 2);
    expect(ledgers).toHaveLength(tb.rows.length);
  });

  it('scopes turnover to the requested period', () => {
    const dataset = buildDataset();
    const summary = groupSummary(dataset, '2026-05-01', '2026-05-31');
    const expected = dataset.entries
      .filter((entry) => entry.date >= '2026-05-01' && entry.date <= '2026-05-31')
      .reduce((sum, entry) => sum + entry.debit, 0);
    expect(summary.debit).toBeCloseTo(expected, 2);
    expect(summary.debit).toBe(12000);
  });

  it('is self-detecting: a one-sided journal breaks the balance check', () => {
    const dataset = buildDataset();
    post(dataset, '2026-05-20', 10, 'dr', 750, { voucherId: 599, voucherType: 'payment', number: 'PAY/2026-27/0002' });
    const summary = groupSummary(dataset, '2026-04-01', '2026-05-31');
    expect(Math.abs(summary.difference)).toBeGreaterThan(0);
  });

  it('orders balance-sheet sides before the P&L sides', () => {
    const summary = groupSummary(buildDataset(), '2026-04-01', '2026-05-31');
    expect(summary.sides.map((side) => side.nature)).toEqual([
      'assets',
      'liabilities',
      'income',
      'expenses',
    ]);
    const bank = summary.sides[0].groups.find((group) => group.group === 'bank')!;
    expect(bank.label).toBe('Bank accounts');
  });

  it('links each ledger back to its master id for the drill-down', () => {
    const summary = groupSummary(buildDataset(), '2026-04-01', '2026-05-31');
    const cash = summary.sides[0].groups.find((group) => group.group === 'cash')!;
    expect(cash.ledgers[0].ledgerId).toBe(1);
  });
});

describe('ledger usage (R-021)', () => {
  it('reports the last date a ledger actually moved', () => {
    const usage = new Map(ledgerUsage(buildDataset()).map((row) => [row.ledgerId, row]));
    expect(usage.get(1)).toMatchObject({ name: 'Cash-in-hand', lastUsed: '2026-05-02', firstUsed: '2026-04-05' });
    expect(usage.get(1)!.postings).toBe(3);
    expect(usage.get(1)!.vouchers).toBe(3);
    expect(usage.get(12)).toMatchObject({ name: 'Unused Loan A/c', lastUsed: null, unused: true });
  });

  it('treats an opening balance as usage but not as activity', () => {
    const usage = new Map(ledgerUsage(buildDataset()).map((row) => [row.ledgerId, row]));
    const creditor = usage.get(5)!;
    expect(creditor.lastUsed).toBeNull();
    expect(creditor.hasOpening).toBe(true);
    expect(creditor.unused).toBe(false);
    const sales = usage.get(6)!;
    expect(sales.hasOpening).toBe(false);
    expect(sales.credit).toBe(10000);
    expect(sales.lastUsed).toBe('2026-04-05');
  });

  it('ignores the derived opening-stock accounts', () => {
    const dataset = buildDataset();
    dataset.accounts.push({
      id: -1,
      name: 'Opening Stock',
      group: 'asset',
      openingBalance: 4200,
      openingIsCredit: false,
      isSystem: true,
    });
    expect(ledgerUsage(dataset).map((row) => row.ledgerId)).not.toContain(-1);
  });
});

describe('voucher register roll-up (R-028)', () => {
  const row = (over: Partial<import('../books').RegisterVoucherRow>) => ({
    id: 1,
    number: 'SAL/2026-27/0001',
    type: 'sales',
    date: '2026-04-05',
    partyName: 'Sharma Traders',
    refNumber: null,
    narration: null,
    placeOfSupplyCode: '27',
    supplyType: 'intra',
    subtotal: 10000,
    cgst: 900,
    sgst: 900,
    igst: 0,
    cess: 0,
    roundOff: 0,
    total: 11800,
    status: 'saved',
    version: 1,
    fyLabel: '2026-27',
    ...over,
  });

  it('totals by type and keeps the money out of cancelled documents', () => {
    const rollup = voucherTypeRollup([
      row({ id: 1 }),
      row({ id: 2, number: 'SAL/2026-27/0002', status: 'cancelled' }),
      row({ id: 3, type: 'purchase', number: 'PUR/2026-27/0001', subtotal: 20000, total: 23600 }),
    ]);
    const sales = rollup.byType.find((r) => r.type === 'sales')!;
    expect(sales).toMatchObject({ count: 2, cancelled: 1, subtotal: 10000, total: 11800, tax: 1800 });
    expect(rollup.totals).toMatchObject({ count: 3, subtotal: 30000, total: 35400, cancelled: 1 });
  });

  it('labels a type the meta table does not know instead of dropping it', () => {
    const rollup = voucherTypeRollup([row({ id: 9, type: 'advanced_entry', total: 100, subtotal: 100 })]);
    expect(rollup.byType[0].label).toBe('advanced_entry');
  });
});

describe('money book against the shared balances helper', () => {
  it('agrees with accountBalances for a period that starts mid-year', () => {
    const dataset = buildDataset();
    const book = cashBook(dataset, '2026-04-20', '2026-04-30');
    const balances = accountBalances(dataset, { from: '2026-04-20', to: '2026-04-30' });
    expect(book.closing).toBe(balances.find((row) => row.name === 'Cash-in-hand')!.net);
  });
});
