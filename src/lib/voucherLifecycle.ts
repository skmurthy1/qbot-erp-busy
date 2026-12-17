/**
 * Voucher lifecycle — §17.3 (the canonical state table), §18.6 (the warning
 * matrix), SPEC-123 (delete vs void), SPEC-124 (concurrent-edit conflict),
 * UI-351…UI-357 (repeat, delete-with-reason, alter, history, undo, copy).
 *
 * The stored schema is thinner than §17.3 — `VoucherStatus` has four values
 * (draft | approval | posted | unposted) — so the seven canonical states are
 * *derived* here from status + tombstone + period lock + filed return + approval
 * record. That keeps the screen language identical to the spec without a migration,
 * and every mapping below says which column it reads. P-062 later added the one
 * column the derivation could not express: `reversesOn` / `reversedBy`, which is what
 * `reversalSchedule` and `mirrorVoucher` at the foot of this file work from.
 */
import type { ISODate, ISODateTime } from '@/types/admin';
import type {
  BillAllocation,
  CompanyConfig,
  CompanyFeatures,
  ErpDataset,
  PeriodLock,
  Voucher,
  VoucherHistoryEntry,
  VoucherType,
} from '@/types/erp';
import { VOUCHER_META } from '@/lib/constants';
import { addDays, daysBetween, financialYearLabel } from '@/lib/date';
import { round2 } from '@/lib/money';

export type LifecycleState =
  | 'draft'
  | 'saved'
  | 'needs_review'
  | 'approved'
  | 'locked'
  | 'reversed'
  | 'void';

export interface LifecycleRule {
  state: LifecycleState;
  means: string;
  enteredBy: string;
  allowed: string;
  inReports: string;
  inReturns: string;
  /** Which stored column expresses this state. */
  storage: string;
  sourceRef: string;
}

/** §17.3 lines 1821-1829, transcribed with the storage mapping the app uses. */
export const LIFECYCLE_RULES: LifecycleRule[] = [
  {
    state: 'draft',
    means: 'incomplete, the author’s own',
    enteredBy: 'create; an AC role may only reach here',
    allowed: 'edit, delete, submit for approval',
    inReports: 'no — unless the user turns “include drafts” on, clearly marked',
    inReturns: 'no',
    storage: "status: 'draft'",
    sourceRef: '§17.3 line 1823',
  },
  {
    state: 'saved',
    means: 'posted, workflow off — the normal Tally-equivalent state',
    enteredBy: 'save when approval is not required',
    allowed: 'edit (update.any), reverse, delete-with-reason',
    inReports: 'yes',
    inReturns: 'yes',
    storage: "status: 'posted' with no approval record",
    sourceRef: '§17.3 line 1824',
  },
  {
    state: 'needs_review',
    means: 'submitted, awaiting an approver',
    enteredBy: 'submit, or automatically on value/section rules',
    allowed: 'approver: approve/reject · author: edit and resubmit',
    inReports: 'yes, flagged',
    inReturns: 'no — an unapproved invoice must never appear in a GSTR-1 export',
    storage: "status: 'approval'",
    sourceRef: '§17.3 line 1825',
  },
  {
    state: 'approved',
    means: 'a second person accepted it',
    enteredBy: 'voucher.approve',
    allowed: 'edit only with re-approval, reverse, never delete',
    inReports: 'yes',
    inReturns: 'yes',
    storage: "approval.decision: 'approved'",
    sourceRef: '§17.3 line 1826',
  },
  {
    state: 'locked',
    means: 'inside a locked period or a filed return',
    enteredBy: 'period lock, or the return snapshot being exported/filed',
    allowed: 'view · alter only via period.unlock or an amendment return',
    inReports: 'yes, at the snapshot’s values',
    inReturns: 'yes',
    storage: 'derived from periodLock / gstFilings, not a column',
    sourceRef: '§17.3 line 1827',
  },
  {
    state: 'reversed',
    means: 'counter-signed by a linked reversal voucher',
    enteredBy: 'voucher.reverse',
    allowed: 'original becomes read-only · both visible · pair navigable',
    inReports: 'yes, net and gross',
    inReturns: 'net — the pair is the audit story',
    storage: "status: 'unposted' — no reversal link exists yet, so the pair is inferred from the history trail",
    sourceRef: '§17.3 line 1828',
  },
  {
    state: 'void',
    means: 'the number was surrendered, never reused',
    enteredBy: 'explicit void of a printed/issued document',
    allowed: 'no edit · shown in the document-series register as void with reason',
    inReports: 'no amounts',
    inReturns: 'reported in Table 10A/10B as cancelled/void',
    storage: "deleted: true with deleteReason",
    sourceRef: '§17.3 line 1829',
  },
];

export interface AllowedOperations {
  edit: boolean;
  delete: boolean;
  void: boolean;
  reverse: boolean;
  submit: boolean;
  approve: boolean;
  reject: boolean;
  post: boolean;
  unpost: boolean;
  repeat: boolean;
}

/** §17.3 "Allowed operations", column for column. */
export function allowedOperations(state: LifecycleState, actor: { canApprove?: boolean } = {}): AllowedOperations {
  const base: AllowedOperations = {
    edit: false,
    delete: false,
    void: false,
    reverse: false,
    submit: false,
    approve: false,
    reject: false,
    post: false,
    unpost: false,
    repeat: true,
  };
  switch (state) {
    case 'draft':
      return { ...base, edit: true, delete: true, submit: true, post: true };
    case 'saved':
      return { ...base, edit: true, delete: true, void: true, reverse: true, submit: true, unpost: true };
    case 'needs_review':
      return {
        ...base,
        edit: true,
        submit: true,
        approve: !!actor.canApprove,
        reject: !!actor.canApprove,
      };
    case 'approved':
      return { ...base, edit: true, void: true, reverse: true, unpost: true };
    case 'locked':
      return { ...base, edit: false, delete: false, void: false, reverse: false };
    case 'reversed':
      return { ...base, edit: false, post: true };
    case 'void':
      return { ...base, edit: false, delete: false, void: false, reverse: false };
  }
}

export function lifecycleRule(state: LifecycleState): LifecycleRule {
  return LIFECYCLE_RULES.find((rule) => rule.state === state) ?? LIFECYCLE_RULES[0];
}

/** Who locked the period — §18.6 insists the error "shows lock owner and date". */
export function periodLockOwner(dataset: ErpDataset): { by: string; at: ISODate | null; detail: string } | null {
  for (const entry of [...(dataset.audit ?? [])].reverse()) {
    if (entry.action !== 'Period lock changed') continue;
    return { by: entry.actor, at: (entry.at?.slice(0, 10) as ISODate) ?? null, detail: entry.detail };
  }
  return null;
}

export interface LockGate {
  blocked: boolean;
  mode: PeriodLock['mode'];
  tillDate: ISODate | null;
  owner: string | null;
  /** The unlock-request note §18.6 offers instead of an OK button. */
  note: string;
}

export function periodLockGate(dataset: ErpDataset, date: ISODate): LockGate {
  const lock = dataset.periodLock ?? { mode: 'none' as const };
  const owner = periodLockOwner(dataset);
  const blocked =
    lock.mode === 'permanent' ||
    ((lock.mode === 'periodic' || lock.mode === 'editorial') && !!lock.tillDate && date <= lock.tillDate);
  return {
    blocked,
    mode: lock.mode,
    tillDate: lock.tillDate ?? null,
    owner: owner?.by ?? null,
    note: blocked
      ? `${lock.mode} lock${lock.tillDate ? ` up to ${lock.tillDate}` : ' on the whole history'}${owner ? `, set by ${owner.by}` : ''} — raise an unlock request, do not edit around it (§17.3 locked · §18.6 line 1925)`
      : '',
  };
}

/**
 * A return already filed for the voucher's own month — the back-dating wall
 * (§18.6 line 1921). A month whose GSTR-1/3B has an acknowledgement is closed:
 * the correction belongs in Table 9A/9C, not in a silent edit of the books. A
 * month *before* a filed month is still open, because that return was never
 * filed — which is why the test is exact-month, not "on or before".
 */
export function filedPeriodGate(dataset: ErpDataset, date: ISODate): { blocked: boolean; period: string | null; path: string } {
  const month = date.slice(0, 7);
  for (const filing of dataset.gstFilings ?? []) {
    const period = (filing.period ?? '').slice(0, 7);
    if (period !== month) continue;
    const stamp = filing.gstr1 ?? filing.gstr3b;
    if (!stamp) continue;
    return {
      blocked: true,
      period: filing.period,
      path: `${period} was filed${stamp.ackNumber ? ` (ARN ${stamp.ackNumber})` : ''} — go through the amendment return (Table 9A/9C), not a silent edit (§18.6 line 1921)`,
    };
  }
  return { blocked: false, period: null, path: '' };
}

/** The series prefix a number belongs to (§17.4 numbering is per type + prefix). */
export function seriesPrefix(type: VoucherType): string {
  return VOUCHER_META[type]?.prefix ?? type.toUpperCase().slice(0, 3);
}

/**
 * Next number in the series. Taken from the highest sequence ever issued for the
 * type, not from a row count — a restore that resets a counter duplicates invoice
 * numbers in the return, and gaps are logged rather than silently reused (§42.5,
 * §17.4). Same shape as `nextVoucherNumber` so the two paths cannot disagree.
 */
export function nextFreeNumber(dataset: ErpDataset, type: VoucherType, asOf: ISODate): string {
  let highest = 0;
  for (const voucher of dataset.vouchers) {
    if (voucher.type !== type) continue;
    const match = /(\d+)\s*$/.exec(voucher.number ?? '');
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return `${seriesPrefix(type)}/${financialYearLabel(asOf)}/${String(highest + 1).padStart(4, '0')}`;
}

export function duplicateNumber(dataset: ErpDataset, type: VoucherType, number: string, exceptId?: string): Voucher | null {
  const needle = number.trim().toLowerCase();
  return (
    dataset.vouchers.find(
      (voucher) => voucher.id !== exceptId && voucher.type === type && voucher.number.trim().toLowerCase() === needle,
    ) ?? null
  );
}

/** Same party, same date ±7 days, same amount — the "typed it twice" case (§18.6). */
export function sameInvoiceMatches(
  dataset: ErpDataset,
  input: { type: VoucherType; partyName: string; date: ISODate; total: number; exceptId?: string },
): Voucher[] {
  const party = input.partyName.trim().toLowerCase();
  if (!party || !input.total) return [];
  const from = addDays(input.date, -7);
  const to = addDays(input.date, 7);
  return dataset.vouchers.filter(
    (voucher) =>
      voucher.id !== input.exceptId &&
      !voucher.deleted &&
      voucher.type === input.type &&
      voucher.partyName.trim().toLowerCase() === party &&
      voucher.date >= from &&
      voucher.date <= to &&
      Math.abs(round2(voucher.total) - round2(input.total)) < 0.51,
  );
}

export interface GateFinding {
  id: string;
  condition: string;
  severity: 'error' | 'warn';
  blocks: boolean;
  fixLabel: string;
  detail: string;
  sourceRef: string;
}

export interface DraftLike {
  id?: string;
  type: VoucherType;
  number: string;
  date: ISODate;
  partyName: string;
  partyGstin?: string;
  placeOfSupply?: string;
  subtotal: number;
  tax: number;
  total: number;
  /** Paise the grand total was rounded by, so the balance gate reads the real arithmetic. */
  roundOff?: number;
  lines: { ledgerName: string; taxable: number; gstRate: number; hsn?: string; narration?: string }[];
  rcm?: boolean;
  eInvoiceApplicable?: boolean;
  tdsExpected?: boolean;
  tdsSection?: string | null;
  negatives?: { item: string; shortfall: number }[];
  creditLimit?: number | null;
  creditUsed?: number;
}

/**
 * §18.6 line 1913-1925 — "the ones below are the only ones allowed to stop a
 * save, and each carries a fix link rather than an OK button".
 */
export const WARNING_MATRIX: { condition: string; severity: 'error' | 'warn'; timing: string; blocks: 'yes' | 'no' | 'config' | 'once'; fix: string }[] = [
  { condition: 'Voucher does not balance', severity: 'error', timing: 'on save', blocks: 'yes', fix: 'focuses the unbalanced side' },
  { condition: 'Tax total ≠ sum of tax lines', severity: 'error', timing: 'on save', blocks: 'yes', fix: 'focuses the line GST' },
  { condition: 'Duplicate voucher number in series', severity: 'error', timing: 'on field leave', blocks: 'yes', fix: 'offers next free number' },
  { condition: 'Duplicate invoice (same party, date, amount) within 7 days', severity: 'warn', timing: 'on save', blocks: 'once', fix: 'shows the matching voucher' },
  { condition: 'Back-dated entry after a filed return period', severity: 'error', timing: 'on save', blocks: 'yes', fix: 'opens that period’s return' },
  { condition: 'Missing HSN for an e-invoice-applicable firm', severity: 'error', timing: 'on save', blocks: 'yes', fix: 'HSN picker' },
  { condition: 'Negative stock', severity: 'error', timing: 'on line leave', blocks: 'config', fix: 'stock line' },
  { condition: 'Credit limit exceeded', severity: 'warn', timing: 'on party leave', blocks: 'no', fix: 'party ledger view with ageing' },
  { condition: 'Party GSTIN state ≠ place of supply', severity: 'warn', timing: 'on save', blocks: 'no', fix: 'party master' },
  { condition: 'RCM applicable but no liability ledger', severity: 'error', timing: 'on save', blocks: 'yes', fix: 'creates the journal pair (ch 25)' },
  { condition: 'TDS section missing on a chargeable payment', severity: 'error', timing: 'on save', blocks: 'yes', fix: 'TDS panel' },
  { condition: 'Ledger used outside its group intent', severity: 'warn', timing: 'on line leave', blocks: 'no', fix: 'ledger master' },
  { condition: 'Period locked', severity: 'error', timing: 'on open', blocks: 'yes', fix: 'shows lock owner and date, offers the unlock-request note' },
];

export interface GateOptions {
  dataset: ErpDataset;
  draft: DraftLike;
  today: ISODate;
  features: CompanyFeatures;
  config: CompanyConfig;
  /** Duplicates are acknowledged once per session, never on every keystroke. */
  duplicateAcknowledged?: boolean;
  /** Altering an approved/locked voucher needs re-approval (§17.3). */
  reApprovalNeeded?: boolean;
}

export function evaluateGates(options: GateOptions): GateFinding[] {
  const { dataset, draft, features, config } = options;
  const out: GateFinding[] = [];
  const lock = periodLockGate(dataset, draft.date);
  if (lock.blocked) {
    out.push({
      id: 'period_locked',
      condition: 'Period locked',
      severity: 'error',
      blocks: true,
      fixLabel: 'Request an unlock',
      detail: lock.note,
      sourceRef: '§18.6 line 1925',
    });
  }
  const filed = filedPeriodGate(dataset, draft.date);
  if (filed.blocked) {
    out.push({
      id: 'filed_period',
      condition: 'Back-dated entry after a filed return period',
      severity: 'error',
      blocks: true,
      fixLabel: 'Open that period’s return',
      detail: filed.path,
      sourceRef: '§18.6 line 1921',
    });
  }
  if (round2(draft.subtotal + draft.tax + (draft.roundOff ?? 0)) !== round2(draft.total)) {
    out.push({
      id: 'unbalanced',
      condition: 'Voucher does not balance',
      severity: 'error',
      blocks: true,
      fixLabel: 'Show the difference',
      detail: `Taxable ${round2(draft.subtotal)} + tax ${round2(draft.tax)} does not equal the grand total ${round2(draft.total)} — the books must balance to the paisa on save (§18.6 line 1913)`,
      sourceRef: '§18.6 line 1913',
    });
  }
  const lineTax = round2(draft.lines.reduce((sum, line) => sum + (line.taxable * line.gstRate) / 100, 0));
  if (draft.lines.length && Math.abs(lineTax - round2(draft.tax)) > 1) {
    out.push({
      id: 'tax_lines',
      condition: 'Tax total ≠ sum of tax lines',
      severity: 'error',
      blocks: true,
      fixLabel: 'Open the line GST',
      detail: `Lines carry ${lineTax} of tax, the header carries ${round2(draft.tax)} (§18.6 line 1914)`,
      sourceRef: '§18.6 line 1914',
    });
  }
  const twin = config.warnDuplicate ? duplicateNumber(dataset, draft.type, draft.number, draft.id) : null;
  if (twin) {
    out.push({
      id: 'duplicate_number',
      condition: 'Duplicate voucher number in series',
      severity: 'error',
      blocks: true,
      fixLabel: `Use ${nextFreeNumber(dataset, draft.type, draft.date)}`,
      detail: `${draft.number} is already on ${VOUCHER_META[draft.type].label} ${twin.id === draft.id ? '' : twin.date} — two live vouchers on one number cannot be reconciled in GSTR-1 Table 10 (§17.4 / §38.6)`,
      sourceRef: '§18.6 line 1915',
    });
  }
  const dupes = config.warnDuplicate
    ? sameInvoiceMatches(dataset, {
        type: draft.type,
        partyName: draft.partyName,
        date: draft.date,
        total: draft.total,
        exceptId: draft.id,
      })
    : [];
  if (dupes.length && !options.duplicateAcknowledged) {
    out.push({
      id: 'duplicate_invoice',
      condition: 'Duplicate invoice (same party, date, amount) within 7 days',
      severity: 'warn',
      blocks: false,
      fixLabel: `Show ${dupes.map((row) => row.number).join(', ')}`,
      detail: `${draft.partyName} already has ${dupes.length} ${VOUCHER_META[draft.type].label.toLowerCase()} on ±7 days for the same amount — acknowledged once per session, never on every keystroke (§18.6 line 1916)`,
      sourceRef: '§18.6 line 1916',
    });
  }
  if (features.eInvoice && draft.lines.some((line) => !line.hsn)) {
    out.push({
      id: 'missing_hsn',
      condition: 'Missing HSN for an e-invoice-applicable firm',
      severity: 'error',
      blocks: true,
      fixLabel: 'Open the HSN picker',
      detail: `${draft.lines.filter((line) => !line.hsn).length} line(s) carry no HSN/SAC — the IRN payload rejects them (§18.6 line 1918)`,
      sourceRef: '§18.6 line 1918',
  });
  }
  if (draft.negatives?.length) {
    out.push({
      condition: 'Negative stock',
      id: 'negative_stock',
      severity: config.blockNegativeStock ? 'error' : 'warn',
      blocks: config.blockNegativeStock,
      fixLabel: 'Check the stock line',
      detail: `${draft.negatives.map((row) => `${row.item} −${row.shortfall}`).join(', ')} — F12 decides whether this warns or blocks (§18.6 line 1919)`,
      sourceRef: '§18.6 line 1919',
    });
  }
  if (draft.creditLimit && (draft.creditUsed ?? 0) > draft.creditLimit) {
    out.push({
      id: 'credit_limit',
      condition: 'Credit limit exceeded',
      severity: 'warn',
      blocks: false,
      fixLabel: 'Party ledger with ageing',
      detail: `${draft.partyName} is at ${round2(draft.creditUsed ?? 0)} against a limit of ${round2(draft.creditLimit)} (§18.6 line 1920)`,
      sourceRef: '§18.6 line 1920',
    });
  }
  if (draft.partyGstin && draft.placeOfSupply && draft.partyGstin.slice(0, 2) !== draft.placeOfSupply) {
    out.push({
      id: 'place_of_supply',
      condition: 'Party GSTIN state ≠ place of supply',
      severity: 'warn',
      blocks: false,
      fixLabel: 'Open the party master',
      detail: `GSTIN is registered in ${draft.partyGstin.slice(0, 2)} but the supply is tagged ${draft.placeOfSupply} — the wrong party state is the most common billing error (§18.1 region B)`,
      sourceRef: '§18.1 line 1841',
    });
  }
  if (draft.rcm && !dataset.accounts.some((account) => /rcm|reverse charge/i.test(account.name))) {
    out.push({
      id: 'rcm_ledger',
      condition: 'RCM applicable but no liability ledger',
      severity: 'error',
      blocks: true,
      fixLabel: 'Create the journal pair',
      detail: 'No RCM liability ledger exists in this company — the tax cannot be self-charged without one (§18.6 line 1923)',
      sourceRef: '§18.6 line 1923',
    });
  }
  if (draft.tdsExpected && !draft.tdsSection) {
    out.push({
      id: 'tds_section',
      condition: 'TDS section missing on a chargeable payment',
      severity: 'error',
      blocks: true,
      fixLabel: 'Open the TDS panel',
      detail: 'The payment attracts TDS but no section is chosen — pick one, or certify “No TDS applicable on this bill” when nothing is withheld (206AA would otherwise default the rate to 20% · §18.6 line 1924)',
      sourceRef: '§18.6 line 1924',
    });
  }
  if (options.reApprovalNeeded) {
    out.push({
      id: 're_approval',
      condition: 'Approved voucher altered',
      severity: 'warn',
      blocks: false,
      fixLabel: 'Submit for re-approval',
      detail: 'An approved voucher may only be edited with re-approval — the save goes back to needs_review (§17.3 line 1826)',
      sourceRef: '§17.3 line 1826',
    });
  }
  return out;
}

/** §17.3 — a draft must never reach a return export. */
export function countsInReturns(voucher: Voucher, dataset: ErpDataset, today: ISODate): boolean {
  const state = deriveState(dataset, voucher, today);
  return state === 'saved' || state === 'approved' || state === 'locked' || state === 'reversed';
}

export function deriveState(dataset: ErpDataset, voucher: Voucher, today: ISODate): LifecycleState {
  if (voucher.deleted) return 'void';
  if (voucher.status === 'approval') return 'needs_review';
  if (voucher.status === 'draft') return 'draft';
  if (voucher.status === 'unposted') return 'reversed';
  const lock = periodLockGate(dataset, voucher.date);
  const filed = filedPeriodGate(dataset, voucher.date);
  if (lock.blocked || filed.blocked) return 'locked';
  if (voucher.approval?.decision === 'approved') return 'approved';
  if (voucher.approval?.decision === 'rejected') return 'needs_review';
  void today;
  return voucher.posting === false ? 'draft' : 'saved';
}

export const STATE_TONE: Record<LifecycleState, string> = {
  draft: 'border-border bg-muted text-muted-foreground',
  saved: 'border-brand-green/40 bg-brand-green/[0.08] text-brand-green',
  needs_review: 'border-brand-amber/40 bg-brand-amber/[0.08] text-brand-amber',
  approved: 'border-brand-green/40 bg-brand-green/[0.12] text-brand-green',
  locked: 'border-border bg-muted/70 text-foreground',
  reversed: 'border-brand-red/40 bg-brand-red/[0.08] text-brand-red',
  void: 'border-brand-red/40 bg-brand-red/[0.12] text-brand-red',
};

export const STATE_LABEL: Record<LifecycleState, string> = {
  draft: 'draft',
  saved: 'saved',
  needs_review: 'needs review',
  approved: 'approved',
  locked: 'locked',
  reversed: 'reversed',
  void: 'void',
};

/**
 * SPEC-123 — "Where a document number has been issued, delete is refused and
 * void is offered instead — because a vanished number is an audit finding,
 * while a voided number is an explanation."
 */
export function deleteBlockReasons(dataset: ErpDataset, voucher: Voucher, today: ISODate): string[] {
  const reasons: string[] = [];
  const state = deriveState(dataset, voucher, today);
  if (state === 'void') return ['Already voided — nothing left to delete.'];
  if (state === 'approved') reasons.push('Approved vouchers are never deleted; reverse or void them (§17.3 line 1826)');
  if (state === 'locked') reasons.push(periodLockGate(dataset, voucher.date).blocked ? 'The period is locked' : 'The return for this period is already filed');
  if (voucher.irn) reasons.push(`IRN ${voucher.irn.slice(0, 12)}… was issued — the number has been surrendered to the portal (§17.3 SPEC-123)`);
  if (voucher.ewayBill?.number) reasons.push(`E-way bill ${voucher.ewayBill.number} depends on this document (§17.3 SPEC-123)`);
  if (voucher.allocations?.length) reasons.push(`${voucher.allocations.length} bill allocation(s) point at this voucher (§20.1)`);
  if (voucher.type === 'sales' && dataset.vouchers.some((other) => !other.deleted && other.allocations?.some((row) => row.refNumber === voucher.number && row.billType === 'invoice'))) {
    reasons.push('A receipt or payment is already allocated against this invoice (§20.1)');
  }
  if (voucher.status === 'approval') reasons.push('It is sitting in someone’s approval queue (§17.3 needs_review)');
  return reasons;
}

export function canDelete(dataset: ErpDataset, voucher: Voucher, today: ISODate): { ok: boolean; reasons: string[]; voidInstead: boolean } {
  const reasons = deleteBlockReasons(dataset, voucher, today);
  return { ok: reasons.length === 0, reasons, voidInstead: reasons.length > 0 };
}

/** The reason is mandatory and searchable — UI-352 / P-204. */
export function deleteReasonProblem(reason: string): string | null {
  const value = reason.trim();
  if (!value) return 'A reason is mandatory on a delete — the register must explain the gap (§17.3 SPEC-123)';
  if (value.length < 6) return 'Say something searchable — "oops" cannot be found again in the audit trail (UI-352)';
  return null;
}

/** SPEC-124 — a second clerk gets a named conflict, never a silent overwrite. */
export function editConflict(
  voucher: Voucher,
  actor: string,
  now: string,
  windowMinutes = 15,
): { conflict: boolean; message: string; last: VoucherHistoryEntry | null } {
  const history = voucher.history ?? [];
  const last = history[history.length - 1] ?? null;
  if (!last) return { conflict: false, message: '', last: null };
  if (last.by.trim().toLowerCase() === actor.trim().toLowerCase()) return { conflict: false, message: '', last };
  const minutes = Math.max(0, Math.round((Date.parse(now) - Date.parse(last.at)) / 60000));
  if (minutes > windowMinutes) return { conflict: false, message: '', last };
  return {
    conflict: true,
    message: `${last.by} ${last.action} this ${minutes === 0 ? 'minutes ago' : `${minutes} minutes ago`} — "${last.detail}". Open the diff before you overwrite (§17.3 SPEC-124)`,
    last,
  };
}

export function alterationCount(voucher: Voucher): number {
  return (voucher.history ?? []).filter((entry) => entry.action === 'altered').length;
}

/** UI-354 — the field-level diff the "multiple alters" badge drills into. */
export function alterDiff(before: Voucher, after: Voucher): { field: string; from: string; to: string }[] {
  const pairs: [string, unknown, unknown][] = [
    ['date', before.date, after.date],
    ['number', before.number, after.number],
    ['party', before.partyName, after.partyName],
    ['taxable value', before.subtotal, after.subtotal],
    ['GST', round2(before.cgst + before.sgst + before.igst), round2(after.cgst + after.sgst + after.igst)],
    ['total', before.total, after.total],
    ['lines', before.lines.length, after.lines.length],
    ['narration', before.narration ?? '', after.narration ?? ''],
  ];
  return pairs
    .filter(([, from, to]) => String(from) !== String(to))
    .map(([field, from, to]) => ({ field, from: String(from), to: String(to) }));
}

/** UI-334 / P-069 — retrieve a narration instead of typing it again. */
export function narrationLibrary(
  dataset: ErpDataset,
  limit = 8,
): { narration: string; used: number; lastUsed: ISODate }[] {
  const map = new Map<string, { narration: string; used: number; lastUsed: ISODate }>();
  for (const voucher of dataset.vouchers) {
    const value = (voucher.narration ?? '').trim();
    if (!value) continue;
    const entry = map.get(value.toLowerCase()) ?? { narration: value, used: 0, lastUsed: voucher.date };
    entry.used += 1;
    if (voucher.date > entry.lastUsed) entry.lastUsed = voucher.date;
    map.set(value.toLowerCase(), entry);
  }
  return Array.from(map.values())
    .sort((a, b) => b.used - a.used || b.lastUsed.localeCompare(a.lastUsed))
    .slice(0, limit);
}

/** §18.2 — the mode changes what a row *is*, so it must be visible and survive a reload. */
export const ENTRY_MODES: { id: DraftEntryMode; label: string; rowMeans: string; useCase: string; effect: string; keys: string }[] = [
  {
    id: 'details',
    label: 'Details (accounting)',
    rowMeans: 'a ledger line; quantity/rate optional',
    useCase: 'journals, expense postings, a CA’s own adjustments',
    effect: 'postings only; stock untouched',
    keys: 'Ctrl+J',
  },
  {
    id: 'item_invoice',
    label: 'Item Invoice',
    rowMeans: 'an item line that also posts revenue/expense',
    useCase: 'the normal trading invoice',
    effect: 'dual — voucher line with item id plus its derived ledger posting',
    keys: 'Ctrl+I',
  },
  {
    id: 'inventory_only',
    label: 'Inventory Only',
    rowMeans: 'an item movement without amounts',
    useCase: 'delivery challan, stock transfers where value is decided later',
    effect: 'stock movement, no postings, flagged for the tax engine (free-supply rules)',
    keys: 'Alt+I',
  },
];

export type DraftEntryMode = 'details' | 'item_invoice' | 'inventory_only';

/** UI-357 / P-174 — repeat and copy both re-derive the header, never the number. */
export function copyOfVoucher(voucher: Voucher, input: { id: string; number: string; date: ISODate; by: string }): Voucher {
  return {
    ...voucher,
    id: input.id,
    number: input.number,
    date: input.date,
    status: 'draft',
    postedAt: undefined,
    approval: undefined,
    irn: undefined,
    ewayBill: undefined,
    allocations: [] as BillAllocation[],
    deleted: false,
    deleteReason: undefined,
    narration: `Copy of #${voucher.number}${voucher.narration ? ` · ${voucher.narration}` : ''}`,
    createdAt: input.date,
    history: [{ at: input.date, by: input.by, action: 'created', detail: `Copied from ${voucher.number}` }],
  };
}

/** UI-355 — a session-scoped undo stack; never across a reload or another user’s edit. */
export class UndoStack<T> {
  private past: T[] = [];
  private future: T[] = [];

  push(snapshot: T): void {
    this.past.push(snapshot);
    this.future = [];
    if (this.past.length > 40) this.past.shift();
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  undo(current: T): T | null {
    const previous = this.past.pop();
    if (previous === undefined) return null;
    this.future.push(current);
    return previous;
  }

  redo(current: T): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(current);
    return next;
  }

  get depth(): number {
    return this.past.length;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }
}

/** Days since the last change — the register sorts the stale entries to the top. */
export function daysSinceEdit(voucher: Voucher, today: ISODate): number | null {
  const last = (voucher.history ?? [])[voucher.history?.length ? voucher.history.length - 1 : 0];
  const stamp = last?.at ?? voucher.postedAt ?? voucher.createdAt;
  if (!stamp) return null;
  return Math.max(0, daysBetween(stamp.slice(0, 10), today));
}

/** The approval queue §17.3 needs_review — the approver’s work list (P-078 / UI-344). */
export function approvalQueue(dataset: ErpDataset): Voucher[] {
  return dataset.vouchers
    .filter((voucher) => !voucher.deleted && voucher.status === 'approval')
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
}

/**
 * P-062 — the mirror of a journal: the same two heads with the sides exchanged.
 * GST is deliberately zero. The entry being reversed already carried the tax, and a
 * reversal that repeated it would file a negative liability.
 */
export function mirrorVoucher(
  voucher: Voucher,
  input: { id: string; number: string; date: ISODate; at: ISODateTime; by: string },
): Voucher {
  const debitHead = voucher.lines[0]?.ledgerName || voucher.partyName;
  const creditHead = voucher.lines[1]?.ledgerName || 'Suspense';
  return {
    id: input.id,
    clientId: voucher.clientId,
    number: input.number,
    type: voucher.type === 'expense_report' ? 'expense_report' : 'journal',
    date: input.date,
    partyName: voucher.partyName,
    narration: `Reversal of ${voucher.number} — ${voucher.narration ?? 'auto-reversing entry'}`,
    lines: [
      { ledgerName: creditHead, taxable: voucher.total, gstRate: 0 },
      { ledgerName: debitHead, taxable: voucher.total, gstRate: 0 },
    ],
    subtotal: voucher.total,
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: voucher.total,
    createdAt: input.at,
    status: 'posted',
    postedAt: input.at,
    reversesVoucherId: voucher.id,
    history: [
      { at: input.at, by: input.by, action: 'created', detail: `Reversal raised against ${voucher.number}` },
    ],
  };
}

/**
 * P-062 — one row per entry that was booked to unwind itself. `due` is what the
 * work-list filter reads; `raised` covers the case where the mirror has already been
 * posted so the panel can retire the reminder rather than nag about it.
 */
export interface ReversalRow {
  voucher: Voucher;
  on: ISODate;
  daysAway: number;
  due: boolean;
  raised: boolean;
}

export function reversalSchedule(dataset: ErpDataset, today: ISODate): ReversalRow[] {
  return dataset.vouchers
    .filter((voucher) => !voucher.deleted && voucher.reversesOn)
    .map((voucher) => ({
      voucher,
      on: voucher.reversesOn as ISODate,
      daysAway: daysBetween(today, voucher.reversesOn as ISODate),
      due: (voucher.reversesOn as ISODate) <= today,
      raised: Boolean(voucher.reversedBy),
    }))
    .filter((row) => !row.raised)
    .sort((a, b) => a.on.localeCompare(b.on) || a.voucher.number.localeCompare(b.voucher.number));
}

/**
 * P-063 — a voucher dated ahead of the day it was keyed. Tally holds these apart so
 * the current period does not carry an entry that has not happened yet; here the flag
 * drives the day-book badge and the "not yet effective" filter.
 */
export function isPostDatedVoucher(voucher: Voucher, today: ISODate): boolean {
  const counts = voucher.effectiveDate ?? voucher.date;
  return voucher.status === 'posted' && counts > today;
}

