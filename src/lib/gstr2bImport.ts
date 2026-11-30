import type { Gstr2bEntry } from '@/types/erp';
import type { ISODate, ISODateTime } from '@/types/admin';
import { normaliseDocNumber } from './gstReconcile';
import { formatINR, round2 } from './money';

/**
 * P-125 — the GSTR-2B importer.
 *
 * The books used to ship a hand-written 2B extract, so every reconciliation number in
 * the workspace came from the seed rather than from the statement the recipient actually
 * gets on the 14th. This module reads the file the portal downloads.
 *
 * Two real shapes are handled, because both are in circulation:
 *
 *   • the GSTN static-INFO JSON (gstin, rtnprd, filingDate, then `invoiceDetails` with a
 *     table per section — B2B, B2BA, CDNR, CDNRA, ISD, ISDA, IMPG, IMPGSEZ, ECO, NI …),
 *     where each document row carries its own `gstin`, `inum`, `dt`, `txval`, `iamt`,
 *     `camt`, `samt`, `csamt`, `rchrg` and, for amendments, `amdnf`; and
 *   • the supplier-grouped variant the GSP APIs return, where the counterparty GSTIN
 *     (`ctin`) sits on the parent and the documents hang off `inv[]` with `inum`/`idt`.
 *
 * Both are walked the same way: find the section containers, flatten one level of
 * supplier grouping, merge the parent's fields into each document, and read the values
 * from the document, falling back to summing `itms[].itm_det` when a row only carries
 * line-level tax. Unknown table keys still import — they keep their own label — so a new
 * section on the portal does not silently drop rows.
 *
 * A CSV is accepted too, header-driven, so a statement re-saved from the portal's Excel
 * download imports without anyone hand-typing it.
 *
 * What this does NOT do: it never calls the GST portal. The file has to be downloaded by
 * a logged-in taxpayer (or their CA) first, which is the same limit every other
 * compliance document in this app carries (X-06).
 */

export type TwoBSource = 'json' | 'csv' | 'unknown';

export interface TwoBIssue {
  severity: 'error' | 'warning';
  message: string;
  ref?: string;
}

/** A document row as the statement reports it, before it becomes a dataset entry. */
export interface TwoBDraft {
  section: string;
  docType: string;
  supplierGstin: string;
  supplierName: string;
  invoiceNumber: string;
  date: ISODate;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  total: number;
  reverseCharge: boolean;
  amended: boolean;
  /** Only when the statement itself says so; absent means the file carried no flag. */
  itcAvailable?: boolean;
  placeOfSupply?: string;
  rate?: number;
}

export interface TwoBSectionTotal {
  key: string;
  label: string;
  count: number;
  taxable: number;
  tax: number;
}

export interface TwoBParseResult {
  ok: boolean;
  source: TwoBSource;
  /** The recipient GSTIN the statement was generated for, when the file says so. */
  recipientGstin: string;
  /** Return period as the portal words it — `112026` for November 2026. */
  period: string;
  periodLabel: string;
  filingDate: string;
  drafts: TwoBDraft[];
  sections: TwoBSectionTotal[];
  totals: {
    count: number;
    taxable: number;
    igst: number;
    cgst: number;
    sgst: number;
    cess: number;
    tax: number;
    itcAvailable: number;
    itcBlocked: number;
  };
  issues: TwoBIssue[];
  skipped: number;
}

/**
 * Portal table keys to the statement section they belong to. The labels are the ones the
 * 2B "All tables" dropdown uses, so a preview line reads like the file it came from.
 */
const SECTION_LABEL: Record<string, string> = {
  B2B: 'B2B — inward supplies from registered persons',
  B2BA: 'B2BA — amendments to B2B invoices',
  B2CL: 'B2CL — bills of entry, inter-unit supplies',
  B2NEG: 'B2NEG — debit and credit notes',
  CDNR: 'CDNR — debit and credit notes',
  CDNRA: 'CDNRA — amendments to debit and credit notes',
  DNR: 'DNR — debit notes',
  ISD: 'ISD — credit distributed by an input service distributor',
  ISDA: 'ISDA — amendments to ISD credit',
  IMPG: 'IMPG — import of goods against a bill of entry',
  IMPGSEZ: 'IMPGSEZ — import of goods from a SEZ',
  IMPS: 'IMPS — import of services (reverse charge)',
  ISRW: 'ISRW — inward supplies on which tax is payable by the recipient',
  NI: 'NI — nil-rated, exempted and non-GST inward supplies',
  OTH: 'OTH — other documents',
  RE: 'RE — invoices from a supplier who filed for an earlier period',
  ECO: 'ECO — documents reported by an E-commerce operator',
  ECOA: 'ECOA — amendments to ECO documents',
  SUPECOM: 'SUPECOM — supplies notified under section 9(5)',
  DEL: 'DEL — deleted documents',
};

/** Sections whose tax is self-assessed, so no supplier GSTIN has to be found in the books. */
const SELF_ASSESSED = new Set(['IMPG', 'IMPGSEZ', 'IMPS', 'ISRW', 'B2CL', 'ECO', 'ECOA', 'SUPECOM']);
const BOE_SECTIONS = new Set(['IMPG', 'IMPGSEZ', 'IMPS', 'ISRW', 'B2CL']);
const NOTE_SECTIONS = new Set(['CDNR', 'CDNRA', 'B2NEG', 'DNR']);

export function sectionLabel(key: string): string {
  return SECTION_LABEL[key] ?? `${key} — as reported in the statement`;
}

export function isSelfAssessed(section: string): boolean {
  return SELF_ASSESSED.has(section.toUpperCase());
}

export function docTypeFor(section: string, reverseCharge = false): string {
  const key = section.toUpperCase();
  if (BOE_SECTIONS.has(key)) return 'bill_of_entry';
  if (key === 'ECO' || key === 'ECOA' || key === 'SUPECOM') return 'eco_document';
  if (NOTE_SECTIONS.has(key)) return 'note';
  if (key === 'ISD' || key === 'ISDA') return 'isd';
  if (key === 'NI') return 'nil';
  return reverseCharge ? 'rcm_invoice' : 'invoice';
}

/** B2BA / CDNRA / ISDA / ECOA, or any row that carries its own `amdnf` block. */
export function isAmendedSection(section: string): boolean {
  return /A$/.test(section.toUpperCase().replace(/[^A-Z]/g, ''));
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const MONTH_ABBR: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/**
 * The return period in the two forms a 2B file uses: the portal's own `112026` (MMYYYY),
 * and the year-first `202611` / `2026-11` a GSP payload or a re-saved CSV carries. The
 * six-digit reading runs month-first because that is what GSTN writes; a six-digit string
 * whose first pair cannot be a month is re-read year-first rather than rejected.
 */
function periodParts(period: string): { year: number; month: number } | null {
  const dashed = /^(\d{4})[-/](\d{1,2})$/.exec(period.trim());
  if (dashed) {
    const year = Number(dashed[1]);
    const month = Number(dashed[2]);
    if (month >= 1 && month <= 12) return { year, month };
  }
  const digits = period.replace(/\D/g, '');
  const readings: Array<[number, number]> =
    digits.length === 6
      ? [
          [Number(digits.slice(0, 2)), Number(digits.slice(2))],
          [Number(digits.slice(4, 6)), Number(digits.slice(0, 4))],
        ]
      : digits.length === 8
        ? [
            [Number(digits.slice(4, 6)), Number(digits.slice(0, 4))],
            [Number(digits.slice(0, 2)), Number(digits.slice(2))],
          ]
        : [];
  for (const [month, year] of readings) {
    if (year >= 1900 && month >= 1 && month <= 12) return { year, month };
  }
  return null;
}

/** `112026` → "November 2026". Anything unreadable is returned trimmed, not blanked. */
export function periodLabel(period: string): string {
  const parts = periodParts(period);
  return parts ? `${MONTHS[parts.month - 1]} ${parts.year}` : period.trim();
}

/** The first and last day a return period covers, used to scope a re-import. */
export function periodBounds(period: string): { from: ISODate; to: ISODate } | null {
  const parts = periodParts(period);
  if (!parts) return null;
  const { year, month } = parts;
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from, to: `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}` };
}

/**
 * Dates arrive as `2021-04-01` in current files and as `01-04-2021`, `01/04/2021` or
 * `01-Apr-2021` in older exports and in re-saved CSV. Nothing else in the app has to
 * guess, so an unparseable date is reported rather than defaulted.
 */
export function parse2bDate(raw: unknown): ISODate | null {
  if (raw === null || raw === undefined) return null;
  const value = String(raw).trim();
  if (!value) return null;

  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(value);
  if (iso) {
    const [, y, m, d] = iso;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` as ISODate;
  }

  const numeric = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/.exec(value);
  if (numeric) {
    let [, d, m, y] = numeric;
    if (y.length === 2) y = `20${y}`;
    if (Number(d) > 12 && Number(m) <= 12) {
      // Day-first is the portal convention; a month-first column is still readable.
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` as ISODate;
    }
    if (Number(m) > 12 && Number(d) <= 12) {
      return `${y}-${d.padStart(2, '0')}-${m.padStart(2, '0')}` as ISODate;
    }
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` as ISODate;
  }

  const textual = /^(\d{1,2})[-\s]([A-Za-z]{3,})[-\s](\d{2}|\d{4})$/.exec(value);
  if (textual) {
    const [, d, mon, yy] = textual;
    const month = MONTH_ABBR[mon.slice(0, 3).toLowerCase()];
    if (!month) return null;
    const year = yy.length === 2 ? `20${yy}` : yy;
    return `${year}-${String(month).padStart(2, '0')}-${d.padStart(2, '0')}` as ISODate;
  }

  return null;
}

/** Amounts arrive with thousands separators, a currency symbol or as quoted strings. */
export function parse2bAmount(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (raw === null || raw === undefined) return 0;
  const cleaned = String(raw).replace(/[^0-9.-]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '.') return 0;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : 0;
}

function pick(row: Record<string, unknown>, keys: string[]): unknown {
  const fold = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, '');
  const lower = new Map(Object.keys(row).map((key) => [fold(key), key]));
  for (const wanted of keys) {
    const actual = lower.get(fold(wanted));
    if (actual !== undefined && row[actual] !== '' && row[actual] !== null && row[actual] !== undefined) {
      return row[actual];
    }
  }
  return undefined;
}

function flag(raw: unknown, truthy = ['y', 'yes', 'true', '1']): boolean | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  return truthy.includes(String(raw).trim().toLowerCase());
}

/** Line-level tax summed up, for the rows that carry `itms` but no document totals. */
function lineTotals(doc: Record<string, unknown>) {
  const empty = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const items = Array.isArray(doc.itms) ? doc.itms : Array.isArray(doc.items) ? doc.items : null;
  if (!items) return empty;
  const totals = { ...empty };
  for (const item of items) {
    const det =
      item && typeof item === 'object' && item.itm_det && typeof item.itm_det === 'object'
        ? (item.itm_det as Record<string, unknown>)
        : (item as Record<string, unknown>);
    if (!det || typeof det !== 'object') continue;
    totals.taxable += parse2bAmount(det.txval ?? det.taxable);
    totals.igst += parse2bAmount(det.iamt ?? det.igst);
    totals.cgst += parse2bAmount(det.camt ?? det.cgst);
    totals.sgst += parse2bAmount(det.samt ?? det.sgst);
    totals.cess += parse2bAmount(det.csamt ?? det.cess);
  }
  return totals;
}

function draftFrom(
  section: string,
  parent: Record<string, unknown>,
  doc: Record<string, unknown>,
): { draft?: TwoBDraft; issue?: TwoBIssue } {
  const merged = { ...parent, ...doc };
  const gstinRaw = pick(merged, ['gstin', 'ctin', 'supgstin', 'suppliergstin', 'gtst', 'strn']);
  const supplierGstin = String(gstinRaw ?? '').trim().toUpperCase();
  const numberRaw = pick(merged, [
    'inum',
    'invnum',
    'invoicenumber',
    'docnum',
    'documentnumber',
    'ntnum',
    'boenumber',
    'bonum',
    'num',
  ]);
  const invoiceNumber = String(numberRaw ?? '').trim();
  const date = parse2bDate(pick(merged, ['dt', 'idt', 'date', 'invoicedate', 'docdate', 'ntdt', 'fdate']));
  const ref = invoiceNumber || supplierGstin || date || 'row';

  if (!invoiceNumber) return { issue: { severity: 'warning', message: `Row "${ref}" has no document number — skipped.`, ref } };
  if (!date) {
    return {
      issue: {
        severity: 'warning',
        message: `Document ${invoiceNumber} has no readable date (${String(pick(merged, ['dt', 'idt', 'date']) ?? 'blank')}) — skipped.`,
        ref: invoiceNumber,
      },
    };
  }

  const lines = lineTotals(doc);
  const taxable = round2(parse2bAmount(pick(merged, ['txval', 'taxablevalue', 'taxable'])) || lines.taxable);
  const igst = round2(parse2bAmount(pick(merged, ['iamt', 'igst', 'integratedtax'])) || lines.igst);
  const cgst = round2(parse2bAmount(pick(merged, ['camt', 'cgst', 'centraltax'])) || lines.cgst);
  const sgst = round2(parse2bAmount(pick(merged, ['samt', 'sgst', 'statetax'])) || lines.sgst);
  const cess = round2(parse2bAmount(pick(merged, ['csamt', 'cess', 'cessnonadvalorem'])) || lines.cess);

  if (taxable === 0 && igst + cgst + sgst + cess === 0) {
    return {
      issue: {
        severity: 'warning',
        message: `Document ${invoiceNumber} carries no value and no tax — skipped.`,
        ref: invoiceNumber,
      },
    };
  }

  const rchrg = pick(merged, ['rchrg', 'reversecharge', 'rcm']);
  const supplyType = String(pick(merged, ['smsttyp', 'invttyp', 'docType']) ?? '').toUpperCase();
  const reverseCharge = Boolean(flag(rchrg)) || supplyType === 'RE' || supplyType === 'B2B-RCM';
  const amended = Boolean(doc.amdnf) || isAmendedSection(section);
  const nameRaw = pick(merged, ['suprdn', 'supnam', 'trdn', 'suppliername', 'supname', 'tradelegalname']);
  const fallbackName = isSelfAssessed(section) ? 'Customs / self-assessed' : '';
  const supplierName = String(nameRaw ?? fallbackName).trim() || supplierGstin || 'Unnamed supplier';
  const total = parse2bAmount(pick(merged, ['val', 'invval', 'invoicevalue', 'documentvalue']));

  const draft: TwoBDraft = {
    section: section.toUpperCase(),
    docType: docTypeFor(section, reverseCharge),
    supplierGstin,
    supplierName,
    invoiceNumber,
    date,
    taxable,
    cgst,
    sgst,
    igst,
    cess,
    total: round2(total || taxable + igst + cgst + sgst + cess),
    reverseCharge,
    amended,
    placeOfSupply: String(pick(merged, ['pos', 'placeofsupply']) ?? '').trim() || undefined,
    rate: (() => {
      const rt = pick(merged, ['rt', 'rate']);
      const value = parse2bAmount(rt);
      return value > 0 && value <= 250 ? round2(value) : undefined;
    })(),
  };
  const itc = flag(pick(merged, ['itcavl', 'itcavailable', 'availitc']), ['y', 'yes', 'true', '1']);
  if (itc !== undefined) draft.itcAvailable = itc;
  return { draft };
}

/** Is this object a document row, or a supplier group that has documents under it? */
function documentsIn(entry: unknown): Record<string, unknown>[] {
  if (!entry || typeof entry !== 'object') return [];
  const row = entry as Record<string, unknown>;
  const nested = Array.isArray(row.inv)
    ? row.inv
    : Array.isArray(row.invoiceDetails)
      ? row.invoiceDetails
      : Array.isArray(row.docs)
        ? row.docs
        : null;
  if (nested) {
    const parent = { ...row };
    delete (parent as Record<string, unknown>).inv;
    delete (parent as Record<string, unknown>).invoiceDetails;
    delete (parent as Record<string, unknown>).docs;
    return nested
      .filter((doc) => doc && typeof doc === 'object')
      .map((doc) => ({ __parent: parent, ...(doc as Record<string, unknown>) }));
  }
  return [row];
}

function collectSections(root: unknown): Array<[string, unknown[]]> {
  if (!root || typeof root !== 'object') return [];
  const out: Array<[string, unknown[]]> = [];
  Object.entries(root as Record<string, unknown>).forEach(([key, value]) => {
    if (!Array.isArray(value)) return;
    const looksLikeADocument = value.some(
      (entry) =>
        entry !== null &&
        typeof entry === 'object' &&
        (('inv' in (entry as object)) ||
          pick(entry as Record<string, unknown>, ['inum', 'docnum', 'dt', 'idt', 'txval']) !== undefined),
    );
    if (value.length && looksLikeADocument) out.push([key, value]);
  });
  return out;
}

function unwrapRoot(parsed: unknown): { root: Record<string, unknown> | null; issues: TwoBIssue[] } {
  const issues: TwoBIssue[] = [];
  if (!parsed || typeof parsed !== 'object') return { root: null, issues };
  let node = parsed as Record<string, unknown>;
  // GSP payloads wrap the statement in data/data; the portal file does not.
  for (const hop of ['data', 'result', 'response']) {
    const inner = node[hop];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      const candidate = inner as Record<string, unknown>;
      if (candidate.data && typeof candidate.data === 'object') {
        node = candidate.data as Record<string, unknown>;
        break;
      }
      node = candidate;
      break;
    }
  }
  const invoiceDetails =
    node.invoiceDetails && typeof node.invoiceDetails === 'object' && !Array.isArray(node.invoiceDetails)
      ? (node.invoiceDetails as Record<string, unknown>)
      : null;
  const root = invoiceDetails ? { ...node, ...invoiceDetails } : node;
  if (!collectSections(root).length) issues.push({ severity: 'error', message: 'No document tables found in this JSON.' });
  return { root, issues };
}

function emptyTotals() {
  return { count: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, tax: 0, itcAvailable: 0, itcBlocked: 0 };
}

function summarise(drafts: TwoBDraft[], issues: TwoBIssue[], skipped: number, meta: Partial<TwoBParseResult>): TwoBParseResult {
  const bySection = new Map<string, TwoBSectionTotal>();
  const totals = emptyTotals();
  drafts.forEach((draft) => {
    const tax = round2(draft.igst + draft.cgst + draft.sgst + draft.cess);
    const bucket = bySection.get(draft.section) ?? {
      key: draft.section,
      label: sectionLabel(draft.section),
      count: 0,
      taxable: 0,
      tax: 0,
    };
    bucket.count += 1;
    bucket.taxable = round2(bucket.taxable + draft.taxable);
    bucket.tax = round2(bucket.tax + tax);
    bySection.set(draft.section, bucket);
    totals.count += 1;
    totals.taxable = round2(totals.taxable + draft.taxable);
    totals.igst = round2(totals.igst + draft.igst);
    totals.cgst = round2(totals.cgst + draft.cgst);
    totals.sgst = round2(totals.sgst + draft.sgst);
    totals.cess = round2(totals.cess + draft.cess);
    totals.tax = round2(totals.tax + tax);
    if (draft.itcAvailable === false) totals.itcBlocked = round2(totals.itcBlocked + tax);
    else totals.itcAvailable = round2(totals.itcAvailable + tax);
  });

  return {
    ok: drafts.length > 0,
    source: meta.source ?? 'unknown',
    recipientGstin: meta.recipientGstin ?? '',
    period: meta.period ?? '',
    periodLabel: meta.periodLabel ?? '',
    filingDate: meta.filingDate ?? '',
    drafts,
    sections: Array.from(bySection.values()).sort((a, b) => b.tax - a.tax || a.key.localeCompare(b.key)),
    totals,
    issues,
    skipped,
  };
}

/** The same document reported twice in one file keeps the later row, as the portal does. */
function dedupe(drafts: TwoBDraft[], issues: TwoBIssue[]): TwoBDraft[] {
  const byKey = new Map<string, TwoBDraft>();
  drafts.forEach((draft) => {
    const key = `${draft.section}|${draft.supplierGstin.toUpperCase()}|${normaliseDocNumber(draft.invoiceNumber)}|${draft.date}`;
    const held = byKey.get(key);
    if (held) issues.push({ severity: 'warning', message: `${draft.invoiceNumber} appears twice in ${draft.section} — kept the later row.`, ref: draft.invoiceNumber });
    byKey.set(key, draft);
  });
  return Array.from(byKey.values());
}

export function parseGstr2bJson(text: string): TwoBParseResult {
  const issues: TwoBIssue[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return summarise([], [{ severity: 'error', message: 'This is not readable JSON — download the statement file again from the portal.' }], 0, { source: 'json' });
  }
  const { root, issues: shapeIssues } = unwrapRoot(parsed);
  issues.push(...shapeIssues);
  if (!root) return summarise([], issues, 0, { source: 'json' });

  const recipientGstin = String(pick(root, ['gstin', 'recipientgstin', 'gtstin']) ?? '').trim().toUpperCase();
  const periodRaw = String(pick(root, ['rtnprd', 'retper', 'txnpd', 'period', 'rtnpr']) ?? '').trim();
  const filingDateRaw = pick(root, ['filingDate', 'filedtime', 'generationdate']);
  const filingDate = String(filingDateRaw ?? '').trim();
  if (!periodRaw) issues.push({ severity: 'warning', message: 'The file does not name a return period — the import will be scoped by document dates instead.' });
  if (!recipientGstin) issues.push({ severity: 'warning', message: 'The file does not name the recipient GSTIN.' });

  const drafts: TwoBDraft[] = [];
  let skipped = 0;
  collectSections(root).forEach(([section, rows]) => {
    rows.forEach((entry) => {
      documentsIn(entry).forEach((doc) => {
        const parent = (doc.__parent ?? {}) as Record<string, unknown>;
        const rest = { ...doc };
        delete rest.__parent;
        const { draft, issue } = draftFrom(section, parent, rest);
        if (issue) {
          issues.push(issue);
          skipped += 1;
        }
        if (draft) drafts.push(draft);
      });
    });
  });

  const unique = dedupe(drafts, issues);
  skipped += drafts.length - unique.length;
  return summarise(unique, issues, skipped, {
    source: 'json',
    recipientGstin,
    period: periodRaw,
    periodLabel: periodRaw ? periodLabel(periodRaw) : '',
    filingDate,
  });
}

const CSV_ALIASES: Record<string, string[]> = {
  gstin: ['gstin', 'gstinofsupplier', 'suppliergstin', 'ctin', 'strinofsupplier'],
  name: ['suppliername', 'tradename', 'suprdn', 'legalname', 'name'],
  number: ['invoicenumber', 'inum', 'documentnumber', 'docnum', 'notenum', 'billofentryno', 'referencenumber', 'number'],
  date: ['invoicedate', 'dt', 'date', 'documentdate', 'datedocument'],
  value: ['invoicevalue', 'val', 'documentvalue', 'totalvalue'],
  taxable: ['taxablevalue', 'txval', 'taxable'],
  igst: ['integratedtax', 'iamt', 'igst'],
  cgst: ['centraltax', 'camt', 'cgst'],
  sgst: ['statetax', 'samt', 'sgst', 'stateuttax'],
  cess: ['cessandstatecess', 'cess', 'csamt'],
  section: ['table', 'section', 'documenttype', 'doctype'],
  rcm: ['reversecharge', 'rchrg', 'rcm'],
  itc: ['itcavailable', 'itcavl', 'creditavailable'],
  pos: ['placeofsupply', 'pos'],
};

function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (char === '\n') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r') cell += char;
  }
  row.push(cell.trim());
  rows.push(row);
  return rows.filter((entry) => entry.some((value) => value !== ''));
}

function headerIndex(header: string[]): Record<string, number> {
  const map: Record<string, number> = {};
  header.forEach((title, index) => {
    const key = title.toLowerCase().replace(/[^a-z0-9]/g, '');
    Object.entries(CSV_ALIASES).some(([field, aliases]) => {
      if (aliases.includes(key)) {
        if (map[field] === undefined) map[field] = index;
        return true;
      }
      return false;
    });
  });
  return map;
}

export function parseGstr2bCsv(text: string): TwoBParseResult {
  const rows = splitCsv(text);
  if (rows.length < 2) {
    return summarise([], [{ severity: 'error', message: 'The CSV has a header but no document rows.' }], 0, { source: 'csv' });
  }
  const index = headerIndex(rows[0]);
  if (index.number === undefined || index.taxable === undefined) {
    return summarise(
      [],
      [{ severity: 'error', message: 'The CSV needs at least a document number and a taxable value column — the portal 2B export has both.' }],
      0,
      { source: 'csv' },
    );
  }
  const cell = (row: string[], field: string) => (index[field] === undefined ? undefined : row[index[field]]);
  const drafts: TwoBDraft[] = [];
  const issues: TwoBIssue[] = [];
  let skipped = 0;
  rows.slice(1).forEach((row, offset) => {
    const sectionRaw = String(cell(row, 'section') ?? 'B2B').trim().toUpperCase().replace(/[^A-Z]/g, '');
    const section = sectionRaw && SECTION_LABEL[sectionRaw] ? sectionRaw : 'B2B';
    const merged: Record<string, unknown> = {
      gstin: cell(row, 'gstin'),
      suprdn: cell(row, 'name'),
      inum: cell(row, 'number'),
      dt: cell(row, 'date'),
      val: cell(row, 'value'),
      txval: cell(row, 'taxable'),
      iamt: cell(row, 'igst'),
      camt: cell(row, 'cgst'),
      samt: cell(row, 'sgst'),
      csamt: cell(row, 'cess'),
      rchrg: cell(row, 'rcm'),
      itcavl: cell(row, 'itc'),
      pos: cell(row, 'pos'),
    };
    const { draft, issue } = draftFrom(section, {}, merged);
    if (issue) {
      issues.push({ ...issue, ref: `${issue.ref ?? 'row'} (csv line ${offset + 2})` });
      skipped += 1;
    }
    if (draft) drafts.push(draft);
  });
  const unique = dedupe(drafts, issues);
  skipped += drafts.length - unique.length;
  if (!unique.length && !issues.some((issue) => issue.severity === 'error')) {
    issues.push({ severity: 'error', message: 'No usable rows were found in the CSV.' });
  }
  return summarise(unique, issues, skipped, { source: 'csv' });
}

export function parseGstr2b(text: string): TwoBParseResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return summarise([], [{ severity: 'error', message: 'Nothing was pasted or selected — pick the file the portal downloaded.' }], 0, {});
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return parseGstr2bJson(trimmed);
  return parseGstr2bCsv(trimmed);
}

export interface TwoBImportPlan {
  /** The whole next `dataset.gstr2b`: rows outside the imported period plus the new ones. */
  entries: Gstr2bEntry[];
  added: number;
  replaced: number;
  carried: number;
}

/**
 * One period at a time. Rows dated inside the imported month are dropped and rewritten —
 * that is what a re-import after a supplier files late has to mean — and every other
 * month stays exactly as it was.
 */
export function planGstr2bImport(
  result: TwoBParseResult,
  existing: Gstr2bEntry[],
  options: { sourceFile: string; now?: ISODateTime } = { sourceFile: 'gstr2b.json' },
): TwoBImportPlan {
  const bounds = result.period
    ? periodBounds(result.period)
    : result.drafts.length
      ? // No period named in the file: the statement still covers whole calendar months,
        // so the scope is the month of the earliest document through the month of the
        // latest. Scoping to the exact days instead would leave a November row dated the
        // 1st sitting next to the re-imported row dated the 28th, and a re-import is
        // supposed to replace a month, not a slice of one.
        (() => {
          const dates = result.drafts.map((draft) => draft.date).sort();
          const start = periodBounds(`${dates[0].slice(0, 7)}`);
          const end = periodBounds(`${dates[dates.length - 1].slice(0, 7)}`);
          return start && end ? { from: start.from, to: end.to } : null;
        })()
      : null;
  const inScope = (date: ISODate) => Boolean(bounds && date >= bounds.from && date <= bounds.to);
  const carried = existing.filter((entry) => !inScope(entry.date)).length;
  const now = options.now ?? new Date().toISOString();
  const fresh: Gstr2bEntry[] = result.drafts.map((draft, index) => ({
    id: `2b-${draft.section}-${draft.supplierGstin || 'x'}-${normaliseDocNumber(draft.invoiceNumber)}-${index}`,
    supplierName: draft.supplierName,
    supplierGstin: draft.supplierGstin,
    invoiceNumber: draft.invoiceNumber,
    date: draft.date,
    taxable: draft.taxable,
    cgst: draft.cgst,
    sgst: draft.sgst,
    igst: draft.igst,
    matched: false,
    cess: draft.cess,
    section: draft.section,
    docType: draft.docType,
    reverseCharge: draft.reverseCharge || undefined,
    amended: draft.amended || undefined,
    itcAvailable: draft.itcAvailable,
    period: result.period || undefined,
    importedFrom: options.sourceFile,
    importedAt: now,
  }));
  return {
    entries: [...existing.filter((entry) => !inScope(entry.date)), ...fresh],
    added: fresh.length,
    replaced: existing.length - carried,
    carried,
  };
}

/** One line for the toast and the audit trail: what the file was and what it brought. */
export function gstr2bImportSummary(result: TwoBParseResult, plan: TwoBImportPlan): string {
  const tables = result.sections
    .slice(0, 3)
    .map((bucket) => `${bucket.key} ${bucket.count}`)
    .join(', ');
  return `${result.periodLabel || 'the statement'} · ${plan.added} documents (${tables || 'no tables'}) · ${formatINR(result.totals.tax)} tax · ${plan.replaced} earlier rows for the period replaced`;
}

/**
 * Does the statement belong to this company? A GSTIN mismatch is not fatal — the file is
 * the taxpayer's own download — but importing another company's 2B into these books would
 * quietly move credit that is not theirs, so the screen asks first.
 */
export function gstr2bGstinNotice(result: TwoBParseResult, companyGstin: string): string {
  if (!result.recipientGstin || !companyGstin) return '';
  return result.recipientGstin.toUpperCase() === companyGstin.toUpperCase()
    ? ''
    : `This statement was generated for ${result.recipientGstin}, not ${companyGstin.toUpperCase()}. Importing it would claim credit on someone else's purchases.`;
}
