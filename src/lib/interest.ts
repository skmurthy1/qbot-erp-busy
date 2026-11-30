import type { ISODate } from '@/types/admin';
import type { InterestScheme } from '@/types/erp';
import { daysBetween } from '@/lib/date';
import { round2 } from '@/lib/money';

/**
 * Interest engine, per blueprint §33.5. It is a pure calculation service with
 * four consumers (collections desk, payment desk, the compliance modules, and
 * the loan/partner ledgers), so the same numbers have to be reproducible on a
 * server later: no DOM, no localStorage, no `Date.now()` inside the maths.
 *
 * The engine states its inputs rather than hiding them, because a CA has to be
 * able to show a customer the arithmetic — every schedule row carries the days,
 * the rate that applied and the base it was applied to (§UI-605).
 */

export type DayCount = 'actual-365' | 'actual-366' | '30-360' | 'monthly-on-balance';
export type InterestBase =
  | 'bill-original'
  | 'reducing-balance'
  | 'invoice-plus-gst'
  | 'invoice-excluding-gst';
export type CompoundMode = 'simple' | 'monthly-rests' | 'quarterly';
export type StartRule = 'due-date' | 'invoice-date' | 'grace-period';
export type InterestGstTreatment =
  | 'exempt-financial-service'
  | 'taxable-at-principal-supply';

/** A rate that applies to an age band, e.g. 0-30 nil, 31-60 at 12%. */
export interface InterestSlab {
  fromDay: number;
  toDay: number | null;
  rate: number;
}

export interface InterestProfile {
  id: string;
  name: string;
  dayCount: DayCount;
  base: InterestBase;
  slabs: InterestSlab[];
  compound: CompoundMode;
  start: StartRule;
  graceDays?: number;
  /** Applied over the slab table when the contract sets a floor or a cap. */
  floorRate?: number;
  capRate?: number;
  /** §33.5: whether interest is billed as a financial service or follows the supply. */
  gstTreatment: InterestGstTreatment;
  /** Rounding of the charge: paisa at the end of each period (default) or of each day. */
  rounding?: 'monthly' | 'daily';
  schemeId?: string;
}

export interface InterestMovement {
  /** A receipt or allocation that resets the base inside the window. */
  on: ISODate;
  amount: number;
}

export interface InterestScheduleRow {
  period: string;
  from: ISODate;
  to: ISODate;
  days: number;
  opening: number;
  allocations: number;
  base: number;
  rate: number;
  charge: number;
  /** Unrounded charge — the truing in `roundToReconcile` works off this. */
  raw: number;
  /** Only non-zero when the profile compounds; §UI-605 shows it separately. */
  interestOnInterest: number;
  closing: number;
}

export interface InterestResult {
  profileId: string;
  partyName: string;
  from: ISODate;
  to: ISODate;
  rows: InterestScheduleRow[];
  principal: number;
  interest: number;
  interestOnInterest: number;
  total: number;
  /** How many times the applicable slab changed inside the window. */
  slabChanges: number;
  /** Set when the schedule was driven by a stored InterestScheme (P-014). */
  schemeId?: string;
  /** §SPEC-150: the arithmetic in words, so the schedule is auditable on screen. */
  formula?: string;
}

/**
 * Statutory anchors named in §33.5, kept as data so a screen can label the rate
 * it used. The s.50(3) base is flagged UNCONFIRMED in the blueprint (the
 * Finance Act 2025 rationalisation of the 24% base is not settled for
 * FY 2025-26), so it is configurable rather than hard-asserted.
 */
export const STATUTORY_RATES = {
  gstShortPayment: { rate: 18, label: 's.50(1) — 18% p.a. on cash tax after the due date' },
  gstWronglyAvailedItc: {
    rate: 24,
    label:
      's.50(3) — 24% p.a. on wrongly availed or utilised ITC (post-Finance Act 2025 base UNCONFIRMED, configurable per §28.5)',
  },
  tdsLateDeduction: { rate: 1, label: 's.201(1A) — 1% p.a. where deduction was not made' },
  tdsLateDeposit: { rate: 1.5, label: 's.201(1A) — 1.5% p.a. where tax was deducted but not deposited' },
} as const;

/** The default slab table quoted in §33.5. */
export const DEFAULT_SLABS: InterestSlab[] = [
  { fromDay: 0, toDay: 30, rate: 0 },
  { fromDay: 31, toDay: 60, rate: 12 },
  { fromDay: 61, toDay: 90, rate: 15 },
  { fromDay: 91, toDay: null, rate: 18 },
];

/** The profile a ledger-level InterestScheme (P-014) maps onto. */
export function profileFromScheme(scheme: InterestScheme): InterestProfile {
  return {
    id: scheme.id,
    name: scheme.name,
    dayCount: scheme.basis === 360 ? '30-360' : 'actual-365',
    base: 'invoice-plus-gst',
    slabs: [{ fromDay: scheme.minDueDays + 1, toDay: null, rate: scheme.rate }],
    // P-014 keeps the two dimensions separate: the scheme's mode decides whether
    // interest rests, its rounding decides when the paisa is taken off.
    compound: scheme.mode === 'compound' ? 'monthly-rests' : 'simple',
    rounding: scheme.rounding,
    start: 'due-date',
    gstTreatment: 'exempt-financial-service',
    schemeId: scheme.id,
  };
}

/** Denominator a daily accrual is rounded against, or null when there is none. */
function basisDays(profile: InterestProfile): number | null {
  if (profile.dayCount === 'actual-365') return 365;
  if (profile.dayCount === 'actual-366') return 366;
  if (profile.dayCount === '30-360') return 360;
  return null; // monthly-on-balance accrues per month, so it has no daily unit
}

/**
 * Day-count fraction for one period. Actual/366 and 30/360 are separate options
 * because Indian loan books use both and the difference is material.
 */
export function dayFraction(days: number, dayCount: DayCount, periodDays: number): number {
  switch (dayCount) {
    case 'actual-365':
      return days / 365;
    case 'actual-366':
      return days / 366;
    case '30-360':
      // 30/360 treats every month as thirty days, so a full calendar month
      // contributes 30/360 whatever its real length, and a part month is
      // capped at thirty.
      return (days >= periodDays ? 30 : Math.min(days, 30)) / 360;
    case 'monthly-on-balance':
      return 1 / 12;
  }
}

/** Rate that applies at a given age, honouring the optional floor and cap. */
export function rateAtAge(profile: InterestProfile, ageDays: number): number {
  const slab = profile.slabs.find(
    (row) => ageDays >= row.fromDay && (row.toDay === null || ageDays <= row.toDay),
  );
  // A scheme that only starts biting after a minimum age has no rate before it;
  // a gap in the middle of a table falls through to the last band.
  const first = profile.slabs[0];
  let rate = slab
    ? slab.rate
    : first && ageDays < first.fromDay
      ? 0
      : profile.slabs[profile.slabs.length - 1]?.rate ?? 0;
  if (typeof profile.floorRate === 'number') rate = Math.max(rate, profile.floorRate);
  if (typeof profile.capRate === 'number') rate = Math.min(rate, profile.capRate);
  return rate;
}

function periodLength(profile: InterestProfile): number {
  if (profile.compound === 'quarterly') return 3;
  if (profile.compound === 'monthly-rests') return 1;
  // Simple interest is still cut into months so a slab change mid-window shows
  // up as its own row instead of being averaged away.
  return 1;
}

function addCalendarMonths(iso: ISODate, months: number): ISODate {
  const [year, month, day] = iso.split('-').map(Number);
  const total = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(total / 12);
  const targetMonth = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const targetDay = Math.min(day, lastDay);
  return [
    String(targetYear).padStart(4, '0'),
    String(targetMonth).padStart(2, '0'),
    String(targetDay).padStart(2, '0'),
  ].join('-') as ISODate;
}

export interface InterestInput {
  profile: InterestProfile;
  partyName: string;
  /** Outstanding at `from`, on the base the profile says to charge. */
  principal: number;
  from: ISODate;
  to: ISODate;
  invoiceDate?: ISODate;
  dueDate?: ISODate;
  movements?: InterestMovement[];
  /** Nothing is charged below this age (§33.5 grace and minDueDays on a scheme). */
  minDueDays?: number;
}

/**
 * §UI-605 truing rule: round each period, then let the last period absorb the
 * drift so the column adds up to the headline figure exactly. A client who adds
 * the schedule up by hand gets the number the invoice quotes (SPEC-150 wants the
 * arithmetic visible), and the absorption is at most a few paise on the final
 * line rather than an unexplained difference across the whole table.
 */
export function roundToReconcile(values: number[], total: number): number[] {
  if (values.length === 0) return [];
  const rows = values.map((value) => round2(value));
  const headline = round2(total);
  const beforeLast = round2(rows.slice(0, -1).reduce((sum, value) => sum + value, 0));
  rows[rows.length - 1] = round2(headline - beforeLast);
  return rows;
}

/**
 * The §UI-605 schedule. One row per period; the last row absorbs the rounding
 * drift (`roundToReconcile`) so the charge column equals the headline exactly.
 */
export function computeInterestSchedule(input: InterestInput): InterestResult {
  const { profile } = input;
  const rows: InterestScheduleRow[] = [];
  const anchorSource =
    profile.start === 'invoice-date' ? input.invoiceDate : input.dueDate;
  const anchor = anchorSource ?? input.from;
  const grace = profile.start === 'grace-period' ? (profile.graceDays ?? 0) : 0;
  const compounds = profile.compound !== 'simple';

  let opening = round2(input.principal);
  let settled = 0;
  let cursor = input.from;
  let previousRate: number | null = null;
  let slabChanges = 0;

  const step = periodLength(profile);
  while (cursor < input.to) {
    const periodBoundary = addCalendarMonths(cursor, step);
    const to = periodBoundary > input.to ? input.to : periodBoundary;
    const days = Math.max(0, daysBetween(cursor, to));
    const periodDays = Math.max(1, daysBetween(cursor, periodBoundary));
    const allocations = round2(
      (input.movements ?? [])
        .filter((movement) => movement.on > cursor && movement.on <= to)
        .reduce((sum, movement) => sum + movement.amount, 0),
    );
    settled = round2(settled + allocations);

    const ageDays = Math.max(0, daysBetween(anchor, to) - grace);
    const rate = rateAtAge(profile, ageDays);
    if (previousRate !== null && rate !== previousRate) slabChanges += 1;
    previousRate = rate;

    const suppressed = typeof input.minDueDays === 'number' && ageDays < input.minDueDays;
    const base =
      profile.base === 'reducing-balance'
        ? Math.max(0, round2(opening - allocations))
        : profile.base === 'bill-original'
          ? round2(input.principal)
          : round2(opening);
    const simpleBase = Math.max(0, round2(input.principal - settled));
    const fraction = dayFraction(days, profile.dayCount, periodDays);
    // §33.5 rounding: a daily book rounds each day's accrual before adding it up,
    // which is a few paise a month away from rounding the whole period.
    const basis = basisDays(profile);
    const units = profile.dayCount === '30-360' ? Math.min(days, 30) : days;
    const perDay =
      profile.rounding === 'daily' && basis && units > 0
        ? units * round2((base * rate) / 100 / basis)
        : (base * rate) / 100 * fraction;
    const rawCharge = perDay;
    const simpleCharge = (simpleBase * rate) / 100 * fraction;
    const charge = suppressed ? 0 : round2(rawCharge);
    const interestOnInterest = suppressed ? 0 : round2(Math.max(0, rawCharge - simpleCharge));
    const closing = Math.max(
      0,
      round2(opening - allocations + (compounds ? charge : 0)),
    );

    rows.push({
      period: cursor.slice(0, 7),
      from: cursor,
      to,
      days,
      opening: round2(opening),
      allocations,
      base: round2(base),
      rate,
      charge,
      raw: suppressed ? 0 : rawCharge,
      interestOnInterest,
      closing,
    });

    opening = closing;
    cursor = to;
    if (to === input.to) break;
  }

  // §UI-605 / SPEC-150: the schedule has to foot to the headline figure a client
  // adds up themselves, so the last period absorbs the rounding drift. The
  // headline is the rounded total of the unrounded charges; the row shown last is
  // whatever is left once the earlier rounded rows are subtracted from it.
  const headline = round2(rows.reduce((sum, row) => sum + row.raw, 0));
  const charges = roundToReconcile(
    rows.map((row) => row.raw),
    headline,
  );
  rows.forEach((row, index) => {
    row.charge = charges[index];
    if (compounds) {
      row.closing = Math.max(0, round2(row.opening - row.allocations + row.charge));
    }
  });
  const interest = headline;
  const interestOnInterest = round2(
    rows.reduce((sum, row) => sum + row.interestOnInterest, 0),
  );

  return {
    profileId: profile.id,
    partyName: input.partyName,
    from: input.from,
    to: input.to,
    rows,
    principal: round2(input.principal),
    interest,
    interestOnInterest,
    total: round2(input.principal + interest),
    slabChanges,
  };
}

/** One-number convenience for callers that only need the charge. */
export function interestTotal(input: InterestInput): number {
  return computeInterestSchedule(input).interest;
}

/* ------------------------------------------------------------------ *
 * The scheme-facing API (§33.5 / P-084 · P-098 · P-190 · P-191).
 * ------------------------------------------------------------------ */

export interface InterestQuery {
  /** A stored InterestScheme (P-014) — the usual caller passes only this. */
  scheme?: InterestScheme;
  /** Or a hand-built profile when the module needs slab bands the scheme cannot express. */
  profile?: InterestProfile;
  partyName?: string;
  principal: number;
  from: ISODate;
  to: ISODate;
  invoiceDate?: ISODate;
  dueDate?: ISODate;
  movements?: InterestMovement[];
  minDueDays?: number;
  /** Override the slab table (§33.5 default bands on a flat-rate scheme). */
  slabs?: InterestSlab[];
  base?: InterestBase;
  compound?: CompoundMode;
  rounding?: 'monthly' | 'daily';
}

function resolveProfile(query: InterestQuery): InterestProfile {
  const profile = query.profile ?? (query.scheme ? profileFromScheme(query.scheme) : undefined);
  if (!profile) throw new Error('computeInterest needs either a scheme or a profile');
  return {
    ...profile,
    base: query.base ?? profile.base,
    compound: query.compound ?? profile.compound,
    rounding: query.rounding ?? profile.rounding,
    slabs: query.slabs ?? profile.slabs,
  };
}

/**
 * Interest on a principal between two dates: simple or compound, on a 365 or 360
 * basis, rounded monthly or daily (§33.5). Everything the answer depends on is an
 * argument, so the same call on a server reproduces the figure on screen.
 */
export function computeInterest(query: InterestQuery): InterestResult {
  const profile = resolveProfile(query);
  const result = computeInterestSchedule({
    profile,
    partyName: query.partyName ?? '—',
    principal: query.principal,
    from: query.from,
    to: query.to,
    invoiceDate: query.invoiceDate,
    dueDate: query.dueDate,
    movements: query.movements,
    minDueDays: query.minDueDays ?? query.scheme?.minDueDays,
  });
  const days = result.rows.reduce((sum, row) => sum + row.days, 0);
  return {
    ...result,
    schemeId: query.scheme?.id ?? profile.schemeId,
    formula:
      `${profile.compound === 'simple' ? 'Simple' : profile.compound === 'quarterly' ? 'Quarterly rests' : 'Monthly rests'} · ` +
      `₹${round2(query.principal)} × ${profile.slabs.map((slab) => `${slab.rate}%`).join(' / ')} p.a. · ` +
      `${days} days · ${profile.dayCount === '30-360' ? '30/360' : `Actual/${profile.dayCount === 'actual-366' ? '366' : '365'}`}` +
      ` · rounded ${profile.rounding === 'daily' ? 'daily' : 'monthly'}`,
  };
}

/** The §UI-605 schedule table on its own: period, opening, days, rate, charge, closing. */
export function slabSchedule(query: InterestQuery): InterestScheduleRow[] {
  return computeInterest(query).rows;
}

/** A bill-shaped row, so this module stays independent of `bills.ts` (P-089). */
export interface InterestBillRow {
  id: string;
  number: string;
  partyName: string;
  date: ISODate;
  dueDate: ISODate;
  direction: 'receivable' | 'payable';
  outstanding: number;
  ageDays: number;
}

export interface InterestOnBill {
  billId: string;
  number: string;
  partyName: string;
  from: ISODate;
  to: ISODate;
  days: number;
  principal: number;
  rate: number;
  interest: number;
  rows: InterestScheduleRow[];
}

/**
 * Interest on overdue bills (P-098 / P-191): one schedule per bill from its own
 * due date to `asOf`, filtered by the scheme's side and minimum age, then summed.
 * This is what the collection desk books as a journal.
 */
export function interestOnBills(
  rows: InterestBillRow[],
  scheme: InterestScheme,
  asOf: ISODate,
  options: { partyName?: string; limit?: number } = {},
): { bills: InterestOnBill[]; total: number; count: number } {
  const profile = profileFromScheme(scheme);
  const wanted = rows.filter((row) => {
    if (scheme.appliesTo !== 'both' && row.direction !== scheme.appliesTo) return false;
    if (options.partyName && row.partyName !== options.partyName) return false;
    if (row.outstanding <= 0) return false;
    return row.ageDays > scheme.minDueDays;
  });
  const bills: InterestOnBill[] = [];
  for (const row of wanted) {
    const result = computeInterestSchedule({
      profile,
      partyName: row.partyName,
      principal: row.outstanding,
      from: row.dueDate,
      to: asOf,
      invoiceDate: row.date,
      dueDate: row.dueDate,
    });
    const days = Math.max(0, daysBetween(row.dueDate, asOf));
    bills.push({
      billId: row.id,
      number: row.number,
      partyName: row.partyName,
      from: row.dueDate,
      to: asOf,
      days,
      principal: round2(row.outstanding),
      rate: scheme.rate,
      interest: result.interest,
      rows: result.rows,
    });
  }
  const sorted = bills.sort((a, b) => b.interest - a.interest || a.number.localeCompare(b.number));
  const limited = typeof options.limit === 'number' ? sorted.slice(0, options.limit) : sorted;
  return {
    bills: limited,
    total: round2(limited.reduce((sum, bill) => sum + bill.interest, 0)),
    count: limited.length,
  };
}

/**
 * §33.5 statutory helpers — GST and TDS interest are the same maths with a
 * named rate, so they live here rather than being re-derived per module.
 */
export function statutoryInterest(
  kind: keyof typeof STATUTORY_RATES,
  amount: number,
  from: ISODate,
  to: ISODate,
): { rate: number; days: number; interest: number } {
  const rate = STATUTORY_RATES[kind].rate;
  const days = Math.max(0, daysBetween(from, to));
  return { rate, days, interest: round2((amount * rate) / 100 * (days / 365)) };
}
