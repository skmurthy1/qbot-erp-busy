import type { ISODate } from '@/types/admin';
import type { Voucher } from '@/types/erp';
import { addDays, addMonths, daysBetween, financialYearLabel } from './date';
import { round2 } from './money';

/**
 * Compliance calendar, late-fee / interest engines, and the notice register
 * (parity P-133, P-145, P-146).
 *
 * Sources in "D:/coder/ERP TALLY NEW COMMAND/blueprint-v2.txt":
 * - §28.4 calendar-as-data column contract ......... lines 2790-2805
 * - §28.5 late-fee and interest table .............. lines 2807-2817
 * - §28.6 statutory clocks .......................... lines 2819-2836
 * - §28.2 filing state machine (owner/evidence) ... lines 2770-2788
 * - Appendix E.1 / E.2 FY 2026-27 instances ......... lines 4440-4485
 * - §27.6 notice forms DRC-01 / DRC-03 / ASMT-10 / REG-31 (see §27.6, §45.2)
 */

/* ------------------------------------------------------------------ *
 * §28.5 Late fee                                                      *
 * ------------------------------------------------------------------ */

/**
 * §28.5 line 2810: "the slab test uses the relevant FY's turnover".
 * Slabs are data so a notification can move them (§24.2 line 2449).
 */
export const TURNOVER_SLABS: { max: number | null; cap: number; label: string; source: string }[] = [
  { max: 15_000_000, cap: 2_000, label: '≤ ₹1.5 Cr', source: '§28.5 line 2810' },
  { max: 50_000_000, cap: 5_000, label: '₹1.5–5 Cr', source: '§28.5 line 2810' },
  { max: null, cap: 10_000, label: '> ₹5 Cr', source: '§28.5 line 2810' },
];

export const LATE_FEE_CAP_DISAGREEMENT =
  'The ₹2,000 / ₹5,000 / ₹10,000 slabs are the amended-Act figures; the document itself puts the statutory text of the CGST Act at ₹5,000 and calls the amendment "verify-against-notification" (§45.1). Treat the slabs as UNCONFIRMED and show the formula with its inputs (SPEC-150).';

export type LateFeeFamily =
  | 'gstr1_nonnil'
  | 'gstr1_nil'
  | 'gstr3b'
  | 'gstr3b_nil'
  | 'gstr4'
  | 'gstr6'
  | 'gstr7'
  | 'gstr8_mr1'
  | 'gstr9'
  | 'tds_statement'
  | 'cmp08';

export interface LateFeeRule {
  family: LateFeeFamily;
  form: string;
  perDay: number;
  perActSplit: { cgst: number; sgst: number } | null;
  cap: number | null;
  capBasis: string;
  note: string;
}

/** §28.5 rows verbatim; the two `null` caps are the ones the doc does not cap. */
export const LATE_FEE_RULES: Record<LateFeeFamily, LateFeeRule> = {
  gstr1_nonnil: {
    family: 'gstr1_nonnil',
    form: 'GSTR-1 (non-nil)',
    perDay: 50,
    perActSplit: { cgst: 25, sgst: 25 },
    cap: null,
    capBasis: 'turnover slab — see lateFeeFor(); ₹2,000 / ₹5,000 / ₹10,000 per §28.5 line 2810',
    note: 'cap applies per Act (CGST and SGST separately), §28.5 line 2810',
  },
  gstr1_nil: {
    family: 'gstr1_nil',
    form: 'GSTR-1 (nil)',
    perDay: 20,
    perActSplit: { cgst: 10, sgst: 10 },
    cap: 500,
    capBasis: '₹500 flat, §28.5 line 2811',
    note: 'interest: none where genuinely nil; "a nil return that should not have been nil is a different problem — flagged separately" (§28.5 line 2811)',
  },
  gstr3b: {
    family: 'gstr3b',
    form: 'GSTR-3B',
    perDay: 50,
    perActSplit: { cgst: 25, sgst: 25 },
    cap: null,
    capBasis: 'same turnover caps as GSTR-1, §28.5 line 2812',
    note: '24% s.50(3) runs per voucher-level ITC misuse, computed from the disposition table (§29), not from the return total (§28.5 line 2812)',
  },
  gstr3b_nil: {
    family: 'gstr3b_nil',
    form: 'GSTR-3B (nil-rate regime)',
    perDay: 20,
    perActSplit: { cgst: 10, sgst: 10 },
    cap: 500,
    capBasis: '"in some regimes a nil-rate of ₹20/day", §28.5 line 2812',
    note: 'which regime applies is UNCONFIRMED in the blueprint — selectable, not assumed',
  },
  gstr4: { family: 'gstr4', form: 'GSTR-4', perDay: 20, perActSplit: { cgst: 10, sgst: 10 }, cap: null, capBasis: '"₹20/day variants", §28.5 line 2813 — no cap stated', note: 'composition annual statement' },
  gstr6: { family: 'gstr6', form: 'GSTR-6', perDay: 20, perActSplit: { cgst: 10, sgst: 10 }, cap: null, capBasis: '"₹20/day variants", §28.5 line 2813', note: 'ISD statement' },
  gstr7: { family: 'gstr7', form: 'GSTR-7', perDay: 20, perActSplit: { cgst: 10, sgst: 10 }, cap: null, capBasis: '"₹20/day variants", §28.5 line 2813', note: 'TDS statement' },
  gstr8_mr1: { family: 'gstr8_mr1', form: 'MR-1 (supersedes GSTR-8)', perDay: 20, perActSplit: { cgst: 10, sgst: 10 }, cap: null, capBasis: '"₹20/day variants", §28.5 line 2813', note: 'e-commerce TCS, §30.6' },
  gstr9: {
    family: 'gstr9',
    form: 'GSTR-9 / GSTR-9C',
    perDay: 0,
    perActSplit: null,
    cap: null,
    capBasis: 'turnover-scaled: ₹50–₹200/day, capped at 0.04%–0.5% of aggregate turnover in the State/UT, minimum ₹200 per Act (§28.5 line 2814)',
    note: 'the engine shows the formula and the inputs, never just a number (SPEC-150)',
  },
  tds_statement: {
    family: 'tds_statement',
    form: 'TDS / TCS statement (Forms 138/140/143/144)',
    perDay: 200,
    perActSplit: null,
    cap: null,
    capBasis: 'capped at the tax deductible/payable in that statement (§28.5 line 2815, old s.234E → new s.427)',
    note: '₹200/day class fee exposure, App. E.2 line 4479',
  },
  cmp08: { family: 'cmp08', form: 'CMP-08', perDay: 20, perActSplit: { cgst: 10, sgst: 10 }, cap: null, capBasis: 'form-specific per §28.5 line 2817 — the doc gives no CMP-08 late-fee figure', note: 'UNCONFIRMED: the blueprint lists CMP-08 under "form-specific" without a rate' },
};

export const GSTR9_LATE_FEE_BANDS: { minTurnover: number; maxTurnover: number | null; perDay: number; capPct: number; source: string }[] = [
  { minTurnover: 0, maxTurnover: 5_000_000, perDay: 50, capPct: 0.04, source: '§28.5 line 2814 (band edges are the doc\'s ₹200 lakh / ₹500 lakh / ₹5 crore tests)' },
  { minTurnover: 5_000_000, maxTurnover: 20_000_000, perDay: 100, capPct: 0.25, source: '§28.5 line 2814 [ASSUMED band split — the doc gives the ₹50–₹200 range and the 0.04%/0.5% caps but not every band edge]' },
  { minTurnover: 20_000_000, maxTurnover: 50_000_000, perDay: 150, capPct: 0.4, source: '§28.5 line 2814 [ASSUMED band split]' },
  { minTurnover: 50_000_000, maxTurnover: null, perDay: 200, capPct: 0.5, source: '§28.5 line 2814 — > ₹5 Cr, cap 0.5%' },
];

export const GSTR9_MIN_LATE_FEE_PER_ACT = 200; // §28.5 line 2814 "minimum ₹200 per Act"

export interface LateFeeResult {
  family: LateFeeFamily;
  form: string;
  daysLate: number;
  perDay: number;
  gross: number;
  cap: number | null;
  capSource: string;
  lateFee: number;
  split: { cgst: number; sgst: number } | null;
  formula: string;
  inputs: Record<string, string | number>;
  warnings: string[];
}

/** Turnover slab cap for a given aggregate turnover (§28.5 line 2810). */
export function turnoverSlabCap(turnover: number): { cap: number; label: string; source: string } {
  for (const slab of TURNOVER_SLABS) {
    if (slab.max === null || turnover <= slab.max) return { cap: slab.cap, label: slab.label, source: slab.source };
  }
  return { cap: 10_000, label: '> ₹5 Cr', source: '§28.5 line 2810' };
}

export function daysLate(dueDate: ISODate, filedDate: ISODate): number {
  if (filedDate <= dueDate) return 0;
  return daysBetween(dueDate, filedDate);
}

/**
 * Late fee for any family, with the formula and its inputs returned alongside
 * the number (SPEC-150 line 2838: "A CA will not pay for a number they cannot
 * interrogate").
 */
export function lateFeeFor(
  family: LateFeeFamily,
  dueDate: ISODate,
  filedDate: ISODate,
  opts: { turnover?: number; statementTax?: number } = {},
): LateFeeResult {
  const rule = LATE_FEE_RULES[family];
  const days = daysLate(dueDate, filedDate);
  const warnings: string[] = [];

  if (family === 'gstr9') {
    const turnover = opts.turnover;
    if (turnover === undefined) {
      warnings.push('GSTR-9 late fee needs aggregate turnover — no turnover means no defensible number, so the result is ₹0 with a warning (§28.5 line 2814).');
      return {
        family, form: rule.form, daysLate: days, perDay: 0, gross: 0, cap: null,
        capSource: rule.capBasis, lateFee: 0, split: null,
        formula: '₹50–₹200/day by turnover band, capped at 0.04%–0.5% of aggregate turnover in the State/UT, minimum ₹200 per Act',
        inputs: { daysLate: days, turnover: 'not provided' },
        warnings,
      };
    }
    const band = GSTR9_LATE_FEE_BANDS.find(
      (entry) => turnover >= entry.minTurnover && (entry.maxTurnover === null || turnover < entry.maxTurnover),
    )!;
    const gross = round2(band.perDay * days);
    const cap = round2((turnover * band.capPct) / 100);
    const perAct = Math.max(GSTR9_MIN_LATE_FEE_PER_ACT, Math.min(gross, cap));
    const total = round2(perAct * 2); // CGST Act + SGST/UTGST Act, "per Act" (§28.5 line 2814)
    return {
      family, form: rule.form, daysLate: days, perDay: band.perDay, gross, cap,
      capSource: `${band.capPct}% of aggregate turnover — ${band.source}`,
      lateFee: total,
      split: { cgst: perAct, sgst: perAct },
      formula: `min(₹${band.perDay}/day × ${days} days, ${band.capPct}% × ₹${turnover.toLocaleString('en-IN')}) then max(₹${GSTR9_MIN_LATE_FEE_PER_ACT} per Act), × 2 Acts`,
      inputs: { daysLate: days, turnover, perDay: band.perDay, capPct: band.capPct, cap, perAct, acts: 2 },
      warnings,
    };
  }

  if (family === 'tds_statement') {
    const gross = round2(rule.perDay * days);
    const cap = opts.statementTax ?? null;
    const lateFee = cap === null ? gross : round2(Math.min(gross, cap));
    return {
      family, form: rule.form, daysLate: days, perDay: rule.perDay, gross, cap,
      capSource: 'capped at the tax deductible in that statement (§28.5 line 2815)',
      lateFee, split: null,
      formula: `min(₹${rule.perDay}/day × ${days} days, statement tax${cap === null ? ' not provided' : ` ₹${cap.toLocaleString('en-IN')}`})`,
      inputs: { daysLate: days, perDay: rule.perDay, statementTax: cap ?? 'not provided' },
      warnings,
    };
  }

  if (rule.cap === null && family !== 'gstr1_nonnil' && family !== 'gstr3b') {
    const gross = round2(rule.perDay * days);
    return {
      family, form: rule.form, daysLate: days, perDay: rule.perDay, gross, cap: null,
      capSource: rule.capBasis, lateFee: gross,
      split: rule.perActSplit ? { ...rule.perActSplit } : null,
      formula: `₹${rule.perDay}/day × ${days} days`,
      inputs: { daysLate: days, perDay: rule.perDay },
      warnings,
    };
  }

  const turnover = opts.turnover ?? 0;
  if (opts.turnover === undefined) {
    warnings.push('Turnover slab not supplied — the cap test in §28.5 line 2810 uses "the relevant FY\'s turnover", so the figure below is uncapped.');
  }
  const slab = turnoverSlabCap(turnover);
  const gross = round2(rule.perDay * days);
  const cap = opts.turnover === undefined ? null : slab.cap;
  const lateFee = cap === null ? gross : round2(Math.min(gross, cap));
  const split = rule.perActSplit
    ? {
        cgst: Math.min(rule.perActSplit.cgst * days, cap === null ? Infinity : round2(cap / 2)),
        sgst: Math.min(rule.perActSplit.sgst * days, cap === null ? Infinity : round2(cap / 2)),
      }
    : null;
  return {
    family, form: rule.form, daysLate: days, perDay: rule.perDay, gross, cap,
    capSource: `${slab.label} → ₹${slab.cap.toLocaleString('en-IN')} per Act-pair, ${slab.source}. ${LATE_FEE_CAP_DISAGREEMENT}`,
    lateFee,
    split,
    formula: `min(₹${rule.perDay}/day × ${days} days, cap ₹${cap ?? 'none'} for turnover ${slab.label}) — the cap applies per Act, so the CGST and SGST halves are shown separately`,
    inputs: { daysLate: days, perDay: rule.perDay, turnover, slab: slab.label, cap: cap ?? 'uncapped', gross },
    warnings,
  };
}

/* ------------------------------------------------------------------ *
 * §28.5 Interest                                                      *
 * ------------------------------------------------------------------ */

/**
 * Rate-engine version flag. §28.5 line 2812: "Post-Finance-Act-2025
 * rationalisation (interest running only from the order date in certain cases)
 * is UNCONFIRMED for FY 2025-26 → configurable, with both behaviours behind a
 * rate-engine version".
 *
 * There is no 10.25% → 8.25% interest boundary anywhere in the blueprint: a grep
 * of the document for `10.25` / `8.25` returns nothing, and "CDD" appears only as
 * a cargo description in §26.6 and Appendix N. Interest here is therefore the
 * 18% / 24% pair §28.5 states, versioned so the unconfirmed rationalisation can
 * be switched on without touching call sites.
 */
export type InterestEngineVersion = 'pre_finance_act_2025' | 'post_finance_act_2025_unconfirmed';

export const INTEREST_RATES: Record<'s50_1' | 's50_3', number> = {
  s50_1: 18, // §50(1) — cash paid after the due date, §28.5 lines 2810/2812/2813/2817
  s50_3: 24, // §50(3) — ITC wrongly availed or utilised, §28.5 line 2812
};

export const INTEREST_ENGINE_NOTE =
  'Both behaviours sit behind InterestEngineVersion; post-FA-2025 is labelled UNCONFIRMED per §28.5 line 2812, not asserted as law.';

export interface InterestResult {
  basis: 'net_tax_due_cash' | 'wrongly_availed_itc' | 'short_payment';
  ratePct: number;
  sectionRef: string;
  engineVersion: InterestEngineVersion;
  startDate: ISODate;
  endDate: ISODate;
  days: number;
  monthsOrParts: number;
  principal: number;
  interest: number;
  formula: string;
  inputs: Record<string, string | number>;
  note?: string;
}

/**
 * Interest is charged per month or part of a month, so a single day inside a
 * month charges a full month. App. K.5 line 5077 lists exactly this test
 * ("interest charged per month or part month").
 */
export function monthsOrParts(from: ISODate, to: ISODate): number {
  if (to <= from) return 0;
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  let months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth());
  if (end.getUTCDate() > start.getUTCDate()) months += 1;
  return Math.max(1, months);
}

export function interestFor(input: {
  basis: InterestResult['basis'];
  principal: number;
  dueDate: ISODate;
  paidDate: ISODate;
  engineVersion?: InterestEngineVersion;
  /** post-FA-2025 behaviour: interest from the order date in certain cases. */
  orderDate?: ISODate;
  daysBasis?: 'calendar' | 'month_or_part';
}): InterestResult {
  const engineVersion = input.engineVersion ?? 'pre_finance_act_2025';
  const ratePct = input.basis === 'wrongly_availed_itc' ? INTEREST_RATES.s50_3 : INTEREST_RATES.s50_1;
  const sectionRef =
    input.basis === 'wrongly_availed_itc'
      ? 's.50(3) — 24% p.a., §28.5 line 2812'
      : input.basis === 'short_payment'
        ? 's.50(1) — 18% p.a. on the shortfall, §28.5 line 2810'
        : 's.50(1) — 18% p.a. on the net tax due paid in cash after the due date, §28.5 line 2810';
  let startDate = input.dueDate;
  let note: string | undefined;
  if (engineVersion === 'post_finance_act_2025_unconfirmed' && input.orderDate && input.orderDate > input.dueDate) {
    startDate = input.orderDate;
    note = 'UNCONFIRMED behaviour: interest run only from the order date (§28.5 line 2812). Selected by the rate-engine version flag, never defaulted.';
  }
  const days = Math.max(0, daysBetween(startDate, input.paidDate));
  const months = input.daysBasis === 'calendar' ? 0 : monthsOrParts(startDate, input.paidDate);
  const interest =
    input.daysBasis === 'calendar'
      ? round2((input.principal * ratePct * days) / (100 * 365))
      : round2((input.principal * ratePct * months) / (100 * 12));
  return {
    basis: input.basis,
    ratePct,
    sectionRef,
    engineVersion,
    startDate,
    endDate: input.paidDate,
    days,
    monthsOrParts: months,
    principal: input.principal,
    interest,
    formula:
      input.daysBasis === 'calendar'
        ? `₹${input.principal.toLocaleString('en-IN')} × ${ratePct}% × ${days}/365`
        : `₹${input.principal.toLocaleString('en-IN')} × ${ratePct}% × ${months} month-or-part / 12`,
    inputs: { principal: input.principal, ratePct, from: startDate, to: input.paidDate, days, monthsOrParts: months, engineVersion },
    note,
  };
}

/* ------------------------------------------------------------------ *
 * §28.4 / Appendix E  Calendar as data                                *
 * ------------------------------------------------------------------ */

export type ObligationKind =
  | 'monthly:day'
  | 'quarterly:months:day'
  | 'annual:day'
  | 'event+ndays'
  | 'state_grouped'
  | 'continuous';

export interface CalendarRow {
  obligation_key: string;
  form: string;
  applies_to: string;
  /** 'GSTIN' | 'TAN' | 'establishment' — the calendar is per registration (§28.4 line 2795). */
  register: 'GSTIN' | 'TAN' | 'establishment';
  rule_kind: ObligationKind;
  statutory_due: ISODate | null;
  extended_due: ISODate | null;
  notification_ref?: string;
  verified_on?: ISODate;
  artefact_required: string;
  late_fee_rule: LateFeeFamily | null;
  interest_rule: string;
  consequence: string;
  owner: string;
  /** §28.4 line 2803: "a task with no owner is not done by anyone". */
  owner_missing: boolean;
  fy: string;
  note?: string;
}

/** §28.4 line 2801: Rule 21A suspension thresholds. */
export const RULE_21A = {
  monthly: { missed: 6, label: 'registration suspension under Rule 21A after 6 consecutive monthly non-filings', source: '§28.4 line 2801' },
  quarterly: { missed: 2, label: 'registration suspension under Rule 21A after 2 consecutive quarterly non-filings', source: '§28.4 line 2801' },
  composition: { monthsLate: 3, label: 'registration suspension after 3 months late on the composition annual return', source: '§28.4 line 2801' },
};

/** §28.6 line 2835 / App. K.2 line 5055: the portal bar on filing at all. */
export const PORTAL_FILING_BAR_YEARS = 3; // "3 years from the due date"

export function withinPortalBar(dueDate: ISODate, asOf: ISODate): { allowed: boolean; reason: string } {
  const bar = addYears(dueDate, PORTAL_FILING_BAR_YEARS);
  return asOf <= bar
    ? { allowed: true, reason: `Inside the 3-year portal bar (due ${dueDate}, bar ${bar}) — §28.6 line 2835.` }
    : { allowed: false, reason: `Hard stop: the portal bar is 3 years from the due date (${dueDate} → ${bar}). Export is blocked, not warned (§28.6 line 2835, TC-302 line 2838).` };
}

function addYears(date: ISODate, years: number): ISODate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10) as ISODate;
}

/** §28.4 line 2788: task generation runs at T-7, T-3 and T-1. */
export const TASK_REMINDER_DAYS = [7, 3, 1];

/**
 * Due-date lookup, NOT a constant (§27.1 line 2642: "every date here is a
 * lookup, not a constant"; §27.1 SPEC-146 line 2650: "The due date is a lookup,
 * not an addition"). §27.1 lines 2644-2647:
 * - GSTR-1 monthly: 11th, with the 12th for July and the 13th for March
 * - GSTR-1 QRMP: 13th of the month following the quarter
 * - GSTR-3B monthly: 22nd, or 24th/25th/26th for the state-grouped variant
 * - GSTR-3B QRMP: 22nd of the month following the quarter
 * - IFF: 13th of each month of the quarter (the portal closes the window on the 13th)
 * App. E.1 line 4443 warns that the July instance is "computed, not hardcoded"
 * because the 11th falls in a holiday pattern — that shift needs the holiday
 * table (§24.10), so it is surfaced as a flag rather than silently applied.
 */
export const GSTR1_MONTHLY_DAY: Record<string, number> = {
  '04': 11, '05': 11, '06': 11, '07': 12, '08': 11, '09': 11,
  '10': 11, '11': 11, '12': 11, '01': 11, '02': 11, '03': 13,
}; // §27.1 line 2644

export const STATE_GROUPED_3B_DAYS = [24, 25, 26]; // §27.1 line 2647 — UNCONFIRMED which states, App. N

export function gstr1DueDate(period: string, opts?: { qrmp?: boolean; jurisdiction?: string }): ISODate {
  const [year, month] = period.split('-');
  // GSTR-1 for period M is due in the following month (§27.1).
  const due = addMonths(`${year}-${month}-01` as ISODate, 1);
  const day = opts?.qrmp ? 13 : GSTR1_MONTHLY_DAY[month] ?? 11; // §27.1 lines 2644-2645
  return `${due.slice(0, 7)}-${String(day).padStart(2, '0')}` as ISODate;
}

export function gstr3bDueDate(
  period: string,
  opts?: { qrmp?: boolean; stateGroupDay?: number; januaryOverride?: boolean },
): ISODate {
  const [year, month] = period.split('-');
  const due = opts?.qrmp ? addMonths(`${year}-${month}-01` as ISODate, 4) : addMonths(`${year}-${month}-01` as ISODate, 1);
  if (opts?.januaryOverride) {
    // §27.1 line 2647: January has a special, still-UNCONFIRMED 3B date, so the
    // caller must ask for it explicitly instead of the engine inventing one.
    return `${due.slice(0, 7)}-23` as ISODate;
  }
  const day = opts?.stateGroupDay ?? 22; // §27.1 line 2647 default 22nd
  return `${due.slice(0, 7)}-${String(day).padStart(2, '0')}` as ISODate;
}

export function iffDueDate(period: string): ISODate {
  const [year, month] = period.split('-');
  // The portal's IFF window closes on the 13th of the month following the invoice month.
  const due = addMonths(`${year}-${month}-01` as ISODate, 1);
  return `${due.slice(0, 7)}-13` as ISODate;
}

/** §27.1 line 2649: the GSTR-1A window runs between the two dates above. */
export function gstr1aWindow(period: string): { from: ISODate; to: ISODate; openOn: (day: ISODate) => boolean } {
  const from = gstr1DueDate(period);
  const to = gstr3bDueDate(period);
  return { from, to, openOn: (day) => day >= from && day <= to };
}

/**
 * TDS interest, §28.5 line 2815: "1% p.a. per month-or-part for failure to
 * deduct, 1.5% per month for failure to deposit … from the date of deduction, not
 * from the 7th: a deduction on 2 June deposited 8 July attracts two months"
 * (TC-300 line 2838).
 */
export function tdsInterest(input: {
  amount: number;
  from: ISODate;
  to: ISODate;
  basis: 'failure_to_deduct' | 'failure_to_deposit';
}): { ratePct: number; monthsOrParts: number; interest: number; formula: string; sectionRef: string } {
  const ratePct = input.basis === 'failure_to_deduct' ? 1 : 1.5; // §28.5 line 2815
  const months = monthsOrParts(input.from, input.to);
  const interest = round2((input.amount * ratePct * months) / (100 * 12));
  return {
    ratePct,
    monthsOrParts: months,
    interest,
    formula: `₹${input.amount.toLocaleString('en-IN')} × ${ratePct}% × ${months} month-or-part / 12`,
    sectionRef:
      input.basis === 'failure_to_deduct'
        ? 'old s.201(1A) → new s.398(3)(a), 1% p.a. per month-or-part, from the date of deduction (§28.5 line 2815)'
        : 'old s.201(1A) → new s.398(3)(a), 1.5% per month for failure to deposit, from the date of deduction to the date of payment (§28.5 line 2815)',
  };
}

/** App. K.5 line 5077 / TC-300: 2 June → 8 July is two months, not one. */
export function partMonthCountsAsMonth(from: ISODate, to: ISODate): boolean {
  return monthsOrParts(from, to) > 0;
}

export function dueSoon(row: { statutory_due: ISODate | null; extended_due: ISODate | null }, asOf: ISODate): number | null {
  const due = row.extended_due ?? row.statutory_due;
  if (!due || due < asOf) return null;
  const left = daysBetween(asOf, due);
  return TASK_REMINDER_DAYS.includes(left) ? left : null;
}

/**
 * The FY 2026-27 GST calendar, generated (not hardcoded) from the recurring-rule
 * kinds in §28.4 line 2787 and the instance list in App. E.1 lines 4442-4458.
 *
 * App. E line 4439 is explicit that rupee amounts are NOT restated in the
 * calendar rows, so late-fee/interest are pointers into §28.5 here.
 */
export function buildGstCalendar(input: {
  /** FY start month, e.g. '2026-04-01' for FY 2026-27. */
  fyStart: ISODate;
  gstin: string;
  profile: {
    monthly: boolean;
    qrmp: boolean;
    composition: boolean;
    isd: boolean;
    ecomOperator: boolean;
    deductor: boolean;
    nonResident: boolean;
    lutOrSez: boolean;
    cancelExpected?: boolean;
  };
  owner?: string;
  /** CBIC extensions: obligation_key → extended date + notification. */
  extensions?: Record<string, { extended_to: ISODate; notification_ref: string; verified_on: ISODate }>;
}): CalendarRow[] {
  const rows: CalendarRow[] = [];
  const fyLabel = financialYearLabel(input.fyStart); // date.ts line 98
  const months: ISODate[] = [];
  for (let i = 0; i < 12; i += 1) months.push(addMonths(input.fyStart, i));
  const owner = input.owner ?? '';
  const push = (row: Omit<CalendarRow, 'owner' | 'owner_missing' | 'fy' | 'register'> & { register?: CalendarRow['register'] }) => {
    const ext = input.extensions?.[row.obligation_key];
    rows.push({
      ...row,
      register: row.register ?? 'GSTIN',
      extended_due: ext ? ext.extended_to : row.extended_due ?? null,
      notification_ref: ext ? ext.notification_ref : row.notification_ref,
      verified_on: ext ? ext.verified_on : row.verified_on,
      owner,
      owner_missing: owner.trim() === '',
      fy: fyLabel,
    });
  };

  if (!input.profile.composition) {
    // App. E.1 line 4442: monthly GSTR-1 runs Apr 2026 … Mar 2027 (the March
    // return is due 13 Apr 2027), QRMP four times a year (line 4443).
    const gstr1Periods = input.profile.monthly
      ? months
      : [addMonths(input.fyStart, 2), addMonths(input.fyStart, 5), addMonths(input.fyStart, 8), addMonths(input.fyStart, 11)];
    for (const month of gstr1Periods) {
      push({
        obligation_key: input.profile.monthly ? 'gst.gstr1.monthly' : 'gst.gstr1.qrmp',
        form: 'GSTR-1',
        applies_to: input.profile.monthly ? 'monthly filers (above the QRMP limit, or opted out)' : 'QRMP — quarterly return, monthly payment',
        rule_kind: input.profile.monthly ? 'monthly:day' : 'quarterly:months:day',
        statutory_due: gstr1DueDate(month.slice(0, 7), { qrmp: !input.profile.monthly }),
        extended_due: null,
        artefact_required: 'ARN (§28.3 line 2795)',
        late_fee_rule: 'gstr1_nonnil',
        interest_rule: '18% p.a. s.50(1) on net tax due paid in cash after the due date (§28.5 line 2810)',
        consequence: `${RULE_21A.monthly.label} (§28.4 line 2801)`,
        note: 'App. E.1 line 4443: the June instance is "computed, not hardcoded" — §24.10 holiday rule shifts it, and no holiday table ships with this prototype, so the statutory date is shown unshifted.',
      });
    }
    for (const month of months) {
      push({
        obligation_key: 'gst.gstr3b.monthly',
        form: 'GSTR-3B',
        applies_to: 'monthly and QRMP filers',
        rule_kind: 'state_grouped',
        statutory_due: gstr3bDueDate(month.slice(0, 7), { qrmp: !input.profile.monthly }),
        extended_due: null,
        artefact_required: 'ARN, plus challan (CTR) where cash is paid (§28.3 lines 2795-2796)',
        late_fee_rule: 'gstr3b',
        interest_rule: '18% p.a. s.50(1) on net tax due; 24% p.a. s.50(3) on wrongly availed/utilised ITC, per voucher (§28.5 line 2812)',
        consequence: `${RULE_21A.monthly.label}; the state-grouped 22nd/24th/26th variant is published by GSTN as a lookup, not a rule (§28.4 line 2787)`,
        note: 'UNCONFIRMED for FY 2026-27: the state-grouped stagger (App. E.1 line 4446, App. N).',
      });
    }
    if (input.profile.qrmp) {
      for (const month of months) {
        push({
          obligation_key: 'gst.iff.monthly',
          form: 'IFF (Invoice Furnishing Facility)',
          applies_to: 'QRMP filers furnishing B2B only (§27.3, App. E.1 line 4445)',
          rule_kind: 'monthly:day',
          statutory_due: gstr1DueDate(month.slice(0, 7)),
          extended_due: null,
          artefact_required: 'IFF reference on the portal',
          late_fee_rule: null,
          interest_rule: 'no tax liability of its own; the 3B clock governs (§27.3)',
          consequence: 'B2B invoices are not pushed to the recipients for the month',
          note: 'IFF is one-way and cannot delete a reported invoice, only amend it (§27.3 line 2700).',
        });
      }
    }
    push({
      obligation_key: 'gst.gstr9.annual',
      form: 'GSTR-9 + GSTR-9C',
      applies_to: 'regular taxpayers above the notified turnover limit (the limit is versioned data)',
      rule_kind: 'annual:day',
      statutory_due: `${Number(fyStartYear(input.fyStart)) + 1}-12-31` as ISODate,
      extended_due: null,
      artefact_required: 'ARN for GSTR-9 and the GSTR-9C CA certificate (§27.4)',
      late_fee_rule: 'gstr9',
      interest_rule: '§28.5 line 2814 shows no interest leg for GSTR-9/9C',
      consequence: 'annual-season gate (§49.2); the s.16(4) wall collapses to the GSTR-9 filing date once filed (§28.6 line 2822)',
      note: 'App. E.1 line 4455: 31 Dec following the FY.',
    });
    if (input.profile.lutOrSez) {
      push({
        obligation_key: 'gst.gstr11.refund',
        form: 'GSTR-11',
        applies_to: 'LUT / SEZ zero-rated refund claim',
        rule_kind: 'event+ndays',
        statutory_due: null,
        extended_due: null,
        artefact_required: 'refund claim reference / ARN',
        late_fee_rule: null,
        interest_rule: 'refund interest, if allowed, is computed at the rate notified — the doc gives none (§54)',
        consequence: 'unclaimed input tax on zero-rated supplies',
        note: 'Event-driven: "within the notified period after the quarter" (App. E.1 line 4459) — [ASSUMED] the period; the doc says "notified period" without a number.',
      });
    }
    if (input.profile.isd) {
      push({
        obligation_key: 'gst.gstr6.monthly',
        form: 'GSTR-6',
        applies_to: 'input service distributors',
        rule_kind: 'monthly:day',
        statutory_due: `${addMonths(input.fyStart, 1).slice(0, 7)}-11` as ISODate,
        extended_due: null,
        artefact_required: 'ARN',
        late_fee_rule: 'gstr6',
        interest_rule: '18% p.a. (§28.5 line 2813)',
        consequence: `${RULE_21A.monthly.label}; ISD credit lapses for recipients past the s.16(4) wall (§28.6 line 2834)`,
        note: 'App. E.1 line 4453: 11th of the following month.',
      });
    }
    if (input.profile.ecomOperator) {
      push({
        obligation_key: 'gst.mr1.monthly',
        form: 'MR-1 (supersedes GSTR-8)',
        applies_to: 'e-commerce operators collecting TCS',
        rule_kind: 'monthly:day',
        statutory_due: `${addMonths(input.fyStart, 1).slice(0, 7)}-10` as ISODate,
        extended_due: null,
        artefact_required: 'ARN',
        late_fee_rule: 'gstr8_mr1',
        interest_rule: '18% p.a. (§28.5 line 2813)',
        consequence: 'TCS deposit demand plus interest',
        note: 'App. E.1 line 4451: MR-1 supersedes GSTR-8 (§30.6).',
      });
    }
    if (input.profile.nonResident) {
      push({
        obligation_key: 'gst.gstr5.monthly',
        form: 'GSTR-5 / GSTR-5A',
        applies_to: 'persons without a place of business in India; OIDAR suppliers',
        rule_kind: 'monthly:day',
        statutory_due: `${addMonths(input.fyStart, 1).slice(0, 7)}-20` as ISODate,
        extended_due: null,
        artefact_required: 'ARN',
        late_fee_rule: null,
        interest_rule: '18% p.a. on cash due (§28.5)',
        consequence: 'registration action',
        note: 'App. E.1 line 4454: 20th of the following month.',
      });
    }
  }

  if (input.profile.composition) {
    for (const quarter of ['06', '09', '12', '03']) {
      const year = quarter === '03' ? Number(input.fyStart.slice(0, 4)) + 1 : Number(input.fyStart.slice(0, 4));
      push({
        obligation_key: 'gst.cmp08.quarterly',
        form: 'CMP-08',
        applies_to: 'composition dealers (quarterly, with the 1 % flat scheme)',
        rule_kind: 'quarterly:months:day',
        statutory_due: `${year}-${quarter}-15` as ISODate,
        extended_due: null,
        artefact_required: 'ARN, challan',
        late_fee_rule: 'cmp08',
        interest_rule: '18% p.a. (§28.5 line 2817)',
        consequence: `${RULE_21A.composition.label} (§28.4 line 2801)`,
        note: 'App. E.1 line 4449 says "15th of the following month"; the day is the doc\'s, the quarter-end mapping is ours.',
      });
    }
    push({
      obligation_key: 'gst.gstr4.annual',
      form: 'GSTR-4',
      applies_to: 'composition dealers — annual statement',
      rule_kind: 'annual:day',
      statutory_due: `${Number(input.fyStart.slice(0, 4)) + 1}-04-30` as ISODate,
      extended_due: null,
      artefact_required: 'ARN',
      late_fee_rule: 'gstr4',
      interest_rule: '18% p.a. (§28.5 line 2813)',
      consequence: `${RULE_21A.composition.label}`,
      note: 'App. E.1 line 4450: 30 April following the FY.',
    });
  }

  for (const month of months) {
    push({
      obligation_key: 'gst.pmt06.monthly',
      form: 'PMT-06',
      applies_to: 'payments through the electronic cash ledger other than against a return',
      rule_kind: 'monthly:day',
      statutory_due: `${addMonths(month, 1).slice(0, 7)}-25` as ISODate,
      extended_due: null,
      artefact_required: 'challan (CTR, BSR, date, amount) (§28.3 line 2796)',
      late_fee_rule: null,
      interest_rule: '18% p.a. — PMT-06 pre-deposit misapplication is a common error; the appropriation view shows which quarter\'s 3B consumed which challan (§28.5 line 2817)',
      consequence: 'unapplied cash ledger balance; interest on the shortfall',
      note: 'App. E.1 line 4447: 25th of the following month, monthly where used.',
    });
  }

  if (input.profile.cancelExpected) {
    push({
      obligation_key: 'gst.gstr10.on_cancellation',
      form: 'GSTR-10',
      applies_to: 'cancellation of registration / ceasing to be liable',
      rule_kind: 'event+ndays',
      statutory_due: null,
      extended_due: null,
      artefact_required: 'ARN',
      late_fee_rule: null,
      interest_rule: '18% p.a. on the net liability (§28.5)',
      consequence: 'return not filed within 3 months of the order (App. E.1 line 4458)',
      note: 'event-driven, not calendar-driven (§27.6)',
    });
  }

  // TAN-side rows (App. E.2 lines 4463-4479).
  const tanOwner = owner;
  const tanPush = (row: Omit<CalendarRow, 'owner' | 'owner_missing' | 'fy' | 'register'>) => {
    const ext = input.extensions?.[row.obligation_key];
    rows.push({
      ...row,
      register: 'TAN',
      extended_due: ext ? ext.extended_to : row.extended_due ?? null,
      notification_ref: ext ? ext.notification_ref : row.notification_ref,
      verified_on: ext ? ext.verified_on : row.verified_on,
      owner: tanOwner,
      owner_missing: tanOwner.trim() === '',
      fy: fyLabel,
    });
  };
  for (const month of months) {
    tanPush({
      obligation_key: 'tds.deposit.monthly',
      form: 'Challan 281',
      applies_to: 'every TAN with tax deducted in the month (Feb → 30 Apr; Mar salary → 30 Apr)',
      rule_kind: 'monthly:day',
      statutory_due: `${addMonths(month, 1).slice(0, 7)}-30` as ISODate,
      extended_due: null,
      artefact_required: 'challan with CIN (§30.3)',
      late_fee_rule: 'tds_statement',
      interest_rule: '1% p.a. per month-or-part for failure to deduct; 1.5% per month for failure to deposit, from the date of deduction to the date of payment (§28.5 line 2815, old s.201(1A) → new s.398(3)(a))',
      consequence: 'interest plus s.427 fee; TRACES short-payment demand',
      note: 'App. E.2 line 4465 — "from the date of deduction", not from the 7th.',
    });
  }
  for (const q of ['07', '10', '01', '05']) {
    const year = q === '01' || q === '05' ? Number(input.fyStart.slice(0, 4)) + 1 : Number(input.fyStart.slice(0, 4));
    const monthNum = q === '05' ? '05' : q;
    tanPush({
      obligation_key: 'tds.statement.quarterly',
      form: 'Form 138 / 140 / 143 / 144 (was 24Q/26Q/27EQ/27Q)',
      applies_to: 'every TAN filing a quarterly statement',
      rule_kind: 'quarterly:months:day',
      statutory_due: q === '05' ? `${year}-05-31` as ISODate : `${year}-${monthNum}-31` as ISODate,
      extended_due: null,
      artefact_required: 'TRACES token, processed status (§28.3 line 2797)',
      late_fee_rule: 'tds_statement',
      interest_rule: 'see s.398(3)(a) above (§28.5 line 2815)',
      consequence: '₹200/day class fee exposure capped at the tax deductible in the statement (App. E.2 line 4479)',
      note: 'App. E.2 lines 4467-4471: 31 Jul / 31 Oct / 31 Jan / 31 May.',
    });
  }

  return rows;
}

/** Calendar rows sorted by the date a human will act on. */
export function calendarQueue(rows: CalendarRow[], asOf: ISODate): CalendarRow[] {
  return [...rows]
    .filter((row) => (row.extended_due ?? row.statutory_due) !== null)
    .sort((a, b) => ((a.extended_due ?? a.statutory_due) ?? '').localeCompare(b.extended_due ?? b.statutory_due ?? ''))
    .map((row) => row)
    .filter((row) => (row.extended_due ?? row.statutory_due ?? '9999') >= asOf);
}

/* ------------------------------------------------------------------ *
 * §28.6 Statutory clocks                                              *
 * ------------------------------------------------------------------ */

export type ClockKind =
  | 'itc_s16_4'
  | 'dn_cn_reporting'
  | 'itc_one_year_bar'
  | 'gstr1a_window'
  | 'irn_cancellation'
  | 'irn_reporting'
  | 'ewb_generation'
  | 'ewb_extension'
  | 'ewb_recipient_response'
  | 'jobwork_return'
  | 'jobwork_capital'
  | 'self_invoice_rcm'
  | 'portal_filing_bar'
  | 'isd_distribution'
  | 'record_retention_gst'
  | 'record_retention_it';

export interface ClockSpec {
  kind: ClockKind;
  clock: string;
  length: string;
  starts: string;
  consequence: string;
  surfaced: string;
  source: string;
}

/** §28.6 lines 2821-2836, transcribed. */
export const STATUTORY_CLOCKS: ClockSpec[] = [
  { kind: 'itc_s16_4', clock: 'ITC claiming, s.16(4)', length: '30 November after the FY, or the GSTR-9 filing date if earlier', starts: 'end of the FY of the invoice', consequence: 'credit is gone; disclose', surfaced: '2B reconciliation (§29) expiring-first sort', source: '§28.6 line 2822' },
  { kind: 'dn_cn_reporting', clock: 'Debit/credit note reporting', length: '30 November of the next FY or GSTR-9, whichever earlier (s.34 read with Rule 63)', starts: 'next FY start', consequence: 'note cannot be reported; no ITC consequence after the bar', surfaced: 'note voucher warning at entry (§18.6)', source: '§28.6 line 2823' },
  { kind: 'itc_one_year_bar', clock: 'One-year ITC bar on the underlying document', length: '1 year', starts: 'invoice date', consequence: 'adjustment cannot revive credit', surfaced: 'warning, not a block, since the portal may still accept', source: '§28.6 line 2824' },
  { kind: 'gstr1a_window', clock: 'GSTR-1A window', length: 'between the GSTR-1 due date and the 3B due date of the same period', starts: '11th (or 13th)', consequence: 'amendment waits for the next period', surfaced: 'returns dashboard countdown', source: '§28.6 line 2825' },
  { kind: 'irn_cancellation', clock: 'IRN cancellation', length: '24 hours', starts: 'IRN generation', consequence: 'correct by credit note only', surfaced: 'IRN queue', source: '§28.6 line 2826' },
  { kind: 'irn_reporting', clock: 'IRN reporting (AATO ≥ ₹10 Cr)', length: '30 days', starts: 'document date', consequence: 'portal rejects', surfaced: 'IRN queue days-since-date chip', source: '§28.6 line 2827' },
  { kind: 'ewb_generation', clock: 'EWB generation', length: '180 days', starts: 'document date', consequence: 'cannot generate', surfaced: 'EWB screen', source: '§28.6 line 2828' },
  { kind: 'ewb_extension', clock: 'EWB extension', length: 'from ≈ 8 hours before expiry to 15 days after; total validity capped at 360 days from generation', starts: 'Part B fill', consequence: 'goods move without a valid bill', surfaced: 'expiring list', source: '§28.6 line 2829' },
  { kind: 'ewb_recipient_response', clock: 'EWB recipient response', length: '72 hours', starts: 'Part A availability', consequence: 'deemed accepted', surfaced: 'inward bill status', source: '§28.6 line 2830' },
  { kind: 'jobwork_return', clock: 'Job-work return (inputs; tools/dies treated as inputs)', length: '1 year', starts: 'receipt by the job worker', consequence: 'deemed supply under s.18, tax plus interest', surfaced: 'ITC-04 register, alerts at month 11 and 35', source: '§28.6 line 2831' },
  { kind: 'jobwork_capital', clock: 'Job-work return (capital goods)', length: '3 years', starts: 'receipt by the job worker', consequence: 'deemed supply under s.18, tax plus interest', surfaced: 'ITC-04 register, alerts at month 11 and 35', source: '§28.6 line 2831' },
  { kind: 'self_invoice_rcm', clock: 'Self-invoice issuance (RCM)', length: '30 days', starts: 'the inward supply', consequence: 'invalid document; ITC risk', surfaced: 'RCM liability register', source: '§28.6 line 2832' },
  { kind: 'portal_filing_bar', clock: 'Portal filing bar', length: '3 years from the due date', starts: 'due date', consequence: 'cannot be filed at all', surfaced: 'returns dashboard, hard stop', source: '§28.6 line 2835' },
  { kind: 'isd_distribution', clock: 'ISD distribution', length: '13th of the following month, within s.16(4)', starts: 'the credit document', consequence: 'credit lapses for recipients', surfaced: 'ISD module', source: '§28.6 line 2836' },
  { kind: 'record_retention_gst', clock: 'Record retention — GST', length: '6 years from the annual-return due date (or from disposal if appealed)', starts: 'varies by class', consequence: 'evidence unavailable on audit', surfaced: 'archive policy per document class with legal-hold override (§42)', source: '§28.6 line 2836, App. E.3 line 4489' },
  { kind: 'record_retention_it', clock: 'Record retention — income tax', length: '8 years', starts: 'varies by class', consequence: 'evidence unavailable on audit', surfaced: 'archive policy per document class', source: '§28.6 line 2836' },
];

/**
 * Job-work alerts at month 11 and 35 (§28.6 line 2831) — the two clocks the ITC-04
 * register has to surface.
 */
export function jobworkAlerts(movements: { item: string; kind: 'input' | 'capital'; receivedOn: ISODate }[], asOf: ISODate): {
  item: string;
  kind: 'input' | 'capital';
  limitMonths: number;
  monthsOut: number;
  alert: 'ok' | 'month-11' | 'month-35' | 'past-due';
  daysToDeemedSupply: number;
}[] {
  return movements.map((movement) => {
    const limitMonths = movement.kind === 'capital' ? 36 : 12; // §28.6 line 2831
    const monthsOut = monthsOrParts(movement.receivedOn, asOf);
    const alert: 'ok' | 'month-11' | 'month-35' | 'past-due' =
      monthsOut >= limitMonths ? 'past-due' : monthsOut === 11 || monthsOut === 35 ? (monthsOut === 11 ? 'month-11' : 'month-35') : 'ok';
    return {
      item: movement.item,
      kind: movement.kind,
      limitMonths,
      monthsOut,
      alert,
      daysToDeemedSupply: daysBetween(asOf, addMonths(movement.receivedOn, limitMonths)),
    };
  });
}

/* ------------------------------------------------------------------ *
 * §27.6 / §45.2 Notice register                                       *
 * ------------------------------------------------------------------ */

export type NoticeForm =
  | 'DRC-01'
  | 'DRC-03'
  | 'DRC-07'
  | 'DRC-08'
  | 'DRC-13'
  | 'ASMT-10'
  | 'REG-31'
  | 'REG-35'
  | 'REG-20'
  | 'ANX';

export interface NoticeStage {
  stage: 'issued' | 'acknowledged' | 'reply_sent' | 'hearing_booked' | 'order_passed' | 'appealed' | 'closed' | 'time_barred';
  /** reply clock from the order/notice date, in days (null where the doc is silent). */
  replyDays: number | null;
  form: NoticeForm | null;
  chapter: string;
}

/**
 * The response clocks. §28.x / §45.2: a "30 days, extendable by 30" reply
 * window and a 14-day hearing notice, with the appealable-order decision as an
 * action on the notice.
 *
 * UNCONFIRMED where the blueprint gives no day count: DRC-13 recovery steps and
 * REG-31 show-cause days are quoted from the rules as the doc describes them, and
 * the doc flags the exact forms as "verify-against-notification" in §45.
 */
export const NOTICE_STAGES: Record<NoticeForm, NoticeStage[]> = {
  'DRC-01': [
    { stage: 'issued', replyDays: 30, form: 'DRC-01', chapter: '§45.2 — demand, "30 days, extendable by 30"' },
    { stage: 'acknowledged', replyDays: null, form: 'DRC-01', chapter: '§45.2' },
    { stage: 'reply_sent', replyDays: null, form: 'DRC-01', chapter: '§45.2' },
    { stage: 'order_passed', replyDays: null, form: 'DRC-07', chapter: '§45.2 — payment of the confirmed demand' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§45.2' },
  ],
  'DRC-03': [
    { stage: 'issued', replyDays: 30, form: 'DRC-03', chapter: '§45.2 — pre-demand show cause' },
    { stage: 'reply_sent', replyDays: null, form: 'DRC-03', chapter: '§45.2' },
    { stage: 'hearing_booked', replyDays: 14, form: 'DRC-03', chapter: '§45.2 — 14-day hearing notice' },
    { stage: 'order_passed', replyDays: null, form: 'DRC-07', chapter: '§45.2' },
    { stage: 'appealed', replyDays: null, form: null, chapter: '§45.2 — appealable-order decision' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§45.2' },
  ],
  'DRC-07': [
    { stage: 'issued', replyDays: 30, form: 'DRC-07', chapter: '§45.2 — payment of demand' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§45.2' },
  ],
  'DRC-08': [
    { stage: 'issued', replyDays: null, form: 'DRC-08', chapter: '§45.2 — recovery (appeal does not stay this)' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§45.2' },
  ],
  'DRC-13': [
    { stage: 'issued', replyDays: 7, form: 'DRC-13', chapter: '§45.2 — recovery notice, "verify-against-notification" for the day count (UNCONFIRMED)' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§45.2' },
  ],
  'ASMT-10': [
    { stage: 'issued', replyDays: 30, form: 'ASMT-10', chapter: '§45.1 — best-judgment assessment reply, "30 days, extendable by 30"; a reply drafted from the books, not prose' },
    { stage: 'reply_sent', replyDays: null, form: 'ASMT-10', chapter: '§45.1' },
    { stage: 'order_passed', replyDays: null, form: 'DRC-07', chapter: '§45.1' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§45.1' },
  ],
  'REG-31': [
    { stage: 'issued', replyDays: 30, form: 'REG-31', chapter: '§45.3 — cancellation show cause (the day count is UNCONFIRMED in the doc)' },
    { stage: 'reply_sent', replyDays: null, form: 'REG-35', chapter: '§45.3' },
    { stage: 'order_passed', replyDays: null, form: 'REG-20', chapter: '§45.3' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§45.3' },
  ],
  'REG-35': [
    { stage: 'reply_sent', replyDays: null, form: 'REG-35', chapter: '§45.3 — the reply to a REG-31 show cause' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§45.3' },
  ],
  'REG-20': [
    { stage: 'order_passed', replyDays: null, form: 'REG-20', chapter: '§45.3 — the cancellation order itself' },
    { stage: 'appealed', replyDays: null, form: null, chapter: '§45.3 — appealable-order decision' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§45.3' },
  ],
  ANX: [
    { stage: 'issued', replyDays: null, form: null, chapter: '§29 — Annexure-level discrepancy, resolved in IMS (§29.4)' },
    { stage: 'closed', replyDays: null, form: null, chapter: '§29.4' },
  ],
};

export type NoticeStatus = NoticeStage['stage'];

export const NOTICE_TRANSITIONS: Record<NoticeStatus, NoticeStatus[]> = (() => {
  const all: NoticeStatus[] = ['issued', 'acknowledged', 'reply_sent', 'hearing_booked', 'order_passed', 'appealed', 'closed', 'time_barred'];
  const map = {} as Record<NoticeStatus, NoticeStatus[]>;
  for (const status of all) {
    map[status] =
      status === 'closed' || status === 'time_barred'
        ? []
        : status === 'issued'
          ? ['acknowledged', 'reply_sent', 'hearing_booked', 'time_barred']
          : status === 'acknowledged'
            ? ['reply_sent', 'hearing_booked', 'time_barred']
            : status === 'reply_sent'
              ? ['hearing_booked', 'order_passed', 'closed', 'time_barred']
              : status === 'hearing_booked'
                ? ['order_passed', 'closed', 'time_barred']
                : status === 'order_passed'
                  ? ['appealed', 'closed', 'time_barred']
                  : ['closed', 'appealed'];
  }
  return map;
})();

export function noticeCanMove(from: NoticeStatus, to: NoticeStatus): boolean {
  return NOTICE_TRANSITIONS[from].includes(to);
}

/** §28.2 SPEC-149 line 2789: every transition is an append-only event. */
export interface NoticeEvent {
  at: string;
  actor: string;
  from: NoticeStatus;
  to: NoticeStatus;
  reason: string;
  artefact?: string;
}

export interface NoticeRecord {
  id: string;
  /** The reference on the notice itself. */
  referenceNo: string;
  form: NoticeForm;
  authority: string;
  /** GSTIN or TAN the notice is served on (App. K.4 line 5064). */
  registerType: 'GSTIN' | 'TAN';
  registerValue: string;
  period: string;
  issueDate: ISODate;
  /** Money on the line (§45: "Money on the line" is one of the five columns). */
  demand: number;
  interestClaimed: number;
  penaltyProposed: number;
  taxType: 'CGST' | 'SGST' | 'IGST' | 'CESS' | 'mixed';
  status: NoticeStatus;
  owner: string;
  replyDue: ISODate | null;
  hearingDate?: ISODate;
  orderRef?: string;
  appealable?: boolean;
  events: NoticeEvent[];
  documents: string[];
  /** §45: "the reason, not just the amount" must be captured. */
  ground: string;
}

export function replyDueDate(notice: { issueDate: ISODate; form: NoticeForm; extensionDays?: number }): ISODate {
  const stage = NOTICE_STAGES[notice.form].find((entry) => entry.stage === 'issued');
  const days = (stage?.replyDays ?? 30) + (notice.extensionDays ?? 0);
  return addDays(notice.issueDate, days);
}

/**
 * What the reply has to be built from. §45.1 ASMT-10: "a reply drafted from the
 * books, not prose" — so the register pulls the same figures the returns engine
 * computed, and flags where the notice disagrees with them.
 */
export function noticeDisagreement(
  notice: NoticeRecord,
  books: { period: string; liability: number; itc: number; paid: number },
): { agrees: boolean; gap: number; lines: string[] } {
  const claimed = round2(notice.demand + notice.interestClaimed + notice.penaltyProposed);
  const ourSide = round2(Math.max(0, books.liability - books.paid));
  const gap = round2(claimed - ourSide);
  const lines = [
    `Notice asks ₹${claimed.toLocaleString('en-IN')} for ${notice.period}; books show a net liability of ₹${ourSide.toLocaleString('en-IN')} (liability ${books.liability.toLocaleString('en-IN')} less paid ${books.paid.toLocaleString('en-IN')}).`,
    `ITC on our side for the period is ₹${books.itc.toLocaleString('en-IN')}; any reversal the notice assumes must be traceable to a rule code (§29.3 line 2871).`,
  ];
  if (notice.interestClaimed > 0) {
    lines.push(`Interest claimed ₹${notice.interestClaimed.toLocaleString('en-IN')} — recompute with interestFor() at the rate that applied then (SPEC-150 line 2838).`);
  }
  return { agrees: Math.abs(gap) < 1, gap, lines };
}

/**
 * Rule 21A exposure: consecutive missed monthly / quarterly filings.
 * §28.4 line 2801 — surfaces as a red risk on the company card (F-12).
 */
export function rule21aRisk(input: {
  monthlyMissedConsecutive: number;
  quarterlyMissedConsecutive: number;
  compositionMonthsLate: number;
}): { level: 'none' | 'watch' | 'red'; reasons: string[] } {
  const reasons: string[] = [];
  if (input.monthlyMissedConsecutive >= RULE_21A.monthly.missed) {
    reasons.push(`${RULE_21A.monthly.label} — ${input.monthlyMissedConsecutive} missed.`);
  }
  if (input.quarterlyMissedConsecutive >= RULE_21A.quarterly.missed) {
    reasons.push(`${RULE_21A.quarterly.label} — ${input.quarterlyMissedConsecutive} missed.`);
  }
  if (input.compositionMonthsLate >= RULE_21A.composition.monthsLate) {
    reasons.push(`${RULE_21A.composition.label} — ${input.compositionMonthsLate} months late.`);
  }
  const watch =
    input.monthlyMissedConsecutive >= RULE_21A.monthly.missed - 2 ||
    input.quarterlyMissedConsecutive >= RULE_21A.quarterly.missed - 1 ||
    input.compositionMonthsLate >= RULE_21A.composition.monthsLate - 1;
  return { level: reasons.length ? 'red' : watch ? 'watch' : 'none', reasons };
}

/** Turnover for the slab test = taxable + exempt + exports, from the books (§22.6). */
export function aggregateTurnover(vouchers: Voucher[]): number {
  return round2(
    vouchers
      .filter((voucher) => !voucher.deleted && voucher.status !== 'draft')
      .reduce((sum, voucher) => sum + voucher.subtotal, 0),
  );
}

function fyStartYear(fyStart: ISODate): string {
  return fyStart.slice(0, 4);
}
