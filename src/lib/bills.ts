import type { ISODate } from '@/types/admin';
import type { BillAllocation, ErpDataset, Voucher } from '@/types/erp';
import { activeVouchers, isTradeVoucher } from '@/lib/dataset';
import { addDays, daysBetween } from '@/lib/date';
import { round2 } from '@/lib/money';

/**
 * Bill-wise allocation, receivables and payables (blueprint §20, parity points
 * P-013 / P-015 / P-067 / P-077 / P-089 / P-090).
 *
 * Everything here is pure: it takes the dataset and an explicit `asOf` and
 * returns data — no `Date.now()`, because the same maths has to run server-side
 * later and reproduce the figure the browser showed. Bills are not a stored
 * object: they are the open-invoice side of the books, and the allocations live
 * on the settling voucher (`Voucher.allocations`), which is how a browser-only
 * build still produces what the server-side `bill_allocation` table would
 * (§20.3 / SPEC-130).
 */

/** §20.1 — how the money on a bill line sits. */
export type BillDisposition = 'full' | 'partial' | 'on-account' | 'advance';

/** §20.1 — the Tally bill status a bill-wise row carries. */
export type BillStatus = 'open' | 'part-billed' | 'settled' | 'write-off' | 'frozen';

export type BillKind = 'invoice' | 'debit-note' | 'credit-note' | 'challan' | 'advance';

export type BillDirection = 'receivable' | 'payable';

/**
 * §20.2 allocation rules. `fifo` is the Tally default — lowest due date, then
 * lowest voucher number, credit notes first. `by-date` orders on the invoice
 * date, `lifo` reverses the FIFO proposal, `manual` keeps whatever order the
 * panel passed in, `specific` targets one bill number, `draft` is the
 * deterministic proposal the draft-against path uses.
 */
export type AllocationMethod =
  | 'fifo'
  | 'by-date'
  | 'by-due-date'
  | 'lifo'
  | 'manual'
  | 'specific'
  | 'draft';

/** SPEC-130: allocations may not exceed the bill ± this tolerance (₹1). */
export const ALLOCATION_TOLERANCE = 1;

/** §20.4 default bands, in days, measured on the due date unless told otherwise. */
export const DEFAULT_AGEING_BANDS = [30, 60, 90, 180] as const;

/**
 * Credit days assumed when an invoice carries no `dueDate`. The `Voucher` schema
 * makes dueDate optional and the seeded books never set one, so — exactly as
 * Tally does with a default credit period on the ledger — an undated invoice is
 * treated as 30 days. Overridable per call via `defaultCreditDays`.
 */
export const DEFAULT_CREDIT_DAYS = 30;

/** Ref number stored on an unallotted-money allocation row (§20.1). */
export const ON_ACCOUNT_REF = 'ON ACCOUNT';
export const ADVANCE_REF = 'ADVANCE';

export interface BillRow {
  id: string;
  voucherId: string;
  /** 'invoice' rows are bills; 'advance' / 'on-account' rows are unallotted money. */
  billType: BillAllocation['billType'];
  kind: BillKind;
  number: string;
  date: ISODate;
  /** Due date as read, or invoice date + credit days when the voucher is undated. */
  dueDate: ISODate;
  dueDateSource: 'voucher' | 'credit-days';
  creditDays: number;
  partyName: string;
  direction: BillDirection;
  /** Face value of the bill, tax inclusive (credit notes carry a negative face). */
  gross: number;
  /** Value actually allocated against named bills. */
  allocated: number;
  /** gross − allocated; negative on an unallotted-money row (§20.1 / P-077). */
  outstanding: number;
  disposition: BillDisposition;
  status: BillStatus;
  /** Days past the ageing anchor, floored at 0 — the "days overdue" column. */
  ageDays: number;
  band: string;
  lastAllocationDate?: ISODate;
  writeOffReason?: string;
  frozenReason?: string;
}

export interface BuildBillsOptions {
  asOf: ISODate;
  /** Credit days applied when an invoice carries no due date (§20.5). */
  defaultCreditDays?: number;
  /** §20.4 ageing_basis switch: due date when terms exist, else invoice date. */
  ageingBasis?: 'due-date' | 'invoice-date';
  bands?: readonly number[];
}

const SETTLEMENT_TYPES: Voucher['type'][] = ['receipt', 'payment'];
const NOTE_TYPES: Voucher['type'][] = ['credit_note', 'debit_note'];

function kindFor(voucher: Voucher): BillKind {
  if (voucher.type === 'credit_note' || voucher.type === 'debit_note') return 'credit-note';
  if (voucher.type === 'delivery_challan') return 'challan';
  return 'invoice';
}

/**
 * A bill's face value. Credit notes carry a negative face so they consume
 * receivables instead of adding to them (§20.2: "credit notes consume before
 * invoices"); the sign is derived from the direction the note moves money in.
 */
function faceValue(voucher: Voucher): number {
  if (voucher.type === 'credit_note') return -Math.abs(voucher.total);
  if (voucher.type === 'debit_note') return Math.abs(voucher.total);
  return round2(voucher.total);
}

/** Band labels follow §20.4: 0–30 / 31–60 / 61–90 / 91–180 / >180. */
export function bandKeysFor(bands: readonly number[] = DEFAULT_AGEING_BANDS): string[] {
  if (bands.length === 0) return ['>0'];
  const keys = [`0-${bands[0]}`];
  let previous = bands[0];
  for (const edge of bands.slice(1)) {
    keys.push(`${previous + 1}-${edge}`);
    previous = edge;
  }
  keys.push(`>${previous}`);
  return keys;
}

function bandLabel(signedAge: number, bands: readonly number[]): string {
  if (signedAge < 0) return 'Not due';
  const keys = bandKeysFor(bands);
  let previous = 0;
  for (let index = 0; index < bands.length; index += 1) {
    if (signedAge <= bands[index]) return keys[index];
    previous = bands[index];
  }
  return `>${previous}`;
}

function normRef(value: string): string {
  return value.trim().toUpperCase();
}

function isAllocatable(allocation: BillAllocation): boolean {
  return allocation.billType === 'invoice';
}

/** Named-bill allocations made anywhere in the books, indexed by bill number. */
function allocationIndex(vouchers: Voucher[]): Map<string, { amount: number; date: ISODate }[]> {
  const index = new Map<string, { amount: number; date: ISODate }[]>();
  for (const voucher of vouchers) {
    for (const allocation of voucher.allocations ?? []) {
      if (!isAllocatable(allocation)) continue;
      const key = normRef(allocation.refNumber);
      const bucket = index.get(key) ?? [];
      bucket.push({ amount: Math.abs(allocation.amount), date: voucher.date });
      index.set(key, bucket);
    }
  }
  return index;
}

/** A credit note on a sales invoice reduces receivables; on a purchase it reduces payables. */
function isOutwardNote(voucher: Voucher): boolean {
  const ledger = voucher.lines[0]?.ledgerName?.toLowerCase() ?? '';
  if (ledger.includes('sales')) return true;
  if (ledger.includes('purchase')) return false;
  const type = (voucher as unknown as { originalType?: string }).originalType;
  return type !== 'purchase';
}

/**
 * The bill-wise register as at `asOf` (§20.1).
 *
 * Invoice-class vouchers (sales, purchase, notes, delivery challans) become
 * positive rows; the part of a receipt or payment that no allocation names
 * becomes a negative row, which is how Tally shows unallotted money — an
 * `on-account` row while the party still has open bills and an `advance` row
 * when there is nothing to consume it (P-077). Tombstoned and draft vouchers
 * never reach it.
 */
export function buildBills(
  dataset: ErpDataset,
  options: BuildBillsOptions,
): { bills: BillRow[]; unallotted: number } {
  const bands = options.bands ?? DEFAULT_AGEING_BANDS;
  const creditDays = options.defaultCreditDays ?? DEFAULT_CREDIT_DAYS;
  const vouchers = activeVouchers(dataset).filter(
    (voucher) => voucher.status !== 'draft' && voucher.status !== 'unposted',
  );
  const allocations = allocationIndex(vouchers);
  const bills: BillRow[] = [];
  const moneyRows: BillRow[] = [];

  for (const voucher of vouchers) {
    if (SETTLEMENT_TYPES.includes(voucher.type)) {
      const named = (voucher.allocations ?? []).filter(isAllocatable);
      const held = (voucher.allocations ?? []).filter((row) => !isAllocatable(row));
      const applied = round2(
        named.reduce((sum, row) => sum + Math.abs(row.amount), 0) +
          held.reduce((sum, row) => sum + Math.abs(row.amount), 0),
      );
      const amount = round2(Math.max(0, round2(Math.abs(voucher.total)) - applied));
      const rest = round2(amount + held.reduce((sum, row) => sum + Math.abs(row.amount), 0));
      if (rest <= ALLOCATION_TOLERANCE) continue;
      const direction: BillDirection = voucher.type === 'receipt' ? 'receivable' : 'payable';
      const signed = voucher.type === 'receipt' ? -rest : rest;
      moneyRows.push({
        id: `bill-${voucher.id}-unallotted`,
        voucherId: voucher.id,
        billType: 'advance',
        kind: 'advance',
        number: `${voucher.number} (unallotted)`,
        date: voucher.date,
        dueDate: voucher.date,
        dueDateSource: 'voucher',
        creditDays: 0,
        partyName: voucher.partyName,
        direction,
        gross: round2(Math.abs(voucher.total)),
        allocated: 0,
        // Reported as a negative outstanding against the party's bills (§20.1 / P-077).
        outstanding: signed,
        disposition: 'advance',
        status: 'open',
        ageDays: Math.max(0, daysBetween(voucher.date, options.asOf)),
        band: bandLabel(daysBetween(voucher.date, options.asOf), bands),
        lastAllocationDate: voucher.date,
      });
      continue;
    }
    if (
      voucher.type !== 'sales' &&
      voucher.type !== 'purchase' &&
      !NOTE_TYPES.includes(voucher.type) &&
      voucher.type !== 'delivery_challan'
    ) {
      continue;
    }
    if (voucher.type === 'delivery_challan' && !isTradeVoucher(voucher.type)) continue;

    // Which side of the ledger the bill sits on. Notes follow the document they
    // adjust, so a credit note on a purchase reduces a payable (§20.1).
    let direction: BillDirection;
    if (voucher.type === 'purchase') direction = 'payable';
    else if (voucher.type === 'sales' || voucher.type === 'delivery_challan') direction = 'receivable';
    else direction = isOutwardNote(voucher) ? 'receivable' : 'payable';
    const face = direction === 'payable' ? Math.abs(faceValue(voucher)) : faceValue(voucher);
    const key = normRef(voucher.number);
    const applied = allocations.get(key) ?? [];
    const allocated = round2(applied.reduce((sum, row) => sum + row.amount, 0));
    const lastAllocationDate = applied.length
      ? applied.map((row) => row.date).sort().at(-1)
      : undefined;
    const anchor =
      options.ageingBasis === 'invoice-date' || !voucher.dueDate ? voucher.date : voucher.dueDate;
    const dueDate = voucher.dueDate ?? addDays(voucher.date, creditDays);
    const signedAge = daysBetween(anchor, options.asOf);
    const unallocated = round2(face - allocated);

    let status: BillStatus = 'open';
    // A bill that carries a cancellation reason but is still on the books has
    // been written off rather than deleted — it stays in the register with its
    // reason and drops out of the collection figures (§20.1).
    if (voucher.deleteReason) status = 'write-off';
    else if (Math.abs(unallocated) <= ALLOCATION_TOLERANCE) status = 'settled';
    else if (allocated > ALLOCATION_TOLERANCE) status = 'part-billed';
    if (voucher.narration?.toLowerCase().includes('dispute')) status = 'frozen';

    bills.push({
      id: `bill-${voucher.id}`,
      voucherId: voucher.id,
      billType: 'invoice',
      kind: kindFor(voucher),
      number: voucher.number,
      date: voucher.date,
      dueDate,
      dueDateSource: voucher.dueDate ? 'voucher' : 'credit-days',
      creditDays: voucher.dueDate ? 0 : creditDays,
      partyName: voucher.partyName,
      direction,
      gross: round2(face),
      allocated,
      outstanding: status === 'settled' ? 0 : unallocated,
      disposition: allocated > ALLOCATION_TOLERANCE ? 'partial' : 'full',
      status,
      ageDays: Math.max(0, signedAge),
      band: bandLabel(signedAge, bands),
      lastAllocationDate,
      writeOffReason: voucher.deleteReason,
      frozenReason: status === 'frozen' ? 'Under dispute' : undefined,
    });
  }

  // Unallotted money only becomes a true advance when the party has nothing for
  // it to sit against; otherwise it is carried on account (§20.1).
  const openByParty = new Set(
    bills
      .filter((bill) => bill.outstanding > ALLOCATION_TOLERANCE && bill.status !== 'settled')
      .map((bill) => `${bill.direction}|${bill.partyName}`),
  );
  for (const money of moneyRows) {
    if (!openByParty.has(`${money.direction}|${money.partyName}`)) continue;
    money.billType = 'on-account';
    money.kind = 'advance';
    money.disposition = 'on-account';
  }

  const rows = [...bills, ...moneyRows];
  const unallotted = round2(
    moneyRows.reduce((sum, row) => sum + Math.abs(row.outstanding), 0),
  );
  return { bills: rows, unallotted };
}

/** §20.4 — the party × band matrix, with totals per band. */
export interface AgeingRow {
  partyName: string;
  direction: BillDirection;
  bands: Record<string, number>;
  total: number;
  overdue: number;
  openCount: number;
  creditLimit?: number;
  overLimit?: boolean;
}

export interface AgeBucketsOptions {
  direction?: BillDirection | 'all';
  /** §20.4 ageing_basis — due date by default, invoice date when asked. */
  ageingBasis?: 'due-date' | 'invoice-date';
  creditLimits?: Record<string, number>;
  /** Money rows are the negative side of the ageing (§20.5); include them by default. */
  includeAdvances?: boolean;
}

/**
 * Age the register as at `asOf`. The age is recomputed from the row's own dates
 * rather than trusted from build time, so a report can be re-aged on any date
 * without rebuilding the dataset (TC-309: band totals equal the register).
 */
export function ageBuckets(
  rows: BillRow[],
  asOf: ISODate,
  bands: readonly number[] = DEFAULT_AGEING_BANDS,
  options: AgeBucketsOptions = {},
): AgeingRow[] {
  const wanted = options.direction ?? 'receivable';
  const includeAdvances = options.includeAdvances ?? true;
  const bandKeys = bandKeysFor(bands);
  const byParty = new Map<string, AgeingRow>();

  for (const row of rows) {
    if (wanted !== 'all' && row.direction !== wanted) continue;
    if (row.billType !== 'invoice' && !includeAdvances) continue;
    if (row.status === 'write-off') continue;
    const anchor = options.ageingBasis === 'invoice-date' ? row.date : row.dueDate;
    const signedAge = daysBetween(anchor, asOf);
    const amount = row.outstanding;
    if (amount === 0) continue;
    const key = `${row.direction}|${row.partyName}`;
    const bucket =
      byParty.get(key) ??
      {
        partyName: row.partyName,
        direction: row.direction,
        bands: Object.fromEntries([...bandKeys, 'Not due'].map((label) => [label, 0])),
        total: 0,
        overdue: 0,
        openCount: 0,
        creditLimit: options.creditLimits?.[row.partyName],
        overLimit: false,
      };
    const label = bandLabel(signedAge, bands);
    bucket.bands[label] = round2((bucket.bands[label] ?? 0) + amount);
    bucket.total = round2(bucket.total + amount);
    if (signedAge > 0 && row.status !== 'frozen' && row.billType === 'invoice') {
      bucket.overdue = round2(bucket.overdue + amount);
    }
    if (row.billType === 'invoice' && amount !== 0) bucket.openCount += 1;
    byParty.set(key, bucket);
  }

  const matrix = [...byParty.values()];
  for (const row of matrix) {
    if (typeof row.creditLimit === 'number' && row.creditLimit > 0) {
      row.overLimit = row.total > row.creditLimit;
    }
  }
  return matrix.sort((a, b) => b.total - a.total || a.partyName.localeCompare(b.partyName));
}

/** §20.2 — the selection rules, including the credit-note-first edge case. */
export function sortForAllocation(
  bills: BillRow[],
  method: AllocationMethod,
  specificRef?: string,
): BillRow[] {
  const open = bills.filter(
    (bill) =>
      bill.billType === 'invoice' &&
      bill.status !== 'settled' &&
      bill.status !== 'write-off' &&
      bill.status !== 'frozen' &&
      Math.abs(bill.outstanding) > 0,
  );
  const notesFirst = (bill: BillRow): number => (bill.kind === 'credit-note' ? 0 : 1);

  if (method === 'specific' && specificRef) {
    const wanted = normRef(specificRef);
    // §20.2: an unknown invoice number becomes an on-account rather than failing.
    return open.filter((bill) => normRef(bill.number) === wanted);
  }
  if (method === 'manual') return [...open];
  if (method === 'lifo') {
    return [...open].sort(
      (a, b) =>
        notesFirst(a) - notesFirst(b) ||
        b.dueDate.localeCompare(a.dueDate) ||
        b.number.localeCompare(a.number),
    );
  }
  if (method === 'by-date') {
    return [...open].sort(
      (a, b) =>
        notesFirst(a) - notesFirst(b) ||
        a.date.localeCompare(b.date) ||
        a.dueDate.localeCompare(b.dueDate) ||
        a.number.localeCompare(b.number),
    );
  }
  // fifo, by-due-date and draft share the deterministic proposal (§20.2: lowest
  // due date, then lowest voucher number; same inputs, same proposal).
  return [...open].sort(
    (a, b) =>
      notesFirst(a) - notesFirst(b) ||
      a.dueDate.localeCompare(b.dueDate) ||
      a.number.localeCompare(b.number),
  );
}

export interface AllocationPlan {
  /** Rows to store on the voucher, including the unallotted remainder (§20.1). */
  allocations: BillAllocation[];
  /** Value actually applied to named bills. */
  applied: number;
  residual: number;
  /** Where the residual goes: an advance when nothing is left to settle. */
  residualKind: 'advance' | 'on-account';
  overAllocated: boolean;
  /** The bills the panel shows as being picked, with the amount each takes. */
  picked: { number: string; amount: number; before: number }[];
}

/**
 * The allocation panel maths (§20.2 / UI-340). Deterministic, and
 * over-allocation is reported as a hard block rather than silently clamped
 * (SPEC-130 — the residual must be visible live).
 *
 * `picks` is the manual mode: a bill number → the amount the user typed against
 * it. Anything the picks do not spend falls to on-account / advance.
 */
export function planAllocation(
  voucher: Voucher,
  bills: BillRow[],
  amount: number,
  method: AllocationMethod,
  options: { specificRef?: string; picks?: Record<string, number>; partyName?: string } = {},
): AllocationPlan {
  const partyName = options.partyName ?? voucher.partyName;
  const ordered = sortForAllocation(
    bills.filter((bill) => bill.partyName === partyName),
    method,
    options.specificRef ?? voucher.number,
  );
  const wanted = round2(Math.abs(amount));
  let remaining = wanted;
  const allocations: BillAllocation[] = [];
  const picked: AllocationPlan['picked'] = [];

  const take = (bill: BillRow, request: number): void => {
    if (remaining <= 0 || request <= 0) return;
    const value = round2(Math.min(request, Math.abs(bill.outstanding), remaining));
    if (value <= 0) return;
    allocations.push({ billType: 'invoice', refNumber: bill.number, refDate: bill.date, amount: value });
    picked.push({ number: bill.number, amount: value, before: bill.outstanding });
    remaining = round2(remaining - value);
  };

  if (method === 'manual' && options.picks) {
    const byNumber = new Map(ordered.map((bill) => [normRef(bill.number), bill]));
    for (const [ref, request] of Object.entries(options.picks)) {
      const bill = byNumber.get(normRef(ref));
      if (bill) take(bill, Math.abs(request));
    }
    // Manual picks that ran past the money entered are a hard block (§20.2).
    const overAllocated =
      round2(
        Object.values(options.picks).reduce((sum, value) => sum + Math.abs(value), 0),
      ) > round2(wanted + ALLOCATION_TOLERANCE);
    const residual = round2(Math.max(0, remaining));
    const hasOpen = ordered.some((bill) => Math.abs(bill.outstanding) > ALLOCATION_TOLERANCE);
    const residualKind: AllocationPlan['residualKind'] = hasOpen ? 'on-account' : 'advance';
    if (residual > ALLOCATION_TOLERANCE && !overAllocated) {
      allocations.push({
        billType: residualKind,
        refNumber: residualKind === 'advance' ? ADVANCE_REF : ON_ACCOUNT_REF,
        refDate: voucher.date,
        amount: residual,
      });
    }
    return {
      allocations,
      applied: round2(wanted - residual),
      residual,
      residualKind,
      overAllocated,
      picked,
    };
  }

  for (const bill of ordered) take(bill, Math.abs(bill.outstanding));

  const residual = round2(Math.max(0, remaining));
  const overAllocated = round2(wanted - remaining) > wanted + ALLOCATION_TOLERANCE;
  const residualKind: AllocationPlan['residualKind'] = picked.length ? 'on-account' : 'advance';
  if (residual > ALLOCATION_TOLERANCE) {
    allocations.push({
      billType: residualKind,
      refNumber: residualKind === 'advance' ? ADVANCE_REF : ON_ACCOUNT_REF,
      refDate: voucher.date,
      amount: residual,
    });
  }
  return {
    allocations,
    applied: round2(wanted - residual),
    residual,
    residualKind,
    overAllocated,
    picked,
  };
}

/**
 * The allocation rows to store on a voucher (§20.2). Whatever the chosen method
 * cannot place is left unallotted as an advance / on-account row, so the
 * allocations always add back up to the money being settled.
 */
export function applyAllocation(
  voucher: Voucher,
  bills: BillRow[],
  amount: number,
  method: AllocationMethod,
): BillAllocation[] {
  return planAllocation(voucher, bills, amount, method).allocations;
}

/** What one party currently owes (or is owed), net of unallotted money (P-089). */
export function partyOutstanding(
  rows: BillRow[],
  partyName: string,
  options: { direction?: BillDirection; asOf?: ISODate; ageingBasis?: 'due-date' | 'invoice-date' } = {},
): {
  partyName: string;
  direction: BillDirection;
  gross: number;
  allocated: number;
  outstanding: number;
  overdue: number;
  advances: number;
  openCount: number;
  oldestDueDate?: ISODate;
} {
  const direction = options.direction ?? 'receivable';
  const mine = rows.filter((row) => row.partyName === partyName && row.direction === direction);
  const invoiceRows = mine.filter((row) => row.billType === 'invoice');
  const outstanding = round2(mine.reduce((sum, row) => sum + row.outstanding, 0));
  const overdueRows = invoiceRows.filter((row) => row.ageDays > 0 && row.status !== 'frozen');
  return {
    partyName,
    direction,
    gross: round2(invoiceRows.reduce((sum, row) => sum + row.gross, 0)),
    allocated: round2(invoiceRows.reduce((sum, row) => sum + row.allocated, 0)),
    outstanding,
    overdue: round2(overdueRows.reduce((sum, row) => sum + row.outstanding, 0)),
    advances: round2(
      mine.reduce((sum, row) => sum + (row.billType === 'invoice' ? 0 : Math.abs(row.outstanding)), 0),
    ),
    openCount: invoiceRows.filter((row) => Math.abs(row.outstanding) > ALLOCATION_TOLERANCE).length,
    oldestDueDate: invoiceRows
      .filter((row) => Math.abs(row.outstanding) > ALLOCATION_TOLERANCE)
      .map((row) => row.dueDate)
      .sort()[0],
  };
}

/**
 * The amount a Settle dialog opens with (P-090): under FIFO the oldest unpaid
 * bills are picked first, so the default is what those bills are worth — every
 * overdue bill in full, or, when nothing is overdue yet, the single oldest open
 * bill. Capped by `limit` when the caller knows the money on hand.
 */
export function settleAmount(
  rows: BillRow[],
  partyName: string,
  options: {
    direction?: BillDirection;
    method?: AllocationMethod;
    asOf?: ISODate;
    limit?: number;
  } = {},
): { amount: number; bills: BillRow[] } {
  const direction = options.direction ?? 'receivable';
  const partyBills = rows.filter(
    (row) => row.partyName === partyName && row.direction === direction && row.billType === 'invoice',
  );
  const ordered = sortForAllocation(partyBills, options.method ?? 'fifo');
  const overdue = ordered.filter((row) => row.ageDays > 0);
  const picked = overdue.length ? overdue : ordered.slice(0, 1);
  // Signed, so a credit note sitting in the same window reduces the money the
  // desk needs rather than inflating it (§20.1: notes consume before invoices).
  const raw = round2(Math.max(0, picked.reduce((sum, row) => sum + row.outstanding, 0)));
  const amount =
    typeof options.limit === 'number' && options.limit >= 0 ? Math.min(raw, round2(options.limit)) : raw;
  return { amount: round2(amount), bills: picked };
}

/** §20.5 — the credit control read used by entry warnings and the collection desk. */
export function creditExposure(
  dataset: ErpDataset,
  partyName: string,
  asOf: ISODate,
  options?: { defaultCreditDays?: number },
): {
  partyName: string;
  outstanding: number;
  overdue: number;
  advances: number;
  creditLimit: number | null;
  utilisationPct: number | null;
  overLimit: boolean;
  blocked: boolean;
} {
  const { bills } = buildBills(dataset, {
    asOf,
    defaultCreditDays: options?.defaultCreditDays ?? DEFAULT_CREDIT_DAYS,
  });
  const summary = partyOutstanding(bills, partyName, { direction: 'receivable' });
  const account = dataset.accounts.find(
    (row) => row.name.trim().toLowerCase() === partyName.trim().toLowerCase(),
  );
  const creditLimit =
    typeof account?.creditLimit === 'number' && account.creditLimit > 0 ? account.creditLimit : null;
  const outstanding = summary.outstanding;
  const utilisationPct = creditLimit ? round2((outstanding / creditLimit) * 100) : null;
  return {
    partyName,
    outstanding,
    overdue: summary.overdue,
    advances: summary.advances,
    creditLimit,
    utilisationPct,
    overLimit: creditLimit !== null && outstanding > creditLimit,
    blocked: Boolean(account && account.creditLimit === -1),
  };
}

/**
 * §20.5 / Rule 37A — supplier invoices unpaid 180 days past the return's due
 * date. These are proposed as draft reversals, never auto-posted.
 */
export function rule37ACandidates(
  dataset: ErpDataset,
  asOf: ISODate,
  filingDueDateOffsetDays = 30,
): { bills: BillRow[]; itcAtRisk: number } {
  const { bills } = buildBills(dataset, { asOf });
  const payable = bills.filter(
    (bill) =>
      bill.direction === 'payable' &&
      bill.billType === 'invoice' &&
      bill.status !== 'settled' &&
      daysBetween(addDays(bill.date, filingDueDateOffsetDays), asOf) > 180,
  );
  const itcAtRisk = round2(
    payable.reduce((sum, bill) => {
      const voucher = dataset.vouchers.find((row) => row.id === bill.voucherId);
      return sum + ((voucher?.cgst ?? 0) + (voucher?.sgst ?? 0) + (voucher?.igst ?? 0));
    }, 0),
  );
  return { bills: payable, itcAtRisk };
}

/** Advances and deposits sitting in the books past the year (§20.5 last row). */
export function ageingAdvances(
  dataset: ErpDataset,
  asOf: ISODate,
  fyStart: ISODate,
): { partyName: string; number: string; date: ISODate; amount: number; ageDays: number; stale: boolean }[] {
  const { bills } = buildBills(dataset, { asOf });
  return bills
    .filter((row) => row.billType !== 'invoice')
    .map((row) => ({
      partyName: row.partyName,
      number: row.number,
      date: row.date,
      amount: Math.abs(row.outstanding),
      ageDays: row.ageDays,
      stale: Math.abs(row.outstanding) > ALLOCATION_TOLERANCE && row.date < fyStart,
    }))
    .filter((row) => row.amount > ALLOCATION_TOLERANCE)
    .sort((a, b) => (a.stale === b.stale ? b.amount - a.amount : a.stale ? -1 : 1));
}

/** CSV rows for the ageing matrix, so the collection workspace can be exported. */
export function ageingCsvRows(
  rows: AgeingRow[],
  bands: readonly number[] = DEFAULT_AGEING_BANDS,
): (string | number)[][] {
  const keys = [...bandKeysFor(bands), 'Not due'];
  return [
    ['Party', 'Side', ...keys, 'Total', 'Overdue', 'Open bills', 'Credit limit', 'Over limit'],
    ...rows.map((row) => [
      row.partyName,
      row.direction,
      ...keys.map((key) => row.bands[key] ?? 0),
      row.total,
      row.overdue,
      row.openCount,
      row.creditLimit ?? '',
      row.overLimit ? 'YES' : '',
    ]),
  ];
}

/** CSV rows for one side of the bill register. */
export function billsCsvRows(rows: BillRow[]): (string | number)[][] {
  return [
    [
      'Party',
      'Voucher',
      'Date',
      'Due date',
      'Due date from',
      'Nature',
      'Status',
      'Gross',
      'Allocated',
      'Outstanding',
      'Days overdue',
      'Band',
    ],
    ...rows.map((row) => [
      row.partyName,
      row.number,
      row.date,
      row.dueDate,
      row.dueDateSource === 'credit-days' ? `${row.creditDays} credit days` : 'voucher',
      row.disposition,
      row.status,
      row.gross,
      row.allocated,
      row.outstanding,
      row.ageDays,
      row.band,
    ]),
  ];
}
