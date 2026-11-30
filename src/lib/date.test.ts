import { describe, expect, it } from 'vitest';
import { isCalendarDate } from './date';

/**
 * P-096 — the guard a projection's plan book depends on.
 *
 * `parseISODate` rolls an impossible date forward instead of rejecting it, which is right for
 * arithmetic and wrong for a date an operator typed. A cash plan anchored on 2026-02-30 would
 * silently become a March payment, and one anchored on 2026-13-05 would be a due day the
 * projection searches the whole horizon for. Both are the kind of forecast error that looks like
 * bad luck rather than bad input, so the store refuses them — which makes "is this a real day" a
 * load-bearing function worth naming outright.
 */
describe('isCalendarDate', () => {
  it('accepts ordinary days and the ends of months', () => {
    for (const value of ['2026-01-01', '2026-06-15', '2026-12-31', '2026-11-25']) {
      expect(isCalendarDate(value)).toBe(true);
    }
  });

  it('knows how long February is, in a leap year and out of one', () => {
    expect(isCalendarDate('2028-02-29')).toBe(true);
    expect(isCalendarDate('2026-02-29')).toBe(false);
    expect(isCalendarDate('2026-02-28')).toBe(true);
    // 1900 is a century year that is not a leap year; 2000 is.
    expect(isCalendarDate('1900-02-29')).toBe(false);
    expect(isCalendarDate('2000-02-29')).toBe(true);
  });

  it('refuses a month that does not exist and a day past the end of one that does', () => {
    expect(isCalendarDate('2026-13-05')).toBe(false);
    expect(isCalendarDate('2026-02-30')).toBe(false);
    expect(isCalendarDate('2026-04-31')).toBe(false);
    expect(isCalendarDate('2026-06-31')).toBe(false);
    expect(isCalendarDate('2026-05-00')).toBe(false);
  });

  it('refuses anything that is not shaped like a date at all, including an absent value', () => {
    for (const value of ['', 'December', '2026-1-5', '26-01-05', '2026/01/05', ' 2026-01-05', '2026-01-05T00:00']) {
      expect(isCalendarDate(value)).toBe(false);
    }
    expect(isCalendarDate(undefined)).toBe(false);
    expect(isCalendarDate(null as unknown as string)).toBe(false);
  });
});
