// GST return filing maths — lifted from the prototype (`D:/coder/src/lib/gstFiling.ts`,
// blueprint REUSE verdict: keep as-is) with three deliberate R1 adaptations:
//   · input is `ReturnVoucher[]` (the returns projection) instead of the old blob dataset;
//   · every head carries cess, because the R1 engine computes cess per line;
//   · there is no live portal feed — status comes from the statutory due dates, plus the
//     `filings` list the caller flattens out of the ARN register (§28.2/F-24), which is
//     what promotes a month to 'filed'.
// Due dates are the monthly calendar (GSTR-1 on the 11th, GSTR-3B on the 20th of the
// following month); QRMP and extended dates arrive with the calendar-as-data table (ch28).
import { computeLineTax } from './gst';
import { round2 } from './money';
import { VOUCHER_META } from './types';
import type { ISODate, Taxability, VoucherType } from './types';

const FY_MONTHS = [
  { month: 4, label: 'April' },
  { month: 5, label: 'May' },
  { month: 6, label: 'June' },
  { month: 7, label: 'July' },
  { month: 8, label: 'August' },
  { month: 9, label: 'September' },
  { month: 10, label: 'October' },
  { month: 11, label: 'November' },
  { month: 12, label: 'December' },
  { month: 1, label: 'January' },
  { month: 2, label: 'February' },
  { month: 3, label: 'March' },
];

/** One outward/inward document, flattened for return computation. `lines` carry the
 *  per-line rate/cess/taxability so Table 4 and Table 12 are derived, not trusted. */
export interface ReturnVoucherLine {
  description: string;
  hsn: string;
  unit: string;
  quantity: number;
  taxable: number;
  gstRate: number;
  cessRate: number;
  taxability: Taxability;
}

export interface ReturnVoucher {
  id: number;
  type: VoucherType;
  number: string;
  date: ISODate;
  partyName: string | null;
  partyGstin: string | null;
  placeOfSupplyCode: string;
  /** 'intra' | 'inter' | 'export' | 'sez' — R1 only writes the first two. */
  supplyType: string;
  subtotal: number;
  cgst: number;
  /** SGST for non-UT firms, UTGST for UT firms; the label comes from taxHeads(). */
  sgst: number;
  igst: number;
  cess: number;
  total: number;
  /** RCM purchases / LUT-backed exports are not captured by R1 vouchers yet — false. */
  rcm: boolean;
  lut: boolean;
  /** §17.4 cancel-with-reason: a cancelled document leaves the books but stays in
   *  the series, so Table 10 has to report it as cancelled rather than as a gap. */
  cancelled?: boolean;
  lines: ReturnVoucherLine[];
}

/** Filing evidence: the ARN register (ch28/F-24) flattens into this shape, which is
 *  what promotes a month to 'filed' on the calendar and feeds the GSTR-9 counters. */
export interface FilingRecord {
  period: string;
  gstr1Arn?: string;
  gstr3bArn?: string;
  /** Annual return evidence — the GSTR-9/9C row of the register. */
  gstr9Arn?: string;
}

const NONTAXABLE_TAXABILITY: Taxability[] = ['NIL', 'EXEMPT', 'NON_GST'];

function sumLines(voucher: ReturnVoucher, matches: (taxability: Taxability) => boolean): number {
  return round2(
    voucher.lines.filter((line) => matches(line.taxability)).reduce((sum, line) => sum + (Number(line.taxable) || 0), 0),
  );
}

/** Zero-rated value on a document (GSTR-1 Table 6A(a) / 3B 3.1(b) line). R1 has no
 *  export supply type yet, so the line taxability code is the signal. */
export function zeroRatedValue(voucher: ReturnVoucher): number {
  return sumLines(voucher, (t) => t === 'ZERO_RATED');
}

/** Nil-rated / exempt / non-GST value on a document (GSTR-1 Table 7 / 3B Table 5). */
export function nonTaxableValue(voucher: ReturnVoucher): number {
  return sumLines(voucher, (t) => NONTAXABLE_TAXABILITY.includes(t));
}

/** A document is a zero-rated supply when the whole of it is (exports, SEZ). */
export function isZeroRatedVoucher(voucher: ReturnVoucher): boolean {
  if (voucher.supplyType === 'export' || voucher.supplyType === 'sez') return true;
  return voucher.lines.length > 0 && voucher.lines.every((line) => line.taxability === 'ZERO_RATED');
}

const pad = (value: number) => String(value).padStart(2, '0');

function lastDayOf(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function fiscalYearStartYear(today: ISODate): number {
  const [yearString, monthString] = today.split('-');
  const year = Number(yearString);
  return Number(monthString) >= 4 ? year : year - 1;
}

export function fiscalYearLabel(startYear: number): string {
  return `FY ${startYear}-${pad((startYear + 1) % 100)}`;
}

/** 'YYYY-MM' → the month's inclusive date range. */
export function periodBounds(period: string): { from: ISODate; to: ISODate } {
  const [year, month] = period.split('-').map(Number);
  return {
    from: `${year}-${pad(month)}-01`,
    to: `${year}-${pad(month)}-${pad(lastDayOf(year, month))}`,
  };
}

function nextMonthPeriod(period: string): string {
  const [year, month] = period.split('-').map(Number);
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return `${next.year}-${pad(next.month)}`;
}

const QUARTER_MONTHS: Record<string, { from: number; to: number }> = {
  Q1: { from: 4, to: 6 },
  Q2: { from: 7, to: 9 },
  Q3: { from: 10, to: 12 },
  Q4: { from: 1, to: 3 },
};

/** QRMP taxpayers file quarterly: 'YYYY-Q1' … 'YYYY-Q4' on the financial-year scale,
 *  so Q4 of FY 2026-27 is Jan–Mar 2027. */
export function isQuarterPeriod(period: string): boolean {
  return /^\d{4}-Q[1-4]$/.test(period);
}

/** The calendar months inside a period ('YYYY-MM' → itself, 'YYYY-Qn' → three). */
export function periodMonths(period: string): string[] {
  if (!isQuarterPeriod(period)) return [period];
  const [yearString, quarter] = period.split('-');
  const startYear = Number(yearString);
  const span = QUARTER_MONTHS[quarter];
  // Every FY quarter sits inside one calendar year: Q1 Apr-Jun, Q2 Jul-Sep,
  // Q3 Oct-Dec, Q4 Jan-Mar of the following year.
  const year = span.from >= 4 ? startYear : startYear + 1;
  return [0, 1, 2].map((offset) => `${year}-${pad(span.from + offset)}`);
}

/** Inclusive date range and a human label for a monthly or quarterly period. */
export function resolvePeriod(period: string): {
  from: ISODate;
  to: ISODate;
  months: string[];
  label: string;
  quarterly: boolean;
} {
  if (!isQuarterPeriod(period)) {
    const bounds = periodBounds(period);
    const [year, month] = period.split('-').map(Number);
    return {
      ...bounds,
      months: [period],
      label: `${FY_MONTHS.find((entry) => entry.month === month)?.label ?? ''} ${year}`.trim(),
      quarterly: false,
    };
  }
  const months = periodMonths(period);
  const first = periodBounds(months[0]);
  const last = periodBounds(months[months.length - 1]);
  const [startYear, quarter] = period.split('-');
  return {
    from: first.from,
    to: last.to,
    months,
    label: `${quarter} ${fiscalYearLabel(Number(startYear))} (${months
      .map((month) => month.slice(5))
      .join('/')})`,
    quarterly: true,
  };
}

/** Statutory due date for a period: the given day of the month following the
 *  period's last month (11th/20th monthly, 13th/22th under QRMP). */
export function dueDate(period: string, day: number): ISODate {
  const months = periodMonths(period);
  const base = nextMonthPeriod(months[months.length - 1]);
  const [year, month] = base.split('-').map(Number);
  return `${year}-${pad(month)}-${pad(Math.min(day, lastDayOf(year, month)))}`;
}

/** `YYYY-MM` for the twelve months of a financial year, April first. */
export function fyPeriods(fyStartYear: number): string[] {
  return FY_MONTHS.map((entry) => {
    const year = entry.month >= 4 ? fyStartYear : fyStartYear + 1;
    return `${year}-${pad(entry.month)}`;
  });
}

export type FilingStatus = 'filed' | 'pending' | 'overdue';

export interface FilingHead {
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  total: number;
}

export function emptyHead(): FilingHead {
  return { taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0, total: 0 };
}

/** Add a document's stored totals into a head. `sign` is −1 for the document types
 *  that reduce (credit notes against outward, debit notes against inward). */
export function addToHead(head: FilingHead, voucher: ReturnVoucher, sign: number): FilingHead {
  head.taxable = round2(head.taxable + sign * voucher.subtotal);
  head.cgst = round2(head.cgst + sign * voucher.cgst);
  head.sgst = round2(head.sgst + sign * voucher.sgst);
  head.igst = round2(head.igst + sign * voucher.igst);
  head.cess = round2(head.cess + sign * voucher.cess);
  head.total = round2(head.cgst + head.sgst + head.igst + head.cess);
  return head;
}

export interface SetOffResult {
  /** Liability still payable in cash, by head. */
  net: FilingHead;
  payable: number;
  /** Credit left in the ledger after set-off, by head. */
  credits: FilingHead;
  carriedForward: number;
  /** Human-readable audit of the order the credit was consumed in. */
  steps: string[];
  /** Why cash is still due while credit sits idle, or null when none applies. */
  cashDue: string | null;
}

interface Heads {
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
}

/**
 * Rule 88A order of set-off (as amended, effective 1 Dec 2022), plus the cess rule:
 *  · IGST credit → IGST, then CGST, then SGST/UTGST;
 *  · CGST credit → CGST, then SGST (never UTGST);
 *  · SGST credit → SGST, then CGST;
 *  · UTGST credit → UTGST, then CGST;
 *  · compensation-cess liability can only be met from cess credit; any cess credit
 *    still standing after that is the last thing available for other liabilities.
 * A negative liability (a credit note bigger than the month's invoices) is treated as
 * credit already lying in that head's ledger, which is how it shows up on the portal.
 */
export function applySetOff(outward: Heads, itc: Heads, utgst = false): SetOffResult {
  const steps: string[] = [];
  const due = (value: number) => Math.max(0, round2(value));
  // A negative liability (credit notes bigger than the month's invoices) is credit
  // already sitting in that head's ledger; a negative ITC figure (debit-note
  // reversal) can only ever reduce the pool, never push it below zero.
  const pool = (credit: number, liability: number) =>
    round2(Math.max(0, credit + Math.max(0, -liability)));
  let dueIgst = due(outward.igst);
  let dueCgst = due(outward.cgst);
  let dueState = due(outward.sgst);
  let dueCess = due(outward.cess);
  let crIgst = pool(itc.igst, outward.igst);
  let crCgst = pool(itc.cgst, outward.cgst);
  let crState = pool(itc.sgst, outward.sgst);
  let crCess = pool(itc.cess, outward.cess);
  const stateLabel = utgst ? 'UTGST' : 'SGST';

  const use = (creditLabel: string, pool: number, due: number): [number, number] => {
    const used = round2(Math.min(pool, due));
    if (used > 0) steps.push(`${creditLabel} ₹${used.toFixed(2)} → liability ₹${due.toFixed(2)}`);
    return [round2(pool - used), round2(due - used)];
  };

  // 1. Cess liability may only be paid from cess credit.
  [crCess, dueCess] = use('Cess credit', crCess, dueCess);

  // 2. IGST credit: IGST → CGST → SGST/UTGST.
  [crIgst, dueIgst] = use('IGST credit', crIgst, dueIgst);
  [crIgst, dueCgst] = use('IGST credit', crIgst, dueCgst);
  [crIgst, dueState] = use('IGST credit', crIgst, dueState);

  // 3. CGST credit: CGST → SGST (UTGST is excluded).
  [crCgst, dueCgst] = use('CGST credit', crCgst, dueCgst);
  if (!utgst) [crCgst, dueState] = use('CGST credit', crCgst, dueState);

  // 4. State credit: own head → CGST.
  [crState, dueState] = use(`${stateLabel} credit`, crState, dueState);
  [crState, dueCgst] = use(`${stateLabel} credit`, crState, dueCgst);

  // 5. Leftover cess credit discharges anything else, last.
  [crCess, dueIgst] = use('Cess credit (surplus)', crCess, dueIgst);
  [crCess, dueCgst] = use('Cess credit (surplus)', crCess, dueCgst);
  [crCess, dueState] = use('Cess credit (surplus)', crCess, dueState);

  const payable = round2(dueIgst + dueCgst + dueState + dueCess);
  const carriedForward = round2(crIgst + crCgst + crState + crCess);
  // Rule 88A can leave credit idle while cash is still due: state credit never
  // meets IGST, CGST never meets UTGST, and only cess meets cess liability.
  const cashHeads = [
    dueIgst > 0 ? 'IGST' : '',
    dueCgst > 0 ? 'CGST' : '',
    dueState > 0 ? stateLabel : '',
    dueCess > 0 ? 'compensation cess' : '',
  ].filter(Boolean);
  const idleHeads = [
    crIgst > 0 ? 'IGST' : '',
    crCgst > 0 ? 'CGST' : '',
    crState > 0 ? stateLabel : '',
    crCess > 0 ? 'cess' : '',
  ].filter(Boolean);
  const cashDue =
    cashHeads.length > 0 && idleHeads.length > 0
      ? `${cashHeads.join(' + ')} payable in cash — the remaining ${idleHeads.join(
          ' + ',
        )} credit cannot be set off against it under Rule 88A.`
      : null;
  return {
    net: { taxable: 0, cgst: dueCgst, sgst: dueState, igst: dueIgst, cess: dueCess, total: payable },
    payable,
    credits: { taxable: 0, cgst: crCgst, sgst: crState, igst: crIgst, cess: crCess, total: carriedForward },
    carriedForward,
    steps,
    cashDue,
  };
}

export interface FilingMonth {
  period: string;
  label: string;
  from: ISODate;
  to: ISODate;
  gstr1Due: ISODate;
  gstr3bDue: ISODate;
  liability: FilingHead;
  zeroRated: { taxable: number; documents: number };
  /** Nil-rated + exempt + non-GST outward value (GSTR-1 Table 7 / 3B Table 5). */
  nonTaxable: number;
  rcmLiability: number;
  rcmItc: number;
  gstr1: FilingStatus;
  gstr3b: FilingStatus;
}

function statusFor(
  filings: FilingRecord[],
  period: string,
  due: ISODate,
  today: ISODate,
  kind: 'gstr1' | 'gstr3b',
): FilingStatus {
  const filing = filings.find((entry) => entry.period === period);
  if (filing?.[kind === 'gstr1' ? 'gstr1Arn' : 'gstr3bArn']) return 'filed';
  return today > due ? 'overdue' : 'pending';
}

function monthHead(vouchers: ReturnVoucher[], from: ISODate, to: ISODate): FilingHead {
  const liability = emptyHead();
  for (const voucher of vouchers) {
    if (voucher.date < from || voucher.date > to) continue;
    if (voucher.type !== 'sales' && voucher.type !== 'credit_note') continue;
    const sign = voucher.type === 'credit_note' ? -1 : 1;
    addToHead(liability, voucher, sign);
    // Taxable value follows Table 4 semantics: rate-bearing lines only.
    liability.taxable = round2(liability.taxable - sign * (zeroRatedValue(voucher) + nonTaxableValue(voucher)));
  }
  return liability;
}

/** The 12-month compliance calendar for a firm's books: due dates, liability,
 *  zero-rated and RCM amounts, and what still needs filing. */
export function filingCalendar(
  vouchers: ReturnVoucher[],
  filings: FilingRecord[],
  fyStartYear: number,
  today: ISODate,
): FilingMonth[] {
  return FY_MONTHS.map((entry) => {
    const year = entry.month >= 4 ? fyStartYear : fyStartYear + 1;
    const period = `${year}-${pad(entry.month)}`;
    const { from, to } = periodBounds(period);
    const gstr1Due = dueDate(period, 11);
    const gstr3bDue = dueDate(period, 20);
    const monthVouchers = vouchers.filter((voucher) => voucher.date >= from && voucher.date <= to);
    const outwardMonth = monthVouchers.filter(
      (voucher) => voucher.type === 'sales' || voucher.type === 'credit_note',
    );
    const signOf = (voucher: ReturnVoucher) => (voucher.type === 'credit_note' ? -1 : 1);
    // Whole or partial: the line taxability carries the zero-rated value, so a mixed
    // invoice reports its export lines here and its taxable lines in Table 4.
    const zeroRatedTaxable = round2(
      outwardMonth.reduce((sum, voucher) => sum + signOf(voucher) * zeroRatedValue(voucher), 0),
    );
    const rcmTax = round2(
      monthVouchers
        .filter((voucher) => voucher.type === 'purchase' && voucher.rcm)
        .reduce((sum, voucher) => sum + voucher.cgst + voucher.sgst + voucher.igst + voucher.cess, 0),
    );
    return {
      period,
      label: `${entry.label} ${year}`,
      from,
      to,
      gstr1Due,
      gstr3bDue,
      liability: monthHead(vouchers, from, to),
      zeroRated: {
        taxable: zeroRatedTaxable,
        documents: outwardMonth.filter((voucher) => isZeroRatedVoucher(voucher)).length,
      },
      nonTaxable: round2(
        outwardMonth.reduce((sum, voucher) => sum + signOf(voucher) * nonTaxableValue(voucher), 0),
      ),
      rcmLiability: rcmTax,
      rcmItc: rcmTax,
      gstr1: statusFor(filings, period, gstr1Due, today, 'gstr1'),
      gstr3b: statusFor(filings, period, gstr3bDue, today, 'gstr3b'),
    };
  });
}

export interface Gstr9Summary {
  fyLabel: string;
  from: ISODate;
  to: ISODate;
  outward: FilingHead;
  creditNotes: FilingHead;
  zeroRated: { taxable: number; documents: number };
  nonTaxableTaxable: number;
  itc: FilingHead;
  netPayable: number;
  rcmLiability: number;
  carriedForward: number;
  hsnLines: number;
  documents: number;
  monthsFiledGstr1: number;
  monthsFiledGstr3b: number;
}

/** Annual working figures (GSTR-9 turnover reconciliation, ch27 Table 2/3/4/5 lite). */
export function gstr9Summary(
  vouchers: ReturnVoucher[],
  filings: FilingRecord[],
  fyStartYear: number,
): Gstr9Summary {
  const from = `${fyStartYear}-04-01` as ISODate;
  const to = `${fyStartYear + 1}-03-31` as ISODate;
  const months = filingCalendar(vouchers, filings, fyStartYear, from);

  const outward = emptyHead();
  const creditNotes = emptyHead();
  const itc = emptyHead();
  let zeroRatedTaxable = 0;
  let zeroRatedDocuments = 0;
  let nonTaxableTaxable = 0;
  let rcmLiability = 0;
  let documents = 0;

  for (const voucher of vouchers) {
    if (voucher.date < from || voucher.date > to) continue;
    if (voucher.type === 'sales' || voucher.type === 'credit_note') {
      const sign = voucher.type === 'credit_note' ? -1 : 1;
      const head = voucher.type === 'credit_note' ? creditNotes : outward;
      addToHead(head, voucher, sign);
      documents += 1;
      // Table 4 taxable value is the taxable portion only — zero-rated and exempt lines
      // belong to their own tables, so that annual turnover reconciles line by line.
      const carve = round2(zeroRatedValue(voucher) + nonTaxableValue(voucher));
      head.taxable = round2(head.taxable - sign * carve);
      zeroRatedTaxable = round2(zeroRatedTaxable + sign * zeroRatedValue(voucher));
      nonTaxableTaxable = round2(nonTaxableTaxable + sign * nonTaxableValue(voucher));
      if (isZeroRatedVoucher(voucher)) zeroRatedDocuments += 1;
    } else if (voucher.type === 'purchase') {
      addToHead(itc, voucher, 1);
      if (voucher.rcm) {
        rcmLiability = round2(rcmLiability + voucher.cgst + voucher.sgst + voucher.igst + voucher.cess);
      }
    } else if (voucher.type === 'debit_note') {
      addToHead(itc, voucher, -1);
      documents += 1;
    }
  }

  const grossTax = {
    cgst: round2(outward.cgst + creditNotes.cgst),
    sgst: round2(outward.sgst + creditNotes.sgst),
    igst: round2(outward.igst + creditNotes.igst),
    cess: round2(outward.cess + creditNotes.cess),
  };
  const setOff = applySetOff(grossTax, itc);
  const netPayable = round2(setOff.payable + rcmLiability);

  return {
    fyLabel: fiscalYearLabel(fyStartYear),
    from,
    to,
    outward,
    creditNotes,
    zeroRated: { taxable: zeroRatedTaxable, documents: zeroRatedDocuments },
    nonTaxableTaxable,
    itc,
    netPayable,
    rcmLiability,
    carriedForward: setOff.carriedForward,
    hsnLines: hsnSummary(vouchers, from, to).rows.length,
    documents,
    monthsFiledGstr1: months.filter((month) => month.gstr1 === 'filed').length,
    monthsFiledGstr3b: months.filter((month) => month.gstr3b === 'filed').length,
  };
}

export interface HsnRow {
  hsn: string;
  description: string;
  uqc: string;
  quantity: number;
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  total: number;
}

export interface HsnSummary {
  rows: HsnRow[];
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  total: number;
}

/** GSTR-1 Table 12/13/14: outward HSN/SAC lines grouped by hsn × rate, credit notes
 *  as negative documents. Rates stay separate rows — the portal wants one row per rate. */
export function hsnSummary(
  vouchers: ReturnVoucher[],
  from: ISODate,
  to: ISODate,
  utgst = false,
): HsnSummary {
  const rows = new Map<string, HsnRow>();
  let taxable = 0;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  let cess = 0;

  for (const voucher of vouchers) {
    if (voucher.type !== 'sales' && voucher.type !== 'credit_note') continue;
    if (voucher.date < from || voucher.date > to) continue;
    const sign = voucher.type === 'credit_note' ? -1 : 1;
    const intra = voucher.supplyType !== 'inter';
    for (const line of voucher.lines) {
      const hsn = (line.hsn || '').trim() || 'Unmapped';
      const rate = Number(line.gstRate) || 0;
      const key = `${hsn}|${rate}`;
      const row =
        rows.get(key) ??
        {
          hsn,
          description: line.description,
          uqc: line.unit || 'NOS',
          quantity: 0,
          rate,
          taxable: 0,
          cgst: 0,
          sgst: 0,
          igst: 0,
          cess: 0,
          total: 0,
        };
      const tax = computeLineTax(line, intra, utgst);
      row.quantity = round2(row.quantity + sign * (Number(line.quantity) || 0));
      row.taxable = round2(row.taxable + sign * line.taxable);
      if (intra) {
        row.cgst = round2(row.cgst + sign * tax.a);
        row.sgst = round2(row.sgst + sign * tax.b);
        cgst = round2(cgst + sign * tax.a);
        sgst = round2(sgst + sign * tax.b);
      } else {
        row.igst = round2(row.igst + sign * tax.tax);
        igst = round2(igst + sign * tax.tax);
      }
      row.cess = round2(row.cess + sign * tax.cess);
      row.total = round2(row.cgst + row.sgst + row.igst + row.cess);
      rows.set(key, row);
      taxable = round2(taxable + sign * line.taxable);
      cess = round2(cess + sign * tax.cess);
    }
  }

  return {
    rows: Array.from(rows.values()).sort(
      (left, right) => left.hsn.localeCompare(right.hsn) || left.rate - right.rate,
    ),
    taxable,
    cgst,
    sgst,
    igst,
    cess,
    total: round2(cgst + sgst + igst + cess),
  };
}

export interface DocumentSeriesRow {
  kind: string;
  label: string;
  prefix: string;
  fromNumber: string;
  toNumber: string;
  count: number;
  /** Table 10/11 "cancelled" — documents that exist in the series but not in the books. */
  cancelledCount: number;
  netValue: number;
}

/** Vouchers that still carry money: everything except a cancelled document. */
export function liveForReturn(vouchers: ReturnVoucher[]): ReturnVoucher[] {
  return vouchers.filter((voucher) => voucher.cancelled !== true);
}

/** GSTR-1 Table 10/11 — document series with from/to numbers and net value.
 *  Numbering is legally load-bearing: an unexplained gap invites a notice. */
export function documentSummary(vouchers: ReturnVoucher[], from: ISODate, to: ISODate): DocumentSeriesRow[] {
  const outwardKinds = new Set<string>(['sales', 'credit_note', 'delivery_challan']);
  const groups = new Map<string, ReturnVoucher[]>();
  for (const voucher of vouchers) {
    if (voucher.date < from || voucher.date > to) continue;
    if (!outwardKinds.has(voucher.type)) continue;
    const bucket = groups.get(voucher.type) ?? [];
    bucket.push(voucher);
    groups.set(voucher.type, bucket);
  }

  return Array.from(groups.entries())
    .map(([kind, rows]) => {
      // The from/to range must cover the whole issued series, cancelled documents
      // included — the portal reconciles the range, not the money.
      const numbers = rows.map((voucher) => voucher.number).sort((left, right) => left.localeCompare(right));
      const live = rows.filter((voucher) => voucher.cancelled !== true);
      return {
        kind,
        label: VOUCHER_META[kind as VoucherType]?.label ?? kind,
        prefix: numbers[0]?.split('/')[0] ?? '',
        fromNumber: numbers[0] ?? '',
        toNumber: numbers[numbers.length - 1] ?? '',
        count: live.length,
        cancelledCount: rows.length - live.length,
        netValue: round2(live.reduce((sum, voucher) => sum + voucher.total, 0)),
      };
    })
    .sort((left, right) => left.kind.localeCompare(right.kind));
}
