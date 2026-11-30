import { describe, expect, it } from 'vitest';
import type { InterestScheme } from '@/types/erp';
import type { ISODate } from '@/types/admin';
import {
  DEFAULT_SLABS,
  STATUTORY_RATES,
  computeInterest,
  computeInterestSchedule,
  dayFraction,
  interestOnBills,
  interestTotal,
  profileFromScheme,
  rateAtAge,
  roundToReconcile,
  slabSchedule,
  statutoryInterest,
  type InterestBillRow,
  type InterestProfile,
} from './interest';

function profile(patch: Partial<InterestProfile> = {}): InterestProfile {
  return {
    id: 'ip-1',
    name: 'Test profile',
    dayCount: 'actual-365',
    base: 'invoice-plus-gst',
    slabs: [{ fromDay: 0, toDay: null, rate: 18 }],
    compound: 'simple',
    start: 'due-date',
    gstTreatment: 'exempt-financial-service',
    ...patch,
  };
}

describe('day count and slab lookup — §33.5', () => {
  it('supports the four day-count conventions', () => {
    expect(dayFraction(31, 'actual-365', 31)).toBeCloseTo(31 / 365, 10);
    expect(dayFraction(31, 'actual-366', 31)).toBeCloseTo(31 / 366, 10);
    // A full calendar month is thirty days on a 30/360 book.
    expect(dayFraction(31, '30-360', 31)).toBeCloseTo(30 / 360, 10);
    // …and a part month counts its own days, capped at thirty.
    expect(dayFraction(12, '30-360', 31)).toBeCloseTo(12 / 360, 10);
    expect(dayFraction(28, '30-360', 28)).toBeCloseTo(30 / 360, 10);
    expect(dayFraction(19, 'monthly-on-balance', 30)).toBeCloseTo(1 / 12, 10);
  });

  it('walks the default 0/30/60/90 slab table without gaps', () => {
    const p = profile({ slabs: DEFAULT_SLABS });
    const edges: [number, number][] = [
      [0, 0],
      [30, 0],
      [31, 12],
      [60, 12],
      [61, 15],
      [90, 15],
      [91, 18],
      [400, 18],
    ];
    for (const [age, rate] of edges) expect(rateAtAge(p, age)).toBe(rate);
  });

  it('applies the contractual floor and cap over the slab table', () => {
    const floored = profile({ slabs: DEFAULT_SLABS, floorRate: 10 });
    const capped = profile({ slabs: DEFAULT_SLABS, capRate: 14 });
    expect(rateAtAge(floored, 5)).toBe(10);
    expect(rateAtAge(floored, 200)).toBe(18);
    expect(rateAtAge(capped, 200)).toBe(14);
  });
});

describe('simple interest', () => {
  it('charges 18% on 1,00,000 for 31 days as ₹1,528.77', () => {
    const result = computeInterestSchedule({
      profile: profile(),
      partyName: 'Alpha Traders',
      principal: 100000,
      from: '2026-01-01' as ISODate,
      to: '2026-02-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      days: 31,
      base: 100000,
      rate: 18,
      charge: 1528.77,
      interestOnInterest: 0,
      closing: 100000,
    });
    expect(result.interest).toBe(1528.77);
    expect(result.interestOnInterest).toBe(0);
    expect(result.total).toBe(101528.77);
  });

  it('never capitalises under simple interest even across months', () => {
    const result = computeInterestSchedule({
      profile: profile(),
      partyName: 'Alpha Traders',
      principal: 100000,
      from: '2026-01-01' as ISODate,
      to: '2026-04-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    });
    expect(result.rows.map((row) => [row.days, row.base])).toEqual([
      [31, 100000],
      [28, 100000],
      [31, 100000],
    ]);
    // 90 days at 18% on a rupee-lakh.
    expect(result.interest).toBe(4438.36);
    expect(result.rows.every((row) => row.interestOnInterest === 0)).toBe(true);
  });

  it('starts from the due date, and can start from the invoice date instead', () => {
    const args = {
      partyName: 'Alpha',
      principal: 100000,
      from: '2026-02-01' as ISODate,
      to: '2026-03-01' as ISODate,
      invoiceDate: '2025-12-15' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    };
    const fromDue = computeInterestSchedule({ profile: profile(), ...args });
    const fromInvoice = computeInterestSchedule({
      profile: profile({ start: 'invoice-date' }),
      ...args,
    });
    // The window is the same 28 days either way; only the age that picks the
    // slab moves, and with it the money.
    expect(fromDue.rows[0].days).toBe(28);
    expect(fromInvoice.rows[0].days).toBe(28);
    const stepped = profile({ slabs: DEFAULT_SLABS });
    expect(rateAtAge(stepped, 28)).toBe(0);
    expect(rateAtAge(stepped, 59)).toBe(12);
    const steppedDue = computeInterestSchedule({ profile: stepped, ...args });
    expect(steppedDue.rows[0]).toMatchObject({ rate: 12, charge: 920.55 });
    const steppedInvoice = computeInterestSchedule({
      profile: { ...stepped, start: 'invoice-date' },
      ...args,
    });
    // 76 days of age from the invoice date lands in the 61-90 band at 15%.
    expect(steppedInvoice.rows[0]).toMatchObject({ rate: 15, charge: 1150.68 });
  });
});

describe('compound interest', () => {
  it('adds monthly rests and shows the interest-on-interest separately', () => {
    const result = computeInterestSchedule({
      profile: profile({ compound: 'monthly-rests' }),
      partyName: 'Alpha Traders',
      principal: 100000,
      from: '2026-01-01' as ISODate,
      to: '2026-03-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    });
    expect(result.rows.map((row) => [row.period, row.opening, row.charge])).toEqual([
      ['2026-01', 100000, 1528.77],
      ['2026-02', 101528.77, 1401.93],
    ]);
    expect(result.rows[0].interestOnInterest).toBe(0);
    expect(result.rows[1].interestOnInterest).toBe(21.11);
    expect(result.interest).toBe(2930.7);
    expect(result.interestOnInterest).toBe(21.11);
    expect(result.total).toBe(102930.7);
  });

  it('rests quarterly rather than monthly', () => {
    const result = computeInterestSchedule({
      profile: profile({ compound: 'quarterly' }),
      partyName: 'Alpha Traders',
      principal: 100000,
      from: '2026-01-01' as ISODate,
      to: '2026-07-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    });
    // Two three-month periods, and the second opens with the first quarter's
    // interest inside the base.
    expect(result.rows.map((row) => row.opening)).toEqual([100000, 104438.36]);
    expect(result.rows.map((row) => row.base)).toEqual([100000, 104438.36]);
    expect(result.rows[1].charge).toBe(4686.85);
    expect(result.rows[1].interestOnInterest).toBe(199.18);
  });

  it('totals to the sum of the rows exactly, with no drift left over', () => {
    const result = computeInterestSchedule({
      profile: profile({ compound: 'monthly-rests', slabs: DEFAULT_SLABS }),
      partyName: 'Alpha Traders',
      principal: 33333.33,
      from: '2026-01-01' as ISODate,
      to: '2026-06-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    });
    const summed = result.rows.reduce((sum, row) => sum + row.charge, 0);
    expect(result.interest).toBe(Math.round(summed * 100) / 100);
    expect(result.total).toBe(Math.round((result.principal + result.interest) * 100) / 100);
  });
});

describe('payments inside the window', () => {
  const args = {
    partyName: 'Alpha Traders',
    principal: 100000,
    from: '2026-01-01' as ISODate,
    to: '2026-04-01' as ISODate,
    dueDate: '2026-01-01' as ISODate,
    movements: [{ on: '2026-02-15' as ISODate, amount: 50000 }],
  };

  it('reduces the base immediately on a reducing-balance profile', () => {
    const result = computeInterestSchedule({ profile: profile({ base: 'reducing-balance' }), ...args });
    expect(result.rows.map((row) => [row.period, row.base])).toEqual([
      ['2026-01', 100000],
      ['2026-02', 50000],
      ['2026-03', 50000],
    ]);
    // February is charged on the ₹50,000 still outstanding at month end.
    expect(result.rows[1].allocations).toBe(50000);
    expect(result.rows[1].charge).toBe(690.41);
    expect(result.rows[2].charge).toBe(764.38);
    expect(result.interest).toBe(2983.56);
  });

  it('keeps charging the original bill value on a bill-original profile', () => {
    const result = computeInterestSchedule({ profile: profile({ base: 'bill-original' }), ...args });
    expect(result.rows.map((row) => row.base)).toEqual([100000, 100000, 100000]);
    expect(result.rows.map((row) => row.closing)).toEqual([100000, 50000, 50000]);
    expect(result.rows.map((row) => row.charge)).toEqual([1528.77, 1380.82, 1528.77]);
  });

  it('interestTotal is the same figure the schedule reports', () => {
    expect(interestTotal({ profile: profile({ base: 'reducing-balance' }), ...args })).toBe(2983.56);
  });
});

describe('grace and minimum-days suppression', () => {
  it('ignores the grace window when picking the slab', () => {
    const result = computeInterestSchedule({
      profile: profile({ start: 'grace-period', graceDays: 45, slabs: DEFAULT_SLABS }),
      partyName: 'Alpha',
      principal: 100000,
      from: '2026-01-01' as ISODate,
      to: '2026-03-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    });
    // 59 days of age less the 45-day grace is 14 days — still in the nil band.
    expect(result.rows.map((row) => row.rate)).toEqual([0, 0]);
    expect(result.interest).toBe(0);
  });

  it('drops the charge entirely below a scheme minimum', () => {
    const result = computeInterestSchedule({
      profile: profile(),
      partyName: 'Alpha',
      principal: 100000,
      from: '2026-01-01' as ISODate,
      to: '2026-02-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
      minDueDays: 60,
    });
    expect(result.rows[0]).toMatchObject({ rate: 18, charge: 0, interestOnInterest: 0 });
  });
});

describe('ledger-level schemes and statutory anchors', () => {
  const scheme: InterestScheme = {
    id: 'is-1',
    name: 'Party terms 12% monthly',
    mode: 'compound',
    rate: 12,
    basis: 360,
    rounding: 'monthly',
    appliesTo: 'receivable',
    minDueDays: 15,
  };

  it('maps an InterestScheme onto a full profile', () => {
    const mapped = profileFromScheme(scheme);
    expect(mapped).toMatchObject({
      id: 'is-1',
      schemeId: 'is-1',
      dayCount: '30-360',
      compound: 'monthly-rests',
      start: 'due-date',
    });
    // The scheme rate only bites after its own minimum-days window.
    expect(mapped.slabs).toEqual([{ fromDay: 16, toDay: null, rate: 12 }]);
    expect(rateAtAge(mapped, 15)).toBe(0);
    expect(rateAtAge(mapped, 16)).toBe(12);
  });

  it('charges a 30/360 scheme on the ₹30-day month convention', () => {
    const result = computeInterestSchedule({
      profile: profileFromScheme(scheme),
      partyName: 'Alpha',
      principal: 100000,
      from: '2026-01-01' as ISODate,
      to: '2026-02-01' as ISODate,
      dueDate: '2025-11-01' as ISODate,
    });
    expect(result.rows[0]).toMatchObject({ days: 31, rate: 12 });
    // 100000 × 12% × 30/360 = 1000.
    expect(result.rows[0].charge).toBe(1000);
  });

  it('exposes the four statutory rates named in §33.5', () => {
    expect(STATUTORY_RATES.gstShortPayment.rate).toBe(18);
    expect(STATUTORY_RATES.gstWronglyAvailedItc.rate).toBe(24);
    expect(STATUTORY_RATES.tdsLateDeduction.rate).toBe(1);
    expect(STATUTORY_RATES.tdsLateDeposit.rate).toBe(1.5);
  });

  it('flags the s.50(3) base as unconfirmed instead of asserting it', () => {
    expect(STATUTORY_RATES.gstWronglyAvailedItc.label).toContain('UNCONFIRMED');
  });

  it('computes statutory interest on actual/365', () => {
    const shortPayment = statutoryInterest('gstShortPayment', 100000, '2026-07-01', '2026-08-01');
    expect(shortPayment).toEqual({ rate: 18, days: 31, interest: 1528.77 });
    const lateDeposit = statutoryInterest('tdsLateDeposit', 40000, '2026-06-07', '2026-07-07');
    expect(lateDeposit).toEqual({ rate: 1.5, days: 30, interest: 49.32 });
  });
});

describe('computeInterest — §33.5 simple against compound', () => {
  // Hand example, stated so the numbers can be checked with a calculator:
  // ₹1,00,000 at 18% p.a. from 2026-01-01 to 2026-04-01 (31 + 28 + 31 = 90 days).
  //   Simple   : 100000 × 18% × 90/365                     = 4438.36
  //   Monthly  : Jan 100000 × 18% × 31/365      = 1528.77
  //              Feb 101528.77 × 18% × 28/365  = 1401.93
  //              Mar 102930.70 × 18% × 31/365  = 1573.57
  //              total                          = 4504.27  (interest-on-interest 65.91)
  const window = {
    partyName: 'Alpha Traders',
    principal: 100000,
    from: '2026-01-01' as ISODate,
    to: '2026-04-01' as ISODate,
    dueDate: '2026-01-01' as ISODate,
  };

  it('spells the arithmetic out so the schedule is auditable (SPEC-150)', () => {
    const simple = computeInterest({ profile: profile(), ...window });
    expect(simple.interest).toBe(4438.36);
    expect(simple.total).toBe(104438.36);
    expect(simple.interestOnInterest).toBe(0);
    expect(simple.formula).toContain('Simple');
    expect(simple.formula).toContain('Actual/365');
    expect(simple.formula).toContain('90 days');

    const compound = computeInterest({ profile: profile({ compound: 'monthly-rests' }), ...window });
    expect(compound.rows.map((row) => [row.period, row.opening, row.days, row.rate, row.charge, row.closing])).toEqual([
      ['2026-01', 100000, 31, 18, 1528.77, 101528.77],
      ['2026-02', 101528.77, 28, 18, 1401.93, 102930.7],
      ['2026-03', 102930.7, 31, 18, 1573.57, 104504.27],
    ]);
    expect(compound.interest).toBe(4504.27);
    expect(compound.interestOnInterest).toBe(65.91);
    // The difference between the two methods IS the interest-on-interest column.
    expect(round2ish(compound.interest - simple.interest)).toBe(compound.interestOnInterest);
    expect(compound.formula).toContain('Monthly rests');
  });

  it('switches the day-count basis: 30/360 charges a flat thirty-day month', () => {
    const args = { profile: profile(), ...window, to: '2026-02-01' as ISODate };
    const actual365 = computeInterest(args);
    const thirty360 = computeInterest({ ...args, profile: profile({ dayCount: '30-360' }) });
    // January is 31 days: 100000 × 18% × 31/365 = 1528.77 versus 100000 × 18% × 30/360 = 1500.00.
    expect(actual365.rows[0].charge).toBe(1528.77);
    expect(thirty360.rows[0].charge).toBe(1500);
    expect(thirty360.formula).toContain('30/360');
    // A scheme with basis 360 arrives at the same figure through profileFromScheme.
    const fromScheme = computeInterest({
      scheme: {
        id: 'is-360',
        name: '360-day book',
        mode: 'simple',
        rate: 18,
        basis: 360,
        rounding: 'monthly',
        appliesTo: 'receivable',
        minDueDays: 0,
      },
      ...window,
      to: '2026-02-01' as ISODate,
    });
    expect(fromScheme.rows[0].charge).toBe(1500);
    expect(fromScheme.schemeId).toBe('is-360');
  });

  it('rounds each day instead of each month when the scheme says so', () => {
    const args = { profile: profile(), ...window, to: '2026-02-01' as ISODate };
    const monthly = computeInterest(args);
    const daily = computeInterest({ ...args, profile: profile({ rounding: 'daily' }) });
    // Monthly: 100000 × 18% × 31/365 = 1528.767123… → 1528.77.
    // Daily:   100000 × 18% ÷ 365 = 49.315068… → 49.32 per day × 31 = 1528.92.
    expect(monthly.rows[0].charge).toBe(1528.77);
    expect(daily.rows[0].charge).toBe(1528.92);
    expect(daily.formula).toContain('rounded daily');
    // The override works on a scheme-driven call too.
    expect(computeInterest({ ...args, rounding: 'daily' }).rows[0].charge).toBe(1528.92);
  });

  it('needs either a scheme or a profile', () => {
    expect(() => computeInterest({ principal: 1000, from: '2026-01-01', to: '2026-02-01' } as never)).toThrow(
      /scheme or a profile/,
    );
  });
});

describe('roundToReconcile — §UI-605 the last period absorbs the drift', () => {
  const round = round2ish;

  it('pushes the difference onto the final row', () => {
    // 1.234 × 3 = 3.702 headline; three rounded rows would add to 3.69.
    expect(roundToReconcile([1.234, 1.234, 1.234], 3.702)).toEqual([1.23, 1.23, 1.24]);
    expect(roundToReconcile([10, 20, 30.004], 60.004)).toEqual([10, 20, 30]);
    expect(roundToReconcile([], 100)).toEqual([]);
    expect(roundToReconcile([7.777], 7.777)).toEqual([7.78]);
  });

  it('keeps the printed schedule footing to the headline figure', () => {
    // ₹2,000 at 18% simple over Jan–Mar 2026: the raw month charges are
    // 30.575342 / 27.621918 / 30.575342, i.e. 30.58 + 27.62 + 30.58 = 88.78,
    // while the headline is round2(88.772584) = 88.77. The last month gives up
    // the paisa so the column adds up.
    const result = computeInterest({
      profile: profile(),
      partyName: 'Alpha Traders',
      principal: 2000,
      from: '2026-01-01' as ISODate,
      to: '2026-04-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    });
    expect(result.rows.map((row) => row.charge)).toEqual([30.58, 27.62, 30.57]);
    expect(round(result.rows.reduce((sum, row) => sum + row.charge, 0))).toBe(result.interest);
    expect(result.interest).toBe(88.77);
    expect(result.total).toBe(2088.77);
  });
});

describe('slabSchedule — §UI-605 columns', () => {
  it('returns one row per period with the inputs that produced the charge', () => {
    const rows = slabSchedule({
      profile: profile({ slabs: DEFAULT_SLABS, compound: 'monthly-rests' }),
      partyName: 'Alpha Traders',
      principal: 100000,
      from: '2026-01-01' as ISODate,
      to: '2026-05-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    });
    expect(rows.map((row) => Object.keys(row))).toEqual(
      rows.map(() => [
        'period',
        'from',
        'to',
        'days',
        'opening',
        'allocations',
        'base',
        'rate',
        'charge',
        'raw',
        'interestOnInterest',
        'closing',
      ]),
    );
    // The month-end age drives the slab: 31 and 59 days sit in the 12% band,
    // 90 days in 15%, and past 91 days the 18% band applies.
    expect(rows.map((row) => [row.period, row.days, row.rate])).toEqual([
      ['2026-01', 31, 12],
      ['2026-02', 28, 12],
      ['2026-03', 31, 15],
      ['2026-04', 30, 18],
    ]);
    expect(rows[0].base).toBe(100000);
    // Every row keeps its unrounded charge alongside the rounded one, which is
    // what makes the last-period absorption visible rather than magical.
    expect(rows.slice(0, -1).every((row) => row.charge === round2ish(row.raw))).toBe(true);
    const headline = computeInterest({
      profile: profile({ slabs: DEFAULT_SLABS, compound: 'monthly-rests' }),
      partyName: 'Alpha Traders',
      principal: 100000,
      from: '2026-01-01' as ISODate,
      to: '2026-05-01' as ISODate,
      dueDate: '2026-01-01' as ISODate,
    });
    expect(round2ish(rows.reduce((sum, row) => sum + row.charge, 0))).toBe(headline.interest);
    // The schedule's opening/closing chain is continuous.
    for (let index = 1; index < rows.length; index += 1) {
      expect(rows[index].opening).toBe(rows[index - 1].closing);
    }
  });
});

describe('interestOnBills — §33.5 P-098 / P-191', () => {
  const scheme: InterestScheme = {
    id: 'is-coll',
    name: 'Collections 18%',
    mode: 'simple',
    rate: 18,
    basis: 365,
    rounding: 'monthly',
    appliesTo: 'receivable',
    minDueDays: 30,
  };
  const AS_OF = '2026-04-01' as ISODate;
  const bill = (patch: Partial<InterestBillRow> & { id: string }): InterestBillRow => ({
    id: patch.id,
    number: patch.number ?? `B/${patch.id}`,
    partyName: patch.partyName ?? 'Alpha Traders',
    date: (patch.date ?? '2026-01-01') as ISODate,
    dueDate: (patch.dueDate ?? '2026-01-01') as ISODate,
    direction: patch.direction ?? 'receivable',
    outstanding: patch.outstanding ?? 0,
    ageDays: patch.ageDays ?? 0,
  });
  const rows: InterestBillRow[] = [
    bill({ id: 'b1', number: 'S/1', dueDate: '2026-01-01', outstanding: 100000, ageDays: 90 }),
    bill({ id: 'b2', number: 'S/2', date: '2026-02-01', dueDate: '2026-03-01', outstanding: 50000, ageDays: 31 }),
    bill({ id: 'b3', number: 'S/3', dueDate: '2026-03-25', outstanding: 20000, ageDays: 7 }),
    bill({ id: 'p1', number: 'P/1', dueDate: '2026-01-01', outstanding: 80000, ageDays: 90, direction: 'payable' }),
    bill({ id: 'z1', number: 'Z/1', dueDate: '2026-01-01', outstanding: 0, ageDays: 90 }),
  ];

  it('charges from the due date of each bill and skips what the scheme excludes', () => {
    const result = interestOnBills(rows, scheme, AS_OF);
    // b3 is inside the minimum-age window, p1 is a payable, z1 is settled.
    expect(result.bills.map((row) => row.number)).toEqual(['S/1', 'S/2']);
    expect(result.count).toBe(2);
    const s1 = result.bills[0];
    expect(s1).toMatchObject({ from: '2026-01-01', to: AS_OF, days: 90, principal: 100000, rate: 18 });
    expect(s1.interest).toBe(4438.36);
    // 50000 × 18% × 31/365 for the March bill.
    expect(result.bills[1].interest).toBe(764.38);
    expect(result.total).toBe(5202.74);
  });

  it('scopes to one party and caps the list the desk books', () => {
    const withBeta = [
      ...rows,
      bill({ id: 'c1', number: 'T/1', partyName: 'Beta Stores', dueDate: '2026-01-01', outstanding: 10000, ageDays: 90 }),
    ];
    expect(interestOnBills(withBeta, scheme, AS_OF, { partyName: 'Beta Stores' }).bills.map((row) => row.number)).toEqual([
      'T/1',
    ]);
    // 10000 × 18% × 90/365, and the biggest exposure sorts first when the list is limited.
    const limited = interestOnBills(withBeta, scheme, AS_OF, { limit: 2 });
    expect(limited.bills.map((row) => row.number)).toEqual(['S/1', 'S/2']);
    expect(limited.total).toBe(5202.74);
    const one = interestOnBills(withBeta, scheme, AS_OF, { limit: 1 });
    expect(one.bills.map((row) => row.number)).toEqual(['S/1']);
    expect(one.count).toBe(1);
  });
});

function round2ish(value: number): number {
  return Math.round(value * 100) / 100;
}
