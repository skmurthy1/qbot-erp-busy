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
