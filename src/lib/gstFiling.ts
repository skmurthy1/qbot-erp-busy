import type { ErpDataset, GstFiling, Voucher } from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { activeVouchers } from './dataset';
import { round2 } from './money';
import { VOUCHER_META } from './constants';
import { uqcFor } from './units';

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

const MONTH_PAD = (value: number) => String(value).padStart(2, '0');

export function fiscalYearStartYear(today: ISODate): number {
  const [yearString, monthString] = today.split('-');
  const year = Number(yearString);
  return Number(monthString) >= 4 ? year : year - 1;
}

export function fiscalYearLabel(startYear: number): string {
  return `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

function lastDayOf(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function periodBounds(period: string): { from: ISODate; to: ISODate } {
  const [yearString, monthString] = period.split('-').map(Number);
  const year = yearString;
  const month = monthString;
  return {
    from: `${year}-${MONTH_PAD(month)}-01`,
    to: `${year}-${MONTH_PAD(month)}-${MONTH_PAD(lastDayOf(year, month))}`,
  };
}

function nextMonthPeriod(period: string): string {
  const [year, month] = period.split('-').map(Number);
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return `${next.year}-${MONTH_PAD(next.month)}`;
}

function dueDate(period: string, day: number): ISODate {
  const [year, month] = nextMonthPeriod(period).split('-').map(Number);
  const clamped = Math.min(day, lastDayOf(year, month));
  return `${year}-${MONTH_PAD(month)}-${MONTH_PAD(clamped)}`;
}

export type GstFrequency = 'monthly' | 'quarterly';

/**
 * Quarter boundaries are April, July, October and January, so a month's position inside its
 * quarter is its offset from the latest quarter-opening month.
 */
export function quarterFor(period: string): {
  start: string;
  end: string;
  index: 0 | 1 | 2;
  from: ISODate;
  to: ISODate;
} {
  const [year, month] = period.split('-').map(Number);
  const index = ((month - 4 + 12) % 12) % 3;
  const startMonth = month - index;
  const endMonth = startMonth + 2;
  return {
    start: `${year}-${MONTH_PAD(startMonth)}`,
    end: `${year}-${MONTH_PAD(endMonth)}`,
    index: index as 0 | 1 | 2,
    from: periodBounds(`${year}-${MONTH_PAD(startMonth)}`).from,
    to: periodBounds(`${year}-${MONTH_PAD(endMonth)}`).to,
  };
}

/**
 * QRMP notifies the GSTR-3B due date by state group: these states file the quarterly return
 * on the 22nd, the rest on the 24th. The state code is the first two digits of the GSTIN.
 */
export function qrmpGstr3bDay(stateCode?: string): 22 | 24 {
  const code = (stateCode ?? '').slice(0, 2);
  const early = new Set([
    '22', '23', '24', '26', '27', '29', '30', '31', '32', '33', '34', '35', '36', '37',
  ]);
  return early.has(code) ? 22 : 24;
}

export type FilingStatus = 'filed' | 'pending' | 'overdue' | 'not_due';

export interface FilingHead {
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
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
  rcmLiability: number;
  rcmItc: number;
  gstr1: FilingStatus;
  gstr3b: FilingStatus;
}

function statusFor(
  dataset: ErpDataset,
  period: string,
  due: ISODate,
  today: ISODate,
  kind: 'gstr1' | 'gstr3b',
): FilingStatus {
  const filing = dataset.gstFilings.find((entry) => entry.period === period);
  if (filing?.[kind]) return 'filed';
  if (today > due) return 'overdue';
  return 'pending';
}

function monthHead(dataset: ErpDataset, from: ISODate, to: ISODate): FilingHead {
  const liability: FilingHead = { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
  for (const voucher of activeVouchers(dataset)) {
    if (voucher.date < from || voucher.date > to) continue;
    if (voucher.type !== 'sales' && voucher.type !== 'credit_note') continue;
    const sign = voucher.type === 'credit_note' ? -1 : 1;
    liability.taxable = round2(liability.taxable + sign * voucher.subtotal);
    liability.cgst = round2(liability.cgst + sign * voucher.cgst);
    liability.sgst = round2(liability.sgst + sign * voucher.sgst);
    liability.igst = round2(liability.igst + sign * voucher.igst);
  }
  liability.total = round2(liability.cgst + liability.sgst + liability.igst);
  return liability;
}

export function filingCalendar(
  dataset: ErpDataset,
  fyStartYear: number,
  today: ISODate,
): FilingMonth[] {
  const months: FilingMonth[] = [];
  for (const entry of FY_MONTHS) {
    const year = entry.month >= 4 ? fyStartYear : fyStartYear + 1;
    const period = `${year}-${MONTH_PAD(entry.month)}`;
    const { from, to } = periodBounds(period);
    const zeroRatedVouchers = activeVouchers(dataset).filter(
      (voucher) =>
        (voucher.type === 'sales' || voucher.type === 'credit_note') &&
        (voucher.supplyType === 'export' || voucher.supplyType === 'sez') &&
        voucher.date >= from &&
        voucher.date <= to,
    );
    const rcmPurchases = activeVouchers(dataset).filter(
      (voucher) => voucher.type === 'purchase' && voucher.rcm && voucher.date >= from && voucher.date <= to,
    );
    const rcmTax = rcmPurchases.reduce((sum, voucher) => sum + voucher.cgst + voucher.sgst + voucher.igst, 0);
    const rcmItcValue = round2(rcmTax);
    months.push({
      period,
      label: `${entry.label} ${year}`,
      from,
      to,
      gstr1Due: dueDate(period, 11),
      gstr3bDue: dueDate(period, 20),
      liability: monthHead(dataset, from, to),
      zeroRated: {
        taxable: round2(zeroRatedVouchers.reduce((sum, voucher) => sum + voucher.subtotal, 0)),
        documents: zeroRatedVouchers.length,
      },
      rcmLiability: round2(rcmTax),
      rcmItc: rcmItcValue,
      gstr1: statusFor(dataset, period, dueDate(period, 11), today, 'gstr1'),
      gstr3b: statusFor(dataset, period, dueDate(period, 20), today, 'gstr3b'),
    });
  }
  return months;
}

export interface FilingQuarter {
  /** Quarter-end month. The quarterly GSTR-1/GSTR-3B stamp is stored on this period. */
  period: string;
  label: string;
  from: ISODate;
  to: ISODate;
  gstr1Due: ISODate;
  gstr3bDue: ISODate;
  gstr1: FilingStatus;
  gstr3b: FilingStatus;
  liability: FilingHead;
  rcmLiability: number;
  zeroRated: { taxable: number; documents: number };
  /** The two IFF windows inside the quarter, with the PMT-06 payment due for each month. */
  iffWindows: { period: string; label: string; due: ISODate; pmt06Due: ISODate; closed: boolean }[];
}

/**
 * A QRMP filer's compliance calendar: four rows, each a quarter. GSTR-1 is due on the 13th and
 * GSTR-3B on the 22nd or 24th (by state) of the month after the quarter closes; the first two
 * months of the quarter carry an optional IFF window on the 13th and a PMT-06 payment on the 25th.
 */
export function quarterCalendar(
  dataset: ErpDataset,
  fyStartYear: number,
  today: ISODate,
  stateCode?: string,
): FilingQuarter[] {
  const months = filingCalendar(dataset, fyStartYear, today);
  const quarters: FilingQuarter[] = [];
  for (let start = 0; start < months.length; start += 3) {
    const group = months.slice(start, start + 3);
    const closing = group[2];
    const bounds = quarterFor(closing.period);
    const gstr1Due = dueDate(closing.period, 13);
    const gstr3bDue = dueDate(closing.period, qrmpGstr3bDay(stateCode));
    const liability: FilingHead = {
      taxable: round2(group.reduce((sum, month) => sum + month.liability.taxable, 0)),
      cgst: round2(group.reduce((sum, month) => sum + month.liability.cgst, 0)),
      sgst: round2(group.reduce((sum, month) => sum + month.liability.sgst, 0)),
      igst: round2(group.reduce((sum, month) => sum + month.liability.igst, 0)),
      total: 0,
    };
    liability.total = round2(liability.cgst + liability.sgst + liability.igst);
    quarters.push({
      period: closing.period,
      label: `Q${start / 3 + 1} · ${group[0].label.split(' ')[0]} – ${closing.label}`,
      from: bounds.from,
      to: bounds.to,
      gstr1Due,
      gstr3bDue,
      gstr1: statusFor(dataset, closing.period, gstr1Due, today, 'gstr1'),
      gstr3b: statusFor(dataset, closing.period, gstr3bDue, today, 'gstr3b'),
      liability,
      rcmLiability: round2(group.reduce((sum, month) => sum + month.rcmLiability, 0)),
      zeroRated: {
        taxable: round2(group.reduce((sum, month) => sum + month.zeroRated.taxable, 0)),
        documents: group.reduce((sum, month) => sum + month.zeroRated.documents, 0),
      },
      iffWindows: group.slice(0, 2).map((month) => {
        const due = dueDate(month.period, 13);
        return {
          period: month.period,
          label: month.label,
          due,
          pmt06Due: dueDate(month.period, 25),
          closed: today > due,
        };
      }),
    });
  }
  return quarters;
}

export interface Gstr9Summary {
  fyLabel: string;
  from: ISODate;
  to: ISODate;
  outward: FilingHead;
  creditNotes: FilingHead;
  zeroRated: { taxable: number; documents: number };
  itc: FilingHead;
  netPayable: number;
  rcmLiability: number;
  carriedForward: number;
  hsnLines: number;
  documents: number;
  monthsFiledGstr1: number;
  monthsFiledGstr3b: number;
}

export function gstr9Summary(dataset: ErpDataset, fyStartYear: number): Gstr9Summary {
  const from = `${fyStartYear}-04-01` as ISODate;
  const to = `${fyStartYear + 1}-03-31` as ISODate;
  const months = filingCalendar(dataset, fyStartYear, from);

  const outward: FilingHead = { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
  const creditNotes: FilingHead = { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
  const itc: FilingHead = { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
  let zeroRatedTaxable = 0;
  let zeroRatedDocuments = 0;
  let rcmLiability = 0;
  let documents = 0;

  for (const voucher of activeVouchers(dataset)) {
    if (voucher.date < from || voucher.date > to) continue;
    const head = (target: FilingHead, sign: number) => {
      target.taxable = round2(target.taxable + sign * voucher.subtotal);
      target.cgst = round2(target.cgst + sign * voucher.cgst);
      target.sgst = round2(target.sgst + sign * voucher.sgst);
      target.igst = round2(target.igst + sign * voucher.igst);
      target.total = round2(target.cgst + target.sgst + target.igst);
    };
    if (voucher.type === 'sales') {
      head(outward, 1);
      documents += 1;
    } else if (voucher.type === 'credit_note') {
      head(creditNotes, -1);
      documents += 1;
    } else if (voucher.type === 'purchase') {
      head(itc, 1);
      if (voucher.rcm) rcmLiability = round2(rcmLiability + voucher.cgst + voucher.sgst + voucher.igst);
    } else if (voucher.type === 'debit_note') {
      head(itc, -1);
      documents += 1;
    }
    if (
      voucher.type === 'sales' &&
      (voucher.supplyType === 'export' || voucher.supplyType === 'sez')
    ) {
      zeroRatedTaxable = round2(zeroRatedTaxable + voucher.subtotal);
      zeroRatedDocuments += 1;
    }
  }

  const hsnLines = hsnSummary(dataset, from, to).rows.length;
  const netTax = round2(
    outward.cgst +
      outward.sgst +
      outward.igst +
      creditNotes.cgst +
      creditNotes.sgst +
      creditNotes.igst,
  );
  const itcTotal = round2(itc.cgst + itc.sgst + itc.igst);
  const netPayable = round2(Math.max(0, netTax - itcTotal) + rcmLiability);

  return {
    fyLabel: fiscalYearLabel(fyStartYear),
    from,
    to,
    outward,
    creditNotes,
    zeroRated: { taxable: zeroRatedTaxable, documents: zeroRatedDocuments },
    itc,
    netPayable,
    rcmLiability,
    carriedForward: round2(Math.max(0, itcTotal - netTax)),
    hsnLines,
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
  total: number;
}

export interface HsnSummary {
  rows: HsnRow[];
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}

export function hsnSummary(dataset: ErpDataset, from: ISODate, to: ISODate): HsnSummary {
  const rows = new Map<string, HsnRow>();
  let taxable = 0;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;

  for (const voucher of activeVouchers(dataset)) {
    if (voucher.type !== 'sales' && voucher.type !== 'credit_note') continue;
    if (voucher.date < from || voucher.date > to) continue;
    const sign = voucher.type === 'credit_note' ? -1 : 1;
    for (const line of voucher.lines) {
      const hsn = (line.hsn || '').trim() || 'Unmapped';
      const rate = Number(line.gstRate) || 0;
      const key = `${hsn}|${rate}`;
      const row =
        rows.get(key) ??
        {
          hsn,
          description: line.ledgerName,
          // P-158 — the portal wants the statutory code, not the word on the bill: a line
          // sold in "Kg" is reported as KG, and a firm that renamed its unit still reports
          // whatever its master says the code is.
          uqc: uqcFor(line.unit || 'Nos', dataset.units),
          quantity: 0,
          rate,
          taxable: 0,
          cgst: 0,
          sgst: 0,
          igst: 0,
          total: 0,
        };
      const lineTax = round2((line.taxable * rate) / 100);
      row.quantity = round2(row.quantity + sign * (Number(line.quantity) || 0));
      row.taxable = round2(row.taxable + sign * line.taxable);
      if (voucher.igst > 0 && !(voucher.cgst > 0 || voucher.sgst > 0)) {
        row.igst = round2(row.igst + sign * lineTax);
        igst = round2(igst + sign * lineTax);
      } else {
        row.cgst = round2(row.cgst + sign * (lineTax / 2));
        row.sgst = round2(row.sgst + sign * (lineTax / 2));
        cgst = round2(cgst + sign * (lineTax / 2));
        sgst = round2(sgst + sign * (lineTax / 2));
      }
      row.total = round2(row.cgst + row.sgst + row.igst);
      rows.set(key, row);
      taxable = round2(taxable + sign * line.taxable);
    }
  }

  return {
    rows: Array.from(rows.values()).sort((left, right) =>
      left.hsn.localeCompare(right.hsn),
    ),
    taxable,
    cgst,
    sgst,
    igst,
    total: round2(cgst + sgst + igst),
  };
}

export interface DocumentSeriesRow {
  kind: string;
  label: string;
  prefix: string;
  fromNumber: string;
  toNumber: string;
  count: number;
  netValue: number;
}

export function documentSummary(dataset: ErpDataset, from: ISODate, to: ISODate): DocumentSeriesRow[] {
  const outwardKinds = new Set(['sales', 'credit_note', 'delivery_challan']);
  const groups = new Map<string, Voucher[]>();
  for (const voucher of activeVouchers(dataset)) {
    if (voucher.date < from || voucher.date > to) continue;
    if (!outwardKinds.has(voucher.type)) continue;
    const bucket = groups.get(voucher.type) ?? [];
    bucket.push(voucher);
    groups.set(voucher.type, bucket);
  }

  return Array.from(groups.entries())
    .map(([kind, vouchers]) => {
      const numbers = vouchers
        .map((voucher) => voucher.number)
        .sort((left, right) => left.localeCompare(right));
      return {
        kind,
        label: VOUCHER_META[kind as keyof typeof VOUCHER_META].label,
        prefix: numbers[0]?.split('/')[0] ?? '',
        fromNumber: numbers[0] ?? '',
        toNumber: numbers[numbers.length - 1] ?? '',
        count: vouchers.length,
        netValue: round2(vouchers.reduce((sum, voucher) => sum + voucher.total, 0)),
      };
    })
    .sort((left, right) => left.kind.localeCompare(right.kind));
}

export function filingFor(dataset: ErpDataset, period: string): GstFiling {
  return dataset.gstFilings.find((entry) => entry.period === period) ?? { period };
}

export interface EWayBillDraft {
  number: string;
  generatedAt: string;
  validUntil: ISODate;
}

export function eWayBillNumber(voucher: Voucher): string {
  const digits = `${voucher.id}${voucher.number}${voucher.total}`.replace(/\D/g, '');
  const body = digits.padEnd(12, '7').slice(0, 12);
  const checksum = String(
    body.split('').reduce((sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 3 : 1), 0) % 10,
  );
  return `12${body}${checksum}`;
}

export function eWayValidUntil(voucher: Voucher): ISODate {
  const date = new Date(`${voucher.date}T00:00:00`);
  date.setDate(date.getDate() + 1);
  const year = date.getFullYear();
  const month = MONTH_PAD(date.getMonth() + 1);
  const day = MONTH_PAD(date.getDate());
  return `${year}-${month}-${day}` as ISODate;
}
