import type { TenantClient } from '@/types/admin';
import type {
  ErpDataset,
  InvoicePrintSettings,
  InvoicePrintToggle,
  PrintLayout,
} from '@/types/erp';
import { VOUCHER_META } from './constants';
import { companyPrintProfile, type PrintExtras } from './printTemplates';

export const EMPTY_TOGGLES: Record<InvoicePrintToggle, boolean> = {
  /** The ruled frame and the column lines on the formal GST sheet. */
  outerBox: true,
  /** A "PRE-AUTHENTICATED" line, for a firm that pre-prints its own stationery. */
  preAuthenticated: false,
  /** "ITC eligible" on a registered B2B bill. */
  itcEligibility: false,
  /** ORIGINAL / DUPLICATE style copy banner. */
  copyTitle: true,
  /** The company's PAN under its GSTIN. */
  companyPan: false,
  /** The party block — name, GSTIN and place of supply. */
  partyDetails: true,
  /** The time the voucher was keyed, beside its date. */
  creationTime: false,
  /** Per-line tax columns on the retail receipt. */
  gstSeparatelyRetail: true,
  /** Per-line CGST/SGST/IGST columns on the tax invoice. */
  gstSeparatelyTax: false,
  /** The narration typed on the voucher. */
  narration: true,
  /** "NOT A TAX INVOICE" on quotations, orders and challans. */
  quotationOrderChallan: true,
  /** "Prepared by …" beside the signature box. */
  userSignature: false,
  /** The total quantity row under the line table. */
  totalsQty: true,
  /** The workspace's daily message at the foot of the sheet. */
  dailyMessage: false,
  /** Use the whole printable page rather than the sheet's content box. */
  fullPage: false,
  /** Start a new sheet after this document. */
  ejectPage: false,
  /** Print lines whose taxable value is zero. */
  zeroAmountItems: true,
  /** A bill-sundry block when the voucher carries one. */
  billSundry: false,
  /** A CANCELLED stamp when the voucher is cancelled. */
  cancelledStamp: true,
  /** Separate billing and shipping addresses when the party has both. */
  billingShipping: false,
  /** Landscape paper. */
  landscape: false,
  /** "Page X of Y" in the footer. */
  pageNo: false,
};

export const PRINT_TOGGLE_ROWS: {
  key: InvoicePrintToggle;
  label: string;
  note: string;
}[] = [
  { key: 'outerBox', label: 'Print outer box and vertical lines', note: 'The ruled frame around the line table.' },
  { key: 'preAuthenticated', label: 'Print "Pre-Authenticated"', note: 'For pre-printed stationery.' },
  { key: 'itcEligibility', label: 'Print ITC eligibility', note: 'Input tax credit note on a registered-party bill.' },
  { key: 'copyTitle', label: 'Print copy title', note: 'ORIGINAL FOR <party> across the top.' },
  { key: 'companyPan', label: 'Print company PAN', note: 'PAN under the company GSTIN.' },
  { key: 'partyDetails', label: 'Print party details', note: 'Party name, GSTIN and place of supply.' },
  { key: 'creationTime', label: 'Print voucher creation time', note: 'The time the entry was keyed, beside its date.' },
  { key: 'gstSeparatelyRetail', label: 'Print GST separately with items (retail)', note: 'Tax rate against each retail line.' },
  { key: 'gstSeparatelyTax', label: 'Print GST separately with items (tax invoice)', note: 'Per-line CGST/SGST or IGST columns.' },
  { key: 'narration', label: 'Print narration', note: 'The narration typed on the voucher.' },
  { key: 'quotationOrderChallan', label: 'Print quotation / order / challan notice', note: 'Marks documents that are not a tax invoice.' },
  { key: 'userSignature', label: 'Print user signature', note: 'Prepared-by line in the signature block.' },
  { key: 'totalsQty', label: 'Print totals of qty', note: 'Total quantity under the line table.' },
  { key: 'dailyMessage', label: 'Print daily message', note: 'The message set on this screen.' },
  { key: 'fullPage', label: 'Use full page for document', note: 'Drop the sheet margin for maximum usable area.' },
  { key: 'ejectPage', label: 'Eject page after printing', note: 'A trailing page break, for continuous stationery.' },
  { key: 'zeroAmountItems', label: 'Print "Zero" amount items', note: 'Keep free lines on the bill.' },
  { key: 'billSundry', label: 'Print bill sundry details', note: 'Shown when the voucher carries sundry lines.' },
  { key: 'cancelledStamp', label: 'Print CANCELLED stamp', note: 'Stamps a cancelled voucher.' },
  { key: 'billingShipping', label: 'Print billing / shipping detail separately', note: 'Both addresses when the party holds both.' },
  { key: 'landscape', label: 'Print landscape mode', note: 'Turn the page on its side.' },
  { key: 'pageNo', label: 'Print page no. in multi-page invoice', note: 'Page X of Y in the footer.' },
];

export const PRINT_LAYOUTS: { id: PrintLayout; name: string; note: string; paper: string }[] = [
  {
    id: 'gst',
    name: 'GST tax invoice',
    note: 'Formal A4 invoice with GSTIN, HSN summary, tax breakup, amount in words and signature.',
    paper: 'A4',
  },
  {
    id: 'retail',
    name: 'Retail / thermal',
    note: 'Compact 80 mm receipt for the counter printer.',
    paper: 'Thermal 80 mm',
  },
  {
    id: 'classic',
    name: 'Simple A5 / classic',
    note: 'Quiet serif A5 sheet, no heavy rules.',
    paper: 'A5',
  },
  {
    id: 'letter',
    name: 'BUSY letter tax invoice',
    note: 'US Letter ruled sheet with the original bill/ship block, GST split, tax summary and terms.',
    paper: 'Letter',
  },
];

export const MAX_LOGO_BYTES = 150 * 1024;

export function defaultInvoicePrintSettings(): InvoicePrintSettings {
  return {
    layout: 'gst',
    headingMode: 'auto',
    customHeading: 'TAX INVOICE',
    companyName: '',
    companyAddress: '',
    headerLine: '',
    companyGstin: '',
    companyPan: '',
    prePrintedHeader: false,
    bodyMode: 'automatic',
    toggles: { ...EMPTY_TOGGLES },
    logo: {
      enabled: false,
      dataUrl: '',
      widthMm: 32,
      heightMm: 22.4,
      position: 'left',
      printType: 'both',
    },
    declaration:
      'We declare that this invoice shows the actual price of the goods/services described and that all particulars are true and correct.',
    bankDetails: '',
    terms: 'Goods once sold will not be taken back except for manufacturing defects.',
    signatory: '',
    dailyMessage: '',
    taxType: 'gst',
  };
}

const LAYOUTS: PrintLayout[] = ['gst', 'retail', 'classic', 'letter'];
const HEADING_MODES = ['auto', 'sale-type', 'custom', 'none'] as const;
const BODY_MODES = ['automatic', 'self'] as const;
const POSITIONS = ['left', 'center', 'right'] as const;
const LOGO_TYPES = ['both', 'logo', 'text'] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/** A settings object read back from storage: every key present and every range respected. */
export function normalizeInvoicePrintSettings(raw?: Partial<InvoicePrintSettings> | null): InvoicePrintSettings {
  const base = defaultInvoicePrintSettings();
  if (!raw || typeof raw !== 'object') return base;
  const logo = (raw.logo ?? {}) as Partial<InvoicePrintSettings['logo']>;
  const dataUrl = text(logo.dataUrl);
  return {
    ...base,
    layout: LAYOUTS.includes(raw.layout as PrintLayout) ? (raw.layout as PrintLayout) : base.layout,
    headingMode: HEADING_MODES.includes(raw.headingMode as never)
      ? (raw.headingMode as InvoicePrintSettings['headingMode'])
      : base.headingMode,
    customHeading: text(raw.customHeading, base.customHeading),
    companyName: text(raw.companyName),
    companyAddress: text(raw.companyAddress),
    headerLine: text(raw.headerLine),
    companyGstin: text(raw.companyGstin),
    companyPan: text(raw.companyPan),
    prePrintedHeader: raw.prePrintedHeader === true,
    bodyMode: BODY_MODES.includes(raw.bodyMode as never)
      ? (raw.bodyMode as InvoicePrintSettings['bodyMode'])
      : base.bodyMode,
    toggles: { ...EMPTY_TOGGLES, ...(raw.toggles ?? {}) },
    logo: {
      enabled: logo.enabled === true,
      dataUrl: /^data:image\/(png|jpe?g|webp);base64,/i.test(dataUrl) ? dataUrl : '',
      widthMm: clamp(Number(logo.widthMm) || base.logo.widthMm, 6, 80),
      heightMm: clamp(Number(logo.heightMm) || base.logo.heightMm, 6, 80),
      position: POSITIONS.includes(logo.position as never)
        ? (logo.position as InvoicePrintSettings['logo']['position'])
        : base.logo.position,
      printType: LOGO_TYPES.includes(logo.printType as never)
        ? (logo.printType as InvoicePrintSettings['logo']['printType'])
        : base.logo.printType,
    },
    declaration: text(raw.declaration, base.declaration),
    bankDetails: text(raw.bankDetails),
    terms: text(raw.terms, base.terms),
    signatory: text(raw.signatory),
    dailyMessage: text(raw.dailyMessage),
    taxType: raw.taxType === 'none' ? 'none' : 'gst',
  };
}

function bankLine(extras?: PrintExtras): string {
  const bank = extras?.bank;
  if (!bank) return '';
  return [
    bank.bankName,
    bank.accountNo ? `A/c ${bank.accountNo}` : '',
    bank.ifsc ? `IFSC ${bank.ifsc}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The settings with the company's own details filled in where the firm left them blank. */
export function resolveInvoicePrint(
  settings: InvoicePrintSettings | undefined,
  client: TenantClient,
  extras?: PrintExtras,
): InvoicePrintSettings {
  const base = normalizeInvoicePrintSettings(settings);
  const companyName = base.companyName.trim() || client.businessName;
  return {
    ...base,
    companyName,
    companyAddress: base.companyAddress.trim() || extras?.address || '',
    companyGstin: base.companyGstin.trim() || client.gstin,
    companyPan: base.companyPan.trim() || (client.pan ?? '').trim(),
    bankDetails: base.bankDetails.trim() || bankLine(extras),
    signatory: base.signatory.trim() || `For ${companyName}`,
  };
}

/** The settings a saved dataset resolves to without the screen having opened. */
export function datasetInvoicePrint(dataset: ErpDataset, client: TenantClient): InvoicePrintSettings {
  return resolveInvoicePrint(dataset.invoicePrint, client, companyPrintProfile(dataset, client));
}

/** Auto = sales papers say what they are; the custom/sale-type answers are literal. */
export function invoiceHeading(settings: InvoicePrintSettings, voucherType: keyof typeof VOUCHER_META, hasGstin: boolean): string {
  if (settings.headingMode === 'none') return '';
  if (settings.headingMode === 'custom') return settings.customHeading.trim();
  if (settings.headingMode === 'sale-type') return VOUCHER_META[voucherType].label.toUpperCase();
  if (voucherType === 'sales') return hasGstin ? 'TAX INVOICE' : 'BILL OF SUPPLY';
  return VOUCHER_META[voucherType].label.toUpperCase();
}

/** Layout names, so the dialog and the sheet call the same thing the same thing. */
export function layoutName(layout: PrintLayout): string {
  return PRINT_LAYOUTS.find((row) => row.id === layout)?.name ?? 'GST tax invoice';
}
