// BUSY ".DAT" migration reader (blueprint ch11 §11.2, F-11).
//
// A BUSY export is a sectioned delimited text file:
//
//   [COMPANY]
//   Company Name | GSTIN | State Code
//   Sharma Electronics Pvt Ltd | 27AABCS1234H1Z5 | 27
//   [LEDGERS]
//   Name | Under Group | Opening
//   ...
//   [VOUCHERS]
//   Vch Type | Vch Date | Vch No | Party | Taxable | CGST | SGST | IGST | Amount
//   ...
//   [VOUCHERITEMS]
//   Vch No | Item | Qty | Rate | Amount
//
// The delimiter, the column order and the header wording all vary by BUSY version and by
// the report the user picked, so nothing here is positional-by-assumption: columns resolve
// through an alias table, and a section whose header cannot be read falls back to the
// layout BUSY's default export uses. Unreadable rows are never dropped quietly — every skip
// becomes an issue, and the preview screen shows the rupee effect of each one.
import {
  addIssue,
  emptyDraft,
  mapLedgerFromSource,
  mapTaxability,
  mapVoucherType,
  normaliseUqc,
  parseDateLoose,
  parseMoney,
  parseRate,
  resolveStateCode,
  stripBom,
  type ImportDraft,
  type ImportLine,
  type ImportVoucher,
} from './importModel';
import { financialYearLabel } from './date';
import type { LedgerGroup, VoucherType } from './types';
import { VOUCHER_META } from './types';

type CompanyField = 'name' | 'gstin' | 'pan' | 'stateCode' | 'address' | 'financialYear' | 'booksBeginFrom' | 'email' | 'phone';
type LedgerField = 'name' | 'alias' | 'group' | 'opening' | 'nature' | 'gstin' | 'state';
type ItemField = 'name' | 'code' | 'hsn' | 'unit' | 'rate' | 'cess' | 'taxability' | 'openingQty' | 'openingValue';
type UnitField = 'name' | 'uqc';
type VoucherField =
  | 'type'
  | 'date'
  | 'number'
  | 'party'
  | 'gstin'
  | 'narration'
  | 'ref'
  | 'taxable'
  | 'rate'
  | 'qty'
  | 'item'
  | 'lineAmount'
  | 'cgst'
  | 'sgst'
  | 'igst'
  | 'cess'
  | 'amount'
  | 'pos'
  /** Journal / contra rows: which side the leg sits on. */
  | 'dc'
  | 'debit'
  | 'credit'
  /** The cash or bank ledger a receipt/payment/contra is completed against. */
  | 'cashBank';

const COMPANY_ALIASES: Record<CompanyField, string[]> = {
  name: ['companyname', 'name', 'firmname', 'businessname', 'organisation', 'organization', 'legalname'],
  gstin: ['gstin', 'gstno', 'gstnumber'],
  pan: ['pan', 'panno', 'gstpan'],
  stateCode: ['statecode', 'gststatecode', 'state', 'gststate'],
  address: ['address', 'addr', 'companyaddress'],
  financialYear: ['financialyear', 'fy', 'year', 'fiscalyear'],
  booksBeginFrom: ['booksbeginfrom', 'fromdate', 'startdate', 'startingdate'],
  email: ['email', 'emailid'],
  phone: ['phone', 'mobile', 'contact'],
};

const LEDGER_ALIASES: Record<LedgerField, string[]> = {
  name: ['name', 'ledgername', 'partyname', 'accountname', 'vchname'],
  alias: ['alias', 'shortname', 'nid'],
  group: ['group', 'groupname', 'ledgergroup', 'parentgroup', 'under', 'undergroup', 'undertype', 'grp', 'head'],
  opening: ['opening', 'openingbalance', 'opbal', 'balance', 'netbalance', 'closingbalance', 'amount'],
  nature: ['nature', 'dc', 'drorcr', 'amounttype', 'baltype', 'sign'],
  gstin: ['gstin', 'gstno', 'partygstin'],
  state: ['state', 'statecode', 'partystate'],
};

const ITEM_ALIASES: Record<ItemField, string[]> = {
  name: ['name', 'itemname', 'item', 'productname', 'stockitem', 'description'],
  code: ['code', 'itemcode', 'nid', 'sku'],
  hsn: ['hsn', 'hsncode', 'hsnsac', 'gsncode', 'sac', 'hsnsaccode'],
  unit: ['unit', 'uqc', 'uom', 'unitmaster', 'stdunit'],
  rate: ['gst', 'gstrate', 'taxrate', 'gstpercent', 'igstrate', 'taxpercent'],
  cess: ['cess', 'cessrate', 'gstcess'],
  taxability: ['taxability', 'gstapplicable', 'exemption', 'gsttype'],
  openingQty: ['opening', 'openingqty', 'opqty', 'qty'],
  openingValue: ['openingvalue', 'opvalue', 'openingamount', 'value'],
};

const UNIT_ALIASES: Record<UnitField, string[]> = {
  name: ['name', 'unit', 'unitname', 'symbol'],
  uqc: ['uqc', 'code', 'gstuqc', 'stduqc'],
};

const VOUCHER_ALIASES: Record<VoucherField, string[]> = {
  type: ['type', 'vchtype', 'vch_type', 'vouchertype', 'voucher_type', 'vtype', 'vouchercategory'],
  date: ['date', 'vchdate', 'vch_date', 'voucherdate', 'voucher_date', 'dt', 'txndate', 'transactiondate', 'billdate', 'realdate'],
  number: ['vchno', 'vch_no', 'vno', 'voucherno', 'voucher_no', 'vouchernumber', 'number', 'no', 'billno', 'bill_no', 'invoiceno', 'docno'],
  party: ['party', 'partyname', 'party_name', 'partyledger', 'partyledgername', 'account', 'accountname', 'ledger', 'ledgername', 'name'],
  gstin: ['gstin', 'gstno', 'gst_no', 'partygstin', 'party_gstin', 'gstnumber', 'tin', 'gstinno'],
  narration: ['narration', 'remarks', 'remark', 'description', 'note', 'notes', 'particulars'],
  ref: ['ref', 'refno', 'reference', 'referenceno', 'chequeno', 'instrumentno'],
  taxable: ['taxable', 'taxableamt', 'taxable_amt', 'taxableamount', 'taxablevalue', 'netvalue', 'basicamount', 'basic', 'assessablevalue'],
  rate: ['rate', 'gstrate', 'gst_rate', 'taxrate', 'tax_rate', 'gstpercent'],
  qty: ['qty', 'quantity', 'pcs', 'units'],
  item: ['item', 'itemname', 'item_name', 'stockitem', 'product', 'ledger', 'ledgername', 'description'],
  lineAmount: ['amount', 'lineamount', 'line_amount', 'linetotal', 'total', 'value'],
  cgst: ['cgst', 'cgstamt', 'cgst_amt', 'cgstamount', 'centraltax', 'outputcgst'],
  sgst: ['sgst', 'sgstamt', 'sgst_amt', 'sgstamount', 'statetax', 'utgst', 'outputsgst'],
  igst: ['igst', 'igstamt', 'igst_amt', 'igstamount', 'integratedtax', 'outputigst'],
  cess: ['cess', 'cessamt', 'cess_amt', 'cessamount', 'gstcess'],
  amount: ['amount', 'total', 'netamount', 'net_amount', 'grossamount', 'billamount', 'voucheramount', 'grandtotal'],
  pos: ['pos', 'placeofsupply', 'place_of_supply', 'partystate', 'statecode', 'state', 'gststate'],
  // A journal or contra export prints one leg per row with a Dr/Cr marker, a side column,
  // or separate Dr Amount / Cr Amount columns. All three shapes arrive here.
  dc: ['dc', 'drcr', 'drorcr', 'nature', 'amounttype', 'baltype', 'sign'],
  debit: ['debit', 'dr', 'dramount', 'dr_amt', 'debitamount', 'dramt'],
  credit: ['credit', 'cr', 'cramount', 'cr_amt', 'creditamount', 'cramt'],
  cashBank: ['cashbank', 'cash_bank', 'cashorbank', 'contraledger', 'bank', 'bankname', 'bankaccount', 'cashaccount', 'otherledger'],
};

const DEFAULT_COMPANY_COLUMNS: CompanyField[] = ['name', 'gstin', 'stateCode', 'financialYear', 'address'];
const DEFAULT_LEDGER_COLUMNS: LedgerField[] = ['name', 'group', 'opening', 'nature'];
const DEFAULT_ITEM_COLUMNS: ItemField[] = ['name', 'hsn', 'unit', 'rate', 'openingQty', 'openingValue'];
const DEFAULT_VOUCHER_COLUMNS: VoucherField[] = ['type', 'date', 'number', 'party', 'taxable', 'rate', 'cgst', 'sgst', 'igst', 'amount'];
const DEFAULT_LINE_COLUMNS: VoucherField[] = ['number', 'item', 'qty', 'rate', 'lineAmount'];

function squash(value: string): string {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function buildLookup<F extends string>(aliases: Record<F, string[]>): Map<string, F> {
  const lookup = new Map<string, F>();
  for (const [field, names] of Object.entries(aliases) as [F, string[]][]) {
    for (const name of names) lookup.set(squash(name), field);
  }
  return lookup;
}

const COMPANY_LOOKUP = buildLookup(COMPANY_ALIASES);
const LEDGER_LOOKUP = buildLookup(LEDGER_ALIASES);
const ITEM_LOOKUP = buildLookup(ITEM_ALIASES);
const UNIT_LOOKUP = buildLookup(UNIT_ALIASES);
const VOUCHER_LOOKUP = buildLookup(VOUCHER_ALIASES);

/** Which alias table decides whether a row is a column list or a record. */
const SECTION_LOOKUP: Record<string, Map<string, string> | null> = {
  company: COMPANY_LOOKUP,
  ledgers: LEDGER_LOOKUP,
  items: ITEM_LOOKUP,
  units: UNIT_LOOKUP,
  vouchers: VOUCHER_LOOKUP,
  lines: VOUCHER_LOOKUP,
  groups: null,
  ignore: null,
};

function splitRow(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else quoted = false;
      } else current += char;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) {
      cells.push(current.trim());
      current = '';
    } else current += char;
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(lines: string[]): string {
  let best = '|';
  let bestScore = 0;
  for (const candidate of ['|', ';', '\t', ',']) {
    let score = 0;
    for (const line of lines) {
      if (!line || /^\s*[[;#]/.test(line)) continue;
      score += splitRow(line, candidate).length - 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

type Section = 'company' | 'ledgers' | 'items' | 'units' | 'groups' | 'vouchers' | 'lines' | 'ignore';

function sectionKind(raw: string): Section {
  const key = squash(raw);
  if (key.startsWith('company') || key === 'firm' || key.startsWith('firm') || key.startsWith('org') || key === 'profile') return 'company';
  if (/^(ledgergroup|groups?|mastergroup)/.test(key)) return 'groups';
  if (/^(ledger|account|part)/.test(key)) return 'ledgers';
  if (/^(stockitem|itemmaster|product)/.test(key)) return 'items';
  if (/^(unit|uqc)/.test(key)) return 'units';
  if (/^(voucheritem|vchitem|items?$|voucherdetail|billdetail|voucherline|linedetail|stockentry)/.test(key)) return 'lines';
  if (/^(voucher|vch|transaction|billbook|dailytxn)/.test(key)) return 'vouchers';
  return 'ignore';
}

function resolveHeader<F extends string>(cells: string[], lookup: Map<string, F>): (F | null)[] | null {
  const resolved = cells.map((cell) => lookup.get(squash(cell)) ?? null);
  const known = resolved.filter((entry) => entry !== null).length;
  if (known < 2 || known < Math.max(1, Math.ceil(cells.length * 0.35))) return null;
  return resolved;
}

function toRecord<F extends string>(cells: string[], columns: (F | null)[]): Partial<Record<F, string>> {
  const record: Partial<Record<F, string>> = {};
  columns.forEach((field, index) => {
    const value = cells[index];
    if (field && value != null && value !== '' && record[field] === undefined) record[field] = value;
  });
  return record;
}

/** BUSY prints an opening balance as "1,200.00 Cr", as a negative, or with a Dr/Cr column. */
function signedByNature(value: number, nature: string | undefined): { amount: number; isCredit: boolean } {
  const token = squash(nature ?? '');
  let isCredit = value < 0;
  if (/^cr$|^credit$/.test(token)) isCredit = true;
  else if (/^dr$|^debit$/.test(token)) isCredit = false;
  return { amount: Math.abs(value), isCredit };
}

const GSTIN_SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z][Z][0-9A-Z]$/;
function gstinOf(raw: string | undefined): string | undefined {
  const value = String(raw ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  return GSTIN_SHAPE.test(value) ? value : undefined;
}

interface PendingVoucher {
  key: string;
  type: string;
  date: string;
  number: string;
  party: string;
  gstin: string;
  pos: string;
  ref: string;
  cashBank: string;
  narration: string;
  taxable: number | null;
  rate: number | null;
  /** Tax as the voucher header prints it. */
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  /** Tax summed over the item rows, kept apart so a file that prints it twice does not double it. */
  itemTax: { cgst: number; sgst: number; igst: number; cess: number };
  amount: number | null;
  where: string;
  lines: ImportLine[];
}

/** BUSY prints GST either on the voucher row, on every item row, or (a flat export) twice.
 *  The two totals should agree; when they do not, item rows are the detail unless they are
 *  the header total repeated once per line. Only the variance report reads this — the
 *  postings come from Nexora's own engine — but a wrong number there is a wrong promise. */
function reconcileTax(draft: ImportDraft, row: PendingVoucher): ImportVoucher['sourceTax'] {
  const head = { cgst: row.cgst, sgst: row.sgst, igst: row.igst, cess: row.cess };
  const total = (tax: { cgst: number; sgst: number; igst: number; cess: number }) =>
    Math.round((Math.abs(tax.cgst) + Math.abs(tax.sgst) + Math.abs(tax.igst) + Math.abs(tax.cess)) * 100) / 100;
  const headTotal = total(head);
  const itemTotal = total(row.itemTax);
  if (itemTotal <= 0) return head;
  if (headTotal <= 0 || Math.abs(headTotal - itemTotal) <= 0.01) return { ...row.itemTax };
  const lines = Math.max(1, row.lines.length);
  const repeated = Math.abs(itemTotal - headTotal * lines) <= 0.02 * lines;
  addIssue(
    draft,
    'warning',
    `${row.where} · ${row.number || 'blank'}`,
    `Item rows print ${itemTotal.toFixed(2)} of tax but the voucher row prints ${headTotal.toFixed(2)} — ` +
      `the ${repeated ? 'voucher row' : 'item rows'} figure is used for the variance report.`,
  );
  return repeated ? head : { ...row.itemTax };
}

/** Parse a BUSY .DAT (or the same shape saved as CSV) into the normalised import draft. */
export function parseBusyDat(content: string): ImportDraft {
  const draft = emptyDraft('busy');
  const lines = stripBom(content).replace(/\r\n?/g, '\n').split('\n');
  if (!lines.some((line) => line.trim())) {
    addIssue(draft, 'error', 'file', 'The file has no readable rows.');
    return draft;
  }
  const delimiter = detectDelimiter(lines);
  draft.stats.delimiter = delimiter === '\t' ? 'TAB' : delimiter;

  const hasSections = lines.some((line) => /^\s*\[[^\]]+\]\s*$/.test(line));
  let section: Section | null = hasSections ? null : 'vouchers';
  let companyColumns: (CompanyField | null)[] | null = null;
  let ledgerColumns: (LedgerField | null)[] | null = null;
  let itemColumns: (ItemField | null)[] | null = null;
  let unitColumns: (UnitField | null)[] | null = null;
  let voucherColumns: (VoucherField | null)[] | null = null;
  let lineColumns: (VoucherField | null)[] | null = null;

  const vouchers = new Map<string, PendingVoucher>();
  const order: string[] = [];
  /** Item rows can arrive before, after, or between header rows. */
  const looseLines = new Map<string, ImportLine[]>();
  let lastVoucherKey = '';

  const touch = (key: string, printedNumber = ''): PendingVoucher => {
    let row = vouchers.get(key);
    if (!row) {
      row = {
        key, type: '', date: '', number: printedNumber, party: '', gstin: '', pos: '', ref: '', narration: '',
        cashBank: '',
        taxable: null, rate: null, cgst: 0, sgst: 0, igst: 0, cess: 0,
        itemTax: { cgst: 0, sgst: 0, igst: 0, cess: 0 },
        amount: null, where: '', lines: [],
      };
      vouchers.set(key, row);
      order.push(key);
    }
    return row;
  };

  const pushLine = (row: PendingVoucher, line: ImportLine) => {
    row.lines.push(line);
  };

  /** What the file printed for this voucher underneath the header row. */
  const addTax = (row: PendingVoucher, tax: { cgst: number; sgst: number; igst: number; cess: number }) => {
    row.itemTax.cgst += tax.cgst;
    row.itemTax.sgst += tax.sgst;
    row.itemTax.igst += tax.igst;
    row.itemTax.cess += tax.cess;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    const where = `line ${index + 1}`;
    if (!line) continue;
    if (/^\s*[[;#]/.test(line) && !/^\[[^\]]+\]\s*$/.test(line)) {
      draft.stats.skipped += 1;
      continue;
    }

    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header) {
      section = sectionKind(header[1]);
      companyColumns = null;
      ledgerColumns = null;
      itemColumns = null;
      unitColumns = null;
      voucherColumns = null;
      lineColumns = null;
      if (section === 'ignore') {
        addIssue(draft, 'warning', where, `Section [${header[1]}] has no Nexora equivalent and was skipped.`);
      }
      continue;
    }
    if (!section) continue;

    const cells = splitRow(line, delimiter);
    if (cells.every((cell) => !cell)) continue;
    const knownWords = cells.filter((cell) => /[A-Za-z]/.test(cell)).length;
    // A row names the columns when its cells resolve against the section's alias table. The word
    // list catches the obvious ones; the share catches the rest — a BUSY company block
    // ("Company Name|GSTIN|PAN|State Code|Financial Year|…") carries no word from that list, and
    // reading it as data shifted every field one column left and turned the PAN into a state code.
    const lookup = SECTION_LOOKUP[section ?? ''] ?? null;
    const named = lookup ? cells.filter((cell) => lookup.has(squash(cell))).length : 0;
    const looksLikeHeader =
      knownWords >= 2 &&
      (cells.some((cell) => /^(vch|voucher|party|name|item|ledger|group|hsn|opening|unit|taxable|amount|date)/i.test(cell.trim())) ||
        (named >= 2 && named >= Math.ceil(cells.length * 0.6)));

    if (section === 'company') {
      if (!companyColumns) {
        companyColumns = (looksLikeHeader ? resolveHeader(cells, COMPANY_LOOKUP) : null) ?? DEFAULT_COMPANY_COLUMNS;
        if (looksLikeHeader) continue;
      }
      const record = toRecord(cells, companyColumns);
      if (record.name) draft.company.name = record.name;
      const gstin = gstinOf(record.gstin);
      if (gstin) draft.company.gstin = gstin;
      if (record.pan) draft.company.pan = String(record.pan).toUpperCase().replace(/[^0-9A-Z]/g, '');
      const state = String(record.stateCode ?? '').replace(/\D/g, '');
      if (state.length >= 2) draft.company.stateCode = state.slice(-2);
      if (record.address) draft.company.address = record.address;
      if (record.email) draft.company.email = record.email;
      if (record.phone) draft.company.phone = record.phone;
      const begin = parseDateLoose(record.booksBeginFrom);
      if (begin) draft.company.booksBeginFrom = begin;
      if (record.financialYear) draft.company.financialYear = record.financialYear;
      continue;
    }

    if (section === 'groups') {
      draft.stats.skipped += 1;
      continue;
    }

    if (section === 'ledgers') {
      if (!ledgerColumns) {
        ledgerColumns = (looksLikeHeader ? resolveHeader(cells, LEDGER_LOOKUP) : null) ?? DEFAULT_LEDGER_COLUMNS;
        if (looksLikeHeader) continue;
      }
      const record = toRecord(cells, ledgerColumns);
      const name = String(record.name ?? '').trim();
      if (!name) {
        draft.stats.skipped += 1;
        continue;
      }
      const sourceGroup = String(record.group ?? '').trim();
      const fallback: LedgerGroup = /debtor|party|customer/i.test(sourceGroup)
        ? 'debtor'
        : /creditor|supplier|vendor/i.test(sourceGroup)
          ? 'creditor'
          : 'liability';
      const mapped = mapLedgerFromSource(sourceGroup, name, fallback);
      const signed = signedByNature(parseMoney(record.opening) ?? 0, record.nature);
      draft.ledgers.push({
        name,
        alias: record.alias?.trim() || undefined,
        group: mapped.group,
        sourceGroup: sourceGroup || '(none)',
        openingBalance: signed.amount,
        openingIsCredit: signed.isCredit,
        gstin: gstinOf(record.gstin),
        stateCode: String(record.state ?? '').replace(/\D/g, '').slice(-2) || undefined,
      });
      if (!mapped.known) {
        addIssue(draft, 'warning', `${where} · ${name}`, `Group "${sourceGroup || 'blank'}" is not one Nexora knows — mapped to ${mapped.group}. Fix it in Masters if that is wrong.`);
      }
      draft.stats.rows += 1;
      continue;
    }

    if (section === 'units') {
      if (!unitColumns) {
        unitColumns = (looksLikeHeader ? resolveHeader(cells, UNIT_LOOKUP) : null) ?? ['name', 'uqc'];
        if (looksLikeHeader) continue;
      }
      const record = toRecord(cells, unitColumns);
      const name = String(record.name ?? '').trim();
      if (!name || draft.units.some((unit) => unit.name === name)) continue;
      draft.units.push({ name, uqc: normaliseUqc(name, record.uqc) ?? name.toUpperCase().slice(0, 6) });
      draft.stats.rows += 1;
      continue;
    }

    if (section === 'items') {
      if (!itemColumns) {
        itemColumns = (looksLikeHeader ? resolveHeader(cells, ITEM_LOOKUP) : null) ?? DEFAULT_ITEM_COLUMNS;
        if (looksLikeHeader) continue;
      }
      const record = toRecord(cells, itemColumns);
      const name = String(record.name ?? '').trim();
      if (!name) {
        draft.stats.skipped += 1;
        continue;
      }
      const hsn = String(record.hsn ?? '').replace(/[^0-9A-Za-z]/g, '');
      const qty = parseMoney(record.openingQty) ?? 0;
      const value = parseMoney(record.openingValue) ?? 0;
      draft.items.push({
        name,
        alias: record.code?.trim() || undefined,
        unit: record.unit?.trim() || undefined,
        hsn: hsn || undefined,
        gstRate: parseRate(record.rate) ?? 0,
        cessRate: parseRate(record.cess) ?? 0,
        taxability: mapTaxability(record.taxability),
        openingQty: qty,
        openingRate: qty > 0 && value !== 0 ? Math.round((value / qty) * 10000) / 10000 : Math.abs(value),
      });
      const unitName = record.unit?.trim();
      if (unitName && !draft.units.some((unit) => unit.name === unitName)) {
        draft.units.push({ name: unitName, uqc: normaliseUqc(unitName) ?? unitName.toUpperCase().slice(0, 6) });
      }
      draft.stats.rows += 1;
      continue;
    }

    if (section === 'lines') {
      if (!lineColumns) {
        const detected = looksLikeHeader ? resolveHeader(cells, VOUCHER_LOOKUP) : null;
        if (!detected && looksLikeHeader && /hsn|sac|uqc/i.test(line)) {
          // An [ITEMS] header that is really the stock-item master.
          const asItems = resolveHeader(cells, ITEM_LOOKUP);
          if (asItems) {
            section = 'items';
            itemColumns = asItems;
            continue;
          }
        }
        lineColumns = detected ?? DEFAULT_LINE_COLUMNS;
        if (detected) continue;
      }
      const record = toRecord(cells, lineColumns);
      const item = String(record.item ?? '').trim();
      const qty = parseMoney(record.qty);
      const rate = parseMoney(record.rate);
      const amount = parseMoney(record.lineAmount ?? record.amount);
      const debit = parseMoney(record.debit);
      const credit = parseMoney(record.credit);
      const nature = squash(record.dc ?? '');
      const value = credit ?? debit ?? amount ?? (qty != null && rate != null ? Math.abs(qty * rate) : null);
      if (!item && value == null) {
        draft.stats.skipped += 1;
        continue;
      }
      if (value == null) {
        draft.stats.skipped += 1;
        addIssue(draft, 'warning', `${where} · ${item}`, 'Item row has no amount and no qty × rate, so it carries no value.');
        continue;
      }
      const number = squash(record.number ?? '');
      // Item rows can carry their own tax. That is the per-line GST rate the engine needs,
      // and it is what the variance report compares against.
      const lineTax = {
        cgst: Math.abs(parseMoney(record.cgst) ?? 0),
        sgst: Math.abs(parseMoney(record.sgst) ?? 0),
        igst: Math.abs(parseMoney(record.igst) ?? 0),
        cess: Math.abs(parseMoney(record.cess) ?? 0),
      };
      const gstOnLine = lineTax.cgst + lineTax.sgst + lineTax.igst;
      const entry: ImportLine = {
        item,
        quantity: qty ?? undefined,
        rate: rate ?? undefined,
        taxable: Math.abs(value),
        gstRate: gstOnLine > 0 && value !== 0 ? Math.round((gstOnLine / Math.abs(value)) * 1000) / 10 : undefined,
        cessRate: lineTax.cess > 0 && value !== 0
          ? Math.round((lineTax.cess / Math.abs(value)) * 1000) / 10
          : parseRate(record.cess) ?? undefined,
      };
      // Only meaningful for the non-GST types; the assembly step below relabels the line
      // from "item" to "ledger" once it knows what the voucher actually is.
      if (credit != null || /^cr/.test(nature) || value < 0) entry.isCredit = true;
      const key = lastVoucherKey && number && squash(lastVoucherKey.split(':').pop() ?? '') === number
        ? lastVoucherKey
        : order.find((existing) => squash(existing.split(':').pop() ?? '') === number);
      if (key) {
        const target = touch(key);
        pushLine(target, entry);
        addTax(target, lineTax);
      } else {
        // The register arrived before its header; the voucher's own tax row is used for the
        // variance report once the header shows up.
        const bucket = looseLines.get(number) ?? [];
        bucket.push(entry);
        looseLines.set(number || '__blank__', bucket);
      }
      draft.stats.rows += 1;
      continue;
    }

    // vouchers (also the default for a sectionless file)
    if (!voucherColumns) {
      const detected = looksLikeHeader ? resolveHeader(cells, VOUCHER_LOOKUP) : null;
      if (!detected && looksLikeHeader && /group|opening/i.test(line)) {
        const asLedgers = resolveHeader(cells, LEDGER_LOOKUP);
        if (asLedgers) {
          section = 'ledgers';
          ledgerColumns = asLedgers;
          continue;
        }
      }
      voucherColumns = detected ?? DEFAULT_VOUCHER_COLUMNS;
      if (detected) continue;
    }
    const record = toRecord(cells, voucherColumns);
    draft.stats.rows += 1;
    const type = String(record.type ?? '').trim();
    const number = String(record.number ?? '').trim();
    const item = String(record.item ?? '').trim();
    if (!type && !number && !record.party && record.taxable == null && record.lineAmount == null) {
      draft.stats.skipped += 1;
      lastVoucherKey = '';
      continue;
    }
    const key = `${squash(type)}:${squash(number) || `row${index + 1}`}`;
    const row = touch(key);
    lastVoucherKey = key;
    if (!row.where) row.where = where;
    if (type) row.type = type;
    if (record.date) row.date = String(record.date).trim();
    if (number) row.number = number;
    if (record.party) row.party = String(record.party).trim();
    if (record.gstin) row.gstin = String(record.gstin).trim();
    if (record.pos) row.pos = String(record.pos).trim();
    if (record.ref) row.ref = String(record.ref).trim();
    if (record.narration) row.narration = String(record.narration).trim();
    if (record.cashBank) row.cashBank = String(record.cashBank).trim();
    const taxable = parseMoney(record.taxable);
    if (taxable != null) row.taxable = Math.abs(taxable);
    const rate = parseRate(record.rate);
    if (rate != null && rate <= 100) row.rate = rate;
    const amount = parseMoney(record.amount);
    if (amount != null) row.amount = Math.abs(amount);

    // A flat export repeats the header on every item row (tax printed once) or carries
    // the tax per item (tax must be summed). Rows with an item name are the second kind.
    const tax = {
      cgst: Math.abs(parseMoney(record.cgst) ?? 0),
      sgst: Math.abs(parseMoney(record.sgst) ?? 0),
      igst: Math.abs(parseMoney(record.igst) ?? 0),
      cess: Math.abs(parseMoney(record.cess) ?? 0),
    };
    if (item) {
      addTax(row, tax);
      const qty = parseMoney(record.qty);
      const lineValue = parseMoney(record.lineAmount) ?? (qty != null && rate != null ? Math.abs(qty * rate) : null);
      if (lineValue != null) {
        pushLine(row, {
          item,
          quantity: qty ?? undefined,
          rate: rate ?? undefined,
          taxable: lineValue,
          gstRate: tax.cgst + tax.sgst + tax.igst > 0 && lineValue > 0
            ? Math.round(((tax.cgst + tax.sgst + tax.igst) / lineValue) * 1000) / 10
            : undefined,
          cessRate: tax.cess > 0 && lineValue > 0 ? Math.round((tax.cess / lineValue) * 1000) / 10 : undefined,
        });
      }
    } else {
      row.cgst = tax.cgst || row.cgst;
      row.sgst = tax.sgst || row.sgst;
      row.igst = tax.igst || row.igst;
      row.cess = tax.cess || row.cess;
    }
  }

  // Attach item rows that arrived before their voucher header.
  for (const [number, bucket] of looseLines) {
    if (number === '__blank__') {
      const orphan = order.length ? vouchers.get(order[order.length - 1]) : undefined;
      if (orphan) orphan.lines.push(...bucket);
      else addIssue(draft, 'warning', 'voucher items', `${bucket.length} item rows have no document number to attach to and were dropped.`);
      continue;
    }
    const key = order.find((existing) => squash(existing.split(':').pop() ?? '') === number);
    if (key) vouchers.get(key)!.lines.push(...bucket);
    else addIssue(draft, 'warning', 'voucher items', `${bucket.length} item rows reference document "${number}", which the file never declares.`);
  }

  for (const key of order) {
    const row = vouchers.get(key)!;
    if (!row.type && !row.lines.length && row.taxable == null) continue;
    const type = mapVoucherType(row.type) as VoucherType | null;
    if (!type) {
      draft.stats.skipped += 1;
      addIssue(draft, 'warning', `${row.where} · ${row.number || 'blank'}`, `Voucher type "${row.type || 'blank'}" has no Nexora equivalent — not imported.`);
      continue;
    }
    const date = parseDateLoose(row.date);
    if (!date) {
      draft.stats.skipped += 1;
      addIssue(draft, 'error', `${row.where} · ${row.number || 'blank'}`, `Date "${row.date || 'blank'}" is unreadable, so the voucher cannot be placed in a financial year.`);
      continue;
    }
    if (!row.party) {
      draft.stats.skipped += 1;
      addIssue(draft, 'error', `${row.where} · ${row.number || 'blank'}`, 'No party ledger — a voucher needs someone who owes or is owed.');
      continue;
    }
    const meta = VOUCHER_META[type];
    if (!meta.gst && row.lines.length) {
      // A journal or contra register prints account names in the same column an invoice
      // prints stock items. Once the type is known the line is a ledger, not an item.
      row.lines = row.lines.map((line) =>
        line.item && !line.ledger ? { ...line, ledger: line.item, item: undefined } : line,
      );
    }
    if (!row.lines.length) {
      if (meta.gst && row.taxable != null) {
        // No item detail exported: one accounting line at the voucher's own GST rate,
        // which the engine then taxes exactly.
        row.lines.push({ ledger: type === 'purchase' || type === 'debit_note' ? 'Purchases' : 'Sales', taxable: row.taxable, gstRate: row.rate ?? undefined });
      } else if (!meta.gst && (row.amount ?? 0) > 0) {
        // A voucher register prints a receipt as one amount. The service completes the
        // other leg from the file's cash/bank ledger.
        row.lines.push({ taxable: row.amount! });
      } else {
        draft.stats.skipped += 1;
        addIssue(draft, 'warning', `${row.where} · ${row.number}`, 'Voucher has no lines, no taxable value and no amount.');
        continue;
      }
    }
    const voucher: ImportVoucher = {
      type,
      number: row.number || undefined,
      date,
      party: row.party,
      partyGstin: gstinOf(row.gstin),
      placeOfSupplyCode: resolveStateCode(row.pos, row.gstin) ?? undefined,
      refNumber: row.ref || undefined,
      narration: row.narration || undefined,
      cashBank: row.cashBank || undefined,
      lines: row.lines,
      sourceTax: reconcileTax(draft, row),
      sourceTotal: row.amount ?? undefined,
      where: `${row.where} · ${row.number || 'blank'}`,
    };
    draft.vouchers.push(voucher);
  }

  draft.vouchers.sort((a, b) => (a.date === b.date ? String(a.number).localeCompare(String(b.number)) : a.date < b.date ? -1 : 1));

  if (!draft.company.name) draft.company.name = 'Imported BUSY company';
  if (!draft.company.gstin && draft.company.stateCode) {
    addIssue(draft, 'warning', 'company', `State code ${draft.company.stateCode} with no GSTIN — inter-state lines will be guessed from place of supply.`);
  }
  if (!draft.company.booksBeginFrom && draft.vouchers.length) draft.company.booksBeginFrom = draft.vouchers[0].date;
  if (!draft.company.financialYear) {
    const anchor = draft.company.booksBeginFrom ?? draft.vouchers[0]?.date;
    if (anchor) draft.company.financialYear = financialYearLabel(anchor);
  }
  if (!draft.ledgers.length) {
    addIssue(draft, 'warning', 'file', 'No ledger masters in the file — every party and account name in the vouchers becomes a new ledger.');
  }
  if (!draft.vouchers.length) {
    addIssue(draft, 'error', 'file', 'No vouchers could be read. Check that the file is a BUSY voucher export rather than a report.');
  }
  return draft;
}
