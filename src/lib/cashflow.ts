import type { ISODate } from '@/types/admin';
import type { ErpDataset, LedgerAccount, LedgerEntry } from '@/types/erp';
import { round2 } from './money';
import { ledgerGroupName, natureOf, scheduleOf, type GroupNature } from './groups';

/**
 * Cash flow and ratio engine — blueprint §23.4 ("generated, not typed") and
 * §23.5, parity P-046 / P-047 (R-012 / R-013 / R-146).
 *
 * The statement is built from posting movements, never from a typed form. Every
 * ledger resolves to exactly one bucket through the Appendix A group tree
 * (`groups.ts`), so the double entry itself guarantees the identity
 *
 *     opening cash + operating + investing + financing = closing cash
 *
 * with one exception the report refuses to hide: a ledger whose group does not
 * resolve into a cash-flow bucket lands in `unmapped`, and its movement is
 * printed as the visible difference line (SPEC-138). While that line is
 * non-zero the statement is `exportable: false` — an unreconciled auto cash
 * flow looks authoritative and is worse than a manual one.
 *
 * Depreciation is handled the way our own journals post it: Dr Depreciation /
 * Cr the asset block (`assets.ts`). The charge is added back inside operating,
 * and the matching credit is excluded from capital expenditure, so it never
 * appears as an investing inflow. §23.4's traps are honoured: GST and income-tax
 * movements stay in operating, bank OD/CC is financing, and an asset bought on
 * credit terms produces no outflow until a cash or bank leg moves.
 *
 * Pure module — the period is an argument, never `Date.now()`.
 */

export type CashBucket = 'cash' | 'pnl' | 'working' | 'capital' | 'financing' | 'unmapped';
export type CashFlowMethod = 'indirect' | 'direct';

export interface CashFlowLine {
  key: string;
  label: string;
  amount: number;
  note?: string;
}

export interface CashFlowSection {
  id: 'operating' | 'investing' | 'financing';
  label: string;
  lines: CashFlowLine[];
  total: number;
}

export interface CashFlowResult {
  method: CashFlowMethod;
  from: ISODate;
  to: ISODate;
  openingCash: number;
  closingCash: number;
  sections: CashFlowSection[];
  operatingTotal: number;
  investingTotal: number;
  financingTotal: number;
  netMovement: number;
  /** The SPEC-138 identity gap: closing cash less opening less the sections. */
  difference: number;
  reconciled: boolean;
  exportable: boolean;
  profitBeforeTax: number;
  nonCashAddBacks: number;
  workingCapitalMovement: number;
  unmapped: { ledgerName: string; group: string; movement: number }[];
  lines: CashFlowLine[];
}

interface LedgerClass {
  name: string;
  group: string;
  scheduleIII: string;
  nature: GroupNature | '';
  bucket: CashBucket;
}

/** Schedule III lines that are cash and cash equivalents (§23.4). */
const CASH_SCHEDULES = new Set(['Cash and cash equivalents']);
/** Non-current application of funds — the investing section. */
const CAPITAL_SCHEDULES = new Set(['Non-current assets', 'PPE', 'Intangibles', 'CWIP', 'Investments']);
/** Capital structure — the financing section. */
const FINANCING_SCHEDULES = new Set([
  'Equity share capital / Reserves',
  'Other equity',
  'Long-term borrowings',
  'Short-term borrowings',
]);
const NON_CASH_LABELS = ['depreciation', 'amortisation', 'amortization', 'impairment', 'provision', 'write-off', 'writeoff'];

/**
 * Map a ledger master onto its cash-flow bucket through the Appendix A tree.
 * Bank OD/CC is financing (§23.4: "OD/CC is financing only if the facility is
 * term"), so it is deliberately not in the cash bucket.
 */
export function classifyLedgerName(
  name: string,
  resolve: (account: LedgerAccount) => { group: string; scheduleIII: string; nature: GroupNature | '' },
): { bucket: CashBucket; group: string; scheduleIII: string; nature: GroupNature | '' } {
  const { group, scheduleIII, nature } = resolve({ name } as LedgerAccount);
  const needle = `${group} ${name}`.toLowerCase();
  let bucket: CashBucket = 'unmapped';
  if (CASH_SCHEDULES.has(scheduleIII) || /cash-in-hand|bank account/.test(needle)) bucket = 'cash';
  else if (/bank od|overdraft|cash credit|term loan|borrow/.test(needle) && nature === 'liability') bucket = 'financing';
  else if (nature === 'income' || nature === 'expense') bucket = 'pnl';
  else if (CAPITAL_SCHEDULES.has(scheduleIII) || /fixed asset|tangible|intangible|capital work|investment|loans & advances \(long/.test(needle))
    bucket = 'capital';
  else if (FINANCING_SCHEDULES.has(scheduleIII) || nature === 'equity') bucket = 'financing';
  else if (nature === 'asset' || nature === 'liability') bucket = 'working';
  return { bucket, group, scheduleIII, nature };
}

function classIndex(dataset: ErpDataset): Map<string, LedgerClass> {
  const map = new Map<string, LedgerClass>();
  for (const account of dataset.accounts) {
    const key = account.name.trim().toLowerCase();
    if (map.has(key)) continue;
    const group = ledgerGroupName(account);
    const scheduleIII = scheduleOf(group);
    const nature = natureOf(group) ?? '';
    const resolved = classifyLedgerName(account.name, () => ({ group, scheduleIII, nature }));
    map.set(key, {
      name: account.name,
      group: resolved.group,
      scheduleIII: resolved.scheduleIII,
      nature: resolved.nature,
      bucket: resolved.bucket,
    });
  }
  return map;
}

/** Fall back to the entry's own flat group when no master carries the ledger. */
function bucketFromLedgerGroup(group: LedgerEntry['group']): CashBucket {
  if (group === 'cash') return 'cash';
  if (group === 'bank') return 'cash';
  if (group === 'income' || group === 'expense' || group === 'sales' || group === 'purchase') return 'pnl';
  if (group === 'capital') return 'financing';
  if (group === 'asset' || group === 'liability' || group === 'debtor' || group === 'creditor' || group === 'stock' || group === 'gst')
    return 'working';
  return 'unmapped';
}

/** A voucher that moves depreciation / amortisation through the books. */
function isNonCashJournal(voucher: ErpDataset['vouchers'][number] | undefined): boolean {
  if (!voucher || voucher.type !== 'journal') return false;
  const narration = (voucher.narration ?? '').toLowerCase();
  if (narration.startsWith('depreciation') || narration.startsWith('amortisation')) return true;
  return (voucher.lines ?? []).some((line) =>
    NON_CASH_LABELS.some((token) => line.ledgerName.toLowerCase().includes(token)),
  );
}

function openingOf(account: LedgerAccount | undefined): number {
  if (!account) return 0;
  const value = Number(account.openingBalance) || 0;
  return account.openingType === 'cr' ? -value : value;
}

/**
 * The cash & equivalents masters, one per ledger name. Two masters with the same
 * name would each claim the whole ledger, so the first one wins — otherwise the
 * statement counts the same money twice and the identity gap is a false alarm.
 */
function cashAccounts(dataset: ErpDataset): Map<string, LedgerAccount> {
  const out = new Map<string, LedgerAccount>();
  for (const account of dataset.accounts) {
    const key = account.name.trim().toLowerCase();
    if (out.has(key)) continue;
    const group = ledgerGroupName(account);
    const haystack = `${group} ${account.name}`.toLowerCase();
    if (CASH_SCHEDULES.has(scheduleOf(group)) || /cash-in-hand|bank account/.test(haystack)) out.set(key, account);
  }
  return out;
}

function cashIn(dataset: ErpDataset, upto: ISODate, exclusive = false): number {
  let total = 0;
  for (const [key, account] of cashAccounts(dataset)) {
    let postings = 0;
    for (const entry of dataset.ledgers) {
      if (entry.ledgerName.trim().toLowerCase() !== key) continue;
      if (exclusive ? entry.date >= upto : entry.date > upto) continue;
      postings = round2(postings + entry.debit - entry.credit);
    }
    total = round2(total + openingOf(account) + postings);
  }
  return round2(total);
}

/**
 * The statement itself. `method: 'direct'` reads the same postings but presents
 * them as receipts and payments classified by the counter-party group (§23.4,
 * offered "as a view, not a replacement").
 */
export function cashFlowStatement(
  dataset: ErpDataset,
  options: { from: ISODate; to: ISODate; method?: CashFlowMethod },
): CashFlowResult {
  const method: CashFlowMethod = options.method ?? 'indirect';
  const from = options.from;
  const to = options.to;
  const classes = classIndex(dataset);
  const vouchersById = new Map(dataset.vouchers.map((voucher) => [voucher.id, voucher]));

  const periodEntries = dataset.ledgers.filter((entry) => entry.date >= from && entry.date <= to);

  // Every ledger the books touched, classified once.
  const resolved = new Map<string, LedgerClass>();
  for (const entry of dataset.ledgers) {
    const key = entry.ledgerName.trim().toLowerCase();
    if (resolved.has(key)) continue;
    const known = classes.get(key);
    if (known) {
      resolved.set(key, known);
      continue;
    }
    const group = ledgerGroupName({ name: entry.ledgerName, group: entry.group } as LedgerAccount);
    const scheduleIII = scheduleOf(group);
    const nature = natureOf(group) ?? '';
    const bucket = nature ? undefined : bucketFromLedgerGroup(entry.group);
    resolved.set(key, {
      name: entry.ledgerName,
      group,
      scheduleIII,
      nature,
      bucket: bucket ?? classifyLedgerName(entry.ledgerName, () => ({ group, scheduleIII, nature })).bucket,
    });
  }

  // A journal is only "non-cash" when no leg of it touches a cash ledger; an
  // adjustment that pays out of the bank is a payment, not an add-back.
  const isCashKey = (key: string) => resolved.get(key)?.bucket === 'cash';
  const voucherTouchesCash = new Map<string, boolean>();
  for (const entry of periodEntries) {
    const key = entry.ledgerName.trim().toLowerCase();
    voucherTouchesCash.set(
      entry.voucherId,
      (voucherTouchesCash.get(entry.voucherId) ?? false) || isCashKey(key),
    );
  }

  const totals: Record<CashBucket, number> = {
    cash: 0,
    pnl: 0,
    working: 0,
    capital: 0,
    financing: 0,
    unmapped: 0,
  };
  let nonCashCharge = 0;
  let capitalAdditions = 0;
  let capitalRelief = 0;
  let incomeMovement = 0;
  let expenseMovement = 0;
  const unmappedMeta = new Map<string, LedgerClass>();
  const unmappedMovement = new Map<string, number>();
  const directBuckets = new Map<string, number>();

  // One pass over the period's postings. Summing per entry rather than per
  // ledger is what keeps §23.4 honest: the depreciation and provision journals
  // leave the working-capital and investing lines entirely, and their profit
  // side is added back once — so a non-cash charge can never appear twice.
  for (const entry of periodEntries) {
    const key = entry.ledgerName.trim().toLowerCase();
    const net = round2(entry.debit - entry.credit);
    const item: LedgerClass = resolved.get(key) ?? {
      name: entry.ledgerName,
      group: '',
      scheduleIII: '',
      nature: '',
      bucket: 'unmapped',
    };
    const nonCash = !voucherTouchesCash.get(entry.voucherId) && isNonCashJournal(vouchersById.get(entry.voucherId));

    if (item.bucket === 'pnl') {
      totals.pnl = round2(totals.pnl + net);
      if (item.nature === 'income') incomeMovement = round2(incomeMovement - net);
      else expenseMovement = round2(expenseMovement + net);
      if (nonCash) nonCashCharge = round2(nonCashCharge + net);
    } else if (item.bucket === 'working' || item.bucket === 'capital') {
      if (!nonCash) {
        totals[item.bucket] = round2(totals[item.bucket] + net);
        if (item.bucket === 'capital') {
          capitalAdditions = round2(capitalAdditions + entry.debit);
          capitalRelief = round2(capitalRelief + entry.credit);
        }
      }
    } else {
      totals[item.bucket] = round2(totals[item.bucket] + net);
    }

    if (item.bucket === 'unmapped' && net !== 0) {
      unmappedMeta.set(key, item);
      unmappedMovement.set(key, round2((unmappedMovement.get(key) ?? 0) + net));
    }

    if (item.bucket === 'cash' && net !== 0) {
      // Direct method: the counter side of every cash movement is the activity.
      const partners = periodEntries.filter(
        (row) => row.voucherId === entry.voucherId && row.ledgerName.trim().toLowerCase() !== key,
      );
      for (const partner of partners) {
        const partnerKey = partner.ledgerName.trim().toLowerCase();
        // Cash-to-cash (a withdrawal paid into the till, a bank-to-bank transfer)
        // is not an activity — it only moves money between two cash ledgers, so
        // it would show as both an inflow and an outflow.
        if (isCashKey(partnerKey)) continue;
        const label = directLabel(partner);
        const value = round2(partner.credit - partner.debit);
        directBuckets.set(label, round2((directBuckets.get(label) ?? 0) + value));
      }
    }
  }

  const unmappedRows = Array.from(unmappedMovement.entries()).map(([key, movement]) => ({
    ledgerName: unmappedMeta.get(key)?.name ?? key,
    group: unmappedMeta.get(key)?.group || '—',
    movement,
  }));

  const openingCash = cashIn(dataset, from, true);
  const closingCash = cashIn(dataset, to);

  const profitBeforeTax = round2(incomeMovement - expenseMovement);
  const workingCapitalMovement = round2(-totals.working);
  const operatingTotal = round2(profitBeforeTax + nonCashCharge + workingCapitalMovement);
  const investingTotal = round2(capitalRelief - capitalAdditions);
  const financingTotal = round2(-totals.financing);
  const unmappedTotal = round2(-totals.unmapped);

  const sections: CashFlowSection[] =
    method === 'direct'
      ? buildDirectSections(directBuckets)
      : [
          {
            id: 'operating',
            label: 'Cash from operating activities',
            lines: [
              { key: 'pbt', label: 'Profit before tax', amount: profitBeforeTax, note: 'Income less every expense posted in the period' },
              {
                key: 'addback',
                label: 'Add: depreciation, amortisation & provisions',
                amount: nonCashCharge,
                note: 'Non-cash charges (§23.4) — the matching asset credit is not shown as a receipt',
              },
              {
                key: 'wc',
                label: 'Working-capital movements',
                amount: workingCapitalMovement,
                note: 'Δ receivables, inventories, payables and taxes; GST paid stays here',
              },
            ],
            total: operatingTotal,
          },
          {
            id: 'investing',
            label: 'Cash from investing activities',
            lines: [
              { key: 'capex', label: 'Purchase of fixed assets, intangibles & investments', amount: round2(-capitalAdditions) },
              { key: 'disposal', label: 'Proceeds on disposals / relief on blocks', amount: capitalRelief },
            ],
            total: investingTotal,
          },
          {
            id: 'financing',
            label: 'Cash from financing activities',
            lines: [
              { key: 'capital', label: 'Capital introduced / drawn down', amount: financingTotal, note: 'Equity, reserves and every borrowing, including bank OD/CC' },
            ],
            total: financingTotal,
          },
        ];

  // SPEC-138: the difference is measured against what the statement actually
  // prints, so a label the direct method cannot place shows up as a gap on the
  // face of the report instead of being silently absorbed.
  const sectionTotal = (id: CashFlowSection['id']) =>
    round2(sections.find((section) => section.id === id)?.total ?? 0);
  const netMovement = round2(
    sections.reduce((sum, section) => sum + section.total, 0) + unmappedTotal,
  );
  const difference = round2(closingCash - openingCash - netMovement);

  const lines: CashFlowLine[] = [
    { key: 'opening', label: 'Opening cash & bank', amount: openingCash },
    ...sections.flatMap((section) => [
      ...section.lines,
      { key: `${section.id}-total`, label: `Net cash from ${section.id}`, amount: section.total },
    ]),
    {
      key: 'unmapped',
      label: 'Unmapped ledgers (identity gap)',
      amount: unmappedTotal,
      note: unmappedRows.length ? unmappedRows.map((row) => `${row.ledgerName} · ${row.group}`).join(' · ') : 'every ledger resolves to a bucket',
    },
    { key: 'net', label: 'Net movement in cash & equivalents', amount: netMovement },
    { key: 'closing', label: 'Closing cash & bank', amount: closingCash },
  ];

  return {
    method,
    from,
    to,
    openingCash,
    closingCash,
    sections,
    operatingTotal: sectionTotal('operating'),
    investingTotal: sectionTotal('investing'),
    financingTotal: sectionTotal('financing'),
    netMovement,
    difference,
    reconciled: Math.abs(difference) <= 0.01,
    exportable: Math.abs(difference) <= 0.01 && unmappedRows.length === 0,
    profitBeforeTax,
    nonCashAddBacks: nonCashCharge,
    workingCapitalMovement,
    unmapped: unmappedRows,
    lines,
  };
}

/** §23.4 direct-method grouping: cash movements classified by the counter group. */
function directLabel(entry: LedgerEntry): string {
  const name = entry.ledgerName.toLowerCase();
  if (/sales|debt|receiv/.test(name) || entry.group === 'sales' || entry.group === 'debtor') return 'Receipts from customers';
  if (/purchase|creditor|payab/.test(name) || entry.group === 'purchase' || entry.group === 'creditor') return 'Payments to suppliers';
  if (/output (cgst|sgst|igst)|input (cgst|sgst|igst)|income tax|tax/.test(name) || entry.group === 'gst') return 'Direct taxes & GST paid';
  if (entry.group === 'expense') return 'Operating expenses paid';
  if (entry.group === 'income') return 'Other operating receipts';
  if (entry.group === 'capital') return 'Capital introduced / drawings';
  if (entry.group === 'bank' || entry.group === 'cash') return 'Cash-to-bank transfers';
  if (entry.group === 'asset') return 'Purchase or sale of assets';
  if (entry.group === 'liability') return 'Borrowings repayments';
  if (entry.group === 'stock') return 'Stock movements';
  return `Counter-party: ${entry.ledgerName}`;
}

function buildDirectSections(buckets: Map<string, number>): CashFlowSection[] {
  const entries = Array.from(buckets.entries()).filter(([, value]) => Math.abs(value) > 0.004);
  const operatingLabels = new Set([
    'Receipts from customers',
    'Payments to suppliers',
    'Operating expenses paid',
    'Direct taxes & GST paid',
    'Other operating receipts',
    'Stock movements',
  ]);
  const toLines = (labels: string[]): CashFlowLine[] =>
    labels
      .map((label) => ({ key: label, label, amount: round2(buckets.get(label) ?? 0) }))
      .filter((line) => Math.abs(line.amount) > 0.004);
  const operatingLines = toLines([...operatingLabels].filter((label) => buckets.has(label)));
  const capitalLines = toLines(
    entries.filter(([label]) => label === 'Purchase or sale of assets').map(([label]) => label),
  );
  const financingLines = toLines(
    entries
      .filter(([label]) => label === 'Capital introduced / drawings' || label === 'Borrowings repayments')
      .map(([label]) => label),
  );
  return [
    {
      id: 'operating',
      label: 'Operating receipts and payments',
      lines: operatingLines,
      total: round2(operatingLines.reduce((sum, line) => sum + line.amount, 0)),
    },
    {
      id: 'investing',
      label: 'Investing receipts and payments',
      lines: capitalLines,
      total: round2(capitalLines.reduce((sum, line) => sum + line.amount, 0)),
    },
    {
      id: 'financing',
      label: 'Financing receipts and payments',
      lines: financingLines,
      total: round2(financingLines.reduce((sum, line) => sum + line.amount, 0)),
    },
  ];
}

/** Cash & equivalents as at a date, so the balance sheet and this report agree. */
export function cashBalanceAt(dataset: ErpDataset, asOf: ISODate): number {
  return cashIn(dataset, asOf);
}

export interface RatioSheet {
  currentAssets: number;
  currentLiabilities: number;
  inventories: number;
  receivables: number;
  payables: number;
  cash: number;
  revenue: number;
  purchases: number;
  costOfGoodsSold: number;
  equity: number;
  borrowings: number;
  interestExpense: number;
  ebit: number;
  monthsMeasured: number;
  annualisedDays: number;
  currentRatio: number | null;
  quickRatio: number | null;
  inventoryTurnover: number | null;
  receivableDays: number | null;
  payableDays: number | null;
  inventoryDays: number | null;
  cashConversionCycle: number | null;
  grossMarginPercent: number | null;
  operatingMarginPercent: number | null;
  netMarginPercent: number | null;
  debtEquity: number | null;
  interestCover: number | null;
}

/**
 * §23.5. Averages come from the monthly closing series rather than the two
 * closing balances — "the difference between a ratio a CA will quote and one
 * they will not" — and an incomplete year says so with its day count.
 */
export function ratioSheet(
  dataset: ErpDataset,
  options: { from: ISODate; to: ISODate; revenue?: number; purchases?: number; cogs?: number },
): RatioSheet {
  const from = options.from;
  const to = options.to;
  const classes = classIndex(dataset);
  const bucketOf = (name: string) => classes.get(name.trim().toLowerCase());

  const closing = (predicate: (item: LedgerClass) => boolean, drPositive = true) =>
    round2(
      dataset.accounts.reduce((sum, account) => {
        const item = bucketOf(account.name);
        if (!item || !predicate(item)) return sum;
        const entries = dataset.ledgers
          .filter((row) => row.ledgerName.trim().toLowerCase() === account.name.trim().toLowerCase() && row.date <= to)
          .reduce((acc, row) => acc + row.debit - row.credit, 0);
        return round2(sum + (drPositive ? openingOf(account) + entries : -(openingOf(account) + entries)));
      }, 0),
    );

  const months = monthlySeries(dataset, from, to);
  const average = (pick: (snapshot: BucketSnapshot) => number): number =>
    months.length ? round2(months.reduce((sum, month) => sum + pick(month), 0) / months.length) : 0;

  const currentAssets = closing((item) => item.bucket === 'working' && item.nature === 'asset');
  const currentLiabilities = closing((item) => item.bucket === 'working' && item.nature === 'liability', false);
  const inventories = closing(isInventory);
  const receivables = closing(isReceivable);
  const payables = closing(isPayable, false);
  const cash = cashBalanceAt(dataset, to);
  const equity = closing((item) => item.bucket === 'financing' && item.nature === 'equity', false);
  const borrowings = closing(
    (item) => item.bucket === 'financing' && item.nature === 'liability',
    false,
  );

  const pnl = periodPnl(dataset, from, to);
  const revenue = options.revenue ?? pnl.income;
  const purchases = options.purchases ?? 0;
  const cogs = options.cogs ?? purchases;
  const interestExpense = pnl.interest;
  const ebit = round2(pnl.profit + interestExpense);
  const annualisedDays = daysIn(from, to);

  const avgReceivables = average((snapshot) => snapshot.receivables) || receivables;
  const avgPayables = average((snapshot) => snapshot.payables) || payables;
  const avgInventory = average((snapshot) => snapshot.inventories) || inventories;

  const receivableDays = revenue > 0 ? round2((365 * avgReceivables) / revenue) : null;
  const payableDays = cogs > 0 ? round2((365 * avgPayables) / cogs) : null;
  const inventoryDays = cogs > 0 ? round2((365 * avgInventory) / cogs) : null;
  const inventoryTurnover = avgInventory > 0 ? round2(cogs / avgInventory) : null;

  return {
    currentAssets,
    currentLiabilities,
    inventories,
    receivables,
    payables,
    cash,
    revenue: round2(revenue),
    purchases: round2(purchases),
    costOfGoodsSold: round2(cogs),
    equity,
    borrowings,
    interestExpense,
    ebit,
    monthsMeasured: months.length,
    annualisedDays,
    currentRatio: currentLiabilities > 0 ? round2(currentAssets / currentLiabilities) : null,
    quickRatio: currentLiabilities > 0 ? round2((currentAssets - inventories) / currentLiabilities) : null,
    inventoryTurnover,
    receivableDays,
    payableDays,
    inventoryDays,
    cashConversionCycle:
      inventoryDays !== null && receivableDays !== null && payableDays !== null
        ? round2(inventoryDays + receivableDays - payableDays)
        : null,
    grossMarginPercent: revenue > 0 ? round2(((revenue - cogs) / revenue) * 100) : null,
    operatingMarginPercent: revenue > 0 ? round2((ebit / revenue) * 100) : null,
    netMarginPercent: revenue > 0 ? round2((pnl.profit / revenue) * 100) : null,
    debtEquity: equity > 0 ? round2(borrowings / equity) : null,
    interestCover: interestExpense > 0 ? round2(ebit / interestExpense) : null,
  };
}

interface BucketSnapshot {
  month: string;
  receivables: number;
  payables: number;
  inventories: number;
}

/** Month-end balances — the series §23.5 insists averages come from. */
/**
 * Trade-receivable / payable / inventory tests. The GST ledgers sit under
 * "Indirect Payables (Duties & Taxes)", so a plain `payab` match would pull
 * Output CGST into working capital and quietly wreck the payable-days ratio
 * (§23.5). Taxes are their own line on the balance sheet, never trade.
 */
function isTrade(item: LedgerClass, needle: RegExp): boolean {
  const haystack = `${item.group} ${item.name}`.toLowerCase();
  if (/duties|tax|gst|tcs|tds/.test(haystack)) return false;
  return needle.test(haystack);
}
const isReceivable = (item: LedgerClass) => isTrade(item, /receivab|debtor/);
const isPayable = (item: LedgerClass) => isTrade(item, /payab|creditor/);
const isInventory = (item: LedgerClass) => isTrade(item, /inventor|stock/);

export function monthlySeries(dataset: ErpDataset, from: ISODate, to: ISODate): BucketSnapshot[] {
  const classes = classIndex(dataset);
  const months: string[] = [];
  const cursor = `${from.slice(0, 7)}-01`;
  const last = to.slice(0, 7);
  let walk = cursor;
  while (walk.slice(0, 7) <= last) {
    months.push(walk.slice(0, 7));
    const [year, month] = walk.split('-').map(Number);
    const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
    walk = next;
    if (months.length > 60) break;
  }
  return months.map((month) => {
    const monthEnd = `${month}-31`;
    const bucket = (test: (item: LedgerClass) => boolean) =>
      round2(
        dataset.accounts.reduce((sum, account) => {
          const item = classes.get(account.name.trim().toLowerCase());
          if (!item || !test(item)) return sum;
          const entries = dataset.ledgers
            .filter((row) => row.ledgerName.trim().toLowerCase() === account.name.trim().toLowerCase() && row.date <= monthEnd)
            .reduce((acc, row) => acc + row.debit - row.credit, 0);
          return round2(sum + openingOf(account) + entries);
        }, 0),
      );
    return {
      month,
      receivables: bucket(isReceivable),
      payables: -bucket(isPayable),
      inventories: bucket(isInventory),
    };
  });
}

function daysIn(from: ISODate, to: ISODate): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(1, Math.round((b - a) / 86400000) + 1);
}

function periodPnl(dataset: ErpDataset, from: ISODate, to: ISODate) {
  const classes = classIndex(dataset);
  let income = 0;
  let expense = 0;
  let interest = 0;
  for (const entry of dataset.ledgers) {
    if (entry.date < from || entry.date > to) continue;
    const item = classes.get(entry.ledgerName.trim().toLowerCase());
    if (!item || item.bucket !== 'pnl') continue;
    const net = entry.debit - entry.credit;
    if (item.nature === 'income') income = round2(income - net);
    else {
      expense = round2(expense + net);
      if (/interest/.test(entry.ledgerName.toLowerCase())) interest = round2(interest + net);
    }
  }
  return { income, expense, interest, profit: round2(income - expense) };
}

export function cashFlowCsv(result: CashFlowResult): (string | number)[][] {
  return [
    ['Cash flow statement', result.method === 'indirect' ? 'Indirect method' : 'Direct method', result.from, result.to],
    ['Line', 'Amount'],
    ...result.lines.map((line) => [line.label, line.amount]),
    ['Identity difference', result.difference],
    ['Exportable', result.exportable ? 'yes' : 'no'],
  ];
}
