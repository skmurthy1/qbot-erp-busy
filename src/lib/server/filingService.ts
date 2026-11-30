// Return snapshots + the ARN evidence register (blueprint §28.1–§28.3, F-24, UI-520).
// The returns screen computes; this module remembers. A snapshot is the bundle exactly
// as exported (immutable payload + a hash of the money), a filing row is the ARN a
// human read off the portal acknowledgement. Together they answer the two questions an
// audit asks: "what did we file" and "did the books move afterwards".
import { createHash } from 'node:crypto';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { returnFilings, returnSnapshots } from '@/db/schema';
import { recordAudit } from './audit';
import { buildReturnsBundle, loadReturnVouchers, periodTotals, type ReturnsFirm } from './returnsService';
import {
  FORMS,
  FORM_LABEL,
  arnProblem,
  canonicalJson,
  filingRecords,
  moneyVariance,
  normalizeArn,
  snapshotDelta,
  type DeltaRow,
  type FilingView,
  type ReturnForm,
  type SnapshotTotals,
  type SnapshotView,
} from '@/lib/domain/returnSnapshot';
import { isQuarterPeriod, resolvePeriod } from '@/lib/domain/gstFiling';
import { checkReason } from '@/lib/domain/voucherLifecycle';
import { financialYearLabel, nowISO, todayLocal } from '@/lib/domain/date';
import type { FilingRecord, ReturnVoucher } from '@/lib/domain/gstFiling';

export class FilingError extends Error {}

export interface FilingActor {
  userId: number;
  name: string;
  role: string;
}

type SnapshotRow = typeof returnSnapshots.$inferSelect;
type FilingRow = typeof returnFilings.$inferSelect;

/** A snapshot row narrowed to the money it remembers. */
function snapshotTotalsOf(row: Pick<SnapshotRow, keyof SnapshotTotals>): SnapshotTotals {
  return {
    documents: row.documents,
    cancelledDocuments: row.cancelledDocuments,
    taxable: row.taxable,
    cgst: row.cgst,
    sgst: row.sgst,
    igst: row.igst,
    cess: row.cess,
    payable: row.payable,
  };
}

/** sha256 over the canonical bundle with the volatile stamp dropped (§42 retention:
 *  the hash must survive a re-export of unchanged books and break on changed ones). */
export function bookHashOf(bundle: unknown): string {
  return createHash('sha256').update(canonicalJson(bundle)).digest('hex');
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function assertPeriod(period: string): string {
  const value = (period || '').trim();
  if (!MONTH_RE.test(value) && !isQuarterPeriod(value)) {
    throw new FilingError('Pick a tax period first — an ARN belongs to a month or a QRMP quarter.');
  }
  return value;
}

export function isReturnForm(value: string): value is ReturnForm {
  return (FORMS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function loadSnapshotRows(clientFirmId: number, period?: string): Promise<SnapshotRow[]> {
  const where = period
    ? and(eq(returnSnapshots.clientFirmId, clientFirmId), eq(returnSnapshots.period, period))
    : eq(returnSnapshots.clientFirmId, clientFirmId);
  return db
    .select()
    .from(returnSnapshots)
    .where(where)
    .orderBy(desc(returnSnapshots.createdAt), desc(returnSnapshots.id));
}

export async function loadFilingRows(clientFirmId: number): Promise<FilingRow[]> {
  return db
    .select()
    .from(returnFilings)
    .where(eq(returnFilings.clientFirmId, clientFirmId))
    .orderBy(asc(returnFilings.period), asc(returnFilings.form));
}

/** The shape `buildReturnsBundle` takes: one entry per filed period with its ARNs. */
export async function loadFilingRecords(clientFirmId: number): Promise<FilingRecord[]> {
  return filingRecords(await loadFilingRows(clientFirmId));
}

// ---------------------------------------------------------------------------
// Snapshot — "these are the figures I exported"
// ---------------------------------------------------------------------------

export interface SnapshotResult {
  id: number;
  period: string;
  bookHash: string;
  figures: SnapshotTotals;
  /** 1 for the first snapshot of a period, then one per re-export. Every version is
   *  kept: an amendment is judged against the figures that were actually filed. */
  sequence: number;
  /** Money movement between the previous snapshot and this one. */
  delta: DeltaRow[];
  bundleJson: string;
}

/**
 * Freeze the current working figures for one period. The payload is the same bundle the
 * export endpoint serves, so the retained JSON *is* the artefact the CA handed over.
 */
export async function createSnapshot(
  firm: ReturnsFirm,
  periodId: string,
  actor: FilingActor,
  note?: string,
): Promise<SnapshotResult> {
  const period = assertPeriod(periodId);
  const vouchers = await loadReturnVouchers(firm.id);
  const [priorFilings, earlier] = await Promise.all([
    loadFilingRows(firm.id),
    loadSnapshotRows(firm.id, period),
  ]);
  const bundle = buildReturnsBundle(firm, vouchers, period, filingRecords(priorFilings), todayLocal());
  const figures = bundle.figures;
  const hash = bookHashOf(bundle);
  const payload = JSON.stringify({ ...bundle, focus: 'snapshot', snapshotHash: hash }, null, 2);
  const previous = earlier[0] ?? null;

  const inserted = await db
    .insert(returnSnapshots)
    .values({
      clientFirmId: firm.id,
      period,
      fyLabel: financialYearLabel(resolvePeriod(period).from),
      bookHash: hash,
      payload,
      documents: figures.documents,
      cancelledDocuments: figures.cancelledDocuments,
      taxable: figures.taxable,
      cgst: figures.cgst,
      sgst: figures.sgst,
      igst: figures.igst,
      cess: figures.cess,
      payable: figures.payable,
      schemaVersion: 1,
      note: note?.trim() || null,
      createdByUserId: actor.userId,
      createdAt: nowISO(),
    })
    .returning({ id: returnSnapshots.id });

  const id = inserted[0].id;
  const delta = previous ? snapshotDelta(snapshotTotalsOf(previous), figures) : [];
  recordAudit({
    clientFirmId: firm.id,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'return.snapshot',
    entityType: 'return_snapshot',
    entityId: String(id),
    detail: {
      period,
      bookHash: hash,
      sequence: earlier.length + 1,
      supersedes: previous?.id ?? null,
      delta: delta.map((row) => `${row.key} ${row.before} → ${row.after}`),
      figures,
      note: note?.trim() || null,
    },
  });
  return { id, period, bookHash: hash, figures, sequence: earlier.length + 1, delta, bundleJson: payload };
}

// ---------------------------------------------------------------------------
// Filing — "the portal gave me this ARN"
// ---------------------------------------------------------------------------

export interface RecordFilingInput {
  firm: ReturnsFirm;
  period: string;
  form: string;
  arn: string;
  filedOn: string;
  isNil?: boolean;
  liability?: number;
  remarks?: string;
  /** Link to a specific snapshot; defaults to the latest for the period. */
  snapshotId?: number | null;
}

export interface RecordFilingResult {
  id: number;
  arn: string;
  form: ReturnForm;
  period: string;
  snapshotId: number;
  bookHash: string;
  /** ₹ drift between the snapshot and the books at the moment of recording (§28.3). */
  variance: number;
  varianceNote: string | null;
  refiled: boolean;
}

/**
 * §28.2: an ARN is what promotes a period to 'filed', so it is mandatory and
 * shape-checked. §28.3: it is evidence *about a snapshot*, so a snapshot has to exist.
 * Drift between the two is allowed — the register records it loudly instead of
 * blocking a human who is telling the truth about what the portal did.
 */
export async function recordFiling(input: RecordFilingInput, actor: FilingActor): Promise<RecordFilingResult> {
  const period = assertPeriod(input.period);
  const form = (input.form || '').trim().toLowerCase();
  if (!isReturnForm(form)) {
    throw new FilingError(`Record one of ${FORMS.map((entry) => FORM_LABEL[entry]).join(', ')}.`);
  }
  const problem = arnProblem(input.arn);
  if (problem) throw new FilingError(problem);
  const arn = normalizeArn(input.arn);

  const filedOn = (input.filedOn || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(filedOn)) {
    throw new FilingError('Enter the filing date printed on the acknowledgement (YYYY-MM-DD).');
  }
  if (filedOn > todayLocal()) {
    throw new FilingError('A return cannot be filed in the future — the ARN date is the portal date.');
  }

  const snapshots = await loadSnapshotRows(input.firm.id, period);
  const chosen = input.snapshotId
    ? snapshots.find((row) => row.id === input.snapshotId)
    : (snapshots[0] ?? null);
  if (!chosen) {
    throw new FilingError(
      `No snapshot exists for ${period}. Use "Snapshot these figures" first — an ARN is evidence about a specific set of numbers (§28.3).`,
    );
  }

  const vouchers = await loadReturnVouchers(input.firm.id);
  const stored = snapshotTotalsOf(chosen);
  const current = periodTotals(input.firm, vouchers, period);
  const delta = snapshotDelta(stored, current);
  const variance = moneyVariance(delta);
  // Label the snapshot the way the register lists it (#1 is the first export of the
  // period), not by its row id — the CA reads the register, not the database.
  const chosenSequence = snapshots.length - snapshots.findIndex((row) => row.id === chosen.id);
  const varianceNote =
    variance > 0 || delta.length > 0
      ? `Books moved after snapshot #${chosenSequence}: ${delta.map((row) => `${row.label} ${row.before} → ${row.after}`).join('; ')}. The ARN is recorded against the snapshot, not the current books.`
      : null;

  const remarks = input.remarks?.trim() || null;
  const isNil = input.isNil ? 1 : 0;
  const rawLiability = input.liability;
  const liability = rawLiability == null || Number.isNaN(Number(rawLiability)) ? stored.payable : Number(rawLiability);
  const [existing] = await db
    .select({ id: returnFilings.id, arn: returnFilings.arn, status: returnFilings.status })
    .from(returnFilings)
    .where(
      and(
        eq(returnFilings.clientFirmId, input.firm.id),
        eq(returnFilings.period, period),
        eq(returnFilings.form, form),
      ),
    );

  const values = {
    snapshotId: chosen.id,
    arn,
    filedOn,
    isNil,
    liability,
    remarks,
    status: 'filed',
    reopenReason: null,
    reopenedAt: null,
    recordedByUserId: actor.userId,
    recordedAt: nowISO(),
  };

  let id: number;
  if (existing) {
    await db
      .update(returnFilings)
      .set(values)
      .where(and(eq(returnFilings.clientFirmId, input.firm.id), eq(returnFilings.id, existing.id)));
    id = existing.id;
  } else {
    const inserted = await db
      .insert(returnFilings)
      .values({ clientFirmId: input.firm.id, period, form, ...values })
      .returning({ id: returnFilings.id });
    id = inserted[0].id;
  }

  recordAudit({
    clientFirmId: input.firm.id,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'return.mark_filed',
    entityType: 'return_filing',
    entityId: String(id),
    detail: {
      period,
      form,
      arn,
      filedOn,
      isNil: !!isNil,
      liability,
      snapshotId: chosen.id,
      bookHash: chosen.bookHash,
      variance,
      varianceNote,
      remarks,
      refiled: !!existing,
      previousArn: existing?.arn ?? null,
      previousStatus: existing?.status ?? null,
    },
  });
  return {
    id,
    arn,
    form,
    period,
    snapshotId: chosen.id,
    bookHash: chosen.bookHash,
    variance,
    varianceNote,
    refiled: !!existing,
  };
}

/** P-144 "undo filed": the ARN stays on the row as evidence of a wrong assertion, the
 *  status drops so the calendar returns to pending/overdue, and both events audit. */
export async function reopenFiling(
  filingId: number,
  clientFirmId: number,
  reason: string,
  actor: FilingActor,
): Promise<{ id: number; period: string; form: string; arn: string }> {
  const guard = checkReason(reason, 'undo');
  if (!guard.ok) throw new FilingError(guard.message);
  const [row] = await db
    .select()
    .from(returnFilings)
    .where(and(eq(returnFilings.clientFirmId, clientFirmId), eq(returnFilings.id, filingId)));
  if (!row) throw new FilingError('That filing row no longer exists.');
  if (row.status !== 'filed') {
    throw new FilingError(`This ${FORM_LABEL[row.form] ?? row.form} row is already ${row.status}.`);
  }

  await db
    .update(returnFilings)
    .set({ status: 'reopened', reopenReason: guard.message, reopenedAt: nowISO() })
    .where(and(eq(returnFilings.clientFirmId, clientFirmId), eq(returnFilings.id, filingId)));

  recordAudit({
    clientFirmId,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'return.undo_filed',
    entityType: 'return_filing',
    entityId: String(filingId),
    detail: { period: row.period, form: row.form, arn: row.arn, reason: guard.message, wasFiledOn: row.filedOn },
  });
  return { id: filingId, period: row.period, form: row.form, arn: row.arn };
}

// ---------------------------------------------------------------------------
// The view the returns screen and the JSON export render
// ---------------------------------------------------------------------------

/**
 * Pair every snapshot of the period with the books as they stand now. `vouchers` is the
 * list the screen already loaded, so the whole register costs no extra queries.
 */
export function buildFilingView(
  firm: ReturnsFirm,
  vouchers: ReturnVoucher[],
  periodId: string,
  snapshots: SnapshotRow[],
  filings: FilingRow[],
): FilingView {
  const period = assertPeriod(periodId);
  const ofPeriod = snapshots.filter((row) => row.period === period);
  const views: SnapshotView[] = ofPeriod.map((row, index) => {
    const stored = snapshotTotalsOf(row);
    const current = periodTotals(firm, vouchers, row.period);
    const delta = snapshotDelta(stored, current);
    return {
      id: row.id,
      period: row.period,
      createdAt: row.createdAt,
      bookHash: row.bookHash,
      note: row.note,
      schemaVersion: row.schemaVersion,
      sequence: ofPeriod.length - index,
      stored,
      current,
      delta,
      variance: moneyVariance(delta),
      filings: filings.filter((entry) => entry.period === row.period),
    };
  });

  const periodFilings = filings.filter((entry) => entry.period === period);
  const filedForms = periodFilings.filter((entry) => entry.status === 'filed').map((entry) => entry.form);
  const latest = views[0] ?? null;
  return {
    period,
    snapshots: views,
    latest,
    drift: !!latest && (latest.variance > 0 || latest.delta.length > 0),
    filings: periodFilings,
    filedForms,
    periodClosed: filedForms.includes('gstr1') && filedForms.includes('gstr3b'),
    records: filingRecords(filings),
    history: filings,
  };
}
