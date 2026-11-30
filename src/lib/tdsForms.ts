/**
 * TDS / TCS statement file builders — §30.4 (lines 2967-2978) and Appendix K.3
 * line 144 (TRACES FVU record families) / K.4 (the shared envelope).
 *
 * The product prepares and exports; it never asserts that a portal schema is
 * stable (App. K line 5008+). So each builder returns a canonical document plus
 * the CSV view of the same rows, and runs the validation the blueprint names
 * before handing anything back: control totals against detail sums, PAN format,
 * the 7-digit BSR, the act-version derivation, the cross-quarter duplicate and
 * the orphan challan. Failures come back in `issues` and set `ok = false` so the
 * screen blocks the download instead of producing a file that defaults.
 *
 * Pure module: the generation timestamp is an argument, never `Date.now()`
 * (SPEC-157 line 2976 wants byte-identical regeneration modulo that field).
 */
import type { ISODate } from '@/types/admin';
import type { ErpDataset, TdsChallan } from '@/types/erp';
import {
  actVersionFor,
  allDeductions,
  challanBalance,
  challanPeriod,
  challanSectionOf,
  challanMajorHeadOf,
  challanSubHeadOf,
  computeTds,
  complianceEvent,
  depositDueDate,
  financialYearStartYear,
  form141DueDate,
  impliedCollections,
  isValidBsr,
  isValidPan,
  isValidTan,
  lateFee,
  natureTag,
  periodTag,
  quarterOf,
  quarterWindow,
  readComplianceEvents,
  resolveSection,
  sectionByKey,
  statementDueDate,
  taxYearOf,
  validateChallan,
  type ActVersion,
  type ChallanBalanceRow,
  type ChallanReconRow,
  type ComplianceEventKind,
  type DeductionLike,
  type PartyClass,
  type PanStatus,
  type QuarterId,
  type TdsComputation,
  type TracesRow,
} from './tds';
import { toCsv } from './csv';
import { daysBetween } from './date';
import { round2 } from './money';

/** App. K.1 line 5110 — every export records the schema row it was built against. */
export const TDS_SCHEMA_VERSION = 'traces-fvu-2026.1-pinned';
/** App. J line 4910: the master ships as versioned reference data, not constants. */
export const TDS_MASTER_VERSION = 'app-J-2026-04-01';

export type StatementFamily =
  | 'salary'
  | 'resident_non_salary'
  | 'non_resident'
  | 'tcs'
  | 'challan_cum_statement';

/** §30.1 lines 2901-2905 — the pair table that decides the file name. */
export const FAMILY_FORMS: Record<
  StatementFamily,
  { label: string; legacy: string; next: string; sourceRef: string }
> = {
  salary: { label: 'Quarterly TDS — salary', legacy: '24Q', next: '138', sourceRef: '§30.1 line 2901' },
  resident_non_salary: { label: 'Quarterly TDS — resident non-salary', legacy: '26Q', next: '140', sourceRef: '§30.1 line 2902' },
  non_resident: { label: 'Quarterly TDS — non-resident', legacy: '27Q', next: '144', sourceRef: '§30.1 line 2903' },
  tcs: { label: 'Quarterly TCS', legacy: '27EQ', next: '143', sourceRef: '§30.1 line 2904' },
  challan_cum_statement: {
    label: 'Challan-cum-statement — property, rent, JDA, VDA',
    legacy: '26QB / 26QC / 26QD / 26QE',
    next: '141',
    sourceRef: '§30.1 line 2905',
  },
};

export type CertificateKind = '16' | '16A' | '27D' | '130' | '131' | '133';

/** §30.1 lines 2907-2909 — certificates print both numbers in the transition year. */
export const CERTIFICATE_PAIRS: {
  kind: 'salary' | 'non_salary' | 'tcs';
  legacy: CertificateKind;
  next: CertificateKind;
  timing: string;
  sourceRef: string;
}[] = [
  { kind: 'salary', legacy: '16', next: '130', timing: '15 June following the Tax Year', sourceRef: '§30.1 line 2907' },
  { kind: 'non_salary', legacy: '16A', next: '131', timing: 'within 15 days of the statement due date', sourceRef: '§30.1 line 2908' },
  { kind: 'tcs', legacy: '27D', next: '133', timing: 'same 15-day rule', sourceRef: '§30.1 line 2909' },
];

export type CorrectionKind = 'C1' | 'C2' | 'C3';

/** §30.4 line 2971 — what each correction kind may touch. */
export const CORRECTION_SCOPE: Record<CorrectionKind, string> = {
  C1: 'No change to deductee data — challan-only fix',
  C2: 'Minor deductee changes (name, PAN, address)',
  C3: 'Add deductee rows or change amounts — inherits the parent challan pool',
};

export interface TdsFormIssue {
  code: string;
  severity: 'error' | 'warning';
  pointer: string;
  message: string;
}

export interface TdsFormControl {
  detailRecords: number;
  challanRecords: number;
  grossAmount: number;
  taxDeducted: number;
  taxDeposited: number;
  interest: number;
  lateFee: number;
  checksum: string;
}

export interface TdsFormArtifact {
  family: StatementFamily | 'certificate' | 'correction' | '15ca' | '15cb' | 'audit';
  form: string;
  formLegacy: string;
  label: string;
  quarter: QuarterId | '';
  fyStartYear: number;
  periodLabel: string;
  fileName: string;
  json: Record<string, unknown>;
  csvRows: (string | number)[][];
  csv: string;
  control: TdsFormControl;
  issues: TdsFormIssue[];
  ok: boolean;
}

export interface DeductorIdentity {
  name: string;
  tan: string;
  pan: string | null;
  gstin?: string | null;
  address?: string;
  pinVerified?: boolean;
}

export interface StatementInput {
  dataset: ErpDataset;
  deductor: DeductorIdentity;
  family: StatementFamily;
  quarter: QuarterId;
  fyStartYear: number;
  generatedAt: string;
  nature?: 'Regular' | 'Correction' | 'Final';
  /** §30.4 line 2967 — the token of the statement being corrected. */
  token?: string;
  /** Rows the operator chose to include; defaults to every row in the quarter. */
  deductions?: DeductionLike[];
  challans?: TdsChallan[];
  /** App. N #1 — an export for a 393 payment type with no code stays blocked. */
  allowMissingPaymentCode?: boolean;
}

/** Amounts are strings, never floats (App. K.5 line 5170 "the portal rejects 12.000000001"). */
export const money = (value: number): string => round2(value).toFixed(2);
/** The FVU takes whole rupees; the books keep two decimals (§30.2 states no rounding). */
export const whole = (value: number): number => Math.round(value);

/** §30.1 line 2898 — the family's form number follows the period of deduction. */
export function familyForm(family: StatementFamily, periodEnd: ISODate): { form: string; legacy: string } {
  const pair = FAMILY_FORMS[family];
  const modern = periodEnd >= '2026-04-01';
  if (family === 'challan_cum_statement') return { form: modern ? '141' : '26QB/C/D/E', legacy: pair.legacy };
  return { form: modern ? pair.next : pair.legacy, legacy: pair.legacy };
}

/** Route a deduction row to its statement family from the versioned master. */
export function routeFamily(row: { section: string; partyClass?: PartyClass }): StatementFamily {
  const section = resolveSection(row.section) ?? sectionByKey(row.section);
  if (!section) return 'resident_non_salary';
  if (row.partyClass === 'non_resident' || section.payeeScope === 'non_resident') return 'non_resident';
  if (section.challanCumStatement) return 'challan_cum_statement';
  if (section.form === '138' || section.formLegacy === '24Q') return 'salary';
  if (section.form === '143' || section.formLegacy === '27EQ') return 'tcs';
  return 'resident_non_salary';
}

/** App. K.4 lines 5152-5164 — the one header shape every artefact carries. */
export function buildEnvelope(input: {
  form: string;
  dataset: ErpDataset;
  deductor: DeductorIdentity;
  period: string;
  fyStartYear: number;
  filingType: 'normal' | 'nil' | 'correction' | 'final';
  sectionPointers: string[];
  reconciliation?: { books: number; filed: number; delta: number; reason: string }[];
  warnings?: TdsFormIssue[];
  evidence?: Record<string, unknown>;
  generatedAt: string;
}): Record<string, unknown> {
  return {
    envelope: {
      form: input.form,
      schema_version: TDS_SCHEMA_VERSION,
      master_version: TDS_MASTER_VERSION,
      gstin: input.deductor.gstin ?? null,
      company_id: input.dataset.period.label,
      firm_id: input.deductor.tan,
      period: input.period,
      fy: `${input.fyStartYear}-${String((input.fyStartYear + 1) % 100).padStart(2, '0')}`,
      filing_type: input.filingType,
      section_pointers: input.sectionPointers,
      reconciliation: input.reconciliation ?? [],
      evidence: input.evidence ?? { payload_hash: null, portal_timestamp: null },
      warnings: (input.warnings ?? []).map((issue) => ({ pointer: issue.pointer, text: issue.message })),
      generated_at: input.generatedAt,
    },
  };
}

/** Deterministic content hash (FNV-1a over the detail rows) for SPEC-157 line 2976. */
export function rowsChecksum(rows: (string | number)[][]): string {
  let hash = 0x811c9dc5;
  const text = rows.map((row) => row.join('|')).join('\n');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/* ------------------------------------------------------------------ *
 * Pre-validation — UI-602 lines 2956-2965
 * ------------------------------------------------------------------ */

export interface Diagnostic {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  count: number;
  pointers: string[];
}

/**
 * The statement workbench exists so the CA sees, before generating a file, every
 * reason the file would default (UI-602 line 2954). Each diagnostic below is one
 * row of that table.
 */
export function statementDiagnostics(input: {
  dataset: ErpDataset;
  family: StatementFamily;
  quarter: QuarterId;
  fyStartYear: number;
  deductions: DeductionLike[];
  challans: TdsChallan[];
  today: ISODate;
}): Diagnostic[] {
  const { quarter, fyStartYear } = input;
  const window = quarterWindow(quarter, fyStartYear);
  const balance = challanBalance({
    deductions: input.deductions,
    challans: input.challans,
    quarter,
    fyStartYear,
    today: input.today,
  });
  const out: Diagnostic[] = [];

  const uncovered = balance.rows.filter((row) => row.shortfall > 0);
  if (uncovered.length) {
    out.push({
      code: 'challan_coverage',
      severity: 'error',
      message: `Tax deducted exceeds verified deposits for ${uncovered.map((row) => row.section).join(', ')} (§30.3 line 2948)`,
      count: uncovered.length,
      pointers: uncovered.map((row) => `/annexure[${row.section}]/deposit_amount`),
    });
  }
  const orphans = balance.allocations.filter((row) => row.allocated === 0);
  if (orphans.length) {
    out.push({
      code: 'orphan_challan',
      severity: 'error',
      message: `${orphans.length} challan(s) with no deductee rows mapped — the classic paid-under-the-wrong-section (UI-602 line 2960)`,
      count: orphans.length,
      pointers: orphans.map((row) => `/challan_details[${row.challanId}]`),
    });
  }
  const badPan = input.deductions.filter((row) => !row.deducteePan || !isValidPan(row.deducteePan));
  if (badPan.length) {
    out.push({
      code: 'pan',
      severity: 'error',
      message: 'PAN missing or malformed on deductee rows — TRACES rejects the file as invalid/missing PAN (§30.4 line 2967)',
      count: badPan.length,
      pointers: badPan.map((row) => `/annexure[${row.id}]/pan`),
    });
  }
  const noBook = input.deductions.filter((row) => !row.voucherNumber);
  if (noBook.length) {
    out.push({
      code: 'book_id',
      severity: 'error',
      message: 'Deductee row without a source voucher reference — the officer asks for the book ID in a scrutiny (UI-602 line 2961)',
      count: noBook.length,
      pointers: noBook.map((row) => `/annexure[${row.id}]/book_id`),
    });
  }
  const outside = input.deductions.filter((row) => row.date < window.from || row.date > window.to);
  if (outside.length) {
    out.push({
      code: 'date_discipline',
      severity: 'error',
      message: `Deduction date outside ${window.from} … ${window.to} (UI-602 line 2962)`,
      count: outside.length,
      pointers: outside.map((row) => `/annexure[${row.id}]/date_of_deduction`),
    });
  }
  const earlyDeposit = balance.rows.filter((row) =>
    row.lines.some((line) => line.paidOn !== null && line.paidOn < line.date),
  );
  if (earlyDeposit.length) {
    out.push({
      code: 'deposit_before_deduction',
      severity: 'error',
      message: 'Deposit date before deduction date (UI-602 line 2962)',
      count: earlyDeposit.length,
      pointers: earlyDeposit.map((row) => `/challan_details[${row.section}]`),
    });
  }
  const interestRows = balance.rows.filter((row) => row.depositInterest > 0 || row.nonDeductionInterest > 0);
  if (interestRows.length) {
    out.push({
      code: 'interest',
      severity: 'warning',
      message: `Rows crossing a month boundary from deduction to deposit — interest at 1.5%/month (or 1% for non-deduction) must be paid and linked (UI-602 line 2963, §30.3 line 2940)`,
      count: interestRows.length,
      pointers: interestRows.map((row) => `/challan_details[${row.section}]/interest`),
    });
  }
  const late141 =
    input.family === 'challan_cum_statement'
      ? input.deductions.filter((row) => input.today > form141DueDate(row.date))
      : [];
  if (late141.length) {
    out.push({
      code: 'form141_clock',
      severity: 'error',
      message: 'Form 141 (ex-26QB/C/D/E) 30-day clock has run (§30.1 line 2905, UI-602 line 2962)',
      count: late141.length,
      pointers: late141.map((row) => `/annexure[${row.id}]/deposit_date`),
    });
  }
  const seen = new Map<string, number>();
  for (const row of input.deductions) {
    const key = `${row.voucherId}|${row.section}|${row.amount}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const dupes = [...seen.entries()].filter(([, count]) => count > 1);
  if (dupes.length) {
    out.push({
      code: 'cross_quarter_duplicate',
      severity: 'error',
      message: 'The same (book ID, section, amount) reported twice — the top cause of a defaulted statement (UI-602 line 2965)',
      count: dupes.length,
      pointers: dupes.map(([key]) => `/annexure/${key}`),
    });
  }
  const badBsr = input.challans.filter((challan) => !isValidBsr(challan.bsr));
  if (badBsr.length) {
    out.push({
      code: 'bsr',
      severity: 'error',
      message: `BSR must be 7 digits (App. J.4 line 4983) — ${badBsr.map((row) => row.bsr || '(blank)').join(', ')}`,
      count: badBsr.length,
      pointers: badBsr.map((row) => `/challan_details[${row.id}]/bsr`),
    });
  }
  const versionClash = input.deductions.filter((row) => {
    const section = resolveSection(row.section);
    if (!section) return false;
    const expected = row.date >= '2026-04-01' ? section.form : section.formLegacy;
    return expected !== computeTds({
      sectionKey: section.key,
      amount: row.base ?? 0,
      panAvailable: !!row.deducteePan,
      onDate: row.date,
    }).form;
  });
  if (versionClash.length) {
    out.push({
      code: 'act_version',
      severity: 'error',
      message: 'A record whose act_version disagrees with its deduction date is a validation error, not a warning (SPEC-155 line 2914)',
      count: versionClash.length,
      pointers: versionClash.map((row) => `/header/${row.id}`),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * The five record families — App. K.3 line 144:
 *   header / deductor / challan_details / annexure (book id) / trailer
 * The doc names the families, not the columns, so the column lists below are
 * [ASSUMED] shapes pinned to TDS_SCHEMA_VERSION and shipped with every file.
 * ------------------------------------------------------------------ */

export interface AnnexureRow {
  book_id: string;
  deductee_name: string;
  pan: string;
  pan_status: PanStatus;
  party_class: PartyClass;
  section_key: string;
  section_legacy: string;
  section_2025: string;
  payment_code: string | null;
  nature_of_payment: string;
  act_version: ActVersion;
  form: string;
  form_legacy: string;
  voucher_number: string;
  payment_date: ISODate;
  quarter: string;
  rate: number;
  gross_amount: string;
  tax_deducted: string;
  deposit_amount: string;
  deposit_date: ISODate | '';
  deposit_due: ISODate;
  challan_bsr: string;
  challan_cin: string;
  interest_months: number;
  interest: string;
  source: 'recorded' | 'implied';
}

export interface ChallanBlock {
  challan_id: string;
  bsr: string;
  cin: string;
  deposit_date: ISODate;
  head: string;
  major_head: string;
  sub_head: string;
  section: string;
  quarter: QuarterId;
  period_label: string;
  amount: string;
  allocated: string;
  unallocated: string;
  ledger: string | null;
  errors: string[];
  warnings: string[];
}

/** Column order per family — the CSV view of exactly the rows in `json`. */
export const ANNEXURE_HEADERS: Record<StatementFamily, (keyof AnnexureRow)[]> = {
  salary: [
    'book_id', 'deductee_name', 'pan', 'pan_status', 'voucher_number', 'payment_date',
    'gross_amount', 'tax_deducted', 'deposit_amount', 'deposit_date', 'challan_cin',
  ],
  resident_non_salary: [
    'book_id', 'deductee_name', 'pan', 'pan_status', 'party_class', 'section_legacy',
    'section_2025', 'payment_code', 'nature_of_payment', 'voucher_number', 'payment_date',
    'rate', 'gross_amount', 'tax_deducted', 'deposit_amount', 'deposit_date', 'challan_cin',
    'interest_months', 'interest',
  ],
  non_resident: [
    'book_id', 'deductee_name', 'pan', 'pan_status', 'party_class', 'section_legacy',
    'section_2025', 'payment_code', 'nature_of_payment', 'voucher_number', 'payment_date',
    'rate', 'gross_amount', 'tax_deducted', 'deposit_amount', 'deposit_date', 'challan_cin',
  ],
  tcs: [
    'book_id', 'deductee_name', 'pan', 'pan_status', 'nature_of_payment', 'voucher_number',
    'payment_date', 'rate', 'gross_amount', 'tax_deducted', 'deposit_amount', 'challan_cin',
  ],
  challan_cum_statement: [
    'book_id', 'deductee_name', 'pan', 'section_legacy', 'section_2025', 'nature_of_payment',
    'voucher_number', 'payment_date', 'gross_amount', 'tax_deducted', 'deposit_amount',
    'deposit_due', 'challan_cin',
  ],
};

/** One deduction row → one annexure record, deposit attributed FIFO (§30.3 line 2948). */
export function annexureOf(row: DeductionLike, balance: ChallanBalanceRow[], challans: TdsChallan[]): AnnexureRow {
  const section = resolveSection(row.section) ?? sectionByKey(row.section);
  const partyClass: PartyClass = (row as { partyClass?: PartyClass }).partyClass ?? 'individual';
  const pan = (row.deducteePan ?? '').trim().toUpperCase();
  const computed = section
    ? computeTds({
        sectionKey: section.key,
        amount: row.base ?? row.amount,
        panAvailable: !!pan,
        deducteeClass: partyClass,
        isCompany: partyClass === 'company',
        onDate: row.date,
      })
    : null;
  const head = balance.find((entry) => entry.section === row.section);
  const line = head?.lines.find((entry) => entry.id === row.id);
  const matched = challans
    .filter((challan) => challanSectionOf(challan.head).toUpperCase() === row.section.toUpperCase())
    .sort((a, b) => (a.depositDate === b.depositDate ? a.cin.localeCompare(b.cin) : a.depositDate < b.depositDate ? -1 : 1));
  return {
    book_id: row.voucherNumber || row.id,
    deductee_name: row.deducteeName || '(unnamed deductee)',
    pan,
    pan_status: pan ? (isValidPan(pan) ? 'valid' : 'missing') : 'missing',
    party_class: partyClass,
    section_key: section?.key ?? row.section,
    section_legacy: section?.legacySection ?? row.section,
    section_2025: section?.act2025 ?? row.section,
    payment_code: section?.paymentCode ?? null,
    nature_of_payment: row.natureOfPayment || computed?.subject || section?.subject || row.section,
    act_version: computed?.actVersion ?? (row.date >= '2026-04-01' ? '2025' : '1961'),
    form: computed?.form ?? (section?.form ?? ''),
    form_legacy: computed?.formLegacy ?? (section?.formLegacy ?? ''),
    voucher_number: row.voucherNumber || '',
    payment_date: row.date,
    quarter: row.quarter,
    rate: row.rate ?? computed?.rate ?? 0,
    gross_amount: money(row.base ?? row.amount),
    tax_deducted: money(row.amount),
    deposit_amount: money(line?.deposited ?? 0),
    deposit_date: line?.paidOn ?? '',
    deposit_due: depositDueDate(row.date),
    challan_bsr: matched[0]?.bsr ?? '',
    challan_cin: matched[0]?.cin ?? '',
    interest_months: line?.months ?? 0,
    interest: money(line?.interest ?? 0),
    source: row.source,
  };
}

/** Collection rows share the annexure shape; nature carries the 206C code (App. J.3). */
export function collectionAnnexure(row: {
  id: string;
  voucherNumber: string;
  date: ISODate;
  quarter: string;
  buyerName: string;
  buyerPan: string | null;
  event: string;
  rate: number;
  base: number;
  amount: number;
  code: string | null;
  challanString: string;
}): AnnexureRow {
  const pan = (row.buyerPan ?? '').trim().toUpperCase();
  return {
    book_id: row.voucherNumber || row.id,
    deductee_name: row.buyerName,
    pan,
    pan_status: pan ? (isValidPan(pan) ? 'valid' : 'missing') : 'missing',
    party_class: 'individual',
    section_key: '206C',
    section_legacy: '206C',
    section_2025: '394',
    payment_code: row.code,
    nature_of_payment: `${row.event}${row.code ? ` — code ${row.code}` : ''}`,
    act_version: row.date >= '2026-04-01' ? '2025' : '1961',
    form: row.date >= '2026-04-01' ? '143' : '27EQ',
    form_legacy: '27EQ',
    voucher_number: row.voucherNumber,
    payment_date: row.date,
    quarter: row.quarter,
    rate: row.rate,
    gross_amount: money(row.base),
    tax_deducted: money(row.amount),
    deposit_amount: money(row.amount),
    deposit_date: '',
    deposit_due: depositDueDate(row.date),
    challan_bsr: '',
    challan_cin: row.challanString,
    interest_months: 0,
    interest: money(0),
    source: 'implied',
  };
}

export function challanBlock(challan: TdsChallan, allocation: { allocated: number } | undefined): ChallanBlock {
  const check = validateChallan(challan);
  const period = challanPeriod(challan);
  return {
    challan_id: challan.id,
    bsr: challan.bsr,
    cin: challan.cin,
    deposit_date: challan.depositDate,
    head: challan.head,
    major_head: challanMajorHeadOf(challan.head),
    sub_head: challanSubHeadOf(challan.head),
    section: challanSectionOf(challan.head),
    quarter: period?.quarter ?? quarterOf(challan.depositDate),
    period_label: period?.periodLabel ?? periodTag(challan.depositDate).label,
    amount: money(challan.amount),
    allocated: money(allocation?.allocated ?? 0),
    unallocated: money(challan.amount - (allocation?.allocated ?? 0)),
    ledger: challan.ledgerName ?? null,
    errors: check.errors,
    warnings: check.warnings,
  };
}

export function annexureCsvRows(family: StatementFamily, rows: AnnexureRow[]): (string | number)[][] {
  const headers = ANNEXURE_HEADERS[family];
  return [headers, ...rows.map((row) => headers.map((key) => row[key] as string | number))];
}

/** The CSV twin of a JSON artefact name. */
export const csvName = (fileName: string): string => fileName.replace(/\.json$/, '.csv');

export interface AssembleInput {
  family: TdsFormArtifact['family'];
  form: string;
  formLegacy: string;
  label: string;
  quarter: QuarterId | '';
  fyStartYear: number;
  periodLabel: string;
  dueDate: ISODate | '';
  deductor: DeductorIdentity;
  dataset: ErpDataset;
  generatedAt: string;
  nature: 'Regular' | 'Correction' | 'Final';
  token?: string;
  annexure: AnnexureRow[];
  challans: ChallanBlock[];
  totals: { gross: number; tax: number; deposit: number; interest: number; lateFee: number };
  sectionPointers: string[];
  extraIssues?: TdsFormIssue[];
  allowMissingPaymentCode?: boolean;
  nilStatement?: boolean;
  evidence?: Record<string, unknown>;
  reconciliation?: { books: number; filed: number; delta: number; reason: string }[];
}

/**
 * §30.4 lines 2967-2978 — the write of a TRACES file: header, deductor,
 * challan_details, annexure by book id, trailer. The trailer is the control
 * record; if it disagrees with the detail sums the file is not handed over.
 */
export function assemble(input: AssembleInput): TdsFormArtifact {
  const headers =
    ANNEXURE_HEADERS[input.family as StatementFamily] ?? ANNEXURE_HEADERS.resident_non_salary;
  const csvRows = [headers, ...input.annexure.map((row) => headers.map((key) => row[key] as string | number))];
  const checksum = rowsChecksum(csvRows);
  const sum = (pick: (row: AnnexureRow) => string) =>
    round2(input.annexure.reduce((acc, row) => acc + Number(pick(row) || 0), 0));
  const detailGross = sum((row) => row.gross_amount);
  const detailTax = sum((row) => row.tax_deducted);
  const detailDeposit = sum((row) => row.deposit_amount);
  const detailInterest = sum((row) => row.interest);
  const issues: TdsFormIssue[] = [];

  if (!input.nilStatement && input.annexure.length === 0) {
    issues.push({
      code: 'empty_statement',
      severity: 'error',
      pointer: '/annexure',
      message: 'No deduction rows in the period — file a nil statement explicitly instead of an empty annexure (§30.4 line 2970)',
    });
  }
  const deltas: [string, number, number][] = [
    ['gross_amount', detailGross, input.totals.gross],
    ['tax_deducted', detailTax, input.totals.tax],
    ['deposit_amount', detailDeposit, input.totals.deposit],
    ['interest', detailInterest, input.totals.interest],
  ];
  for (const [field, detail, control] of deltas) {
    if (Math.abs(detail - control) > 0.01) {
      issues.push({
        code: 'control_totals',
        severity: 'error',
        pointer: `/trailer/${field}`,
        message: `Trailer ${field} ${money(control)} ≠ detail sum ${money(detail)} — the control record is generated, never typed (SPEC-158 line 2979)`,
      });
    }
  }
  if (!isValidTan(input.deductor.tan)) {
    issues.push({
      code: 'tan',
      severity: 'error',
      pointer: '/deductor/tan',
      message: 'TAN must be 4 letters + 5 digits + letter (App. J.4 line 4985) — the deductor record cannot be left blank',
    });
  }
  if (input.deductor.pan && !isValidPan(input.deductor.pan)) {
    issues.push({
      code: 'pan',
      severity: 'error',
      pointer: '/deductor/pan',
      message: 'Deductor PAN is malformed',
    });
  }
  for (const row of input.annexure) {
    const pointer = `/annexure[${row.book_id}]`;
    if (!row.pan) {
      issues.push({ code: 'pan', severity: 'error', pointer: `${pointer}/pan`, message: `${row.deductee_name}: PAN absent — TRACES rejects the record (§30.4 line 2967)` });
    } else if (!isValidPan(row.pan)) {
      issues.push({ code: 'pan', severity: 'error', pointer: `${pointer}/pan`, message: `${row.deductee_name}: "${row.pan}" is not a PAN` });
    }
    if (row.quarter && input.quarter && row.quarter !== input.quarter) {
      issues.push({ code: 'period', severity: 'error', pointer: `${pointer}/quarter`, message: `Row dated ${row.payment_date} is ${row.quarter}, filed in ${input.quarter} (UI-602 line 2962)` });
    }
    const expectedVersion: ActVersion = row.payment_date >= '2026-04-01' ? '2025' : '1961';
    if (row.act_version !== expectedVersion) {
      issues.push({ code: 'act_version', severity: 'error', pointer: `${pointer}/act_version`, message: `Record dated ${row.payment_date} carries ${row.act_version} master — SPEC-155 line 2914` });
    }
    if (!row.section_2025 || row.section_2025 === row.section_legacy) {
      const known = resolveSection(row.section_legacy);
      if (!known) {
        issues.push({ code: 'section', severity: 'error', pointer: `${pointer}/section`, message: `${row.section_legacy} is not in the versioned master (App. J.2) — the row cannot be routed` });
      }
    }
    if (row.act_version === '2025' && !row.payment_code && !input.allowMissingPaymentCode) {
      issues.push({ code: 'payment_code', severity: 'error', pointer: `${pointer}/payment_code`, message: `${row.section_legacy}→${row.section_2025} has no App. J.5 payment code yet — the 393 statement row is blocked, not guessed (App. N #1)` });
    }
    if (Number(row.deposit_amount) > Number(row.tax_deducted) + 0.01) {
      issues.push({ code: 'over_allocation', severity: 'error', pointer: `${pointer}/deposit_amount`, message: `Deposit ${row.deposit_amount} exceeds tax deducted ${row.tax_deducted} on this row` });
    }
  }
  for (const challan of input.challans) {
    if (!isValidBsr(challan.bsr)) {
      issues.push({ code: 'bsr', severity: 'error', pointer: `/challan_details[${challan.cin}]/bsr`, message: `BSR "${challan.bsr}" is not 7 digits (App. J.4 line 4983)` });
    }
    for (const text of challan.errors) {
      issues.push({ code: 'challan', severity: 'error', pointer: `/challan_details[${challan.cin}]`, message: text });
    }
    if (Number(challan.unallocated) > 0.01) {
      issues.push({ code: 'orphan_challan', severity: 'error', pointer: `/challan_details[${challan.cin}]`, message: `${challan.unallocated} of challan ${challan.cin} is not mapped to any deductee row (UI-602 line 2960)` });
    }
  }
  for (const diagnostic of input.extraIssues ?? []) {
    issues.push({ code: diagnostic.code, severity: diagnostic.severity, pointer: diagnostic.pointer, message: diagnostic.message });
  }

  const fileName = `${input.form.replace(/[^0-9A-Za-z]/g, '')}_${input.quarter || 'FY'}_${input.fyStartYear}-${String((input.fyStartYear + 1) % 100).padStart(2, '0')}_${checksum}.json`;
  const ok = !issues.some((issue) => issue.severity === 'error');
  const json: Record<string, unknown> = {
    ...buildEnvelope({
      form: input.form,
      dataset: input.dataset,
      deductor: input.deductor,
      period: input.periodLabel,
      fyStartYear: input.fyStartYear,
      filingType: input.nature === 'Correction' ? 'correction' : input.nilStatement ? 'nil' : input.nature === 'Final' ? 'final' : 'normal',
      sectionPointers: input.sectionPointers,
      reconciliation: input.reconciliation,
      warnings: issues,
      evidence: input.evidence,
      generatedAt: input.generatedAt,
    }),
    file_name: fileName,
    header: {
      record_type: 'header',
      file_version: TDS_SCHEMA_VERSION,
      form: input.form,
      form_legacy: input.formLegacy,
      label: input.label,
      statement_type: input.nature,
      correction_token: input.token ?? null,
      quarter: input.quarter || null,
      period: input.periodLabel,
      due_date: input.dueDate || null,
      nil_statement: !!input.nilStatement,
      detail_records: input.annexure.length,
      challan_records: input.challans.length,
    },
    deductor: {
      record_type: 'deductor',
      name: input.deductor.name,
      tan: input.deductor.tan,
      pan: input.deductor.pan,
      gstin: input.deductor.gstin ?? null,
      address: input.deductor.address ?? '',
      pin_verified: input.deductor.pinVerified ?? false,
    },
    challan_details: input.challans,
    annexure: input.annexure,
    trailer: {
      record_type: 'trailer',
      detail_records: input.annexure.length,
      challan_records: input.challans.length,
      gross_amount: money(input.totals.gross),
      tax_deducted: money(input.totals.tax),
      tax_deposited: money(input.totals.deposit),
      interest: money(input.totals.interest),
      late_fee: money(input.totals.lateFee),
      checksum,
      generated_at: input.generatedAt,
    },
    diagnostics: issues,
  };
  return {
    family: input.family,
    form: input.form,
    formLegacy: input.formLegacy,
    label: input.label,
    quarter: input.quarter,
    fyStartYear: input.fyStartYear,
    periodLabel: input.periodLabel,
    fileName,
    json,
    csvRows,
    csv: toCsv(csvRows),
    control: {
      detailRecords: input.annexure.length,
      challanRecords: input.challans.length,
      grossAmount: detailGross,
      taxDeducted: detailTax,
      taxDeposited: detailDeposit,
      interest: detailInterest,
      lateFee: input.totals.lateFee,
      checksum,
    },
    issues,
    ok,
  };
}

/* ------------------------------------------------------------------ *
 * Quarterly statements — §30.4 lines 2967-2972
 * ------------------------------------------------------------------ */

function lastDayOfMonth(month: string): ISODate {
  const [year, value] = month.split('-').map(Number);
  const last = new Date(year, value, 0).getDate();
  return `${month}-${String(last).padStart(2, '0')}`;
}

const daysLate = (due: ISODate, today: ISODate): number => {
  if (!due || today <= due) return 0;
  return Math.max(0, daysBetween(due, today));
};

/**
 * The rows that belong to one statement family in one quarter, plus the challan
 * pool apportioned over them. Everything the four quarterly builders share.
 */
export function prepareQuarterly(input: StatementInput & { today?: ISODate }): {
  window: { from: ISODate; to: ISODate };
  today: ISODate;
  actVersion: ActVersion;
  form: string;
  formLegacy: string;
  periodLabel: string;
  dueDate: ISODate;
  rows: DeductionLike[];
  challans: TdsChallan[];
  balance: ReturnType<typeof challanBalance>;
  annexure: AnnexureRow[];
  challanBlocks: ChallanBlock[];
  issues: TdsFormIssue[];
} {
  const window = quarterWindow(input.quarter, input.fyStartYear);
  const today = input.today ?? window.to;
  const actVersion: ActVersion = window.to >= '2026-04-01' ? '2025' : '1961';
  const pair = familyForm(input.family, window.to);
  const tag = periodTag(window.to);
  const pool: DeductionLike[] =
    input.deductions ??
    (input.family === 'salary'
      ? []
      : input.family === 'tcs'
        ? impliedCollections(input.dataset).map((row) => ({
            id: row.id,
            voucherNumber: row.voucherNumber,
            section: '206C',
            quarter: row.quarter,
            date: row.date,
            amount: row.amount,
            base: row.base,
            rate: row.rate,
            deducteeName: row.buyerName,
            deducteePan: row.buyerPan,
            natureOfPayment: row.event,
            source: row.source,
          }))
        : allDeductions(input.dataset));
  const mine = pool.filter(
    (row) =>
      row.quarter === input.quarter &&
      row.date >= window.from &&
      row.date <= window.to &&
      (input.family === 'tcs'
        ? /^206C|^394/.test(row.section)
        : routeFamily({ section: row.section, partyClass: (row as { partyClass?: PartyClass }).partyClass }) === input.family),
  );
  const challans = (input.challans ?? input.dataset.tdsChallans).filter((challan) => {
    const period = challanPeriod(challan);
    return period ? period.quarter === input.quarter && period.fyStartYear === input.fyStartYear : challan.quarter === input.quarter;
  });
  const balance = challanBalance({
    deductions: mine,
    // App. J.4 lines 4983-4988 — the challan label names a sub-type (206C(1H),
    // 194C(281)); the statement bucket is the section family, so the apportionment
    // runs against a normalised copy and the printed record keeps the original head.
    challans: challans.map((challan) => ({
      ...challan,
      head:
        input.family === 'salary'
          ? '192'
          : input.family === 'tcs'
            ? '206C'
            : sectionFromChallanHead(challan.head),
    })),
    quarter: input.quarter,
    fyStartYear: input.fyStartYear,
    today,
  });
  const annexure = input.family === 'tcs'
    ? impliedCollections(input.dataset)
        .filter((row) => row.quarter === input.quarter && row.date >= window.from && row.date <= window.to)
        .map(collectionAnnexure)
    : mine.map((row) => annexureOf(row, balance.rows, challans));
  const challanBlocks = challans.map((challan) =>
    challanBlock(challan, balance.allocations.find((entry) => entry.challanId === challan.id)),
  );
  const dueDate = statementDueDate({ form: pair.form, quarter: input.quarter, fyStartYear: input.fyStartYear, actVersion });
  const fee = lateFee(daysLate(dueDate, today), balance.totals.deducted);
  const issues: TdsFormIssue[] = [];
  if (balance.totals.shortfall > 0.01) {
    issues.push({
      code: 'challan_coverage',
      severity: 'error',
      pointer: '/trailer/tax_deposited',
      message: `${money(balance.totals.shortfall)} of tax deducted has no challan behind it — §30.3 line 2948 blocks the file`,
    });
  }
  if (fee > 0) {
    issues.push({
      code: 'late_fee',
      severity: 'warning',
      pointer: '/trailer/late_fee',
      message: `Statement due ${dueDate}, generated ${today} — ₹${fee} per day u/s 427 capped at the tax in the statement (§30.3 line 2949)`,
    });
  }
  return {
    window,
    today,
    actVersion,
    form: pair.form,
    formLegacy: pair.legacy,
    periodLabel: `${tag.label} ${tag.value}`,
    dueDate,
    rows: mine,
    challans,
    balance,
    annexure,
    challanBlocks,
    issues,
  };
}

/** §30.4 — the one entry point: pick the family, get the file. */
export function buildQuarterly(input: StatementInput & { today?: ISODate }): TdsFormArtifact {
  const prepared = prepareQuarterly(input);
  const diagnostics = statementDiagnostics({
    dataset: input.dataset,
    family: input.family,
    quarter: input.quarter,
    fyStartYear: input.fyStartYear,
    deductions: prepared.rows,
    challans: prepared.challans,
    today: prepared.today,
  });
  const declared = input.nature ?? 'Regular';
  const depositTotal = round2(
    input.family === 'tcs'
      ? prepared.annexure.reduce((acc, row) => acc + Number(row.deposit_amount), 0)
      : prepared.balance.totals.attributable,
  );
  return assemble({
    family: input.family,
    form: prepared.form,
    formLegacy: prepared.formLegacy,
    label: FAMILY_FORMS[input.family].label,
    quarter: input.quarter,
    fyStartYear: input.fyStartYear,
    periodLabel: prepared.periodLabel,
    dueDate: prepared.dueDate,
    deductor: input.deductor,
    dataset: input.dataset,
    generatedAt: input.generatedAt,
    nature: declared,
    token: input.token,
    annexure: prepared.annexure,
    challans: prepared.challanBlocks,
    totals: {
      gross: round2(prepared.annexure.reduce((acc, row) => acc + Number(row.gross_amount), 0)),
      tax: round2(prepared.balance.totals.deducted),
      deposit: depositTotal,
      interest: prepared.balance.totals.interest,
      lateFee: lateFee(daysLate(prepared.dueDate, prepared.today), prepared.balance.totals.deducted),
    },
    sectionPointers: ['/header', '/deductor', '/challan_details', '/annexure', '/trailer'],
    extraIssues: [
      ...prepared.issues,
      ...diagnostics.map((diagnostic) => ({
        code: diagnostic.code,
        severity: diagnostic.severity,
        pointer: diagnostic.pointers[0] ?? `/${diagnostic.code}`,
        message: `${diagnostic.message} ×${diagnostic.count}`,
      })),
    ],
    allowMissingPaymentCode: input.allowMissingPaymentCode,
    nilStatement: prepared.annexure.length === 0,
    evidence: { quarter_window: prepared.window, generated_from: prepared.rows.length },
    reconciliation: prepared.balance.rows.map((row) => ({
      books: row.deducted,
      filed: row.deposited,
      delta: round2(row.deducted - row.deposited),
      reason: row.state,
    })),
  });
}

export const build26Q = (input: Omit<StatementInput, 'family'> & { today?: ISODate }): TdsFormArtifact =>
  buildQuarterly({ ...input, family: 'resident_non_salary' });
export const build27Q = (input: Omit<StatementInput, 'family'> & { today?: ISODate }): TdsFormArtifact =>
  buildQuarterly({ ...input, family: 'non_resident' });
export const build27EQ = (input: Omit<StatementInput, 'family'> & { today?: ISODate }): TdsFormArtifact =>
  buildQuarterly({ ...input, family: 'tcs' });

/**
 * App. J.4 lines 4983-4988 — a challan label names a sub-type; the statement
 * bucket is the section family it pays. '194C(281)' and '281 - Salary' both have
 * to land in the right annexure or the file reports an orphan challan.
 */
export function sectionFromChallanHead(head: string): string {
  const raw = challanSectionOf(head);
  const sub = challanSubHeadOf(head);
  if (sub === '00201' || /^281\s*-?\s*salary/i.test(head) || /salary/i.test(raw)) return '192';
  if (sub === '00241' || sub === '00242' || /^206C|^394/.test(raw)) return '206C';
  if (sub === '0005' || /^0005/.test(raw)) return raw === '0005' ? '194-IA' : raw;
  return raw;
}

/* ------------------------------------------------------------------ *
 * 24Q / 138 — salary, Section A (employee master) + Section B (quarterly)
 * ------------------------------------------------------------------ */

export interface SalaryPartARecord {
  employee_book_id: string;
  employee_id: string;
  name: string;
  pan: string;
  pan_status: PanStatus;
  designation: string;
  department: string;
  category: 'employee' | 'ex_employee';
  date_of_joining: ISODate;
  date_of_leaving: ISODate | '';
  tds_percent: number;
}

export interface SalaryPartBRecord {
  book_id: string;
  employee_book_id: string;
  month: string;
  payment_date: ISODate;
  quarter: QuarterId;
  gross_salary: string;
  perquisite_17_2_iii: string;
  tds_deducted: string;
  deposit_amount: string;
  deposit_date: ISODate | '';
  challan_cin: string;
}

/**
 * §30.4 line 2969 — 24Q is built on the payroll runs already in the books, not a
 * second salary engine: Part A is the employee master touched in the quarter and
 * Part B is one record per run line (UI-605 wants the 24Q tax to equal
 * Σ salaryLines.tds, which is why the rows come from `dataset.salaryRuns`).
 */
export function salarySections(input: {
  dataset: ErpDataset;
  quarter: QuarterId;
  fyStartYear: number;
}): { partA: SalaryPartARecord[]; partB: SalaryPartBRecord[]; rows: DeductionLike[] } {
  const window = quarterWindow(input.quarter, input.fyStartYear);
  const months = new Set([window.from.slice(0, 7), window.to.slice(0, 7), middleMonth(window.from, window.to)]);
  const runs = input.dataset.salaryRuns.filter((run) => months.has(run.month));
  const index = new Map<string, string>();
  const partA: SalaryPartARecord[] = [];
  const partB: SalaryPartBRecord[] = [];
  const rows: DeductionLike[] = [];
  for (const run of runs) {
    for (const line of run.lines) {
      const employee = input.dataset.employees.find((entry) => entry.id === line.employeeId);
      const pan = (employee?.pan ?? '').trim().toUpperCase();
      if (!index.has(line.employeeId)) {
        const bookId = `A${String(index.size + 1).padStart(4, '0')}`;
        index.set(line.employeeId, bookId);
        partA.push({
          employee_book_id: bookId,
          employee_id: line.employeeId,
          name: line.name,
          pan,
          pan_status: pan ? (isValidPan(pan) ? 'valid' : 'missing') : 'missing',
          designation: line.designation || employee?.designation || '',
          department: employee?.department ?? '',
          category: employee && employee.active ? 'employee' : 'ex_employee',
          date_of_joining: employee?.joinDate ?? '',
          date_of_leaving: employee && !employee.active ? window.to : '',
          tds_percent: employee?.tdsPercent ?? 0,
        });
      }
      const paymentDate = lastDayOfMonth(run.month);
      const employeeBookId = index.get(line.employeeId) as string;
      const bookId = `B${String(partB.length + 1).padStart(5, '0')}`;
      partB.push({
        book_id: bookId,
        employee_book_id: employeeBookId,
        month: run.month,
        payment_date: paymentDate,
        quarter: input.quarter,
        gross_salary: money(line.gross),
        perquisite_17_2_iii: money(0),
        tds_deducted: money(line.tds),
        deposit_amount: money(line.tds),
        deposit_date: paymentDate,
        challan_cin: '',
      });
      rows.push({
        id: bookId,
        voucherNumber: `${run.month}-${line.employeeId.slice(-4)}`,
        section: '192',
        quarter: input.quarter,
        date: paymentDate,
        amount: line.tds,
        base: line.gross,
        rate: employee?.tdsPercent ?? 0,
        deducteeName: line.name,
        deducteePan: pan || null,
        natureOfPayment: 'Salary u/s 17',
        source: 'recorded',
      });
    }
  }
  return { partA, partB, rows };
}

function middleMonth(from: ISODate, to: ISODate): string {
  const [year, month] = from.split('-').map(Number);
  const mid = new Date(year, month + 1, 1);
  const iso = `${mid.getFullYear()}-${String(mid.getMonth() + 1).padStart(2, '0')}`;
  return iso < to.slice(0, 7) ? iso : to.slice(0, 7);
}

export const build24Q = (input: Omit<StatementInput, 'family'> & { today?: ISODate }): TdsFormArtifact => {
  const sections = salarySections({ dataset: input.dataset, quarter: input.quarter, fyStartYear: input.fyStartYear });
  const salaryChallans = (input.challans ?? input.dataset.tdsChallans).filter(
    (challan) => challanSubHeadOf(challan.head) === '00201' || /salary|^281\b/i.test(challan.head),
  );
  const artifact = buildQuarterly({
    ...input,
    family: 'salary',
    deductions: sections.rows,
    challans: salaryChallans,
  });
  artifact.json.part_a = sections.partA;
  artifact.json.part_b = sections.partB;
  artifact.json.section_pointers = ['/header', '/deductor', '/part_a', '/part_b', '/challan_details', '/trailer'];
  return artifact;
};

/** §30.4 — one call, whichever statement the operator picked. */
export function buildStatement(input: StatementInput & { today?: ISODate }): TdsFormArtifact {
  if (input.family === 'salary') return build24Q(input);
  if (input.family === 'challan_cum_statement') {
    return buildForm141({
      dataset: input.dataset,
      deductor: input.deductor,
      fyStartYear: input.fyStartYear,
      generatedAt: input.generatedAt,
      today: input.today,
      token: input.token,
    });
  }
  return buildQuarterly(input);
}

/* ------------------------------------------------------------------ *
 * Form 141 (ex 26QB / 26QC / 26QD / 26QE) — the challan-cum-statement
 * §30.1 line 2905, §30.4 line 2970, App. J.2 lines 4949-4951
 * ------------------------------------------------------------------ */

export type Form141Nature = 'property' | 'rent' | 'jda' | 'vda';

export const FORM_141_NATURES: {
  nature: Form141Nature;
  section: string;
  legacy: string;
  label: string;
  sourceRef: string;
}[] = [
  { nature: 'property', section: '194-IA', legacy: '26QB', label: 'Transfer of immovable property', sourceRef: 'App. J.2 line 4949' },
  { nature: 'rent', section: '194-IB', legacy: '26QC', label: 'Rent by an individual not liable to audit', sourceRef: 'App. J.2 line 4948' },
  { nature: 'jda', section: '194-IC', legacy: '26QD', label: 'Joint development agreement / specified agreement', sourceRef: 'App. J.2 line 4950' },
  { nature: 'vda', section: '194-ID', legacy: '26QE', label: 'Virtual digital asset', sourceRef: 'App. J.2 line 4951' },
];

/** 194-IA/IB/IC/ID all route to the challan-cum-statement; nothing else does. */
export function nature141(sectionKey: string): Form141Nature | null {
  const row = resolveSection(sectionKey) ?? sectionByKey(sectionKey);
  if (!row?.challanCumStatement) return null;
  return FORM_141_NATURES.find((entry) => entry.section === row.key)?.nature ?? null;
}

/**
 * §30.1 line 2905 — rent and property never wait for a quarterly file: the deposit
 * is due within 30 days of the deduction (App. J.2 line 4949) and the statement
 * follows by 30 April. `form141Overdue` is the clock the workbench shows.
 */
export function form141Clock(date: ISODate, today: ISODate): { due: ISODate; daysLate: number } {
  const due = form141DueDate(date);
  return { due, daysLate: today > due ? daysBetween(due, today) : 0 };
}

/**
 * Rent routing, the rule the first real run got wrong: an individual paying
 * > ₹50,000 a month for accommodation with no audit obligation files 141 (194-IB);
 * every other rent case is an ordinary 140/26Q annexure row under 194-I / 194M.
 */
export function rentRouting(input: {
  payerClass: PartyClass;
  monthlyRent: number;
  payeeClass: PartyClass;
  auditNotApplicable: boolean;
}): { section: string; form: string; legacy: string; reason: string } {
  const individualPayer = input.payerClass === 'individual' || input.payerClass === 'huf';
  if (individualPayer && input.auditNotApplicable && input.monthlyRent > 50_000) {
    return {
      section: '194-IB',
      form: '141',
      legacy: '26QC',
      reason: 'Individual/HUF, no tax audit, rent above ₹50,000 a month — challan-cum-statement (§30.1 line 2905)',
    };
  }
  if (input.payeeClass === 'non_resident') {
    return { section: '195', form: '144', legacy: '27Q', reason: 'Rent to a non-resident is u/s 195, not 194-I (§30.2 line 2928)' };
  }
  return {
    section: input.payeeClass === 'company' ? '194I' : '194M',
    form: '140',
    legacy: '26Q',
    reason: 'Ordinary rent goes in the quarterly resident statement (194M for an individual/HUF payee, App. J.2 line 4956)',
  };
}

export interface Form141Record {
  transaction_id: string;
  nature: Form141Nature;
  legacy_form: string;
  section: string;
  section_2025: string;
  payment_code: string | null;
  date: ISODate;
  quarter: string;
  buyer_name: string;
  buyer_pan: string;
  seller_name: string;
  seller_pan: string;
  consideration: string;
  rate: number;
  tax_deducted: string;
  tax_paid: string;
  deposit_due: ISODate;
  days_late: number;
  challan_cin: string;
  challan_bsr: string;
  statement_due: ISODate;
}

/** One document per transaction type; the deposit and the statement are one record. */
export function buildForm141(input: {
  dataset: ErpDataset;
  deductor: DeductorIdentity;
  fyStartYear: number;
  generatedAt: string;
  today?: ISODate;
  nature?: Form141Nature;
  transactionId?: string;
  token?: string;
  challans?: TdsChallan[];
}): TdsFormArtifact {
  const today = input.today ?? input.generatedAt.slice(0, 10);
  const window = { from: `${input.fyStartYear}-04-01`, to: `${input.fyStartYear + 1}-03-31` };
  const challans = input.challans ?? input.dataset.tdsChallans;
  const records: Form141Record[] = [];
  const annexure: AnnexureRow[] = [];
  const issues: TdsFormIssue[] = [];
  for (const row of allDeductions(input.dataset)) {
    if (row.date < window.from || row.date > window.to) continue;
    const nature = nature141(row.section);
    if (!nature) continue;
    if (input.nature && nature !== input.nature) continue;
    const bookId = row.voucherNumber || row.id;
    if (input.transactionId && input.transactionId !== bookId) continue;
    const computed = annexureOf(row, [], challans);
    const clock = form141Clock(row.date, today);
    const seller = (row.deducteePan ?? '').trim().toUpperCase();
    if (!seller) {
      issues.push({
        code: 'pan',
        severity: 'error',
        pointer: `/transactions[${bookId}]/seller_pan`,
        message: 'A 141 transaction cannot be filed without the transferee PAN — the deduction itself is u/s 206AA (§30.2 line 2933)',
      });
    }
    records.push({
      transaction_id: bookId,
      nature,
      legacy_form: FORM_141_NATURES.find((entry) => entry.nature === nature)?.legacy ?? '26QB',
      section: computed.section_legacy,
      section_2025: computed.section_2025,
      payment_code: computed.payment_code,
      date: row.date,
      quarter: row.quarter,
      buyer_name: input.deductor.name,
      buyer_pan: input.deductor.pan ?? '',
      seller_name: row.deducteeName ?? '',
      seller_pan: seller,
      consideration: money(row.base ?? row.amount),
      rate: row.rate ?? computed.rate,
      tax_deducted: money(row.amount),
      tax_paid: money(row.amount),
      deposit_due: clock.due,
      days_late: clock.daysLate,
      challan_cin: computed.challan_cin,
      challan_bsr: computed.challan_bsr,
      statement_due: `${input.fyStartYear + 1}-04-30`,
    });
    annexure.push({
      ...computed,
      deposit_amount: money(row.amount),
      deposit_date: row.date,
      deposit_due: clock.due,
      challan_cin: computed.challan_cin || `PENDING-${bookId}`,
      nature_of_payment: FORM_141_NATURES.find((entry) => entry.nature === nature)?.label ?? computed.nature_of_payment,
    });
    if (clock.daysLate > 0) {
      issues.push({
        code: 'form141_clock',
        severity: 'warning',
        pointer: `/transactions[${bookId}]/deposit_due`,
        message: `${clock.daysLate} days past the 30-day deposit due ${clock.due} — interest runs under the 203A-equivalent (§30.1 line 2905)`,
      });
    }
  }
  const headers: (keyof Form141Record)[] = [
    'transaction_id', 'nature', 'legacy_form', 'section', 'section_2025', 'payment_code', 'date', 'quarter',
    'buyer_name', 'buyer_pan', 'seller_name', 'seller_pan', 'consideration', 'rate', 'tax_deducted', 'tax_paid',
    'deposit_due', 'days_late', 'challan_cin', 'challan_bsr', 'statement_due',
  ];
  const csvRows: (string | number)[][] = [headers, ...records.map((record) => headers.map((key) => record[key] as string | number))];
  const artifact = assemble({
    family: 'challan_cum_statement',
    form: window.to >= '2026-04-01' ? '141' : '26QB/C/D/E',
    formLegacy: '26QB / 26QC / 26QD / 26QE',
    label: FAMILY_FORMS.challan_cum_statement.label,
    quarter: '',
    fyStartYear: input.fyStartYear,
    periodLabel: `${periodTag(window.to).label} ${periodTag(window.to).value}`,
    dueDate: `${input.fyStartYear + 1}-04-30`,
    deductor: input.deductor,
    dataset: input.dataset,
    generatedAt: input.generatedAt,
    nature: input.token ? 'Correction' : 'Regular',
    token: input.token,
    annexure,
    challans: [],
    totals: {
      gross: round2(annexure.reduce((acc, row) => acc + Number(row.gross_amount), 0)),
      tax: round2(annexure.reduce((acc, row) => acc + Number(row.tax_deducted), 0)),
      deposit: round2(annexure.reduce((acc, row) => acc + Number(row.deposit_amount), 0)),
      interest: 0,
      lateFee: 0,
    },
    sectionPointers: ['/header', '/deductor', '/transactions', '/trailer'],
    extraIssues: issues,
    nilStatement: false,
    evidence: { challan_cum_statement: true, clock: '30 days from deduction (App. J.2 line 4949)' },
  });
  artifact.json.transactions = records;
  artifact.csvRows = csvRows;
  artifact.csv = toCsv(csvRows);
  return artifact;
}

/* ------------------------------------------------------------------ *
 * Government deductors — half-yearly aggregated statement
 * App. K / §30.4 line 2972: "implement behind a feature flag … verify on
 * TRACES before enabling". There is no successor number in the published
 * 138/140/141/142/143/144 mapping, so this stays UNCONFIRMED and off.
 * ------------------------------------------------------------------ */

export const GOVERNMENT_HALF_YEARLY = {
  legacyForms: ['26QS', '27QS'],
  nextForms: null as string | null,
  dueDates: { aprSep: '15 October', octMar: '15 May' },
  status: 'UNCONFIRMED — no successor appears in the mapping published to November 2026 (§30.4 line 2972)',
  enabledByDefault: false,
};

/* ------------------------------------------------------------------ *
 * The filed-statement register (§30.5 line 2985) and corrections (§30.4 line 2971)
 * ------------------------------------------------------------------ */

export interface FiledRecipient {
  pan: string;
  name: string;
  gross: number;
  tax: number;
  deposit: number;
  book_ids: string[];
}

export interface FiledStatementRecord {
  token: string;
  form: string;
  family: StatementFamily;
  quarter: QuarterId;
  fyStartYear: number;
  periodLabel: string;
  checksum: string;
  detailRecords: number;
  taxDeducted: number;
  taxDeposited: number;
  filedAt: string;
  verified: boolean;
  recipients: FiledRecipient[];
}

/** Aggregate the annexure by PAN so a certificate reads the filed row, not the book. */
export function filedRecipients(artifact: TdsFormArtifact): FiledRecipient[] {
  const rows = (artifact.json.annexure ?? []) as AnnexureRow[];
  const map = new Map<string, FiledRecipient>();
  for (const row of rows) {
    const key = `${row.pan}|${row.deductee_name}`;
    const entry = map.get(key) ?? { pan: row.pan, name: row.deductee_name, gross: 0, tax: 0, deposit: 0, book_ids: [] };
    entry.gross = round2(entry.gross + Number(row.gross_amount));
    entry.tax = round2(entry.tax + Number(row.tax_deducted));
    entry.deposit = round2(entry.deposit + Number(row.deposit_amount));
    entry.book_ids.push(row.book_id);
    map.set(key, entry);
  }
  return Array.from(map.values()).sort((a, b) => a.pan.localeCompare(b.pan));
}

/** The payload for `dataset/patch` → { …, ...complianceEvent('tds/statement-filed', record) }. */
export function statementFilingRecord(
  artifact: TdsFormArtifact,
  input: { token: string; quarter: QuarterId; fyStartYear: number; filedAt: string; verified?: boolean },
): FiledStatementRecord {
  const family = (artifact.family in FAMILY_FORMS ? artifact.family : 'resident_non_salary') as StatementFamily;
  return {
    token: input.token,
    form: artifact.form,
    family,
    quarter: input.quarter,
    fyStartYear: input.fyStartYear,
    periodLabel: artifact.periodLabel,
    checksum: artifact.control.checksum,
    detailRecords: artifact.control.detailRecords,
    taxDeducted: artifact.control.taxDeducted,
    taxDeposited: artifact.control.taxDeposited,
    filedAt: input.filedAt,
    verified: input.verified ?? false,
    recipients: filedRecipients(artifact),
  };
}

export const readFiledStatements = (dataset: ErpDataset): FiledStatementRecord[] =>
  readComplianceEvents<FiledStatementRecord>(dataset, 'tds/statement-filed');

export interface CorrectionChange {
  pointer: string;
  field: string;
  from: string;
  to: string;
}

const C2_FIELDS = ['name', 'pan', 'address', 'pin', 'dob', 'nature_of_payment'];

/**
 * §30.4 line 2971 — a missed deductee goes through a correction statement, never a
 * fresh return, and the file must carry the Token Number of the statement it fixes.
 * The scope table is enforced: C1 touches challans only, C2 the listed minor
 * fields, C3 anything including new rows — and inherits the parent challan pool.
 */
export function buildCorrection(
  input: StatementInput & {
    today?: ISODate;
    kind: CorrectionKind;
    parentToken: string;
    changes?: CorrectionChange[];
  },
): TdsFormArtifact {
  const artifact = buildQuarterly({ ...input, nature: 'Correction' });
  const issues = [...artifact.issues];
  const changes = input.changes ?? [];
  if (!input.parentToken.trim()) {
    issues.push({
      code: 'token',
      severity: 'error',
      pointer: '/header/correction_token',
      message: 'A correction statement without the parent Token Number is rejected at TRACES (§30.4 line 2967) — capture it from the earlier acknowledgement',
    });
  }
  for (const change of changes) {
    const touchesDeductee = change.pointer.startsWith('/annexure') || change.field === 'pan' || change.field === 'name';
    if (input.kind === 'C1' && touchesDeductee) {
      issues.push({
        code: 'correction_scope',
        severity: 'error',
        pointer: change.pointer,
        message: `C1 is a challan-only fix (${CORRECTION_SCOPE.C1}) — "${change.field}" needs C2 or C3 (§30.4 line 2971)`,
      });
    }
    if (input.kind === 'C2' && touchesDeductee && !C2_FIELDS.includes(change.field)) {
      issues.push({
        code: 'correction_scope',
        severity: 'error',
        pointer: change.pointer,
        message: `C2 covers minor deductee changes only (${C2_FIELDS.join(', ')}) — "${change.field}" is a C3`,
      });
    }
  }
  if (input.kind === 'C3') {
    issues.push({
      code: 'c3_pool',
      severity: 'warning',
      pointer: '/challan_details',
      message: `C3 inherits the parent challan pool ${input.parentToken} — the deposit rows are re-declared, not re-paid (§30.4 line 2971)`,
    });
  }
  artifact.json.correction = {
    kind: input.kind,
    scope: CORRECTION_SCOPE[input.kind],
    parent_token: input.parentToken,
    nature_of_statement: 'Correction',
    changes,
  };
  const ok = !issues.some((issue) => issue.severity === 'error');
  return { ...artifact, issues, ok, json: { ...artifact.json, diagnostics: issues, header: { ...(artifact.json.header as object), correction_token: input.parentToken, statement_type: 'Correction' } } };
}

export const readCorrectionRecords = (dataset: ErpDataset): unknown[] =>
  readComplianceEvents<unknown>(dataset, 'tds/correction-filed');

/* ------------------------------------------------------------------ *
 * Certificates — 16 / 16A / 27D and their 2026 twins 130 / 131 / 133
 * §30.5 line 2985: generated from the verified statement, never live books
 * ------------------------------------------------------------------ */

const CERTIFICATE_DUE: Record<'salary' | 'non_salary' | 'tcs', (fyStartYear: number, statementDue: ISODate) => ISODate> = {
  salary: (fyStartYear) => `${fyStartYear + 1}-06-15`,
  non_salary: (_fy, statementDue) => addDaysIso(statementDue, 15),
  tcs: (_fy, statementDue) => addDaysIso(statementDue, 15),
};

function addDaysIso(date: ISODate, days: number): ISODate {
  const [y, m, d] = date.split('-').map(Number);
  const stamp = new Date(Date.UTC(y, m - 1, d + days));
  return `${stamp.getUTCFullYear()}-${String(stamp.getUTCMonth() + 1).padStart(2, '0')}-${String(stamp.getUTCDate()).padStart(2, '0')}`;
}

/** Which legacy/new pair applies, and the deadline that comes with it. */
export function certificateTiming(input: {
  family: 'salary' | 'non_salary' | 'tcs';
  periodEnd: ISODate;
}): { kind: CertificateKind; pair: (typeof CERTIFICATE_PAIRS)[number]; modern: boolean } {
  const pair = CERTIFICATE_PAIRS.find((entry) => entry.kind === input.family) as (typeof CERTIFICATE_PAIRS)[number];
  const modern = input.periodEnd >= '2026-04-01';
  return { kind: modern ? pair.next : pair.legacy, pair, modern };
}

export interface CertificateInput {
  dataset: ErpDataset;
  deductor: DeductorIdentity;
  family: 'salary' | 'non_salary' | 'tcs';
  quarter: QuarterId;
  fyStartYear: number;
  generatedAt: string;
  pan: string;
  name?: string;
  address?: string;
  pincode?: string;
  bookId?: string;
}

/**
 * Form 16/16A/27D (130/131/133 from 1 Apr 2026). The numbers come from the stored
 * filed-statement record so a certificate can never disagree with what was filed;
 * if the statement is not verified the artefact is blocked (TC-346).
 */
export function buildCertificate(input: CertificateInput): TdsFormArtifact & { recipient: FiledRecipient | null } {
  const statementFamily: StatementFamily =
    input.family === 'salary' ? 'salary' : input.family === 'tcs' ? 'tcs' : 'resident_non_salary';
  const statements = readFiledStatements(input.dataset).filter(
    (record) => record.family === statementFamily && record.quarter === input.quarter && record.fyStartYear === input.fyStartYear,
  );
  const window = quarterWindow(input.quarter, input.fyStartYear);
  const timing = certificateTiming({ family: input.family, periodEnd: window.to });
  const statementDue = statementDueDate({
    form: familyForm(statementFamily, window.to).form,
    quarter: input.quarter,
    fyStartYear: input.fyStartYear,
    actVersion: window.to >= '2026-04-01' ? '2025' : '1961',
  });
  const issues: TdsFormIssue[] = [];
  let recipient: FiledRecipient | null = null;
  let source: FiledStatementRecord | null = null;
  for (const record of statements) {
    if (!record.verified) {
      issues.push({
        code: 'not_verified',
        severity: 'error',
        pointer: '/header/source',
        message: `Token ${record.token} is filed but not verified on TRACES — a certificate from unverified books is the exact thing §30.5 line 2985 forbids`,
      });
      continue;
    }
    const found = record.recipients.find((entry) => entry.pan.toUpperCase() === input.pan.trim().toUpperCase());
    if (found) {
      recipient = found;
      source = record;
      break;
    }
  }
  if (!recipient) {
    issues.push({
      code: 'recipient_missing',
      severity: 'error',
      pointer: '/deductee/pan',
      message: `${input.pan || '(no PAN)'} does not appear in the verified ${timing.kind} statement for ${input.quarter}`,
    });
  }
  if (!isValidPan(input.pan ?? '')) {
    issues.push({ code: 'pan', severity: 'error', pointer: '/deductee/pan', message: 'A certificate cannot be issued without a valid deductee PAN' });
  }
  const annexure: AnnexureRow[] = recipient
    ? [
        {
          book_id: recipient.book_ids.join(' '),
          deductee_name: recipient.name,
          pan: recipient.pan,
          pan_status: 'valid',
          party_class: 'individual',
          section_key: statementFamily,
          section_legacy: timing.modern ? '' : statementFamily,
          section_2025: timing.modern ? statementFamily : '',
          payment_code: null,
          nature_of_payment: `Certificate ${timing.kind} for ${input.quarter}`,
          act_version: timing.modern ? '2025' : '1961',
          form: timing.kind,
          form_legacy: timing.pair.legacy,
          voucher_number: source?.token ?? '',
          payment_date: window.to,
          quarter: input.quarter,
          rate: 0,
          gross_amount: money(recipient.gross),
          tax_deducted: money(recipient.tax),
          deposit_amount: money(recipient.deposit),
          deposit_date: window.to,
          deposit_due: statementDue,
          challan_bsr: '',
          challan_cin: source?.checksum ?? '',
          interest_months: 0,
          interest: money(0),
          source: 'recorded',
        },
      ]
    : [];
  const artifact = assemble({
    family: 'certificate',
    form: timing.kind,
    formLegacy: timing.pair.legacy,
    label: `TDS certificate ${timing.kind} (ex-${timing.pair.legacy})`,
    quarter: input.quarter,
    fyStartYear: input.fyStartYear,
    periodLabel: `${periodTag(window.to).label} ${periodTag(window.to).value}`,
    dueDate: CERTIFICATE_DUE[input.family](input.fyStartYear, statementDue),
    deductor: input.deductor,
    dataset: input.dataset,
    generatedAt: input.generatedAt,
    nature: 'Regular',
    annexure,
    challans: [],
    totals: {
      gross: recipient?.gross ?? 0,
      tax: recipient?.tax ?? 0,
      deposit: recipient?.deposit ?? 0,
      interest: 0,
      lateFee: 0,
    },
    sectionPointers: ['/header', '/deductor', '/deductee', '/quarterly_tax'],
    extraIssues: issues,
  });
  artifact.json.certificate = {
    form: timing.kind,
    legacy_form: timing.pair.legacy,
    issued_from: source ? { token: source.token, checksum: source.checksum, filed_at: source.filedAt } : null,
    timing_rule: timing.pair.timing,
    deductee: { name: recipient?.name ?? input.name ?? '', pan: input.pan, address: input.address ?? '', pincode: input.pincode ?? '' },
    section_17_2_iii: timing.kind === '16' || timing.kind === '130' ? 'Perquisites u/s 17(2)(iii) from Form 124 (ex-12BB)' : null,
    delivery: { link: `/certificates/${input.pan}/${input.fyStartYear}/${input.quarter}`, delivered: false },
    print_pair: `${timing.pair.legacy} / ${timing.pair.next} — transition year prints both (§30.1 line 2907)`,
  };
  return { ...artifact, recipient };
}

/* ------------------------------------------------------------------ *
 * §30.6 — foreign remittance: 15CA parts A–D and the 15CB certificate
 * ------------------------------------------------------------------ */

/** [ASSUMED] The doc cites "the Rule 37BB limits" without a number; ₹1,00,000 per
 * FY per party is the figure in force. It is exported so a Finance Act change is a
 * reference-data edit, not a code edit (App. J.5 line 4991). */
export const RULE_37BB_LIMIT = 100_000;
/** §30.6 — the 15CB certificate is valid for 30 days from issue. */
export const FIFTEEN_CB_VALID_DAYS = 30;
export const EVENT_15CA: ComplianceEventKind = 'tds/15ca-ack';

export interface FifteenCbCertificate {
  number: string;
  caName: string;
  caFirm: string;
  membership: string;
  issuedOn: ISODate;
  dtaaArticle?: string;
  attachment?: string;
}

export interface RemittanceRecord {
  id: string;
  date: ISODate;
  partyName: string;
  partyCountry: string;
  partyPan: string | null;
  natureOfPayment: string;
  currency: string;
  amountForeign: number;
  rupeeValue: number;
  /** Specified u/s 195 (393 after 1 Apr 2026). */
  chargeable: boolean;
  /** Taxable in India in full — the Part B / Part C fork. */
  fullyTaxable: boolean;
  loanOrForeignCurrency: boolean;
  /** Earlier remittances to the same party in this FY, rupee value. */
  fyAggregate: number;
  section: string | null;
  treatyRate?: number | null;
  taxAmount: number;
  challanCin: string | null;
  fifteenCB: FifteenCbCertificate | null;
  srn: string | null;
  ackDate: ISODate | null;
}

/**
 * The four-part decision tree, in the order the screen asks it:
 * loans / foreign currency → Part D; not specified u/s 195 → Part A; specified and
 * fully taxable → Part B; specified and needing a CA certificate → Part C (§30.6).
 */
export function determine15CAPart(record: RemittanceRecord): {
  part: 'A' | 'B' | 'C' | 'D';
  requires15CB: boolean;
  reason: string;
  aboveLimit: boolean;
} {
  const aboveLimit = round2(record.fyAggregate + record.rupeeValue) > RULE_37BB_LIMIT;
  if (record.loanOrForeignCurrency) {
    return { part: 'D', requires15CB: record.chargeable, reason: 'Loan or foreign-currency case — Part D (§30.6)', aboveLimit };
  }
  if (!record.chargeable) {
    return {
      part: 'A',
      requires15CB: false,
      reason: aboveLimit
        ? 'Not specified u/s 195 and above the Rule 37BB aggregate — Part A still applies because no certificate is required [ASSUMED: the doc compresses the tree, §30.6]'
        : 'Not specified u/s 195 and within the Rule 37BB limits — Part A (§30.6)',
      aboveLimit,
    };
  }
  if (record.fullyTaxable && !aboveLimit) {
    return { part: 'B', requires15CB: false, reason: 'Specified u/s 195, fully taxable in India, within the limits — Part B (§30.6)', aboveLimit };
  }
  return {
    part: 'C',
    requires15CB: true,
    reason: aboveLimit
      ? `Chargeable and above the Rule 37BB aggregate (₹${RULE_37BB_LIMIT.toLocaleString('en-IN')}) — a CA certificate in 15CB is required (§30.6)`
      : 'Chargeable but not fully taxable in India — Part C with Form 15CB (§30.6)',
    aboveLimit,
  };
}

/** §30.6 — the hard block: the bank needs the s.203(1) acknowledgement to release funds. */
export function canReleaseFunds(record: RemittanceRecord): { ok: boolean; reason: string } {
  const decision = determine15CAPart(record);
  if (!record.srn) {
    return { ok: false, reason: `No s.203(1) acknowledgement / SRN for this ${decision.part === 'D' ? 'Part D' : `Part ${decision.part}`} remittance — the payment cannot be marked ready to remit (§30.6)` };
  }
  if (decision.requires15CB && !record.fifteenCB) {
    return { ok: false, reason: `Part ${decision.part} needs the Form 15CB certificate before the funds move (§30.6)` };
  }
  if (record.fifteenCB && daysBetween(record.fifteenCB.issuedOn, record.date) > FIFTEEN_CB_VALID_DAYS) {
    return {
      ok: false,
      reason: `Form 15CB ${record.fifteenCB.number} was issued ${daysBetween(record.fifteenCB.issuedOn, record.date)} days before the remittance — the certificate is good for ${FIFTEEN_CB_VALID_DAYS} days (§30.6)`,
    };
  }
  if (record.taxAmount > 0 && !record.challanCin) {
    return { ok: false, reason: `Tax of ₹${money(record.taxAmount)} is charged but no challan is linked — 15CA → challan → Form 144 is the chain (§30.6)` };
  }
  return { ok: true, reason: `Part ${decision.part} acknowledged — SRN ${record.srn}` };
}

export function build15CA(input: {
  dataset: ErpDataset;
  deductor: DeductorIdentity;
  generatedAt: string;
  today?: ISODate;
  remittance: RemittanceRecord;
  statementToken?: string;
}): TdsFormArtifact {
  const record = input.remittance;
  const decision = determine15CAPart(record);
  const fyStartYear = financialYearStartYear(record.date);
  const actVersion: ActVersion = record.date >= '2026-04-01' ? '2025' : '1961';
  const computation: TdsComputation | null = record.section
    ? computeTds({
        sectionKey: record.section,
        amount: record.rupeeValue,
        panAvailable: !!record.partyPan,
        deducteeClass: 'non_resident',
        onDate: record.date,
        treatyRate: record.treatyRate ?? undefined,
      })
    : null;
  const issues: TdsFormIssue[] = [];
  if (/india/i.test(record.partyCountry)) {
    issues.push({ code: 'resident', severity: 'error', pointer: '/remitter', message: 'Form 15CA covers a person who is a non-resident or a foreign currency case — this party is Indian (§30.6)' });
  }
  if (decision.requires15CB && !record.fifteenCB) {
    issues.push({ code: 'no_15cb', severity: 'error', pointer: '/certificate', message: `Part ${decision.part} cannot be submitted without the CA certificate in Form 15CB (§30.6)` });
  }
  if (!record.srn) {
    issues.push({ code: 'no_srn', severity: 'error', pointer: '/acknowledgement', message: 'No SRN captured — the remittance stays blocked from "ready to remit" (§30.6)' });
  }
  if (record.taxAmount > 0 && !record.challanCin) {
    issues.push({ code: 'challan_link', severity: 'error', pointer: '/challan', message: 'Tax charged without a challan — 15CA links to the deposit and then to Form 144 (§30.6)' });
  }
  const annexure: AnnexureRow[] = [
    {
      book_id: record.id,
      deductee_name: record.partyName,
      pan: (record.partyPan ?? '').toUpperCase(),
      pan_status: record.partyPan ? (isValidPan(record.partyPan) ? 'valid' : 'missing') : 'missing',
      party_class: 'non_resident',
      section_key: record.section ?? '195',
      section_legacy: computation?.legacySection ?? '195',
      section_2025: computation?.actSection ?? (actVersion === '2025' ? '393' : '195'),
      payment_code: computation?.paymentCode ?? null,
      nature_of_payment: record.natureOfPayment,
      act_version: actVersion,
      form: computation?.form ?? '144',
      form_legacy: computation?.formLegacy ?? '27Q',
      voucher_number: record.id,
      payment_date: record.date,
      quarter: quarterOf(record.date),
      rate: computation?.rate ?? 0,
      gross_amount: money(record.rupeeValue),
      tax_deducted: money(record.taxAmount),
      deposit_amount: money(record.taxAmount),
      deposit_date: record.challanCin ? record.date : '',
      deposit_due: depositDueDate(record.date),
      challan_bsr: '',
      challan_cin: record.challanCin ?? '',
      interest_months: 0,
      interest: money(0),
      source: 'recorded',
    },
  ];
  const artifact = assemble({
    family: '15ca',
    form: `15CA Part ${decision.part}`,
    formLegacy: '15CA',
    label: 'Foreign remittance declaration',
    quarter: quarterOf(record.date),
    fyStartYear,
    periodLabel: `${periodTag(record.date).label} ${periodTag(record.date).value}`,
    dueDate: depositDueDate(record.date),
    deductor: input.deductor,
    dataset: input.dataset,
    generatedAt: input.generatedAt,
    nature: 'Regular',
    annexure,
    challans: record.challanCin
      ? [{ challan_id: record.challanCin, bsr: record.challanCin.slice(0, 7), cin: record.challanCin, deposit_date: record.date, head: `${computation?.legacySection ?? '195'} - Foreign remittance`, major_head: '0020', sub_head: '00202', section: computation?.legacySection ?? '195', quarter: quarterOf(record.date), period_label: periodTag(record.date).label, amount: money(record.taxAmount), allocated: money(record.taxAmount), unallocated: money(0), ledger: null, errors: [], warnings: [] }]
      : [],
    totals: { gross: record.rupeeValue, tax: record.taxAmount, deposit: record.taxAmount, interest: 0, lateFee: 0 },
    sectionPointers: ['/header', '/remitter', '/remittance', '/tax', '/certificate', '/acknowledgement'],
    extraIssues: issues,
    evidence: { srn: record.srn, ack_date: record.ackDate, statement_token: input.statementToken ?? null },
  });
  artifact.json.part = decision.part;
  artifact.json.decision = decision;
  artifact.json.remitter = { name: record.partyName, country: record.partyCountry, pan: record.partyPan };
  artifact.json.remittance = {
    date: record.date,
    currency: record.currency,
    amount_foreign: money(record.amountForeign),
    rupee_value: money(record.rupeeValue),
    nature: record.natureOfPayment,
    fy_aggregate: money(record.fyAggregate),
    rule_37bb_limit: money(RULE_37BB_LIMIT),
  };
  artifact.json.tax = computation
    ? { section: computation.legacySection, act_section: computation.actSection, payment_code: computation.paymentCode, rate: computation.rate, tax: money(record.taxAmount), treaty_rate: record.treatyRate ?? null, form: computation.form, statement: 'Form 144 (ex-27Q)' }
    : null;
  artifact.json.certificates = record.fifteenCB
    ? { ...record.fifteenCB, valid_to: addDaysIso(record.fifteenCB.issuedOn, FIFTEEN_CB_VALID_DAYS), next_form: '145', next_form_status: 'UNCONFIRMED — practitioner material cites 145 as the successor to 15CB (App. N)' }
    : null;
  artifact.json.acknowledgement = { section: '203(1)', srn: record.srn, date: record.ackDate, release_funds: canReleaseFunds(record) };
  return artifact;
}

/** The CA-side workbench artefact: draft certificate, attach, hand to 15CA. */
export function build15CB(input: {
  dataset: ErpDataset;
  deductor: DeductorIdentity;
  generatedAt: string;
  remittance: RemittanceRecord;
  certificate: FifteenCbCertificate;
}): TdsFormArtifact {
  const decision = determine15CAPart(input.remittance);
  const fyStartYear = financialYearStartYear(input.remittance.date);
  const issues: TdsFormIssue[] = [];
  if (!decision.requires15CB) {
    issues.push({ code: 'not_required', severity: 'warning', pointer: '/certificate', message: `This remittance resolves to Part ${decision.part} — Form 15CB is not required for it (§30.6)` });
  }
  if (!input.certificate.membership) {
    issues.push({ code: 'ca_membership', severity: 'error', pointer: '/certificate/membership', message: 'A certificate without the CA membership number is not signable' });
  }
  if (input.remittance.chargeable && !input.remittance.section) {
    issues.push({ code: 'section', severity: 'error', pointer: '/tax/section', message: 'The charging section (195 or its 393 successor) is not stated on the remittance' });
  }
  const artifact = assemble({
    family: '15cb',
    form: '15CB',
    formLegacy: '15CB',
    label: 'CA certificate for a foreign remittance',
    quarter: quarterOf(input.remittance.date),
    fyStartYear,
    periodLabel: `${periodTag(input.remittance.date).label} ${periodTag(input.remittance.date).value}`,
    dueDate: addDaysIso(input.certificate.issuedOn, FIFTEEN_CB_VALID_DAYS),
    deductor: input.deductor,
    dataset: input.dataset,
    generatedAt: input.generatedAt,
    nature: 'Regular',
    annexure: [],
    challans: [],
    totals: { gross: input.remittance.rupeeValue, tax: input.remittance.taxAmount, deposit: input.remittance.taxAmount, interest: 0, lateFee: 0 },
    sectionPointers: ['/header', '/certificate', '/tax_details'],
    extraIssues: issues,
    nilStatement: true,
  });
  artifact.json.certificate = {
    ...input.certificate,
    valid_days: FIFTEEN_CB_VALID_DAYS,
    valid_to: addDaysIso(input.certificate.issuedOn, FIFTEEN_CB_VALID_DAYS),
    dtaa_article: input.certificate.dtaaArticle ?? null,
    next_form: '145',
    next_form_status: 'UNCONFIRMED against the 2026 Rules (§30.6, App. N)',
  };
  artifact.json.remittance_ref = { id: input.remittance.id, part: decision.part, srn: input.remittance.srn };
  return artifact;
}

/** The audit-trail payload for a captured acknowledgement. */
export function fifteenCaAckEvent(record: RemittanceRecord): { detail: string; label: string; entity: string } {
  const decision = determine15CAPart(record);
  return complianceEvent(EVENT_15CA, {
    id: record.id,
    part: decision.part,
    srn: record.srn,
    ack_date: record.ackDate,
    tax: record.taxAmount,
    challan_cin: record.challanCin,
    certificate: record.fifteenCB?.number ?? null,
  });
}

/* ------------------------------------------------------------------ *
 * P-156 — the tax-audit / statutory-audit extract, and the nil statement
 * ------------------------------------------------------------------ */

export interface SectionSummaryRow {
  quarter: QuarterId;
  section: string;
  sub_head: string;
  parties: string;
  pan: string;
  vouchers: number;
  base: number;
  deducted: number;
  deposited: number;
  attributable: number;
  shortfall: number;
  excess: number;
  interest: number;
  late_fee: number;
  days_late: number;
  state: string;
  due_date: ISODate;
  nature: string;
}

const QUARTERS: QuarterId[] = ['Q1', 'Q2', 'Q3', 'Q4'];

/**
 * One row per (quarter, section) for the whole year — the table a CA asks for in
 * Annexure 3CD and the same numbers the quarterly file declares, so the two can
 * never drift (SPEC-158 line 2979: derived, not typed).
 */
export function fySectionSummary(input: {
  dataset: ErpDataset;
  fyStartYear: number;
  today: ISODate;
}): SectionSummaryRow[] {
  const window = { from: `${input.fyStartYear}-04-01`, to: `${input.fyStartYear + 1}-03-31` };
  const all = allDeductions(input.dataset).filter((row) => row.date >= window.from && row.date <= window.to);
  const out: SectionSummaryRow[] = [];
  for (const quarter of QUARTERS) {
    const rows = all.filter((row) => row.quarter === quarter);
    if (!rows.length) continue;
    const qWindow = quarterWindow(quarter, input.fyStartYear);
    const balance = challanBalance({
      deductions: rows,
      challans: input.dataset.tdsChallans,
      quarter,
      fyStartYear: input.fyStartYear,
      today: input.today,
    });
    for (const entry of balance.rows) {
      const mine = rows.filter((row) => row.section === entry.section);
      const section = resolveSection(entry.section);
      out.push({
        quarter,
        section: entry.section,
        sub_head: `${entry.majorHead}/${entry.subHead}`,
        parties: Array.from(new Set(mine.map((row) => row.deducteeName ?? ''))).filter(Boolean).join(' / '),
        pan: Array.from(new Set(mine.map((row) => (row.deducteePan ?? '').toUpperCase()).filter(Boolean)))[0] ?? '',
        vouchers: new Set(mine.map((row) => row.voucherNumber || row.id)).size,
        base: round2(mine.reduce((sum, row) => sum + (row.base ?? row.amount), 0)),
        deducted: entry.deducted,
        deposited: entry.deposited,
        attributable: entry.attributable,
        shortfall: entry.shortfall,
        excess: entry.excess,
        interest: round2(entry.depositInterest + entry.nonDeductionInterest),
        late_fee: entry.lateFeeAmount,
        days_late: entry.daysLate,
        state: entry.state,
        due_date: entry.dueDate,
        nature: section ? natureTag(section, actVersionFor(qWindow.to), familyForm('resident_non_salary', qWindow.to).form) : entry.head,
      });
    }
  }
  return out;
}

/** §30.4 / P-156 — 3CD-style extract for a tax audit, or the statutory tie-out. */
export function buildTaxAuditExtract(input: {
  dataset: ErpDataset;
  deductor: DeductorIdentity;
  fyStartYear: number;
  generatedAt: string;
  today?: ISODate;
  mode?: 'tax' | 'statutory';
}): TdsFormArtifact {
  const today = input.today ?? input.generatedAt.slice(0, 10);
  const mode = input.mode ?? 'tax';
  const summary = fySectionSummary({ dataset: input.dataset, fyStartYear: input.fyStartYear, today });
  const payable = input.dataset.ledgers
    .filter((entry) => /tds|tax deducted/i.test(entry.ledgerName))
    .reduce((sum, entry) => sum + entry.credit - entry.debit, 0);
  const headers: (keyof SectionSummaryRow)[] = [
    'quarter', 'section', 'sub_head', 'parties', 'pan', 'vouchers', 'base', 'deducted', 'deposited',
    'attributable', 'shortfall', 'excess', 'interest', 'late_fee', 'days_late', 'state', 'due_date',
  ];
  const totals: Record<keyof SectionSummaryRow, string | number> = {
    quarter: 'TOTAL',
    section: `${summary.length} section-quarters`,
    sub_head: '',
    parties: '',
    pan: '',
    vouchers: summary.reduce((n, row) => n + row.vouchers, 0),
    base: money(summary.reduce((n, row) => n + row.base, 0)),
    deducted: money(summary.reduce((n, row) => n + row.deducted, 0)),
    deposited: money(summary.reduce((n, row) => n + row.deposited, 0)),
    attributable: money(summary.reduce((n, row) => n + row.attributable, 0)),
    shortfall: money(summary.reduce((n, row) => n + row.shortfall, 0)),
    excess: money(summary.reduce((n, row) => n + row.excess, 0)),
    interest: money(summary.reduce((n, row) => n + row.interest, 0)),
    late_fee: money(summary.reduce((n, row) => n + row.late_fee, 0)),
    days_late: Math.max(0, ...summary.map((row) => row.days_late), 0),
    state: '—',
    due_date: '',
    nature: '—',
  };
  const csvRows: (string | number)[][] = [
    headers,
    ...summary.map((row) => headers.map((key) => row[key] as string | number)),
    headers.map((key) => totals[key]),
  ];
  const annexure: AnnexureRow[] = summary.map((row) => ({
    book_id: `${row.quarter}-${row.section}`,
    deductee_name: row.parties,
    pan: row.pan,
    pan_status: row.pan ? 'valid' : 'missing',
    party_class: 'individual',
    section_key: row.section,
    section_legacy: row.section,
    section_2025: resolveSection(row.section)?.act2025 ?? row.section,
    payment_code: resolveSection(row.section)?.paymentCode ?? null,
    nature_of_payment: row.nature,
    act_version: '1961',
    form: row.section,
    form_legacy: row.section,
    voucher_number: `${row.vouchers} vouchers`,
    payment_date: row.due_date,
    quarter: row.quarter,
    rate: 0,
    gross_amount: money(row.base),
    tax_deducted: money(row.deducted),
    deposit_amount: money(row.attributable),
    deposit_date: '',
    deposit_due: row.due_date,
    challan_bsr: '',
    challan_cin: row.sub_head,
    interest_months: row.days_late,
    interest: money(row.interest),
    source: 'recorded',
  }));
  const artifact = assemble({
    family: 'audit',
    form: mode === 'tax' ? '3CD-TDS' : 'Statutory-TDS',
    formLegacy: mode === 'tax' ? '44AB extract' : 'Schedule TDS',
    label: mode === 'tax' ? 'Tax audit extract — TDS deducted and deposited' : 'Statutory audit extract — TDS payable and charges',
    quarter: '',
    fyStartYear: input.fyStartYear,
    periodLabel: `${periodTag(`${input.fyStartYear + 1}-03-31`).label} ${taxYearOf(`${input.fyStartYear + 1}-03-31`)}`,
    dueDate: '',
    deductor: input.deductor,
    dataset: input.dataset,
    generatedAt: input.generatedAt,
    nature: 'Regular',
    annexure,
    challans: [],
    totals: {
      gross: round2(summary.reduce((sum, row) => sum + row.base, 0)),
      tax: round2(summary.reduce((sum, row) => sum + row.deducted, 0)),
      deposit: round2(summary.reduce((sum, row) => sum + row.attributable, 0)),
      interest: round2(summary.reduce((sum, row) => sum + row.interest, 0)),
      lateFee: round2(summary.reduce((sum, row) => sum + row.late_fee, 0)),
    },
    sectionPointers: ['/header', '/deductor', '/annexure', '/trailer'],
    extraIssues: summary
      .filter((row) => row.shortfall > 0.01)
      .map((row) => ({
        code: 'extract_gap',
        severity: 'warning' as const,
        pointer: `/annexure[${row.quarter}-${row.section}]`,
        message: `${row.quarter} ${row.section}: ${money(row.shortfall)} undeposited, ${money(row.interest)} interest, ${money(row.late_fee)} fee u/s 427 — the audit note and the statement must agree (§30.3 line 2949)`,
      })),
    nilStatement: false,
  });
  artifact.csvRows = csvRows;
  artifact.csv = toCsv(csvRows);
  artifact.json.extract = {
    mode,
    sections: summary,
    ledger_head: round2(payable),
    books_tie: mode === 'statutory',
    note: 'Interest and fee are recomputed as of the extract date, never stored (§30.3 line 2949)',
  };
  return artifact;
}

export const buildStatutoryAuditExtract = (
  input: Omit<Parameters<typeof buildTaxAuditExtract>[0], 'mode'>,
): TdsFormArtifact => buildTaxAuditExtract({ ...input, mode: 'statutory' });

/** §30.4 line 2970 — a quarter with nothing to report is filed, not skipped. */
export const buildNilStatement = (input: StatementInput & { today?: ISODate }): TdsFormArtifact => {
  const artifact = buildQuarterly(input);
  artifact.json.header = { ...(artifact.json.header as object), nil_statement: true };
  return artifact;
};

/** §30.5 — the read-back import is itself an evidence event. */
export function tracesImportEvent(input: {
  rows: TracesRow[];
  challans: ChallanReconRow[];
  note: string;
}): { detail: string; label: string; entity: string } {
  return complianceEvent('tds/traces-import', {
    rows: input.rows.length,
    kinds: Array.from(new Set(input.rows.map((row) => row.kind))),
    exceptions: input.challans.filter((row) => row.disposition !== 'matched').map((row) => ({
      cin: row.cin,
      disposition: row.disposition,
      amount: row.amount,
      mapped: row.mapped,
      department: row.departmentAmount,
      note: row.note,
    })),
    note: input.note,
  });
}

