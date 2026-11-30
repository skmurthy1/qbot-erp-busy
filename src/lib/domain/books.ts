// The books of account that the financial statements in accounts.ts do not
// cover: the cash book (R-004), the bank book (R-005 all accounts / R-006 single
// account), the group summary (R-020) and the per-ledger usage figures behind the
// masters list (R-021). All of it is pure maths over the projected dataset, so a
// screen can print it, a test can assert on it, and the numbers can never disagree
// with the trial balance the CA files against.
import { round2 } from './money';
import { addDays } from './date';
import { GROUP_NATURE, LEDGER_GROUP_LABEL, VOUCHER_META, type ISODate, type LedgerGroup } from './types';
import { accountBalances, type ErpDataset, type ProjectedEntry } from './accounts';

/** Debit = money coming into the account (receipt / deposit). */
export interface MoneyBookLine {
  date: ISODate;
  voucherId: number;
  voucherNumber: string;
  voucherType: string;
  party: string;
  /** What the Particulars column prints: the party when the voucher names one,
   *  otherwise the ledger on the other side of the entry — which is what Tally
   *  prints, and what makes a receipt without a party field still readable. */
  particulars: string;
  ref: string;
  narration: string;
  in: number;
  out: number;
  /** Contra (cash↔bank). The amount stays inside receipts/payments so the book
   *  always ties — closing = opening + receipts − payments — and this flag only
   *  lets the screen repeat Tally's Contra column as a memo figure. */
  isTransfer: boolean;
  running: number;
}

export interface MoneyBookSection {
  ledgerId: number;
  ledgerName: string;
  group: LedgerGroup;
  opening: number;
  lines: MoneyBookLine[];
  receipts: number;
  payments: number;
  transfers: number;
  closing: number;
}

export interface MoneyBookDay {
  date: ISODate;
  receipts: number;
  payments: number;
  transfers: number;
  /** Running balance across every account in the book, at the end of the day. */
  balance: number;
}

export interface MoneyBook {
  groups: LedgerGroup[];
  title: string;
  from: ISODate;
  to: ISODate;
  sections: MoneyBookSection[];
  days: MoneyBookDay[];
  opening: number;
  receipts: number;
  payments: number;
  transfers: number;
  closing: number;
}

export interface MoneyBookOptions {
  from: ISODate;
  to: ISODate;
  groups: LedgerGroup[];
  /** Narrows the book to a single ledger — R-006, the single-account bank book. */
  ledgerId?: number | null;
  title?: string;
}

/**
 * The other side of a posting, named. A voucher stores a party only when the
 * screen that raised it had one to store, so a receipt booked straight from the
 * bank statement arrives with `partyName` null while its contra leg — the debtor
 * whose money actually arrived — is in the journals. Reading the particulars off
 * the legs is what keeps R-004/R-005 readable on data nobody typed a party into,
 * and it is what Tally prints in that column.
 */
function particularsOf(
  entry: ProjectedEntry,
  ownLedgerId: number,
  legsByVoucher: Map<number, ProjectedEntry[]>,
): string {
  if (entry.partyName) return entry.partyName;
  const others: string[] = [];
  const taxHeads: string[] = [];
  for (const leg of legsByVoucher.get(entry.voucherId) ?? []) {
    if (leg.ledgerId === ownLedgerId) continue;
    // Tax heads are part of the money, not a party: a sales line reads "Sales",
    // not "Sales, Output CGST, Output SGST". They still answer when the other
    // side is nothing but tax — a challan payment names the head it paid.
    const bucket = leg.group === 'gst' ? taxHeads : others;
    if (!bucket.includes(leg.ledgerName)) bucket.push(leg.ledgerName);
  }
  return (others.length ? others : taxHeads).join(', ');
}

/**
 * Builds a receipts-and-payments book for the given ledger groups. Every line is
 * a posting, so the closing balance is the same number the trial balance shows
 * for that ledger — the book is a presentation of the journals, never a second
 * set of figures.
 */
export function moneyBook(dataset: ErpDataset, options: MoneyBookOptions): MoneyBook {
  const { from, to, groups } = options;
  const wanted = new Set(groups);

  const candidates = dataset.accounts.filter(
    (account) => wanted.has(account.group) && (options.ledgerId == null || account.id === options.ledgerId),
  );
  const ids = new Set(candidates.map((account) => account.id));

  // Every leg of every voucher, so a line can name its other side. Built once per
  // book, not per line: the projection is already the whole firm's journals.
  const legsByVoucher = new Map<number, ProjectedEntry[]>();
  for (const entry of dataset.entries) {
    const legs = legsByVoucher.get(entry.voucherId);
    if (legs) legs.push(entry);
    else legsByVoucher.set(entry.voucherId, [entry]);
  }

  // One pass builds both figures the section filter needs: the balance brought
  // forward to `from`, and whether the ledger moved inside the period at all.
  const brought = new Map<number, number>();
  for (const account of candidates) {
    brought.set(
      account.id,
      account.openingIsCredit ? -Math.abs(account.openingBalance) : Math.abs(account.openingBalance),
    );
  }
  const movedInPeriod = new Map<number, number>();
  for (const entry of dataset.entries) {
    if (!ids.has(entry.ledgerId)) continue;
    if (entry.date < from) {
      brought.set(entry.ledgerId, (brought.get(entry.ledgerId) ?? 0) + entry.debit - entry.credit);
    } else if (entry.date <= to) {
      movedInPeriod.set(entry.ledgerId, (movedInPeriod.get(entry.ledgerId) ?? 0) + 1);
    }
  }

  const accounts = candidates.filter(
    (account) =>
      // A ledger with nothing brought forward and nothing in the period has no
      // business on this screen. The brought-forward figure, not the master's
      // opening, is what matters: a cash account that received ₹5,000 in April
      // still has a balance to carry down in a November book with no movement.
      Math.abs(round2(brought.get(account.id) ?? 0)) > 0 || (movedInPeriod.get(account.id) ?? 0) > 0,
  );

  const sections: MoneyBookSection[] = accounts
    .map((account) => {
      const opening = round2(brought.get(account.id) ?? 0);
      let running = opening;
      let receipts = 0;
      let payments = 0;
      let transfers = 0;
      const rows = dataset.entries
        .filter((entry) => entry.ledgerId === account.id && entry.date >= from && entry.date <= to)
        .sort((a, b) => a.date.localeCompare(b.date) || a.voucherId - b.voucherId || a.ledgerId - b.ledgerId);
      const lines: MoneyBookLine[] = rows.map((entry) => {
        const isTransfer = entry.voucherType === 'contra';
        running = round2(running + entry.debit - entry.credit);
        receipts = round2(receipts + entry.debit);
        payments = round2(payments + entry.credit);
        if (isTransfer) transfers = round2(transfers + Math.max(entry.debit, entry.credit));
        return {
          date: entry.date,
          voucherId: entry.voucherId,
          voucherNumber: entry.voucherNumber,
          voucherType: entry.voucherType,
          party: entry.partyName ?? '',
          particulars: particularsOf(entry, account.id, legsByVoucher),
          ref: entry.refNumber ?? '',
          narration: entry.narration ?? '',
          in: entry.debit,
          out: entry.credit,
          isTransfer,
          running,
        };
      });
      return {
        ledgerId: account.id,
        ledgerName: account.name,
        group: account.group,
        opening,
        lines,
        receipts,
        payments,
        transfers,
        closing: running,
      };
    })
    .sort((a, b) => a.ledgerName.localeCompare(b.ledgerName));

  // Day-wise summary across every account in the book (the R-004 cash-book view).
  const byDate = new Map<ISODate, MoneyBookDay>();
  let balance = round2(sections.reduce((sum, section) => sum + section.opening, 0));
  const openBalance = balance;
  for (const line of sections
    .flatMap((section) => section.lines)
    .sort((a, b) => a.date.localeCompare(b.date))) {
    let day = byDate.get(line.date);
    if (!day) {
      day = { date: line.date, receipts: 0, payments: 0, transfers: 0, balance };
      byDate.set(line.date, day);
    }
    if (line.isTransfer) day.transfers = round2(day.transfers + Math.max(line.in, line.out));
    day.receipts = round2(day.receipts + line.in);
    day.payments = round2(day.payments + line.out);
    balance = round2(balance + line.in - line.out);
    day.balance = balance;
  }

  const book: MoneyBook = {
    groups,
    title: options.title ?? `${LEDGER_GROUP_LABEL[groups[0]] ?? 'Cash'} Book`,
    from,
    to,
    sections,
    days: Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date)),
    opening: openBalance,
    receipts: round2(sections.reduce((sum, s) => sum + s.receipts, 0)),
    payments: round2(sections.reduce((sum, s) => sum + s.payments, 0)),
    transfers: round2(sections.reduce((sum, s) => sum + s.transfers, 0)),
    closing: balance,
  };
  return book;
}

/** R-004 — cash book, day-wise over every Cash-in-hand ledger. */
export function cashBook(dataset: ErpDataset, from: ISODate, to: ISODate): MoneyBook {
  return moneyBook(dataset, { from, to, groups: ['cash'], title: 'Cash Book' });
}

/** R-005 with ledgerId omitted (all bank accounts), R-006 with it set. */
export function bankBook(dataset: ErpDataset, from: ISODate, to: ISODate, ledgerId?: number | null): MoneyBook {
  return moneyBook(dataset, { from, to, groups: ['bank'], ledgerId, title: 'Bank Book' });
}

// ---------------------------------------------------------------------------
// R-020 — group summary (the chart-of-accounts tree)
// ---------------------------------------------------------------------------

export interface GroupSummaryLedger {
  ledgerId: number | null;
  name: string;
  opening: number;
  debit: number;
  credit: number;
  closing: number;
  isSystem: boolean;
}

export interface GroupSummaryGroup {
  group: LedgerGroup;
  label: string;
  ledgerCount: number;
  opening: number;
  debit: number;
  credit: number;
  closing: number;
  ledgers: GroupSummaryLedger[];
}

export interface GroupSummarySide {
  nature: 'assets' | 'liabilities' | 'income' | 'expenses';
  label: string;
  opening: number;
  debit: number;
  credit: number;
  closing: number;
  groups: GroupSummaryGroup[];
}

export interface GroupSummary {
  sides: GroupSummarySide[];
  opening: number;
  debit: number;
  credit: number;
  closing: number;
  /** Σ signed closing over the whole chart. Zero whenever the books balance —
   *  the check the screen shows instead of a silent assumption. */
  difference: number;
}

const SIDE_LABEL: Record<GroupSummarySide['nature'], string> = {
  assets: 'Assets',
  liabilities: 'Liabilities & capital',
  income: 'Incomes',
  expenses: 'Expenses',
};

/** Tally order: the balance-sheet sides first, then the P&L sides. */
const SIDE_ORDER: GroupSummarySide['nature'][] = ['assets', 'liabilities', 'income', 'expenses'];

/**
 * Every ledger rolled into its group and every group into its side. The
 * invariant a CA actually relies on is that a parent equals the sum of its
 * children at every level, and that the group totals are the same numbers the
 * trial balance prints — so the tree is built from accountBalances(), never
 * from a second aggregation.
 */
export function groupSummary(dataset: ErpDataset, from: ISODate, to: ISODate): GroupSummary {
  const balances = accountBalances(dataset, { from, to });
  const idByName = new Map(dataset.accounts.map((account) => [account.name.trim().toLowerCase(), account.id]));

  const groups = new Map<LedgerGroup, GroupSummaryGroup>();
  for (const row of balances) {
    const group =
      groups.get(row.group) ??
      ({
        group: row.group,
        label: LEDGER_GROUP_LABEL[row.group] ?? row.group,
        ledgerCount: 0,
        opening: 0,
        debit: 0,
        credit: 0,
        closing: 0,
        ledgers: [],
      } satisfies GroupSummaryGroup);
    group.ledgerCount += 1;
    group.opening = round2(group.opening + row.opening);
    group.debit = round2(group.debit + row.debit);
    group.credit = round2(group.credit + row.credit);
    group.closing = round2(group.closing + row.net);
    group.ledgers.push({
      ledgerId: idByName.get(row.key) ?? null,
      name: row.name,
      opening: row.opening,
      debit: row.debit,
      credit: row.credit,
      closing: row.net,
      isSystem: row.isSystem,
    });
    groups.set(row.group, group);
  }

  const sides: GroupSummarySide[] = [];
  for (const nature of SIDE_ORDER) {
    const own = Array.from(groups.values())
      .filter((group) => GROUP_NATURE[group.group] === nature)
      .sort((a, b) => a.label.localeCompare(b.label));
    if (own.length === 0) continue;
    sides.push({
      nature,
      label: SIDE_LABEL[nature],
      opening: round2(own.reduce((sum, g) => sum + g.opening, 0)),
      debit: round2(own.reduce((sum, g) => sum + g.debit, 0)),
      credit: round2(own.reduce((sum, g) => sum + g.credit, 0)),
      closing: round2(own.reduce((sum, g) => sum + g.closing, 0)),
      groups: own,
    });
  }

  const all = Array.from(groups.values());
  const opening = round2(all.reduce((sum, g) => sum + g.opening, 0));
  const debit = round2(all.reduce((sum, g) => sum + g.debit, 0));
  const credit = round2(all.reduce((sum, g) => sum + g.credit, 0));
  const closing = round2(all.reduce((sum, g) => sum + g.closing, 0));

  return { sides, opening, debit, credit, closing, difference: closing };
}

// ---------------------------------------------------------------------------
// R-021 — masters list: usage, last-used date, GSTIN usefulness
// ---------------------------------------------------------------------------

export interface LedgerUsage {
  ledgerId: number;
  name: string;
  group: LedgerGroup;
  /** Postings in the projected (live) journals — cancelled documents are gone. */
  postings: number;
  vouchers: number;
  debit: number;
  credit: number;
  /** Last date the ledger actually moved, or null when it never did. */
  lastUsed: ISODate | null;
  firstUsed: ISODate | null;
  hasOpening: boolean;
  /** True when nothing was posted to the ledger at all — the hygiene list R-022. */
  unused: boolean;
}

/** Whole-of-books usage (not period-scoped): a master list has to answer "is
 *  this ledger still live?" across the financial year, not since the 1st. */
export function ledgerUsage(dataset: ErpDataset): LedgerUsage[] {
  const byLedger = new Map<number, ProjectedEntry[]>();
  for (const entry of dataset.entries) {
    const rows = byLedger.get(entry.ledgerId);
    if (rows) rows.push(entry);
    else byLedger.set(entry.ledgerId, [entry]);
  }

  const out: LedgerUsage[] = [];
  for (const account of dataset.accounts) {
    if (account.isSystem && account.id < 0) continue; // derived opening-stock accounts
    const rows = byLedger.get(account.id) ?? [];
    const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
    const debit = round2(rows.reduce((sum, row) => sum + row.debit, 0));
    const credit = round2(rows.reduce((sum, row) => sum + row.credit, 0));
    const hasOpening = Math.abs(account.openingBalance) > 0;
    out.push({
      ledgerId: account.id,
      name: account.name,
      group: account.group,
      postings: rows.length,
      vouchers: new Set(rows.map((row) => row.voucherId)).size,
      debit,
      credit,
      lastUsed: sorted.length ? sorted[sorted.length - 1].date : null,
      firstUsed: sorted.length ? sorted[0].date : null,
      hasOpening,
      unused: rows.length === 0 && !hasOpening,
    });
  }
  return out.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// R-028 — voucher register roll-up (the screen prints the rows, this totals them)
// ---------------------------------------------------------------------------

export interface RegisterTypeRow {
  type: string;
  label: string;
  count: number;
  cancelled: number;
  subtotal: number;
  tax: number;
  total: number;
}

export interface RegisterVoucherRow {
  id: number;
  number: string;
  type: string;
  date: ISODate;
  partyName: string | null;
  refNumber: string | null;
  narration: string | null;
  placeOfSupplyCode: string | null;
  supplyType: string | null;
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  roundOff: number;
  total: number;
  status: string;
  version: number;
  fyLabel: string;
}

export function voucherTypeRollup(rows: RegisterVoucherRow[]): {
  byType: RegisterTypeRow[];
  totals: { count: number; subtotal: number; tax: number; total: number; cancelled: number };
} {
  const map = new Map<string, RegisterTypeRow>();
  for (const row of rows) {
    const live = row.status !== 'cancelled';
    const entry =
      map.get(row.type) ??
      ({
        type: row.type,
        label: VOUCHER_META[row.type as keyof typeof VOUCHER_META]?.label ?? row.type,
        count: 0,
        cancelled: 0,
        subtotal: 0,
        tax: 0,
        total: 0,
      } satisfies RegisterTypeRow);
    entry.count += 1;
    if (!live) entry.cancelled += 1;
    // A cancelled document keeps its number and loses its money (§17.4), so the
    // register totals it the way the journals do.
    if (live) {
      entry.subtotal = round2(entry.subtotal + row.subtotal);
      entry.tax = round2(entry.tax + row.cgst + row.sgst + row.igst + row.cess);
      entry.total = round2(entry.total + row.total);
    }
    map.set(row.type, entry);
  }
  const byType = Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  return {
    byType,
    totals: {
      count: rows.length,
      subtotal: round2(byType.reduce((sum, r) => sum + r.subtotal, 0)),
      tax: round2(byType.reduce((sum, r) => sum + r.tax, 0)),
      total: round2(byType.reduce((sum, r) => sum + r.total, 0)),
      cancelled: rows.filter((r) => r.status === 'cancelled').length,
    },
  };
}

/** Period helper shared by the report screens: the day before a period starts is
 *  where a book's opening balance is folded from. */
export function dayBefore(iso: ISODate): ISODate {
  return addDays(iso, -1);
}
