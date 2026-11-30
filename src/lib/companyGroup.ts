import type { ISODate, TenantClient } from '@/types/admin';
import type { ErpDataset, LedgerGroup } from '@/types/erp';
import type { CompanyGroup } from '@/types/state';
import { accountBalances, balanceSheet, profitAndLossStatement, type AccountBalance } from './accounts';
import { activeVouchers } from './dataset';
import { formatINRDecimal, round2 } from './money';

/**
 * P-215 / P-102 / P-107 — reading several companies at once.
 *
 * Every statement primitive in `accounts.ts` takes exactly one dataset, which is right for
 * a single company and wrong for a group. Rather than rewrite the maths, this module reads
 * each company through the vetted primitives and merges the *results*. Two companies both
 * holding a "Bank Charges" ledger merge into one line; two companies with the same head
 * under different names still appear separately, because merging on the group alone would
 * hide which company the money is in.
 *
 * Consolidation subtracts what the group owes itself. A party ledger whose GSTIN is the
 * GSTIN of another company in the same group is an intra-group balance, not a third-party
 * one, so it is removed from both debtors and creditors. Where the two sides disagree —
 * one company has booked the bill and the other has not — the smaller figure is eliminated
 * and the remainder is reported rather than quietly written off.
 */

/** One company as the group sees it: the client's own GSTIN is what makes it matchable. */
export interface GroupCompany {
  clientId: string;
  name: string;
  gstin: string;
  dataset: ErpDataset;
}

/** Build the reading list for a group, skipping members whose company has gone. */
export function groupCompanies(
  clients: TenantClient[],
  erpData: Record<string, ErpDataset>,
  clientIds: string[],
): GroupCompany[] {
  const rows: GroupCompany[] = [];
  for (const clientId of clientIds) {
    const client = clients.find((candidate) => candidate.id === clientId);
    const dataset = erpData[clientId];
    if (!client || !dataset) continue;
    rows.push({ clientId, name: client.businessName, gstin: client.gstin, dataset });
  }
  return rows;
}

/**
 * Combined figures need at least two live companies. The screen asks for the second one
 * instead of printing a group report that is really a single-company report.
 */
export function groupReadiness(
  group: CompanyGroup | undefined,
  companies: GroupCompany[],
): string | null {
  if (!group) return 'Pick or create a group to see combined figures.';
  const missing = group.clientIds.length - companies.length;
  if (companies.length < 2) {
    const short = `Add at least two companies to ${group.name} before reading combined reports.`;
    if (missing <= 0) return short;
    return (
      `${missing} member ${missing === 1 ? 'company is' : 'companies are'} no longer available and ${missing === 1 ? 'is' : 'are'} left out. ` +
      short
    );
  }
  if (missing > 0) {
    return `${missing} member ${missing === 1 ? 'company is' : 'companies are'} no longer available and ${missing === 1 ? 'is' : 'are'} left out.`;
  }
  return null;
}

export const GROUP_LABELS: Record<LedgerGroup, string> = {
  debtor: 'Sundry debtors',
  creditor: 'Sundry creditors',
  sales: 'Sales accounts',
  purchase: 'Purchase accounts',
  cash: 'Cash-in-hand',
  bank: 'Bank accounts',
  gst: 'GST',
  expense: 'Expenses',
  income: 'Incomes',
  asset: 'Fixed and other assets',
  liability: 'Loans and liabilities',
  capital: 'Capital accounts',
  stock: 'Stock-in-hand',
};

/** How a group trial balance is stacked: balance-sheet heads first, then P&L heads. */
const GROUP_ORDER: LedgerGroup[] = [
  'capital',
  'liability',
  'creditor',
  'bank',
  'cash',
  'stock',
  'debtor',
  'gst',
  'asset',
  'purchase',
  'sales',
  'expense',
  'income',
];

function nameKey(value: string): string {
  return value.trim().toLowerCase();
}

export interface CombinedRow {
  key: string;
  name: string;
  group: LedgerGroup;
  opening: number;
  debit: number;
  credit: number;
  /** Signed: debit positive, credit negative. */
  net: number;
  debitBalance: number;
  creditBalance: number;
  /** How many of the group's companies carry this head. */
  companies: number;
}

export interface CombinedGroupTotal {
  group: LedgerGroup;
  label: string;
  debit: number;
  credit: number;
}

export interface CombinedTrialBalance {
  rows: CombinedRow[];
  byGroup: CombinedGroupTotal[];
  debitTotal: number;
  creditTotal: number;
  difference: number;
  companies: number;
}

/**
 * Merge the ledgers of every company in the group. The per-company balances are struck with
 * the same window, so a group trial balance reads the way the individual ones do.
 */
export function combineTrialBalance(
  companies: GroupCompany[],
  options: { from?: ISODate; to?: ISODate } = {},
): CombinedTrialBalance {
  const merged = new Map<string, CombinedRow>();
  for (const company of companies) {
    const rows: AccountBalance[] = accountBalances(company.dataset, options);
    for (const row of rows) {
      const existing = merged.get(row.key);
      if (existing) {
        existing.opening = round2(existing.opening + row.opening);
        existing.debit = round2(existing.debit + row.debit);
        existing.credit = round2(existing.credit + row.credit);
        existing.net = round2(existing.net + row.net);
        existing.companies += 1;
      } else {
        merged.set(row.key, { ...row, debitBalance: 0, creditBalance: 0, companies: 1 });
      }
    }
  }
  const rows = Array.from(merged.values()).map((row) => ({
    ...row,
    debitBalance: row.net > 0 ? row.net : 0,
    creditBalance: row.net < 0 ? -row.net : 0,
  }));
  rows.sort((left, right) => {
    const order = GROUP_ORDER.indexOf(left.group) - GROUP_ORDER.indexOf(right.group);
    return order !== 0 ? order : left.name.localeCompare(right.name);
  });

  const buckets = new Map<LedgerGroup, CombinedGroupTotal>();
  for (const row of rows) {
    const bucket = buckets.get(row.group) ?? {
      group: row.group,
      label: GROUP_LABELS[row.group],
      debit: 0,
      credit: 0,
    };
    bucket.debit = round2(bucket.debit + row.debitBalance);
    bucket.credit = round2(bucket.credit + row.creditBalance);
    buckets.set(row.group, bucket);
  }

  const debitTotal = round2(rows.reduce((sum, row) => sum + row.debitBalance, 0));
  const creditTotal = round2(rows.reduce((sum, row) => sum + row.creditBalance, 0));
  return {
    rows,
    byGroup: GROUP_ORDER.filter((group) => buckets.has(group)).map((group) => buckets.get(group) as CombinedGroupTotal),
    debitTotal,
    creditTotal,
    difference: round2(Math.abs(debitTotal - creditTotal)),
    companies: companies.length,
  };
}

export interface SheetLine {
  label: string;
  amount: number;
}

export interface CombinedBalanceSheet {
  assets: SheetLine[];
  liabilities: SheetLine[];
  totalAssets: number;
  totalLiabilities: number;
  difference: number;
  /** What the group owed itself at the date, taken out of both sides. */
  eliminatedReceivables: number;
  eliminatedPayables: number;
  netProfit: number;
  /** Signed sum of each company's own out-of-balance amount, kept visible on purpose. */
  perCompanyDifference: number;
}

export const DEBTOR_LINE = 'Debtors / receivables';
export const CREDITOR_LINE = 'Creditors / payables';

/**
 * Add the balance sheets line by line, then subtract the intra-group balances from both
 * sides. A group of companies that each balance still balances after elimination.
 */
export function combineBalanceSheet(
  companies: GroupCompany[],
  asOf: ISODate,
  eliminated: { receivables: number; payables: number } = { receivables: 0, payables: 0 },
): CombinedBalanceSheet {
  const assets = new Map<string, number>();
  const liabilities = new Map<string, number>();
  let perCompanyDifference = 0;
  let netProfit = 0;

  for (const company of companies) {
    const sheet = balanceSheet(company.dataset, asOf);
    for (const line of sheet.assets) {
      assets.set(line.label, round2((assets.get(line.label) ?? 0) + line.amount));
    }
    for (const line of sheet.liabilities) {
      liabilities.set(line.label, round2((liabilities.get(line.label) ?? 0) + line.amount));
    }
    netProfit = round2(netProfit + sheet.netProfit);
    perCompanyDifference = round2(perCompanyDifference + (sheet.totalAssets - sheet.totalLiabilities));
  }

  if (eliminated.receivables) {
    assets.set(DEBTOR_LINE, round2((assets.get(DEBTOR_LINE) ?? 0) - eliminated.receivables));
  }
  if (eliminated.payables) {
    liabilities.set(CREDITOR_LINE, round2((liabilities.get(CREDITOR_LINE) ?? 0) - eliminated.payables));
  }

  const toLines = (map: Map<string, number>): SheetLine[] =>
    Array.from(map.entries())
      .filter(([, amount]) => amount !== 0)
      .map(([label, amount]) => ({ label, amount }));
  const assetLines = toLines(assets);
  const liabilityLines = toLines(liabilities);
  const totalAssets = round2(assetLines.reduce((sum, line) => sum + line.amount, 0));
  const totalLiabilities = round2(liabilityLines.reduce((sum, line) => sum + line.amount, 0));

  return {
    assets: assetLines,
    liabilities: liabilityLines,
    totalAssets,
    totalLiabilities,
    difference: round2(Math.abs(totalAssets - totalLiabilities)),
    eliminatedReceivables: eliminated.receivables,
    eliminatedPayables: eliminated.payables,
    netProfit,
    perCompanyDifference,
  };
}

export interface ProfitAndLossLine {
  key: string;
  label: string;
  byCompany: Record<string, number>;
  total: number;
}

export interface CombinedProfitAndLoss {
  lines: ProfitAndLossLine[];
  grossRevenue: number;
  netRevenue: number;
  costOfGoodsSold: number;
  grossProfit: number;
  expenses: number;
  otherIncome: number;
  netProfit: number;
}

type Statement = ReturnType<typeof profitAndLossStatement>;

const PNL_METRICS: { key: string; label: string; pick: (row: Statement) => number }[] = [
  { key: 'revenue', label: 'Revenue (gross sales)', pick: (row) => row.revenue },
  { key: 'salesReturns', label: 'Less: sales returns', pick: (row) => row.salesReturns },
  { key: 'netRevenue', label: 'Net revenue', pick: (row) => row.netRevenue },
  { key: 'openingStock', label: 'Opening stock', pick: (row) => row.openingStock },
  { key: 'purchases', label: 'Purchases (net)', pick: (row) => row.purchases },
  { key: 'closingStock', label: 'Less: closing stock', pick: (row) => row.closingStock },
  { key: 'costOfGoodsSold', label: 'Cost of goods sold', pick: (row) => row.costOfGoodsSold },
  { key: 'grossProfit', label: 'Gross profit', pick: (row) => row.grossProfit },
  { key: 'expenses', label: 'Indirect expenses', pick: (row) => row.expenses },
  { key: 'otherIncome', label: 'Other income', pick: (row) => row.otherIncome },
  { key: 'netProfit', label: 'Net profit', pick: (row) => row.netProfit },
];

/** The consolidated income statement: each company's own P&L, added across the group. */
export function combineProfitAndLoss(
  companies: GroupCompany[],
  from: ISODate,
  to: ISODate,
): CombinedProfitAndLoss {
  const statements = companies.map((company) => ({
    clientId: company.clientId,
    statement: profitAndLossStatement(company.dataset, from, to),
  }));
  const lines: ProfitAndLossLine[] = PNL_METRICS.map((metric) => {
    const byCompany: Record<string, number> = {};
    let total = 0;
    for (const { clientId, statement } of statements) {
      const value = round2(metric.pick(statement));
      byCompany[clientId] = value;
      total = round2(total + value);
    }
    return { key: metric.key, label: metric.label, byCompany, total };
  });
  const total = (key: string) => lines.find((entry) => entry.key === key)?.total ?? 0;
  return {
    lines,
    grossRevenue: total('revenue'),
    netRevenue: total('netRevenue'),
    costOfGoodsSold: total('costOfGoodsSold'),
    grossProfit: total('grossProfit'),
    expenses: total('expenses'),
    otherIncome: total('otherIncome'),
    netProfit: total('netProfit'),
  };
}

/**
 * P-102 — the same figures for two companies, side by side. Any labelled amounts may be
 * handed in, read off a trial balance, an income statement or the comparison screen's own
 * list. Rows sort by the size of the movement, which is what a CA scans for.
 */
export interface ComparisonRow {
  key: string;
  label: string;
  a: number;
  b: number;
  difference: number;
  /** Percent movement from A to B. Null when A is zero and B is not, shown as "new". */
  percent: number | null;
}

export interface ComparisonResult {
  rows: ComparisonRow[];
  leftName: string;
  rightName: string;
  aTotal: number;
  bTotal: number;
  biggest: ComparisonRow | null;
}

export interface ComparisonInput {
  name: string;
  values: { key: string; label: string; amount: number }[];
}

export function compareCompanies(left: ComparisonInput, right: ComparisonInput): ComparisonResult {
  const leftBy = new Map(left.values.map((row) => [row.key, row.amount]));
  const rightBy = new Map(right.values.map((row) => [row.key, row.amount]));
  const labels = new Map(
    [...right.values, ...left.values].map((row) => [row.key, row.label] as const),
  );
  const keys = Array.from(new Set([...left.values.map((row) => row.key), ...right.values.map((row) => row.key)]));
  const rows: ComparisonRow[] = keys.map((key) => {
    const a = round2(leftBy.get(key) ?? 0);
    const b = round2(rightBy.get(key) ?? 0);
    const difference = round2(b - a);
    return {
      key,
      label: labels.get(key) ?? key,
      a,
      b,
      difference,
      percent: a === 0 ? (b === 0 ? 0 : null) : round2((difference / Math.abs(a)) * 100),
    };
  });
  rows.sort((x, y) => Math.abs(y.difference) - Math.abs(x.difference) || x.label.localeCompare(y.label));
  return {
    rows,
    leftName: left.name,
    rightName: right.name,
    aTotal: round2(rows.reduce((sum, row) => sum + row.a, 0)),
    bTotal: round2(rows.reduce((sum, row) => sum + row.b, 0)),
    biggest: rows.length
      ? rows.reduce((best, row) => (Math.abs(row.difference) > Math.abs(best.difference) ? row : best), rows[0])
      : null,
  };
}

export interface InterCompanyPair {
  /** The company that owes money, on the assumption the two sides net to a payable. */
  payerId: string;
  payerName: string;
  /** The company that is owed. */
  payeeId: string;
  payeeName: string;
  /** Owed to the payee by the payer, read from the payee's debtors. */
  receivable: number;
  /** Owed by the payer to the payee, read from the payer's creditors. */
  payable: number;
  /** The agreed part: the smaller of the two sides. */
  eliminate: number;
  /** What is left once the agreed part is eliminated. */
  unreconciled: number;
  unreconciledSide: 'receivable' | 'payable' | 'none';
}

function gstinKey(value: string | undefined): string {
  return (value ?? '').trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Find the balances the group holds against itself, matched on the party ledger's GSTIN.
 * A company is never matched against its own books: the chart of accounts lists every
 * trading name as a party in every company, so without that guard each company would
 * eliminate its own name.
 */
export function interCompanyPairs(companies: GroupCompany[], asOf: ISODate): InterCompanyPair[] {
  const byGstin = new Map<string, GroupCompany>();
  for (const company of companies) {
    const gstin = gstinKey(company.gstin);
    if (gstin && !byGstin.has(gstin)) byGstin.set(gstin, company);
  }
  /** Accumulated per unordered company pair, with the receivable/payable sides summed in. */
  const held = new Map<string, InterCompanyPair>();

  for (const holder of companies) {
    const balances = accountBalances(holder.dataset, { to: asOf });
    const byName = new Map(balances.map((row) => [row.key, row] as const));
    for (const account of holder.dataset.accounts) {
      if (!account.gstin) continue;
      if (account.group !== 'debtor' && account.group !== 'creditor') continue;
      const other = byGstin.get(gstinKey(account.gstin));
      if (!other || other.clientId === holder.clientId) continue;
      const balance = byName.get(nameKey(account.name));
      if (!balance || balance.net === 0) continue;
      const amount = Math.abs(balance.net);
      const isReceivable = balance.group === 'debtor';
      // Receivable in the holder's books means the other company is the payer.
      const payer = isReceivable ? other : holder;
      const payee = isReceivable ? holder : other;
      const key = [payer.clientId, payee.clientId].sort().join('|');
      const pair = held.get(key) ?? {
        payerId: payer.clientId,
        payerName: payer.name,
        payeeId: payee.clientId,
        payeeName: payee.name,
        receivable: 0,
        payable: 0,
        eliminate: 0,
        unreconciled: 0,
        unreconciledSide: 'none' as const,
      };
      if (isReceivable) pair.receivable = round2(pair.receivable + amount);
      else pair.payable = round2(pair.payable + amount);
      held.set(key, pair);
    }
  }

  const pairs = Array.from(held.values()).map((pair) => {
    const difference = round2(pair.receivable - pair.payable);
    return {
      ...pair,
      eliminate: round2(Math.min(pair.receivable, pair.payable)),
      unreconciled: Math.abs(difference),
      unreconciledSide: difference === 0 ? ('none' as const) : difference > 0 ? ('receivable' as const) : ('payable' as const),
    };
  });
  pairs.sort((left, right) => right.eliminate - left.eliminate || left.payerName.localeCompare(right.payerName));
  return pairs;
}

export interface EliminationTotals {
  receivables: number;
  payables: number;
  unreconciled: number;
  pairs: number;
}

export function eliminationTotals(pairs: InterCompanyPair[]): EliminationTotals {
  return {
    receivables: round2(pairs.reduce((sum, pair) => sum + pair.eliminate, 0)),
    payables: round2(pairs.reduce((sum, pair) => sum + pair.eliminate, 0)),
    unreconciled: round2(pairs.reduce((sum, pair) => sum + pair.unreconciled, 0)),
    pairs: pairs.length,
  };
}

export interface IntraGroupSale {
  sellerId: string;
  sellerName: string;
  buyerId: string;
  buyerName: string;
  value: number;
  count: number;
}

/**
 * Sales billed to another company in the group, read off the vouchers rather than the ledger
 * balances: revenue taken out of the top line has to be revenue actually billed in the
 * period, not whatever happened to be outstanding at the date. Credit notes reduce it.
 */
export function intraGroupSales(
  companies: GroupCompany[],
  from: ISODate,
  to: ISODate,
): IntraGroupSale[] {
  const buyerBy = new Map<string, GroupCompany>();
  for (const company of companies) {
    const gstin = gstinKey(company.gstin);
    if (gstin && !buyerBy.has(gstin)) buyerBy.set(gstin, company);
  }
  const found = new Map<string, IntraGroupSale>();
  for (const seller of companies) {
    for (const voucher of activeVouchers(seller.dataset)) {
      // A draft or a cancelled bill has not been issued, so it cannot be revenue to strip
      // out. activeVouchers only removes tombstones and optional entries; the posting status
      // is the second gate, the same one datasetLedgersFor applies before writing the books.
      if (voucher.status && voucher.status !== 'posted') continue;
      if (voucher.date < from || voucher.date > to) continue;
      const sign = voucher.type === 'sales' ? 1 : voucher.type === 'credit_note' ? -1 : 0;
      if (!sign) continue;
      const buyer = buyerBy.get(gstinKey(voucher.partyGstin));
      if (!buyer || buyer.clientId === seller.clientId) continue;
      const key = `${seller.clientId}>${buyer.clientId}`;
      const value = round2(sign * voucher.subtotal);
      const existing = found.get(key);
      if (existing) {
        existing.value = round2(existing.value + value);
        existing.count += 1;
      } else {
        found.set(key, {
          sellerId: seller.clientId,
          sellerName: seller.name,
          buyerId: buyer.clientId,
          buyerName: buyer.name,
          value,
          count: 1,
        });
      }
    }
  }
  return Array.from(found.values()).sort((left, right) => right.value - left.value);
}

export interface ConsolidatedReport {
  asOf: ISODate;
  from: ISODate;
  to: ISODate;
  sheet: CombinedBalanceSheet;
  trial: CombinedTrialBalance;
  pnl: CombinedProfitAndLoss;
  pairs: InterCompanyPair[];
  sales: IntraGroupSale[];
  totals: EliminationTotals;
  /** Revenue billed inside the group, which comes off the consolidated top line. */
  intraGroupRevenue: number;
  /** Revenue the group earns from outside, after that subtraction. */
  externalRevenue: number;
  notes: string[];
}

/**
 * One call that answers "show me the group". The balance sheet and trial balance are struck
 * at `asOf`; the income statement covers `from`..`to`.
 */
export function consolidatedReport(
  companies: GroupCompany[],
  window: { asOf: ISODate; from: ISODate; to: ISODate },
): ConsolidatedReport {
  const pairs = interCompanyPairs(companies, window.asOf);
  const totals = eliminationTotals(pairs);
  const sales = intraGroupSales(companies, window.from, window.to);
  const intraGroupRevenue = round2(sales.reduce((sum, sale) => sum + sale.value, 0));
  const sheet = combineBalanceSheet(companies, window.asOf, {
    receivables: totals.receivables,
    payables: totals.payables,
  });
  const trial = combineTrialBalance(companies, { to: window.asOf });
  const pnl = combineProfitAndLoss(companies, window.from, window.to);
  const notes: string[] = [];
  if (totals.unreconciled) {
    notes.push(
      `${formatINRDecimal(totals.unreconciled)} of intra-group balance does not agree on both sides. The agreed part is eliminated; the rest stays in the books and is listed under open items.`,
    );
  }
  if (intraGroupRevenue) {
    notes.push(
      `${formatINRDecimal(intraGroupRevenue)} was billed by one company in the group to another. It is shown separately so the top line can be read net; the margin carried inside it is not eliminated, because a seller's cost is not tracked buyer by buyer.`,
    );
  }
  if (companies.length > 1 && pnl.grossRevenue === 0) {
    notes.push('No company in the group has posted a sales voucher in this period.');
  }
  if (sheet.perCompanyDifference) {
    notes.push(
      `The companies are out of balance by ${formatINRDecimal(sheet.perCompanyDifference)} between them, which carries into the group sheet.`,
    );
  }
  const negativeLines = [
    ...sheet.assets.filter((line) => line.amount < 0),
    ...sheet.liabilities.filter((line) => line.amount < 0),
  ];
  if (negativeLines.length) {
    notes.push(
      `${negativeLines.map((line) => line.label).join(' and ')} ${
        negativeLines.length === 1 ? 'shows' : 'show'
      } as a minus. On that head the members have paid out more than they owe at this date, so the added figures fall on the other side of the line. Nothing is hidden: each company's own statement carries the same number.`,
    );
  }
  return {
    asOf: window.asOf,
    from: window.from,
    to: window.to,
    sheet,
    trial,
    pnl,
    pairs,
    sales,
    totals,
    intraGroupRevenue,
    externalRevenue: round2(pnl.netRevenue - intraGroupRevenue),
    notes,
  };
}
