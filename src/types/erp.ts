import type { ISODate, ISODateTime } from './admin';

export type VoucherType =
  | 'sales'
  | 'purchase'
  | 'receipt'
  | 'payment'
  | 'contra'
  | 'journal'
  | 'stock_journal'
  | 'physical_stock'
  | 'credit_note'
  | 'debit_note'
  | 'quotation'
  | 'delivery_challan'
  | 'receipt_note'
  | 'purchase_order'
  | 'rejection_in'
  | 'rejection_out'
  | 'expense_report'
  /**
   * P-181 — the two payroll documents BUSY and Tally keep in the same voucher-type
   * registry as the trading ones. `payroll` is the Pay Voucher a salary run raises
   * (P-056): it posts, because salary money really leaves the business. `attendance`
   * is a record of days worked, so it never touches the ledger — a mark-and-read
   * register entry, in the same class as a memorandum.
   */
  | 'payroll'
  | 'attendance'
  | 'memorandum';

export interface VoucherLine {
  ledgerName: string;
  taxable: number;
  gstRate: number;
  stockItemId?: string;
  quantity?: number;
  rate?: number;
  unit?: string;
  hsn?: string;
  /** The item description printed under the item name — distinct from the line note. */
  description?: string;
  godown?: string;
  batchNumber?: string;
  mfgDate?: ISODate;
  expDate?: ISODate;
  serialNumbers?: string[];
  narration?: string;
  costCentreId?: string;
  /** P-036 — a line booked to a project; the voucher-level tag covers the whole entry. */
  projectId?: string;
  discount?: number;
  foreignAmount?: number;
}

/**
 * P-179 — where a cheque can be cashed. Tally and BUSY both carry this on the
 * instrument, and a client's banker asks about it: `at-par` clears anywhere,
 * `at-holder` is payable only at the holder's branch, `not-at-all` must go
 * through the home branch, and `bearer`/`endorsement` change who may present it.
 */
export type ChequePayableAt = 'at-par' | 'at-holder' | 'not-at-all' | 'bearer' | 'endorsement';

/**
 * P-179 — the reason a cheque came back, in the words the return memo uses.
 * `stop-payment` is here too because a cheque stopped before clearing returns
 * with the same memo, and the reason decides whether the party still owes.
 */
export type ChequeReturnCode =
  | 'funds-insufficient'
  | 'signature-mismatch'
  | 'stop-payment'
  | 'account-closed'
  | 'other';

/**
 * P-179 — the clearing states an instrument moves through. The older three
 * (`pending` / `cleared` / `bounced`) keep their names so records already saved
 * still read; `presented`, `stopped` and `cancelled` are the states a bank book
 * needs and that the register now shows. `stale` is never stored — the register
 * derives it 91 days past the cheque date, because staleness is a property of
 * the calendar rather than of anything the operator did.
 */
export type ChequeClearingStatus =
  | 'pending'
  | 'presented'
  | 'cleared'
  | 'bounced'
  | 'stopped'
  | 'cancelled';

export interface ChequeRef {
  number: string;
  date: ISODate;
  status?: ChequeClearingStatus;
  /** P-179 — how the instrument is payable; defaults to at-par when unset. */
  payableAt?: ChequePayableAt;
  /** P-179 — the date the bank actually effects it, which is the BRS date, not a second posting. */
  bankDate?: ISODate;
  /** P-179 — the day it was sent for clearing. */
  presentedAt?: ISODate;
  /** P-179 — free-text reason captured for a stop-pay, a bounce or a cancellation. */
  reason?: string;
  /** P-179 — the return memo code, kept separate so the bounce report can group it. */
  reasonCode?: ChequeReturnCode;
  /** P-179 — when and by whom the last transition was recorded, for the audit trail. */
  actedAt?: ISODateTime;
  actedBy?: string;
  /** P-179 — the retired number this instrument replaces, set by a re-issue. */
  reissuedFrom?: string;
  /**
   * P-179 / §21.4 — the journal that put the money back on the party when the
   * instrument bounced. Kept so a second bounce action cannot post the reversal twice.
   */
  reversalVoucherId?: string;
}

export type SupplyType = 'intra' | 'inter' | 'export' | 'sez';

export interface EWayBill {
  number: string;
  vehicle: string;
  validUntil: ISODate;
  generatedAt: ISODateTime;
  /**
   * P-142 — the distance the goods travel. Rule 138A derives the validity from it,
   * so a bill generated without one falls back to the single-day default and the
   * screen says so rather than inventing a longer run.
   */
  distanceKm?: number;
  /** Part II updates, newest last: a longer leg or a change of vehicle mid-journey. */
  extensions?: EWayBillExtension[];
  cancelledAt?: ISODateTime;
  cancelReason?: string;
  cancelRemarks?: string;
}

/** One Part II entry — either an extension of validity or a change of conveyance. */
export interface EWayBillExtension {
  at: ISODateTime;
  validUntil: ISODate;
  reason: string;
  vehicle?: string;
  distanceKm?: number;
  actor?: string;
}

/**
 * P-140 — the acknowledgement the IRP returns for an e-invoice. Only `irn` and
 * `ackNumber` reach the printed invoice; the cancel fields exist because the
 * portal lets an entry be withdrawn and the reason becomes part of the record.
 */
export interface EInvoiceAck {
  irn: string;
  ackNumber: string;
  generatedAt: ISODateTime;
  cancelledAt?: ISODateTime;
  cancelReason?: string;
  cancelRemarks?: string;
}

/**
 * P-143 — several invoices moving on one vehicle under one number. The set is its
 * own document: cancelling an invoice does not cancel the set, and the set's
 * validity is the longest of its members.
 */
export interface EWayBillSet {
  id: string;
  clientId: string;
  number: string;
  from: ISODate;
  to: ISODate;
  partyName: string;
  partyGstin: string;
  vehicle: string;
  voucherIds: string[];
  totalValue: number;
  validUntil: ISODate;
  generatedAt: ISODateTime;
  cancelledAt?: ISODateTime;
  cancelReason?: string;
}

/** Lifecycle state of a voucher. Only 'posted' rows carry ledger entries. */
export type VoucherStatus = 'draft' | 'approval' | 'posted' | 'unposted';

/** GST treatment of a ledger, used by the return and e-invoice work-streams. */
export type Taxability =
  | 'taxable'
  | 'zero-rated'
  | 'nil-rated'
  | 'exempt'
  | 'deemed-supply'
  | 'non-gst';

export type ClassOfSupply = 'goods' | 'services' | 'both';

/** A billed-to / shipped-to pair held on a party master. */
export interface PartyAddress {
  id: string;
  kind: 'billing' | 'shipping';
  line1: string;
  line2?: string;
  city?: string;
  stateCode: string;
  gstin?: string;
  contact?: string;
}

/** Bank-specific attributes for a bank ledger (cheque book and signatory control). */
export interface BankAccountDetail {
  bankName?: string;
  accountNo?: string;
  ifsc?: string;
  chequeBookStart?: string;
  signatory?: string;
}

/** How a receipt/payment/credit-note/debit-note consumes open invoices. */
export interface BillAllocation {
  billType: 'invoice' | 'on-account' | 'advance';
  refNumber: string;
  refDate: ISODate;
  amount: number;
}

export interface VoucherHistoryEntry {
  at: ISODateTime;
  by: string;
  /**
   * `submitted` is its own action because putting an entry into the approval queue changes its
   * state, not its money. Counting it among alterations would make the heaviest users of
   * maker-checker look like the firm's worst editors (P-105).
   */
  action:
    | 'created'
    | 'altered'
    | 'submitted'
    | 'unposted'
    | 'reposted'
    | 'deleted'
    | 'approved'
    | 'rejected';
  detail: string;
}

export interface VoucherAttachment {
  id: string;
  /** The stored intake file this row links to; absent on a legacy metadata-only row. */
  fileId?: string;
  name: string;
  mime: string;
  size: number;
  dataUrl?: string;
  addedAt: ISODateTime;
  addedBy: string;
}

export interface ApprovalRecord {
  requestedAt: ISODateTime;
  requestedBy: string;
  decidedAt?: ISODateTime;
  decidedBy?: string;
  decision?: 'approved' | 'rejected';
  comment?: string;
}

export interface CurrencyRef {
  code: string;
  rate: number;
  foreignAmount: number;
  /**
   * P-189 — the amount the other party still owes or is owed, in the original
   * currency. A settlement reduces this, so the realised exchange difference is
   * settled × (booking rate − settlement rate) without waiting for an invoice
   * allocation to be typed.
   */
  outstandingForeign?: number;
}

/**
 * P-188 — a currency the company is allowed to trade in. The rupee is always
 * present and always the base: the books, GST and every report read `Voucher.lines`
 * in rupees, and the currency terms are carried alongside them on `Voucher.currency`.
 */
export interface CurrencyMaster {
  code: string;
  name: string;
  symbol: string;
}

/**
 * P-188 / P-189 — one standard rate published for one date. Realisation and
 * year-end revaluation look up the newest point that is not after the day being
 * valued, so a rate revision never restates a voucher that is already booked.
 */
export interface FxRate {
  code: string;
  date: ISODate;
  rate: number;
}

/**
 * P-073 — one additional cost of purchase: freight, cartage, insurance, clearing,
 * customs. The charge stays an ordinary expense in the books. What the record adds is
 * the apportionment of it across the items on that bill, which is what turns the
 * invoice rate into the landed rate.
 */
export interface LandedCharge {
  id: string;
  ledgerName: string;
  description: string;
  amount: number;
  /** Set when the charge was lifted from a line already keyed on the purchase bill. */
  fromVoucherLine?: number;
}

/** P-073 — how the charge pool is spread across the items on the bill. */
export type LandedBasis = 'value' | 'quantity' | 'weight' | 'equal';

/**
 * P-073 — the allocation as saved. It is stored rather than recomputed on read so a
 * later edit to the purchase bill cannot silently restate a cost that has already been
 * reported; `total` is kept in step with `charges` by the reducer.
 */
export interface LandedCost {
  id: string;
  clientId: string;
  number: string;
  date: ISODate;
  purchaseVoucherId: string;
  basis: LandedBasis;
  charges: LandedCharge[];
  total: number;
  /** itemId → weight, used by the weight basis only; else it falls back to value. */
  weights?: Record<string, number>;
  note?: string;
  /** `posted` once the reclassification journal has been raised against the record. */
  status: 'recorded' | 'posted';
  journalVoucherIds?: string[];
  createdAt: ISODateTime;
}

/**
 * P-072 — the default accounting entry for a voucher type, the table BUSY keeps under
 * Default Accounting Entries in F12. The entry screen pre-fills from it and the
 * operator overrides on the voucher, so a default never posts anything by itself.
 */
export interface VoucherDefaultAllocation {
  voucherType: VoucherType;
  debitLedger: string;
  creditLedger: string;
  costCentreId?: string;
  narration?: string;
}

/**
 * P-071 — one voucher type inside a class, locked to the heads the class allows. Only the
 * three types whose heads the operator types may appear here: contra, journal and the
 * expense report. A sales voucher's entry comes from its party, items and tax, so there is
 * nothing in it a class could hold fixed without breaking the posting the engine computes.
 */
export interface VoucherClassLine {
  voucherType: VoucherType;
  debitLedger: string;
  creditLedger: string;
  /** Typed into the narration when the class is picked; still editable on the voucher. */
  narration?: string;
}

/**
 * P-071 — a voucher class, BUSY's F11 > Voucher class. A company names a desk ("Cash counter",
 * "Office expenses") and pins it to the few types it may raise, on heads the owner set. The
 * entry screen offers only those types for that class and locks the heads; the store refuses
 * a voucher that claims the class but posts outside it, so the restriction does not depend on
 * which screen happened to be open.
 */
export interface VoucherClass {
  id: string;
  name: string;
  /** Who the class is for — shown beside the picker so an operator knows whose desk it is. */
  note?: string;
  lines: VoucherClassLine[];
}

export interface TdsDeduction {
  id: string;
  section: string;
  rate: number;
  base: number;
  amount: number;
  deducteeName: string;
  deducteePan: string;
  quarter: string;
  natureOfPayment?: string;
}

export interface TdsChallan {
  id: string;
  bsr: string;
  cin: string;
  depositDate: ISODate;
  head: string;
  quarter: string;
  amount: number;
  ledgerName?: string;
}

export interface CostCentre {
  id: string;
  name: string;
  category?: string;
  notes?: string;
}

/** P-036 — the states a project moves through. Closed rows keep their numbers for the record. */
export type ProjectStatus = 'open' | 'on-hold' | 'closed';

/** P-036 — one piece of work under a project, with who owns it and when it is due. */
export interface ProjectTask {
  id: string;
  title: string;
  owner?: string;
  dueDate?: ISODate;
  done: boolean;
  doneAt?: ISODateTime;
  notes?: string;
}

/**
 * P-036 — a job with its own money. A project is an attribute of a posting, like a cost
 * centre, so its revenue and cost are read off the vouchers booked against it and never
 * typed on the project row: `budgetRevenue` / `budgetCost` are the plan the figures are
 * compared with, and the profitability screen shows both sides.
 */
export interface Project {
  id: string;
  name: string;
  customerName?: string;
  manager?: string;
  from: ISODate;
  to?: ISODate;
  /** What the job was sold for. */
  budgetRevenue?: number;
  /** What it was expected to cost. */
  budgetCost?: number;
  status: ProjectStatus;
  tasks: ProjectTask[];
  notes?: string;
}

/**
 * P-185 — what the firm does when an entry crosses the line. The four modes are BUSY's §32.1
 * set, and they are deliberately different verbs: `warn` tells the operator and lets them
 * continue, `approve` holds the voucher in the maker-checker queue for someone else to release,
 * `block` refuses the save. `none` is a budget kept for reporting only, which is the honest
 * setting for a projection the firm has not committed to.
 */
export type BudgetControl = 'none' | 'warn' | 'approve' | 'block';

/**
 * P-185 — a budget is a request until someone with authority releases it. `proposed` binds
 * nothing; `approved` is the number spend is measured against; `rejected` keeps the asking on
 * record without ever becoming a limit.
 */
export type BudgetStatus = 'proposed' | 'approved' | 'rejected';

/** P-185 — a change to a live budget waits here until it is released, never on the live row. */
export interface BudgetProposal {
  limit: number;
  control?: BudgetControl;
  alertPercent?: number;
  note?: string;
  requestedBy: string;
  requestedAt: ISODateTime;
}

export interface Budget {
  id: string;
  name: string;
  from: ISODate;
  to: ISODate;
  ledgerName?: string;
  groupName?: string;
  costCentreId?: string;
  limit: number;
  alertPercent: number;
  /** P-185 — §32.1 mode; an older row with no mode warns, because that is what it always did. */
  control?: BudgetControl;
  /** P-185 — absent means approved, so a budget written before this flow existed still binds. */
  status?: BudgetStatus;
  requestedBy?: string;
  requestedAt?: ISODateTime;
  decidedBy?: string;
  decidedAt?: ISODateTime;
  decisionNote?: string;
  /** P-185 — the limit the released proposal replaced, so the approval shows the delta. */
  previousLimit?: number;
  /** P-185 — a revision sitting in front of the approver; the live `limit` still binds. */
  proposed?: BudgetProposal;
}

export interface DepreciationEntry {
  year: string;
  opening: number;
  charge: number;
  closing: number;
  method: 'slm' | 'wdv';
  posted?: boolean;
}

export interface FixedAsset {
  id: string;
  name: string;
  category: string;
  purchaseDate: ISODate;
  cost: number;
  salvageValue: number;
  usefulYears: number;
  method: 'slm' | 'wdv';
  block?: string;
  depreciation: DepreciationEntry[];
  ledgerName?: string;
}

export interface InterestScheme {
  id: string;
  name: string;
  mode: 'simple' | 'compound';
  rate: number;
  basis: 365 | 360;
  rounding: 'monthly' | 'daily';
  appliesTo: 'receivable' | 'payable' | 'both';
  minDueDays: number;
}

export interface PeriodLock {
  mode: 'none' | 'periodic' | 'permanent' | 'editorial';
  tillDate?: ISODate;
}

/** F11 feature switches. Read by the voucher screens, GST views and masters. */
export interface CompanyFeatures {
  accounting: boolean;
  inventory: boolean;
  gst: boolean;
  orders: boolean;
  payroll: boolean;
  eInvoice: boolean;
  eWayBill: boolean;
  multiCurrency: boolean;
  costCentres: boolean;
  budgets: boolean;
  fixedAssets: boolean;
  tds: boolean;
  interest: boolean;
  billwise: boolean;
}

/** F12 voucher-entry configuration for the workspace. */
export interface CompanyConfig {
  entryMode: 'accounting' | 'inventory';
  numbering: 'automatic' | 'manual' | 'preserve';
  warnDuplicate: boolean;
  blockNegativeStock: boolean;
  blockExpiryStock: boolean;
  showBalancesUnderCursor: boolean;
  printCopies: number;
  defaultNarration: string;
  creditOverrideRole?: string;
  /**
   * P-007 — the currency the books are kept in. Every amount on every screen is
   * shown in it, the forex table quotes against it, and a voucher raised in anything
   * else converts into it. It may only change while the books are empty, because the
   * postings already made are carried in the old base.
   */
  baseCurrency: string;
  /** P-007 — decimal places an amount may carry, 0 to 3. Tally's "paise rounding" off means 2. */
  amountDecimals: number;
}

/**
 * P-211 / UI-713 — the roles a company can hand out. Tally ships these as
 * predefined roles; the closest local reading is owner, manager, accountant,
 * data entry, cashier and read-only auditor.
 */
export type OperatorRole =
  | 'owner'
  | 'manager'
  | 'accountant'
  | 'data_entry'
  | 'cashier'
  | 'auditor';

/** P-210 / UI-712 — the rights a role or an override can carry. */
export type Permission =
  | 'voucher.create'
  | 'voucher.alter'
  | 'voucher.delete'
  | 'voucher.post'
  | 'voucher.approve'
  | 'payment.approve'
  | 'requisition.approve'
  | 'budget.approve'
  | 'masters.manage'
  | 'stock.manage'
  | 'gst.file'
  | 'tds.manage'
  | 'payroll.run'
  | 'reports.view'
  | 'period.lock'
  | 'security.manage'
  | 'data.export'
  | 'data.restore';

/**
 * An operator of this company. `pinDigest` is a one-way digest of the login PIN
 * — this demo stores no recoverable password, and it is not TallyVault-grade
 * encryption, which the blueprint lists as a real-build requirement (P-211).
 */
export interface CompanyOperator {
  id: string;
  name: string;
  loginId: string;
  pinDigest: string;
  role: OperatorRole;
  active: boolean;
  /** Rights added on top of the role default. */
  allow?: Permission[];
  /** Rights taken away from the role default — a denial always wins. */
  deny?: Permission[];
  createdAt: ISODate;
  lastSeenAt?: ISODateTime;
}
/**
 * §18.2 / UI-330 — the three entry modes Tally offers, plus the legacy
 * two-value stamps older records already carry.
 */
export type VoucherEntryMode =
  | 'accounting'
  | 'inventory'
  | 'details'
  | 'item_invoice'
  | 'inventory_only';

export interface Voucher {
  id: string;
  clientId: string;
  number: string;
  type: VoucherType;
  date: ISODate;
  partyName: string;
  partyGstin?: string;
  /** The party's address as printed on the source document, kept so sheets can print it. */
  partyAddress?: string;
  narration?: string;
  lines: VoucherLine[];
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  createdAt: ISODateTime;
  dueDate?: ISODate;
  paymentMode?: 'bank' | 'cash';
  orderId?: string;
  posting?: boolean;
  supplyType?: SupplyType;
  rcm?: boolean;
  lut?: boolean;
  /** P-140 — kept for print and older records; `einvoice` is the full acknowledgement. */
  irn?: string;
  einvoice?: EInvoiceAck;
  ewayBill?: EWayBill;
  /**
   * The e-way bill number printed on the supplier's bill. Unlike `ewayBill` this was issued
   * elsewhere, so the sheet quotes the number and never claims a vehicle or validity for it.
   */
  ewayBillNo?: string;
  /** The operator certified that this bill carries no TDS, so no section is owed. */
  tdsNotApplicable?: boolean;
  consumption?: VoucherLine[];
  cheque?: ChequeRef;
  status?: VoucherStatus;
  postedAt?: ISODateTime;
  entryMode?: VoucherEntryMode;
  allocations?: BillAllocation[];
  history?: VoucherHistoryEntry[];
  attachments?: VoucherAttachment[];
  approval?: ApprovalRecord;
  deleteReason?: string;
  /**
   * P-105 / UI-353 — why the last alteration was made, on the entry itself rather than only in
   * the prose of its history line. The day book promises the reason is captured on save; this is
   * the field that keeps that promise, and the conduct summary reads it back.
   */
  alterReason?: string;
  deleted?: boolean;
  currency?: CurrencyRef;
  isPostDated?: boolean;
  /**
   * P-063 — the day the entry starts to count, which is not always the day it was
   * written. A back-to-back agreement dated 12 November but operative 1 December
   * is one of these; interest, ageing and the report period cut-off read this
   * date, while the voucher number series and the printed bill keep `date`.
   * Absent means the effective date is the voucher date.
   */
  effectiveDate?: ISODate;
  /**
   * P-062 — a journal that unwinds itself. The entry posts normally, and the
   * reducer keeps the date it must reverse on; `reversedVoucherId` is filled when
   * that mirror entry has actually been raised.
   */
  reversesOn?: ISODate;
  reversedBy?: string;
  reversesVoucherId?: string;
  /** P-071 — the voucher class this entry was keyed under, when the company pins one. */
  voucherClass?: string;
  /**
   * P-061 — an optional voucher is written for the record and kept out of the books.
   * It holds a number and shows in the day book, but `activeVouchers` skips it, so it
   * never reaches a ledger, a party balance, a stock figure or a GST return.
   */
  optional?: boolean;
  costCentreId?: string;
  /** P-036 — the project this entry is booked against, when it belongs to one. */
  projectId?: string;
  tds?: TdsDeduction[];
}

export interface GstFilingStamp {
  filedAt: ISODateTime;
  ackNumber?: string;
  paid?: number;
}

export interface GstFiling {
  period: string;
  gstr1?: GstFilingStamp;
  gstr3b?: GstFilingStamp;
}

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

/** A user-added ledger group; it inherits the reporting behaviour of its base group. */
export interface CustomLedgerGroup {
  id: string;
  name: string;
  base: LedgerGroup;
}

export type MasterListKind =
  | 'ledgerGroup'
  | 'itemGroup'
  | 'taxCategory'
  | 'priceList'
  | 'dealerType';

/**
 * Master values a user added from a form's "Create new…" option. Kept in one slice so every
 * picker in the workspace reads the same list, and a value created in one form is offered in
 * every other without a reload.
 */
export interface MasterLists {
  ledgerGroups: CustomLedgerGroup[];
  itemGroups: string[];
  taxCategories: string[];
  priceLists: string[];
  dealerTypes: string[];
}

export interface LedgerEntry {
  id: string;
  clientId: string;
  date: ISODate;
  voucherId: string;
  voucherNumber: string;
  ledgerName: string;
  group: LedgerGroup;
  debit: number;
  credit: number;
  narration: string;
}

/**
 * The fields BUSY's "Add Account Master" screen carries besides the ledger core:
 * statutory numbers, the second address book, contact channels and the free-form
 * extra panel. Everything is optional, so a ledger created from a voucher still
 * has a valid master, and a full account master simply fills in more of it.
 */
export interface AccountProfile {
  printName?: string;
  previousYearBalance?: number;
  previousYearType?: 'dr' | 'cr';
  address1?: string;
  address2?: string;
  address3?: string;
  address4?: string;
  country?: string;
  state?: string;
  dealerType?: string;
  aadhaar?: string;
  tin?: string;
  ward?: string;
  pan?: string;
  email?: string;
  mobile?: string;
  whatsapp?: string;
  tel?: string;
  fax?: string;
  contactPerson?: string;
  transport?: string;
  station?: string;
  pinCode?: string;
  distanceKm?: number;
  cstNo?: string;
  lstNo?: string;
  lbtNo?: string;
  ieCode?: string;
  swiftCode?: string;
  enableEmailQuery?: boolean;
  enableSmsQuery?: boolean;
  notes?: string;
  extraFields?: { label: string; value: string }[];
}

export interface LedgerAccount {
  id: string;
  name: string;
  group: LedgerGroup;
  openingBalance: number;
  openingType: 'dr' | 'cr';
  gstin?: string;
  phone?: string;
  address?: string;
  isSystem?: boolean;
  alias?: string;
  subGroup?: string;
  taxability?: Taxability;
  classOfSupply?: ClassOfSupply;
  natureOfTransaction?: string;
  stateCode?: string;
  addresses?: PartyAddress[];
  creditLimit?: number;
  billwise?: boolean;
  interestSchemeId?: string;
  msmeUdyam?: string;
  bank?: BankAccountDetail;
  /** The Account Master screen's extended fields; absent on ledger-only rows. */
  profile?: AccountProfile;
  lastAlteredBy?: string;
  lastAlteredAt?: ISODateTime;
}

export interface Godown {
  id: string;
  name: string;
  isPrimary?: boolean;
}

export interface StockItem {
  id: string;
  name: string;
  sku: string;
  /** The master's default description, copied onto a voucher line and still editable there. */
  description?: string;
  hsn: string;
  unit: string;
  gstRate: number;
  openingQty: number;
  openingRate: number;
  reorderLevel: number;
  godown: string;
  batchTracking?: boolean;
  serialTracking?: boolean;
  /**
   * P-158 — the unit a purchase order is raised in when the firm buys in one unit and
   * stocks in another (a carton of 12 shirts, counted on the shelf as shirts). The factor
   * is how many stock units one order unit holds, so an order line converts to the quantity
   * the stock ledger keeps instead of quietly becoming twelve times the stock.
   */
  orderUnit?: string;
  orderFactor?: number;
  /** P-166 — this item's own answers, keyed by attribute dimension name (Brand → 'Arvind'). */
  attributes?: Record<string, string>;

  // ---- Add Item Master (BUSY parity) ----
  alias?: string;
  printName?: string;
  itemGroup?: string;
  taxCategory?: string;
  /** What `hsn` holds: an HSN for goods or a SAC for services (BUSY's GST category). */
  gstCategory?: 'HSN' | 'SAC';
  salesPriceList?: string;
  salesPrice?: number;
  purchasePrice?: number;
  mrp?: number;
  minSalesPrice?: number;
  selfValuePrice?: number;
  openingValue?: number;
  packagingUnit?: string;
  conversionFactor?: number;
  packagingSalesPrice?: number;
  packagingPurchasePrice?: number;
  /** Packaging unit is the default unit on a sale (BUSY's "Default Unit for Sales"). */
  defaultSalesUnit?: boolean;
  /** Packaging unit is the default unit on a purchase. */
  defaultPurchaseUnit?: boolean;
  taxInclusiveSale?: boolean;
  taxInclusivePurchase?: boolean;
  salesAccount?: string;
  purchaseAccount?: string;
  saleDiscount?: number;
  purchaseDiscount?: number;
  saleDiscountCompound?: boolean;
  purchaseDiscountCompound?: boolean;
  specifySaleDiscountStructure?: boolean;
  specifyPurchaseDiscountStructure?: boolean;
  saleMarkup?: number;
  purchaseMarkup?: number;
  saleMarkupCompound?: boolean;
  purchaseMarkupCompound?: boolean;
  specifySaleMarkupStructure?: boolean;
  specifyPurchaseMarkupStructure?: boolean;
  setCriticalLevel?: boolean;
  serialNoWise?: boolean;
  parameterized?: boolean;
  mrpWise?: boolean;
  expMfgDateRequired?: boolean;
  maintainBcn?: boolean;
  batchWise?: boolean;
  expiryDays?: number;
  defaultMc?: string;
  freezeMc?: boolean;
  skipInGstReports?: boolean;
  authorCount?: number;
  maintainStockBalance?: boolean;
  pickSizingFromDescription?: boolean;
  defaultVendor?: string;
  extraInfo?: string;
  notes?: string;
  /** Further names the item may be picked by, comma-separated in the editor. */
  aliases?: string[];
  /** The item picture, held as a data URL inside the workspace. */
  image?: string;
  optionalFields?: { label: string; value: string }[];
}

/**
 * P-025 / P-158 — a unit as the firm defines it, which is more than the word on a bill line.
 * Tally's unit master carries the things CloudBills had no place for: the statutory UQC code a
 * GST return asks for, how many decimals the unit may be typed with, and — for a compound
 * unit — how many of another unit one of this holds. `name` is the key every item and line
 * points at, so it follows the same names-are-identity rule the rest of the masters do.
 */
export interface UnitOfMeasure {
  id: string;
  name: string;
  formalName?: string;
  /** The GST Unit Quantity Code for returns: KGS, NOS, MTR, LTR … */
  uqc: string;
  /** 0 for whole numbers, 3 for something weighed to the gram. */
  decimals: number;
  /** Set with `factor` when this unit is made of another: Box = 12 Nos. */
  baseUnit?: string;
  factor?: number;
}

/**
 * P-166 — an attribute dimension with its pick list. Tally keeps these under Additional
 * Item Details; the point is that the values are a list the firm controls, so the item
 * screen offers a choice instead of a free-text box that turns "Blue", "blue" and
 * "Navy blue" into three different filters.
 */
export interface AttributeDimension {
  id: string;
  name: string;
  values: string[];
}

export type OrderKind = 'quotation' | 'sales_order' | 'delivery_challan' | 'purchase_order';
export type OrderStatus = 'open' | 'partly' | 'closed' | 'cancelled';

export interface ErpOrder {
  id: string;
  clientId: string;
  kind: OrderKind;
  number: string;
  date: ISODate;
  partyName: string;
  partyGstin?: string;
  validUntil?: ISODate;
  lines: VoucherLine[];
  total: number;
  status: OrderStatus;
  notes?: string;
  createdAt: ISODateTime;
  convertedVoucherId?: string;
}

/**
 * P-054 — the purchase requisition: the internal indent that comes before the order.
 *
 * An order is a document that goes outside the firm to a supplier; a requisition never leaves
 * the building. It is a store-keeper, a project engineer or a production planner asking
 * purchasing to buy something, and the whole value of keeping it as its own record is the
 * approval on top of it: who asked, why, by when, at what estimated cost, and what the manager
 * said. A firm that lets anyone raise a purchase order has no spend control at all, and a firm
 * that only has a purchase order has no way to answer "who wanted this and when did they ask".
 *
 * Lines are descriptions with an optional link to the item master, because a requisition is
 * frequently raised for something the firm has never bought — the item row comes into existence
 * with the order, not with the request. The rate is an estimate, so nothing here touches stock
 * valuation or a ledger until it becomes an order.
 */
export type RequisitionStatus =
  | 'draft'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'ordered'
  | 'cancelled';

export interface RequisitionLine {
  description: string;
  /** Set when the indent is for something already on the item master. */
  stockItemId?: string;
  quantity: number;
  unit?: string;
  /** What the raiser thinks it will cost, per unit — an estimate, never a booked rate. */
  estRate?: number;
  note?: string;
}

export interface PurchaseRequisition {
  id: string;
  clientId: string;
  number: string;
  date: ISODate;
  /** Who asked for it. The approver must not be the same person, and the screen says so. */
  raisedBy: string;
  department?: string;
  /** When the goods are actually needed, which is what makes an old pending indent urgent. */
  requiredBy?: ISODate;
  /** The sentence a manager reads before saying yes — a job, a machine, a customer order. */
  reason?: string;
  supplierSuggestion?: string;
  deliveryTo?: string;
  lines: RequisitionLine[];
  /** Sum of quantity × estimate; kept on the row so a list sorts without recomputing. */
  estimatedValue: number;
  status: RequisitionStatus;
  approval?: ApprovalRecord;
  /** Filled when an approved indent is turned into a purchase order. */
  orderId?: string;
  orderNumber?: string;
  notes?: string;
  createdAt: ISODateTime;
}

export interface AuditEntry {
  id: string;
  at: ISODateTime;
  actor: string;
  action: string;
  entity: string;
  detail: string;
}

export interface ErpPeriod {
  from: ISODate;
  to: ISODate;
  label: string;
}

export interface Gstr2bEntry {
  id: string;
  supplierName: string;
  supplierGstin: string;
  invoiceNumber: string;
  date: ISODate;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  matched: boolean;
  /**
   * P-125 — what the imported statement actually says. A hand-keyed or seeded row has
   * none of these, and every reader below treats that as an ordinary B2B invoice.
   */
  cess?: number;
  /** Portal table the row came from: B2B, B2BA, CDNR, ISD, IMPG, IMPGSEZ, ECO, NI … */
  section?: string;
  docType?: string;
  /** Tax payable by the recipient, so no supplier GSTIN has to be found in the books. */
  reverseCharge?: boolean;
  /** Came from an amendment table or carries `amdnf`. */
  amended?: boolean;
  /** Only when the statement itself flags it; `false` means the portal denied the credit. */
  itcAvailable?: boolean;
  /** Return period as the portal words it (`112026`), so a re-import replaces its own month. */
  period?: string;
  importedFrom?: string;
  importedAt?: ISODateTime;
}

export interface BankStatementLine {
  id: string;
  date: ISODate;
  narration: string;
  ref: string;
  debit: number;
  credit: number;
}

export interface BrsMatch {
  bookEntryId: string;
  bankLineId: string;
}

export interface BrsSession {
  importedAt?: ISODateTime;
  fileName?: string;
  lines: BankStatementLine[];
  matches: BrsMatch[];
}

export interface Employee {
  id: string;
  clientId: string;
  name: string;
  designation: string;
  department?: string;
  phone?: string;
  pan?: string;
  uan?: string;
  bankAccount?: string;
  joinDate: ISODate;
  monthlySalary: number;
  tdsPercent: number;
  active: boolean;
}

/**
 * P-057 — one employee, one month, the days that were worked.
 *
 * Tally and BUSY both keep the attendance register inside payroll, and for the same
 * reason: a monthly gross is only payable in full when the month was worked in full.
 * The register records the *days* rather than a amount, because a firm that runs
 * six-day weeks and one that runs five disagree about what a working day is — that
 * judgement belongs to the person entering the month, not to the maths.
 *
 * `workingDays` is the days the month offered this employee; `lopDays` are the ones
 * not paid. `presentDays` and `holidayDays` are the record an operator reads back (a
 * salary certificate quotes them), and they are deliberately *not* what the pro-rating
 * subtracts — paid holidays stay in `workingDays`, so pay = gross × (working − lop) ÷ working.
 * Absent employee-month means a full month, which is what every firm that does not keep
 * attendance should get.
 */
export interface AttendanceRecord {
  id: string;
  clientId: string;
  employeeId: string;
  /** Calendar month as `YYYY-MM`, the same key a salary run uses. */
  month: string;
  workingDays: number;
  presentDays: number;
  lopDays: number;
  /** Weekly offs and gazette days inside the month, for the register's own arithmetic. */
  holidayDays?: number;
  /** Days worked beyond the month's roster; shown on the slip, never paid from here. */
  overtimeDays?: number;
  note?: string;
  updatedAt?: ISODateTime;
  updatedBy?: string;
}

export interface SalaryLine {
  employeeId: string;
  name: string;
  designation: string;
  gross: number;
  pf: number;
  tds: number;
  net: number;
  /** Half of the payable gross — the PF base. Written from pass 9 onward. */
  basic?: number;
  /** Days actually paid for this month. Absent means the full month was paid. */
  payableDays?: number;
  /** Days the month offered, straight from the register. */
  workingDays?: number;
  /** Days deducted for loss of pay. */
  lopDays?: number;
}

export interface SalaryRun {
  id: string;
  clientId: string;
  month: string;
  processedAt: ISODateTime;
  lines: SalaryLine[];
  totalGross: number;
  totalPf: number;
  totalTds: number;
  totalNet: number;
  /** P-057 — days actually paid for, across the run. Absent means no register was kept. */
  totalPayableDays?: number;
  /** Employees the register had a row for when this run was raised. */
  attendanceCount?: number;
  /** P-056 — the Pay Voucher this run posted into the day book, once it has one. */
  voucherId?: string;
  voucherNumber?: string;
}

/**
 * P-126 — the nine dispositions of §29.2. They are declared here rather than in
 * `gstReconcile.ts` because a decided bucket is stored data, not an engine detail: the
 * workbench writes one row per document per period and the reconciliation reads them back.
 */
export type DispositionBucket =
  | 'matched'
  | 'value_mismatch'
  | 'in_books_not_2b'
  | 'in_2b_not_books'
  | 'duplicate_supplier_entry'
  | 'rate_tax_type_mismatch'
  | 'blocked_ineligible'
  | 'pro_rata_reversal'
  | 'time_barred';

/** P-128 — the IMS consent states of §29.4 line 2884. */
export type ImsStatus =
  | 'not_shown'
  | 'pending'
  | 'accepted'
  | 'partly'
  | 'rejected'
  | 'held'
  | 'overridden_by_law';

/**
 * P-126 / §39.1 — `itc_reconciliation`. One decision per document per period.
 *
 * The act is written to the change log too (SPEC-149 wants the decision in the trail with its actor
 * and timestamp), but the trail is deliberately capped at 500 rows, so a busy month of postings would
 * otherwise push last month's decisions out of the window and the board would quietly forget them.
 * This slice is the durable, append-only copy — every decision, not only the live one — and the audit
 * row is the sentence an auditor reads.
 */
export interface ItcDecisionRecord {
  period: string;
  docRef: string;
  bucket: DispositionBucket;
  decidedBy: string;
  decidedAt: string;
  actionTaken: string;
  /** The reversal journal raised against this line, once there is one. */
  journalId?: string;
  /** The ₹1 matching tolerance is a recorded decision, not a silent default (§29.2 line 2857). */
  toleranceUsed?: 'paisa' | 'one_rupee';
  /** Bucket 9 expires "explicitly with an approver, never silently" (§29.2 line 2868). */
  overrideApprover?: string;
  overrideReason?: string;
}

/** P-128 / §39.1 — `ims_decision`, the buyer's side of the consent layer. */
export interface ImsDecisionRecord {
  docRef: string;
  irn?: string;
  direction: 'buyer' | 'supplier';
  action: 'accept' | 'partly' | 'reject' | 'hold';
  /** A partly-accepted row needs the value: it creates two ledgers of evidence (§29.4 line 2887). */
  valueAccepted?: number;
  reasonCode?: string;
  note: string;
  decidedBy: string;
  decidedAt: string;
  counterpartyVisibleAt?: string;
  exportBatchId?: string;
}

/**
 * P-096 / §23.5 — money the company expects that the books do not hold yet: a loan instalment,
 * the rent, a salary the run has not been raised for, a GST payment whose return is still open.
 * The forward projection reads these beside the dues the vouchers already carry, and every row
 * names where its figure came from, because a projection nobody can interrogate is a guess with
 * a rupee sign on it.
 */
export interface CashPlan {
  id: string;
  name: string;
  direction: 'in' | 'out';
  amount: number;
  cadence: 'once' | 'monthly' | 'quarterly';
  /** The first date it is expected. A monthly row repeats on this day of the month. */
  anchor: ISODate;
  /** The ledger head it will move, so the projection can say which account it is guessing at. */
  headName?: string;
  note?: string;
  active: boolean;
  /** Whose figure this is: 'Loan sanction sheet', 'Rent agreement', 'Counsel's estimate'. */
  source?: string;
  createdBy: string;
  createdAt: string;
}

/**
 * P-096 / P-101 — the assumptions a cash projection runs on. They live here rather than in the
 * engine so a scenario can carry a partial set and the report shell can save one without the
 * types pointing at each other.
 */
export interface ScenarioCashAssumptions {
  /** Days a receivable is expected to sit past its due date when that party has no payment history. */
  receivableLagDays: number;
  /** Days past a supplier's due date we are expected to pay, when the books show no pattern. */
  payableLagDays: number;
  /** Percent of in-horizon receivables assumed never to arrive. */
  badDebtPercent: number;
  /** The balance the bank must not fall below; the projection reports the first breach. */
  minCashBalance: number;
  /** Whether an unbilled sales order counts as money on the way in. */
  includeUnbilledOrders: boolean;
}

/**
 * P-101 — an alternate basis for the same books. A scenario changes no posting: it changes which
 * vouchers a report is allowed to count, and every figure it feeds has to carry the basis line the
 * scenario produces. This is the machinery Tally's "scenario" is: a what-if the operator can name,
 * compare and hand to a partner, not a private filter in one person's browser.
 */
export interface ScenarioView {
  id: string;
  name: string;
  note?: string;
  /** Optional vouchers (P-061) carry a number and a day-book place but move nothing. */
  includeOptional: boolean;
  /** Drafts and unposted entries (the P-078 queue) sit outside the statements by default. */
  includeDrafts: boolean;
  /** Memorandum documents (P-060) never post, so a scenario reports their value as a memo line. */
  includeMemorandum: boolean;
  /** Days the whole view is struck at; absent means today. */
  asOf?: ISODate;
  cash?: Partial<ScenarioCashAssumptions>;
  createdBy: string;
  createdAt: string;
}

/** P-101 / P-106 — which report a saved view reopens. */
export type ReportKind =
  | 'pnl'
  | 'balance'
  | 'trial'
  | 'cash'
  | 'projection'
  | 'register'
  | 'ratios'
  | 'gst';

/**
 * P-106 — a reading of the report shell somebody saved: the range, the method, and the scenario it
 * was struck against. Saving a view used to be a claim the shell did not implement; this is the
 * record that makes it one, and it is what a CA opens the next month to get the same figure back.
 */
export interface ReportView {
  id: string;
  name: string;
  report: ReportKind;
  preset: 'month' | 'last' | 'fy' | 'custom';
  from?: ISODate;
  to?: ISODate;
  cashMethod?: 'indirect' | 'direct';
  registerType?: 'sales' | 'purchase';
  /** Horizon for the projection view, in months. */
  projectionMonths?: number;
  scenarioId?: string;
  createdBy: string;
  createdAt: string;
}

export interface ErpDataset {
  vouchers: Voucher[];
  ledgers: LedgerEntry[];
  accounts: LedgerAccount[];
  stockItems: StockItem[];
  /**
   * Values the firm added from a picker's "Create new…" option (item groups, tax categories,
   * price lists, dealer types and custom ledger groups). Optional because a workspace saved
   * before the pickers existed has none; `normalizeDataset` supplies an empty slice.
   */
  masterLists?: MasterLists;
  /** P-025 / P-158 — the unit master: statutory UQC, decimal policy, compound conversions. */
  units: UnitOfMeasure[];
  /** P-166 — brand / size / colour dimensions and the values the firm allows. */
  attributes: AttributeDimension[];
  godowns: Godown[];
  orders: ErpOrder[];
  /** P-054 — internal purchase indents, approved before they become an order. */
  requisitions: PurchaseRequisition[];
  audit: AuditEntry[];
  period: ErpPeriod;
  gstr2b: Gstr2bEntry[];
  gstFilings: GstFiling[];
  /**
   * The firm's GST return frequency. A monthly filer files GSTR-1 and GSTR-3B every month;
   * a quarterly (QRMP) filer files both once a quarter and furnishes B2B invoices monthly
   * through the IFF. Optional because a workspace saved before the setting existed is monthly.
   */
  gstFrequency?: 'monthly' | 'quarterly';
  brs: BrsSession;
  employees: Employee[];
  salaryRuns: SalaryRun[];
  /** P-057 — the payroll attendance register, one row per employee per month. */
  attendance: AttendanceRecord[];
  costCentres: CostCentre[];
  budgets: Budget[];
  /** P-036 — jobs with a plan and their tasks, each read against the vouchers booked to it. */
  projects?: Project[];
  fixedAssets: FixedAsset[];
  tdsChallans: TdsChallan[];
  interestSchemes: InterestScheme[];
  features: CompanyFeatures;
  config: CompanyConfig;
  periodLock: PeriodLock;
  /** P-210/P-211 — who may work in this company and what they are allowed to do. */
  operators: CompanyOperator[];
  /** P-188 — the currencies this company trades in, rupee first. */
  currencies: CurrencyMaster[];
  /** P-188 / P-189 — dated standard rates, rupees per unit. */
  fxRates: FxRate[];
  /** P-073 — additional costs of purchase allocated across the items of a bill. */
  landedCosts: LandedCost[];
  /** P-072 — the Dr/Cr entry a voucher type starts with. */
  defaults: VoucherDefaultAllocation[];
  /**
   * P-071 — the desks this company runs: each a name, the types it may raise and the heads
   * those types are locked to. Optional for the reason the decision slices below are: a
   * workspace saved before the pass has no classes, and `normalizeDataset` fills an empty list.
   */
  voucherClasses?: VoucherClass[];
  /** P-143 — consolidated e-way bill sets covering several invoices on one vehicle. */
  ewaySets: EWayBillSet[];
  /** P-217 — the printable sheets this firm owns: placeholders, conditionals, layout switches. */
  printTemplates: PrintTemplate[];
  /**
   * The "Configure Sales Invoice" answers: heading, header, layout and the printing switches
   * that drive the tax-invoice renderer. Optional because a workspace saved before the screen
   * existed has none; `normalizeDataset` gives it the shipped defaults on load.
   */
  invoicePrint?: InvoicePrintSettings;
  /**
   * P-126 — dispositions somebody has actually decided. Optional because a workspace saved
   * before the workbench existed has no rows, and its decisions (if any) live in the change log
   * that `readItcDecisions` already parses; `normalizeDataset` fills an empty list on load.
   */
  itcDecisions?: ItcDecisionRecord[];
  /** P-128 — IMS consent decisions, same storage rule as the dispositions above. */
  imsDecisions?: ImsDecisionRecord[];
  /**
   * P-096 — expected movements the books do not hold yet (loan EMIs, rent, GST instalments).
   * Optional for the same reason the two decision slices above are: a company saved before this
   * pass exists has no plan book, and `normalizeDataset` gives every dataset one on load.
   */
  cashPlans?: CashPlan[];
  /** P-101 — named alternate bases for the same books. Absent means the statutory reading only. */
  scenarios?: ScenarioView[];
  /** P-101 — which scenario the report shell opens on. Absent or 'base' means the books as posted. */
  activeScenarioId?: string;
  /**
   * P-106 — saved readings of the report shell, each of which may point at a scenario that has
   * since been deleted. That is a state the screen has to show, not one the loader can erase.
   */
  reportViews?: ReportView[];
}

/** P-217 — the sizes a voucher is actually printed on in an Indian office. */
export type PrintPaper = 'A4' | 'A5' | 'Legal';

/**
 * P-217 — a block of the printed sheet a firm may switch off. The same key names the
 * conditional group `{#flag}…{/flag}` the firm can write in its own heading or footer,
 * so one vocabulary drives both the layout and the wording.
 */
export type TemplateFlag =
  | 'hsn'
  | 'quantity'
  | 'rate'
  | 'gstColumn'
  | 'taxBreakup'
  | 'bankDetails'
  | 'compliance'
  | 'narration'
  | 'amountInWords'
  | 'originalFor'
  | 'signature';

/**
 * P-217 — a printable voucher layout owned by the company, not by the app.
 *
 * `types` empty means the sheet serves every voucher type; a sheet that names types wins
 * for those types, which is how a firm prints a compact advice for receipts and a full
 * tax invoice for sales without choosing per print. `builtIn` sheets ship with the
 * company: they may be edited and duplicated but never deleted, because the renderer
 * needs an answer for a voucher type nobody has configured.
 */
export interface PrintTemplate {
  id: string;
  name: string;
  types: VoucherType[];
  /** Free text above the party grid. Takes `{placeholder}` tokens and `{#name}…{/name}` blocks. */
  heading: string;
  /** Free text below the totals, above the signature strip. */
  footer: string;
  flags: Record<TemplateFlag, boolean>;
  paper: PrintPaper;
  /** White border in millimetres, so the sheet survives a hole punch. */
  marginMm: number;
  /** Six-digit hex used for the rules and the company name. */
  accent: string;
  /** Sheets per print command when the operator does not override the count. */
  copies: number;
  builtIn?: boolean;
  createdAt: ISODateTime;
  updatedAt?: ISODateTime;
}

/** The sheets the print screen offers: formal GST, compact retail, classic A5, BUSY letter. */
export type PrintLayout = 'gst' | 'retail' | 'classic' | 'letter';

export type InvoiceHeadingMode = 'auto' | 'sale-type' | 'custom' | 'none';

export type InvoiceBodyMode = 'automatic' | 'self';

export type PrintLogoPosition = 'left' | 'center' | 'right';

/** Every Y/N switch on the Configure Sales Invoice screen. */
export type InvoicePrintToggle =
  | 'outerBox'
  | 'preAuthenticated'
  | 'itcEligibility'
  | 'copyTitle'
  | 'companyPan'
  | 'partyDetails'
  | 'creationTime'
  | 'gstSeparatelyRetail'
  | 'gstSeparatelyTax'
  | 'narration'
  | 'quotationOrderChallan'
  | 'userSignature'
  | 'totalsQty'
  | 'dailyMessage'
  | 'fullPage'
  | 'ejectPage'
  | 'zeroAmountItems'
  | 'billSundry'
  | 'cancelledStamp'
  | 'billingShipping'
  | 'landscape'
  | 'pageNo';

export interface InvoicePrintLogo {
  enabled: boolean;
  /** A data URL from the uploaded image — never a filesystem path. */
  dataUrl: string;
  widthMm: number;
  heightMm: number;
  position: PrintLogoPosition;
  printType: 'both' | 'logo' | 'text';
}

/**
 * The answers behind "Configure Sales Invoice". The workspace owns one set; a print run
 * may still pick another layout without changing these defaults.
 */
export interface InvoicePrintSettings {
  layout: PrintLayout;
  headingMode: InvoiceHeadingMode;
  customHeading: string;
  companyName: string;
  companyAddress: string;
  headerLine: string;
  companyGstin: string;
  companyPan: string;
  prePrintedHeader: boolean;
  bodyMode: InvoiceBodyMode;
  toggles: Record<InvoicePrintToggle, boolean>;
  logo: InvoicePrintLogo;
  declaration: string;
  bankDetails: string;
  terms: string;
  signatory: string;
  dailyMessage: string;
  taxType: 'gst' | 'none';
}

export interface VoucherTotals {  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}
