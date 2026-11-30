// Return snapshot + filing evidence maths (blueprint §28.1–§28.3, F-24). Pure on
// purpose: hashing needs the canonical serialisation, and the CA's question — "did
// the books move after we filed?" — is arithmetic, not a database call.
import { round2 } from './money';
import type { FilingRecord } from './gstFiling';
import type { ISODate } from './types';

/** The money-bearing subset of a returns bundle that a snapshot has to remember.
 *  Stored next to the full payload so the register grid and the variance check work
 *  without re-parsing JSON. */
export interface SnapshotTotals {
  documents: number;
  cancelledDocuments: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  payable: number;
}

/** Bundle shape `totalsOf` reads (structural, so the service keeps its types). */
export interface BundleForTotals {
  totals: { documents: number; cancelledDocuments: number };
  gstr1: { taxable: number; cgst: number; sgst: number; igst: number; cess: number };
  gstr3b: { payable: number };
}

/** Keys that differ between two exports of identical books. They must not take part
 *  in the hash, or every re-export would look like a change in the ledger. */
export const VOLATILE_KEYS: readonly string[] = ['generatedAt'];

function canonicalize(value: unknown, drop: Set<string>): unknown {
  if (Array.isArray(value)) return value.map((entry) => canonicalize(entry, drop));
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (drop.has(key) || source[key] === undefined) continue;
      out[key] = canonicalize(source[key], drop);
    }
    return out;
  }
  return value;
}

/** Stable JSON: object keys sorted recursively, arrays left in order (a document
 *  list is ordered data, and re-ordering it would be a real change). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value, new Set(VOLATILE_KEYS)));
}

export function totalsOf(bundle: BundleForTotals): SnapshotTotals {
  return {
    documents: bundle.totals.documents,
    cancelledDocuments: bundle.totals.cancelledDocuments,
    taxable: round2(bundle.gstr1.taxable),
    cgst: round2(bundle.gstr1.cgst),
    sgst: round2(bundle.gstr1.sgst),
    igst: round2(bundle.gstr1.igst),
    cess: round2(bundle.gstr1.cess),
    payable: round2(bundle.gstr3b.payable),
  };
}

export interface DeltaRow {
  key: keyof SnapshotTotals;
  label: string;
  kind: 'money' | 'count';
  before: number;
  after: number;
  diff: number;
}

const DELTA_FIELDS: { key: keyof SnapshotTotals; label: string; kind: 'money' | 'count' }[] = [
  { key: 'taxable', label: 'Table 4 taxable value', kind: 'money' },
  { key: 'cgst', label: 'CGST', kind: 'money' },
  { key: 'sgst', label: 'SGST / UTGST', kind: 'money' },
  { key: 'igst', label: 'IGST', kind: 'money' },
  { key: 'cess', label: 'Compensation cess', kind: 'money' },
  { key: 'payable', label: 'Net tax payable (3B)', kind: 'money' },
  { key: 'documents', label: 'Outward documents', kind: 'count' },
  { key: 'cancelledDocuments', label: 'Cancelled documents', kind: 'count' },
];

/** Rows that differ between a snapshot and the books as they stand now. Empty means
 *  the export the CA keyed into the portal still describes the ledger exactly. */
export function snapshotDelta(snapshot: SnapshotTotals, current: SnapshotTotals): DeltaRow[] {
  const rows: DeltaRow[] = [];
  for (const field of DELTA_FIELDS) {
    const before = round2(Number(snapshot[field.key]) || 0);
    const after = round2(Number(current[field.key]) || 0);
    const diff = round2(after - before);
    if (diff === 0) continue;
    rows.push({ key: field.key, label: field.label, kind: field.kind, before, after, diff });
  }
  return rows;
}

/** ₹ movement between the filed figures and the books — the headline on the banner.
 *  Payable is excluded: it is derived from the four tax heads and would double-count. */
export function moneyVariance(delta: DeltaRow[]): number {
  return round2(
    delta
      .filter((row) => row.kind === 'money' && row.key !== 'payable')
      .reduce((sum, row) => sum + Math.abs(row.diff), 0),
  );
}

export function booksMoved(snapshot: SnapshotTotals, current: SnapshotTotals): boolean {
  return snapshotDelta(snapshot, current).length > 0;
}

// ---------------------------------------------------------------------------
// ARN capture (F-24) — shape only. Nexora never talks to GSTN, so an ARN is an
// assertion by a named human; the job here is to catch a transcription slip.
// ---------------------------------------------------------------------------

export const FORM_LABEL: Record<string, string> = {
  gstr1: 'GSTR-1',
  gstr3b: 'GSTR-3B',
  gstr9: 'GSTR-9',
};

export const FORMS = ['gstr1', 'gstr3b', 'gstr9'] as const;
export type ReturnForm = (typeof FORMS)[number];

/** Uppercase, no separators — how the portal prints it. */
export function normalizeArn(raw: string | null | undefined): string {
  return String(raw ?? '').toUpperCase().replace(/[\s-]/g, '').trim();
}

/** The portal ARN is 15 characters (filing date DDMMYY, a serial, a check letter).
 *  Returns the message to show, or null when the shape is acceptable. */
export function arnProblem(raw: string | null | undefined): string | null {
  const arn = normalizeArn(raw);
  if (!arn) {
    return 'Record the ARN printed on the portal acknowledgement — a filing with no evidence is a liability, not an accomplishment (§28.2).';
  }
  if (!/^[0-9A-Z]+$/.test(arn)) {
    return `ARN "${arn}" has characters the portal never prints. Use letters and digits only, without spaces or dashes.`;
  }
  if (arn.length !== 15) {
    return `ARN "${arn}" is ${arn.length} characters. The acknowledgement number is 15 — check for a dropped or duplicated digit.`;
  }
  if (!/[0-9]/.test(arn)) return `ARN "${arn}" has no digits, which the portal numbering never produces.`;
  return null;
}

export interface FilingEvidenceRow {
  period: string;
  form: string;
  arn: string;
  /** filed | reopened */
  status: string;
}

/**
 * Flatten the register into the `FilingRecord[]` the calendar and the GSTR-9 maths
 * already take (§28.2: only a live 'filed' row promotes a period — a reopened one
 * goes back to pending/overdue by due date, and the row stays as evidence).
 */
export function filingRecords(rows: FilingEvidenceRow[]): FilingRecord[] {
  const byPeriod = new Map<string, FilingRecord>();
  for (const row of rows) {
    if (row.status !== 'filed') continue;
    const entry = byPeriod.get(row.period) ?? { period: row.period };
    if (row.form === 'gstr1') entry.gstr1Arn = row.arn;
    if (row.form === 'gstr3b') entry.gstr3bArn = row.arn;
    if (row.form === 'gstr9') entry.gstr9Arn = row.arn;
    byPeriod.set(row.period, entry);
  }
  return Array.from(byPeriod.values()).sort((left, right) => left.period.localeCompare(right.period));
}

export function filingsForPeriod(rows: FilingEvidenceRow[], period: string): FilingEvidenceRow[] {
  return rows.filter((row) => row.period === period);
}

// ---------------------------------------------------------------------------
// Register view shapes — declared against the domain types so the maths, the
// service that builds them and the CSV exporter share one definition without
// importing each other.
// ---------------------------------------------------------------------------

/** One `return_filings` row as the screens and exports need it. */
export interface FilingEvidence {
  id: number;
  period: string;
  form: string;
  arn: string;
  filedOn: ISODate;
  isNil: number;
  liability: number;
  remarks: string | null;
  /** filed | reopened */
  status: string;
  reopenReason: string | null;
  reopenedAt: string | null;
  snapshotId: number | null;
}

export interface SnapshotView {
  id: number;
  period: string;
  createdAt: string;
  bookHash: string;
  note: string | null;
  schemaVersion: number;
  /** Numbered in export order: the first snapshot of a period is #1, and the newest
   *  carries the highest number, so the register and the audit trail agree. */
  sequence: number;
  stored: SnapshotTotals;
  current: SnapshotTotals;
  delta: DeltaRow[];
  variance: number;
  filings: FilingEvidence[];
}

export interface FilingView {
  period: string;
  snapshots: SnapshotView[];
  latest: SnapshotView | null;
  /** Money or document counts moved since the snapshot the ARNs would key to (§28.3). */
  drift: boolean;
  filings: FilingEvidence[];
  filedForms: string[];
  /** GSTR-1 and GSTR-3B both carry a live ARN — the period is genuinely closed. */
  periodClosed: boolean;
  records: FilingRecord[];
  history: FilingEvidence[];
}
