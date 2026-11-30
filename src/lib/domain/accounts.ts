// Lifted-and-shifted from the prototype (D:/coder/src/lib/accounts.ts) per the
// blueprint §11 verdict — the functions keep their signatures and are fed by a
// dataset projected from SQL (postings + ledgers + stock) instead of the old
// localStorage blob. Golden results must not change.
import { round2 } from './money';
import type { ISODate, LedgerGroup } from './types';

export interface ProjectedAccount {
  id: number;
  name: string;
  group: LedgerGroup;
  openingBalance: number;
  openingIsCredit: boolean;
  isSystem: boolean;
}

export interface ProjectedEntry {
  date: ISODate;
  ledgerId: number;
  ledgerName: string;
  group: LedgerGroup;
  debit: number;
  credit: number;
  /** Voucher identity, carried so the books of account (cash/bank/voucher
   *  register) can print "who paid, against which number" without a second
   *  query. Statement maths in this file ignores these fields, so the golden
   *  trial-balance / P&L / balance-sheet results are unchanged. */
  voucherId: number;
  voucherType: string;
  voucherNumber: string;
  partyName: string | null;
  refNumber: string | null;
  narration: string | null;
}

export interface ProjectedItem {
  id: number;
  name: string;
  openingQty: number;
  openingRate: number;
}

/** Live documents only — a cancelled voucher is dropped by the projection, so
 *  document counts (P&L salesCount / purchaseCount) and stock movements never
 *  carry money or goods that the journals already gave back. */
export interface ProjectedVoucherRow {
  id: number;
  type: string;
  date: ISODate;
}

export interface ProjectedStockMovement {
  itemId: number;
  date: ISODate;
  /** Signed: positive = stock in (purchase / credit note / stock journal in),
   *  negative = stock out (sales / debit note / stock journal out). */
  qty: number;
  value: number;
}

export interface ErpDataset {
  accounts: ProjectedAccount[];
  entries: ProjectedEntry[];
  vouchers: ProjectedVoucherRow[];
  stockItems: ProjectedItem[];
  stockMovements: ProjectedStockMovement[];
}

export interface AccountBalance {
  key: string;
  name: string;
  group: LedgerGroup;
  opening: number;
  debit: number;
  credit: number;
  net: number;
  isSystem: boolean;
}

interface BalanceOptions {
  from?: ISODate;
  to?: ISODate;
}

export function accountBalances(dataset: ErpDataset, options: BalanceOptions = {}): AccountBalance[] {
  const { from, to } = options;
  const rows = new Map<string, AccountBalance>();

  const ensure = (name: string, group: LedgerGroup, isSystem = false): AccountBalance => {
    const key = name.trim().toLowerCase();
    let row = rows.get(key);
    if (!row) {
      row = { key, name, group, opening: 0, debit: 0, credit: 0, net: 0, isSystem };
      rows.set(key, row);
    }
    return row;
  };

  for (const account of dataset.accounts) {
    const row = ensure(account.name, account.group, Boolean(account.isSystem));
    const signed = account.openingIsCredit
      ? -Math.abs(account.openingBalance)
      : Math.abs(account.openingBalance);
    row.opening = round2(row.opening + signed);
  }

  for (const entry of dataset.entries) {
    if (to && entry.date > to) continue;
    const row = ensure(entry.ledgerName, entry.group);
    if (from && entry.date >= from) {
      row.debit = round2(row.debit + entry.debit);
      row.credit = round2(row.credit + entry.credit);
    } else {
      row.opening = round2(row.opening + entry.debit - entry.credit);
    }
  }

  for (const row of rows.values()) {
    row.net = round2(row.opening + row.debit - row.credit);
  }

  return Array.from(rows.values()).sort(
    (left, right) => left.group.localeCompare(right.group) || left.name.localeCompare(right.name),
  );
}

export interface TrialBalanceRow extends AccountBalance {
  debitBalance: number;
  creditBalance: number;
}

export interface TrialBalance {
  rows: TrialBalanceRow[];
  debitTotal: number;
  creditTotal: number;
  difference: number;
}

export function trialBalance(dataset: ErpDataset, asOf: ISODate): TrialBalance {
  const rows = accountBalances(dataset, { to: asOf }).map((row) => ({
    ...row,
    debitBalance: row.net > 0 ? row.net : 0,
    creditBalance: row.net < 0 ? -row.net : 0,
  }));
  const debitTotal = round2(rows.reduce((sum, row) => sum + row.debitBalance, 0));
  const creditTotal = round2(rows.reduce((sum, row) => sum + row.creditBalance, 0));
  return {
    rows,
    debitTotal,
    creditTotal,
    difference: round2(Math.abs(debitTotal - creditTotal)),
  };
}

export interface ProfitAndLossStatement {
  revenue: number;
  salesReturns: number;
  netRevenue: number;
  openingStock: number;
  purchases: number;
  purchaseReturns: number;
  closingStock: number;
  costOfGoodsSold: number;
  grossProfit: number;
  expenses: number;
  otherIncome: number;
  netProfit: number;
  grossMarginPercent: number;
  netMarginPercent: number;
  salesCount: number;
  purchaseCount: number;
  expenseLines: { name: string; amount: number }[];
  incomeLines: { name: string; amount: number }[];
}

export function profitAndLossStatement(
  dataset: ErpDataset,
  from: ISODate,
  to: ISODate,
): ProfitAndLossStatement {
  const rows = accountBalances(dataset, { from, to });

  const revenueGross = round2(
    rows
      .filter((row) => row.group === 'sales' && row.name.toLowerCase() !== 'sales returns')
      .reduce((sum, row) => sum + row.credit - row.debit, 0),
  );
  const salesReturns = round2(
    rows
      .filter((row) => row.name.toLowerCase() === 'sales returns')
      .reduce((sum, row) => sum + row.debit - row.credit, 0),
  );
  const purchasesGross = round2(
    rows
      .filter((row) => row.group === 'purchase' && row.name.toLowerCase() !== 'purchase returns')
      .reduce((sum, row) => sum + row.debit - row.credit, 0),
  );
  const purchaseReturns = round2(
    rows
      .filter((row) => row.name.toLowerCase() === 'purchase returns')
      .reduce((sum, row) => sum + row.credit - row.debit, 0),
  );

  const netRevenue = round2(revenueGross - salesReturns);
  const purchases = round2(purchasesGross - purchaseReturns);
  const openingStock = openingStockValue(dataset);
  const closingStock = closingStockValue(dataset, to);
  const costOfGoodsSold =
    dataset.stockItems.length > 0 ? round2(openingStock + purchases - closingStock) : purchases;
  const grossProfit = round2(netRevenue - costOfGoodsSold);
  const expenseLines = rows
    .filter((row) => row.group === 'expense')
    .map((row) => ({ name: row.name, amount: round2(row.debit - row.credit) }))
    .filter((line) => line.amount !== 0);
  const incomeLines = rows
    .filter((row) => row.group === 'income')
    .map((row) => ({ name: row.name, amount: round2(row.credit - row.debit) }))
    .filter((line) => line.amount !== 0);
  const expenses = round2(expenseLines.reduce((sum, line) => sum + line.amount, 0));
  const otherIncome = round2(incomeLines.reduce((sum, line) => sum + line.amount, 0));
  const netProfit = round2(grossProfit + otherIncome - expenses);

  return {
    revenue: revenueGross,
    salesReturns,
    netRevenue,
    openingStock,
    purchases,
    purchaseReturns,
    closingStock,
    costOfGoodsSold,
    grossProfit,
    expenses,
    otherIncome,
    netProfit,
    grossMarginPercent: netRevenue > 0 ? round2((grossProfit / netRevenue) * 100) : 0,
    netMarginPercent: netRevenue > 0 ? round2((netProfit / netRevenue) * 100) : 0,
    salesCount: dataset.vouchers.filter((v) => v.type === 'sales' && v.date >= from && v.date <= to)
      .length,
    purchaseCount: dataset.vouchers.filter(
      (v) => v.type === 'purchase' && v.date >= from && v.date <= to,
    ).length,
    expenseLines,
    incomeLines,
  };
}

export interface BalanceSheetGroupRow {
  label: string;
  amount: number;
}

export interface BalanceSheet {
  assets: BalanceSheetGroupRow[];
  liabilities: BalanceSheetGroupRow[];
  totalAssets: number;
  totalLiabilities: number;
  difference: number;
  netProfit: number;
}

export function balanceSheet(dataset: ErpDataset, asOf: ISODate, fyFrom: ISODate): BalanceSheet {
  const rows = accountBalances(dataset, { to: asOf });
  const groupBalance = (groups: LedgerGroup[], creditNature: boolean): number =>
    round2(rows.filter((row) => groups.includes(row.group)).reduce((sum, row) => sum + (creditNature ? -row.net : row.net), 0));

  const receivables = groupBalance(['debtor'], false);
  const cashBank = groupBalance(['cash', 'bank'], false);
  // 'Opening Stock' (the derived opening entry, see projection) is superseded
  // here: the closing-stock line already values the whole inventory — keeping
  // the opening entry would double count it.
  const otherAssets = round2(
    rows
      .filter((row) => row.group === 'asset' && row.name !== 'Opening Stock')
      .reduce((sum, row) => sum + row.net, 0),
  );
  const stock = closingStockValue(dataset, asOf);
  const gstNet = groupBalance(['gst'], false);
  const gstAsset = gstNet > 0 ? gstNet : 0;
  const gstLiability = gstNet < 0 ? -gstNet : 0;
  const payables = groupBalance(['creditor'], true);
  const loans = round2(
    rows.filter((row) => row.group === 'liability').reduce((sum, row) => sum + -row.net, 0),
  );
  const capital = groupBalance(['capital'], true);

  const pnl = profitAndLossStatement(dataset, fyFrom, asOf);
  const netProfit = pnl.netProfit;

  const assets = [
    { label: 'Debtors / receivables', amount: receivables },
    { label: 'Cash and bank', amount: cashBank },
    { label: 'Closing stock', amount: stock },
    { label: 'Other assets', amount: otherAssets },
    { label: 'GST input credit', amount: gstAsset },
  ].filter((row) => row.amount !== 0);

  const liabilities = [
    { label: 'Creditors / payables', amount: payables },
    { label: 'GST payable', amount: gstLiability },
    { label: 'Other liabilities', amount: loans },
    { label: 'Capital accounts', amount: capital },
    { label: 'Retained profit for the year', amount: netProfit },
  ].filter((row) => row.amount !== 0);

  const totalAssets = round2(assets.reduce((sum, row) => sum + row.amount, 0));
  const totalLiabilities = round2(liabilities.reduce((sum, row) => sum + row.amount, 0));

  return {
    assets,
    liabilities,
    totalAssets,
    totalLiabilities,
    difference: round2(Math.abs(totalAssets - totalLiabilities)),
    netProfit,
  };
}

export interface RatioAnalysis {
  grossMarginPercent: number;
  netMarginPercent: number;
  currentRatio: number;
  quickRatio: number;
  debtorDays: number;
  creditorDays: number;
  stockTurnover: number;
  returnOnRevenue: number;
  workingCapital: number;
}

export function ratioAnalysis(dataset: ErpDataset, from: ISODate, to: ISODate): RatioAnalysis {
  const pnl = profitAndLossStatement(dataset, from, to);
  const rows = accountBalances(dataset, { to });
  const sumNet = (groups: LedgerGroup[]) =>
    round2(rows.filter((row) => groups.includes(row.group)).reduce((sum, row) => sum + row.net, 0));

  const receivables = Math.max(0, sumNet(['debtor']));
  const payables = Math.max(0, -sumNet(['creditor']));
  const cash = sumNet(['cash', 'bank']);
  const stock = closingStockValue(dataset, to);
  const gstPayable = Math.max(0, -sumNet(['gst']));
  const currentAssets = round2(cash + receivables + stock);
  const currentLiabilities = round2(payables + gstPayable);
  const averageStock = round2((openingStockValue(dataset) + stock) / 2);

  return {
    grossMarginPercent: pnl.grossMarginPercent,
    netMarginPercent: pnl.netMarginPercent,
    currentRatio: currentLiabilities > 0 ? round2(currentAssets / currentLiabilities) : 0,
    quickRatio:
      currentLiabilities > 0 ? round2((currentAssets - stock) / currentLiabilities) : 0,
    debtorDays: pnl.netRevenue > 0 ? round2((receivables / pnl.netRevenue) * 365) : 0,
    creditorDays:
      pnl.costOfGoodsSold > 0 ? round2((payables / pnl.costOfGoodsSold) * 365) : 0,
    stockTurnover: averageStock > 0 ? round2(pnl.costOfGoodsSold / averageStock) : 0,
    returnOnRevenue: pnl.netRevenue > 0 ? round2((pnl.netProfit / pnl.netRevenue) * 100) : 0,
    workingCapital: round2(currentAssets - currentLiabilities),
  };
}

// --- Stock valuation (lite R1 port of inventory.ts; weighted-average at close) ---

export function openingStockValue(dataset: ErpDataset): number {
  return round2(
    dataset.stockItems.reduce((sum, item) => sum + item.openingQty * item.openingRate, 0),
  );
}

const STOCK_IN: string[] = ['purchase', 'credit_note', 'stock_journal'];
const STOCK_OUT: string[] = ['sales', 'debit_note'];

export function closingStockValue(dataset: ErpDataset, asOf?: ISODate): number {
  return round2(
    dataset.stockItems.reduce((sum, item) => {
      const movements = dataset.stockMovements.filter(
        (m) => m.itemId === item.id && (asOf === undefined || m.date <= asOf),
      );
      const delta = movements.reduce((acc, m) => acc + m.qty, 0);
      const valueDelta = movements.reduce((acc, m) => acc + m.value, 0);
      const qty = item.openingQty + delta;
      const value = round2(item.openingQty * item.openingRate) + valueDelta;
      return sum + (qty > 0 ? round2(value) : 0);
    }, 0),
  );
}

export function movementDirection(type: string): 'in' | 'out' | null {
  if (STOCK_IN.includes(type)) return 'in';
  if (STOCK_OUT.includes(type)) return 'out';
  return null;
}
