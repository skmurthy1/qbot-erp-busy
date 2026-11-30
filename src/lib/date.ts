import type { ISODate } from '@/types/admin';

export function toISODate(date: Date): ISODate {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function todayLocal(): ISODate {
  return toISODate(new Date());
}

export function parseISODate(iso: ISODate): Date {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Whether a string names a real day, not merely something shaped like one. A regex proves the
 * shape; only the calendar proves the day. `parseISODate` rolls an impossible date over into the
 * next month rather than rejecting it, so anything that stores a date somebody typed has to ask
 * this question first — otherwise "2026-02-30" is silently a March bill, and "2026-13-05" is a
 * due date the projection hunts for across the whole horizon and never finds.
 */
export function isCalendarDate(value: string | undefined): value is ISODate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1) return false;
  // Day 0 of the following month is the last day of this one, which is the whole leap-year rule
  // in one line and needs no table of month lengths.
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDays(iso: ISODate, days: number): ISODate {
  const date = parseISODate(iso);
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

export function addMonths(iso: ISODate, months: number): ISODate {
  const [year, month, day] = iso.split('-').map(Number);
  const target = new Date(year, month - 1 + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDay));
  return toISODate(target);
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
  return { from: `${startYear}-04-01`, to: iso };
}

export function formatDate(iso: ISODate): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(parseISODate(iso));
}

export function formatShortDate(iso: ISODate): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
  }).format(parseISODate(iso));
}

export function formatDateTime(value: string): string {
  const date = new Date(value);
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatTime(value: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

export function nowISO(): string {
  return new Date().toISOString();
}

export function financialYearLabel(iso: ISODate): string {
  const [yearString, monthString] = iso.split('-');
  const year = Number(yearString);
  const month = Number(monthString);
  if (month >= 4) {
    return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
  }
  return `${year - 1}-${String(year % 100).padStart(2, '0')}`;
}

export function relativeDaysLabel(days: number | null): string {
  if (days === null) return '—';
  if (days === 0) return 'Due today';
  if (days > 0) return `${days}d left`;
  return `${Math.abs(days)}d overdue`;
}
