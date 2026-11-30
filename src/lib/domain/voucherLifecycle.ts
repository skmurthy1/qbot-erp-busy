// Voucher lifecycle rules (blueprint §17.4, P-075): an already-posted voucher is
// never silently overwritten — every re-post needs a reason, is counted in a
// version, and is blocked when the money would move across a financial-year or
// return boundary. Pure maths only, so the same rules guard the server action,
// the seeder and the tests.
import { financialYearLabel } from './date';
import type { ISODate } from './types';
import { round2 } from './money';

/** Anything shorter is a click, not a reason. Rule 18 / §17.4 wants an
 *  explanation a reviewer can act on years later. */
export const MIN_REASON_LENGTH = 5;

/** 'undo' is the returns register's mark-as-filed reversal (P-144) — the same rule,
 *  a named reason for taking something back. */
export type LifecycleAction = 'alter' | 'cancel' | 'undo';

export interface VoucherSnapshot {
  number: string;
  date: ISODate;
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  total: number;
  lineCount: number;
}

export interface GuardResult {
  ok: boolean;
  /** Why the write is refused; empty when ok. */
  message: string;
}

/** Reason text is mandatory and must say something. Returns the cleaned reason
 *  so callers store the same string they validated. */
export function checkReason(reason: string | null | undefined, action: LifecycleAction): GuardResult {
  const cleaned = (reason ?? '').trim().replace(/\s+/g, ' ');
  if (cleaned.length === 0) {
    const article = action.startsWith('u') ? 'An' : 'A';
    return { ok: false, message: `${article} ${action} reason is required — it is written to the audit trail.` };
  }
  if (cleaned.length < MIN_REASON_LENGTH) {
    return { ok: false, message: `Write a slightly longer ${action} reason (at least ${MIN_REASON_LENGTH} characters).` };
  }
  return { ok: true, message: cleaned };
}

/** Status gate. R1 knows `saved` and `cancelled`; the R2 lock/reversal statuses
 *  fall into the same refusal path so a future status cannot slip through. */
export function canApply(status: string, action: LifecycleAction): GuardResult {
  if (status === 'saved') return { ok: true, message: '' };
  if (status === 'cancelled') {
    return {
      ok: false,
      message:
        action === 'cancel'
          ? 'This voucher is already cancelled.'
          : 'A cancelled voucher cannot be altered — post a fresh voucher instead.',
    };
  }
  return { ok: false, message: `A voucher with status "${status}" cannot be ${action}ed in this release.` };
}

/** Books that are filed or closed must not be re-cut from inside the period.
 *  Moving a voucher to another FY would also vacate its number in the old
 *  series, which GSTR-1 Table 10 has to keep reporting. */
export function crossFinancialYearBlocker(oldDate: ISODate, newDate: ISODate): GuardResult {
  const before = financialYearLabel(oldDate);
  const after = financialYearLabel(newDate);
  if (before === after) return { ok: true, message: '' };
  return {
    ok: false,
    message: `An alteration cannot move a voucher from FY ${before} to FY ${after}. Cancel it and post a new voucher in ${after}.`,
  };
}

export interface TotalsDelta {
  subtotal: number;
  tax: number;
  total: number;
  lines: number;
}

export function totalsDelta(before: VoucherSnapshot, after: VoucherSnapshot): TotalsDelta {
  const taxOf = (v: VoucherSnapshot) => round2(v.cgst + v.sgst + v.igst + v.cess);
  return {
    subtotal: round2(after.subtotal - before.subtotal),
    tax: round2(taxOf(after) - taxOf(before)),
    total: round2(after.total - before.total),
    lines: after.lineCount - before.lineCount,
  };
}

/** Human-readable change list for the audit row and the voucher screen.
 *  Amounts are only quoted when they actually moved. */
export function describeChange(before: VoucherSnapshot, after: VoucherSnapshot): string[] {
  const out: string[] = [];
  if (before.date !== after.date) out.push(`date ${before.date} → ${after.date}`);
  if (before.number !== after.number) out.push(`number ${before.number} → ${after.number}`);
  if (before.lineCount !== after.lineCount) out.push(`lines ${before.lineCount} → ${after.lineCount}`);
  const delta = totalsDelta(before, after);
  if (delta.subtotal !== 0) out.push(`taxable ${signed(delta.subtotal)}`);
  if (delta.tax !== 0) out.push(`tax ${signed(delta.tax)}`);
  if (delta.total !== 0) out.push(`total ${signed(delta.total)}`);
  if (out.length === 0) out.push('no amount or line changed (reference / narration only)');
  return out;
}

function signed(value: number): string {
  return `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}`;
}
