// Domain types shared by the engine, the DB projections and the UI.
// Kept deliberately close to the prototype's vocabulary so the blueprint's
// reuse verdicts (keep / lift-and-shift / rewrite) stay traceable.

export type LedgerGroup =
  | 'debtor'
  | 'creditor'
  | 'sales'
  | 'purchase'
  | 'cash'
  | 'bank'
  | 'gst'
  | 'expense'
  | 'income'
  | 'asset'
  | 'liability'
  | 'capital'
  | 'stock';

export const LEDGER_GROUPS: LedgerGroup[] = [
  'debtor',
  'creditor',
  'bank',
  'cash',
  'expense',
  'income',
  'asset',
  'liability',
  'capital',
  'sales',
  'purchase',
  'gst',
  'stock',
];

export const LEDGER_GROUP_LABEL: Record<LedgerGroup, string> = {
  debtor: 'Sundry debtors',
  creditor: 'Sundry creditors',
  sales: 'Sales accounts',
  purchase: 'Purchase accounts',
  cash: 'Cash-in-hand',
  bank: 'Bank accounts',
  gst: 'Duties & taxes',
  expense: 'Indirect expenses',
  income: 'Other income',
  asset: 'Fixed assets',
  liability: 'Current liabilities',
  capital: 'Capital account',
  stock: 'Stock-in-hand',
};

export const GROUP_NATURE: Record<LedgerGroup, 'assets' | 'liabilities' | 'income' | 'expenses'> = {
  debtor: 'assets',
  creditor: 'liabilities',
  sales: 'income',
  purchase: 'expenses',
  cash: 'assets',
  bank: 'assets',
  gst: 'liabilities',
  expense: 'expenses',
  income: 'income',
  asset: 'assets',
  liability: 'liabilities',
  capital: 'liabilities',
  stock: 'assets',
};

/** Tally-like voucher types. The eight posting types are live in R1;
 *  order types exist in the type system so the envelope is stable. */
export type VoucherType =
  | 'sales'
  | 'purchase'
  | 'receipt'
  | 'payment'
  | 'contra'
  | 'journal'
  | 'credit_note'
  | 'debit_note'
  | 'stock_journal'
  | 'quotation'
  | 'delivery_challan';

export const VOUCHER_META: Record<
  VoucherType,
  { label: string; prefix: string; shortcut: string; posting: boolean; inventory: boolean; gst: boolean }
> = {
  sales: { label: 'Sales', prefix: 'SAL', shortcut: 'F8', posting: true, inventory: true, gst: true },
  purchase: { label: 'Purchase', prefix: 'PUR', shortcut: 'F9', posting: true, inventory: true, gst: true },
  receipt: { label: 'Receipt', prefix: 'RCP', shortcut: 'F6', posting: true, inventory: false, gst: false },
  payment: { label: 'Payment', prefix: 'PAY', shortcut: 'F5', posting: true, inventory: false, gst: false },
  contra: { label: 'Contra', prefix: 'CON', shortcut: 'F4', posting: true, inventory: false, gst: false },
  journal: { label: 'Journal', prefix: 'JV', shortcut: 'F7', posting: true, inventory: false, gst: false },
  credit_note: { label: 'Credit note', prefix: 'CRN', shortcut: 'Ctrl+F8', posting: true, inventory: true, gst: true },
  debit_note: { label: 'Debit note', prefix: 'DBN', shortcut: 'Ctrl+F9', posting: true, inventory: true, gst: true },
  stock_journal: { label: 'Stock journal', prefix: 'STJ', shortcut: 'Alt+F7', posting: true, inventory: true, gst: false },
  quotation: { label: 'Quotation', prefix: 'QTN', shortcut: 'Alt+F8', posting: false, inventory: true, gst: false },
  delivery_challan: { label: 'Delivery challan', prefix: 'CHL', shortcut: 'Alt+F9', posting: false, inventory: true, gst: false },
};

export const GST_POSTING_TYPES: VoucherType[] = ['sales', 'purchase', 'credit_note', 'debit_note'];

export type Taxability = 'RATE' | 'NIL' | 'EXEMPT' | 'NON_GST' | 'ZERO_RATED';

export type RegistrationType = 'regular' | 'composition' | 'unregistered' | 'consumer';

export type Role = 'ca_admin' | 'ca_staff' | 'firm_owner' | 'firm_accountant' | 'firm_viewer';

export const ROLE_LABEL: Record<Role, string> = {
  ca_admin: 'CA admin (super login)',
  ca_staff: 'CA staff',
  firm_owner: 'Firm owner',
  firm_accountant: 'Accountant',
  firm_viewer: 'Viewer (read-only)',
};

export function canWrite(role: Role): boolean {
  return role !== 'firm_viewer';
}

export type ISODate = string; // YYYY-MM-DD

export interface TaxLine {
  taxable: number;
  gstRate: number;
  cessRate: number;
  taxability: Taxability;
}

export interface VoucherTaxTotals {
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  rawTotal: number;
  total: number;
  roundOff: number;
}
