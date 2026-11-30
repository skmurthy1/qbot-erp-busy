import type { ISODate, ISODateTime } from '@/types/admin';
import type { ChequeClearingStatus, ChequePayableAt, ChequeRef, ChequeReturnCode, ErpDataset, Voucher } from '@/types/erp';
import { activeVouchers } from './dataset';
import { round2 } from './money';

/**
 * P-179 — the state a cheque register shows. Everything except `stale` and `due`
 * is something an operator did; those two are what the calendar did to them, which
 * is why they are derived on read rather than saved.
 */
export type PdcStatus =
  | 'pending'
  | 'due'
  | 'presented'
  | 'cleared'
  | 'bounced'
  | 'stopped'
  | 'cancelled'
  | 'stale';

/**
 * §21.2 — a cheque is stale three months after its date. TC-120s assert 91 days,
 * so the count is inclusive of the issue date's own month plus the two after it.
 */
export const STALE_AFTER_DAYS = 91;

/**
 * States in which the money is still owed. A stopped cheque sits here: the
 * instrument is frozen, not settled, and the party's balance must not read as paid.
 */
export const OUTSTANDING_STATES: readonly PdcStatus[] = ['pending', 'due', 'presented', 'stopped', 'stale'];

export interface PdcRow {
  voucher: Voucher;
  chequeNumber: string;
  chequeDate: ISODate;
  daysToDue: number;
  status: PdcStatus;
  direction: 'in' | 'out';
  /** P-179 — at-par / at-holder / not-at-all / bearer / endorsement. */
  payableAt: ChequePayableAt;
  /** P-179 — the day the bank will effect it, once presented or cleared. */
  bankDate?: ISODate;
  /** P-179 — the reason captured against a stop-pay, a bounce or a cancellation. */
  reason?: string;
  reasonCode?: ChequeReturnCode;
  /** P-179 — how far past its own date the instrument has run, negative when it has not arrived. */
  daysPastDate: number;
  /** P-179 — false only once the bank has actually moved the money or the number is retired. */
  outstanding: boolean;
}

export function dayGap(from: ISODate, to: ISODate): number {
  return Math.round(
    (new Date(`${from}T00:00:00`).getTime() - new Date(`${to}T00:00:00`).getTime()) / 86_400_000,
  );
}

/**
 * P-179 — what the words on the cheque mean, in the sentence the register shows.
 * `at-holder` and `not-at-all` are the two an accountant actually gets called about:
 * the first is cashable only where the holder stands, the second only at the home
 * branch, and neither behaves like the at-par instrument the operator assumed.
 */
export const PAYABLE_AT: Record<ChequePayableAt, { label: string; note: string }> = {
  'at-par': { label: 'At par', note: 'Payable at any branch' },
  'at-holder': { label: 'At holder', note: 'Payable only where the holder presents it' },
  'not-at-all': { label: 'Not at all', note: 'Not cashable over the counter — collection only' },
  bearer: { label: 'Bearer', note: 'Whoever carries it may present it' },
  endorsement: { label: 'Endorsement', note: 'Transferable by signature on the reverse' },
};

/**
 * The stored status, defaulted. Older records only ever say `pending`, `cleared`
 * or `bounced`; an unset status is an instrument that has simply not been touched.
 */
export function storedStatus(cheque: ChequeRef | undefined): ChequeClearingStatus {
  return cheque?.status ?? 'pending';
}

/**
 * P-179 — the moves the register is allowed to offer. The rule that matters is the
 * one a bank enforces: once an instrument is presented there is nothing to stop, and
 * once it has cleared the only correction left is an unpost, never a status change.
 */
export const LEGAL_TRANSITIONS: Record<ChequeClearingStatus, readonly ChequeClearingStatus[]> = {
  pending: ['presented', 'stopped', 'cancelled', 'cleared', 'bounced'],
  presented: ['cleared', 'bounced'],
  cleared: [],
  bounced: ['presented', 'cancelled'],
  stopped: ['pending', 'cancelled', 'presented'],
  cancelled: [],
};

export function canMove(from: ChequeClearingStatus, to: ChequeClearingStatus): boolean {
  return LEGAL_TRANSITIONS[from].includes(to);
}

/** Why a move was refused, in the sentence the toast should show. */
export function transitionProblem(
  from: ChequeClearingStatus,
  to: ChequeClearingStatus,
): string | null {
  if (from === to) return `The cheque is already ${from}.`;
  if (canMove(from, to)) return null;
  if (from === 'cleared') {
    return 'A cleared cheque is settled — correct it with an unposted voucher, not a status change.';
  }
  if (from === 'cancelled') return 'A cancelled cheque number is retired and cannot move again.';
  if (from === 'presented' && (to === 'stopped' || to === 'cancelled')) {
    return 'The instrument is already with the bank, so it cannot be stopped — wait for it to clear or bounce.';
  }
  return `A ${from} cheque cannot be marked ${to}.`;
}

/**
 * A terminal, dated action belongs on the record, not only in the toast — the
 * register is what a client hands to their banker, and TC-722 asks for every
 * transition to be auditable.
 */
export function withStatus(
  cheque: ChequeRef,
  status: ChequeClearingStatus,
  at: ISODateTime,
  actor: string,
  extra: { reason?: string; reasonCode?: ChequeReturnCode; bankDate?: ISODate; presentedAt?: ISODate } = {},
): ChequeRef {
  return {
    ...cheque,
    status,
    actedAt: at,
    actedBy: actor,
    ...(extra.bankDate ? { bankDate: extra.bankDate } : {}),
    ...(extra.presentedAt ? { presentedAt: extra.presentedAt } : {}),
    ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
    ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
  };
}

function derive(chequeDate: ISODate, today: ISODate, cheque: ChequeRef | undefined): PdcStatus {
  const stored = storedStatus(cheque);
  if (stored !== 'pending') return stored;
  const past = dayGap(today, chequeDate);
  if (past >= STALE_AFTER_DAYS) return 'stale';
  return chequeDate <= today ? 'due' : 'pending';
}

export interface PdcOptions {
  /**
   * SPEC-132 — the printable instrument register runs by cheque number so it can be
   * ticked against the cheque book. The on-screen watchlist wants the opposite order,
   * because what the operator needs at 9 a.m. is whatever is due today.
   */
  order?: 'due' | 'number';
  /** Keep only the instruments the bank has not yet settled. */
  outstandingOnly?: boolean;
}

export function pdcRows(dataset: ErpDataset, today: ISODate): PdcRow[] {
  const rows: PdcRow[] = [];
  for (const voucher of activeVouchers(dataset)) {
    if (voucher.type !== 'receipt' && voucher.type !== 'payment') continue;
    const cheque = voucher.cheque;
    if (!cheque) continue;
    const status = derive(cheque.date, today, cheque);
    rows.push({
      voucher,
      chequeNumber: cheque.number,
      chequeDate: cheque.date,
      daysToDue: dayGap(cheque.date, today),
      daysPastDate: dayGap(today, cheque.date),
      status,
      direction: voucher.type === 'receipt' ? 'in' : 'out',
      payableAt: cheque.payableAt ?? 'at-par',
      bankDate: cheque.bankDate,
      reason: cheque.reason,
      reasonCode: cheque.reasonCode,
      outstanding: OUTSTANDING_STATES.includes(status),
    });
  }
  return rows;
}

export function pdcRegister(
  dataset: ErpDataset,
  today: ISODate,
  options: PdcOptions = {},
): PdcRow[] {
  const rows = pdcRows(dataset, today).filter(
    (row) => !options.outstandingOnly || row.outstanding,
  );
  if (options.order === 'number') {
    return rows.sort(
      (left, right) =>
        left.chequeNumber.localeCompare(right.chequeNumber, undefined, { numeric: true }) ||
        left.chequeDate.localeCompare(right.chequeDate),
    );
  }
  return rows.sort(
    (left, right) =>
      left.chequeDate.localeCompare(right.chequeDate) ||
      left.voucher.number.localeCompare(right.voucher.number),
  );
}

export type PdcSummary = Record<PdcStatus, { count: number; value: number }>;

export function pdcSummary(dataset: ErpDataset, today: ISODate): PdcSummary {
  const summary: PdcSummary = {
    pending: { count: 0, value: 0 },
    due: { count: 0, value: 0 },
    presented: { count: 0, value: 0 },
    cleared: { count: 0, value: 0 },
    bounced: { count: 0, value: 0 },
    stopped: { count: 0, value: 0 },
    cancelled: { count: 0, value: 0 },
    stale: { count: 0, value: 0 },
  };
  for (const row of pdcRows(dataset, today)) {
    summary[row.status].count += 1;
    summary[row.status].value = round2(summary[row.status].value + row.voucher.total);
  }
  return summary;
}

/**
 * The one number a bank manager asks for: what is still in the drawer. It is not
 * `pending + due`, because a stopped or stale instrument is still owed just as much,
 * and an uncleared presentation is not yet money in the account.
 */
export function outstandingInstruments(summary: PdcSummary): { count: number; value: number } {
  return OUTSTANDING_STATES.reduce(
    (acc, status) => ({
      count: acc.count + summary[status].count,
      value: round2(acc.value + summary[status].value),
    }),
    { count: 0, value: 0 },
  );
}

/**
 * P-063 — the date a voucher starts to count. Reports that answer "as of when did
 * this money move" read this; the number series and the printed bill read `date`.
 */
export function effectiveDateOf(voucher: Pick<Voucher, 'date' | 'effectiveDate'>): ISODate {
  return voucher.effectiveDate && voucher.effectiveDate > voucher.date
    ? voucher.effectiveDate
    : voucher.date;
}

/**
 * P-063 / P-179 — an instrument dated ahead of the day it was keyed is post-dated,
 * and the flag on the voucher is what the day-book badge reads. Derived rather than
 * typed so a cheque entered with a future date can never be missed.
 */
export function isInstrumentPostDated(voucher: Pick<Voucher, 'date' | 'cheque' | 'effectiveDate'>): boolean {
  const ahead = voucher.cheque ? voucher.cheque.date > voucher.date : false;
  return ahead || Boolean(voucher.effectiveDate && voucher.effectiveDate > voucher.date);
}

/** The money-side ledger a receipt or payment moved — the one a reversal has to put back. */
export function instrumentLedgerName(voucher: Voucher): string {
  const typed = voucher.lines.find(
    (line) => line.ledgerName && line.ledgerName !== voucher.partyName,
  )?.ledgerName;
  return typed ?? (voucher.paymentMode === 'cash' ? 'Cash' : 'Bank');
}

export interface InstrumentJournal {
  debit: string;
  credit: string;
  amount: number;
  narration: string;
}

/**
 * §21.4 — the dishonour pair. The original receipt is never edited: the bounce adds
 * the opposite entry, which is what restores the exact receivable the party still owes
 * (TC-120s) while keeping the bill's own GST split untouched. Returns null when there
 * is nothing to reverse, so the reducer and the button agree.
 */
export function dishonourReversal(voucher: Voucher): InstrumentJournal | null {
  const cheque = voucher.cheque;
  if (!cheque || cheque.status !== 'bounced' || cheque.reversalVoucherId) return null;
  if (voucher.type !== 'receipt' && voucher.type !== 'payment') return null;
  const bank = instrumentLedgerName(voucher);
  return voucher.type === 'receipt'
    ? {
        debit: voucher.partyName,
        credit: bank,
        amount: voucher.total,
        narration: `Cheque ${cheque.number} returned by ${bank} — receivable restored`,
      }
    : {
        debit: bank,
        credit: voucher.partyName,
        amount: voucher.total,
        narration: `Cheque ${cheque.number} returned unpaid — payable restored`,
      };
}

/**
 * §21.2 — a stop-pay is a service the bank charges for. The instrument stays
 * outstanding; only the fee is posted, so the party's balance is untouched.
 */
export function stopPayCharge(amount: number): InstrumentJournal | null {
  if (!(amount > 0)) return null;
  return {
    debit: 'Bank Charges',
    credit: 'Bank',
    amount: round2(amount),
    narration: 'Stop-payment charge',
  };
}
