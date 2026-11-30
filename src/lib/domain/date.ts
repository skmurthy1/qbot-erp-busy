// Lifted from the prototype (D:/coder/src/lib/date.ts) — blueprint verdict: keep as-is.
import type { ISODate } from './types';

export function toISODate(date: Date): ISODate {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function todayLocal(): ISODate {
  return toISODate(new Date());
}

/** Query-string guard for the report screens: a URL is user-editable, so a date
 *  parameter that is not a real calendar day falls back instead of poisoning the
 *  period maths downstream (lexicographic date compares would silently mis-sort).
 *  Shape alone is not enough — 2026-13-45 is ten characters and two digits each. */
export function isoDateOr(value: string | undefined | null, fallback: ISODate): ISODate {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return fallback;
  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31) return fallback;
  const date = new Date(year, month - 1, day);
  // Rolls forward instead of matching → 2026-02-30 is not a day anyone can book.
  const real = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  return real ? (value as ISODate) : fallback;
}

export function parseISODate(iso: ISODate): Date {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function addDays(iso: ISODate, days: number): ISODate {
  const date = parseISODate(iso);
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

function utcMidnight(iso: ISODate): number {
  const [year, month, day] = iso.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

export function daysBetween(from: ISODate, to: ISODate): number {
  return Math.round((utcMidnight(to) - utcMidnight(from)) / 86_400_000);
}

export function startOfMonth(iso: ISODate): ISODate {
  const [year, month] = iso.split('-');
  return `${year}-${month}-01`;
}

export function monthBounds(iso: ISODate, offset = 0): { from: ISODate; to: ISODate } {
  const date = parseISODate(iso);
  const start = new Date(date.getFullYear(), date.getMonth() + offset, 1);
  const end = new Date(date.getFullYear(), date.getMonth() + offset + 1, 0);
  return { from: toISODate(start), to: toISODate(end) };
}

export function fyBounds(iso: ISODate): { from: ISODate; to: ISODate } {
  const [yearString, monthString] = iso.split('-');
  const year = Number(yearString);
  const month = Number(monthString);
  const startYear = month >= 4 ? year : year - 1;
  return { from: `${startYear}-04-01`, to: `${startYear + 1}-03-31` };
}

/** Screens show an em dash instead of crashing when a date was never recorded —
 *  an undone filing has no reopen date, a draft has no voucher date. */
const NO_DATE = '—';

function toValidDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? parseISODate(value) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(iso: ISODate | null | undefined): string {
  const date = toValidDate(iso);
  if (!date) return NO_DATE;
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatShortDate(iso: ISODate | null | undefined): string {
  const date = toValidDate(iso);
  if (!date) return NO_DATE;
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
  }).format(date);
}

/** ISO timestamp for created_at columns. */
export function nowISO(): string {
  return new Date().toISOString();
}

export function formatDateTime(value: string | Date | null | undefined): string {
  const date = value instanceof Date ? (Number.isNaN(value.getTime()) ? null : value) : toValidDate(value);
  if (!date) return NO_DATE;
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** "2026-27" style label — the same format Tally and the prototype use. */
export function financialYearLabel(iso: ISODate): string {
  const [yearString, monthString] = iso.split('-');
  const year = Number(yearString);
  const month = Number(monthString);
  if (month >= 4) {
    return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
  }
  return `${year - 1}-${String(year % 100).padStart(2, '0')}`;
}
