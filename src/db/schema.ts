// R1 schema — SQLite via better-sqlite3, kept Postgres-portable (blueprint ch37
// escape hatch): integer identities, no SQLite-only types, tenancy enforced at
// the app layer now and by RLS when the firm's data graduates to Postgres.
// Tenancy rule (blueprint ch7): every client firm belongs to exactly one CA
// firm; every client-firm-scoped row carries clientFirmId.
import { sqliteTable, text, integer, real, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

// ---------------------------------------------------------------------------
// Tenancy + identity (blueprint Part I)
// ---------------------------------------------------------------------------

export const caFirms = sqliteTable('ca_firms', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  code: text('code').notNull(), // url-safe slug
  gstin: text('gstin'),
  email: text('email'),
  phone: text('phone'),
  address: text('address'),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull(),
}, (t) => [uniqueIndex('ca_firms_code_uq').on(t.code)]);

export const clientFirms = sqliteTable('client_firms', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  caFirmId: integer('ca_firm_id').notNull().references(() => caFirms.id),
  name: text('name').notNull(),
  code: text('code').notNull(),
  gstin: text('gstin'),
  pan: text('pan'),
  stateCode: text('state_code').notNull().default('27'),
  address: text('address'),
  email: text('email'),
  phone: text('phone'),
  registrationType: text('registration_type').notNull().default('regular'),
  isUtgst: integer('is_utgst').notNull().default(0), // union territory without legislature
  booksBeginFrom: text('books_begin_from').notNull().default('2026-04-01'),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull(),
}, (t) => [
  uniqueIndex('client_firms_code_uq').on(t.code),
  index('client_firms_ca_idx').on(t.caFirmId),
]);

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  caFirmId: integer('ca_firm_id').notNull().references(() => caFirms.id),
  email: text('email').notNull(),
  name: text('name').notNull(),
  /** ca_admin | ca_staff | firm_owner | firm_accountant | firm_viewer */
  role: text('role').notNull(),
  passwordHash: text('password_hash').notNull(),
  /** Home client firm for client-side users; null for CA-side users. */
  defaultClientFirmId: integer('default_client_firm_id'),
  isActive: integer('is_active').notNull().default(1),
  lastLoginAt: text('last_login_at'),
  createdAt: text('created_at').notNull(),
}, (t) => [uniqueIndex('users_email_uq').on(t.email)]);

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(), // random token
  userId: integer('user_id').notNull().references(() => users.id),
  /** Set when a CA-side user works inside a client workspace (impersonation). */
  activeClientFirmId: integer('active_client_firm_id'),
  impersonationReason: text('impersonation_reason'),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
}, (t) => [index('sessions_user_idx').on(t.userId)]);

// ---------------------------------------------------------------------------
// Masters (blueprint ch16)
// ---------------------------------------------------------------------------

export const accountGroups = sqliteTable('account_groups', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  name: text('name').notNull(),
  /** LedgerGroup enum value; R1 keeps the flat 13-group tree, parent reserved. */
  group: text('group').notNull(),
  parentGroupId: integer('parent_group_id'),
  isSystem: integer('is_system').notNull().default(0),
}, (t) => [uniqueIndex('account_groups_uq').on(t.clientFirmId, t.name)]);

export const ledgers = sqliteTable('ledgers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  name: text('name').notNull(),
  alias: text('alias'),
  groupId: integer('group_id').notNull().references(() => accountGroups.id),
  /** LedgerGroup enum value denormalised for fast projections. */
  group: text('group').notNull(),
  openingBalance: real('opening_balance').notNull().default(0),
  openingIsCredit: integer('opening_is_credit').notNull().default(0),
  gstin: text('gstin'),
  stateCode: text('state_code'),
  registrationType: text('registration_type'),
  isSystem: integer('is_system').notNull().default(0),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull(),
}, (t) => [
  uniqueIndex('ledgers_name_uq').on(t.clientFirmId, t.name),
  index('ledgers_group_idx').on(t.clientFirmId, t.group),
]);

export const units = sqliteTable('units', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  name: text('name').notNull(),
  uqc: text('uqc'), // GST common portal UQC code
}, (t) => [uniqueIndex('units_uq').on(t.clientFirmId, t.name)]);

export const items = sqliteTable('items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  name: text('name').notNull(),
  alias: text('alias'),
  unitId: integer('unit_id').references(() => units.id),
  hsn: text('hsn'),
  gstRate: real('gst_rate').notNull().default(18),
  cessRate: real('cess_rate').notNull().default(0),
  taxability: text('taxability').notNull().default('RATE'),
  openingQty: real('opening_qty').notNull().default(0),
  openingRate: real('opening_rate').notNull().default(0),
  reorderLevel: real('reorder_level').notNull().default(0),
  godown: text('godown'),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull(),
}, (t) => [uniqueIndex('items_name_uq').on(t.clientFirmId, t.name)]);

// ---------------------------------------------------------------------------
// Vouchers + postings (blueprint ch18, ch38)
// ---------------------------------------------------------------------------

export const voucherSeries = sqliteTable('voucher_series', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  type: text('type').notNull(),
  fyLabel: text('fy_label').notNull(), // e.g. 2026-27
  lastSeq: integer('last_seq').notNull().default(0),
}, (t) => [uniqueIndex('voucher_series_uq').on(t.clientFirmId, t.type, t.fyLabel)]);

export const vouchers = sqliteTable('vouchers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  type: text('type').notNull(),
  number: text('number').notNull(),
  date: text('date').notNull(),
  fyLabel: text('fy_label').notNull(),
  refNumber: text('ref_number'),
  partyLedgerId: integer('party_ledger_id').references(() => ledgers.id),
  partyName: text('party_name'),
  narration: text('narration'),
  placeOfSupplyCode: text('place_of_supply_code'),
  /** intra | inter */
  supplyType: text('supply_type'),
  subtotal: real('subtotal').notNull().default(0),
  cgst: real('cgst').notNull().default(0),
  sgst: real('sgst').notNull().default(0),
  igst: real('igst').notNull().default(0),
  cess: real('cess').notNull().default(0),
  roundOff: real('round_off').notNull().default(0),
  total: real('total').notNull().default(0),
  /** saved | cancelled — R1 allows alter and cancel-with-reason (§17.4/P-075);
   *  the approval lock and reversal-with-counter-entry are R2. */
  status: text('status').notNull().default('saved'),
  /** 1 = as first posted; +1 on every re-post, so a printed invoice can be tied
   *  back to the version the customer was given. */
  version: integer('version').notNull().default(1),
  createdByUserId: integer('created_by_user_id').references(() => users.id),
  createdAt: text('created_at').notNull(),
  alteredByUserId: integer('altered_by_user_id').references(() => users.id),
  alteredAt: text('altered_at'),
  /** Mandatory reason for the last alteration (audit_events keeps every one). */
  alterReason: text('alter_reason'),
  cancelledByUserId: integer('cancelled_by_user_id').references(() => users.id),
  cancelledAt: text('cancelled_at'),
  /** Mandatory reason; the document stays in the series so GSTR-1 Table 10 can
   *  report it as cancelled instead of pretending it was never issued. */
  cancelReason: text('cancel_reason'),
}, (t) => [
  uniqueIndex('vouchers_number_uq').on(t.clientFirmId, t.type, t.number),
  index('vouchers_firm_date_idx').on(t.clientFirmId, t.date),
]);

export const voucherLines = sqliteTable('voucher_lines', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  voucherId: integer('voucher_id').notNull().references(() => vouchers.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  /** Inventory-mode lines point at an item; accounting-mode lines point at a ledger. */
  itemId: integer('item_id').references(() => items.id),
  ledgerId: integer('ledger_id').references(() => ledgers.id),
  ledgerName: text('ledger_name').notNull(),
  description: text('description'),
  quantity: real('quantity'),
  unitId: integer('unit_id').references(() => units.id),
  rate: real('rate'),
  taxable: real('taxable').notNull().default(0),
  gstRate: real('gst_rate').notNull().default(0),
  cessRate: real('cess_rate').notNull().default(0),
  taxability: text('taxability').notNull().default('RATE'),
  godown: text('godown'),
  batchNumber: text('batch_number'),
  expDate: text('exp_date'),
  serialNumbers: text('serial_numbers'), // JSON array
}, (t) => [index('voucher_lines_voucher_idx').on(t.voucherId)]);

/** Derived posting rows — the projection source for trial balance / P&L / BS.
 *  INSERT-only with the voucher; deleted only when a voucher is reversed. */
export const postings = sqliteTable('postings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  voucherId: integer('voucher_id').notNull().references(() => vouchers.id, { onDelete: 'cascade' }),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  date: text('date').notNull(),
  ledgerId: integer('ledger_id').notNull().references(() => ledgers.id),
  ledgerName: text('ledger_name').notNull(),
  ledgerGroup: text('ledger_group').notNull(),
  debit: real('debit').notNull().default(0),
  credit: real('credit').notNull().default(0),
  narration: text('narration'),
}, (t) => [
  index('postings_firm_ledger_date_idx').on(t.clientFirmId, t.ledgerId, t.date),
  index('postings_voucher_idx').on(t.voucherId),
]);

// ---------------------------------------------------------------------------
// GST return snapshots + filing evidence (blueprint §28.1–§28.3, F-24)
// ---------------------------------------------------------------------------

/** Immutable copy of the return working figures as exported. The books keep moving
 *  underneath it, which is the point: "we filed ₹X for September" has to mean the
 *  same thing five years later (§42 retention), and a later amendment shows up as a
 *  measurable delta against this row instead of as an argument. */
export const returnSnapshots = sqliteTable('return_snapshots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  /** 'YYYY-MM' or 'YYYY-Qn' — the period the figures were prepared for. */
  period: text('period').notNull(),
  fyLabel: text('fy_label').notNull(),
  /** sha256 over the canonical payload with the volatile stamp removed, so the same
   *  books re-exported on the same day hash the same and changed books do not. */
  bookHash: text('book_hash').notNull(),
  /** The whole bundle exactly as exported (JSON) — the filed-JSON artefact of §28.3. */
  payload: text('payload').notNull(),
  documents: integer('documents').notNull().default(0),
  cancelledDocuments: integer('cancelled_documents').notNull().default(0),
  taxable: real('taxable').notNull().default(0),
  cgst: real('cgst').notNull().default(0),
  sgst: real('sgst').notNull().default(0),
  igst: real('igst').notNull().default(0),
  cess: real('cess').notNull().default(0),
  payable: real('payable').notNull().default(0),
  schemaVersion: integer('schema_version').notNull().default(1),
  note: text('note'),
  createdByUserId: integer('created_by_user_id').references(() => users.id),
  createdAt: text('created_at').notNull(),
}, (t) => [index('return_snapshots_firm_period_idx').on(t.clientFirmId, t.period)]);

/** Filing register (F-24 / UI-520). §28.2: no ARN ⇒ the period cannot reach 'filed',
 *  and un-filing is a named human action with a reason, not a delete. */
export const returnFilings = sqliteTable('return_filings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  /** The snapshot the figures were taken from — the defence artefact behind the ARN. */
  snapshotId: integer('snapshot_id').references(() => returnSnapshots.id),
  period: text('period').notNull(),
  /** gstr1 | gstr3b | gstr9 — one row per return per period. */
  form: text('form').notNull(),
  arn: text('arn').notNull(),
  filedOn: text('filed_on').notNull(),
  /** Nil returns change the late-fee slab (§28.5) and must not look like a missed filing. */
  isNil: integer('is_nil').notNull().default(0),
  liability: real('liability').notNull().default(0),
  remarks: text('remarks'),
  /** filed | reopened — 'reopened' keeps the ARN on record as evidence of a mistake. */
  status: text('status').notNull().default('filed'),
  reopenReason: text('reopen_reason'),
  reopenedAt: text('reopened_at'),
  recordedByUserId: integer('recorded_by_user_id').references(() => users.id),
  recordedAt: text('recorded_at').notNull(),
}, (t) => [
  uniqueIndex('return_filings_uq').on(t.clientFirmId, t.period, t.form),
  index('return_filings_firm_idx').on(t.clientFirmId, t.status),
]);

// ---------------------------------------------------------------------------
// Governance (blueprint ch39, ch45)
// ---------------------------------------------------------------------------

/** INSERT-only audit trail (Companies Rule 3(1)(d) lite). Hash-chained. */
export const auditEvents = sqliteTable('audit_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clientFirmId: integer('client_firm_id'),
  actorUserId: integer('actor_user_id'),
  actorName: text('actor_name').notNull(),
  actorRole: text('actor_role').notNull(),
  action: text('action').notNull(), // e.g. voucher.create, firm.create, auth.login
  entityType: text('entity_type'),
  entityId: text('entity_id'),
  detail: text('detail'), // JSON
  prevHash: text('prev_hash'),
  hash: text('hash'),
  createdAt: text('created_at').notNull(),
}, (t) => [index('audit_firm_idx').on(t.clientFirmId, t.createdAt)]);

/** F-10 column 1 (user_company_pin): a CA's own shortlist, per user. Two staff in
 *  the same practice keep different favourites, and nothing about the client's
 *  books changes — which is why pinning needs no permission token of its own. */
export const companyPins = sqliteTable('company_pins', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  caFirmId: integer('ca_firm_id').notNull().references(() => caFirms.id),
  userId: integer('user_id').notNull().references(() => users.id),
  clientFirmId: integer('client_firm_id').notNull().references(() => clientFirms.id),
  createdAt: text('created_at').notNull(),
}, (t) => [
  uniqueIndex('company_pins_uq').on(t.userId, t.clientFirmId),
  index('company_pins_user_idx').on(t.userId),
]);

/** Effective-dated GST slabs (blueprint ch24 / App D) — global reference data. */
export const gstRates = sqliteTable('gst_rates', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  effectiveFrom: text('effective_from').notNull(),
  effectiveTo: text('effective_to'),
  rate: real('rate').notNull(),
  description: text('description').notNull(),
}, (t) => [index('gst_rates_from_idx').on(t.effectiveFrom)]);
