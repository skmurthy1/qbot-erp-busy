import type { ISODateTime, TenantClient } from '@/types/admin';
import type {
  BankAccountDetail,
  ErpDataset,
  PrintPaper,
  PrintTemplate,
  TemplateFlag,
  Voucher,
  VoucherType,
} from '@/types/erp';
import { companyAddressLine } from './company';
import { VOUCHER_META } from './constants';
import { formatDate, financialYearLabel, todayLocal } from './date';
import { uid } from './id';
import { formatINRDecimal } from './money';
import { stateCodeFromGstin } from './states';

/**
 * P-217 — the print template engine.
 *
 * Blueprint §22 and the parity register both describe the same thing: a firm's letterhead
 * is not ours to own. Before this module the sheet a customer received was written in
 * `print.ts`, so a CA who wanted the bank a/c above the signature or a shop that bills
 * only services and wants no HSN column had to ask us to ship a build.
 *
 * A template is therefore three things:
 *   1. two free-text areas (`heading`, `footer`) that take `{placeholder}` tokens;
 *   2. a set of layout switches (`flags`) that add or remove whole blocks — a column,
 *      the tax breakup, the signature strip;
 *   3. conditional text, `{#name}…{/name}`, which keeps a sentence on the sheet only
 *      when the voucher actually carries the fact — RCM wording on an RCM bill, the
 *      cheque line on a cheque receipt.
 *
 * The grammar is deliberately one level deep and case-insensitive. Anything the engine
 * cannot read is reported by `templateErrors` (fatal, the save is refused) or
 * `unknownTokens` (a warning: the phrase prints blank), so a typo in a letterhead never
 * turns into a silently wrong invoice.
 *
 * `DEFAULT_LAYOUT` reproduces the layout `print.ts` has always rendered, and the
 * built-in "Standard tax invoice" carries exactly those flags, so a company that never
 * opens the designer prints the identical sheet.
 */

export const PAPERS: PrintPaper[] = ['A4', 'A5', 'Legal'];

/** Millimetres of white border. Under 8 the sheet jams most desk printers; over 30 the statutory fields get crowded. */
export const MARGIN_MIN = 8;
export const MARGIN_MAX = 30;
export const COPIES_MIN = 1;
export const COPIES_MAX = 6;
export const DEFAULT_MARGIN = 16;
export const DEFAULT_PAPER: PrintPaper = 'A4';
export const DEFAULT_ACCENT = '#11192c';
const STAMP: ISODateTime = '2026-01-01T00:00:00.000Z';

/** A block of the printed voucher the firm can switch off. */
export const TEMPLATE_FLAGS: { flag: TemplateFlag; label: string; note: string }[] = [
  { flag: 'hsn', label: 'HSN / SAC column', note: 'Rule 46(h). A services-only firm still needs it; a retailer often drops it from the customer copy.' },
  { flag: 'quantity', label: 'Quantity column', note: 'The qty and unit as keyed on the line.' },
  { flag: 'rate', label: 'Rate column', note: 'Unit price before GST. Hidden when the taxable value already tells the story.' },
  { flag: 'gstColumn', label: 'GST % column', note: 'The rate each line was taxed at.' },
  { flag: 'taxBreakup', label: 'Tax breakup', note: 'The CGST / SGST / IGST rows between the subtotal and the total.' },
  { flag: 'bankDetails', label: 'Bank details', note: 'Bank, account number and IFSC of the company, so the party can pay by NEFT without asking.' },
  { flag: 'compliance', label: 'Statutory compliance', note: 'IRN and ACK number, the e-way bill, RCM and the export/LUT note.' },
  { flag: 'narration', label: 'Narration', note: 'The line typed on the voucher.' },
  { flag: 'amountInWords', label: 'Amount in words', note: 'The total spelled out — the old cheque-writing safeguard, still printed on most Indian bills.' },
  { flag: 'originalFor', label: 'Original / duplicate banner', note: '“ORIGINAL FOR [party]” across the top, so the set of copies is unambiguous.' },
  { flag: 'signature', label: 'Signature strip', note: 'The two ruled boxes at the foot of the sheet.' },
];

/** A `{#name}` switch that comes from the voucher itself rather than from the layout. */
export const VALUE_CONDITIONS: { key: string; label: string; note: string }[] = [
  { key: 'cheque', label: 'Paid by cheque', note: 'The voucher carries a cheque number.' },
  { key: 'interstate', label: 'Inter-state', note: 'IGST on the bill instead of CGST plus SGST.' },
  { key: 'rcm', label: 'Reverse charge', note: 'Tax payable by the recipient.' },
  { key: 'export', label: 'Export or SEZ', note: 'A zero-rated supply.' },
  { key: 'lut', label: 'Under LUT', note: 'Export made without payment of IGST.' },
  { key: 'irn', label: 'e-Invoice issued', note: 'An IRN has come back from the portal.' },
  { key: 'eway', label: 'e-Way bill attached', note: 'The consignment has a transport document.' },
  { key: 'postdated', label: 'Post-dated', note: 'The entry takes effect after its own date (P-063).' },
  { key: 'foreign', label: 'Foreign currency', note: 'The bill was keyed in a currency other than rupees.' },
  { key: 'optional', label: 'Optional entry', note: 'Written for the record and kept out of the books (P-061).' },
  { key: 'draft', label: 'Not yet posted', note: 'A document or a draft, so the sheet says so.' },
];

/** The layout `print.ts` has always produced — the honest "no template chosen" answer. */
export const DEFAULT_LAYOUT: Record<TemplateFlag, boolean> = {
  hsn: true,
  quantity: true,
  rate: true,
  gstColumn: true,
  taxBreakup: true,
  bankDetails: false,
  compliance: true,
  narration: true,
  amountInWords: false,
  originalFor: false,
  signature: true,
};

/** A counter receipt: rate and HSN stay off the 80 mm paper, and no statutory blocks print. */
export const RETAIL_LAYOUT: Record<TemplateFlag, boolean> = {
  ...DEFAULT_LAYOUT,
  hsn: false,
  rate: false,
  gstColumn: false,
  bankDetails: false,
  compliance: false,
  narration: false,
  signature: false,
};

const KNOWN_FLAGS = new Set<string>(TEMPLATE_FLAGS.map((row) => row.flag));
const KNOWN_VALUE_CONDITIONS = new Set<string>(VALUE_CONDITIONS.map((row) => row.key));

/** Every `{name}` the engine understands in a conditional block. */
export function knownConditionals(): Set<string> {
  return new Set<string>([...KNOWN_FLAGS, ...KNOWN_VALUE_CONDITIONS]);
}

/** The `{token}` catalogue the designer offers as chips, grouped the way a firm reads it. */
export const PLACEHOLDERS: {
  token: string;
  label: string;
  group: 'Company' | 'Voucher' | 'Party' | 'Money' | 'Compliance';
}[] = [
  { token: 'company_name', label: 'Business name', group: 'Company' },
  { token: 'company_gstin', label: 'GSTIN', group: 'Company' },
  { token: 'company_state', label: 'State code', group: 'Company' },
  { token: 'company_address', label: 'Registered address', group: 'Company' },
  { token: 'company_phone', label: 'Phone', group: 'Company' },
  { token: 'company_email', label: 'Email', group: 'Company' },
  { token: 'bank_name', label: 'Bank and branch', group: 'Company' },
  { token: 'bank_account', label: 'Account number', group: 'Company' },
  { token: 'bank_ifsc', label: 'IFSC', group: 'Company' },
  { token: 'voucher_type', label: 'Voucher type', group: 'Voucher' },
  { token: 'voucher_no', label: 'Voucher number', group: 'Voucher' },
  { token: 'voucher_date', label: 'Voucher date', group: 'Voucher' },
  { token: 'due_date', label: 'Due date', group: 'Voucher' },
  { token: 'effective_date', label: 'Effective date', group: 'Voucher' },
  { token: 'financial_year', label: 'Financial year', group: 'Voucher' },
  { token: 'payment_mode', label: 'Mode', group: 'Voucher' },
  { token: 'cheque_no', label: 'Cheque number', group: 'Voucher' },
  { token: 'cheque_date', label: 'Cheque date', group: 'Voucher' },
  { token: 'line_count', label: 'Number of lines', group: 'Voucher' },
  { token: 'printed_on', label: 'Printed on', group: 'Voucher' },
  { token: 'party_name', label: 'Party name', group: 'Party' },
  { token: 'party_gstin', label: 'Party GSTIN', group: 'Party' },
  { token: 'place_of_supply', label: 'Place of supply', group: 'Party' },
  { token: 'subtotal', label: 'Taxable value', group: 'Money' },
  { token: 'cgst', label: 'CGST', group: 'Money' },
  { token: 'sgst', label: 'SGST', group: 'Money' },
  { token: 'igst', label: 'IGST', group: 'Money' },
  { token: 'tax_total', label: 'Total tax', group: 'Money' },
  { token: 'total', label: 'Invoice total', group: 'Money' },
  { token: 'amount_words', label: 'Amount in words', group: 'Money' },
  { token: 'foreign_amount', label: 'Foreign amount', group: 'Money' },
  { token: 'irn', label: 'IRN', group: 'Compliance' },
  { token: 'ack_no', label: 'ACK number', group: 'Compliance' },
  { token: 'eway_no', label: 'e-Way bill number', group: 'Compliance' },
  { token: 'eway_valid', label: 'e-Way bill validity', group: 'Compliance' },
  { token: 'supply_type', label: 'Supply type', group: 'Compliance' },
  { token: 'narration', label: 'Narration', group: 'Compliance' },
];

const KNOWN_TOKENS = new Set<string>(PLACEHOLDERS.map((row) => row.token));

export function knownTokens(): Set<string> {
  return KNOWN_TOKENS;
}

/**
 * Rupees and paise spelled out the Indian way — lakh and crore, not million.
 * Only ever used for display, so no amount is derived from it.
 */
const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function wordsUpToThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (hundreds) parts.push(`${ONES[hundreds]} Hundred`);
  if (rest) parts.push(rest < 20 ? ONES[rest] : `${TENS[Math.floor(rest / 10)]}${rest % 10 ? ` ${ONES[rest % 10]}` : ''}`);
  return parts.join(' ');
}

function indianWords(n: number): string {
  if (n === 0) return '';
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;
  const parts: string[] = [];
  if (crore) parts.push(`${indianWords(crore)} Crore`);
  if (lakh) parts.push(`${wordsUpToThousand(lakh)} Lakh`);
  if (thousand) parts.push(`${wordsUpToThousand(thousand)} Thousand`);
  if (rest) parts.push(wordsUpToThousand(rest));
  return parts.join(' ');
}

export function rupeeInWords(amount: number): string {
  const value = Math.max(0, Math.round(Math.abs(Number(amount) || 0) * 100));
  const rupees = Math.floor(value / 100);
  const paise = value % 100;
  const head = rupees === 0 ? 'Zero Rupees' : `${indianWords(rupees)} Rupees`;
  const tail = paise ? ` and ${wordsUpToThousand(paise)} Paise` : '';
  return `${head}${tail} Only`;
}

/**
 * The order BUSY prints it in: Rupees first, then the paise as "and Paisa … Only".
 * Kept beside `rupeeInWords` rather than replacing it, because the other sheets already
 * print the earlier phrasing and a firm comparing releases should see no change there.
 */
export function rupeeInWordsBusy(amount: number): string {
  const value = Math.max(0, Math.round(Math.abs(Number(amount) || 0) * 100));
  const rupees = Math.floor(value / 100);
  const paise = value % 100;
  const head = rupees === 0 ? 'Rupees Zero' : `Rupees ${indianWords(rupees)}`;
  const tail = paise ? ` and Paisa ${wordsUpToThousand(paise)}` : '';
  return `${head}${tail} Only`;
}

/** A blank sheet a firm starts from — the layout of the printed voucher today. */
export function newPrintTemplate(name = 'Untitled sheet'): PrintTemplate {
  return {
    id: uid('tpl'),
    name,
    types: [],
    heading: '',
    footer: '',
    flags: { ...DEFAULT_LAYOUT },
    paper: DEFAULT_PAPER,
    marginMm: DEFAULT_MARGIN,
    accent: DEFAULT_ACCENT,
    copies: 1,
    createdAt: STAMP,
  };
}

/**
 * Three sheets ship with every company. They are starting points the firm may edit, and
 * the standard one is deliberately identical to the layout the app printed before the
 * designer existed.
 */
export function defaultPrintTemplates(): PrintTemplate[] {
  const sheets: PrintTemplate[] = [
    {
      ...newPrintTemplate('Standard tax invoice'),
      id: 'tpl-standard',
      builtIn: true,
      heading: 'TAX INVOICE UNDER GST',
      footer:
        'Declaration: We declare that this invoice shows the actual price of the goods/services described and that all particulars are true and correct.',
    },
    {
      ...newPrintTemplate('Retail bill'),
      id: 'tpl-retail',
      builtIn: true,
      types: ['sales', 'receipt'],
      heading: 'BILL OF SUPPLY',
      flags: RETAIL_LAYOUT,
      footer: 'Goods once sold will not be taken back except for manufacturing defects. Thank you for shopping with us.',
    },
    {
      ...newPrintTemplate('Payment / receipt advice'),
      id: 'tpl-advice',
      builtIn: true,
      types: ['receipt', 'payment', 'contra'],
      heading: 'PAYMENT ADVICE',
      footer:
        '{#cheque}Received against cheque {cheque_no} dated {cheque_date}.{/cheque}\n{#interstate}Inter-state supply — IGST charged.{/interstate}\nOur bank details: {bank_name} · A/c {bank_account} · IFSC {bank_ifsc}.',
      flags: {
        ...DEFAULT_LAYOUT,
        hsn: false,
        quantity: false,
        rate: false,
        gstColumn: false,
        bankDetails: true,
        amountInWords: true,
      },
    },
    {
      ...newPrintTemplate('Order copy (no tax)'),
      id: 'tpl-order',
      builtIn: true,
      types: ['quotation', 'purchase_order', 'delivery_challan', 'receipt_note'],
      heading: 'THIS IS NOT A TAX INVOICE',
      footer: 'Prices are indicative and valid for fifteen days unless the order says otherwise.',
      flags: {
        ...DEFAULT_LAYOUT,
        hsn: false,
        gstColumn: false,
        taxBreakup: false,
        compliance: false,
        bankDetails: false,
      },
    },
  ];
  // Normalising the shipped list is not busywork: it is what guarantees every sheet
  // carries a key for each flag, including a flag added after a firm last saved one.
  return sheets.map(normalizePrintTemplate);
}

/** A template read back from storage: every key present, every number inside its range. */
export function normalizePrintTemplate(raw: Partial<PrintTemplate>): PrintTemplate {
  const base = newPrintTemplate();
  return {
    ...base,
    ...raw,
    id: raw.id ?? base.id,
    name: typeof raw.name === 'string' ? raw.name : base.name,
    types: Array.isArray(raw.types) ? (raw.types.filter(Boolean) as VoucherType[]) : [],
    heading: typeof raw.heading === 'string' ? raw.heading : '',
    footer: typeof raw.footer === 'string' ? raw.footer : '',
    flags: { ...DEFAULT_LAYOUT, ...(raw.flags ?? {}) },
    paper: PAPERS.includes(raw.paper as PrintPaper) ? (raw.paper as PrintPaper) : DEFAULT_PAPER,
    marginMm: clamp(Number(raw.marginMm) || DEFAULT_MARGIN, MARGIN_MIN, MARGIN_MAX),
    accent: /^#[0-9a-f]{6}$/i.test(String(raw.accent ?? '')) ? String(raw.accent) : DEFAULT_ACCENT,
    copies: clamp(Math.floor(Number(raw.copies) || 1), COPIES_MIN, COPIES_MAX),
    builtIn: raw.builtIn === true,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Which sheet a voucher prints on: a firm's own template for the type wins, then a
 * built-in that names the type, then a built-in that serves every type. Returns null
 * when nothing claims it, which leaves the renderer on its original layout.
 */
export function pickPrintTemplate(
  templates: PrintTemplate[] | undefined,
  type: VoucherType,
): PrintTemplate | null {
  const list = (templates ?? []).map(normalizePrintTemplate);
  const firm = list.filter((row) => !row.builtIn);
  const builtIn = list.filter((row) => row.builtIn);
  for (const pool of [firm, builtIn]) {
    const exact = pool.find((row) => row.types.includes(type));
    if (exact) return exact;
    const general = pool.find((row) => row.types.length === 0);
    if (general) return general;
  }
  return null;
}

/** Everything a sheet can print about the company, read from the books it belongs to. */
export interface PrintExtras {
  address?: string;
  phone?: string;
  email?: string;
  bank?: BankAccountDetail;
  /** The selected party's billing and shipping addresses, when it carries them. */
  billingAddress?: string;
  shippingAddress?: string;
  /** The party's state, for the letter sheet's Place of Supply line. */
  partyStateCode?: string;
}

/**
 * The company profile a letterhead needs. The address and phone come from the party
 * ledger the books call the company's own, and the bank block is the first bank ledger
 * that actually carries an account number — a firm with two banks edits the template
 * rather than guessing which one the renderer picked.
 */
export function companyPrintProfile(dataset: ErpDataset, client: TenantClient): PrintExtras {
  const home = dataset.accounts.find((account) => account.name.trim().toLowerCase() === 'address') ??
    dataset.accounts.find((account) => Boolean(account.address));
  const bank = dataset.accounts.find((account) => account.group === 'bank' && account.bank?.accountNo);
  return {
    address: companyAddressLine(client) || home?.address?.trim() || undefined,
    phone: client.mobile || undefined,
    email: client.email || undefined,
    bank: bank?.bank,
  };
}

/** The company profile plus the party's billing/shipping addresses, for one print run. */
export function voucherPrintExtras(
  dataset: ErpDataset,
  client: TenantClient,
  voucher: Voucher,
): PrintExtras {
  const base = companyPrintProfile(dataset, client);
  const party = dataset.accounts.find(
    (account) => account.name.trim().toLowerCase() === voucher.partyName.trim().toLowerCase(),
  );
  const addressOf = (kind: 'billing' | 'shipping') => {
    const entry = party?.addresses?.find((row) => row.kind === kind);
    if (!entry) return undefined;
    return [entry.line1, entry.line2, entry.city].filter(Boolean).join(', ') || undefined;
  };
  return {
    ...base,
    // The bill a voucher was read from prints the address the counterparty gave us; a
    // ledger master's own address is the fallback for vouchers typed by hand.
    billingAddress: voucher.partyAddress ?? addressOf('billing') ?? party?.address,
    shippingAddress: addressOf('shipping'),
    partyStateCode:
      party?.stateCode ||
      stateCodeFromGstin(party?.gstin ?? '') ||
      stateCodeFromGstin(voucher.partyGstin ?? '') ||
      undefined,
  };
}

export interface TemplateContext {
  /** `{token}` replacements, every one already formatted for print. */
  values: Record<string, string>;
  /** `{#name}` switches: the sheet's layout flags merged with the facts the voucher carries. */
  conditions: Record<string, boolean>;
}

const SUPPLY_LABEL: Record<string, string> = {
  intrastate: 'Intra-state supply',
  inter: 'Inter-state supply',
  import: 'Import',
  export: 'Export',
  sez: 'SEZ supply',
};

/** The values and switches a given voucher offers a given sheet. */
export function printContext(
  client: TenantClient,
  voucher: Voucher,
  template?: PrintTemplate | null,
  extras?: PrintExtras,
): TemplateContext {
  const flags = template ? template.flags : { ...DEFAULT_LAYOUT };
  const foreign = voucher.currency && voucher.currency.code !== 'INR' ? voucher.currency : undefined;
  const ack = voucher.einvoice;
  const bill = voucher.ewayBill;
  const values: Record<string, string> = {
    company_name: client.businessName,
    company_gstin: client.gstin,
    company_state: client.stateCode,
    company_address: extras?.address ?? '',
    company_phone: extras?.phone ?? '',
    company_email: extras?.email ?? '',
    bank_name: extras?.bank?.bankName ?? '',
    bank_account: extras?.bank?.accountNo ?? '',
    bank_ifsc: extras?.bank?.ifsc ?? '',
    voucher_type: VOUCHER_META[voucher.type].label,
    voucher_no: voucher.number,
    voucher_date: formatDate(voucher.date),
    due_date: voucher.dueDate ? formatDate(voucher.dueDate) : '',
    effective_date: voucher.effectiveDate ? formatDate(voucher.effectiveDate) : '',
    financial_year: financialYearLabel(voucher.date),
    payment_mode: voucher.paymentMode === 'bank' ? 'Bank' : voucher.paymentMode === 'cash' ? 'Cash' : '',
    cheque_no: voucher.cheque?.number ?? '',
    cheque_date: voucher.cheque?.date ? formatDate(voucher.cheque.date) : '',
    line_count: String(voucher.lines.length),
    printed_on: formatDate(todayLocal()),
    party_name: voucher.partyName || '—',
    party_gstin: voucher.partyGstin || 'Unregistered',
    place_of_supply: (voucher.partyGstin?.slice(0, 2) || client.stateCode).padStart(2, '0'),
    subtotal: formatINRDecimal(voucher.subtotal),
    cgst: formatINRDecimal(voucher.cgst),
    sgst: formatINRDecimal(voucher.sgst),
    igst: formatINRDecimal(voucher.igst),
    tax_total: formatINRDecimal(voucher.cgst + voucher.sgst + voucher.igst),
    total: formatINRDecimal(voucher.total),
    amount_words: rupeeInWords(voucher.total),
    foreign_amount: foreign?.foreignAmount !== undefined ? `${foreign.foreignAmount.toFixed(2)} ${foreign.code}` : '',
    irn: ack?.irn ?? voucher.irn ?? '',
    ack_no: ack?.ackNumber ?? '',
    eway_no: bill?.number ?? '',
    eway_valid: bill?.validUntil ? formatDate(bill.validUntil) : '',
    supply_type: voucher.supplyType ? SUPPLY_LABEL[voucher.supplyType] ?? voucher.supplyType : '',
    narration: voucher.narration ?? '',
  };
  const conditions: Record<string, boolean> = {
    ...flags,
    cheque: Boolean(voucher.cheque?.number),
    interstate: voucher.igst > 0,
    rcm: Boolean(voucher.rcm),
    export: voucher.supplyType === 'export' || voucher.supplyType === 'sez',
    lut: Boolean(voucher.lut),
    irn: Boolean(ack?.irn || voucher.irn),
    eway: Boolean(bill?.number),
    postdated: Boolean(voucher.effectiveDate && voucher.effectiveDate > voucher.date),
    foreign: Boolean(foreign),
    optional: Boolean(voucher.optional),
    draft: voucher.status === 'draft' || voucher.posting === false,
  };
  return { values, conditions };
}

const TOKEN_PATTERN = /\{\s*([a-z0-9_]+)\s*\}/gi;
const OPEN_GROUP_PATTERN = /\{\s*#\s*([a-z0-9_]+)\s*\}/gi;
const CLOSE_GROUP_PATTERN = /\{\s*\/\s*([a-z0-9_]+)\s*\}/gi;

/**
 * Substitutes tokens and resolves conditional blocks in one pass over the text.
 * Conditionals are matched with a backreference so `{#rcm}` can only be closed by
 * `{/rcm}`, and they do not nest — a firm that needs nesting needs two blocks.
 */
export function resolveTemplate(text: string, ctx: TemplateContext): string {
  if (!text) return '';
  const withBlocks = text.replace(
    /\{\s*#\s*([a-z0-9_]+)\s*\}([\s\S]*?)\{\s*\/\s*\1\s*\}/gi,
    (_match, key: string, body: string) => (ctx.conditions[key.toLowerCase()] ? body : ''),
  );
  return withBlocks.replace(TOKEN_PATTERN, (match, key: string) => {
    const value = ctx.values[key.toLowerCase()];
    return value === undefined ? match : value;
  });
}

/** Tokens the engine has no value for — a warning, because the phrase simply prints blank. */
export function unknownTokens(...texts: string[]): string[] {
  const found = new Set<string>();
  texts.forEach((text) => {
    if (!text) return;
    const stripped = text.replace(
      /\{\s*#\s*([a-z0-9_]+)\s*\}([\s\S]*?)\{\s*\/\s*\1\s*\}/gi,
      (_m, _key, body: string) => body,
    );
    for (const match of stripped.matchAll(TOKEN_PATTERN)) {
      const token = match[1].toLowerCase();
      if (!KNOWN_TOKENS.has(token)) found.add(token);
    }
  });
  return Array.from(found);
}

/** Every `{#name}` a sheet opens, in the order the firm wrote them. */
export function conditionalsUsed(...texts: string[]): string[] {
  const found: string[] = [];
  texts.forEach((text) => {
    if (!text) return;
    for (const match of text.matchAll(OPEN_GROUP_PATTERN)) {
      const key = match[1].toLowerCase();
      if (!found.includes(key)) found.push(key);
    }
  });
  return found;
}

/**
 * Fatal problems only: things that would print a broken sheet or mean the save is
 * pointing at machinery that does not exist. The reducer refuses these.
 */
export function templateErrors(template: PrintTemplate): string[] {
  const errors: string[] = [];
  if (!template.name.trim()) errors.push('The sheet needs a name so the operator can choose it.');
  if (!template.id.trim()) errors.push('The sheet is missing its identity and cannot be saved.');
  const text = `${template.heading}\n${template.footer}`;
  const opens = Array.from(text.matchAll(OPEN_GROUP_PATTERN)).map((m) => m[1].toLowerCase());
  const closes = Array.from(text.matchAll(CLOSE_GROUP_PATTERN)).map((m) => m[1].toLowerCase());
  if (opens.length !== closes.length) {
    errors.push(`Every {#condition} block needs a matching {/condition} — found ${opens.length} opening and ${closes.length} closing.`);
  }
  const known = knownConditionals();
  conditionalsUsed(template.heading, template.footer).forEach((key) => {
    if (!known.has(key)) errors.push(`{#${key}} is not a condition this sheet understands.`);
  });
  opens.forEach((key, index) => {
    if (closes[index] && closes[index] !== key) {
      errors.push(`The {#${key}} block is closed by {/${closes[index]}}.`);
    }
  });
  if (!PAPERS.includes(template.paper)) errors.push(`Paper must be one of ${PAPERS.join(', ')}.`);
  if (!Number.isFinite(template.marginMm) || template.marginMm < MARGIN_MIN || template.marginMm > MARGIN_MAX) {
    errors.push(`The margin has to sit between ${MARGIN_MIN} and ${MARGIN_MAX} mm.`);
  }
  if (!/^#[0-9a-f]{6}$/i.test(template.accent)) errors.push('The accent colour has to be a six-digit hex value.');
  if (!Number.isInteger(template.copies) || template.copies < COPIES_MIN || template.copies > COPIES_MAX) {
    errors.push(`Copies per print have to be a whole number between ${COPIES_MIN} and ${COPIES_MAX}.`);
  }
  template.types.forEach((type) => {
    if (!VOUCHER_META[type]) errors.push(`"${type}" is not a voucher type this company can print.`);
  });
  return errors;
}

/** A short human answer for a save that the reducer refused. */
export function templateProblem(template: PrintTemplate): string | null {
  return templateErrors(template)[0] ?? null;
}

/** A copy a firm can edit without destroying the sheet it duplicated. */
export function duplicatePrintTemplate(source: PrintTemplate): PrintTemplate {
  return {
    ...normalizePrintTemplate(source),
    id: uid('tpl'),
    name: `${source.name.trim() || 'Sheet'} (copy)`,
    builtIn: false,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}
