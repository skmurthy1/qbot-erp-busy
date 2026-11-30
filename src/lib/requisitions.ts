import type {
  ErpOrder,
  PurchaseRequisition,
  RequisitionLine,
  RequisitionStatus,
  StockItem,
  VoucherLine,
} from '@/types/erp';
import type { ISODate } from '@/types/admin';
import { financialYearLabel } from './date';
import { uid } from './id';
import { round2 } from './money';

/**
 * P-054 — the purchase requisition, kept apart from the purchase order on purpose.
 *
 * BUSY and Tally both make the indent its own document because it answers a question an order
 * cannot: who asked for this, why, by when, and what did the manager say. A firm that starts at
 * the order lets anyone commit money; a firm with an indent has a place to put the approval, the
 * rejection and the three-week-old request nobody has looked at. The record never touches stock,
 * a ledger or a return — it only ever becomes an order, and the order is what does the moving.
 */

export const REQUISITION_STATUSES: {
  id: RequisitionStatus;
  label: string;
  tone: 'muted' | 'warning' | 'primary' | 'danger' | 'success';
  means: string;
}[] = [
  { id: 'draft', label: 'Draft', tone: 'muted', means: 'being written; nobody has been asked yet' },
  { id: 'pending', label: 'Pending approval', tone: 'warning', means: 'sitting with the approver' },
  { id: 'approved', label: 'Approved', tone: 'primary', means: 'sanctioned, waiting to be ordered' },
  { id: 'rejected', label: 'Rejected', tone: 'danger', means: 'refused, with the reason kept on the row' },
  { id: 'ordered', label: 'Ordered', tone: 'success', means: 'turned into a purchase order' },
  { id: 'cancelled', label: 'Cancelled', tone: 'muted', means: 'withdrawn by the firm before buying' },
];

export function requisitionStatusLabel(status: RequisitionStatus): string {
  return REQUISITION_STATUSES.find((row) => row.id === status)?.label ?? status;
}

/**
 * `REQ/2026-27/0007` — the same series shape the order and voucher numbers already use.
 *
 * The sibling generators count rows, and for vouchers that is fine because a posted entry is never
 * removed. A requisition can be deleted while it is still a draft, which would drop the count and
 * hand the next indent a number that is already on file — and two documents sharing a number is the
 * one thing a series may never do. So this reads the highest number already issued in the year.
 */
export function nextRequisitionNumber(
  existing: { number: string }[],
  today: ISODate,
): string {
  const prefix = `REQ/${financialYearLabel(today)}/`;
  const highest = existing.reduce((max, row) => {
    const number = row.number ?? '';
    if (!number.startsWith(prefix)) return max;
    const sequence = Number(number.slice(prefix.length));
    return Number.isFinite(sequence) && sequence > max ? sequence : max;
  }, 0);
  return `${prefix}${String(highest + 1).padStart(4, '0')}`;
}

/** What the raiser thinks it will cost. An estimate, never a booked rate. */
export function requisitionValue(lines: RequisitionLine[]): number {
  return round2(
    (lines ?? []).reduce(
      (sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.estRate) || 0),
      0,
    ),
  );
}

export function requisitionQty(lines: RequisitionLine[]): number {
  return round2((lines ?? []).reduce((sum, line) => sum + (Number(line.quantity) || 0), 0));
}

/**
 * Why an indent is not submittable yet. The description and a positive quantity are the floor —
 * an approver cannot read "12 of them" — and a reason is required to *submit*, because the reason
 * is the entire point of the document. A draft may be saved without one.
 */
export function requisitionErrors(
  row: Partial<PurchaseRequisition>,
  options: { requireReason?: boolean; knownItems?: StockItem[] } = {},
): string[] {
  const errors: string[] = [];
  const lines = (row.lines ?? []).filter((line) => (line.description ?? '').trim());
  if (!lines.length) {
    errors.push('Name at least one item — an indent with nothing on it is not a request.');
  }
  lines.forEach((line, index) => {
    if (!(Number(line.quantity) > 0)) {
      errors.push(`Line ${index + 1} ("${line.description}") needs a quantity above zero.`);
    }
    if (line.estRate !== undefined && line.estRate !== null && Number(line.estRate) < 0) {
      errors.push(`Line ${index + 1} has a negative estimate; leave it blank if nobody knows yet.`);
    }
    if (line.stockItemId && options.knownItems?.length) {
      const linked = options.knownItems.some((item) => item.id === line.stockItemId);
      if (!linked) errors.push(`Line ${index + 1} links to an item that is not in the stock list.`);
    }
  });
  if (!(row.raisedBy ?? '').trim()) {
    errors.push('Say who is asking — approval is meaningless without a raiser to separate it from.');
  }
  if (options.requireReason && !(row.reason ?? '').trim()) {
    errors.push('Give the reason an approver would act on — a job, a machine, a customer order.');
  }
  if (row.requiredBy && row.date && row.requiredBy < row.date) {
    errors.push('The needed-by date falls before the day the indent was raised.');
  }
  return errors;
}

/**
 * The only moves that mean anything. A rejected or cancelled indent cannot be revived — the
 * answer to "can we buy this" has been given, and a second yes on the same number would make the
 * audit trail lie — so the firm raises a new one.
 */
const MOVES: Record<RequisitionStatus, RequisitionStatus[]> = {
  draft: ['pending', 'cancelled'],
  pending: ['approved', 'rejected', 'cancelled'],
  approved: ['ordered', 'cancelled'],
  rejected: [],
  ordered: [],
  cancelled: [],
};

export function canMoveRequisition(from: RequisitionStatus, to: RequisitionStatus): boolean {
  return MOVES[from]?.includes(to) ?? false;
}

export function requisitionMoves(from: RequisitionStatus): RequisitionStatus[] {
  return MOVES[from] ?? [];
}

/**
 * Why this decision is not allowed, in the words an operator can act on. Two rules do the work:
 * the status has to permit the move, and the person who asked cannot be the person who says yes
 * — the same §17.3 separation the voucher queue already enforces.
 */
export function requisitionDecisionProblem(
  row: PurchaseRequisition,
  decision: 'approved' | 'rejected',
  actor: string,
): string | null {
  if (!canMoveRequisition(row.status, decision)) {
    return `An indent marked ${requisitionStatusLabel(row.status)} cannot be ${decision} — it has to be pending approval first.`;
  }
  const same = (row.raisedBy ?? '').trim().toLowerCase() === (actor ?? '').trim().toLowerCase();
  if (same && (actor ?? '').trim()) {
    return `${row.raisedBy} raised this indent, so the same person cannot ${
      decision === 'approved' ? 'approve' : 'reject'
    } it (§17.3). Someone holding requisition.approve has to decide.`;
  }
  if (decision === 'approved' && !(row.reason ?? '').trim()) {
    return 'No reason is recorded on this indent — approve it only after the raiser states what it is for.';
  }
  return null;
}

/**
 * Days an indent has been waiting. Measured from the date it was raised, because the clock the
 * store-keeper cares about starts when they asked, not when it reached the approver's screen.
 */
export function requisitionAge(row: PurchaseRequisition, today: ISODate): number {
  const from = Date.parse(`${row.date}T00:00:00Z`);
  const to = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.max(0, Math.round((to - from) / 86_400_000));
}

/** True when the goods were needed before today and the indent has not been ordered. */
export function requisitionOverdue(row: PurchaseRequisition, today: ISODate): boolean {
  if (row.status === 'ordered' || row.status === 'cancelled' || row.status === 'rejected') return false;
  return Boolean(row.requiredBy && row.requiredBy < today);
}

export interface RequisitionFunnel {
  total: number;
  counts: Record<RequisitionStatus, number>;
  pending: number;
  approved: number;
  pendingValue: number;
  approvedValue: number;
  overdue: number;
  oldestDays: number;
  /** Pending longer than a working week — the number a purchasing manager is judged on. */
  stale: number;
}

/** The one-glance answer to "what is stuck in purchasing". */
export function requisitionFunnel(
  rows: PurchaseRequisition[],
  today: ISODate,
): RequisitionFunnel {
  const counts = REQUISITION_STATUSES.reduce(
    (acc, row) => ({ ...acc, [row.id]: 0 }),
    {} as Record<RequisitionStatus, number>,
  );
  let pendingValue = 0;
  let approvedValue = 0;
  let overdue = 0;
  let oldestDays = 0;
  let stale = 0;
  for (const row of rows ?? []) {
    counts[row.status] = (counts[row.status] ?? 0) + 1;
    if (row.status === 'pending') {
      pendingValue += row.estimatedValue || 0;
      const age = requisitionAge(row, today);
      oldestDays = Math.max(oldestDays, age);
      if (age > 7) stale += 1;
    }
    if (row.status === 'approved') approvedValue += row.estimatedValue || 0;
    if (requisitionOverdue(row, today)) overdue += 1;
  }
  return {
    total: (rows ?? []).length,
    counts,
    pending: counts.pending ?? 0,
    approved: counts.approved ?? 0,
    pendingValue: round2(pendingValue),
    approvedValue: round2(approvedValue),
    overdue,
    oldestDays,
    stale,
  };
}

/**
 * The approved indent becomes a purchase order, and this is the only place the two documents
 * meet. The supplier is the one the raiser suggested; if nobody knew, the order opens on
 * "Supplier to be nominated" so the buyer can still act on it. Lines carry the estimate as the
 * order rate — an indent is not a quote, and the buyer is free to change it on the order.
 */
export function requisitionToOrder(
  row: PurchaseRequisition,
  items: StockItem[],
  date: ISODate,
  number: string,
): ErpOrder {
  const lines: VoucherLine[] = row.lines.map((line) => {
    const item = items.find(
      (candidate) =>
        candidate.id === line.stockItemId ||
        candidate.name.trim().toLowerCase() === line.description.trim().toLowerCase(),
    );
    const quantity = Number(line.quantity) || 0;
    const rate = Number(line.estRate) || 0;
    return {
      ledgerName: item?.name ?? line.description.trim(),
      stockItemId: item?.id,
      hsn: item?.hsn,
      narration: item ? undefined : line.description.trim(),
      quantity,
      rate,
      taxable: round2(quantity * rate),
      gstRate: item?.gstRate ?? 18,
      unit: line.unit ?? item?.unit ?? 'Nos',
    };
  });
  const total = round2(lines.reduce((sum, line) => sum + (line.taxable || 0), 0));
  return {
    id: uid('ord'),
    clientId: row.clientId,
    kind: 'purchase_order',
    number,
    date,
    partyName: row.supplierSuggestion?.trim() || 'Supplier to be nominated',
    lines,
    total,
    status: 'open',
    notes: `Against requisition ${row.number}${row.reason ? ` — ${row.reason}` : ''}`,
    createdAt: new Date().toISOString(),
  };
}
