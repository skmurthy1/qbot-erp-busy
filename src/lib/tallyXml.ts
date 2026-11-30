import type { ISODateTime } from '@/types/admin';
import type { ErpDataset, LedgerAccount, LedgerGroup, StockItem, Voucher, VoucherLine } from '@/types/erp';
import { uid } from '@/lib/id';
import { uqcFor } from '@/lib/units';

/**
 * P-212 / P-213 — the Tally interchange seam. Export writes the same envelope
 * shape TallyPrime reads (ENVELOPE > HEADER > COMPANY, then BODY > LEDGERS /
 * STOCKITEMS / VOUCHERS), and import accepts that shape back — ours or a file
 * straight out of Tally — so a firm moving over brings its masters and history
 * with it. Ledger names are kept verbatim because a name is the key every
 * voucher points at.
 */

export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function tag(name: string, value?: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  return `<${name}>${escapeXml(value)}</${name}>`;
}

const RATE_TO_PERCENT: Record<string, string> = {
  '0': 'Exempt',
  '0.25': 'Rate 0.1%',
  '3': 'Rate 3%',
  '5': 'Rate 5%',
  '12': 'Rate 12%',
  '18': 'Rate 18%',
  '28': 'Rate 28%',
};

/** Tally stores GST duty heads as a rate collection; keep the label it expects. */
export function dutyHeadLabel(gstRate: number): string {
  return RATE_TO_PERCENT[String(gstRate)] ?? `Rate ${gstRate}%`;
}

/** Our short group keys map onto Tally's group tree so an import lands correctly. */
export const TALLY_GROUP: Record<string, string> = {
  debtor: 'Sundry Debtors',
  creditor: 'Sundry Creditors',
  sales: 'Sales Accounts',
  purchase: 'Purchase Accounts',
  cash: 'Cash-in-Hand',
  bank: 'Bank Accounts',
  income: 'Indirect Incomes',
  expense: 'Indirect Expenses',
  asset: 'Fixed Assets',
  liability: 'Current Liabilities',
  capital: 'Capital Account',
  stock: 'Stock-in-Hand',
};

export function tallyGroup(group: string, subGroup?: string): string {
  return subGroup || TALLY_GROUP[group] || 'Bank Accounts';
}

const GROUP_FROM_TALLY: Record<string, string> = Object.entries(TALLY_GROUP).reduce(
  (acc, [key, label]) => {
    acc[label.toLowerCase()] = key;
    return acc;
  },
  {} as Record<string, string>,
);

/** Reverse of tallyGroup — a Tally group name back to our short key (P-212). */
export function groupKeyFromTally(name: string): LedgerGroup {
  const trimmed = name.trim();
  if (trimmed in TALLY_GROUP) return trimmed as LedgerGroup;
  const key = GROUP_FROM_TALLY[trimmed.toLowerCase()];
  return (key ?? 'income') as LedgerGroup;
}

function ledgerXml(account: LedgerAccount): string {
  return [
    '<LEDGER NAME="',
    escapeXml(account.name),
    '" RESERVEMENTODEL="None">',
    tag('NAME', account.name),
    tag('PARENT', tallyGroup(account.group, account.subGroup)),
    tag('GID', account.group),
    tag('OAMT', account.openingBalance ? `${account.openingBalance}` : undefined),
    tag('GSTAPP', account.taxability ?? 'taxable'),
    tag('MAILINGNAME1', account.address ? account.address.split('\n')[0] : undefined),
    tag('GSTNUMBER', account.gstin),
    tag('GSTREGISTRATIONTYPE', account.gstin ? 'Regular' : undefined),
    '</LEDGER>',
  ].join('');
}

function stockXml(item: StockItem, units?: ErpDataset['units']): string {
  return [
    '<STOCKITEM NAME="',
    escapeXml(item.name),
    '">',
    tag('NAME', item.name),
    tag('PARENT', item.godown || 'Primary'),
    '<CATEGORY>Primary</CATEGORY>',
    tag('HSN', item.hsn),
    // P-158 — Tally's UQC field is the statutory code, so it comes from the unit master.
    tag('UQC', uqcFor(item.unit || 'Nos', units)),
    tag('GSTRATEOF', dutyHeadLabel(item.gstRate)),
    tag('OPENINGQTY', item.openingQty ? `${item.openingQty} ${item.unit}` : undefined),
    tag('OPENINGRATE', item.openingRate ? `${item.openingRate}` : undefined),
    tag('BATCTRACK', item.batchTracking ? 'Yes' : 'No'),
    tag('SRDTRCK', item.serialTracking ? 'Yes' : 'No'),
    '</STOCKITEM>',
  ].join('');
}

function inventoryXml(line: VoucherLine, itemMap: Map<string, StockItem>): string {
  const item = line.stockItemId ? itemMap.get(line.stockItemId) : undefined;
  const rate = line.rate || (item ? item.openingRate : 0);
  return [
    '<ALLINVENTORYENTRY>',
    tag('NAME', item?.name || line.ledgerName),
    tag('BATCHNAME', line.batchNumber),
    tag('EXPDT', line.expDate),
    tag('MFGDT', line.mfgDate),
    tag('GODOWNNAME', line.godown || item?.godown),
    tag('QTY', line.quantity ? `${line.quantity} ${line.unit || item?.unit || 'Nos'}` : undefined),
    tag('RATE', rate ? `${rate}` : undefined),
    tag('VAT', line.gstRate ? `${line.gstRate}` : undefined),
    tag('TAXABLEAMT', `${line.taxable ?? 0}`),
    '</ALLINVENTORYENTRY>',
  ].join('');
}

function entryXml(direction: 'DEBIT' | 'CREDIT', name: string, amount: number): string {
  if (!amount) return '';
  return `<${direction}><${direction}NAME><NAME>${escapeXml(
    name,
  )}</NAME></${direction}NAME><${direction}AMT>${amount.toFixed(2)}</${direction}AMT></${direction}>`;
}

function voucherXml(voucher: Voucher, itemMap: Map<string, StockItem>): string {
  const lines = [...(voucher.lines ?? []), ...(voucher.consumption ?? [])];
  const postings = voucherPostings(voucher);
  const entries = [
    entryXml('DEBIT', postings.debitName, postings.debit),
    entryXml('CREDIT', postings.creditName, postings.credit),
  ]
    .filter(Boolean)
    .join('');
  const inv = lines.map((line) => inventoryXml(line, itemMap)).join('');
  return [
    `<VOUCHER VCHTYPE="${escapeXml(voucherTypeLabel(voucher.type))}" ACTION="Create" DATE="${(
      voucher.date || ''
    ).replace(/-/g, '')}000000" NUMBER="${escapeXml(voucher.number)}">`,
    tag('DATE', voucher.date),
    tag('EFFECTIVEDATE', voucher.date),
    tag('VOUCHERTYPENAME', voucherTypeLabel(voucher.type)),
    tag('VOUCHERNUMBER', voucher.number),
    tag('PARTYLEDGERNAME', voucher.partyName || undefined),
    tag('REFERENCE', voucher.cheque?.number),
    tag('NARRATION', voucher.narration || undefined),
    tag('ISRCM', voucher.rcm ? 'Yes' : undefined),
    voucher.supplyType === 'inter' ? tag('PLACEOFSUP', 'Other') : undefined,
    `<ALLLEDGERENTRIES.LIST>${entries}</ALLLEDGERENTRIES.LIST>`,
    inv ? `<ALLINVENTORYENTRIES.LIST>${inv}</ALLINVENTORYENTRIES.LIST>` : '',
    '</VOUCHER>',
  ].join('');
}

/**
 * The export carries one debit and one credit per voucher — the bank/ledger side
 * against the party side — because a firm importing history wants the balanced
 * position, not the internal GST split.
 */
function voucherPostings(voucher: Voucher): {
  debitName: string;
  debit: number;
  creditName: string;
  credit: number;
} {
  if (voucher.type === 'sales' || voucher.type === 'credit_note') {
    return {
      debitName: voucher.partyName || 'Sundry Debtors',
      debit: voucher.total,
      creditName: voucher.type === 'sales' ? 'Sales' : 'Sales Return',
      credit: voucher.total,
    };
  }
  if (voucher.type === 'purchase' || voucher.type === 'debit_note') {
    return {
      debitName: voucher.type === 'purchase' ? 'Purchases' : 'Purchase Return',
      debit: voucher.total,
      creditName: voucher.partyName || 'Sundry Creditors',
      credit: voucher.total,
    };
  }
  if (voucher.type === 'payment') {
    return { debitName: voucher.partyName || 'Expense', debit: voucher.total, creditName: 'Cash', credit: voucher.total };
  }
  if (voucher.type === 'receipt') {
    return { debitName: 'Cash', debit: voucher.total, creditName: voucher.partyName || 'Income', credit: voucher.total };
  }
  return {
    debitName: voucher.lines?.[0]?.ledgerName || voucher.partyName || 'Journal',
    debit: voucher.total,
    creditName: voucher.lines?.[1]?.ledgerName || 'Journal',
    credit: voucher.total,
  };
}

const VOUCHER_TYPE_LABELS: Record<string, string> = {
  sales: 'Sales',
  purchase: 'Purchase',
  receipt: 'Receipt',
  payment: 'Payment',
  contra: 'Contra',
  journal: 'Journal',
  credit_note: 'Credit Note',
  debit_note: 'Debit Note',
  stock_journal: 'Stock Journal',
  physical_stock: 'Physical Stock',
  quotation: 'Delivery Note',
  delivery_challan: 'Delivery Note',
  receipt_note: 'Receipt Note',
  purchase_order: 'Purchase Order',
  rejection_in: 'Rejection In',
  rejection_out: 'Rejection Out',
  expense_report: 'Expense Report',
  // P-181 / P-056 — Tally's own names for the payroll pair, so an export from a firm that
  // raises its Pay Voucher in the payroll module keeps its type instead of falling back to Journal.
  payroll: 'Pay Voucher',
  attendance: 'Attendance Voucher',
  memorandum: 'Memo',
};

export function voucherTypeLabel(type: string): string {
  return VOUCHER_TYPE_LABELS[type] ?? 'Journal';
}

export function tallyXmlVersion(): string {
  return '4.00.06';
}

function list(name: string, rows: string[]): string {
  return rows.length ? `<${name}>${rows.join('')}</${name}>` : '';
}

/** Full company export: masters plus the voucher history Tally can ingest. */
export function buildTallyXml(dataset: ErpDataset, meta: { companyName: string; gstin?: string }): string {
  const itemMap = new Map(dataset.stockItems.map((item) => [item.id, item]));
  const live = dataset.vouchers.filter((voucher) => !voucher.deleted);
  return [
    '<?xml version="1.0" encoding="UTF-8" ?>',
    '<ENVELOPE>',
    '<HEADER>',
    `<TALLYVERSION>${tallyXmlVersion()}</TALLYVERSION>`,
    '<TALLYMESSAGE xmlns:UDF="TallyUDF">',
    '<COMPANY VCHNAME="LPVCH" LANG="English" ACTNAME="Company" NAMEID="">',
    tag('NAME', meta.companyName),
    tag('GSTREGISTRATIONTYPE', 'Regular'),
    tag('GSTNUMBER', meta.gstin),
    '</COMPANY>',
    '</TALLYMESSAGE>',
    '</HEADER>',
    '<BODY>',
    list('LEDGERS', dataset.accounts.map(ledgerXml)),
    list('STOCKITEMS', dataset.stockItems.map((item) => stockXml(item, dataset.units))),
    list('VOUCHERS', live.map((voucher) => voucherXml(voucher, itemMap))),
    '</BODY>',
    '</ENVELOPE>',
  ].join('\n');
}

/* ------------------------------------------------------------------ import */

export interface TallyLedger {
  name: string;
  group: LedgerGroup;
  tallyGroup: string;
  openingBalance: number;
}

export interface TallyStockItem {
  name: string;
  hsn: string;
  unit: string;
  gstRate: number;
  openingQty: number;
  openingRate: number;
}

export interface TallyVoucher {
  type: string;
  number: string;
  date: string;
  partyName: string;
  total: number;
  narration?: string;
}

export interface TallyImportResult {
  companyName: string;
  ledgers: TallyLedger[];
  stockItems: TallyStockItem[];
  vouchers: TallyVoucher[];
  errors: string[];
}

function pick(block: string, names: string[]): string {
  for (const name of names) {
    const match = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(block);
    if (match) return decodeXml(match[1].replace(/<[^>]*>/g, '').trim());
  }
  return '';
}

function blocks(text: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${name}\\b[^>]*([\\s\\S]*?)</${name}>`, 'gi');
  let match = re.exec(text);
  while (match) {
    out.push(match[0]);
    match = re.exec(text);
  }
  return out;
}

function decodeXml(value: string): string {
  return value
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function num(value: string): number {
  const clean = value.replace(/[^0-9.\-]/g, '');
  const parsed = Number.parseFloat(clean);
  return Number.isFinite(parsed) ? parsed : 0;
}

function qty(value: string): number {
  return num(value.split(' ')[0]);
}

function rateFromLabel(value: string): number {
  const match = /(\d+(?:\.\d+)?)\s*%/.exec(value);
  return match ? Number.parseFloat(match[1]) : 0;
}

const LABEL_TO_TYPE: Record<string, Voucher['type']> = Object.entries(VOUCHER_TYPE_LABELS).reduce(
  (acc, [key, label]) => {
    acc[label.toLowerCase()] = key as Voucher['type'];
    return acc;
  },
  {} as Record<string, Voucher['type']>,
);

/**
 * Read a Tally XML export back into dataset-shaped rows. Tolerant by design: an
 * envelope that carries only ledgers still imports, and anything unparseable is
 * reported instead of silently dropped (P-212).
 */
export function parseTallyXml(text: string): TallyImportResult {
  const errors: string[] = [];
  if (!/<(ENVELOPE|TALLYMESSAGE)\b/i.test(text)) {
    errors.push('No ENVELOPE or TALLYMESSAGE root — this is not a Tally XML export.');
    return { companyName: '', ledgers: [], stockItems: [], vouchers: [], errors };
  }
  const companyBlock = blocks(text, 'COMPANY')[0] ?? '';
  const companyName = pick(companyBlock, ['NAME', 'COMPANYNAME']) || pick(text, ['COMPANY']);

  const ledgers: TallyLedger[] = blocks(text, 'LEDGER').map((block) => {
    const raw = pick(block, ['GID', 'PARENT', 'CATEGORY']) || 'Bank Accounts';
    const key = groupKeyFromTally(raw);
    return {
      name: pick(block, ['NAME']) || pick(block, ['LEDGERNAME']),
      group: key,
      tallyGroup: tallyGroup(key, raw in TALLY_GROUP ? undefined : raw),
      openingBalance: num(pick(block, ['OAMT', 'OPENINGBALANCE'])),
    };
  });

  const stockItems: TallyStockItem[] = blocks(text, 'STOCKITEM').map((block) => ({
    name: pick(block, ['NAME']),
    hsn: pick(block, ['HSN', 'HSNCODE']) || '0000',
    unit: (pick(block, ['UQC', 'UNIT']) || 'Nos').trim(),
    gstRate: rateFromLabel(pick(block, ['GSTRATEOF', 'GSTRATE'])),
    openingQty: qty(pick(block, ['OPENINGQTY'])),
    openingRate: num(pick(block, ['OPENINGRATE'])),
  }));

  const vouchers: TallyVoucher[] = [];
  for (const block of blocks(text, 'VOUCHER')) {
    const rawType = pick(block, ['VOUCHERTYPENAME']) || /VCHTYPE="([^"]+)"/i.exec(block)?.[1] || '';
    const type = LABEL_TO_TYPE[rawType.toLowerCase()] ?? (rawType.toLowerCase() as Voucher['type']);
    if (!LABEL_TO_TYPE[rawType.toLowerCase()] && !Object.keys(VOUCHER_TYPE_LABELS).includes(type)) {
      errors.push(`Voucher ${pick(block, ['VOUCHERNUMBER']) || '(numberless)'} has an unknown type "${rawType}" — skipped.`);
      continue;
    }
    const rawDate = pick(block, ['DATE']) || (/DATE="(\d{8})/.exec(block)?.[1] ?? '');
    const digits = rawDate.replace(/\D/g, '');
    const date =
      digits.length >= 8 ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : rawDate;
    const amount = num(pick(block, ['DEBITAMT', 'CREDITAMT']));
    vouchers.push({
      type,
      number: pick(block, ['VOUCHERNUMBER', 'NUMBER']),
      date,
      partyName: pick(block, ['PARTYLEDGERNAME']),
      total: amount,
      narration: pick(block, ['NARRATION']) || undefined,
    });
  }

  if (!ledgers.length && !stockItems.length && !vouchers.length) {
    errors.push('The envelope held no ledgers, stock items or vouchers — nothing to import.');
  }
  return { companyName, ledgers, stockItems, vouchers, errors };
}

/** How many rows an import would create, for the confirmation dialog. */
export function tallyImportSummary(result: TallyImportResult): string {
  return [
    `${result.ledgers.length} ledger${result.ledgers.length === 1 ? '' : 's'}`,
    `${result.stockItems.length} stock item${result.stockItems.length === 1 ? '' : 's'}`,
    `${result.vouchers.length} voucher${result.vouchers.length === 1 ? '' : 's'}`,
  ].join(' · ');
}

/* ------------------------------------------------------------ import planning */

export interface TallyImportPlan {
  accounts: LedgerAccount[];
  stockItems: StockItem[];
  vouchers: Voucher[];
  skipped: { accounts: number; stockItems: number; vouchers: number };
}

/**
 * Turn a parsed envelope into rows the reducer can append (P-212). Anything whose
 * name or voucher key already exists is counted as skipped rather than duplicated,
 * so re-running an import is safe.
 */
export function planTallyImport(
  result: TallyImportResult,
  dataset: ErpDataset,
  options: { clientId: string; now?: ISODateTime },
): TallyImportPlan {
  const now = options.now ?? new Date().toISOString();
  const accountNames = new Set(dataset.accounts.map((a) => a.name.trim().toLowerCase()));
  const itemNames = new Set(dataset.stockItems.map((i) => i.name.trim().toLowerCase()));
  const voucherKeys = new Set(
    dataset.vouchers.map((v) => `${v.type}:${v.date}:${v.number.trim().toUpperCase()}`),
  );
  const plan: TallyImportPlan = { accounts: [], stockItems: [], vouchers: [], skipped: { accounts: 0, stockItems: 0, vouchers: 0 } };

  for (const row of result.ledgers) {
    const key = row.name.trim().toLowerCase();
    if (!key || accountNames.has(key)) {
      plan.skipped.accounts += 1;
      continue;
    }
    accountNames.add(key);
    plan.accounts.push({
      id: uid('acc'),
      name: row.name.trim(),
      group: row.group,
      openingBalance: row.openingBalance,
      openingType: row.openingBalance >= 0 ? 'dr' : 'cr',
    });
  }

  for (const row of result.stockItems) {
    const key = row.name.trim().toLowerCase();
    if (!key || itemNames.has(key)) {
      plan.skipped.stockItems += 1;
      continue;
    }
    itemNames.add(key);
    plan.stockItems.push({
      id: uid('stk'),
      name: row.name.trim(),
      sku: row.name.trim().slice(0, 12).toUpperCase().replace(/\s+/g, '-'),
      hsn: row.hsn || '0000',
      unit: row.unit || 'Nos',
      gstRate: row.gstRate,
      openingQty: row.openingQty,
      openingRate: row.openingRate,
      reorderLevel: 0,
      godown: 'Main godown',
    });
  }

  for (const row of result.vouchers) {
    const key = `${row.type}:${row.date}:${row.number.trim().toUpperCase()}`;
    if (voucherKeys.has(key)) {
      plan.skipped.vouchers += 1;
      continue;
    }
    voucherKeys.add(key);
    const total = row.total;
    plan.vouchers.push({
      id: uid('vch'),
      clientId: options.clientId,
      number: row.number,
      type: row.type as Voucher['type'],
      date: row.date,
      partyName: row.partyName,
      narration: row.narration,
      lines: [{ ledgerName: row.partyName || tallyGroup(row.type), taxable: total, gstRate: 0 }],
      subtotal: total,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total,
      createdAt: now,
    });
  }

  return plan;
}
