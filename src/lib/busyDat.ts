import type { ISODate, ISODateTime } from '@/types/admin';
import type {
  LedgerEntry,
  Voucher,
  VoucherLine,
  VoucherType,
} from '@/types/erp';
import { SELLER, VOUCHER_META } from './constants';
import { addDays, toISODate } from './date';
import { computeVoucherTotals, voucherToLedgerEntries } from './gst';
import { uid } from './id';
import { round2 } from './money';

export type BusyIssueSeverity = 'error' | 'warning';

export interface BusyIssue {
  severity: BusyIssueSeverity;
  line: number;
  message: string;
}

export interface BusyCompany {
  name?: string;
  gstin?: string;
  stateCode?: string;
  financialYear?: string;
  address?: string;
}

export interface BusyVoucherDraft {
  number: string;
  type: VoucherType;
  date: ISODate;
  partyName: string;
  partyGstin?: string;
  narration?: string;
  lines: VoucherLine[];
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  sourceLine: number;
}

export interface BusyParseResult {
  ok: boolean;
  company: BusyCompany;
  drafts: BusyVoucherDraft[];
  issues: BusyIssue[];
  sections: string[];
  delimiter: string;
  dataRows: number;
  skipped: number;
  masterRows: number;
}

export interface BusyImportResult {
  vouchers: Voucher[];
  ledgers: LedgerEntry[];
  issues: BusyIssue[];
  duplicates: number;
}

type VoucherField =
  | 'type'
  | 'date'
  | 'number'
  | 'party'
  | 'gstin'
  | 'narration'
  | 'amount'
  | 'taxable'
  | 'rate'
  | 'cgst'
  | 'sgst'
  | 'igst'
  | 'pos';

type ItemField = 'number' | 'item' | 'taxable' | 'rate' | 'amount' | 'qty';

const VOUCHER_ALIASES: Record<VoucherField, string[]> = {
  type: ['type', 'vchtype', 'vch_type', 'vouchertype', 'voucher_type', 'vtype', 'vouchercategory'],
  date: ['date', 'vchdate', 'vch_date', 'voucherdate', 'voucher_date', 'dt', 'txndate', 'transactiondate', 'billdate'],
  number: ['vchno', 'vch_no', 'vno', 'voucherno', 'voucher_no', 'vouchernumber', 'number', 'no', 'billno', 'bill_no', 'invoiceno'],
  party: ['party', 'partyname', 'party_name', 'partyledger', 'partyledgername', 'account', 'accountname', 'ledger', 'ledgername', 'ledger_name', 'name'],
  gstin: ['gstin', 'gstno', 'gst_no', 'partygstin', 'party_gstin', 'gstnumber', 'tin', 'gstinno'],
  narration: ['narration', 'remarks', 'remark', 'description', 'note', 'notes', 'particulars'],
  amount: ['amount', 'total', 'netamount', 'net_amount', 'value', 'billamount', 'voucheramount', 'grossamount'],
  taxable: ['taxable', 'taxableamt', 'taxable_amt', 'taxableamount', 'netvalue', 'basicamount', 'basicamt', 'basic'],
  rate: ['rate', 'gstrate', 'gst_rate', 'taxrate', 'tax_rate', 'gstpercent'],
  cgst: ['cgst', 'cgstamt', 'cgst_amt', 'centraltax', 'cgstamount'],
  sgst: ['sgst', 'sgstamt', 'sgst_amt', 'statetax', 'utgst', 'sgstamount'],
  igst: ['igst', 'igstamt', 'igst_amt', 'integratedtax', 'igstamount'],
  pos: ['pos', 'placeofsupply', 'partystate', 'statecode', 'state', 'gststate'],
};

const ITEM_ALIASES: Record<ItemField, string[]> = {
  number: ['vchno', 'vch_no', 'vno', 'voucherno', 'voucher_no', 'vouchernumber', 'number', 'no', 'billno'],
  item: ['item', 'itemname', 'item_name', 'particulars', 'ledger', 'ledgername', 'ledger_name', 'description', 'stockitem', 'product'],
  taxable: ['taxable', 'taxableamt', 'taxable_amt', 'taxableamount', 'basicamount', 'basic', 'value'],
  rate: ['rate', 'gstrate', 'gst_rate', 'taxrate', 'tax_rate', 'gstpercent'],
  amount: ['amount', 'lineamount', 'line_amount', 'linetotal', 'total'],
  qty: ['qty', 'quantity', 'pcs'],
};

const COMPANY_ALIASES: Record<keyof BusyCompany, string[]> = {
  name: ['companyname', 'name', 'firmname', 'businessname', 'organisation', 'organization'],
  gstin: ['gstin', 'gstno', 'gst_no'],
  stateCode: ['statecode', 'state', 'gststate'],
  financialYear: ['financialyear', 'fy', 'year'],
  address: ['address', 'addr', 'companyaddress'],
};

const DEFAULT_VOUCHER_COLUMNS: VoucherField[] = [
  'type',
  'date',
  'number',
  'party',
  'gstin',
  'narration',
  'taxable',
  'rate',
  'cgst',
  'sgst',
  'igst',
  'amount',
];

const DEFAULT_ITEM_COLUMNS: ItemField[] = ['number', 'item', 'taxable', 'rate', 'amount', 'qty'];

const TYPE_MAP: Record<string, VoucherType> = {
  S: 'sales',
  SALES: 'sales',
  SALE: 'sales',
  SALESVOUCHER: 'sales',
  SALESINVOICE: 'sales',
  TAXINVOICE: 'sales',
  P: 'purchase',
  PURC: 'purchase',
  PURCHASE: 'purchase',
  PURCHASEVOUCHER: 'purchase',
  PURCHASEINVOICE: 'purchase',
  BILL: 'purchase',
  R: 'receipt',
  RCPT: 'receipt',
  RECEIPT: 'receipt',
  RECEIPTS: 'receipt',
  PAY: 'payment',
  PMT: 'payment',
  PAYMENT: 'payment',
  PAYMENTS: 'payment',
  CONTRA: 'contra',
  CNT: 'contra',
  JOURNAL: 'journal',
  JV: 'journal',
  JRNL: 'journal',
  CREDITNOTE: 'credit_note',
  CRN: 'credit_note',
  CN: 'credit_note',
  SALESRETURN: 'credit_note',
  DEBITNOTE: 'debit_note',
  DBN: 'debit_note',
  DN: 'debit_note',
  PURCHASERETURN: 'debit_note',
  QUOTATION: 'quotation',
  QTN: 'quotation',
  DELIVERYCHALLAN: 'delivery_challan',
  DELIVERYNOTE: 'delivery_challan',
  CHALLAN: 'delivery_challan',
};

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

function buildLookup<T extends string>(aliases: Record<T, string[]>): Map<string, T> {
  const lookup = new Map<string, T>();
  for (const [field, names] of Object.entries(aliases) as [T, string[]][]) {
    for (const name of names) {
      lookup.set(normalizeToken(name), field);
    }
  }
  return lookup;
}

const VOUCHER_LOOKUP = buildLookup(VOUCHER_ALIASES);
const ITEM_LOOKUP = buildLookup(ITEM_ALIASES);
const COMPANY_LOOKUP = buildLookup(COMPANY_ALIASES);

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function splitRow(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          current += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(lines: string[]): string {
  const candidates = ['|', ';', '\t', ','];
  let best = '|';
  let bestScore = 0;
  for (const candidate of candidates) {
    let score = 0;
    for (const line of lines) {
      if (!line || line.startsWith('[') || line.startsWith(';') || line.startsWith('#')) continue;
      score += line.split(candidate).length - 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

function sectionKind(name: string): 'company' | 'vouchers' | 'items' | 'masters' | 'ignore' {
  const key = normalizeToken(name);
  if (['company', 'companyinfo', 'companydetails', 'firm', 'firmdetails'].includes(key)) {
    return 'company';
  }
  if (['vouchers', 'voucher', 'vch', 'transactions', 'transaction', 'voucherlist'].includes(key)) {
    return 'vouchers';
  }
  if (
    ['voucheritems', 'vchitems', 'items', 'voucherdetails', 'billdetails', 'voucherlines', 'lines'].includes(
      key,
    )
  ) {
    return 'items';
  }
  if (
    ['ledgers', 'ledger', 'masters', 'accounts', 'accountmasters', 'groups', 'stockitems'].includes(key)
  ) {
    return 'masters';
  }
  return 'ignore';
}

function expandYear(year: number): number {
  if (year >= 100) return year;
  return year >= 70 ? 1900 + year : 2000 + year;
}

function validDate(year: number, month: number, day: number): ISODate | null {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return toISODate(date);
}

export function parseBusyDate(raw: string): ISODate | null {
  const value = raw.trim();
  if (!value) return null;

  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  if (match) {
    return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  }

  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(value);
  if (match) {
    return validDate(expandYear(Number(match[3])), Number(match[2]), Number(match[1]));
  }

  match = /^(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s](\d{2,4})$/.exec(value);
  if (match) {
    const month = MONTHS.indexOf(match[2].slice(0, 3).toLowerCase()) + 1;
    return validDate(expandYear(Number(match[3])), month, Number(match[1]));
  }

  match = /^(\d{1,2})([A-Za-z]{3,9})(\d{4})$/.exec(value);
  if (match) {
    const month = MONTHS.indexOf(match[2].slice(0, 3).toLowerCase()) + 1;
    return validDate(Number(match[3]), month, Number(match[1]));
  }

  match = /^(\d{2})(\d{2})(\d{4})$/.exec(value);
  if (match) {
    return validDate(Number(match[3]), Number(match[2]), Number(match[1]));
  }

  return null;
}

export function parseBusyAmount(raw: string | undefined): number | null {
  if (raw == null) return null;
  const cleaned = raw
    .replace(/[\u20b9]/g, '')
    .replace(/\b(?:rs|inr)\.?/gi, '')
    .replace(/\b(?:dr|cr)\.?$/gi, '')
    .replace(/[,\s]/g, '')
    .trim();
  if (!cleaned) return null;
  const negative = /^\(.*\)$/.test(cleaned);
  const inner = negative ? cleaned.slice(1, -1) : cleaned;
  const parsed = Number(inner);
  if (!Number.isFinite(parsed)) return null;
  return negative ? -parsed : parsed;
}

function mapVoucherType(raw: string | undefined): VoucherType | null {
  if (!raw) return null;
  return TYPE_MAP[normalizeToken(raw).toUpperCase()] ?? null;
}

function resolveHeader<T extends string>(
  cells: string[],
  lookup: Map<string, T>,
): (T | null)[] | null {
  const resolved = cells.map((cell) => lookup.get(normalizeToken(cell)) ?? null);
  const known = resolved.filter((field) => field !== null).length;
  if (known < 2 || known < Math.ceil(cells.length * 0.4)) return null;
  return resolved;
}

function toRecord<T extends string>(
  cells: string[],
  columns: (T | null)[],
): Partial<Record<T, string>> {
  const record: Partial<Record<T, string>> = {};
  columns.forEach((field, index) => {
    if (field && cells[index] != null && cells[index] !== '') {
      record[field] = cells[index];
    }
  });
  return record;
}

function normalizeNumber(value: string | undefined): string {
  return (value ?? '').trim().toUpperCase();
}

interface PendingVoucher {
  line: number;
  type?: string;
  date?: string;
  number?: string;
  party?: string;
  gstin?: string;
  narration?: string;
  amount: number | null;
  taxable: number | null;
  rate: number | null;
  cgst: number | null;
  sgst: number | null;
  igst: number | null;
  pos?: string;
}

export function parseBusyDat(content: string): BusyParseResult {
  const issues: BusyIssue[] = [];
  const sections: string[] = [];
  const company: BusyCompany = {};
  const pending: PendingVoucher[] = [];
  const itemLines = new Map<string, VoucherLine[]>();
  const drafts: BusyVoucherDraft[] = [];
  let skipped = 0;
  let dataRows = 0;
  let masterRows = 0;

  const lines = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const delimiter = detectDelimiter(lines);
  const hasSections = lines.some((line) => /^\s*\[[^\]]+\]\s*$/.test(line));

  let section: 'company' | 'vouchers' | 'items' | 'masters' | 'ignore' | null = hasSections
    ? null
    : 'vouchers';
  let voucherColumns: (VoucherField | null)[] | null = null;
  let itemColumns: (ItemField | null)[] | null = null;
  let companyColumns: (keyof BusyCompany | null)[] | null = null;
  let voucherHeaderChecked = false;
  let itemHeaderChecked = false;

  const finish = () => {
    for (const row of pending) {
      const type = mapVoucherType(row.type);
      if (!type) {
        issues.push({
          severity: 'warning',
          line: row.line,
          message: `Unsupported BUSY voucher type "${row.type ?? 'blank'}" skipped. Only sales, purchase, receipt and payment vouchers are migrated.`,
        });
        skipped += 1;
        continue;
      }

      const date = parseBusyDate(row.date ?? '');
      if (!date) {
        issues.push({
          severity: 'error',
          line: row.line,
          message: `Could not read voucher date "${row.date ?? ''}". Expected DD-MM-YYYY, DD/MM/YYYY, DD-MMM-YYYY or YYYY-MM-DD.`,
        });
        skipped += 1;
        continue;
      }

      const originalNumber = row.number?.trim() ?? '';
      const number = originalNumber || `BUSY/IMP/${String(pending.indexOf(row) + 1).padStart(4, '0')}`;
      if (!originalNumber) {
        issues.push({
          severity: 'warning',
          line: row.line,
          message: `Voucher had no number; assigned ${number}.`,
        });
      }

      const partyName = row.party?.trim() || 'Suspense';
      if (!row.party?.trim()) {
        issues.push({
          severity: 'warning',
          line: row.line,
          message: `Voucher ${number} had no party; posted to "Suspense".`,
        });
      }

      if (!VOUCHER_META[type].posting && row.taxable == null && row.amount == null) {
        issues.push({
          severity: 'warning',
          line: row.line,
          message: `${row.type ?? 'Delivery'} document ${number} has no value and was skipped. Post it as a delivery challan inside CloudBills if needed.`,
        });
        skipped += 1;
        continue;
      }

      if (
        type === 'receipt' ||
        type === 'payment' ||
        type === 'contra' ||
        type === 'journal'
      ) {
        if (row.amount == null || row.amount === 0) {
          issues.push({
            severity: 'error',
            line: row.line,
            message: `${VOUCHER_META[type].label} voucher ${number} has no amount.`,
          });
          skipped += 1;
          continue;
        }
        const amount = round2(Math.abs(row.amount));
        const lines: VoucherLine[] =
          type === 'journal'
            ? [
                { ledgerName: partyName, taxable: amount, gstRate: 0 },
                { ledgerName: 'Suspense', taxable: amount, gstRate: 0 },
              ]
            : type === 'contra'
              ? [
                  { ledgerName: 'Cash', taxable: amount, gstRate: 0 },
                  { ledgerName: 'Bank', taxable: amount, gstRate: 0 },
                ]
              : [];
        drafts.push({
          number,
          type,
          date,
          partyName: type === 'contra' ? 'Cash → Bank' : partyName,
          partyGstin: row.gstin?.trim() || undefined,
          narration: row.narration?.trim() || undefined,
          lines,
          subtotal: type === 'contra' || type === 'journal' ? amount : 0,
          cgst: 0,
          sgst: 0,
          igst: 0,
          total: amount,
          sourceLine: row.line,
        });
        continue;
      }

      const linesForVoucher = itemLines.get(normalizeNumber(originalNumber)) ?? [];
      let voucherLines: VoucherLine[] = linesForVoucher.map((line) => ({ ...line }));

      if (!voucherLines.length) {
        let taxable = row.taxable;
        if (taxable == null && row.amount != null) {
          if (row.rate && row.cgst == null && row.sgst == null && row.igst == null) {
            taxable = round2(row.amount / (1 + row.rate / 100));
            issues.push({
              severity: 'warning',
              line: row.line,
              message: `Voucher ${number} had only a gross amount; taxable value derived from the ${row.rate}% GST rate.`,
            });
          } else {
            taxable = row.amount;
          }
        }
        if (taxable == null) {
          issues.push({
            severity: 'error',
            line: row.line,
            message: `Voucher ${number} has no taxable value or amount.`,
          });
          skipped += 1;
          continue;
        }
        voucherLines = [
          {
            ledgerName: type === 'sales' ? 'Sales' : 'Purchases',
            taxable: round2(taxable),
            gstRate: row.rate ?? 0,
          },
        ];
      }

      const companyState = company.stateCode?.match(/\d{2}/)?.[0] ?? SELLER.stateCode;
      const partyState = row.gstin?.match(/^\s*(\d{2})/)?.[1] ?? row.pos?.match(/\d{2}/)?.[0];
      const hasSplitTax = (row.cgst ?? 0) > 0 || (row.sgst ?? 0) > 0;
      const hasIgst = (row.igst ?? 0) > 0;
      const intraState = hasSplitTax
        ? true
        : hasIgst
          ? false
          : partyState
            ? partyState === companyState
            : true;

      const totals = computeVoucherTotals(voucherLines, intraState);
      let { cgst, sgst, igst, total } = totals;
      const subtotal = totals.subtotal;

      if (hasSplitTax || hasIgst) {
        cgst = round2(Math.abs(row.cgst ?? 0));
        sgst = round2(Math.abs(row.sgst ?? 0));
        igst = round2(Math.abs(row.igst ?? 0));
        total = round2(subtotal + cgst + sgst + igst);
      }

      if (row.amount != null && Math.abs(row.amount - total) > 0.05) {
        issues.push({
          severity: 'warning',
          line: row.line,
          message: `Voucher ${number} stated total ${row.amount.toFixed(2)} but components add to ${total.toFixed(2)}; components kept.`,
        });
      }

      drafts.push({
        number,
        type,
        date,
        partyName,
        partyGstin: row.gstin?.trim() || undefined,
        narration: row.narration?.trim() || undefined,
        lines: voucherLines,
        subtotal,
        cgst,
        sgst,
        igst,
        total,
        sourceLine: row.line,
      });
    }
  };

  lines.forEach((rawLine, index) => {
    const lineNo = index + 1;
    const line = rawLine.trim();
    if (!line) return;
    if (line.startsWith(';') && delimiter !== ';') return;
    if (line.startsWith('#')) return;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch) {
      const sectionName = sectionMatch[1].trim();
      const structural = ['end', 'eof', 'footer', 'trailer', 'control'].includes(
        normalizeToken(sectionName),
      );
      section = sectionKind(sectionName);
      if (!sections.includes(sectionName)) sections.push(sectionName);
      if (structural) {
        section = 'ignore';
        voucherHeaderChecked = false;
        itemHeaderChecked = false;
        return;
      }
      if (section === 'ignore') {
        issues.push({
          severity: 'warning',
          line: lineNo,
          message: `Section [${sectionMatch[1]}] is not mapped; contents ignored.`,
        });
      }
      voucherHeaderChecked = false;
      itemHeaderChecked = false;
      if (section === 'company') companyColumns = null;
      return;
    }

    if (!section) {
      issues.push({
        severity: 'warning',
        line: lineNo,
        message: 'Row appears before any [SECTION]; ignored.',
      });
      return;
    }

    if (section === 'ignore') return;

    const cells = splitRow(line, delimiter);
    if (cells.length === 1 && !line.includes(delimiter) && section !== 'company') {
      if (voucherHeaderChecked || itemHeaderChecked) return;
      issues.push({
        severity: 'warning',
        line: lineNo,
        message: 'Line has a single field; expected a delimited row.',
      });
      return;
    }

    if (section === 'company') {
      if (companyColumns) {
        companyColumns.forEach((field, index) => {
          if (field && cells[index] != null && cells[index] !== '') {
            company[field] = cells[index].trim();
          }
        });
        return;
      }
      let key = cells[0];
      let value = cells[1];
      if (cells.length === 1) {
        const eq = line.indexOf('=');
        if (eq === -1) return;
        key = line.slice(0, eq).trim();
        value = line.slice(eq + 1).trim();
      } else if (
        COMPANY_LOOKUP.has(normalizeToken(cells[0])) &&
        COMPANY_LOOKUP.has(normalizeToken(cells[1]))
      ) {
        companyColumns = cells.map((cell) => COMPANY_LOOKUP.get(normalizeToken(cell)) ?? null);
        return;
      }
      const field = COMPANY_LOOKUP.get(normalizeToken(key));
      if (!field) {
        if (normalizeToken(key) !== 'field' && normalizeToken(key) !== 'key') {
          issues.push({
            severity: 'warning',
            line: lineNo,
            message: `Company field "${key}" is not used by CloudBills.`,
          });
        }
        return;
      }
      company[field] = value.trim();
      return;
    }

    if (section === 'masters') {
      masterRows += 1;
      return;
    }

    if (section === 'vouchers') {
      if (!voucherHeaderChecked) {
        voucherHeaderChecked = true;
        const header = resolveHeader(cells, VOUCHER_LOOKUP);
        if (header) {
          voucherColumns = header;
          return;
        }
        voucherColumns = DEFAULT_VOUCHER_COLUMNS;
        issues.push({
          severity: 'warning',
          line: lineNo,
          message: 'No column header in [Vouchers]; using BUSY default order (Type, Date, No, Party, GSTIN, Narration, Taxable, Rate, CGST, SGST, IGST, Amount).',
        });
      }
      const columns = voucherColumns ?? DEFAULT_VOUCHER_COLUMNS;
      const record = toRecord(cells, columns);
      dataRows += 1;
      pending.push({
        line: lineNo,
        type: record.type,
        date: record.date,
        number: record.number,
        party: record.party,
        gstin: record.gstin,
        narration: record.narration,
        amount: parseBusyAmount(record.amount),
        taxable: parseBusyAmount(record.taxable),
        rate: parseBusyAmount(record.rate),
        cgst: parseBusyAmount(record.cgst),
        sgst: parseBusyAmount(record.sgst),
        igst: parseBusyAmount(record.igst),
        pos: record.pos,
      });
      return;
    }

    if (section === 'items') {
      if (!itemHeaderChecked) {
        itemHeaderChecked = true;
        const header = resolveHeader(cells, ITEM_LOOKUP);
        if (header) {
          itemColumns = header;
          return;
        }
        itemColumns = DEFAULT_ITEM_COLUMNS;
        issues.push({
          severity: 'warning',
          line: lineNo,
          message: 'No column header in [VoucherItems]; using default order (VchNo, Item, Taxable, Rate, Amount, Qty).',
        });
      }
      const columns = itemColumns ?? DEFAULT_ITEM_COLUMNS;
      const record = toRecord(cells, columns);
      dataRows += 1;
      const voucherNumber = normalizeNumber(record.number);
      if (!voucherNumber) {
        issues.push({
          severity: 'warning',
          line: lineNo,
          message: 'Item row has no voucher number; ignored.',
        });
        return;
      }
      const taxable = parseBusyAmount(record.taxable) ?? parseBusyAmount(record.amount) ?? 0;
      const line: VoucherLine = {
        ledgerName: record.item?.trim() || 'Item',
        taxable: round2(Math.abs(taxable)),
        gstRate: parseBusyAmount(record.rate) ?? 0,
      };
      const existing = itemLines.get(voucherNumber) ?? [];
      existing.push(line);
      itemLines.set(voucherNumber, existing);
    }
  });

  finish();

  if (masterRows > 0) {
    issues.push({
      severity: 'warning',
      line: 0,
      message: `${masterRows} master ledger row${masterRows === 1 ? '' : 's'} skipped. CloudBills rebuilds ledger balances from the imported vouchers, so opening balances must be entered manually.`,
    });
  }

  if (!content.trim()) {
    issues.push({ severity: 'error', line: 0, message: 'The file is empty.' });
  } else if (drafts.length === 0 && pending.length === 0) {
    issues.push({
      severity: 'error',
      line: 0,
      message: 'No voucher rows were found. Expected a [Vouchers] section with BUSY column headers.',
    });
  }

  const hasError = issues.some((issue) => issue.severity === 'error');
  return {
    ok: drafts.length > 0 && !hasError,
    company,
    drafts,
    issues,
    sections,
    delimiter,
    dataRows,
    skipped,
    masterRows,
  };
}

export function materializeBusyImport(
  result: BusyParseResult,
  options: {
    clientId: string;
    now?: ISODateTime;
    existing?: Voucher[];
  },
): BusyImportResult {
  const now = options.now ?? new Date().toISOString();
  const seen = new Set(
    (options.existing ?? []).map(
      (voucher) => `${voucher.type}:${voucher.date}:${voucher.number.trim().toUpperCase()}`,
    ),
  );
  const vouchers: Voucher[] = [];
  const ledgers: LedgerEntry[] = [];
  let duplicates = 0;

  for (const draft of result.drafts) {
    const key = `${draft.type}:${draft.date}:${draft.number.trim().toUpperCase()}`;
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    const voucher: Voucher = {
      id: uid('vch'),
      clientId: options.clientId,
      number: draft.number,
      type: draft.type,
      date: draft.date,
      partyName: draft.partyName,
      partyGstin: draft.partyGstin,
      narration: draft.narration,
      lines: draft.lines,
      subtotal: draft.subtotal,
      cgst: draft.cgst,
      sgst: draft.sgst,
      igst: draft.igst,
      total: draft.total,
      createdAt: now,
    };
    vouchers.push(voucher);
    ledgers.push(...voucherToLedgerEntries(voucher));
  }

  const issues = [...result.issues];
  if (duplicates > 0) {
    issues.push({
      severity: 'warning',
      line: 0,
      message: `${duplicates} voucher${duplicates === 1 ? '' : 's'} already existed in this workspace and were not imported again.`,
    });
  }

  return { vouchers, ledgers, issues, duplicates };
}

function exportCell(value: string | number): string {
  const text = String(value);
  return /[|";\t\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function formatExportDate(iso: ISODate): string {
  const [year, month, day] = iso.split('-');
  return `${day}-${month}-${year}`;
}

export interface BusyExportOptions {
  company?: BusyCompany;
  vouchers: Voucher[];
  today: ISODate;
}

export function buildBusyDat({ company, vouchers, today }: BusyExportOptions): string {
  const info: BusyCompany = {
    name: company?.name ?? SELLER.name,
    gstin: company?.gstin ?? SELLER.gstin,
    stateCode: company?.stateCode ?? SELLER.stateCode,
    financialYear: company?.financialYear,
    address: company?.address,
  };

  const rows: string[] = [];
  rows.push('; BUSY Accounting Software compatible export (.DAT)');
  rows.push(`; Generated by CloudBills on ${formatExportDate(today)}`);
  rows.push('');
  rows.push('[Company]');
  rows.push(['CompanyName', info.name ?? ''].map(exportCell).join('|'));
  if (info.gstin) rows.push(['GSTIN', info.gstin].map(exportCell).join('|'));
  if (info.stateCode) rows.push(['StateCode', info.stateCode].map(exportCell).join('|'));
  if (info.address) rows.push(['Address', info.address].map(exportCell).join('|'));
  rows.push(['FinancialYear', info.financialYear ?? today.slice(0, 4)].map(exportCell).join('|'));
  rows.push('');
  rows.push('[Vouchers]');
  rows.push(
    'VchType|Date|VchNo|PartyName|PartyGSTIN|Narration|Taxable|GSTRate|CGST|SGST|IGST|Amount',
  );

  const ordered = [...vouchers].sort((left, right) =>
    left.date === right.date ? left.number.localeCompare(right.number) : left.date.localeCompare(right.date),
  );

  for (const voucher of ordered) {
    const rate =
      voucher.subtotal > 0
        ? round2(((voucher.cgst + voucher.sgst + voucher.igst) / voucher.subtotal) * 100)
        : 0;
    rows.push(
      [
        VOUCHER_META[voucher.type].label,
        formatExportDate(voucher.date),
        voucher.number,
        voucher.partyName,
        voucher.partyGstin ?? '',
        voucher.narration ?? '',
        voucher.subtotal,
        rate,
        voucher.cgst,
        voucher.sgst,
        voucher.igst,
        voucher.total,
      ]
        .map(exportCell)
        .join('|'),
    );
  }

  const itemRows = ordered.flatMap((voucher) =>
    voucher.lines.map((line) => [
      voucher.number,
      line.ledgerName,
      line.taxable,
      line.gstRate,
      round2(line.taxable * (1 + line.gstRate / 100)),
    ]),
  );

  if (itemRows.length) {
    rows.push('');
    rows.push('[VoucherItems]');
    rows.push('VchNo|Item|Taxable|GSTRate|Amount');
    for (const item of itemRows) {
      rows.push(item.map(exportCell).join('|'));
    }
  }

  rows.push('');
  rows.push('[END]');
  return rows.join('\n');
}

export function sampleBusyDat(today: ISODate): string {
  const day = (offset: number) => formatExportDate(addDays(today, offset));
  const rows = [
    '; BUSY 21.0 company export — pipe delimited',
    '; Pulled from the old machine before switching to CloudBills',
    '[Company]',
    'CompanyName|Sunrise Traders',
    'GSTIN|27AABCS1429B1Z1',
    'StateCode|27',
    'Address|Shop 14, Laxmi Road, Pune 411002',
    'FinancialYear|2026-2027',
    '',
    '[Vouchers]',
    'TYPE|VCH_DATE|VCH_NO|PARTY|GST_NO|NARRATION|TAXABLE_AMT|GST_RATE|CGST|SGST|IGST|AMOUNT',
    [
      'SALES',
      day(-10),
      'SAL/2026-27/0101',
      'Mehta Garments',
      '27AABCM1234K1Z5',
      'Cotton shirts and formal shirts',
      '40500',
      '18',
      '',
      '',
      '',
      '47,790.00',
    ].join('|'),
    [
      'PURCHASE',
      day(-8),
      'PUR/2026-27/0044',
      'Rajesh Fabric Mills',
      '29AACCR5678P1Z3',
      'Grey fabric lot 14',
      '22000',
      '12',
      '',
      '',
      '',
      '\u20b924,640',
    ].join('|'),
    ['RECEIPT', day(-6), 'RCP/2026-27/0019', 'Mehta Garments', '', 'Part payment against SAL/0101', '', '', '', '', '', '25,000'].join('|'),
    [
      'SALES',
      day(-4),
      'SAL/2026-27/0102',
      'Kaveri Sarees',
      '29AADCK9012R1Z8',
      'Silk sarees',
      '18500',
      '5',
      '',
      '',
      '',
      '19,425.00',
    ].join('|'),
    ['PAYMENT', day(-2), 'PAY/2026-27/0031', 'Rajesh Fabric Mills', '', 'Bank transfer', '', '', '', '', '', '12,000'].join('|'),
    ['DELIVERY NOTE', day(-1), 'DN/2026-27/0007', 'Kaveri Sarees', '', 'Goods dispatched, invoice pending', '', '', '', '', '', ''].join('|'),
    '',
    '[VoucherItems]',
    'Vchno|Item|Taxable|GSTRate|Amount',
    'SAL/2026-27/0101|Cotton shirts|25000|18|29500',
    'SAL/2026-27/0101|Formal shirts|15500|18|18290',
    '',
    '[Ledgers]',
    'Name|Group|Opening',
    'Cash|Cash|0',
    'Bank|Bank|0',
    'Mehta Garments|Sundry Debtors|0',
    'Rajesh Fabric Mills|Sundry Creditors|0',
    '',
    '[END]',
  ];
  return rows.join('\n');
}
