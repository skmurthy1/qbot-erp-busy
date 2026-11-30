import type { ISODate } from '@/types/admin';
import type {
  DispositionBucket,
  ErpDataset,
  Gstr2bEntry,
  ImsDecisionRecord,
  ImsStatus,
  ItcDecisionRecord,
  Voucher,
} from '@/types/erp';
import { activeVouchers } from './dataset';
import { daysBetween } from './date';
import {
  blockedCreditDraft,
  type HeadAmounts,
  type ReversalDraft,
  type ReversalRuleCode,
  SETOFF_HEADS,
  emptyHeads,
  rule42Draft,
  s164Wall,
  sumHeads,
  timeBarredDraft,
} from './gstSetoff';
import { round2 } from './money';

/**
 * GSTR-2B → books reconciliation: the nine dispositions and the IMS consent
 * layer (parity P-126, P-127, P-128; REUSE-05 in the blueprint).
 *
 * Sources in "D:/coder/ERP TALLY NEW COMMAND/blueprint-v2.txt":
 * - §29.1 what 2B actually is (static, ceiling, structure) lines 2842-2855
 * - §29.2 the nine dispositions + match key + tolerances  lines 2856-2870
 * - §29.3 reversal journal generation, rule → GSTR-9 table lines 2868-2878
 * - §29.4 IMS, the consent layer ......................... lines 2879-2893
 * - §39.1 itc_reconciliation / ims_decision row shapes ... lines 3465-3466
 * - §28.6 statutory clocks (s.16(4), 1-year bar) ......... lines 2821-2836
 */

/**
 * §29.2 buckets 1..9 and §29.4 IMS states are declared in `types/erp.ts`, because a decided
 * bucket is stored on the dataset (`itcDecisions`, `imsDecisions`) and the type file must not
 * import from a lib. They are re-exported here so the engine's vocabulary — and every existing
 * import of it — still resolves through one module.
 */
export type { DispositionBucket, ImsStatus };

export interface DispositionMeta {
  number: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  bucket: DispositionBucket;
  /** The bucket heading as printed in §29.2. */
  docName: string;
  /** "Meaning" column, §29.2 line 2860-2868. */
  meaning: string;
  /** "Action the product offers", §29.2. */
  action: string;
  /** "Default disposition", §29.2 — what happens if nobody decides. */
  defaultDisposition: string;
  claimable: boolean;
  countsAsRisk: boolean;
  /**
   * Who owns the line by default. §29.2 does not name roles; SPEC-152 (line 2870)
   * only stores `decided_by`. [ASSUMED] role defaults below are the firm-side
   * owner the screen pre-fills, and a recorded decision always overrides them.
   */
  defaultOwner: string;
}

export const DISPOSITIONS: DispositionMeta[] = [
  {
    number: 1,
    bucket: 'matched',
    docName: 'Matched',
    meaning: 'in books and in 2B, value and tax equal',
    action: 'claim',
    defaultDisposition: 'claim full ITC',
    claimable: true,
    countsAsRisk: false,
    defaultOwner: 'Books preparer',
  },
  {
    number: 2,
    bucket: 'value_mismatch',
    docName: 'Value mismatch',
    meaning: 'both sides present, taxable value or tax differs',
    action: 'ask supplier to amend (GSTR-1/1A or IMS) or book to the lower value',
    defaultDisposition: 'claim the lower; open an action item on the supplier',
    claimable: true,
    countsAsRisk: true,
    defaultOwner: 'Returns reviewer',
  },
  {
    number: 3,
    bucket: 'in_books_not_2b',
    docName: 'In books, not in 2B',
    meaning: 'supplier has not filed, or filed with a wrong GSTIN/period',
    action: 'chase, or wait for the next 2B',
    defaultDisposition: 'do not claim; the row shows the days left before the s.16(4) wall',
    claimable: false,
    countsAsRisk: true,
    defaultOwner: 'Vendor follow-up (books preparer)',
  },
  {
    number: 4,
    bucket: 'in_2b_not_books',
    docName: 'In 2B, not in books',
    meaning: 'goods received but the bill is unrecorded',
    action: 'create the purchase voucher from the 2B row (prefilled, always a human save)',
    defaultDisposition: 'park as "purchase to book", never auto-post',
    claimable: false,
    countsAsRisk: false,
    defaultOwner: 'Books preparer',
  },
  {
    number: 5,
    bucket: 'duplicate_supplier_entry',
    docName: 'Duplicate supplier entry',
    meaning: 'same invoice reported twice, or reported by two GSTINs of one PAN',
    action: 'raise discrepancy notice, reject one in IMS',
    defaultDisposition: 'hold both, claim neither until resolved',
    claimable: false,
    countsAsRisk: false,
    defaultOwner: 'Returns reviewer',
  },
  {
    number: 6,
    bucket: 'rate_tax_type_mismatch',
    docName: 'Rate / tax-type mismatch',
    meaning: 'CGST-SGST versus IGST disagrees with place of supply',
    action: 'correct POS on the voucher, or ask the supplier to refile',
    defaultDisposition: 'route to 4D(2) and flag on the invoice',
    claimable: false,
    countsAsRisk: false,
    defaultOwner: 'Returns reviewer',
  },
  {
    number: 7,
    bucket: 'blocked_ineligible',
    docName: 'Blocked / ineligible (s.17(5))',
    meaning: 'matched but legally ineligible (vehicles, food & beverages, works contract on immovable property, free samples, personal use)',
    action: 'nothing to fix — classify the ledger correctly',
    defaultDisposition: 'route to the ITC Reversed head with the subsection cited',
    claimable: false,
    countsAsRisk: false,
    defaultOwner: 'Ledger master owner (CA)',
  },
  {
    number: 8,
    bucket: 'pro_rata_reversal',
    docName: 'Pro-rata reversal (Rules 42/43)',
    meaning: 'credit partly attributable to exempt or non-business use',
    action: 'run the monthly computation, generate the journal',
    defaultDisposition: 'reverse per §25.5 with the ratio inputs shown',
    claimable: false,
    countsAsRisk: false,
    defaultOwner: 'Returns preparer',
  },
  {
    number: 9,
    bucket: 'time_barred',
    docName: 'Time-barred (s.16(4))',
    meaning: 'past 30 November after the FY, or the GSTR-9 filing date if earlier',
    action: 'write off, disclose',
    defaultDisposition: 'expire it explicitly with an approver, never silently',
    claimable: false,
    countsAsRisk: true,
    defaultOwner: 'Approver (CA / partner)',
  },
];

export function dispositionMeta(bucket: DispositionBucket): DispositionMeta {
  const meta = DISPOSITIONS.find((entry) => entry.bucket === bucket);
  if (!meta) throw new Error(`Unknown disposition bucket ${bucket}`);
  return meta;
}

/** §29.1 line 2850: 3A, 3B, 4, 5A, 5B, 6, 7A/7B — each section has a 3B target. */
export const SECTION_TO_3B: Record<string, string> = {
  '3A': '4A(1) imports of goods (§27.3 line 2705)',
  '3B': '4A(2) imports of services',
  '4': '4A(3) RCM inward supplies',
  '5A': '4A(5) all other ITC — B2B',
  '5B': '4A(5) md / ISD-family rows',
  '6': '5 exempt / non-VAT inward',
  '7A': '4A(5) credit and debit notes',
  '7B': '4A(5) amendment notes',
};

/* ------------------------------------------------------------------ *
 * Decisions                                                           *
 * ------------------------------------------------------------------ */

/**
 * SPEC-152 (line 2870) stores one row per document per period:
 * `itc_reconciliation(company, period, source_section, doc_ref, bucket,
 * decided_by, decided_at, action_taken, journal_id?)`.
 *
 * The store is the `itcDecisions` slice of the dataset, and it is append-only history: changing a
 * disposition does not erase the earlier one, because an auditor's question is who decided what and
 * when, not only what the board says today. The change log gets a prose row for the same act — the
 * trail the owner reads, with the actor and timestamp on the entry itself — and the durable slice is
 * what survives the log's 500-row cap. `itc/decide` writes both, so neither can drift from the other.
 */
export const ITC_DECISION_ACTION = 'ITC reconciliation decision';
export const IMS_DECISION_ACTION = 'IMS consent decision';

export type ItcDecision = ItcDecisionRecord;

/**
 * The sentence written into the change log when a disposition is decided. The machine payload lives
 * on `itcDecisions`; this is the human line, so the trail reads as an account of the month rather
 * than as a stack of JSON.
 */
export function itcDecisionStamp(decision: ItcDecision): string {
  const parts = [
    `${decision.period} · ${decision.docRef}`,
    `bucket ${dispositionMeta(decision.bucket).docName}`,
    decision.actionTaken ? `action: ${decision.actionTaken}` : 'no action recorded',
  ];
  if (decision.toleranceUsed) parts.push(`tolerance ${decision.toleranceUsed}`);
  if (decision.journalId) parts.push(`reversal journal ${decision.journalId}`);
  if (decision.overrideApprover) {
    parts.push(
      `override approved by ${decision.overrideApprover}${
        decision.overrideReason ? ` — ${decision.overrideReason}` : ''
      }`,
    );
  }
  return parts.join(' · ');
}

/**
 * Prior decisions carry forward rather than resetting (SPEC-154, line 2891), and the latest
 * timestamp is the live answer for a document. Because the slice keeps every decision, the board can
 * both state today's bucket and show that a value-matched bill was re-bucketed in July after the
 * supplier amended — which is the history a departmental audit asks for.
 */
export function readItcDecisions(dataset: ErpDataset, period?: string): ItcDecision[] {
  const out = new Map<string, ItcDecision>();
  for (const stored of dataset.itcDecisions ?? []) {
    if (period && stored.period !== period) continue;
    if (typeof stored.docRef !== 'string' || typeof stored.bucket !== 'string') continue;
    const key = `${stored.period}|${stored.docRef}`;
    const prior = out.get(key);
    // Strictly newer wins. The slice is newest-first, because the reducer prepends, so two decisions
    // stamped in the same millisecond keep the row already in the map — the one the store wrote last,
    // which is the amendment rather than the answer it amended.
    if (!prior || stored.decidedAt > prior.decidedAt) out.set(key, stored);
  }
  return [...out.values()].sort((left, right) => (left.decidedAt < right.decidedAt ? 1 : -1));
}

/* ------------------------------------------------------------------ *
 * Matching                                                            *
 * ------------------------------------------------------------------ */

/**
 * §29.2 line 2857: matching is on (supplier GSTIN, document type, normalised
 * document number, document date, taxable value, tax amount) with configurable
 * tolerance on date (± 3 days) and value (paisa-exact by default; a ₹1 tolerance
 * is offered for rounding-drift suppliers, and using it is a recorded decision).
 */
export interface ReconcileOptions {
  period: string;
  from: ISODate;
  to: ISODate;
  asOf: ISODate;
  fyEndYear: number;
  gstr9FiledOn?: ISODate;
  dateToleranceDays?: number;
  valueTolerance?: 'paisa' | 'one_rupee';
  /** Common credit and turnover figures feeding bucket 8 (§25.5 line 2538). */
  rule42?: { commonCredit: HeadAmounts; exemptTurnover: number; totalTurnover: number };
  capitalGoods?: { label: string; invoiceDate: ISODate; itc: HeadAmounts }[];
  decisions?: ItcDecision[];
  /**
   * [ASSUMED] TC-324 (line 2892) calls bucket 2's contribution "the expiring
   * portion"; the blueprint gives no day count, so the window is an input with a
   * 30-day default and the value is printed next to the figure.
   */
  expiringWindowDays?: number;
}

export interface DispositionRow {
  id: string;
  source: '2b' | 'books';
  bucket: DispositionBucket;
  bucketNumber: number;
  docName: string;
  /** §29.1 line 2852: the importer keeps the section, not just the rows. */

  sourceSection: string;
  docType: string;
  docRef: string;
  supplierName: string;
  supplierGstin: string;
  docDate: ISODate;
  taxable2b: number | null;
  tax2b: HeadAmounts | null;
  taxableBooks: number | null;
  taxBooks: HeadAmounts | null;
  difference: number;
  taxTotal: number;
  claimable: number;
  atRisk: number;
  matchedVoucherId?: string;
  matchedVoucherNumber?: string;
  owner: string;
  ownerSource: 'decision' | 'default';
  decidedBy?: string;
  decidedAt?: string;
  actionTaken?: string;
  journalId?: string;
  wall: ISODate;
  daysToWall: number;
  expiring: boolean;
  /** IMS status carried onto the row, §29.4 line 2884. */
  imsStatus?: ImsStatus;
  /** Which reversal rule this row feeds (§29.3 line 2871 table). */
  reversalRule?: ReversalRuleCode;
  /** Amount pushed into a reversal journal (0 until the engine says otherwise). */
  reversedAmount: number;
  /** The subsection / ratio text shown next to the rule code. */
  ruleDetail?: string;
  note: string;
}

/** Case-insensitive, space/dash-insensitive document number (§29.2 line 2857). */
export function normaliseDocNumber(value: string): string {
  return value.trim().toUpperCase().replace(/[\s/\\._-]+/g, '');
}

/** April-start financial year end year for a date (2023-04-01 … 2024-03-31 → 2024). */
export function fyEndYearOf(date: ISODate): number {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return month >= 4 ? year + 1 : year;
}

/**
 * Per-row s.16(4) wall. §29.2 bucket 3 (line 2862) wants "the days left before
 * the s.16(4) wall" on the row itself, which only makes sense per document, not
 * per reconciliation period.
 */
export function wallForDate(date: ISODate, gstr9FiledOn?: ISODate): ISODate {
  return s164Wall(fyEndYearOf(date), gstr9FiledOn);
}

/** Two GSTINs of one PAN (§29.2 bucket 5, TC-311 line 2892). */
export function panOfGstin(gstin: string): string {
  const clean = gstin.trim().toUpperCase();
  return clean.length >= 12 ? clean.slice(2, 12) : clean;
}

/** Bucket 5 needs a stable document identity across two GSTINs. */
function docKey(row: { docType: string; docRef: string; taxable: number; tax: number }): string {
  return `${row.docType}|${normaliseDocNumber(row.docRef)}|${round2(row.taxable)}|${round2(row.tax)}`;
}

/**
 * §25.5 line 2545: blocked credit is "classified at the ledger level". The
 * prototype has no blocked-supply flag, so the classification is inferred from
 * the ledger name.
 *
 * [ASSUMED] keyword → rule mapping. The categories themselves are the blueprint's
 * (motor vehicles, food & beverages, health club/aesthetics, life & health
 * insurance, alcohol for human consumption, works construction on immovable
 * property other than plant & machinery, free/disposal samples, personal use);
 * the words used to spot them in a chart of accounts are ours.
 */
const BLOCKED_KEYWORDS: { pattern: RegExp; rule: ReversalRuleCode; subsection: string }[] = [
  { pattern: /vehicle|motor car|automobile|two wheeler/i, rule: 'S17(5)-vehicle', subsection: 'motor vehicles (except resale / transport / passenger training), §25.5 line 2545' },
  { pattern: /food|beverage|restaurant|catering|snack/i, rule: 'S17(5)-food', subsection: 'food & beverages, §25.5 line 2545' },
  { pattern: /works contract|civil|building material|immovable/i, rule: 'S17(5)-works-contract', subsection: 'works construction on immovable property other than plant & machinery, §25.5 line 2545' },
  { pattern: /sample|giveaway|disposal/i, rule: 'S17(5)-sample', subsection: 'free / disposal samples, §25.5 line 2545' },
  { pattern: /insurance|health policy|life policy/i, rule: 'S17(5)-insurance', subsection: 'life & health insurance, §25.5 line 2545' },
  { pattern: /alcohol|liquor|wine|whisky/i, rule: 'S17(5)-alcohol', subsection: 'alcohol for human consumption, §25.5 line 2545' },
  { pattern: /health club|gym|spa|aesthet/i, rule: 'S17(5)-health-club', subsection: 'health club / aesthetics, §25.5 line 2545' },
  { pattern: /personal|proprieter|director's private/i, rule: 'S17(5)-personal', subsection: 'personal use, §25.5 line 2545' },
];

export function inferBlockedRule(name: string): { rule: ReversalRuleCode; subsection: string } | null {
  for (const entry of BLOCKED_KEYWORDS) {
    if (entry.pattern.test(name)) return { rule: entry.rule, subsection: entry.subsection };
  }
  return null;
}

function voucherHeads(voucher: Voucher): HeadAmounts {
  return { CGST: round2(voucher.cgst), SGST: round2(voucher.sgst), IGST: round2(voucher.igst), UTGST: 0, CESS: 0 };
}

function entryHeads(entry: Gstr2bEntry): HeadAmounts {
  return {
    CGST: round2(entry.cgst),
    SGST: round2(entry.sgst),
    IGST: round2(entry.igst),
    UTGST: 0,
    CESS: round2(entry.cess ?? 0),
  };
}

/**
 * Which statement section an imported row belongs to, in the vocabulary SECTION_TO_3B
 * uses. Before the importer every row was seeded B2B and the label was fixed at 5A; a
 * real 2B file brings bills of entry, ISD credit, notes and denied rows with it, and each
 * of those lands in a different line of GSTR-3B.
 */
export function sectionForEntry(entry: Gstr2bEntry): string {
  // Digits stay: the portal's own table names carry them. Stripping everything outside A-Z turned
  // B2BA into BBA, B2CL into BCL and B2NEG into BNEG, so three amendment tables silently reported as
  // ordinary 5A B2B credit — and 5A is the line a return is filed on.
  const key = (entry.section ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (key === 'IMPG' || key === 'IMPGSEZ') return '3A';
  if (key === 'IMPS' || key === 'ISRW' || key === 'B2CL') return '3B';
  if (key === 'ISD' || key === 'ISDA') return '5B';
  if (key === 'NI') return '6';
  if (key === 'CDNR' || key === 'DNR' || key === 'B2NEG') return '7A';
  if (key === 'CDNRA' || key === 'B2BA' || key === 'ECOA') return '7B';
  if (entry.reverseCharge || key === 'ECO' || key === 'SUPECOM') return '4';
  return '5A';
}

function headShape(heads: HeadAmounts): 'igst' | 'split' | 'zero' {
  if (sumHeads(heads) === 0) return 'zero';
  return (heads.IGST ?? 0) > 0 && (heads.CGST ?? 0) === 0 && (heads.SGST ?? 0) === 0 ? 'igst' : 'split';
}

/**
 * The matcher. Every 2B row and every purchase voucher lands in exactly one
 * bucket (§29.2 line 2857), and `tieReport` proves the buckets still add up to
 * the file's own totals (SPEC-152 line 2870, TC-310 line 2892).
 */
export function reconcile2b(dataset: ErpDataset, options: ReconcileOptions): {
  rows: DispositionRow[];
  buckets: Record<DispositionBucket, { count: number; taxable: number; tax: number }>;
  itcAtRisk: number;
  itcClaimable: number;
  ceiling: { books: HeadAmounts; file2b: HeadAmounts; claimable: HeadAmounts; blocked: HeadAmounts };
  proRata: { required: number; assigned: number; partial: number; unallocated: number };
  tie: { fileTaxable: number; rowTaxable: number; fileTax: number; rowTax: number; ties: boolean };
  notes: string[];
} {
  const dateTolerance = options.dateToleranceDays ?? 3; // §29.2 line 2857
  const valueTolerance = options.valueTolerance ?? 'paisa'; // §29.2 line 2857
  const tolerance = valueTolerance === 'one_rupee' ? 1 : 0.005;
  const expiringWindow = options.expiringWindowDays ?? 30; // [ASSUMED] see ReconcileOptions
  // Keyed on the document, latest decision winning — the caller may hand the decisions over in
  // any order, and a board that silently applied the oldest one would be worse than no board.
  const decisions = new Map<string, ItcDecision>();
  for (const decision of options.decisions ?? readItcDecisions(dataset, options.period)) {
    const prior = decisions.get(decision.docRef);
    if (!prior || prior.decidedAt <= decision.decidedAt) decisions.set(decision.docRef, decision);
  }
  const notes: string[] = [];
  let proRata: { required: number; assigned: number; partial: number; unallocated: number } = {
    required: 0,
    assigned: 0,
    partial: 0,
    unallocated: 0,
  };
  if (valueTolerance === 'one_rupee') {
    notes.push('₹1 value tolerance is switched on — §29.2 line 2857 requires this to be a recorded decision, not a silent default.');
  }

  const purchases = activeVouchers(dataset).filter(
    (voucher) =>
      (voucher.type === 'purchase' || voucher.type === 'debit_note') &&
      voucher.date >= options.from &&
      voucher.date <= options.to,
  );
  const fileEntries = dataset.gstr2b.filter((entry) => entry.date >= options.from && entry.date <= options.to);

  // P-125 — the note used to say every row read as 5A because the dataset could only
  // hold seeded B2B bills. The importer changed that, so the note now reports what the
  // slice actually holds instead of asserting a limitation that no longer exists. A row
  // with no `section` stamp is still an ordinary B2B bill, which is why seeded and
  // hand-keyed workspaces continue to read entirely as 5A.
  const sectionMix = Array.from(new Set(fileEntries.map(sectionForEntry)));
  if (sectionMix.length > 1 || sectionMix[0] !== '5A') {
    notes.push(
      `The 2B slice carries ${fileEntries.length} row${fileEntries.length === 1 ? '' : 's'} across GSTR-3B section${
        sectionMix.length === 1 ? '' : 's'
      } ${sectionMix.join(', ')}. A row with no portal table stamped on it reads as 5A (§29.1 line 2852).`,
    );
  }

  const usedVouchers = new Set<string>();
  const seenDocKeys = new Map<string, string>();
  const rows: DispositionRow[] = [];

  const pushRow = (
    row: Omit<
      DispositionRow,
      'bucketNumber' | 'docName' | 'claimable' | 'atRisk' | 'owner' | 'ownerSource' | 'wall' | 'daysToWall' | 'expiring' | 'reversedAmount' | 'note'
    > & { note?: string },
  ): DispositionRow => {
    const meta = dispositionMeta(row.bucket);
    const decision = decisions.get(row.docRef);
    const taxTotal = round2(row.taxTotal);
    const rowFy = fyEndYearOf(row.docDate);
    const wall = wallForDate(row.docDate, rowFy === options.fyEndYear ? options.gstr9FiledOn : undefined);
    const claimable = meta.claimable ? taxTotal : 0;
    const daysToWall = daysBetween(options.asOf, wall);
    const full: DispositionRow = {
      ...row,
      taxTotal,
      bucketNumber: meta.number,
      docName: meta.docName,
      claimable: round2(claimable),
      atRisk: meta.countsAsRisk ? round2(taxTotal) : 0,
      owner: decision?.decidedBy ?? meta.defaultOwner,
      ownerSource: decision ? 'decision' : 'default',
      decidedBy: decision?.decidedBy,
      decidedAt: decision?.decidedAt,
      actionTaken: decision?.actionTaken ?? meta.defaultDisposition,
      journalId: decision?.journalId,
      wall,
      daysToWall,
      expiring: meta.countsAsRisk && daysToWall <= expiringWindow,
      reversedAmount: 0,
      note: row.note ?? meta.action,
    };
    rows.push(full);
    return full;
  };

  for (const entry of fileEntries) {
    const tax = round2(entry.cgst + entry.sgst + entry.igst + (entry.cess ?? 0));
    const entrySection = sectionForEntry(entry);
    const key = docKey({ docType: 'inv', docRef: entry.invoiceNumber, taxable: entry.taxable, tax });
    const docRef = `${entry.supplierGstin.toUpperCase()}/${normaliseDocNumber(entry.invoiceNumber)}`;
    const duplicated = seenDocKeys.has(key);
    if (!duplicated) seenDocKeys.set(key, docRef);

    // Bucket 5 first: the same invoice reported twice, or by two GSTINs of one PAN.
    const panTwin = fileEntries.find(
      (other) =>
        other.id !== entry.id &&
        panOfGstin(other.supplierGstin) === panOfGstin(entry.supplierGstin) &&
        normaliseDocNumber(other.invoiceNumber) === normaliseDocNumber(entry.invoiceNumber) &&
        other.supplierGstin.toUpperCase() !== entry.supplierGstin.toUpperCase(),
    );
    if (duplicated || panTwin) {
      pushRow({
        id: `2b-${entry.id}`,
        source: '2b',
        bucket: 'duplicate_supplier_entry',
        sourceSection: entrySection,
        docType: 'inv',
        docRef,
        supplierName: entry.supplierName,
        supplierGstin: entry.supplierGstin,
        docDate: entry.date,
        taxable2b: entry.taxable,
        tax2b: entryHeads(entry),
        taxableBooks: null,
        taxBooks: null,
        difference: 0,
        taxTotal: tax,
        note: 'hold both, claim neither until resolved',
      });
      continue;
    }

    const candidate = purchases.find((voucher) => {
      if (usedVouchers.has(voucher.id)) return false;
      if (!voucher.partyGstin) return false;
      if (voucher.partyGstin.toUpperCase() !== entry.supplierGstin.toUpperCase()) return false;
      if (normaliseDocNumber(voucher.number) !== normaliseDocNumber(entry.invoiceNumber)) return false;
      return Math.abs(daysBetween(voucher.date, entry.date)) <= dateTolerance;
    });

    if (!candidate) {
      // Bucket 4 — park as "purchase to book", never auto-post (§29.2 line 2863).
      pushRow({
        id: `2b-${entry.id}`,
        source: '2b',
        bucket: 'in_2b_not_books',
        sourceSection: entrySection,
        docType: 'inv',
        docRef,
        supplierName: entry.supplierName,
        supplierGstin: entry.supplierGstin,
        docDate: entry.date,
        taxable2b: entry.taxable,
        tax2b: entryHeads(entry),
        taxableBooks: null,
        taxBooks: null,
        difference: entry.taxable,
        taxTotal: tax,
      });
      continue;
    }

    usedVouchers.add(candidate.id);
    const booksTax = round2(candidate.igst + candidate.cgst + candidate.sgst);
    const valueDiff = round2(Math.abs(candidate.subtotal - entry.taxable));
    const taxDiff = round2(Math.abs(booksTax - tax));

    // Bucket 6 — the head shape disagrees with place of supply (§29.2 line 2865).
    if (headShape(voucherHeads(candidate)) !== headShape(entryHeads(entry))) {
      pushRow({
        id: `2b-${entry.id}`,
        source: '2b',
        bucket: 'rate_tax_type_mismatch',
        sourceSection: entrySection,
        docType: 'inv',
        docRef,
        supplierName: entry.supplierName,
        supplierGstin: entry.supplierGstin,
        docDate: entry.date,
        taxable2b: entry.taxable,
        tax2b: entryHeads(entry),
        taxableBooks: candidate.subtotal,
        taxBooks: voucherHeads(candidate),
        difference: valueDiff,
        taxTotal: round2(Math.max(tax, booksTax)),
        matchedVoucherId: candidate.id,
        matchedVoucherNumber: candidate.number,
      });
      continue;
    }

    // Bucket 2 — present on both sides, value or tax outside tolerance.
    if (valueDiff > tolerance || taxDiff > tolerance) {
      pushRow({
        id: `2b-${entry.id}`,
        source: '2b',
        bucket: 'value_mismatch',
        sourceSection: entrySection,
        docType: 'inv',
        docRef,
        supplierName: entry.supplierName,
        supplierGstin: entry.supplierGstin,
        docDate: entry.date,
        taxable2b: entry.taxable,
        tax2b: entryHeads(entry),
        taxableBooks: candidate.subtotal,
        taxBooks: voucherHeads(candidate),
        difference: round2(valueDiff + taxDiff),
        // "claim the lower" (§29.2 line 2861).
        taxTotal: round2(Math.min(tax, booksTax)),
        matchedVoucherId: candidate.id,
        matchedVoucherNumber: candidate.number,
      });
      continue;
    }

    // Bucket 7 — matched but legally ineligible (§29.2 line 2866).
    const blocked = candidate.lines
      .map((line) => inferBlockedRule(line.ledgerName))
      .find((hit): hit is { rule: ReversalRuleCode; subsection: string } => Boolean(hit));
    if (blocked) {
      pushRow({
        id: `2b-${entry.id}`,
        source: '2b',
        bucket: 'blocked_ineligible',
        sourceSection: entrySection,
        docType: 'inv',
        docRef,
        supplierName: entry.supplierName,
        supplierGstin: entry.supplierGstin,
        docDate: entry.date,
        taxable2b: entry.taxable,
        tax2b: entryHeads(entry),
        taxableBooks: candidate.subtotal,
        taxBooks: voucherHeads(candidate),
        difference: 0,
        taxTotal: tax,
        matchedVoucherId: candidate.id,
        matchedVoucherNumber: candidate.number,
        reversalRule: blocked.rule,
        ruleDetail: `s.17(5) · ${blocked.subsection}`,
        note: `route to ITC Reversed (${blocked.rule}) — ${blocked.subsection}`,
      });
      continue;
    }

    pushRow({
      id: `2b-${entry.id}`,
      source: '2b',
      bucket: 'matched',
      sourceSection: entrySection,
      docType: 'inv',
      docRef,
      supplierName: entry.supplierName,
      supplierGstin: entry.supplierGstin,
      docDate: entry.date,
      taxable2b: entry.taxable,
      tax2b: entryHeads(entry),
      taxableBooks: candidate.subtotal,
      taxBooks: voucherHeads(candidate),
      difference: 0,
      taxTotal: tax,
      matchedVoucherId: candidate.id,
      matchedVoucherNumber: candidate.number,
    });
  }

  for (const voucher of purchases) {
    if (usedVouchers.has(voucher.id)) continue;
    const tax = round2(voucher.igst + voucher.cgst + voucher.sgst);
    const docRef = `BOOKS/${normaliseDocNumber(voucher.number)}`;
    let bucket: DispositionBucket = 'in_books_not_2b';
    let note = 'chase the supplier, or wait for the next 2B (§29.2 line 2862)';
    let reversalRule: ReversalRuleCode | undefined;
    let ruleDetail: string | undefined;
    if (options.asOf > wallForDate(voucher.date, fyEndYearOf(voucher.date) === options.fyEndYear ? options.gstr9FiledOn : undefined)) {
      bucket = 'time_barred';
      note = 'past the s.16(4) wall — write off and disclose, never silently (§29.2 line 2868)';
      reversalRule = 'S16(4)-time-bar';
      ruleDetail = `s.16(4) wall ${wallForDate(voucher.date)} (§28.6 line 2822)`;
    } else {
      const blocked = voucher.lines.map((line) => inferBlockedRule(line.ledgerName)).find(Boolean);
      if (blocked) {
        bucket = 'blocked_ineligible';
        reversalRule = blocked.rule;
        ruleDetail = `s.17(5) · ${blocked.subsection}`;
        note = `route to ITC Reversed (${blocked.rule}) — ${blocked.subsection}`;
      }
    }
    pushRow({
      id: `bk-${voucher.id}`,
      source: 'books',
      bucket,
      sourceSection: bucket === 'blocked_ineligible' ? '5A' : 'books-only',
      docType: voucher.type === 'debit_note' ? 'de' : 'inv',
      docRef,
      supplierName: voucher.partyName,
      supplierGstin: voucher.partyGstin ?? '',
      docDate: voucher.date,
      taxable2b: null,
      tax2b: null,
      taxableBooks: voucher.subtotal,
      taxBooks: voucherHeads(voucher),
      difference: voucher.subtotal,
      taxTotal: tax,
      matchedVoucherId: voucher.id,
      matchedVoucherNumber: voucher.number,
      reversalRule,
      ruleDetail,
      note,
    });
  }

  // Bucket 8 is a decision over matched credit, so it is stamped onto rows the
  // Rule 42 / 43 computation says the reversal belongs to (§29.2 line 2867).
  const rule42Rows = options.rule42
    ? rule42Draft({
        period: options.period,
        from: options.from,
        to: options.to,
        commonCredit: options.rule42.commonCredit,
        exemptTurnover: options.rule42.exemptTurnover,
        totalTurnover: options.rule42.totalTurnover,
      })
    : [];
  if (rule42Rows.length > 0) {
    const required = sumHeads(rule42Rows[0].amounts);
    let left = required;
    let assigned = 0;
    let partial = 0;
    for (const row of rows) {
      if (row.bucket !== 'matched' || left <= 0) continue;
      const take = round2(Math.min(left, row.taxTotal));
      if (take <= 0) continue;
      row.reversedAmount = take;
      left = round2(left - take);
      if (take >= row.taxTotal - 0.005) {
        // Whole row absorbed → bucket 8.
        row.bucket = 'pro_rata_reversal';
        const meta = dispositionMeta('pro_rata_reversal');
        row.bucketNumber = meta.number;
        row.docName = meta.docName;
        row.claimable = 0;
        row.reversalRule = 'R42-ratio';
        row.ruleDetail = `Rule 42 — exempt turnover ${options.rule42!.exemptTurnover.toLocaleString('en-IN')} of total ${options.rule42!.totalTurnover.toLocaleString('en-IN')} (§25.5 line 2538)`;
        row.actionTaken = meta.defaultDisposition;
        row.note = row.ruleDetail;
        assigned = round2(assigned + take);
      } else {
        // A part-reversed row stays visible where it is, carrying the reversed
        // amount, so the bucket totals never double-count (TC-310 line 2892).
        partial = round2(partial + take);
      }
    }
    proRata = { required, assigned, partial, unallocated: round2(required - assigned - partial) };
  }

  const buckets = DISPOSITIONS.reduce(
    (acc, meta) => {
      acc[meta.bucket] = { count: 0, taxable: 0, tax: 0 };
      return acc;
    },
    {} as Record<DispositionBucket, { count: number; taxable: number; tax: number }>,
  );
  for (const row of rows) {
    const bucket = buckets[row.bucket];
    bucket.count += 1;
    bucket.taxable = round2(bucket.taxable + (row.taxable2b ?? row.taxableBooks ?? 0));
    bucket.tax = round2(bucket.tax + row.taxTotal);
  }

  const fileTaxable = round2(fileEntries.reduce((sum, entry) => sum + entry.taxable, 0));
  // Cess belongs in the file's own tax total: the row side below sums through sumHeads, which counts
  // it, so leaving it out here made any 2B file carrying cess report itself as not tying.
  const fileTax = round2(
    fileEntries.reduce((sum, entry) => sum + entry.cgst + entry.sgst + entry.igst + (entry.cess ?? 0), 0),
  );
  const rowTaxable = round2(
    rows.filter((row) => row.source === '2b').reduce((sum, row) => sum + (row.taxable2b ?? 0), 0),
  );
  // SPEC-152 line 2870: "bucket totals must tie to the GSTR-2B file's own
  // totals". The tie uses the FILE's money (tax2b), never the claimable figure,
  // because bucket 2 deliberately shows the lower of the two sides.
  const rowTax = round2(
    rows.filter((row) => row.source === '2b').reduce((sum, row) => sum + (row.tax2b ? sumHeads(row.tax2b) : 0), 0),
  );

  const books = emptyHeads();
  const file2b = emptyHeads();
  for (const voucher of purchases) {
    const heads = voucherHeads(voucher);
    for (const head of SETOFF_HEADS) books[head] = round2((books[head] ?? 0) + (heads[head] ?? 0));
  }
  for (const entry of fileEntries) {
    const heads = entryHeads(entry);
    for (const head of SETOFF_HEADS) file2b[head] = round2((file2b[head] ?? 0) + (heads[head] ?? 0));
  }
  const claimable = emptyHeads();
  const blocked = emptyHeads();
  for (const head of SETOFF_HEADS) {
    // §29.1 line 2849: "the engine computes min(books, 2B) as a hard line and
    // shows the blocked amount rather than letting a client claim and reconcile
    // later" (Rule 36(4)).
    claimable[head] = round2(Math.max(0, Math.min(books[head] ?? 0, file2b[head] ?? 0)));
    blocked[head] = round2(Math.max(0, (books[head] ?? 0) - (claimable[head] ?? 0)));
  }

  return {
    rows,
    buckets,
    itcAtRisk: itcAtRisk(rows, { expiringWindowDays: expiringWindow }).total,
    itcClaimable: round2(rows.reduce((sum, row) => sum + row.claimable, 0)),
    ceiling: { books, file2b, claimable, blocked },
    proRata,
    tie: {
      fileTaxable,
      rowTaxable,
      fileTax,
      rowTax,
      ties: Math.abs(fileTaxable - rowTaxable) < 0.01 && Math.abs(fileTax - rowTax) < 0.01,
    },
    notes,
  };
}

/**
 * TC-324 (line 2892): "the 'ITC at risk' figure on F-12 equal to buckets 3 + 9 +
 * the expiring portion of 2".
 */
export function itcAtRisk(
  rows: DispositionRow[],
  options?: { expiringWindowDays?: number; asOf?: ISODate },
): {
  total: number;
  expiringWindowDays: number;
  buckets: { bucket3: number; bucket9: number; bucket2Expiring: number };
  basis: string;
} {
  const expiringWindowDays = options?.expiringWindowDays ?? 30; // [ASSUMED] no day count in the blueprint
  const of = (bucket: DispositionBucket, predicate?: (row: DispositionRow) => boolean) =>
    round2(
      rows
        .filter((row) => row.bucket === bucket && (predicate ? predicate(row) : true))
        .reduce((sum, row) => sum + row.taxTotal, 0),
    );
  // "Expiring" comes from the flag the reconcile pass stamped with its own asOf,
  // so the figure is reproducible from the board state instead of wall-clock now.
  const isExpiring = (row: DispositionRow) =>
    options?.asOf ? daysBetween(options.asOf, row.wall) <= expiringWindowDays : row.expiring;
  const bucket2Expiring = of('value_mismatch', isExpiring);
  return {
    total: round2(of('in_books_not_2b') + of('time_barred') + bucket2Expiring),
    expiringWindowDays,
    buckets: { bucket3: of('in_books_not_2b'), bucket9: of('time_barred'), bucket2Expiring },
    basis: `buckets 3 + 9 + the expiring portion of 2 (TC-324 line 2892); expiring window ${expiringWindowDays}d [ASSUMED — the blueprint names the portion but gives no day count]`,
  };
}

/**
 * P-127: which reversals the reconciliation says to post. One journal per
 * (company, period, rule) with the source voucher list and the rule code
 * attached, because GSTR-9 Table 7 rows are per-rule (§29.3 line 2869, TC-281
 * line 2751: "dumping them into 7H was withdrawn from FY 2024-25").
 */
export function reversalEntriesFor(rows: DispositionRow[], input: {
  period: string;
  from: ISODate;
  to: ISODate;
  asOf: ISODate;
  fyEndYear: number;
  gstr9FiledOn?: ISODate;
  rule42?: { commonCredit: HeadAmounts; exemptTurnover: number; totalTurnover: number };
  capitalGoods?: { label: string; invoiceDate: ISODate; itc: HeadAmounts; voucherId?: string }[];
}): ReversalDraft[] {
  const drafts: ReversalDraft[] = [];
  if (input.rule42) {
    drafts.push(
      ...rule42Draft({
        period: input.period,
        from: input.from,
        to: input.to,
        commonCredit: input.rule42.commonCredit,
        exemptTurnover: input.rule42.exemptTurnover,
        totalTurnover: input.rule42.totalTurnover,
      }),
    );
  }
  const blockedByRule = new Map<ReversalRuleCode, { amounts: HeadAmounts; ids: string[]; numbers: string[]; subsection: string }>();
  for (const row of rows) {
    if (row.bucket !== 'blocked_ineligible') continue;
    // The rule is the stamp the engine put on the row, not a phrase to be parsed back out of the
    // note. Reading it off the prose collapsed every blocked row into one draft, which is exactly
    // what §29.3 line 2869 forbids: GSTR-9 Table 7 is read per rule.
    const key: ReversalRuleCode = row.reversalRule ?? 'S17(5)-personal';
    const bucket = blockedByRule.get(key) ?? {
      amounts: emptyHeads(),
      ids: [],
      numbers: [],
      subsection: (row.ruleDetail ?? '').replace(/^s\.17\(5\)\s*·\s*/, '').trim() || '§25.5 line 2545',
    };
    for (const head of SETOFF_HEADS) {
      bucket.amounts[head] = round2((bucket.amounts[head] ?? 0) + ((row.taxBooks ?? row.tax2b)?.[head] ?? 0));
    }
    if (row.matchedVoucherId) bucket.ids.push(row.matchedVoucherId);
    if (row.matchedVoucherNumber) bucket.numbers.push(row.matchedVoucherNumber);
    blockedByRule.set(key, bucket);
  }
  for (const [rule, group] of blockedByRule) {
    const draft = blockedCreditDraft({
      period: input.period,
      from: input.from,
      to: input.to,
      rule,
      amounts: group.amounts,
      voucherIds: group.ids,
      voucherNumbers: group.numbers,
      subsection: group.subsection,
    });
    if (draft) drafts.push(draft);
  }
  const expired = rows.filter((row) => row.bucket === 'time_barred');
  if (expired.length) {
    const amounts = emptyHeads();
    for (const row of expired) {
      for (const head of SETOFF_HEADS) {
        amounts[head] = round2((amounts[head] ?? 0) + ((row.taxBooks ?? row.tax2b)?.[head] ?? 0));
      }
    }
    const draft = timeBarredDraft({
      period: input.period,
      from: input.from,
      to: input.to,
      fyEndYear: input.fyEndYear,
      gstr9FiledOn: input.gstr9FiledOn,
      asOf: input.asOf,
      amounts,
      voucherIds: expired.map((row) => row.matchedVoucherId).filter((id): id is string => Boolean(id)),
      voucherNumbers: expired.map((row) => row.matchedVoucherNumber ?? row.docRef),
    });
    if (draft) drafts.push(draft);
  }
  return drafts;
}

/* ------------------------------------------------------------------ *
 * §29.4 IMS — the consent layer                                       *
 * ------------------------------------------------------------------ */

/**
 * §29.4 line 2884: "not_shown / pending / accepted / partly / rejected / held /
 * overridden_by_law". The union is declared in `types/erp.ts` and re-exported at the top
 * of this file, beside the disposition buckets.
 */
export const IMS_STATUS_LABEL: Record<ImsStatus, { label: string; meaning: string; source: string }> = {
  not_shown: { label: 'Not shown', meaning: 'the supplier has not pushed the document into IMS yet', source: '§29.4 line 2884' },
  pending: { label: 'Pending', meaning: 'shown to the buyer, no decision recorded', source: '§29.4 line 2884' },
  accepted: { label: 'Accepted', meaning: 'full value accepted; flows into the next period 2B', source: '§29.4 line 2882' },
  partly: { label: 'Partly accepted', meaning: 'a partly-accepted row creates two ledgers of evidence — our value, their value', source: '§29.4 line 2887' },
  rejected: { label: 'Rejected', meaning: 'a rejected document is a communication that must be logged and chased, not merely "not claimed"', source: '§29.4 line 2881' },
  held: { label: 'Hold for later', meaning: 'kept out of 2B pending resolution; duplicates land here (§29.2 bucket 5)', source: '§29.4 line 2884' },
  overridden_by_law: {
    label: 'Overridden by law',
    meaning: 'the supplier did not accept, but the recipient holds a valid document, received the goods, and the tax is paid and reflected in 2B — "2B denies me" is not the same as "I disagree with 2B"',
    source: '§29.4 line 2884',
  },
};

/** §29.4 line 2886: reject reason code list, free text stays mandatory alongside it. */
export const IMS_REJECT_REASONS: { code: string; label: string }[] = [
  { code: 'goods_not_received', label: 'Goods not received' },
  { code: 'wrong_quantity', label: 'Wrong quantity' },
  { code: 'already_booked', label: 'Already booked' },
  { code: 'duplicate', label: 'Duplicate' },
  { code: 'rate_dispute', label: 'Rate dispute' },
];

/**
 * State machine. §29.4 line 2888: "a decision that changes a filed period
 * requires the amendment path, not an edit" (App. K.3 line 5062).
 */
export const IMS_TRANSITIONS: Record<ImsStatus, ImsStatus[]> = {
  not_shown: ['pending'],
  pending: ['accepted', 'partly', 'rejected', 'held'],
  accepted: ['partly', 'rejected', 'overridden_by_law'],
  partly: ['accepted', 'rejected', 'held'],
  rejected: ['pending', 'accepted', 'partly', 'held', 'overridden_by_law'],
  held: ['pending', 'accepted', 'partly', 'rejected'],
  overridden_by_law: ['accepted', 'rejected'],
};

export function imsCanMove(from: ImsStatus, to: ImsStatus): boolean {
  return IMS_TRANSITIONS[from].includes(to);
}

export type ImsDecision = ImsDecisionRecord;

/** §39.1 line 3466 stores `ims_decision`; the change-log line says who agreed to what. */
export function imsDecisionStamp(decision: ImsDecision): string {
  const parts = [
    `${decision.direction === 'buyer' ? 'Buyer' : 'Supplier'} ${decision.docRef}`,
    `IMS ${IMS_STATUS_LABEL[decision.action === 'accept' ? 'accepted' : decision.action === 'partly' ? 'partly' : decision.action === 'hold' ? 'held' : 'rejected'].label}`,
    decision.note,
  ];
  if (decision.valueAccepted !== undefined) parts.push(`value accepted ₹${decision.valueAccepted.toFixed(2)}`);
  if (decision.reasonCode) parts.push(`reason ${decision.reasonCode}`);
  if (decision.irn) parts.push(`IRN ${decision.irn}`);
  return parts.filter(Boolean).join(' · ');
}

/**
 * One row per direction and document, the latest decision winning. The slice keeps the earlier rows
 * so an amendment story — rejected in April, accepted after the supplier filed 1A in May — is still
 * there to be read.
 */
export function readImsDecisions(dataset: ErpDataset): ImsDecision[] {
  const out = new Map<string, ImsDecision>();
  for (const stored of dataset.imsDecisions ?? []) {
    if (typeof stored.docRef !== 'string' || typeof stored.action !== 'string') continue;
    const key = `${stored.direction}|${stored.docRef}`;
    const prior = out.get(key);
    // Same rule as the ITC reader: strictly newer wins, and a same-millisecond pair keeps the row the
    // store prepended last.
    if (!prior || stored.decidedAt > prior.decidedAt) out.set(key, stored);
  }
  return [...out.values()].sort((left, right) => (left.decidedAt < right.decidedAt ? 1 : -1));
}

export function statusAfterDecision(current: ImsStatus, decision: ImsDecision): ImsStatus {
  const next: ImsStatus =
    decision.action === 'accept'
      ? 'accepted'
      : decision.action === 'partly'
        ? 'partly'
        : decision.action === 'hold'
          ? 'held'
          : 'rejected';
  if (!imsCanMove(current, next)) {
    // The machine refuses the illegal move rather than coercing it (App. K.5 line
    // 5077 "every enum has an unknown value branch that fails closed").
    return current;
  }
  return next;
}

/**
 * The live IMS state of one document: its decisions on that side, replayed oldest first. A firm that
 * rejected in April and accepted after the supplier's 1A in May is `accepted` today, and the history
 * underneath it stays readable — which is the difference between a status field and a consent record.
 */
export function imsStatusFor(
  dataset: ErpDataset,
  direction: ImsDecision['direction'],
  docRef: string,
): ImsStatus {
  const history = (dataset.imsDecisions ?? [])
    .filter((row) => row.direction === direction && row.docRef === docRef)
    .sort((left, right) => (left.decidedAt < right.decidedAt ? -1 : 1));
  let status: ImsStatus = 'pending';
  for (const row of history) status = statusAfterDecision(status, row);
  return status;
}

/**
 * Reject validation: §29.4 line 2886 requires a mandatory free-text reason PLUS a
 * code, and the note must be visible to the supplier side of the same firm.
 */
export function validateImsDecision(decision: ImsDecision): string[] {
  const errors: string[] = [];
  if (!decision.note.trim()) errors.push('Reject reason free text is mandatory (§29.4 line 2886).');
  if (decision.action === 'reject' && !decision.reasonCode) {
    errors.push('A reject needs one of the five reason codes (§29.4 line 2886).');
  }
  if (decision.reasonCode && !IMS_REJECT_REASONS.some((entry) => entry.code === decision.reasonCode)) {
    errors.push(`Unknown reject reason code ${decision.reasonCode} — an unrecognised code quarantines rather than defaults (§29.2 line 2857, App. K.5 line 5077).`);
  }
  if (decision.action === 'partly' && (decision.valueAccepted === undefined || decision.valueAccepted <= 0)) {
    errors.push('A partly-accepted decision needs the accepted value: it creates two ledgers of evidence, ours and theirs (§29.4 line 2887).');
  }
  return errors;
}

/**
 * The amendment direction. §29.2 bucket 2 (line 2861) offers "ask supplier to
 * amend (GSTR-1/1A or IMS)"; §27.1 line 2645 puts the GSTR-1A window between the
 * 1 and 3B due dates, so past that window the amendment falls to the next period.
 */
export function amendmentDirection(input: {
  status: ImsStatus;
  periodFiledGstr1: boolean;
  insideGstr1aWindow: boolean;
}): { target: 'GSTR-1A' | 'GSTR-1 next period' | 'IMS only' | 'none'; reason: string } {
  if (input.status === 'accepted') return { target: 'none', reason: 'Nothing to amend — accepted in IMS.' };
  if (!input.periodFiledGstr1) {
    return {
      target: 'IMS only',
      reason: 'GSTR-1 is not filed for the period, so the supplier corrects the document before filing (§27.1 line 2644).',
    };
  }
  return input.insideGstr1aWindow
    ? { target: 'GSTR-1A', reason: 'Inside the GSTR-1A window (between the GSTR-1 due date and the 3B due date, §27.1 line 2645).' }
    : { target: 'GSTR-1 next period', reason: 'GSTR-1A window closed — the amendment waits for the next period (§28.6 line 2825).' };
}

/**
 * The `overridden_by_law` test, verbatim from §29.4 line 2884: the recipient
 * holds a valid document, has received the goods, and the tax has been paid and
 * reflected in 2B.
 */
export function overriddenByLaw(input: {
  validDocumentHeld: boolean;
  goodsReceived: boolean;
  taxPaidBySupplier: boolean;
  reflectedIn2b: boolean;
}): { eligible: boolean; tests: { label: string; passed: boolean }[] } {
  const tests = [
    { label: 'Valid document held by the recipient (§29.4 line 2884)', passed: input.validDocumentHeld },
    { label: 'Goods or services received (§29.4 line 2884)', passed: input.goodsReceived },
    { label: 'Tax paid by the supplier and reflected in 2B (§29.4 line 2884)', passed: input.taxPaidBySupplier && input.reflectedIn2b },
  ];
  return { eligible: tests.every((test) => test.passed), tests };
}

/**
 * Bulk accept gate — §29.4 line 2885: "bulk-accept is available only for rows
 * with no mismatch".
 */
export function bulkAcceptable(rows: DispositionRow[]): { ids: string[]; refused: { id: string; reason: string }[] } {
  const ids: string[] = [];
  const refused: { id: string; reason: string }[] = [];
  for (const row of rows) {
    if (row.bucket === 'matched' && row.difference === 0) ids.push(row.id);
    else refused.push({ id: row.id, reason: `${row.docName} — bulk accept is limited to rows with no mismatch (§29.4 line 2885)` });
  }
  return { ids, refused };
}
