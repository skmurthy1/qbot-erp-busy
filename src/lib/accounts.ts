import type { ErpDataset, LedgerGroup } from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { activeVouchers, financialYearPeriod } from './dataset';
import { closingStockValue, openingStockValue } from './inventory';
import { round2 } from './money';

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

export function accountBalances(
  dataset: ErpDataset,
  options: BalanceOptions = {},
): AccountBalance[] {
  const { from, to } = options;
  const rows = new Map<string, AccountBalance>();

  const ensure = (
    name: string,
    group: LedgerGroup,
    isSystem = false,
  ): AccountBalance => {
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
    const signed =
      account.openingType === 'cr' ? -Math.abs(account.openingBalance) : account.openingBalance;
    row.opening = round2(row.opening + signed);
  }

  for (const entry of dataset.ledgers) {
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

  return Array.from(rows.values()).sort((left, right) =>
    left.group.localeCompare(right.group) || left.name.localeCompare(right.name),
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
    dataset.stockItems.length > 0
      ? round2(openingStock + purchases - closingStock)
      : purchases;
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
    salesCount: activeVouchers(dataset).filter(
      (voucher) =>
        voucher.type === 'sales' && voucher.date >= from && voucher.date <= to,
    ).length,
    purchaseCount: activeVouchers(dataset).filter(
      (voucher) =>
        voucher.type === 'purchase' && voucher.date >= from && voucher.date <= to,
    ).length,
    expenseLines,
    incomeLines,
  };
}

/**
 * J-6 — a balance-sheet figure is not a number that appeared from nowhere. Every line carries the
 * ledgers that make it up, in the same order a reader would open them, so the statements screen can
 * walk figure → ledger → posting → voucher without a second query against anything.
 *
 * `source` says where the last step goes: a ledger drills into its postings, inventory drills into
 * stock, and profit is a P&L total rather than a single account.
 */
export interface BalanceSheetLedgerRow {
  key: string;
  name: string;
  group: LedgerGroup;
  amount: number;
  source: 'ledger' | 'inventory' | 'profit';
}

export interface BalanceSheetGroupRow {
  label: string;
  amount: number;
  ledgers: BalanceSheetLedgerRow[];
}

export interface BalanceSheet {
  assets: BalanceSheetGroupRow[];
  liabilities: BalanceSheetGroupRow[];
  totalAssets: number;
  totalLiabilities: number;
  difference: number;
  netProfit: number;
}

export function balanceSheet(dataset: ErpDataset, asOf: ISODate): BalanceSheet {
  const rows = accountBalances(dataset, { to: asOf });
  const ledgersFor = (
    groups: LedgerGroup[],
    creditNature: boolean,
    keep?: (net: number) => boolean,
  ): BalanceSheetLedgerRow[] =>
    rows
      .filter((row) => groups.includes(row.group) && (keep ? keep(row.net) : true))
      .map((row) => ({
        key: row.key,
        name: row.name,
        group: row.group,
        amount: round2(creditNature ? -row.net : row.net),
        source: 'ledger' as const,
      }))
      .filter((row) => row.amount !== 0)
      .sort((left, right) => Math.abs(right.amount) - Math.abs(left.amount));

  const sumLedgers = (ledgers: BalanceSheetLedgerRow[]): number =>
    round2(ledgers.reduce((total, row) => total + row.amount, 0));

  const debtorLedgers = ledgersFor(['debtor'], false);
  const cashLedgers = ledgersFor(['cash', 'bank'], false);
  const otherAssetLedgers = ledgersFor(['asset'], false);
  const stock = closingStockValue(dataset, asOf);
  const gstAssetLedgers = ledgersFor(['gst'], false, (net) => net > 0);
  const gstLiabilityLedgers = ledgersFor(['gst'], false, (net) => net < 0).map((row) => ({
    ...row,
    amount: round2(-row.amount),
  }));
  const payableLedgers = ledgersFor(['creditor'], true);
  const loanLedgers = ledgersFor(['liability'], true);
  const capitalLedgers = ledgersFor(['capital'], true);

  const fyStart = financialYearPeriod(asOf).from;
  const pnl = profitAndLossStatement(dataset, fyStart, asOf);
  const netProfit = pnl.netProfit;

  // Tally and BUSY both show a Stock Adjustment A/c on the balance sheet, and this is the
  // reason. Goods are valued on the inventory screens, not in a ledger, so the stock the
  // business opened the year with has no account to sit in: the asset side carries the
  // closing value and the year's profit is charged with the movement (opening stock is
  // deducted in cost of goods sold). Without this line every trading company's balance
  // sheet is short by exactly its opening stock, however carefully its ledgers were entered.
  const stockAdjustment = dataset.stockItems.length > 0 ? pnl.openingStock : 0;

  // Synthetic lines are still rows with one "ledger": the drill ends at inventory or at the P&L,
  // and saying so is more honest than an empty expansion.
  const closingStockLedger: BalanceSheetLedgerRow = {
    key: 'closing-stock',
    name: 'Closing stock (inventory valuation)',
    group: 'asset',
    amount: round2(stock),
    source: 'inventory',
  };
  const stockAdjustmentLedger: BalanceSheetLedgerRow = {
    key: 'stock-adjustment',
    name: 'Opening stock charged to the trading account',
    group: 'liability',
    amount: round2(stockAdjustment),
    source: 'profit',
  };
  const profitLedger: BalanceSheetLedgerRow = {
    key: 'retained-profit',
    name: 'Profit for the year per profit & loss',
    group: 'capital',
    amount: round2(netProfit),
    source: 'profit',
  };

  const assets: BalanceSheetGroupRow[] = [
    { label: 'Debtors / receivables', amount: sumLedgers(debtorLedgers), ledgers: debtorLedgers },
    { label: 'Cash and bank', amount: sumLedgers(cashLedgers), ledgers: cashLedgers },
    {
      label: 'Closing stock',
      amount: round2(stock),
      ledgers: stock !== 0 ? [closingStockLedger] : [],
    },
    { label: 'Other assets', amount: sumLedgers(otherAssetLedgers), ledgers: otherAssetLedgers },
    { label: 'GST input credit', amount: sumLedgers(gstAssetLedgers), ledgers: gstAssetLedgers },
  ].filter((row) => row.amount !== 0);

  const liabilities: BalanceSheetGroupRow[] = [
    { label: 'Creditors / payables', amount: sumLedgers(payableLedgers), ledgers: payableLedgers },
    {
      label: 'GST payable',
      amount: sumLedgers(gstLiabilityLedgers),
      ledgers: gstLiabilityLedgers,
    },
    { label: 'Other liabilities', amount: sumLedgers(loanLedgers), ledgers: loanLedgers },
    {
      label: 'Stock adjustment',
      amount: round2(stockAdjustment),
      ledgers: stockAdjustment !== 0 ? [stockAdjustmentLedger] : [],
    },
    { label: 'Capital accounts', amount: sumLedgers(capitalLedgers), ledgers: capitalLedgers },
    {
      label: 'Retained profit for the year',
      amount: round2(netProfit),
      ledgers: netProfit !== 0 ? [profitLedger] : [],
    },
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
  receivables: number;
  payables: number;
  cash: number;
  stock: number;
  currentAssets: number;
  currentLiabilities: number;
}

export function ratioAnalysis(dataset: ErpDataset, from: ISODate, to: ISODate): RatioAnalysis {
  const pnl = profitAndLossStatement(dataset, from, to);
  const rows = accountBalances(dataset, { to });
  const sumNet = (groups: LedgerGroup[]) =>
    round2(
      rows
        .filter((row) => groups.includes(row.group))
        .reduce((sum, row) => sum + row.net, 0),
    );

  const receivables = Math.max(0, sumNet(['debtor']));
  const payables = Math.max(0, -sumNet(['creditor']));
  const cash = sumNet(['cash', 'bank']);
  const stock = closingStockValue(dataset, to);
  const gstPayable = Math.max(0, -sumNet(['gst']));
  const currentAssets = round2(cash + receivables + stock);
  const currentLiabilities = round2(payables + gstPayable);
  const workingCapital = round2(currentAssets - currentLiabilities);
  const averageStock = round2((openingStockValue(dataset) + stock) / 2);

  return {
    grossMarginPercent: pnl.grossMarginPercent,
    netMarginPercent: pnl.netMarginPercent,
    currentRatio: currentLiabilities > 0 ? round2(currentAssets / currentLiabilities) : 0,
    quickRatio:
      currentLiabilities > 0
        ? round2((currentAssets - stock) / currentLiabilities)
        : 0,
    debtorDays: pnl.netRevenue > 0 ? round2((receivables / pnl.netRevenue) * 365) : 0,
    creditorDays:
      pnl.costOfGoodsSold > 0 ? round2((payables / pnl.costOfGoodsSold) * 365) : 0,
    stockTurnover:
      averageStock > 0 ? round2(pnl.costOfGoodsSold / averageStock) : 0,
    returnOnRevenue:
      pnl.netRevenue > 0 ? round2((pnl.netProfit / pnl.netRevenue) * 100) : 0,
    workingCapital,
    receivables,
    payables,
    cash,
    stock,
    currentAssets,
    currentLiabilities,
  };
}
