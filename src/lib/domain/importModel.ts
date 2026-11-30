// Migration import contract (blueprint ch10–ch12, F-11): every legacy format —
// BUSY .DAT, Tally XML, and a CSV of the same shape — is parsed into ONE normalised
// draft here, and only this file knows about that shape. The parsers stay pure (no
// database, no recomputation), the service maps the draft onto the firm schema and
// re-runs it through the real GST/postings engine, and the preview screen reports the
// difference in rupees. Keeping the vocabulary in one place is what lets a BUSY firm
// and a Tally firm land in the same 13 account groups.
import type { ISODate, LedgerGroup, RegistrationType, Taxability, VoucherType } from './types';

export type ImportSource = 'busy' | 'tally';

export interface ImportIssue {
  severity: 'error' | 'warning';
  /** Human location: a line number, an element path, or a document number. */
  where: string;
  message: string;
}

export interface ImportCompany {
  name: string;
  gstin?: string;
  pan?: string;
  stateCode?: string;
  address?: string;
  email?: string;
  phone?: string;
  booksBeginFrom?: ISODate;
  financialYear?: string;
}

export interface ImportLedger {
  name: string;
  alias?: string;
  /** Already translated to Nexora's 13 groups. */
  group: LedgerGroup;
  /** What the source file called it, kept for the mapping report. */
  sourceGroup: string;
  openingBalance: number;
  openingIsCredit: boolean;
  gstin?: string;
  stateCode?: string;
  registrationType?: RegistrationType;
}

export interface ImportItem {
  name: string;
  alias?: string;
  unit?: string;
  hsn?: string;
  gstRate: number;
  cessRate: number;
  taxability: Taxability;
  openingQty: number;
  openingRate: number;
}

export interface ImportUnit {
  name: string;
  /** GST UQC code the portal expects (NOS, KGS, …). */
  uqc?: string;
}

export interface ImportLine {
  /** Inventory mode: an item name from the file. */
  item?: string;
  /** Accounting mode: a ledger name from the file. */
  ledger?: string;
  description?: string;
  quantity?: number;
  rate?: number;
  taxable: number;
  gstRate?: number;
  cessRate?: number;
  taxability?: Taxability;
  /** Journal / contra only: which side the legacy file carried. Debit is the default. */
  isCredit?: boolean;
}

export interface ImportVoucher {
  type: VoucherType;
  /** The legacy document number, kept verbatim as the reference. */
  number?: string;
  date: ISODate;
  /** Party / contra ledger name. */
  party?: string;
  partyGstin?: string;
  /** Bank or cash ledger for receipt / payment / contra. */
  cashBank?: string;
  placeOfSupplyCode?: string;
  refNumber?: string;
  narration?: string;
  lines: ImportLine[];
  /** Tax as the legacy file printed it — the variance report's baseline (§11.3). */
  sourceTax?: { cgst: number; sgst: number; igst: number; cess: number };
  sourceTotal?: number;
  /** Where the row came from, so a rejected line can be pointed at. */
  where: string;
}

export interface ImportDraft {
  source: ImportSource;
  company: ImportCompany;
  ledgers: ImportLedger[];
  items: ImportItem[];
  units: ImportUnit[];
  vouchers: ImportVoucher[];
  issues: ImportIssue[];
  /** Format-specific counters (sections seen, rows skipped) for the preview header. */
  stats: { rows: number; skipped: number; delimiter?: string };
}

export function emptyDraft(source: ImportSource): ImportDraft {
  return {
    source,
    company: { name: '' },
    ledgers: [],
    items: [],
    units: [],
    vouchers: [],
    issues: [],
    stats: { rows: 0, skipped: 0 },
  };
}

export function addIssue(draft: ImportDraft, severity: ImportIssue['severity'], where: string, message: string): void {
  draft.issues.push({ severity, where, message });
}

export function blockingIssues(draft: ImportDraft): ImportIssue[] {
  return draft.issues.filter((issue) => issue.severity === 'error');
}

/** Both products prepend a UTF-8 BOM when the user re-saves the export through Excel. */
const BOM = String.fromCharCode(0xfeff);
export function stripBom(content: string): string {
  return content.startsWith(BOM) ? content.slice(1) : content;
}

/** One drop box, two formats: an XML envelope is Tally, anything sectioned or delimited
 *  is the BUSY .DAT shape. A file that is neither still lands on BUSY and fails loudly. */
export function detectImportSource(content: string): ImportSource {
  return stripBom(content).trimStart().startsWith('<') ? 'tally' : 'busy';
}

// ---------------------------------------------------------------------------
// Shared coercion helpers — deliberately forgiving on input, loud on output.
// ---------------------------------------------------------------------------

/** "₹47,790.00", "(1,200)", "4.500,00-cr" → number. Null when unreadable. */
export function parseMoney(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  let text = String(raw ?? '').trim();
  if (!text || /^[-–—]+$/.test(text) || /^(nil|na|n\/a|none)$/i.test(text)) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (/(cr\.?|credit)$/i.test(text)) {
    negative = true;
    text = text.replace(/(cr\.?|credit)$/i, '');
  } else if (/(dr\.?|debit)$/i.test(text)) {
    text = text.replace(/(dr\.?|debit)$/i, '');
  }
  // "4.500,00" is European (dot thousands, comma decimal) and must be rewritten before
  // the thousands separators are stripped, or it reads as 4.5.
  if (/,/.test(text) && /\./.test(text) && text.lastIndexOf(',') > text.lastIndexOf('.')) {
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (/,/.test(text) && /,\d{1,2}$/.test(text) && !/\.\d/.test(text)) {
    text = text.replace(/,(?=\d{1,2}$)/, '.');
  }
  text = text.replace(/[₹$:\s]/g, '').replace(/,(?=\d{3}\b)/g, '').replace(/,/g, '');
  if (/[-−–]/.test(text) && !/^[-−–]?\d/.test(text)) return null;
  // Tally writes a debit as a negative and BUSY writes a credit leg as "-1,200.00", so a leading
  // minus carries the side. It has to be read before the sign characters are stripped, or every
  // signed opening and journal leg silently arrives positive.
  const leadingMinus = /^[-−–]/.test(text);
  const trailingMinus = /-$/.test(text);
  text = text.replace(/[-−–]/g, '');
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  return negative || leadingMinus || trailingMinus ? -value : value;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function expandYear(year: number): number {
  return year < 100 ? 2000 + year : year;
}

function validDate(year: number, month: number, day: number): ISODate | null {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** DD-MM-YYYY, DD/MM/YYYY, DD-Mon-YYYY, YYYYMMDD, YYYY-MM-DD and Tally's
 *  YYYYMMDDTHHMMSS are all accepted; anything else is null so the caller can report it. */
export function parseDateLoose(raw: string | null | undefined): ISODate | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (/^\d{8}([T\s]\d{6}(\.\d+)?)?$/.test(text)) {
    const digits = text.replace(/\D/g, '').slice(0, 8);
    return validDate(Number(digits.slice(0, 4)), Number(digits.slice(4, 6)), Number(digits.slice(6, 8)));
  }
  const parts = text.split(/[-/.]/).map((part) => part.trim());
  if (parts.length === 3) {
    const monthIndex = MONTHS.findIndex((month) => parts[1].toLowerCase().startsWith(month));
    if (monthIndex >= 0) return validDate(expandYear(Number(parts[2])), monthIndex + 1, Number(parts[0]));
    const [first, second, third] = parts.map(Number);
    if (!Number.isNaN(first) && !Number.isNaN(second) && !Number.isNaN(third)) {
      if (String(parts[0]).length === 4) return validDate(first, second, third); // ISO
      if (String(parts[2]).length === 4 || parts[2].length <= 2) return validDate(expandYear(third), second, first); // DMY
    }
  }
  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) {
    return validDate(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
  }
  return null;
}

// ---------------------------------------------------------------------------
// Vocabulary translation — the two products' group names onto our 13 groups.
// ---------------------------------------------------------------------------

/** Exact source-group names we recognise, keyed alphanumeric-only (see mapLedgerGroup). */
const GROUP_BY_NAME: Record<string, LedgerGroup> = {
  sundrydebtors: 'debtor',
  salesledgerssundrydebtors: 'debtor',
  partiesdebtors: 'debtor',
  customers: 'debtor',
  debtors: 'debtor',
  accountreceivable: 'debtor',
  sunndrycreditors: 'creditor', // BUSY's own typo, seen in real exports
  sundrycreditors: 'creditor',
  purchaseledgerssundrycreditors: 'creditor',
  partiescreditors: 'creditor',
  suppliers: 'creditor',
  creditors: 'creditor',
  accountpayable: 'creditor',
  salesaccounts: 'sales',
  sales: 'sales',
  salesother: 'sales',
  servicesoutput: 'sales',
  purchaseaccounts: 'purchase',
  purchases: 'purchase',
  purchaseother: 'purchase',
  servicesinput: 'purchase',
  cashinhand: 'cash',
  cash: 'cash',
  bankaccounts: 'bank',
  bank: 'bank',
  bankod: 'bank',
  dutiestaxes: 'gst',
  gst: 'gst',
  outputcgst: 'gst',
  indirectexpenses: 'expense',
  directexpenses: 'expense',
  expenses: 'expense',
  tradingaccount: 'expense',
  manufacturedexpenses: 'expense',
  miscellaneous: 'expense',
  indirectincomes: 'income',
  directincomes: 'income',
  income: 'income',
  otherincome: 'income',
  fixedassets: 'asset',
  noncurrentassets: 'asset',
  currentassets: 'asset',
  investments: 'asset',
  loansadvances: 'asset',
  deposits: 'asset',
  fixedliabilities: 'liability',
  currentliabilities: 'liability',
  noncurrentliabilities: 'liability',
  loansborrowings: 'liability',
  securitydeposits: 'liability',
  provisions: 'liability',
  reserves: 'liability',
  bridgeloan: 'liability',
  capitalaccount: 'capital',
  capital: 'capital',
  partnersfund: 'capital',
  proprietorsfund: 'capital',
  stockinhand: 'stock',
  stock: 'stock',
};

/** Keyword fallbacks, checked in order, for group names we have never seen. */
const GROUP_BY_KEYWORD: { words: string[]; group: LedgerGroup }[] = [
  { words: ['debtor', 'receivable', 'customer'], group: 'debtor' },
  { words: ['creditor', 'payable', 'supplier', 'vendor'], group: 'creditor' },
  { words: ['sales', 'output', 'turnover'], group: 'sales' },
  { words: ['purchase', 'buying'], group: 'purchase' },
  { words: ['cash'], group: 'cash' },
  { words: ['bank'], group: 'bank' },
  { words: ['gst', 'tax', 'cess', 'duties'], group: 'gst' },
  { words: ['capital', 'proprietor', 'partner'], group: 'capital' },
  { words: ['stock', 'inventory'], group: 'stock' },
  { words: ['income', 'interest received', 'commission'], group: 'income' },
  { words: ['expense', 'expenditure', 'salary', 'rent', 'printing'], group: 'expense' },
  { words: ['asset', 'machine', 'furniture', 'comput'], group: 'asset' },
  { words: ['liabilit', 'loan', 'borrow', 'provision', 'deposit'], group: 'liability' },
];

/** "Duties & Taxes" → "duties taxes" → "dutiestaxes": punctuation and case never
 *  carry meaning in a group name, and real exports vary. */
function normaliseToken(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The key form every vocabulary table below uses: lower-case, alphanumeric only. */
function squash(value: string): string {
  return normaliseToken(value).replace(/ /g, '');
}

/** Map a legacy group name to one of our 13 groups. `fallback` is what the caller
 *  suggests when nothing matches (a party is usually a debtor, a tax is gst). */
export function mapLedgerGroup(raw: string | null | undefined, fallback: LedgerGroup = 'liability'): { group: LedgerGroup; known: boolean } {
  const token = normaliseToken(raw ?? '');
  const key = token.replace(/ /g, '');
  if (key && GROUP_BY_NAME[key]) return { group: GROUP_BY_NAME[key], known: true };
  for (const entry of GROUP_BY_KEYWORD) {
    if (entry.words.some((word) => token.includes(word))) return { group: entry.group, known: true };
  }
  return { group: fallback, known: false };
}

/** A migration helper: trust the source group, and when the file's group is one we have
 *  never seen, fall back to the ledger's own name before giving up. "Furniture Shop" under
 *  a custom group belongs in Fixed assets, not in Current liabilities. */
export function mapLedgerFromSource(sourceGroup: string | null | undefined, ledgerName: string, fallback: LedgerGroup = 'liability'): { group: LedgerGroup; known: boolean } {
  const byGroup = mapLedgerGroup(sourceGroup ?? '', fallback);
  if (byGroup.known) return byGroup;
  const byName = mapLedgerGroup(ledgerName, fallback);
  if (byName.known) return { ...byName, known: false };
  return { group: fallback, known: false };
}

/** Voucher type names across BUSY codes, BUSY labels and Tally voucher type names. */const TYPE_BY_NAME: Record<string, VoucherType> = {
  s: 'sales',
  sales: 'sales',
  sale: 'sales',
  invoice: 'sales',
  taxinvoice: 'sales',
  salesinvoice: 'sales',
  salesvoucher: 'sales',
  bill: 'sales',
  saleslocal: 'sales',
  salesinterstate: 'sales',
  cashsale: 'sales',
  crn: 'credit_note',
  creditnote: 'credit_note',
  salesreturn: 'credit_note',
  returnssales: 'credit_note',
  p: 'purchase',
  purch: 'purchase',
  purchase: 'purchase',
  purchaseinvoice: 'purchase',
  purchasevoucher: 'purchase',
  purchaselocal: 'purchase',
  purchaseinterstate: 'purchase',
  cashpurchase: 'purchase',
  bn: 'debit_note',
  dbn: 'debit_note',
  debitnote: 'debit_note',
  purchasereturn: 'debit_note',
  returnspurchase: 'debit_note',
  r: 'receipt',
  rcp: 'receipt',
  rcpt: 'receipt',
  receipt: 'receipt',
  receiptnote: 'receipt',
  bankreceipt: 'receipt',
  v: 'payment',
  pmt: 'payment',
  pay: 'payment',
  payment: 'payment',
  bankpayment: 'payment',
  c: 'contra',
  contra: 'contra',
  j: 'journal',
  jv: 'journal',
  journal: 'journal',
  journalvoucher: 'journal',
  mvch: 'journal',
  sj: 'stock_journal',
  stj: 'stock_journal',
  stockjournal: 'stock_journal',
  stocktransfer: 'stock_journal',
  dc: 'delivery_challan',
  dn: 'delivery_challan',
  challan: 'delivery_challan',
  deliverychallan: 'delivery_challan',
  deliverynote: 'delivery_challan',
  materialoutward: 'delivery_challan',
  quotation: 'quotation',
  qtn: 'quotation',
  proformainvoice: 'quotation',
  purchaseorder: 'quotation',
  salesorder: 'quotation',
};

export function mapVoucherType(raw: string | null | undefined): VoucherType | null {
  return TYPE_BY_NAME[squash(raw ?? '')] ?? null;
}

/** Two-digit GST state code — from the field, else the GSTIN, else null. */
export function resolveStateCode(stateCode: string | null | undefined, gstin: string | null | undefined): string | null {
  const direct = String(stateCode ?? '').replace(/\D/g, '');
  if (direct.length >= 2) return direct.slice(-2);
  const digits = String(gstin ?? '').trim().slice(0, 2);
  return /^\d{2}$/.test(digits) ? digits : null;
}

export const TAXABILITY_BY_NAME: Record<string, Taxability> = {
  taxable: 'RATE',
  rate: 'RATE',
  '18': 'RATE',
  nil: 'NIL',
  nilrated: 'NIL',
  exempt: 'EXEMPT',
  exempted: 'EXEMPT',
  nilornexempt: 'EXEMPT',
  nongst: 'NON_GST',
  notapplicable: 'NON_GST',
  outofscope: 'NON_GST',
  composition: 'NON_GST',
  zerorated: 'ZERO_RATED',
  zero: 'ZERO_RATED',
  withlut: 'ZERO_RATED',
  withoutlut: 'ZERO_RATED',
  export: 'ZERO_RATED',
};

export function mapTaxability(raw: string | null | undefined, fallback: Taxability = 'RATE'): Taxability {
  return TAXABILITY_BY_NAME[squash(raw ?? '')] ?? fallback;
}

/** GST rate from a label ("18%", "CGST@9+SGST@9", "5.00") or a number. */
export function parseRate(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const match = String(raw ?? '').match(/\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

/** UQC codes the portal accepts, normalised from whatever the file printed. */
export function normaliseUqc(name: string | null | undefined, uqc?: string | null): string | null {
  const explicit = String(uqc ?? '').trim().toUpperCase();
  if (explicit) return explicit;
  const token = String(name ?? '').trim().toUpperCase();
  if (!token) return null;
  const table: Record<string, string> = {
    NOS: 'NOS', NUM: 'NOS', NUMBER: 'NOS', PIECE: 'NOS', PIECES: 'NOS', PC: 'NOS', PCS: 'NOS', UNIT: 'NOS', UNITS: 'NOS',
    KGM: 'KGS', KG: 'KGS', KILOGRAM: 'KGS', KILOGRAMS: 'KGS',
    MTR: 'MTR', METER: 'MTR', METERS: 'MTR', MTS: 'MTR',
    LTR: 'LTR', LITRE: 'LTR', LITRES: 'LTR', LITER: 'LTR',
    BAG: 'BAG', BAGS: 'BAG', BOX: 'BOX', BOXES: 'BOX', DOZ: 'DOZ', DOZEN: 'DOZ',
    SET: 'SET', SETS: 'SET', SQM: 'SQM', SQFT: 'SQF', FT: 'MTR', TON: 'KTM',
    HR: 'HRS', HOUR: 'HRS', HOURS: 'HRS', DAY: 'DAY', PRN: 'PRN',
  };
  return table[token] ?? null;
}
