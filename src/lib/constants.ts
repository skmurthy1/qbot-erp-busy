import type {
  NotificationSettings,
  PlanConfig,
  ReminderRule,
  SubscriptionStatus,
} from '@/types/admin';
import type { VoucherType } from '@/types/erp';
import type { LedgerGroup, Taxability } from '@/types/erp';
import { sealConsolePin } from './credentials';

export const LEDGER_GROUP_LABEL: Record<LedgerGroup, string> = {
  debtor: 'Sundry debtors',
  creditor: 'Sundry creditors',
  sales: 'Sales accounts',
  purchase: 'Purchase accounts',
  cash: 'Cash-in-hand',
  bank: 'Bank accounts',
  gst: 'Duties & taxes',
  expense: 'Expenses',
  income: 'Income',
  asset: 'Fixed assets',
  liability: 'Current liabilities',
  capital: 'Capital account',
  stock: 'Stock-in-hand',
};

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

export const DEMO_OTP = '123456';
export const DEMO_PIN = '9999';
/**
 * J-3 — the seeded CA firm is the only account whose password is printed on its own login screen,
 * and it is printed because it is a published fixture rather than a secret: it opens demo data in
 * this browser and nothing else. Every password a person or a firm actually *issues* is generated,
 * digested, and shown once at the moment of issue — never on a sign-in page.
 */
export const DEMO_FIRM_PASSWORD = 'Vidya@26';
export const DEFAULT_TRIAL_DAYS = 14;
export const INVOICE_GST_RATE = 18;

export const SELLER = {
  name: 'Nexora Softwares',
  address: '2nd Floor, Ledger House, FC Road, Pune 411004',
  gstin: '27AAACN1234M1Z9',
  stateCode: '27',
  email: 'billing@nexorabooks.in',
};

export const DEFAULT_PLANS: PlanConfig[] = [
  {
    tier: 'starter',
    name: 'Starter',
    tagline: 'For owner-run shops finding their rhythm.',
    monthlyPrice: 499,
    yearlyPrice: 4999,
    discountPercent: 17,
    defaultCycle: 'monthly',
    features: [
      '1 business workspace',
      '500 vouchers a month',
      'GST-ready sales & purchase vouchers',
      'Day book and ledgers',
      'WhatsApp payment reminders',
    ],
    highlighted: false,
  },
  {
    tier: 'professional',
    name: 'Professional',
    tagline: 'For growing businesses with a daily day book.',
    monthlyPrice: 999,
    yearlyPrice: 9999,
    discountPercent: 17,
    defaultCycle: 'monthly',
    features: [
      '3 business workspaces',
      'Unlimited vouchers',
      'CGST/SGST and IGST handling',
      'HSN-wise voucher lines',
      'Trial balance and receivables',
      'Priority WhatsApp support',
    ],
    highlighted: false,
  },
  {
    tier: 'enterprise',
    name: 'Enterprise',
    tagline: 'For multi-branch teams and audit-heavy books.',
    monthlyPrice: 1999,
    yearlyPrice: 19999,
    discountPercent: 17,
    defaultCycle: 'yearly',
    features: [
      '10 business workspaces',
      'Multi-user access',
      'Advanced GST reconciliation',
      'Audit trail and data export',
      'Dedicated onboarding',
      'Priority support',
    ],
    highlighted: false,
  },
  {
    tier: 'ca_multi_firm',
    name: 'CA Multi-Firm',
    tagline: 'For practices running many client ledgers at once.',
    monthlyPrice: 2999,
    yearlyPrice: 29999,
    discountPercent: 17,
    defaultCycle: 'yearly',
    features: [
      'Unlimited client firms',
      'Firm-level dashboard',
      'Bulk voucher entry',
      'Client subscription controls',
      'MCA Rule 3-aligned records',
      'Dedicated relationship manager',
    ],
    highlighted: true,
  },
];

export const DEFAULT_RULES: ReminderRule[] = [
  { id: 'rule-before-3', offsetDays: 3, label: '3 days before due', enabled: true },
  { id: 'rule-due', offsetDays: 0, label: 'On the due date', enabled: true },
  { id: 'rule-overdue-2', offsetDays: -2, label: '2 days overdue', enabled: true },
];

export const DEFAULT_TEMPLATE = {
  body:
    'Namaste {client_name}, this is a payment reminder from Nexora Books. Your {plan_name} subscription of {amount} is due on {due_date}. Pay securely via UPI: {payment_link} — Nexora Books',
};

export const DEFAULT_SETTINGS: NotificationSettings = {
  upiId: 'nexora@upi',
  payeeName: 'Nexora Softwares',
  // J-3 — the console opens on DEMO_PIN, which is published sample access, but what the state holds
  // is its digest. `sealConsolePin` salts from a fixed name so a reset gives the same value.
  ...sealConsolePin(DEMO_PIN),
  autoDeactivateExpired: true,
  autoTrialExpiry: true,
  autoReminders: true,
  gracePeriodDays: 0,
};

export const STATUS_META: Record<
  SubscriptionStatus,
  { label: string; tone: 'success' | 'primary' | 'warning' | 'danger' | 'muted' }
> = {
  active: { label: 'Active', tone: 'success' },
  trial: { label: 'Trial', tone: 'primary' },
  expiring: { label: 'Expiring soon', tone: 'warning' },
  expired: { label: 'Expired', tone: 'danger' },
  payment_pending: { label: 'Payment pending', tone: 'danger' },
  deactivated: { label: 'Deactivated', tone: 'muted' },
};

export const STATUS_ORDER: SubscriptionStatus[] = [
  'active',
  'trial',
  'expiring',
  'expired',
  'payment_pending',
  'deactivated',
];

export const VOUCHER_META: Record<
  VoucherType,
  {
    label: string;
    prefix: string;
    shortcut: string;
    posting: boolean;
    inventory: boolean;
  }
> = {
  sales: { label: 'Sales', prefix: 'SAL', shortcut: 'F8', posting: true, inventory: true },
  purchase: { label: 'Purchase', prefix: 'PUR', shortcut: 'F9', posting: true, inventory: true },
  receipt: { label: 'Receipt', prefix: 'RCP', shortcut: 'F6', posting: true, inventory: false },
  payment: { label: 'Payment', prefix: 'PAY', shortcut: 'F5', posting: true, inventory: false },
  contra: { label: 'Contra', prefix: 'CON', shortcut: 'F4', posting: true, inventory: false },
  journal: { label: 'Journal', prefix: 'JV', shortcut: 'F7', posting: true, inventory: false },
  stock_journal: {
    label: 'Stock journal',
    prefix: 'STJ',
    shortcut: 'Alt+F7',
    posting: true,
    inventory: true,
  },
  physical_stock: {
    label: 'Physical stock',
    prefix: 'PHY',
    shortcut: 'Alt+F10',
    posting: true,
    inventory: true,
  },
  credit_note: {
    label: 'Credit note',
    prefix: 'CRN',
    shortcut: 'Ctrl+F8',
    posting: true,
    inventory: true,
  },
  debit_note: {
    label: 'Debit note',
    prefix: 'DBN',
    shortcut: 'Ctrl+F9',
    posting: true,
    inventory: true,
  },
  quotation: {
    label: 'Quotation',
    prefix: 'QTN',
    shortcut: 'Alt+F8',
    posting: false,
    inventory: true,
  },
  delivery_challan: {
    label: 'Delivery challan',
    prefix: 'CHL',
    shortcut: 'Alt+F9',
    posting: false,
    inventory: true,
  },
  receipt_note: {
    label: 'Receipt note',
    prefix: 'RCN',
    shortcut: 'Ctrl+F6',
    posting: false,
    inventory: true,
  },
  purchase_order: {
    label: 'Purchase order',
    prefix: 'PO',
    shortcut: 'Ctrl+F7',
    posting: false,
    inventory: true,
  },
  rejection_in: {
    label: 'Rejection in',
    prefix: 'RJI',
    shortcut: 'Ctrl+F5',
    posting: false,
    inventory: true,
  },
  rejection_out: {
    label: 'Rejection out',
    prefix: 'RJO',
    shortcut: 'Ctrl+F10',
    posting: false,
    inventory: true,
  },
  expense_report: {
    label: 'Expense report',
    prefix: 'EXP',
    shortcut: 'Alt+F6',
    posting: true,
    inventory: false,
  },
  // P-181 — the payroll pair. A Pay Voucher moves money and duty, so it posts; an attendance
  // voucher records days worked, so it sits in the register like a memorandum and never
  // touches the ledger. Only the salary run itself knows the PF/TDS split, which is why the
  // register writes AttendanceRecord rows and this type exists for firms that note a
  // attendance-linked document in the day book the way they did in BUSY.
  payroll: {
    label: 'Payroll',
    prefix: 'PRL',
    shortcut: 'Ctrl+F4',
    posting: true,
    inventory: false,
  },
  attendance: {
    label: 'Attendance',
    prefix: 'ATT',
    shortcut: 'Ctrl+F3',
    posting: false,
    inventory: false,
  },
  memorandum: {
    label: 'Memorandum',
    prefix: 'MEM',
    shortcut: 'Alt+F4',
    posting: false,
    inventory: false,
  },
};

export const VOUCHER_ORDER: VoucherType[] = [
  'sales',
  'purchase',
  'receipt',
  'payment',
  'contra',
  'journal',
  'stock_journal',
  'physical_stock',
  'credit_note',
  'debit_note',
  'quotation',
  'delivery_challan',
  'receipt_note',
  'purchase_order',
  'rejection_in',
  'rejection_out',
  'expense_report',
  'payroll',
  'attendance',
  'memorandum',
];

export const PENDING_VOUCHER_KEY = 'nexora.pendingVoucherType';
/**
 * UI-353 — the day book hands a voucher id to the entry screen so "Alter"
 * reopens the same document instead of starting a blank one. Session storage
 * carries it across the hash navigation; the event lets an already-mounted
 * entry screen pick it up without a reload.
 */
export const PENDING_VOUCHER_ALTER_KEY = 'nexora.pendingVoucherAlter';
export const VOUCHER_ALTER_EVENT = 'nexora:voucher-alter';
export const VOUCHER_TYPE_EVENT = 'nexora:voucher-type';
export const MASTER_ACTION_KEY = 'nexora.masterAction';
export const MASTER_ACTION_EVENT = 'nexora:master-action';
export const ERP_FILTER_EVENT = 'nexora:erp-filter';
export const ERP_VIEW_EVENT = 'nexora:erp-view';

export type MasterAction = 'create' | 'alter' | 'delete';

export const SHORTCUTS = [
  { key: 'F8', label: 'Sales' },
  { key: 'F9', label: 'Purchase' },
  { key: 'F10', label: 'Other vouchers' },
  { key: 'F3', label: 'Company' },
  { key: 'Alt+G', label: 'Go To' },
  { key: 'Ctrl+A', label: 'Accept' },
  { key: 'F1', label: 'Help' },
];

export const SHORTCUT_GROUPS = [
  {
    title: 'Voucher entry',
    items: [
      { key: 'F8', label: 'Sales voucher' },
      { key: 'F9', label: 'Purchase voucher' },
      { key: 'F6', label: 'Receipt voucher' },
      { key: 'F5', label: 'Payment voucher' },
      { key: 'F4', label: 'Contra voucher' },
      { key: 'F7', label: 'Journal voucher' },
      { key: 'F10', label: `Other voucher types (all ${VOUCHER_ORDER.length})` },
      { key: 'Ctrl+F8', label: 'Credit note' },
      { key: 'Ctrl+F9', label: 'Debit note' },
      { key: 'Alt+F7', label: 'Stock journal' },
      { key: 'Alt+F10', label: 'Physical stock' },
      { key: 'Alt+F8', label: 'Quotation' },
      { key: 'Alt+F9', label: 'Delivery challan' },
      { key: 'Ctrl+F6', label: 'Receipt note' },
      { key: 'Ctrl+F7', label: 'Purchase order' },
      { key: 'Ctrl+F5', label: 'Rejection in' },
      { key: 'Ctrl+F10', label: 'Rejection out' },
      { key: 'Alt+F6', label: 'Expense report' },
      { key: 'Ctrl+F4', label: 'Payroll voucher' },
      { key: 'Ctrl+F3', label: 'Attendance record' },
      { key: 'Alt+F4', label: 'Memorandum' },
      { key: 'Insert', label: 'Add a voucher line' },
      { key: 'Backspace', label: 'Remove the last voucher line' },
    ],
  },
  {
    title: 'Date, company and period',
    items: [
      { key: 'F1', label: 'Help and Tally key coverage' },
      { key: 'F2', label: 'Change voucher date' },
      { key: 'Alt+F2', label: 'Change financial period' },
      { key: 'F3', label: 'Company selector' },
      { key: 'Alt+F3', label: 'Company information' },
      { key: 'F11', label: 'Company features' },
      { key: 'F12', label: 'Workspace configuration' },
    ],
  },
  {
    title: 'Masters and reports',
    items: [
      { key: 'Alt+C', label: 'Create a ledger master' },
      { key: 'Alt+A', label: 'Alter a ledger master' },
      { key: 'Alt+D', label: 'Delete a ledger master' },
      { key: 'Alt+F12', label: 'Jump to the screen filter' },
      { key: 'Ctrl+H', label: 'Day book detailed / compact view' },
    ],
  },
  {
    title: 'Navigation and output',
    items: [
      { key: 'Alt+G', label: 'Go To any screen' },
      { key: 'Alt+P', label: 'Print or share a voucher' },
      { key: 'Ctrl+P', label: 'Print or share a voucher' },
      { key: 'Ctrl+Alt+P', label: 'Open the print template designer' },
      { key: 'Ctrl+A', label: 'Accept and post voucher' },
      { key: '?', label: 'Open this shortcut card' },
      { key: 'Esc', label: 'Close the open dialog' },
      { key: 'Tab', label: 'Move through fields' },
    ],
  },
];

export type TallyKeyStatus = 'implemented' | 'demo' | 'not-applicable';

export const TALLY_KEY_AUDIT: {
  key: string;
  action: string;
  status: TallyKeyStatus;
  note?: string;
}[] = [
  { key: 'F1', action: 'Context help and key card', status: 'implemented' },
  { key: 'F2', action: 'Change voucher date', status: 'implemented', note: 'Focused on the voucher screen' },
  { key: 'Alt+F2', action: 'Change financial period', status: 'implemented' },
  { key: 'F3', action: 'Select company', status: 'implemented' },
  { key: 'Alt+F3', action: 'Company information', status: 'implemented' },
  { key: 'F4', action: 'Contra voucher', status: 'implemented' },
  { key: 'F5', action: 'Payment voucher', status: 'implemented' },
  { key: 'F6', action: 'Receipt voucher', status: 'implemented' },
  { key: 'F7', action: 'Journal voucher', status: 'implemented' },
  { key: 'Alt+F7', action: 'Stock journal voucher', status: 'implemented' },
  { key: 'Alt+F10', action: 'Physical stock voucher', status: 'implemented' },
  { key: 'F8', action: 'Sales voucher', status: 'implemented' },
  { key: 'F9', action: 'Purchase voucher', status: 'implemented' },
  { key: 'F10', action: 'Other voucher types', status: 'implemented' },
  {
    key: 'F11',
    action: 'Company features',
    status: 'demo',
    note: 'Read-only view of the features in your Nexora plan',
  },
  {
    key: 'F12',
    action: 'Configuration',
    status: 'demo',
    note: 'Workspace configuration summary; licensing toggles are not simulated',
  },
  { key: 'Alt+C', action: 'Create master', status: 'implemented', note: 'Opens ledger creation in Masters' },
  {
    key: 'Alt+A',
    action: 'Alter master',
    status: 'implemented',
    note: 'Opens a ledger chooser in Masters',
  },
  {
    key: 'Alt+D',
    action: 'Delete master',
    status: 'implemented',
    note: 'Opens a ledger chooser in Masters',
  },
  { key: 'Alt+G', action: 'Go To', status: 'implemented' },
  { key: 'Alt+P', action: 'Print', status: 'implemented', note: 'Recent voucher picker' },
  { key: 'Ctrl+P', action: 'Print', status: 'implemented', note: 'Recent voucher picker' },
  {
    key: 'Alt+F12',
    action: 'Report filters',
    status: 'implemented',
    note: 'Jumps to the filter on Day book, Masters, Ledgers, GST returns, Reports and Statements',
  },
  {
    key: 'Ctrl+H',
    action: 'Change view',
    status: 'implemented',
    note: 'Toggles detailed and compact day book rows',
  },
  { key: 'Ctrl+A', action: 'Accept voucher', status: 'implemented' },
  { key: 'Insert', action: 'Add voucher line', status: 'implemented' },
  { key: 'Backspace', action: 'Remove last voucher line', status: 'implemented' },
  { key: 'Esc', action: 'Close the open dialog', status: 'implemented' },
  { key: 'Tab', action: 'Next field', status: 'implemented' },
  { key: 'Shift+Tab', action: 'Previous field', status: 'implemented' },
  {
    key: 'Ctrl+F8',
    action: 'Credit note',
    status: 'demo',
    note: 'Nexora convenience mapping, not a Tally default',
  },
  {
    key: 'Ctrl+F9',
    action: 'Debit note',
    status: 'demo',
    note: 'Nexora convenience mapping, not a Tally default',
  },
  {
    key: 'Alt+F8',
    action: 'Quotation',
    status: 'demo',
    note: 'Nexora convenience mapping, not a Tally default',
  },
  {
    key: 'Alt+F9',
    action: 'Delivery challan',
    status: 'demo',
    note: 'Nexora convenience mapping, not a Tally default',
  },
  {
    key: 'Ctrl+F6',
    action: 'Receipt note',
    status: 'demo',
    note: 'Goods-in against a challan; no ledger effect until invoiced',
  },
  {
    key: 'Ctrl+F7',
    action: 'Purchase order voucher',
    status: 'demo',
    note: 'Order-class document; mirrors the Orders register on the voucher stack',
  },
  {
    key: 'Ctrl+F5',
    action: 'Rejection in',
    status: 'demo',
    note: 'Rejected goods moving out of a purchase challan',
  },
  {
    key: 'Ctrl+F10',
    action: 'Rejection out',
    status: 'demo',
    note: 'Rejected goods moving back to a customer consignment',
  },
  {
    key: 'Alt+F6',
    action: 'Expense report',
    status: 'demo',
    note: 'Employee claim that posts to the expense ledger',
  },
  {
    // P-056 — BUSY raises its Pay Voucher on Ctrl+F4; here the salary run writes it, and the
    // key is carried so the palette matches what a firm migrating over expects to press.
    key: 'Ctrl+F4',
    action: 'Payroll voucher',
    status: 'implemented',
    note: 'Dr Salaries, Cr PF payable, Cr TDS payable, Cr bank — raised by the salary run',
  },
  {
    // P-181 — the attendance document never posts; the register screen is where the days live.
    key: 'Ctrl+F3',
    action: 'Attendance voucher',
    status: 'implemented',
    note: 'Days-worked record; payroll keeps the live register on the Payroll screen',
  },
  {
    key: 'Alt+F4',
    action: 'Memorandum',
    status: 'demo',
    note: 'Reminder entry; ledger effect is suppressed',
  },
];

export const TALLY_MODULE_GAPS = [
  'Payroll is live, and masters, cost centres, budgets and the fixed-asset register now have their own screens; TDS, interest schemes and multi-currency remain data-model only in this build.',
  'Bank reconciliation, e-way bill and GST portal upload keys have no portal behind them here.',
  'Vouchers can now be altered, deleted (as tombstones), unposted and approved in the books, but the registers do not expose those buttons yet.',
  'Bill-wise allocation and party statutory attributes are stored on the masters; ageing and credit-limit reporting are not surfaced.',
  'F11 feature switches and F12 configuration are now persisted per workspace, but the shortcut screens show them as read-only summaries.',
];

/* ──────────────────────────────────────────────────────────────────────────
 * Masters depth reference data (§16, Appendix C, Appendix D.4, §24.4).
 * These are seed/lookup tables only: no existing export changes shape, and the
 * ledger and cost-centre screens read them instead of hard-coding the lists.
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * P-017 — the counterparty fiscal category (§24.4 "Counterparty class").
 * `gstTable` is the GSTR-1 destination the class routes to and `irn` says whether
 * an IRN is required, which is what the ledger dialog shows beside each choice.
 * The frozen `LedgerAccount` has no reg_type column, so the chosen value is kept
 * in the `xFiscalCategory` extension that `lib/groups.ts` reads.
 */
export const PARTY_FISCAL_CATEGORIES = [
  {
    id: 'registered',
    label: 'Registered',
    gstTable: 'GSTR-1 Table 4 (B2B regular)',
    irn: true,
    note: 'GSTIN present and validated against the state code',
  },
  {
    id: 'unregistered',
    label: 'Unregistered',
    gstTable: 'GSTR-1 Table 6/7 (B2C and unregistered)',
    irn: false,
    note: 'no GSTIN; PAN drives the s.194H check on commission',
  },
  {
    id: 'consumer',
    label: 'Consumer (B2C)',
    gstTable: 'GSTR-1 Table 7 (B2C others)',
    irn: false,
    note: 'summary billing; place of supply comes from the ship-to state',
  },
  {
    id: 'composition',
    label: 'Composition dealer',
    gstTable: 'GSTR-1 Table 6D/6E (composition)',
    irn: false,
    note: 'inward supplies from a composer are not ITC-eligible',
  },
  {
    id: 'uin',
    label: 'UIN holder',
    gstTable: 'GSTR-1 Table 6A/6B (UIN)',
    irn: true,
    note: 'UN, embassy and other UIN-registered counterparties',
  },
  {
    id: 'sez',
    label: 'SEZ (with / without tax)',
    gstTable: 'GSTR-1 Table 6A/6B (SEZ)',
    irn: true,
    note: 'treated as inter-state; the taxability code carries with/without tax',
  },
  {
    id: 'government',
    label: 'Government / Government company',
    gstTable: 'GSTR-1 Table 6C (B2G)',
    irn: true,
    note: 'e-invoice applies irrespective of turnover',
  },
  {
    id: 'eco',
    label: 'ECO (deemed overseas)',
    gstTable: 'GSTR-1 Table 6E (deemed exports)',
    irn: true,
    note: 'DEEO supply against a purchase order (POD)',
  },
] as const;

export type PartyFiscalCategory = (typeof PARTY_FISCAL_CATEGORIES)[number]['id'];

/**
 * P-018 — the statutory flags a party ledger carries. MSMED registration is what
 * turns on the late-payment interest engine (ch 33): a registered supplier is
 * owed interest at three times the bank rate notified under the MSMED Act, so the
 * flag is a master attribute rather than a note.
 */
export const PARTY_STATUTORY_FLAGS = [
  {
    field: 'msmeUdyam',
    label: 'MSME / Udyam registration',
    effect: 'enables the MSMED late-payment interest scheme on the ledger',
  },
  {
    field: 'gstin',
    label: 'GSTIN',
    effect: 'checksum and state-code consistency; decides B2B versus B2C routing',
  },
  {
    field: 'xPan',
    label: 'PAN',
    effect: 'merge refuses across different PANs (§16.3) and feeds TDS (s.194H)',
  },
  {
    field: 'creditLimit',
    label: 'Credit limit',
    effect: 'warn or block at voucher entry per the F12 setting',
  },
  {
    field: 'billwise',
    label: 'Maintain bill-wise workings',
    effect: 'ageing, ledger allocation and interest computation (ch 33)',
  },
  {
    field: 'interestSchemeId',
    label: 'Interest scheme',
    effect: 'the rate, basis and rounding used for a delayed bill',
  },
] as const;

/**
 * P-012 — nature of transaction per ledger line, verbatim from §24.4. The frozen
 * schema stores this as free text on `LedgerAccount.natureOfTransaction`, so the
 * picker is driven by this list rather than an enum.
 */
export const NATURE_OF_TRANSACTION_LABELS = [
  'Purchase',
  'Purchase Non-PC',
  'Capital Purchase',
  'Sales',
  'Sales - Other Connections',
  'Sales - SEZ (with tax)',
  'Sales - SEZ (without tax)',
  'Sales - Export (with tax)',
  'Sales - Export (without tax)',
  'Deemed Export',
  'Credit Note',
  'Debit Note',
  'Advance Received',
  'Advance Paid',
  'ITC',
  'RCM Liability',
  'Inward - ECO',
  'Non-GST',
  'Nil Exempted',
  'Purchase Return',
  'Sale Return',
  'Discount',
  'ISD Inward',
  'ISD Outward',
] as const;

/**
 * P-012 — Appendix D.4: the GSTR-1 B2B nature-of-transaction codes and the
 * internal voucher flag each one maps to. Kept as data so a portal renumbering is
 * a seed change, not a code change (§24.4 closing note).
 */
export const NATURE_OF_TRANSACTION_CODES = [
  {
    code: '1',
    meaning: 'Outward supply to a registered person pursuant to a departmental or court order',
    flag: 'DEPT_ORDER',
  },
  {
    code: '2',
    meaning: 'Supply to a registered person being an export with payment (place of supply within India)',
    flag: 'EXPORT_PAYDOM',
  },
  {
    code: '3',
    meaning: 'Supply to a registered person being an export without payment (place of supply within India)',
    flag: 'EXPORT_NOPAYDOM',
  },
  {
    code: '4',
    meaning: 'Supply to a registered person on the instructions of a third party (bill-to–ship-to)',
    flag: 'BILL_TO_SHIP_TO',
    note: 'requires the third-party GSTIN field (§16.4)',
  },
  { code: '5', meaning: 'B2B others (regular)', flag: 'B2B', default: true },
  {
    code: '6',
    meaning: 'Supply made pursuant to advance received',
    flag: 'AGAINST_ADVANCE',
    note: 'links to the advance voucher (§25.7)',
  },
  {
    code: '7',
    meaning: 'Supply attracting reverse charge (recipient is the supplier by law)',
    flag: 'RCM',
    note: 'forces the self-invoice path (§25.5)',
  },
] as const;

/**
 * P-012 — §24.4 taxability codes 0–13 projected onto the frozen `Taxability`
 * union, so the ledger dialog can store a schema value while showing the statutory
 * code. `internal` is the Appendix D.4 code the engine uses.
 */
export const TAXABILITY_CODES: {
  code: number;
  label: string;
  internal: string;
  taxability: Taxability;
}[] = [
  { code: 0, label: 'Nil', internal: 'NIL', taxability: 'nil-rated' },
  { code: 1, label: 'Non-GST', internal: 'NON_GST', taxability: 'non-gst' },
  { code: 2, label: 'Non-incisive (old 169)', internal: 'EXEMPT', taxability: 'exempt' },
  { code: 3, label: 'Nil but later made taxable', internal: 'NIL', taxability: 'nil-rated' },
  { code: 4, label: 'Exempt but later made taxable', internal: 'EXEMPT', taxability: 'exempt' },
  { code: 5, label: 'Nil-rated export with tax and refund', internal: 'ZERO_RATED', taxability: 'zero-rated' },
  { code: 6, label: 'Zero-rated with tax and refund', internal: 'ZERO_RATED', taxability: 'zero-rated' },
  { code: 7, label: 'Deemed export with tax and refund', internal: 'DEEM', taxability: 'deemed-supply' },
  { code: 8, label: 'Export with tax and refund', internal: 'ZERO_RATED', taxability: 'zero-rated' },
  { code: 9, label: 'Export with LUT / bond', internal: 'ZERO_RATED', taxability: 'zero-rated' },
  { code: 10, label: 'SEZ with tax and refund', internal: 'ZERO_RATED', taxability: 'zero-rated' },
  { code: 11, label: 'SEZ with LUT / bond', internal: 'ZERO_RATED', taxability: 'zero-rated' },
  { code: 12, label: 'Intra-state zero-rated', internal: 'ZERO_RATED', taxability: 'zero-rated' },
  { code: 13, label: 'Deemed sale', internal: 'DEEM', taxability: 'deemed-supply' },
];

/** Appendix D.4 — the internal taxability vocabulary, independent of any source system. */
export const INTERNAL_TAXABILITY_CODES = [
  { code: 'RATE', label: 'Taxable at a rate', taxability: 'taxable' as Taxability },
  { code: 'NIL', label: 'Nil-rated', taxability: 'nil-rated' as Taxability },
  { code: 'EXEMPT', label: 'Exempt', taxability: 'exempt' as Taxability },
  { code: 'NON_GST', label: 'Non-GST', taxability: 'non-gst' as Taxability },
  { code: 'ZERO_RATED', label: 'Zero-rated (export / SEZ)', taxability: 'zero-rated' as Taxability },
  { code: 'DEEM', label: 'Deemed supply', taxability: 'deemed-supply' as Taxability },
  { code: 'RCT', label: 'Reverse charge transaction', taxability: 'taxable' as Taxability },
  { code: 'RPT', label: 'Specified place of supply rule applies', taxability: 'taxable' as Taxability },
  { code: 'ISD', label: 'Input distribution service', taxability: 'taxable' as Taxability },
];

/**
 * P-021 — Appendix C, the voucher type × field matrix, row for row. `localType`
 * is the `VoucherType` this build actually has for that row (null where the type
 * is not modelled), so the Masters screen can show the full matrix with the
 * covered columns marked rather than pretending the master is configurable.
 * Columns keep the Appendix C wording: Numbering A/M/AM, Inv, Bill, Party, GST,
 * Multi and Art. (default print artefact).
 */
export const VOUCHER_TYPE_MASTER: {
  name: string;
  code: string;
  klass: string;
  keys: string;
  numbering: string;
  inv: string;
  bill: string;
  party: string;
  gst: string;
  multi: string;
  artefact: string;
  note: string;
  localType: VoucherType | null;
}[] = [
  {
    name: 'Sales Invoice',
    code: 'SV',
    klass: 'Invoice',
    keys: 'F8 / F7',
    numbering: 'AM',
    inv: 'yes',
    bill: 'yes',
    party: 'yes',
    gst: 'yes',
    multi: 'no (1 party + n items)',
    artefact: 'invoice',
    note: 'Rule 46 particulars mandatory; e-invoice above the threshold (§26); HSN summary feeds GSTR-1 Table 4–6',
    localType: 'sales',
  },
  {
    name: 'POS Sales',
    code: 'PS',
    klass: 'Invoice',
    keys: 'palette',
    numbering: 'A',
    inv: 'yes',
    bill: 'no',
    party: 'optional',
    gst: 'yes',
    multi: 'no',
    artefact: 'pos-receipt',
    note: 'B2C default; no party required; GST summary still emitted (§27 Table 7)',
    localType: null,
  },
  {
    name: 'Purchase Invoice',
    code: 'PI',
    klass: 'Invoice',
    keys: 'F9 / F6',
    numbering: 'AM',
    inv: 'yes',
    bill: 'yes',
    party: 'yes',
    gst: 'yes',
    multi: 'no',
    artefact: 'purchase-bill',
    note: '2B candidate created on save (§29); bill of entry fields for imports; ITC-04 and RCM flags',
    localType: 'purchase',
  },
  {
    name: 'Purchase Order',
    code: 'PO',
    klass: 'Order',
    keys: 'palette',
    numbering: 'AM',
    inv: 'yes',
    bill: 'no',
    party: 'yes',
    gst: 'partial',
    multi: 'no',
    artefact: 'order',
    note: 'non-posting; converts to PI with quantity tracking (§19.8); does not appear in returns',
    localType: 'purchase_order',
  },
  {
    name: 'Sales Order / Quotation',
    code: 'SO / QT',
    klass: 'Order',
    keys: 'palette',
    numbering: 'AM',
    inv: 'yes',
    bill: 'no',
    party: 'yes',
    gst: 'partial',
    multi: 'no',
    artefact: 'order',
    note: 'delivery challan can arise from SO; e-invoice for certain SO/DS cases (§26.6)',
    localType: 'quotation',
  },
  {
    name: 'Delivery Challan',
    code: 'DC',
    klass: 'Invoice',
    keys: 'palette',
    numbering: 'AM',
    inv: 'yes',
    bill: 'no',
    party: 'yes',
    gst: 'yes',
    multi: 'no',
    artefact: 'challan',
    note: 'stock move without tax liability unless job work/supply; EWB applies; ITC-04 for job work (§19.9)',
    localType: 'delivery_challan',
  },
  {
    name: 'Receipt',
    code: 'RC',
    klass: 'Receipt',
    keys: 'F6 / F5',
    numbering: 'AM',
    inv: 'no',
    bill: 'yes',
    party: 'yes',
    gst: 'limited',
    multi: 'yes',
    artefact: 'receipt',
    note: 'advance receipt triggers GST liability on advance (§25.7); cheque/PDC path (§21.4)',
    localType: 'receipt',
  },
  {
    name: 'Payment',
    code: 'PM',
    klass: 'Payment',
    keys: 'F5 / F4',
    numbering: 'AM',
    inv: 'no',
    bill: 'yes',
    party: 'yes',
    gst: 'limited',
    multi: 'yes',
    artefact: 'payment',
    note: 'TDS deduction panel appears here for section-withholding (§30.1, UI-601); bank columns and mode',
    localType: 'payment',
  },
  {
    name: 'Contra',
    code: 'CR',
    klass: 'Bank/Cash',
    keys: 'F4',
    numbering: 'AM',
    inv: 'no',
    bill: 'no',
    party: 'no',
    gst: 'no',
    multi: 'no (bank↔cash)',
    artefact: 'contra',
    note: 'cash-withdrawal case; does not affect P&L; appears in cash-flow (§23.5)',
    localType: 'contra',
  },
  {
    name: 'Bank Allocation / Cheque printing',
    code: 'BA',
    klass: 'Bank/Cash',
    keys: 'palette',
    numbering: 'A',
    inv: 'no',
    bill: 'indirect',
    party: 'yes',
    gst: 'no',
    multi: 'yes',
    artefact: '—',
    note: 'allocates an instrument number to an existing receipt/payment (§21.2); no new posting',
    localType: null,
  },
  {
    name: 'Journal',
    code: 'JR',
    klass: 'Journal',
    keys: 'F7',
    numbering: 'AM',
    inv: 'optional',
    bill: 'optional',
    party: 'no',
    gst: 'yes (RCM/reversal)',
    multi: 'yes',
    artefact: 'journal',
    note: 'the engine for ITC reversals (§29.6), accruals, depreciation and corrections; the RCM self-invoice from 1 Jan 2027 (§26.5) needs the GST panel on this type',
    localType: 'journal',
  },
  {
    name: 'Debit Note',
    code: 'DN',
    klass: 'Credit/Debit Note',
    keys: 'palette',
    numbering: 'AM',
    inv: 'optional',
    bill: 'yes',
    party: 'yes',
    gst: 'yes',
    multi: 'no',
    artefact: 'dn',
    note: 's.34 increase; appears in GSTR-1 Table 9B; amendment clock applies (§28.5)',
    localType: 'debit_note',
  },
  {
    name: 'Credit Note',
    code: 'CN',
    klass: 'Credit/Debit Note',
    keys: 'palette',
    numbering: 'AM',
    inv: 'optional',
    bill: 'yes',
    party: 'yes',
    gst: 'yes',
    multi: 'no',
    artefact: 'cn',
    note: 's.34(2)/(3) conditions and the 1-year/30-Sep limit surface as validation, not prose (§25.6, §29.4)',
    localType: 'credit_note',
  },
  {
    name: 'Capital Account (drawings / introduction)',
    code: 'CA',
    klass: 'Journal',
    keys: 'palette',
    numbering: 'AM',
    inv: 'no',
    bill: 'no',
    party: 'no',
    gst: 'no',
    multi: 'yes',
    artefact: 'journal',
    note: 'equity movements; blocked from a Current Assets context even though Tally permits it (§16.1 note)',
    localType: null,
  },
  {
    name: 'Pay Voucher',
    code: 'PV',
    klass: 'Payment',
    keys: 'palette',
    numbering: 'AM',
    inv: 'no',
    bill: 'no',
    party: 'employee',
    gst: 'no',
    multi: 'yes',
    artefact: 'payslip',
    note: 'generated by the payroll run (§31.5), not typed; s.192 and PF/ESI splits land here',
    localType: null,
  },
  {
    name: 'Advance Voucher',
    code: 'ADV',
    klass: 'Invoice',
    keys: 'palette',
    numbering: 'AM',
    inv: 'no',
    bill: 'yes',
    party: 'yes',
    gst: 'yes',
    multi: 'no',
    artefact: 'advance',
    note: 'advance receipt/invoice triggers GST on advance (§25.7) and IRN for certain advances (§26.5)',
    localType: null,
  },
  {
    name: 'Rejection In',
    code: 'RI',
    klass: 'Purchase',
    keys: 'palette',
    numbering: 'AM',
    inv: 'yes',
    bill: 'yes',
    party: 'yes',
    gst: 'yes',
    multi: 'no',
    artefact: 'debit-note',
    note: 'purchase return; ITC reversal tied to the original 2B match (§29.5)',
    localType: 'rejection_in',
  },
  {
    name: 'Stock Journal',
    code: 'SJ',
    klass: 'Journal (stock)',
    keys: 'palette',
    numbering: 'AM',
    inv: 'yes',
    bill: 'no',
    party: 'no',
    gst: 'conditional',
    multi: 'yes (qty-only)',
    artefact: 'stock-journal',
    note: 'transfer / issue / wastage; value-neutral unless a rate is given; free-item and inter-godown rules (§19.5)',
    localType: 'stock_journal',
  },
  {
    name: 'Physical Stock (attendance)',
    code: 'PSV',
    klass: 'Journal (stock)',
    keys: 'palette',
    numbering: 'M (ref only)',
    inv: 'yes',
    bill: 'no',
    party: 'no',
    gst: 'no',
    multi: 'yes',
    artefact: '—',
    note: 'counts, not an accounting entry; creates variance stock journals after approval (§19.10)',
    localType: 'physical_stock',
  },
  {
    name: 'Manufacturing Journal',
    code: 'MJ',
    klass: 'Journal (stock)',
    keys: 'palette',
    numbering: 'AM',
    inv: 'yes',
    bill: 'no',
    party: 'no',
    gst: 'conditional',
    multi: 'yes',
    artefact: '—',
    note: 'BOM consumption / output; T3 in the register (R4)',
    localType: null,
  },
  {
    name: 'Job Work In / Out (challan)',
    code: 'JWI / JWO',
    klass: 'Invoice (stock)',
    keys: 'palette',
    numbering: 'AM',
    inv: 'yes',
    bill: 'no',
    party: 'yes',
    gst: 'yes (RCM)',
    multi: 'no',
    artefact: 'challan',
    note: 'feeds ITC-04 (§27) with the 1-year/3-year return clocks and the RCM liability split (§25.5)',
    localType: null,
  },
  {
    name: 'Expense (small payment)',
    code: 'EXP',
    klass: 'Payment',
    keys: 'palette',
    numbering: 'AM',
    inv: 'no',
    bill: 'no',
    party: 'optional',
    gst: 'yes (blocked credit)',
    multi: 'yes',
    artefact: 'expense',
    note: 'a business-convenience wrapper over Payment; §40-blocked categories flagged at entry (§29.2)',
    localType: 'expense_report',
  },
  {
    name: 'Opening Balance',
    code: 'OB',
    klass: 'Journal',
    keys: 'setup',
    numbering: 'A (system)',
    inv: 'yes (stock)',
    bill: 'yes',
    party: 'yes',
    gst: 'no',
    multi: 'yes',
    artefact: '—',
    note: 'only allowed on/before FY start; the migration path writes through the same voucher type (§47.4)',
    localType: null,
  },
  {
    name: 'Year Close / Profit & Loss transfer',
    code: 'YC',
    klass: 'Journal',
    keys: '§23.7',
    numbering: 'A (system)',
    inv: 'yes (closing stock)',
    bill: 'no',
    party: 'no',
    gst: 'no',
    multi: 'yes',
    artefact: '—',
    note: 'one voucher per FY, reversible only by an authorised actor with a reason; blocks reopen of a filed period',
    localType: null,
  },
  {
    name: 'Reversal (auto-generated)',
    code: 'RV',
    klass: 'Journal',
    keys: 'derived',
    numbering: 'A (system)',
    inv: 'no',
    bill: 'no',
    party: 'source-linked',
    gst: 'yes',
    multi: 'yes',
    artefact: 'journal',
    note: 'the single legal way to undo a locked voucher (§17.4); references the source and carries the reason code',
    localType: null,
  },
  {
    name: 'Custom type (firm-defined)',
    code: '—',
    klass: 'inherits',
    keys: '—',
    numbering: 'AM',
    inv: 'inherits',
    bill: 'inherits',
    party: 'inherits',
    gst: 'inherits',
    multi: 'inherits',
    artefact: 'inherits',
    note: 'created by picking a base behaviour pack; the UI cannot create a type whose columns contradict its class (§17.3)',
    localType: null,
  },
];

/**
 * P-021 — the schema types with no Appendix C row. Recorded so the voucher-type
 * tab can say so plainly instead of inventing a row: this build has no per-type
 * configuration storage, so the matrix above is reference data.
 */
export const VOUCHER_TYPES_WITHOUT_APPENDIX_C: VoucherType[] = [
  'receipt_note',
  'rejection_out',
  'memorandum',
];

/** §16.3 — the hygiene operations the masters panel exposes, with their controls. */
export const MASTER_HYGIENE_OPERATIONS = [
  {
    id: 'rename',
    label: 'Rename',
    behaviour: 'vouchers keep the reference by id, so a rename is free',
    control: 'the old name is kept as an alias so entry still resolves it (P-219)',
  },
  {
    id: 'merge',
    label: 'Merge',
    behaviour: 'postings, opening balance and attachments re-point to the target; the source is inactivated',
    control: 'refused when the two GSTINs or PANs differ; preview and an audit line (§16.3)',
  },
  {
    id: 'alias',
    label: 'Alias',
    behaviour: 'extra names that resolve on entry without changing the legal name',
    control: 'alias list is shown in the picker and in alter (§16.2 Identity)',
  },
  {
    id: 'inactivate',
    label: 'Inactivate',
    behaviour: 'hidden from pickers, retained in reports, re-activatable',
    control: 'the only sanctioned “delete” for a master that has postings',
  },
  {
    id: 'delete',
    label: 'Delete',
    behaviour: 'allowed only when zero postings reference the master',
    control: 'the refusal names what is holding it (§16.3)',
  },
] as const;

/** P-011 — opening balance is always a dated entry, never a silent field (SPEC-121). */
export const LEDGER_OPENING_NOTE =
  'The opening balance writes a dated opening journal against the ledger, so an as-on date inside the year still lands in the right period and the balance sheet ties (§16.2 Opening, SPEC-121).';

/** P-019 — address capacity stated by §16.2 Address. */
export const MAX_SHIPPING_ADDRESSES = 10;

/** P-020 — the bank account types UI-105 distinguishes; OD/CC unlock interest. */
export const BANK_ACCOUNT_TYPES = [
  { id: 'current', label: 'Current', unlocksInterest: false },
  { id: 'savings', label: 'Savings', unlocksInterest: false },
  { id: 'od', label: 'Overdraft (OD)', unlocksInterest: true },
  { id: 'cc', label: 'Cash credit (CC)', unlocksInterest: true },
] as const;

