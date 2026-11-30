import type { ISODate } from '@/types/admin';
import type { Voucher } from '@/types/erp';
import { addDays, daysBetween } from './date';
import { nextVoucherNumber } from './gst';
import { round2 } from './money';

/**
 * Rule 88A / 88B set-off engine and the §25.5 reversal engine
 * (parity P-116, P-126 owner column, P-127).
 *
 * Sources in "D:/coder/ERP TALLY NEW COMMAND/blueprint-v2.txt":
 * - §24.2 tax heads incl. UTGST set-off difference .... lines 2440-2447
 * - §25.5 Table 5 reversals (Rules 37/37A/38/42/43, s.16(4), s.17(5)) lines 2534-2545
 * - §25.6 Table 6 set-off order (Rule 88A / 88B), SPEC-144 . lines 2547-2558
 * - §27.3 GSTR-3B table map (4B, 4D, section 6) ......... lines 2694-2710
 * - §28.5 late fee / interest engine cross-links ....... lines 2806-2816
 * - §29.3 reversal journal generation, rule codes → GSTR-9 tables lines 2868-2878
 * - Appendix D.1 head list and per-head set-off order .. lines 4369-4380
 * - §18.7 Rule 37 batch job at month close ............. line 2080
 */

/** The five payment heads plus cess, per Appendix D.1 (lines 4371-4378). */
export type SetoffHead = 'IGST' | 'CGST' | 'SGST' | 'UTGST' | 'CESS';

export const SETOFF_HEADS: SetoffHead[] = ['IGST', 'CGST', 'SGST', 'UTGST', 'CESS'];

export type HeadAmounts = Partial<Record<SetoffHead, number>>;

export function emptyHeads(): HeadAmounts {
  return { IGST: 0, CGST: 0, SGST: 0, UTGST: 0, CESS: 0 };
}

export function sumHeads(amounts: HeadAmounts): number {
  return round2(SETOFF_HEADS.reduce((sum, head) => sum + (amounts[head] ?? 0), 0));
}

export function addHeads(target: HeadAmounts, delta: HeadAmounts): HeadAmounts {
  const next: HeadAmounts = { ...target };
  for (const head of SETOFF_HEADS) next[head] = round2((next[head] ?? 0) + (delta[head] ?? 0));
  return next;
}

/**
 * Rule 88B override (§25.6 SPEC-144 line 2557): "Rule 88B (the government
 * notification that can override the order for a class of taxpayer) is therefore
 * a configuration object, not a code branch." The blueprint describes it ONLY as
 * that override knob — it does not describe an RCM-01 / K statement, so nothing
 * here asserts one (see `rule88BPosition`, which implements the difference
 * finding SPEC-144 actually asks for).
 */
export interface Rule88BOverride {
  enabled: boolean;
  /** Notification reference as printed on the screen; empty until seeded. */
  notificationRef?: string;
  /** Class of taxpayer the notification addresses. */
  appliesTo?: string;
  /** Replacement order, credit head → liability heads in the order they may be used. */
  order?: Partial<Record<SetoffHead, SetoffHead[]>>;
  /** Verified-on date for the notification row (§28.4 line 2794 uses verified_on). */
  verifiedOn?: ISODate;
}

/** §25.6 Table 6 verbatim, as data (lines 2549-2556, Appendix D.1 lines 4371-4376). */
export const DEFAULT_SET_OFF_ORDER: {
  step: number;
  creditHead: SetoffHead;
  appliesTo: SetoffHead[];
  constraint: string;
}[] = [
  {
    step: 1,
    creditHead: 'IGST',
    appliesTo: ['IGST', 'CGST', 'SGST', 'UTGST'],
    constraint: 'SGST cannot be used against CGST or vice versa (§25.6 line 2551).',
  },
  {
    step: 2,
    creditHead: 'CGST',
    appliesTo: ['CGST', 'SGST', 'UTGST'],
    constraint: 'CGST, then SGST/UTGST as balance (§25.6 line 2552).',
  },
  {
    step: 3,
    creditHead: 'SGST',
    appliesTo: ['SGST'],
    constraint:
      '§25.6 line 2553 says "SGST, then CGST as balance (per state permission)" while line 2551 forbids SGST against CGST. The forbidden reading is the default; the permission flag below unlocks it.',
  },
  {
    step: 4,
    creditHead: 'UTGST',
    appliesTo: ['UTGST', 'IGST'],
    constraint: 'UTGST is not interchangeable with SGST (§25.6 line 2554); the residual direction differs, which is why UTGST is its own head (§24.2 line 2442).',
  },
  {
    step: 5,
    creditHead: 'CESS',
    appliesTo: ['CESS'],
    constraint: 'cess credit against cess only, a separate ledger with its own refund path (§25.6 line 2555).',
  },
];

export interface SetoffInput {
  /** Output liability per head for the period, after ITC. */
  output: HeadAmounts;
  /** Electronic credit ledger balance per head. */
  itcl: HeadAmounts;
  /** Interest per head — cash-only per §25.6 step 6 (line 2556). */
  interest?: HeadAmounts;
  /** Late fee per head — cash-only per §25.6 step 6. */
  penalty?: HeadAmounts;
  /** §25.6 line 2553 "(per state permission)". */
  allowSgstToCgst?: boolean;
  rule88B?: Rule88BOverride;
  /**
   * The head a CGST-residual may NOT jump to. Kept as a set so the screen can
   * show the direction it refused, which is the whole point of P-116.
   */
}

export interface SetoffAllocation {
  step: number;
  creditHead: SetoffHead;
  liabilityHead: SetoffHead;
  amount: number;
  rule: string;
}

export interface SetoffCashRow {
  head: SetoffHead;
  kind: 'interest' | 'late_fee' | 'tax';
  amount: number;
  rule: string;
}

export interface SetoffResult {
  allocations: SetoffAllocation[];
  /** Liability left after the credit ledger, per head. */
  liabilityAfterCredit: HeadAmounts;
  /** Cash requirement per head, split in the s.49(5) order. */
  cash: SetoffCashRow[];
  cashTotal: number;
  itclOpening: HeadAmounts;
  itclClosing: HeadAmounts;
  itclUtilised: HeadAmounts;
  /** Directions the engine refused, with the citation, so the UI can show them. */
  prohibited: { from: SetoffHead; to: SetoffHead; reason: string }[];
  notes: string[];
}

/**
 * §25.6 Table 6 set-off ladder.
 *
 * Order of appropriation is: interest, then tax (§25.6 line 2556 citing s.49(5)),
 * and interest / late fee are met from cash — the credit ledger is applied to tax
 * only. [ASSUMED] The blueprint states the cash-first order for interest and
 * late fee but does not spell out "ITCL cannot pay interest"; it is implied by
 * line 2556 grouping them with the challan, and is labelled here rather than
 * asserted.
 */
export function setoffLedger(input: SetoffInput): SetoffResult {
  const remaining = { ...emptyHeads(), ...input.itcl };
  const liability: HeadAmounts = { ...emptyHeads(), ...input.output };
  const allocations: SetoffAllocation[] = [];
  const prohibited: { from: SetoffHead; to: SetoffHead; reason: string }[] = [];
  const notes: string[] = [];
  const opening = { ...emptyHeads(), ...input.itcl };

  const ladder = DEFAULT_SET_OFF_ORDER.map((row) => {
    const override = input.rule88B?.enabled ? input.rule88B.order?.[row.creditHead] : undefined;
    if (override) {
      notes.push(
        `Rule 88B override applied to ${row.creditHead} credit (order ${override.join(' → ')}${
          input.rule88B?.notificationRef ? `, ${input.rule88B.notificationRef}` : ', notification reference not seeded'
        }) — §25.6 SPEC-144 line 2557 treats this as configuration.`,
      );
      return { ...row, appliesTo: override };
    }
    return row;
  });

  for (const step of ladder) {
    const targets = [...step.appliesTo];
    if (step.creditHead === 'SGST' && input.allowSgstToCgst && !targets.includes('CGST')) {
      targets.push('CGST');
      notes.push('SGST → CGST permitted by the state-permission flag (§25.6 line 2553).');
    }
    if (step.creditHead === 'SGST' && !input.allowSgstToCgst) {
      prohibited.push({
        from: 'SGST',
        to: 'CGST',
        reason: '§25.6 line 2551: "SGST cannot be used against CGST or vice versa".',
      });
    }
    if (step.creditHead === 'UTGST') {
      prohibited.push({
        from: 'UTGST',
        to: 'SGST',
        reason: '§25.6 line 2554: "UTGST is not interchangeable with SGST for the same taxpayer".',
      });
    }
    for (const head of targets) {
      const available = round2(remaining[step.creditHead] ?? 0);
      const owed = round2(liability[head] ?? 0);
      if (available <= 0 || owed <= 0) continue;
      const amount = round2(Math.min(available, owed));
      remaining[step.creditHead] = round2(available - amount);
      liability[head] = round2(owed - amount);
      allocations.push({
        step: step.step,
        creditHead: step.creditHead,
        liabilityHead: head,
        amount,
        rule: `§25.6 step ${step.step} · ${step.constraint}`,
      });
    }
  }

  // Step 6 (§25.6 line 2556): cash, appropriated interest and late fee before tax.
  const cash: SetoffCashRow[] = [];
  const interest = { ...emptyHeads(), ...input.interest };
  const penalty = { ...emptyHeads(), ...input.penalty };
  for (const head of SETOFF_HEADS) {
    const interestDue = round2(interest[head] ?? 0);
    if (interestDue > 0) {
      cash.push({ head, kind: 'interest', amount: interestDue, rule: 's.49(5) order of appropriation: interest, then tax (§25.6 line 2556)' });
    }
    const feeDue = round2(penalty[head] ?? 0);
    if (feeDue > 0) {
      cash.push({ head, kind: 'late_fee', amount: feeDue, rule: 'late fee paid in cash before tax (§25.6 line 2556, §28.5 lines 2810-2814)' });
    }
    const taxDue = round2(liability[head] ?? 0);
    if (taxDue > 0) {
      cash.push({ head, kind: 'tax', amount: taxDue, rule: 'residual tax in cash, per challan (§25.6 step 6, line 2556)' });
      liability[head] = 0;
    }
  }

  const itclUtilised = { ...emptyHeads() };
  for (const head of SETOFF_HEADS) {
    itclUtilised[head] = round2((opening[head] ?? 0) - (remaining[head] ?? 0));
  }

  return {
    allocations,
    liabilityAfterCredit: liability,
    cash,
    cashTotal: round2(cash.reduce((sum, row) => sum + row.amount, 0)),
    itclOpening: opening,
    itclClosing: remaining,
    itclUtilised,
    prohibited,
    notes,
  };
}

/**
 * SPEC-144 (line 2557): "when the portal's own utilisation differs the
 * difference is a finding the CA needs to see". `rule88BPosition` is that
 * bridge statement: our computed allocation against the portal-reported
 * utilisation of the credit ledger, per head.
 *
 * NOTE: the work-stream brief mentioned an "RCM-01/K statement" here. The
 * blueprint contains no RCM-01 form and no K statement (§25.6 lines 2547-2558
 * describe Rule 88B only as a configuration override), so this function does not
 * pretend otherwise.
 */
export interface Rule88BPositionInput {
  /** Our allocation per credit head, from `setoffLedger().itclUtilised`. */
  computed: HeadAmounts;
  /** Portal / GSTR-3B Table 6 utilisation per head, if the user has it. */
  portal?: HeadAmounts;
  /** Demand raised (DRC-01 / DRC-07) per head, where a notice exists. */
  demand?: HeadAmounts;
  /** Credit ledger balance left after the period (§29.1 ceiling context). */
  closingBalance?: HeadAmounts;
}

export interface Rule88BFinding {
  head: SetoffHead;
  computed: number;
  portal: number | null;
  difference: number | null;
  demand: number;
  closingBalance: number;
  severity: 'clean' | 'finding' | 'demand';
  note: string;
}

export function rule88BPosition(input: Rule88BPositionInput): {
  rows: Rule88BFinding[];
  totalDifference: number;
  hasFindings: boolean;
} {
  const rows: Rule88BFinding[] = SETOFF_HEADS.map((head) => {
    const computed = round2(input.computed[head] ?? 0);
    const portal = input.portal ? round2(input.portal[head] ?? 0) : null;
    const difference = portal === null ? null : round2(computed - portal);
    const demand = round2(input.demand?.[head] ?? 0);
    const closingBalance = round2(input.closingBalance?.[head] ?? 0);
    const severity: Rule88BFinding['severity'] =
      demand > 0 ? 'demand' : difference !== null && Math.abs(difference) >= 0.01 ? 'finding' : 'clean';
    return {
      head,
      computed,
      portal,
      difference,
      demand,
      closingBalance,
      severity,
      note:
        severity === 'demand'
          ? 'A demand sits against this head — §27.5 line 2730 says GSTR-9 Table 9 must tie to cash and credit ledger movements including DRC-03 amounts paid.'
          : severity === 'finding'
            ? 'Our utilisation disagrees with the portal — SPEC-144 (line 2557) records this as a finding, not a rounding artefact.'
            : 'Ledger and portal agree.',
    };
  });
  const totalDifference = round2(
    rows.reduce((sum, row) => sum + Math.abs(row.difference ?? 0), 0),
  );
  return { rows, totalDifference, hasFindings: rows.some((row) => row.severity !== 'clean') };
}

/* ------------------------------------------------------------------ *
 * §25.5 Table 5 — reversal rules                                      *
 * ------------------------------------------------------------------ */

/** Rule codes exactly as §29.3 lines 2871-2877 names them, plus Rule 39 and s.16(4). */
export type ReversalRuleCode =
  | 'R37'
  | 'R37A-unpaid'
  | 'R38-scheme-switch'
  | 'R39-undeclared'
  | 'R42-ratio'
  | 'R42-attributed'
  | 'R43-capital'
  | 'S17(5)-vehicle'
  | 'S17(5)-food'
  | 'S17(5)-works-contract'
  | 'S17(5)-sample'
  | 'S17(5)-personal'
  | 'S17(5)-insurance'
  | 'S17(5)-alcohol'
  | 'S17(5)-health-club'
  | 'S16(4)-time-bar';

/** §29.3 table (lines 2869-2877): rule code → GSTR-9 destination + reclaim path. */
export const RULE_CODE_DESTINATION: Record<ReversalRuleCode, { gstr9Table: string; reclaimTable: string | null; reclaim: string }> = {
  R37: { gstr9Table: '7A', reclaimTable: '6H', reclaim: 'reclaim requires proof the supplier received the tax portion (§29.3 line 2874)' },
  'R37A-unpaid': { gstr9Table: '7A', reclaimTable: '6H', reclaim: '§29.3 line 2874; §25.5 line 2542 "reclaimed on payment"' },
  'R38-scheme-switch': { gstr9Table: '7E', reclaimTable: null, reclaim: '§29.3 line 2875 — credit on stock at the switch date, 60/180-day windows' },
  'R39-undeclared': { gstr9Table: '7F', reclaimTable: null, reclaim: '[ASSUMED] §27.5 line 2728 lists Rule 39 among the Table 7 rows 7A–7E but §29.3 has no rule code for it; 7F is a placeholder until the live schema is pinned (Appendix K.2 line 5032).' },
  'R42-ratio': { gstr9Table: '7B', reclaimTable: '6H', reclaim: 'Rule 42(2)/(3) when an exempt supply becomes taxable (§29.3 line 2871)' },
  'R42-attributed': { gstr9Table: '7C', reclaimTable: '6H', reclaim: '§29.3 line 2871' },
  'R43-capital': { gstr9Table: '7D', reclaimTable: null, reclaim: 'recomputed on change of use, 5% per month over 60 months (§29.3 line 2872)' },
  'S17(5)-vehicle': { gstr9Table: '7E', reclaimTable: null, reclaim: '§29.3 line 2876 — "other", no reclaim path' },
  'S17(5)-food': { gstr9Table: '7E', reclaimTable: null, reclaim: '§29.3 line 2876' },
  'S17(5)-works-contract': { gstr9Table: '7E', reclaimTable: null, reclaim: '§29.3 line 2876' },
  'S17(5)-sample': { gstr9Table: '7E', reclaimTable: null, reclaim: '§29.3 line 2876' },
  'S17(5)-personal': { gstr9Table: '7E', reclaimTable: null, reclaim: '§29.3 line 2876' },
  'S17(5)-insurance': { gstr9Table: '7E', reclaimTable: null, reclaim: '§25.5 line 2545 lists life & health insurance on the blocked list' },
  'S17(5)-alcohol': { gstr9Table: '7E', reclaimTable: null, reclaim: '§25.5 line 2545 lists alcohol for human consumption' },
  'S17(5)-health-club': { gstr9Table: '7E', reclaimTable: null, reclaim: '§25.5 line 2545 lists health club / aesthetics' },
  'S16(4)-time-bar': { gstr9Table: 'disclosure only', reclaimTable: null, reclaim: '§29.3 line 2877 — "disclosure, not a table row"; §25.5 line 2543' },
};

export const REVERSAL_RULE_LABEL: Record<ReversalRuleCode, string> = {
  R37: 'Rule 37 — invoice unpaid 180 days from the date of supply',
  'R37A-unpaid': 'Rule 37A — credit/debit-note equivalent unpaid',
  'R38-scheme-switch': 'Rule 38 — composition ↔ regular scheme switch',
  'R39-undeclared': 'Rule 39 — supplies not declared',
  'R42-ratio': 'Rule 42 — common credit pro-rata on exempt / non-business turnover',
  'R42-attributed': 'Rule 42 — credit attributed wholly to exempt / non-business supplies',
  'R43-capital': 'Rule 43 — capital goods, 5% per completed month over 60 months',
  'S17(5)-vehicle': 's.17(5) — motor vehicles (except resale / transport / passenger training)',
  'S17(5)-food': 's.17(5) — food & beverages',
  'S17(5)-works-contract': 's.17(5) — works construction on immovable property other than plant & machinery',
  'S17(5)-sample': 's.17(5) — free / disposal samples',
  'S17(5)-personal': 's.17(5) — personal use',
  'S17(5)-insurance': 's.17(5) — life and health insurance',
  'S17(5)-alcohol': 's.17(5) — alcohol for human consumption',
  'S17(5)-health-club': 's.17(5) — health club / aesthetics',
  'S16(4)-time-bar': 's.16(4) — credit past 30 November after the FY (or the GSTR-9 date if earlier)',
};

/** Ledger name the reversal journal debits (§25.5 line 2545 "classify at the ledger level"). */
export function reversalLedgerName(rule: ReversalRuleCode): string {
  return `ITC Reversed (${rule})`;
}

export interface ReversalJournalDraft {
  key: string;
  head: SetoffHead;
  debitLedger: string;
  creditLedger: string;
  amount: number;
  rule: ReversalRuleCode;
  narration: string;
}

export interface ReversalDraft {
  id: string;
  rule: ReversalRuleCode;
  label: string;
  gstr9Table: string;
  reclaimTable: string | null;
  /** 3B destination per §27.3 line 2706 — 4B(1) is Rules 38/42/43 + s.17(5). */
  gstr3bSection: string;
  period: string;
  from: ISODate;
  to: ISODate;
  taxableBasis: number;
  amounts: HeadAmounts;
  total: number;
  voucherIds: string[];
  voucherNumbers: string[];
  /** SPEC-150 (line 2818): every computed amount carries its formula and inputs. */
  formula: string;
  inputs: { label: string; value: string }[];
  journals: ReversalJournalDraft[];
  /** For R37/37A: the reclaim draft that posts once payment is proved (§25.5 line 2542). */
  reclaimEvidence?: string;
}

const OUTPUT_LEDGER: Record<SetoffHead, string> = {
  IGST: 'Output IGST',
  CGST: 'Output CGST',
  SGST: 'Output SGST',
  UTGST: 'Output UTGST',
  CESS: 'Output Cess',
};

/** Turn per-head amounts into the two-line journals the reducer can post. */
export function journalsFor(
  rule: ReversalRuleCode,
  amounts: HeadAmounts,
  narration: string,
): ReversalJournalDraft[] {
  const journals: ReversalJournalDraft[] = [];
  for (const head of SETOFF_HEADS) {
    const amount = round2(amounts[head] ?? 0);
    if (amount <= 0) continue;
    journals.push({
      key: `${rule}-${head}`,
      head,
      debitLedger: reversalLedgerName(rule),
      creditLedger: OUTPUT_LEDGER[head],
      amount,
      rule,
      narration,
    });
  }
  return journals;
}

/**
 * Rule 42 common-credit ratio (§25.5 line 2538).
 *
 * "common credit: credit × exempt_turnover ÷ total_turnover for the period,
 * computed monthly on the accumulated annual figures ... Excludes zero-rated
 * supplies from the numerator (only exempt counts)".
 */
export function rule42CommonCredit(input: {
  commonCredit: HeadAmounts;
  exemptTurnover: number;
  totalTurnover: number;
}): { amounts: HeadAmounts; ratio: number; formula: string } {
  const ratio = input.totalTurnover > 0 ? input.exemptTurnover / input.totalTurnover : 0;
  const amounts: HeadAmounts = {};
  for (const head of SETOFF_HEADS) {
    amounts[head] = round2((input.commonCredit[head] ?? 0) * ratio);
  }
  return {
    amounts,
    ratio,
    formula: `common credit × (exempt turnover ${input.exemptTurnover} ÷ total turnover ${input.totalTurnover}) = ${(ratio * 100).toFixed(2)}% (§25.5 line 2538; zero-rated excluded from the numerator)`,
  };
}

/**
 * Rule 43 capital-goods reversal (§25.5 line 2540, §29.3 line 2872):
 * `credit × (1 − n/60)`, n = completed months from the date of the tax invoice,
 * 5% per month. TC-235 / line 2892 test months 0 / 1 / 12 / 59 / 60.
 */
export function rule43RetainedRatio(completedMonths: number): number {
  const n = Math.max(0, Math.floor(completedMonths));
  if (n >= 60) return 0; // §25.5 line 2540 — 5% per month over 60 months
  return round2(1 - n / 60);
}

export function completedMonthsBetween(from: ISODate, to: ISODate): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  let months = (ty - fy) * 12 + (tm - fm);
  if (td < fd) months -= 1;
  return Math.max(0, months);
}

/** §25.5 line 2542 / §18.7 line 2080 — the 180-day clock on a supplier invoice. */
export const RULE37_WINDOW_DAYS = 180;

export function rule37DueDate(invoiceDate: ISODate): ISODate {
  return addDays(invoiceDate, RULE37_WINDOW_DAYS);
}

/**
 * Boundary semantics for "unpaid 180 days from its date of supply".
 *
 * The blueprint words the trigger as unpaid AT 180 days (§25.5 line 2542) but
 * TC-235 (line 2577) and the §29 regression list (line 2892) test "at day
 * 180/181", i.e. they expect the pair to behave differently. Both readings are
 * therefore selectable; `inclusive` (the literal wording of line 2542) is the
 * default and the screen prints which one produced the number, per SPEC-150.
 */
export function isRule37Reversible(input: {
  invoiceDate: ISODate;
  asOf: ISODate;
  paidDate?: ISODate;
  boundary?: 'inclusive' | 'exclusive';
}): { reversable: boolean; daysOutstanding: number; due: ISODate; reclaimed: boolean } {
  const boundary = input.boundary ?? 'inclusive';
  const days = daysBetween(input.invoiceDate, input.asOf);
  const due = rule37DueDate(input.invoiceDate);
  const threshold = boundary === 'inclusive' ? RULE37_WINDOW_DAYS : RULE37_WINDOW_DAYS + 1;
  const unpaidAtDue =
    !input.paidDate || (boundary === 'inclusive' ? input.paidDate > due : input.paidDate > due);
  return {
    reversable: days >= threshold && unpaidAtDue,
    daysOutstanding: days,
    due,
    reclaimed: Boolean(input.paidDate && input.paidDate <= input.asOf),
  };
}

/** Interest basis used for a Rule 37 reversal. */
export const RULE37_INTEREST_RATE = 18; // s.50(1), §28.5 line 2812
/**
 * UNCONFIRMED: §25.5 line 2542 says the reversal is "added to the tax with
 * interest" but names no rate and no start date. The 15-days-after-180 grace and
 * the rate are not in the blueprint, so 18% p.a. from day 181 (s.50(1), §28.5
 * line 2812) is used and flagged on every draft that applies it.
 */
export const RULE37_INTEREST_UNCONFIRMED =
  'UNCONFIRMED: the blueprint gives no Rule 37 interest rate or start date (§25.5 line 2542). 18% p.a. under s.50(1) from the day after the 180-day window is applied and shown as such.';

export function rule37Interest(itc: number, from: ISODate, to: ISODate): number {
  const days = Math.max(0, daysBetween(from, to));
  return round2((itc * RULE37_INTEREST_RATE * days) / 36500);
}

/* ------------------------------------------------------------------ *
 * Draft builders                                                      *
 * ------------------------------------------------------------------ */

function headSplitFromVouchers(vouchers: Voucher[]): HeadAmounts {
  const heads = emptyHeads();
  for (const voucher of vouchers) {
    heads.IGST = round2((heads.IGST ?? 0) + voucher.igst);
    heads.CGST = round2((heads.CGST ?? 0) + voucher.cgst);
    heads.SGST = round2((heads.SGST ?? 0) + voucher.sgst);
  }
  return heads;
}

export interface Rule37DraftInput {
  period: string;
  from: ISODate;
  to: ISODate;
  /** Purchase vouchers whose supplier is unpaid past the window. */
  unpaid: { voucher: Voucher; invoiceDate: ISODate; paidDate?: ISODate }[];
  asOf: ISODate;
  boundary?: 'inclusive' | 'exclusive';
  interestRate?: number;
}

/**
 * P-127 Rule 37 / 37A drafts, one journal per (period, rule) per §29.3 line 2869
 * ("the generator produces one journal per (company, period, rule) with the
 * source voucher list attached, the computed amount, and the rule code as a
 * first-class field").
 */
export function rule37Drafts(input: Rule37DraftInput): ReversalDraft[] {
  const unpaid = input.unpaid.filter(
    (entry) =>
      isRule37Reversible({
        invoiceDate: entry.invoiceDate,
        asOf: input.asOf,
        paidDate: entry.paidDate,
        boundary: input.boundary,
      }).reversable,
  );
  if (unpaid.length === 0) return [];
  const amounts = headSplitFromVouchers(unpaid.map((entry) => entry.voucher));
  const total = sumHeads(amounts);
  const dueWorst = unpaid.reduce(
    (latest, entry) => (rule37DueDate(entry.invoiceDate) > latest ? rule37DueDate(entry.invoiceDate) : latest),
    rule37DueDate(unpaid[0].invoiceDate),
  );
  const interest = rule37Interest(total, dueWorst, input.asOf);
  const rule: ReversalRuleCode = unpaid.some((entry) => entry.voucher.type === 'credit_note' || entry.voucher.type === 'debit_note')
    ? 'R37A-unpaid'
    : 'R37';
  const destination = RULE_CODE_DESTINATION[rule];
  return [
    {
      id: `rev-${rule}-${input.period}`,
      rule,
      label: REVERSAL_RULE_LABEL[rule],
      gstr9Table: destination.gstr9Table,
      reclaimTable: destination.reclaimTable,
      gstr3bSection: '4B(2) other reversal (§27.3 line 2706)',
      period: input.period,
      from: input.from,
      to: input.to,
      taxableBasis: round2(unpaid.reduce((sum, entry) => sum + entry.voucher.subtotal, 0)),
      amounts,
      total,
      voucherIds: unpaid.map((entry) => entry.voucher.id),
      voucherNumbers: unpaid.map((entry) => entry.voucher.number),
      formula: `${REVERSAL_RULE_LABEL[rule]}: ITC availed ${total} reversed${interest > 0 ? ` + interest ${interest}` : ''} (§25.5 line 2542). Interest: ${RULE37_INTEREST_UNCONFIRMED}`,
      inputs: [
        { label: 'Unpaid invoices', value: String(unpaid.length) },
        { label: 'Window', value: `${RULE37_WINDOW_DAYS} days (§25.5 line 2542)` },
        { label: 'Boundary reading', value: (input.boundary ?? 'inclusive') === 'inclusive' ? 'reverses at day 180 (line 2542 wording)' : 'reverses at day 181 (TC-235 pair)' },
        { label: 'Latest 180-day date', value: dueWorst },
        { label: 'Interest rate', value: `${input.interestRate ?? RULE37_INTEREST_RATE}% p.a. — s.50(1) §28.5 line 2812 (UNCONFIRMED for this rule)` },
        { label: 'Interest', value: String(interest) },
      ],
      journals: journalsFor(rule, amounts, `Rule 37/37A reversal · ${input.period}`),
      reclaimEvidence: 'Reclaim posts to 6H only with proof the supplier received the tax portion (§25.5 line 2542, §29.3 line 2874).',
    },
  ];
}

export interface Rule42DraftInput {
  period: string;
  from: ISODate;
  to: ISODate;
  /** Credit attributable partly to exempt / non-business supplies. */
  commonCredit: HeadAmounts;
  exemptTurnover: number;
  totalTurnover: number;
  /** Credit used wholly for exempt / non-business supplies → full reversal. */
  attributed?: { label: string; amounts: HeadAmounts }[];
  voucherIds?: string[];
  voucherNumbers?: string[];
}

/** Rule 42 monthly reversal feeding GSTR-9 7A–7E (TC-281, line 2751). */
export function rule42Draft(input: Rule42DraftInput): ReversalDraft[] {
  const { amounts, ratio, formula } = rule42CommonCredit(input);
  const drafts: ReversalDraft[] = [];
  const commonTotal = sumHeads(amounts);
  if (commonTotal > 0) {
    drafts.push({
      id: `rev-R42-ratio-${input.period}`,
      rule: 'R42-ratio',
      label: REVERSAL_RULE_LABEL['R42-ratio'],
      gstr9Table: RULE_CODE_DESTINATION['R42-ratio'].gstr9Table,
      reclaimTable: RULE_CODE_DESTINATION['R42-ratio'].reclaimTable,
      gstr3bSection: '4B(1) as per Rules 38/42/43 and s.17(5) (§27.3 line 2706)',
      period: input.period,
      from: input.from,
      to: input.to,
      taxableBasis: input.totalTurnover,
      amounts,
      total: commonTotal,
      voucherIds: input.voucherIds ?? [],
      voucherNumbers: input.voucherNumbers ?? [],
      formula,
      inputs: [
        { label: 'Common credit', value: String(sumHeads(input.commonCredit)) },
        { label: 'Exempt turnover', value: String(input.exemptTurnover) },
        { label: 'Total turnover', value: String(input.totalTurnover) },
        { label: 'Ratio', value: `${(ratio * 100).toFixed(4)}%` },
        { label: 'Basis', value: 'accumulated annual figures, computed monthly (§25.5 line 2538)' },
      ],
      journals: journalsFor('R42-ratio', amounts, `Rule 42 pro-rata reversal · ${input.period}`),
    });
  }
  for (const attributed of input.attributed ?? []) {
    const total = sumHeads(attributed.amounts);
    if (total <= 0) continue;
    drafts.push({
      id: `rev-R42-attributed-${input.period}-${attributed.label}`,
      rule: 'R42-attributed',
      label: `${REVERSAL_RULE_LABEL['R42-attributed']} · ${attributed.label}`,
      gstr9Table: RULE_CODE_DESTINATION['R42-attributed'].gstr9Table,
      reclaimTable: RULE_CODE_DESTINATION['R42-attributed'].reclaimTable,
      gstr3bSection: '4B(1) (§27.3 line 2706)',
      period: input.period,
      from: input.from,
      to: input.to,
      taxableBasis: 0,
      amounts: attributed.amounts,
      total,
      voucherIds: [],
      voucherNumbers: [attributed.label],
      formula: 'attributed credit: full reversal when used wholly for exempt / non-business supplies (§25.5 line 2538)',
      inputs: [
        { label: 'Attributed to', value: attributed.label },
        { label: 'Credit reversed', value: String(total) },
      ],
      journals: journalsFor('R42-attributed', attributed.amounts, `Rule 42 attributed reversal · ${attributed.label}`),
    });
  }
  return drafts;
}

export interface Rule43DraftInput {
  period: string;
  from: ISODate;
  to: ISODate;
  capitalGoods: { label: string; invoiceDate: ISODate; itc: HeadAmounts; voucherId?: string }[];
  asOf: ISODate;
}

/** Rule 43 capital-goods reversal, 5% per completed month over 60 months. */
export function rule43Drafts(input: Rule43DraftInput): ReversalDraft[] {
  return input.capitalGoods
    .map((goods): ReversalDraft | null => {
      const months = completedMonthsBetween(goods.invoiceDate, input.asOf);
      const retained = rule43RetainedRatio(months);
      const amounts: HeadAmounts = {};
      for (const head of SETOFF_HEADS) {
        amounts[head] = round2((goods.itc[head] ?? 0) * (1 - retained));
      }
      const total = sumHeads(amounts);
      if (total <= 0) return null;
      return {
        id: `rev-R43-${input.period}-${goods.label}`,
        rule: 'R43-capital',
        label: `${REVERSAL_RULE_LABEL['R43-capital']} · ${goods.label}`,
        gstr9Table: RULE_CODE_DESTINATION['R43-capital'].gstr9Table,
        reclaimTable: RULE_CODE_DESTINATION['R43-capital'].reclaimTable,
        gstr3bSection: '4B(1) (§27.3 line 2706)',
        period: input.period,
        from: input.from,
        to: input.to,
        taxableBasis: 0,
        amounts,
        total,
        voucherIds: goods.voucherId ? [goods.voucherId] : [],
        voucherNumbers: [goods.label],
        formula: `credit × (1 − n/60) with n = ${months} completed months → retained ${(retained * 100).toFixed(2)}% (§25.5 line 2540)`,
        inputs: [
          { label: 'Asset', value: goods.label },
          { label: 'Tax invoice date', value: goods.invoiceDate },
          { label: 'Completed months', value: `${months} of 60` },
          { label: 'Retained ratio', value: `${(retained * 100).toFixed(2)}%` },
          { label: 'Reversed', value: String(total) },
        ],
        journals: journalsFor('R43-capital', amounts, `Rule 43 capital-goods reversal · ${goods.label}`),
      };
    })
    .filter((draft) => draft !== null);
}

/** s.17(5) blocked-list reversal — "no credit at all" (§25.5 line 2545). */
export function blockedCreditDraft(input: {
  period: string;
  from: ISODate;
  to: ISODate;
  rule: ReversalRuleCode;
  amounts: HeadAmounts;
  voucherIds: string[];
  voucherNumbers: string[];
  subsection?: string;
}): ReversalDraft | null {
  const total = sumHeads(input.amounts);
  if (total <= 0) return null;
  const destination = RULE_CODE_DESTINATION[input.rule];
  return {
    id: `rev-${input.rule}-${input.period}`,
    rule: input.rule,
    label: REVERSAL_RULE_LABEL[input.rule],
    gstr9Table: destination.gstr9Table,
    reclaimTable: destination.reclaimTable,
    gstr3bSection: '4B(1) as per s.17(5) (§27.3 line 2706)',
    period: input.period,
    from: input.from,
    to: input.to,
    taxableBasis: 0,
    amounts: input.amounts,
    total,
    voucherIds: input.voucherIds,
    voucherNumbers: input.voucherNumbers,
    formula: `s.17(5) blocked credit — no credit at all; classify at the ledger level so it is never claimed by mistake (§25.5 line 2545)${input.subsection ? ` · ${input.subsection}` : ''}`,
    inputs: [
      { label: 'Sub-section', value: input.subsection ?? '§25.5 line 2545 blocked list' },
      { label: 'Credit reversed', value: String(total) },
    ],
    journals: journalsFor(input.rule, input.amounts, `s.17(5) blocked ITC · ${input.period}`),
  };
}

/**
 * Rule 38 scheme switch. §25.5 line 2541: "credit on inputs held in stock on the
 * switch date is reversed (60-day window); capital goods get a
 * 180-day/remaining-life treatment".
 */
export function rule38Draft(input: {
  period: string;
  from: ISODate;
  to: ISODate;
  switchDate: ISODate;
  stockCredit: HeadAmounts;
  capitalCredit?: HeadAmounts;
  remainingLifeMonths?: number;
}): ReversalDraft | null {
  const amounts = { ...emptyHeads(), ...input.stockCredit };
  if (input.capitalCredit && input.remainingLifeMonths !== undefined) {
    const retained = rule43RetainedRatio(input.remainingLifeMonths);
    for (const head of SETOFF_HEADS) {
      amounts[head] = round2((amounts[head] ?? 0) + (input.capitalCredit[head] ?? 0) * (1 - retained));
    }
  }
  const total = sumHeads(amounts);
  if (total <= 0) return null;
  const destination = RULE_CODE_DESTINATION['R38-scheme-switch'];
  return {
    id: `rev-R38-${input.period}`,
    rule: 'R38-scheme-switch',
    label: REVERSAL_RULE_LABEL['R38-scheme-switch'],
    gstr9Table: destination.gstr9Table,
    reclaimTable: destination.reclaimTable,
    gstr3bSection: '4B(1) as per Rule 38 (§27.3 line 2706)',
    period: input.period,
    from: input.from,
    to: input.to,
    taxableBasis: 0,
    amounts,
    total,
    voucherIds: [],
    voucherNumbers: [],
    formula: 'stock credit reversed on the switch date (60-day window); capital goods on the 180-day / remaining-life treatment (§25.5 line 2541)',
    inputs: [
      { label: 'Switch date', value: input.switchDate },
      { label: 'Stock credit', value: String(sumHeads(input.stockCredit)) },
      { label: 'Capital credit', value: String(sumHeads(input.capitalCredit ?? {})) },
      { label: 'Remaining months', value: String(input.remainingLifeMonths ?? 0) },
    ],
    journals: journalsFor('R38-scheme-switch', amounts, `Rule 38 scheme-switch reversal · ${input.period}`),
  };
}

/**
 * s.16(4) time-bar. §25.5 line 2543 and §28.6 line 2823: past 30 November after
 * the FY, or the GSTR-9 filing date if earlier — "no further claiming; the
 * reconciliation report shows the expiring buckets first".
 *
 * `fyEndYear` is the calendar year the financial year closes in, which is what `fyEndYearOf` returns
 * (October 2026 sits in FY 2026-27, so it answers 2027). The credit for that year dies on
 * 30 November 2027 — adding one here handed every workspace an extra year to claim credit the statute
 * had already taken away, and the workbench would have printed a wall a whole return cycle in the
 * future.
 */
export function s164Wall(fyEndYear: number, gstr9FiledOn?: ISODate): ISODate {
  const november = `${fyEndYear}-11-30` as ISODate;
  return gstr9FiledOn && gstr9FiledOn < november ? gstr9FiledOn : november;
}

export function timeBarredDraft(input: {
  period: string;
  from: ISODate;
  to: ISODate;
  fyEndYear: number;
  gstr9FiledOn?: ISODate;
  asOf: ISODate;
  amounts: HeadAmounts;
  voucherIds: string[];
  voucherNumbers: string[];
}): ReversalDraft | null {
  const wall = s164Wall(input.fyEndYear, input.gstr9FiledOn);
  if (input.asOf <= wall) return null;
  const total = sumHeads(input.amounts);
  if (total <= 0) return null;
  const destination = RULE_CODE_DESTINATION['S16(4)-time-bar'];
  return {
    id: `rev-S164-${input.period}`,
    rule: 'S16(4)-time-bar',
    label: REVERSAL_RULE_LABEL['S16(4)-time-bar'],
    gstr9Table: destination.gstr9Table,
    reclaimTable: destination.reclaimTable,
    gstr3bSection: '4D(2) ITC ineligible under s.16(4) (§27.3 line 2708)',
    period: input.period,
    from: input.from,
    to: input.to,
    taxableBasis: 0,
    amounts: input.amounts,
    total,
    voucherIds: input.voucherIds,
    voucherNumbers: input.voucherNumbers,
    formula: `credit claimed after the s.16(4) wall of ${wall} (§25.5 line 2543)`,
    inputs: [
      { label: 's.16(4) wall', value: wall },
      { label: 'Wall basis', value: input.gstr9FiledOn ? `GSTR-9 filed ${input.gstr9FiledOn}, earlier than 30 Nov ${fyEndYearLabel(input.fyEndYear - 1)}` : `30 November ${input.fyEndYear}` },
      { label: 'Credit expired', value: String(total) },
    ],
    journals: journalsFor('S16(4)-time-bar', input.amounts, `s.16(4) time-bar write-off · ${input.period}`),
  };
}

function fyEndYearLabel(year: number): string {
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
}

/**
 * Build the postable vouchers for a batch of drafts.
 *
 * The reducer's `voucher/create` posts a journal as line[0] debit / line[1]
 * credit only (src/lib/gst.ts lines 207-223), so each head is its own balanced
 * two-line journal rather than one multi-leg voucher. `nextVoucherNumber` is
 * re-run against the growing list so a batch never numbers twice.
 */
export function reversalDraftToVouchers(
  draft: ReversalDraft,
  existing: Voucher[],
  opts: { clientId: string; createdAt: string },
): Voucher[] {
  const created: Voucher[] = [];
  for (const journal of draft.journals) {
    const number = nextVoucherNumber([...existing, ...created], 'journal', journalDate(draft));
    created.push({
      id: `${draft.id}-${journal.head}`,
      clientId: opts.clientId,
      number,
      type: 'journal',
      date: journalDate(draft),
      partyName: draft.label,
      narration: `${journal.narration} · ${journal.head} ${journal.amount.toFixed(2)} · GSTR-9 ${draft.gstr9Table}`,
      lines: [
        { ledgerName: journal.debitLedger, taxable: journal.amount, gstRate: 0 },
        { ledgerName: journal.creditLedger, taxable: journal.amount, gstRate: 0 },
      ],
      subtotal: journal.amount,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: journal.amount,
      createdAt: opts.createdAt,
    });
  }
  return created;
}

function journalDate(draft: ReversalDraft): ISODate {
  return draft.to;
}

/** Sum a list of drafts per head, for the "total ITC reversed this period" KPI. */
export function totalsForDrafts(drafts: ReversalDraft[]): { amounts: HeadAmounts; total: number } {
  const amounts = emptyHeads();
  for (const draft of drafts) {
    for (const head of SETOFF_HEADS) {
      amounts[head] = round2((amounts[head] ?? 0) + (draft.amounts[head] ?? 0));
    }
  }
  return { amounts, total: sumHeads(amounts) };
}
