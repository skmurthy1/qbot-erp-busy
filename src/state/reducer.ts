import type {
  BillingCycle,
  CaFirm,
  ClientUser,
  FirmMemberRole,
  ISODate,
  ISODateTime,
  NotificationSettings,
  PlanConfig,
  ReminderLogEntry,
  ReminderRule,
  TenantClient,
} from '@/types/admin';
import type { BillingEvent, SavedPaymentMethod } from '@/types/billing';
import type {
  ApprovalRecord,
  AttendanceRecord,
  AttributeDimension,
  AuditEntry,
  BankStatementLine,
  BrsMatch,
  Budget,
  BudgetControl,
  CashPlan,
  ChequeRef,
  ChequeReturnCode,
  CompanyConfig,
  CompanyFeatures,
  CompanyOperator,
  CostCentre,
  DepreciationEntry,
  Employee,
  ErpDataset,
  ErpOrder,
  ErpPeriod,
  FixedAsset,
  Gstr2bEntry,
  ImsDecisionRecord,
  InterestScheme,
  InvoicePrintSettings,
  ItcDecisionRecord,
  LandedCost,
  LedgerAccount,
  LedgerEntry,
  LedgerGroup,
  MasterListKind,
  OrderStatus,
  PeriodLock,
  PrintTemplate,
  Project,
  PurchaseRequisition,
  RequisitionStatus,
  SalaryRun,
  ScenarioView,
  StockItem,
  TdsChallan,
  UnitOfMeasure,
  VoucherDefaultAllocation,
  VoucherClass,
  VoucherType,
  Voucher,
  VoucherHistoryEntry,
} from '@/types/erp';
import type { CompanyGroup, PersistedState } from '@/types/state';
import type { SupportTicket, TicketMessage, TicketStatus } from '@/types/support';
import { DEFAULT_PLANS, DEFAULT_TRIAL_DAYS, LEDGER_GROUP_LABEL, VOUCHER_META } from '@/lib/constants';
import { countOf } from '@/lib/count';
// J-3 — the store only ever holds a digest, so the sealing lives here rather than in whichever
// screen happened to dispatch the change.
import { sealCredential } from '@/lib/credentials';
// P-101, P-106 and P-096 — the rules for a scenario basis, a saved view and a plan row live with
// the engines that read them, so the store cannot accept what the reports would then misread.
import {
  buildView,
  PERIOD_LABELS,
  REPORT_LABELS,
  type DraftViewInput,
} from '@/lib/reportViews';
import { mergeCashAssumptions } from '@/lib/scenarios';
import { masterKindLabel, masterListsOf } from '@/lib/masterLists';
// P-071 — a voucher class's rules are the ones the entry screen shows and the store enforces,
// so both read the same three helpers.
import {
  normalizeVoucherClass,
  voucherClassErrors,
  voucherClassRefusal,
  voucherClassUsage,
} from '@/lib/voucherClasses';
// P-036 — a project's plan and its tasks are checked by the same rules the dialog runs, and a
// project a voucher is booked against cannot be deleted underneath it.
import { normalizeProject, projectErrors, projectUsage } from '@/lib/projects';
// P-185 — the budget gate lives with the store, not the screen: an entry that crosses a released
// limit is held or refused wherever it arrives from, including a migration.
import {
  applyBudgetDecision,
  budgetApprovalStamp,
  voucherBudgetGate,
  withBudgetProposal,
} from '@/lib/budgets';
// P-054 — the indent lifecycle, so a status move cannot skip the separation-of-duties check.
import {
  canMoveRequisition,
  nextRequisitionNumber,
  requisitionDecisionProblem,
  requisitionStatusLabel,
  requisitionValue,
} from '@/lib/requisitions';
// P-126 / P-128 — the ITC workbench decides through the store, so the rules the board shows are the
// rules the save obeys: a real bucket, a legal IMS move, a complete decision.
import {
  DISPOSITIONS,
  ITC_DECISION_ACTION,
  IMS_DECISION_ACTION,
  imsDecisionStamp,
  imsStatusFor,
  itcDecisionStamp,
  statusAfterDecision,
  validateImsDecision,
} from '@/lib/gstReconcile';
import {
  advanceCycle,
  buildRenewalInvoice,
  paymentEvent,
  priceFor,
  processDueRenewals,
} from '@/lib/billing';
import {
  EWAY_CANCEL_REASONS,
  EWAY_EXTENSION_REASONS,
  EINVOICE_CANCEL_REASONS,
  cancelEInvoice,
  cancelEWayBill,
  cancelEWaySet,
  eInvoiceCancelBlock,
  eInvoiceEligible,
  eInvoiceState,
  eWayCancelBlock,
  eWayExtensionBlock,
  eWaySetBlock,
  eWaySetCancelBlock,
  extendEWayBill,
  isVehicleNumber,
  makeEInvoiceAck,
  makeEWayBill,
  makeEWayBillSet,
  reasonLabel,
} from '@/lib/complianceDocs';
import {
  datasetLedgersFor,
  emptyDataset,
  isPostingVoucher,
  normalizeDataset,
  visibleVouchers,
} from '@/lib/dataset';
import { isCalendarDate, nowISO, todayLocal } from '@/lib/date';
import { depreciationForYear, fyLabelYear, normalizeFyLabel, sameFy } from '@/lib/assets';
import { nextVoucherNumber, voucherToLedgerEntries } from '@/lib/gst';
import { baseCurrencyOf, cleanRate, currencyMeta, currencySymbol, isKnownCurrency } from '@/lib/fx';
import { landedJournal } from '@/lib/landed';
import { sameStatement } from '@/lib/brs';
import { round2 } from '@/lib/money';
import {
  canMove,
  dishonourReversal,
  isInstrumentPostDated,
  PAYABLE_AT,
  stopPayCharge,
  storedStatus,
  withStatus,
} from '@/lib/pdc';
import {
  duplicatePrintTemplate,
  normalizePrintTemplate,
  templateErrors,
} from '@/lib/printTemplates';
import { normalizeInvoicePrintSettings } from '@/lib/printSettings';
import { mirrorVoucher } from '@/lib/voucherLifecycle';
import { unitUsage } from '@/lib/units';
import { uid } from '@/lib/id';
import { clampNumber } from '@/lib/validation';
import { nextAdminExpiry } from '@/lib/session';
import { buildClone, isCloneEmpty, type CloneTable } from '@/lib/companyClone';
import {
  transitionAudit,
  transitionProblem,
  transitionRule,
  type TransitionId,
} from '@/lib/companyLifecycle';
import { autoDeactivate } from '@/lib/subscription';

function auditEntry(
  actor: string,
  action: string,
  entity: string,
  detail: string,
): AuditEntry {
  return { id: uid('aud'), at: nowISO(), actor, action, entity, detail };
}

function withAudit(
  dataset: ErpDataset,
  actor: string,
  action: string,
  entity: string,
  detail: string,
): ErpDataset {
  return {
    ...dataset,
    audit: [auditEntry(actor, action, entity, detail), ...dataset.audit].slice(0, 500),
  };
}

export type AppAction =
  | { type: 'client/toggle'; id: string }
  | {
      /** P-008 / P-197 — shut, reopen, archive or restore the company itself. */
      type: 'client/companyStatus';
      id: string;
      transition: TransitionId;
      reason?: string;
      at: ISODateTime;
      actor: string;
    }
  | { type: 'client/update'; id: string; patch: Partial<TenantClient> }
  | { type: 'client/profile'; clientId: string; patch: Partial<TenantClient>; actor: string; detail: string }
  | { type: 'client/create'; client: TenantClient; dataset: ErpDataset }
  | {
      type: 'client/resetCredentials';
      id: string;
      /** Plaintext only in flight — the case below digests it and stores nothing else. */
      password: string;
      mustChangePassword?: boolean;
      actor?: string;
    }
  | {
      // J-3 — the person who has just signed in with an issued password changes it themselves. It is
      // a separate case from the console reset because it is the only place the store may clear
      // mustChangePassword, and it is the reason the forced-change screen exists.
      type: 'credential/change';
      clientId: string;
      userId?: string;
      password: string;
      actor: string;
    }
  | { type: 'client/userAdd'; clientId: string; user: ClientUser; actor?: string }
  | {
      type: 'client/userReset';
      clientId: string;
      userId: string;
      password: string;
      mustChangePassword?: boolean;
      actor?: string;
    }
  | { type: 'client/userRemove'; clientId: string; userId: string; actor?: string }
  | { type: 'cafirm/create'; firm: CaFirm }
  | { type: 'cafirm/update'; id: string; patch: Partial<CaFirm> }
  | { type: 'cafirm/resetPassword'; id: string; password: string; mustChangePassword?: boolean }
  | { type: 'cafirm/credentialChange'; id: string; password: string }
  | { type: 'cafirm/login'; caFirmId: string; now: number; memberId?: string; memberName?: string; memberRole?: FirmMemberRole }
  | { type: 'cafirm/logout' }
  | { type: 'cafirm/touch'; now: number }
  | { type: 'plan/update'; plan: PlanConfig }
  | { type: 'plans/reset' }
  | { type: 'trialDays/set'; days: number }
  | { type: 'settings/update'; patch: Partial<NotificationSettings> }
  | { type: 'rules/update'; rules: ReminderRule[] }
  | { type: 'template/update'; body: string }
  | { type: 'reminder/log'; entry: ReminderLogEntry }
  | {
      type: 'voucher/create';
      clientId: string;
      voucher: Voucher;
      entries: LedgerEntry[];
      order?: ErpOrder;
      actor?: string;
    }
  | {
      type: 'voucher/import';
      clientId: string;
      vouchers: Voucher[];
      entries: LedgerEntry[];
      actor?: string;
    }
  | { type: 'voucher/replaceAll'; clientId: string; dataset: ErpDataset; actor?: string }
  | {
      /** P-212 — append the rows a Tally XML envelope carried. */
      type: 'tally/import';
      clientId: string;
      accounts: LedgerAccount[];
      stockItems: StockItem[];
      vouchers: Voucher[];
      actor?: string;
    }
  | {
      type: 'voucher/alter';
      clientId: string;
      voucher: Voucher;
      actor?: string;
      /**
       * UI-353 — why the entry is being reopened. Stored on the voucher and repeated in its
       * history line, so the conduct summary can tell an explained change from a quiet one.
       */
      reason?: string;
      /**
       * P-105 — set when the save only moves the entry into the approval queue. The state changed,
       * the money did not, so it is logged as a submission rather than an alteration.
       */
      submission?: boolean;
    }
  | { type: 'voucher/delete'; clientId: string; voucherId: string; reason: string; actor?: string }
  | { type: 'voucher/post'; clientId: string; voucherId: string; actor?: string }
  | { type: 'voucher/unpost'; clientId: string; voucherId: string; actor?: string }
  | {
      type: 'voucher/approve';
      clientId: string;
      voucherId: string;
      by: string;
      comment?: string;
      actor?: string;
    }
  | {
      type: 'voucher/reject';
      clientId: string;
      voucherId: string;
      by: string;
      comment?: string;
      actor?: string;
    }
  | {
      type: 'account/create';
      clientId: string;
      account: LedgerAccount;
      actor?: string;
    }
  | {
      type: 'account/update';
      clientId: string;
      account: LedgerAccount;
      actor?: string;
    }
  | { type: 'account/delete'; clientId: string; accountId: string; actor?: string }
  | { type: 'stock/create'; clientId: string; item: StockItem; actor?: string }
  | { type: 'stock/update'; clientId: string; item: StockItem; actor?: string }
  | { type: 'stock/delete'; clientId: string; itemId: string; actor?: string }
  | {
      /** P-025 — one unit master, written by name so an edit replaces the row it names. */
      type: 'unit/save';
      clientId: string;
      unit: UnitOfMeasure;
      actor?: string;
    }
  | { type: 'unit/delete'; clientId: string; unitId: string; actor?: string }
  | {
      /** P-166 — an attribute group with the values the item screen may offer. */
      type: 'attribute/save';
      clientId: string;
      dimension: AttributeDimension;
      actor?: string;
    }
  | { type: 'attribute/delete'; clientId: string; dimensionId: string; actor?: string }
  | { type: 'order/create'; clientId: string; order: ErpOrder; actor?: string }
  | {
      type: 'order/status';
      clientId: string;
      orderId: string;
      status: OrderStatus;
      actor?: string;
    }
  | {
      type: 'order/convert';
      clientId: string;
      orderId: string;
      voucher: Voucher;
      entries: LedgerEntry[];
      actor?: string;
    }
  | { type: 'period/set'; clientId: string; period: ErpPeriod; actor?: string }
  | {
      type: 'gst/file';
      clientId: string;
      period: string;
      kind: 'gstr1' | 'gstr3b';
      stamp: { filedAt: string; ackNumber?: string; paid?: number };
      actor?: string;
    }
  | {
      type: 'gst/unfile';
      clientId: string;
      period: string;
      kind: 'gstr1' | 'gstr3b';
      actor?: string;
    }
  | {
      /**
       * P-142 — the reducer builds the bill, not the caller: the validity comes from
       * the distance typed on the dialog, and a vehicle the portal would reject never
       * reaches a book.
       */
      type: 'gst/ewayBill';
      clientId: string;
      voucherId: string;
      vehicle: string;
      distanceKm: number;
      exceptional?: boolean;
      at?: ISODateTime;
      actor?: string;
    }
  | {
      /** P-140 — capture the IRP acknowledgement on the invoice. */
      type: 'gst/eInvoiceIssue';
      clientId: string;
      voucherId: string;
      at?: ISODateTime;
      actor?: string;
    }
  | {
      type: 'gst/eInvoiceCancel';
      clientId: string;
      voucherId: string;
      reason: string;
      remarks?: string;
      at?: ISODateTime;
      actor?: string;
    }
  | {
      /** P-142 — a Part II update: more distance, or a different conveyance. */
      type: 'gst/ewayExtend';
      clientId: string;
      voucherId: string;
      reason: string;
      distanceKm: number;
      vehicle?: string;
      at?: ISODateTime;
      actor?: string;
    }
  | {
      type: 'gst/ewayCancel';
      clientId: string;
      voucherId: string;
      reason: string;
      remarks?: string;
      at?: ISODateTime;
      actor?: string;
    }
  | {
      /** P-143 — several invoices of one consignee moving on one vehicle. */
      type: 'ewaySet/add';
      clientId: string;
      voucherIds: string[];
      vehicle: string;
      from: ISODate;
      to: ISODate;
      at?: ISODateTime;
      actor?: string;
    }
  | {
      type: 'ewaySet/cancel';
      clientId: string;
      setId: string;
      reason: string;
      at?: ISODateTime;
      actor?: string;
    }
  | {
      /**
       * P-125 — a GSTR-2B statement lifted from the portal. `entries` is the whole
       * replacement set: the importer has already dropped the rows belonging to the
       * imported month and carried everything else, so the reducer only has to save
       * the array and write the audit line. Doing the scoping here instead would let
       * a caller hand in a partial statement and silently lose the rest of the month.
       */
      type: 'gstr2b/import';
      clientId: string;
      entries: Gstr2bEntry[];
      sourceFile: string;
      /** 'November 2026' — the period the statement says it covers. */
      periodLabel: string;
      added: number;
      replaced: number;
      carried: number;
      actor?: string;
    }
  | {
      type: 'brs/import';
      clientId: string;
      lines: BankStatementLine[];
      fileName: string;
      actor?: string;
    }
  | {
      type: 'brs/match';
      clientId: string;
      match: BrsMatch;
      actor?: string;
    }
  | {
      type: 'brs/unmatch';
      clientId: string;
      match: BrsMatch;
      actor?: string;
    }
  | { type: 'brs/reset'; clientId: string; actor?: string }
  | {
      type: 'pdc/status';
      clientId: string;
      voucherId: string;
      status: NonNullable<ChequeRef['status']>;
      /** P-179 — the reason a stop-pay, a bounce or a cancellation was recorded. */
      reason?: string;
      reasonCode?: ChequeReturnCode;
      /** P-179 — the day the bank will effect the clearing, which BRS reads. */
      bankDate?: ISODate;
      /** P-179 — a stop-pay is a chargeable service; the fee posts, the instrument stays open. */
      charge?: number;
      actor?: string;
    }
  | {
      /** P-179 — how the instrument is payable, changed from the register. */
      type: 'pdc/payable';
      clientId: string;
      voucherId: string;
      payableAt: NonNullable<ChequeRef['payableAt']>;
      actor?: string;
    }
  | {
      /** P-179 — a stale or cancelled instrument re-issued under a fresh number. */
      type: 'pdc/reissue';
      clientId: string;
      voucherId: string;
      number: string;
      date: ISODate;
      actor?: string;
    }
  | {
      /** P-179 / §21.4 — raise the dishonour reversal against a bounced cheque. */
      type: 'pdc/reversal';
      clientId: string;
      voucherId: string;
      actor?: string;
    }
  | {
      /** P-062 — post the mirror of an entry that was booked to reverse itself. */
      type: 'voucher/reverse';
      clientId: string;
      voucherId: string;
      /** Overrides the stored `reversesOn` when the operator reverses early. */
      on?: ISODate;
      actor?: string;
    }
  | { type: 'godown/create'; clientId: string; name: string; actor?: string }
  | {
      /** A value added from a picker's "Create new…" option. */
      type: 'master/add';
      clientId: string;
      kind: MasterListKind;
      name: string;
      /** For a custom ledger group: the base group whose reporting behaviour it inherits. */
      base?: LedgerGroup;
      /** Caller-supplied id so the form can select the new row before the store re-renders. */
      id?: string;
      actor?: string;
    }
  | { type: 'godown/setPrimary'; clientId: string; godownId: string; actor?: string }
  | { type: 'payroll/employee-create'; clientId: string; employee: Employee; actor?: string }
  | { type: 'payroll/employee-update'; clientId: string; employee: Employee; actor?: string }
  | { type: 'payroll/employee-delete'; clientId: string; employeeId: string; actor?: string }
  | {
      type: 'payroll/run-create';
      clientId: string;
      run: SalaryRun;
      /** P-056 — the Pay Voucher the run raised, carried with it so one action books both. */
      voucher?: Voucher;
      actor?: string;
    }
  | {
      /** P-057 — one register row, written or corrected for an employee-month. */
      type: 'payroll/attendance-set';
      clientId: string;
      record: AttendanceRecord;
      actor?: string;
    }
  | {
      type: 'payroll/attendance-delete';
      clientId: string;
      recordId: string;
      actor?: string;
    }
  | { type: 'costcentre/create'; clientId: string; centre: CostCentre; actor?: string }
  | { type: 'costcentre/update'; clientId: string; centre: CostCentre; actor?: string }
  | { type: 'costcentre/delete'; clientId: string; costCentreId: string; actor?: string }
  | { type: 'budget/create'; clientId: string; budget: Budget; actor?: string }
  | { type: 'budget/update'; clientId: string; budget: Budget; actor?: string }
  | { type: 'budget/delete'; clientId: string; budgetId: string; actor?: string }
  /** P-185 — a budget is asked for, then released; only the release makes it bind. */
  | {
      type: 'budget/request';
      clientId: string;
      /** Set to revise a released budget; leave it out to ask for a new one. */
      budgetId?: string;
      budget?: Budget;
      limit: number;
      control?: BudgetControl;
      alertPercent?: number;
      note?: string;
      actor?: string;
    }
  | {
      type: 'budget/decide';
      clientId: string;
      budgetId: string;
      decision: 'approved' | 'rejected';
      note?: string;
      actor?: string;
    }
  /**
   * P-126 — one disposition decided on one 2B document for one return period. Who decided and when
   * are the store's to stamp, so a screen that forgets cannot file an anonymous decision.
   */
  | {
      type: 'itc/decide';
      clientId: string;
      decision: Omit<ItcDecisionRecord, 'decidedBy' | 'decidedAt'>;
      actor?: string;
    }
  /** P-128 — the buyer's or the supplier's consent decision on one document. */
  | {
      type: 'ims/decide';
      clientId: string;
      decision: Omit<ImsDecisionRecord, 'decidedBy' | 'decidedAt'>;
      actor?: string;
    }
  /**
   * P-101 — a scenario basis, saved once and read by every statement. Leave `id` out to create,
   * send it to overwrite. The author and the timestamp are the store's to stamp for the same
   * reason a disposition is: a basis of judgement has to have somebody's name on it before a
   * return or a board pack quotes it.
   */
  | {
      type: 'scenario/save';
      clientId: string;
      scenario: Omit<ScenarioView, 'createdBy' | 'createdAt' | 'id'> & { id?: string };
      actor?: string;
    }
  | { type: 'scenario/delete'; clientId: string; scenarioId: string; actor?: string }
  /**
   * Choosing which basis a report opens on changes no number in the books, so it is written to
   * the trail and not materialised. `'base'` and an empty id both mean the statutory reading.
   */
  | { type: 'scenario/select'; clientId: string; scenarioId?: string; actor?: string }
  /** P-096 — one expected movement in the plan book: an EMI, rent, a tax instalment. */
  | {
      type: 'cashPlan/save';
      clientId: string;
      plan: Omit<CashPlan, 'createdBy' | 'createdAt' | 'id'> & { id?: string };
      actor?: string;
    }
  | { type: 'cashPlan/delete'; clientId: string; planId: string; actor?: string }
  /** P-106 — a saved reading of the report shell: statement, range, method, basis. */
  | { type: 'report/save-view'; clientId: string; view: DraftViewInput; actor?: string; replaceId?: string }
  | { type: 'report/delete-view'; clientId: string; viewId: string; actor?: string }
  /** P-054 — the purchase requisition register. */
  | { type: 'requisition/save'; clientId: string; requisition: PurchaseRequisition; actor?: string }
  | {
      type: 'requisition/status';
      clientId: string;
      requisitionId: string;
      status: RequisitionStatus;
      comment?: string;
      actor?: string;
    }
  | { type: 'requisition/convert'; clientId: string; requisitionId: string; order: ErpOrder; actor?: string }
  | { type: 'requisition/delete'; clientId: string; requisitionId: string; actor?: string }
  | { type: 'asset/create'; clientId: string; asset: FixedAsset; actor?: string }
  | { type: 'asset/delete'; clientId: string; assetId: string; actor?: string }
  | { type: 'asset/depreciate'; clientId: string; assetId: string; year: string; actor?: string }
  | { type: 'tds/challan-add'; clientId: string; challan: TdsChallan; actor?: string }
  | { type: 'interest/createScheme'; clientId: string; scheme: InterestScheme; actor?: string }
  | { type: 'features/set'; clientId: string; patch: Partial<CompanyFeatures>; actor?: string }
  | { type: 'config/set'; clientId: string; patch: Partial<CompanyConfig>; actor?: string }
  | { type: 'operator/create'; clientId: string; operator: CompanyOperator; actor?: string }
  | { type: 'operator/update'; clientId: string; operator: CompanyOperator; actor?: string }
  | { type: 'operator/delete'; clientId: string; operatorId: string; actor?: string }
  | { type: 'operator/seen'; clientId: string; operatorId: string; at: ISODateTime }
  // P-188 — a standard rate published for one date, and a currency the company adds.
  | { type: 'fx/rate'; clientId: string; code: string; date: ISODate; rate: number; actor?: string }
  | { type: 'fx/currency'; clientId: string; code: string; actor?: string }
  // P-073 — an additional-cost allocation on a purchase bill, and P-072 — the default
  // Dr/Cr entry a voucher type starts with.
  | { type: 'landed/save'; clientId: string; record: LandedCost; actor?: string }
  | { type: 'landed/delete'; clientId: string; recordId: string; actor?: string }
  | { type: 'landed/post'; clientId: string; recordId: string; actor?: string }
  | { type: 'defaults/save'; clientId: string; entry: VoucherDefaultAllocation; actor?: string }
  | { type: 'defaults/delete'; clientId: string; voucherType: VoucherType; actor?: string }
  // P-071 — a desk with a name: the types it may raise and the heads they are locked to.
  | { type: 'voucherClass/save'; clientId: string; klass: VoucherClass; actor?: string }
  | { type: 'voucherClass/delete'; clientId: string; id: string; actor?: string }
  // P-036 — a job with a plan, its own tasks and the vouchers booked to it.
  | { type: 'project/save'; clientId: string; project: Project; actor?: string }
  | { type: 'project/delete'; clientId: string; id: string; actor?: string }
  // P-217 — printable sheets the firm edits itself. A template the engine cannot render is
  // refused at the write, so a typo in a letterhead never reaches a customer's bill.
  | { type: 'print/save'; clientId: string; template: PrintTemplate; actor?: string }
  | { type: 'print/delete'; clientId: string; templateId: string; actor?: string }
  | { type: 'print/duplicate'; clientId: string; templateId: string; actor?: string }
  // Configure Sales Invoice — one settings object per workspace, saved as a whole.
  | { type: 'print/settings'; clientId: string; settings: InvoicePrintSettings; actor?: string }
  // P-214 / P-215 — reusing one company's masters in another, and grouping companies so
  // their figures can be read together. A clone that would add nothing is refused: the
  // screen shows the preview, and an empty preview should not leave an audit line behind.
  | {
      type: 'masters/clone';
      sourceId: string;
      targetId: string;
      tables: CloneTable[];
      carryOpening: boolean;
      carryBank: boolean;
      actor?: string;
    }
  | { type: 'group/save'; group: CompanyGroup }
  | { type: 'group/delete'; groupId: string }
  | { type: 'period/lock'; clientId: string; lock: PeriodLock; actor?: string }
  | {
      type: 'dataset/patch';
      clientId: string;
      patch: Partial<ErpDataset>;
      label: string;
      entity: string;
      detail: string;
      actor?: string;
    }
  | { type: 'erp/login'; clientId: string; impersonatedByAdmin: boolean }
  | { type: 'erp/logout' }
  | { type: 'admin/login'; now: number }
  | { type: 'admin/logout' }
  | { type: 'admin/touch'; now: number }
  | { type: 'impersonate/start'; clientId: string; startedAt: string; source?: 'admin' | 'cafirm'; caFirmId?: string; reason?: string; actorName?: string }
  | { type: 'impersonate/stop' }
  | { type: 'automation/run'; today: string }
  | {
      type: 'subscription/checkout';
      clientId: string;
      planTier: PlanConfig['tier'];
      cycle: BillingCycle;
      methodLabel: string;
      gatewayRef?: string | null;
      today: string;
      now: ISODateTime;
    }
  | {
      type: 'billing/processDue';
      today: string;
      now: ISODateTime;
    }
  | { type: 'billing/methodAdd'; method: SavedPaymentMethod }
  | { type: 'billing/methodRemove'; id: string; now: ISODateTime }
  | { type: 'billing/methodDefault'; id: string }
  | { type: 'ticket/create'; ticket: SupportTicket }
  | {
      type: 'ticket/reply';
      ticketId: string;
      message: TicketMessage;
      status?: TicketStatus;
    }
  | { type: 'ticket/status'; ticketId: string; status: TicketStatus; now: ISODateTime }
  | { type: 'state/reset'; state: PersistedState }
  | { type: 'state/replace'; state: PersistedState };

function cloneDefaultPlans(): PlanConfig[] {
  return DEFAULT_PLANS.map((plan) => ({ ...plan, features: [...plan.features] }));
}

function datasetOf(state: PersistedState, clientId: string): ErpDataset {
  const existing = state.erpData[clientId];
  return existing ? normalizeDataset(existing) : emptyDataset();
}

/** Actor used by every voucher-lifecycle and foundation action. */
const LIFECYCLE_ACTOR = 'Owner';

function historyEntry(
  at: ISODateTime,
  by: string,
  action: VoucherHistoryEntry['action'],
  detail: string,
): VoucherHistoryEntry {
  return { at, by, action, detail };
}

/**
 * One posted two-headed journal, raised by the system rather than typed — a cheque
 * reversal, a stop-pay charge, an auto-reversing entry. They all need the same five
 * things: the next number in the journal series, a zero-GST line pair, the posting
 * stamp, and a history line that names the record it came from.
 */
function raisedJournal(
  clientId: string,
  pool: Voucher[],
  input: {
    date: ISODate;
    at: ISODateTime;
    by: string;
    partyName: string;
    narration: string;
    debit: string;
    credit: string;
    amount: number;
    reversesVoucherId?: string;
  },
): Voucher {
  return {
    id: uid('vch'),
    clientId,
    number: nextVoucherNumber(pool, 'journal', input.date),
    type: 'journal',
    date: input.date,
    partyName: input.partyName,
    narration: input.narration,
    lines: [
      { ledgerName: input.debit, taxable: round2(input.amount), gstRate: 0 },
      { ledgerName: input.credit, taxable: round2(input.amount), gstRate: 0 },
    ],
    subtotal: round2(input.amount),
    cgst: 0,
    sgst: 0,
    igst: 0,
    total: round2(input.amount),
    createdAt: input.at,
    status: 'posted',
    postedAt: input.at,
    reversesVoucherId: input.reversesVoucherId,
    history: [historyEntry(input.at, input.by, 'created', input.narration)],
  };
}

function appendHistory(
  voucher: Voucher,
  at: ISODateTime,
  by: string,
  action: VoucherHistoryEntry['action'],
  detail: string,
): VoucherHistoryEntry[] {
  return [...(voucher.history ?? []), historyEntry(at, by, action, detail)];
}

function replaceVoucher(
  dataset: ErpDataset,
  voucherId: string,
  next: (voucher: Voucher) => Voucher,
): ErpDataset {
  return {
    ...dataset,
    vouchers: dataset.vouchers.map((voucher) => (voucher.id === voucherId ? next(voucher) : voucher)),
  };
}

/**
 * Rebuild `dataset.ledgers` from the live vouchers. Every lifecycle transition
 * funnels through this so posting state and ledger rows can never drift apart.
 */
function withRegeneratedLedgers(dataset: ErpDataset): ErpDataset {
  return { ...dataset, ledgers: datasetLedgersFor(dataset) };
}

/**
 * Create the ledger masters a fresh posting references but the chart of accounts
 * does not have yet, so the books never point at a missing name.
 */
function withAutoAccounts(
  dataset: ErpDataset,
  entries: LedgerEntry[],
): { dataset: ErpDataset; added: number } {
  const known = new Set(dataset.accounts.map((account) => account.name.trim().toLowerCase()));
  const autoAccounts: LedgerAccount[] = [];
  for (const entry of entries) {
    const key = entry.ledgerName.trim().toLowerCase();
    if (!key || known.has(key)) continue;
    known.add(key);
    autoAccounts.push({
      id: uid('acct'),
      name: entry.ledgerName.trim(),
      group: entry.group,
      openingBalance: 0,
      openingType:
        entry.group === 'debtor' || entry.group === 'asset' || entry.group === 'expense'
          ? 'dr'
          : 'cr',
    });
  }
  return {
    dataset: autoAccounts.length > 0 ? { ...dataset, accounts: [...dataset.accounts, ...autoAccounts] } : dataset,
    added: autoAccounts.length,
  };
}

function stampAccounts(
  dataset: ErpDataset,
  names: string[],
  actor: string,
  at: ISODateTime,
): ErpDataset {
  const touched = new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean));
  if (touched.size === 0) return dataset;
  return {
    ...dataset,
    accounts: dataset.accounts.map((account) =>
      touched.has(account.name.trim().toLowerCase())
        ? { ...account, lastAlteredBy: actor, lastAlteredAt: at }
        : account,
    ),
  };
}

export function reducer(state: PersistedState, action: AppAction): PersistedState {
  switch (action.type) {
    case 'client/toggle':
      return {
        ...state,
        clients: state.clients.map((client) =>
          client.id === action.id ? { ...client, isActive: !client.isActive } : client,
        ),
      };

    case 'client/companyStatus': {
      const client = state.clients.find((row) => row.id === action.id);
      if (!client) return state;
      // The rules refuse an illegal move here too, so a stale screen cannot force one.
      if (transitionProblem(client, action.transition, { reason: action.reason }).length) {
        return state;
      }
      const rule = transitionRule(action.transition);
      const base = datasetOf(state, action.id);
      const dataset = withAudit(
        base,
        action.actor,
        rule.label,
        client.businessName,
        transitionAudit(action.transition, client, action.reason).detail,
      );
      const patch: Partial<TenantClient> = { companyStatus: rule.to };
      if (action.transition === 'shut') {
        patch.shutAt = action.at;
        patch.shutReason = action.reason?.trim();
      }
      if (action.transition === 'reopen') {
        patch.reopenedAt = action.at;
        patch.shutReason = undefined;
      }
      if (action.transition === 'archive') {
        patch.archivedAt = action.at;
      }
      if (action.transition === 'restore') {
        patch.archivedAt = undefined;
      }
      return {
        ...state,
        clients: state.clients.map((row) =>
          row.id === action.id ? { ...row, ...patch } : row,
        ),
        erpData: { ...state.erpData, [action.id]: dataset },
      };
    }

    case 'client/update':
      return {
        ...state,
        clients: state.clients.map((client) =>
          client.id === action.id ? { ...client, ...action.patch } : client,
        ),
      };

    case 'client/profile': {
      const target = state.clients.find((client) => client.id === action.clientId);
      if (!target) return state;
      const next = { ...target, ...action.patch };
      const dataset = withAudit(
        datasetOf(state, action.clientId),
        action.actor,
        'Company profile changed',
        next.businessName,
        action.detail,
      );
      return {
        ...state,
        clients: state.clients.map((client) => (client.id === action.clientId ? next : client)),
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'client/create':
      return {
        ...state,
        clients: [...state.clients, action.client],
        erpData: { ...state.erpData, [action.client.id]: action.dataset },
      };

    case 'client/resetCredentials': {
      const target = state.clients.find((candidate) => candidate.id === action.id);
      if (!target) return state;
      // J-3 — two things changed here. The secret is digested before it reaches the store, and the
      // rotation is written to the client's own audit trail, because an owner is entitled to know
      // that somebody who is not them moved the door key.
      const dataset = withAudit(
        datasetOf(state, action.id),
        action.actor ?? 'Console',
        'Portal password reset',
        target.businessName,
        'A new portal password was issued and must be changed at the next sign-in.',
      );
      return {
        ...state,
        clients: state.clients.map((client) =>
          client.id === action.id
            ? {
                ...client,
                credentials: {
                  ...client.credentials,
                  ...sealCredential(action.password, {
                    mustChangePassword: action.mustChangePassword ?? true,
                  }),
                },
              }
            : client,
        ),
        erpData: { ...state.erpData, [action.id]: dataset },
      };
    }

    case 'credential/change': {
      const client = state.clients.find((candidate) => candidate.id === action.clientId);
      if (!client) return state;
      const dataset = withAudit(
        datasetOf(state, action.clientId),
        action.actor,
        'Password changed by the user',
        client.businessName,
        client.credentials.portalId,
      );
      return {
        ...state,
        clients: state.clients.map((candidate) => {
          if (candidate.id !== action.clientId) return candidate;
          if (action.userId) {
            return {
              ...candidate,
              users: (candidate.users ?? []).map((user) =>
                user.id === action.userId
                  ? {
                      ...user,
                      ...sealCredential(action.password, { mustChangePassword: false }),
                    }
                  : user,
              ),
            };
          }
          return {
            ...candidate,
            credentials: {
              ...candidate.credentials,
              ...sealCredential(action.password, { mustChangePassword: false }),
            },
          };
        }),
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'client/userAdd': {
      const client = state.clients.find((candidate) => candidate.id === action.clientId);
      if (!client) return state;
      const users = client.users ?? [];
      if (users.some((user) => user.loginId.toLowerCase() === action.user.loginId.toLowerCase())) {
        return state;
      }
      const dataset = withAudit(
        datasetOf(state, action.clientId),
        action.actor ?? 'CA firm',
        'Client user created',
        client.businessName,
        `Login ${action.user.loginId} added`,
      );
      return {
        ...state,
        clients: state.clients.map((candidate) =>
          candidate.id === action.clientId
            ? { ...candidate, users: [...users, action.user] }
            : candidate,
        ),
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'client/userReset': {
      const client = state.clients.find((candidate) => candidate.id === action.clientId);
      const target = client?.users?.find((user) => user.id === action.userId);
      if (!client || !target) return state;
      const dataset = withAudit(
        datasetOf(state, action.clientId),
        action.actor ?? 'CA firm',
        'Client password reset',
        client.businessName,
        `Login ${target.loginId} rotated`,
      );
      return {
        ...state,
        clients: state.clients.map((candidate) =>
          candidate.id === action.clientId
            ? {
                ...candidate,
                users: (candidate.users ?? []).map((user) =>
                  user.id === action.userId
                    ? {
                        ...user,
                        ...sealCredential(action.password, {
                          mustChangePassword: action.mustChangePassword ?? true,
                        }),
                      }
                    : user,
                ),
              }
            : candidate,
        ),
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'client/userRemove': {
      const client = state.clients.find((candidate) => candidate.id === action.clientId);
      const target = client?.users?.find((user) => user.id === action.userId);
      if (!client || !target) return state;
      const dataset = withAudit(
        datasetOf(state, action.clientId),
        action.actor ?? 'CA firm',
        'Client user removed',
        client.businessName,
        `Login ${target.loginId} revoked`,
      );
      return {
        ...state,
        clients: state.clients.map((candidate) =>
          candidate.id === action.clientId
            ? {
                ...candidate,
                users: (candidate.users ?? []).filter((user) => user.id !== action.userId),
              }
            : candidate,
        ),
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'cafirm/create':
      return { ...state, caFirms: [...state.caFirms, action.firm] };

    case 'cafirm/update':
      return {
        ...state,
        caFirms: state.caFirms.map((firm) =>
          firm.id === action.id ? { ...firm, ...action.patch } : firm,
        ),
      };

    case 'cafirm/resetPassword':
      return {
        ...state,
        caFirms: state.caFirms.map((firm) =>
          firm.id === action.id
            ? {
                ...firm,
                ...sealCredential(action.password, {
                  mustChangePassword: action.mustChangePassword ?? true,
                }),
              }
            : firm,
        ),
      };

    case 'cafirm/credentialChange':
      return {
        ...state,
        caFirms: state.caFirms.map((firm) =>
          firm.id === action.id
            ? { ...firm, ...sealCredential(action.password, { mustChangePassword: false }) }
            : firm,
        ),
      };

    case 'cafirm/login':
      return {
        ...state,
        caFirmSession: {
          caFirmId: action.caFirmId,
          expiresAt: nextAdminExpiry(action.now),
          memberId: action.memberId,
          memberName: action.memberName,
          memberRole: action.memberRole,
        },
      };

    case 'cafirm/logout': {
      const fromFirm = state.impersonation?.source === 'cafirm';
      return {
        ...state,
        caFirmSession: null,
        impersonation: fromFirm ? null : state.impersonation,
        erpSession: fromFirm ? null : state.erpSession,
      };
    }

    case 'cafirm/touch':
      if (!state.caFirmSession) return state;
      return {
        ...state,
        caFirmSession: { ...state.caFirmSession, expiresAt: nextAdminExpiry(action.now) },
      };

    case 'plan/update':
      return {
        ...state,
        plans: state.plans.map((plan) =>
          plan.tier === action.plan.tier ? action.plan : plan,
        ),
      };

    case 'plans/reset':
      return {
        ...state,
        plans: cloneDefaultPlans(),
        trialDays: DEFAULT_TRIAL_DAYS,
      };

    case 'trialDays/set':
      return { ...state, trialDays: clampNumber(action.days, 1, 365) };

    case 'settings/update':
      return {
        ...state,
        settings: { ...state.settings, ...action.patch },
      };

    case 'rules/update':
      return { ...state, rules: action.rules };

    case 'template/update':
      return { ...state, template: { body: action.body } };

    case 'reminder/log':
      return {
        ...state,
        reminderLogs: [action.entry, ...state.reminderLogs].slice(0, 250),
      };

    case 'voucher/create': {
      const base = datasetOf(state, action.clientId);
      // P-071 — a class is a restriction, so it is checked where every save has to pass, not
      // only on the screen that offered it. A voucher naming a class it is not in, or posting
      // outside the heads that class locks, is not written at all.
      if (action.voucher.voucherClass) {
        const klass = (base.voucherClasses ?? []).find(
          (row) => row.id === action.voucher.voucherClass,
        );
        if (voucherClassRefusal(klass, action.voucher, action.entries)) return state;
      }
      // P-036 — a project name on a voucher is a claim about where the money belongs, so an id
      // the company does not hold is refused rather than stored as an orphan tag.
      if (action.voucher.projectId) {
        const known = (base.projects ?? []).some((row) => row.id === action.voucher.projectId);
        if (!known) return state;
      }
      const meta = VOUCHER_META[action.voucher.type];
      // P-185 — the budget control is enforced by the store, not by the screen that happens to be
      // open. An entry crossing a released limit under `approve` joins the maker-checker queue the
      // day book already shows; under `block` it is not written at all.
      const gate = voucherBudgetGate(base, action.voucher);
      if (gate.verdict === 'block') return state;
      const heldByBudget = gate.verdict === 'approval';
      // A warn overrun saves, so the only place it can survive is the change log — the register
      // promises the overrun "stays on record", and a breach nobody can find later is not a record.
      const overrun = gate.breaches.length ? budgetApprovalStamp(gate) : '';
      const creator = action.actor ?? 'Workspace user';
      const staged: ErpDataset = {
        ...base,
        vouchers: [
          ...base.vouchers,
          {
            ...action.voucher,
            isPostDated: isInstrumentPostDated(action.voucher),
            status: heldByBudget ? 'approval' : action.voucher.status,
            approval: heldByBudget
              ? {
                  requestedAt: nowISO(),
                  requestedBy: creator,
                  comment: budgetApprovalStamp(gate),
                }
              : action.voucher.approval,
            // P-105 — the write itself goes on the entry. A conduct summary that counts alterations
            // but not entries cannot tell the person who types a lot from the person who keeps
            // re-opening what they typed, which is the whole comparison the report exists for.
            history: action.voucher.history?.length
              ? action.voucher.history
              : [
                  historyEntry(
                    nowISO(),
                    creator,
                    'created',
                    `${meta.label} ${action.voucher.number} entered · ${action.voucher.total.toFixed(2)}`,
                  ),
                ],
          },
        ],
        orders: action.order ? [action.order, ...base.orders] : base.orders,
      };
      const { dataset: withAccounts, added } = withAutoAccounts(staged, action.entries);
      // The caller's entries seed the auto-master pass; the stored posting is
      // always the regenerated one so created, altered and deleted vouchers
      // share a single set of maths.
      const dataset = withAudit(
        withRegeneratedLedgers(withAccounts),
        creator,
        action.voucher.posting === false ? 'Document created' : 'Voucher posted',
        `${meta.label} ${action.voucher.number}`,
        `${action.voucher.partyName || 'No party'} · ${action.voucher.total.toFixed(2)}${
          added > 0 ? ` · ${added} ledger${added === 1 ? '' : 's'} added` : ''
        }${overrun ? ` · ${overrun}` : ''}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'voucher/import': {
      if (action.vouchers.length === 0) return state;
      const base = datasetOf(state, action.clientId);
      const staged: ErpDataset = { ...base, vouchers: [...base.vouchers, ...action.vouchers] };
      const { dataset: withAccounts } = withAutoAccounts(staged, action.entries);
      const dataset = withAudit(
        withRegeneratedLedgers(withAccounts),
        action.actor ?? 'Workspace user',
        'Data imported',
        'BUSY migration',
        `${countOf(action.vouchers.length, 'voucher')} imported with balanced ledgers`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'tally/import': {
      const base = datasetOf(state, action.clientId);
      const staged: ErpDataset = {
        ...base,
        accounts: [...base.accounts, ...action.accounts],
        stockItems: [...base.stockItems, ...action.stockItems],
        vouchers: [...base.vouchers, ...action.vouchers],
      };
      const dataset = withAudit(
        withRegeneratedLedgers(staged),
        action.actor ?? 'Workspace user',
        'Tally data imported',
        'Tally migration',
        `${countOf(action.accounts.length, 'ledger')} · ${countOf(action.stockItems.length, 'stock item')} · ${countOf(action.vouchers.length, 'voucher')} appended from Tally XML`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'voucher/replaceAll': {
      const previous = datasetOf(state, action.clientId);
      const dataset = withAudit(
        normalizeDataset(action.dataset),
        action.actor ?? 'Workspace user',
        'Books restored',
        'JSON backup',
        `${countOf(action.dataset.vouchers.length, 'voucher')} replaced (${countOf(previous.vouchers.length, 'voucher')} before)`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'voucher/alter': {
      const base = datasetOf(state, action.clientId);
      const existing = base.vouchers.find((voucher) => voucher.id === action.voucher.id);
      if (!existing || existing.deleted) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const meta = VOUCHER_META[action.voucher.type];
      // P-185 — an alteration is re-tested, with the entry's own postings backed out, so growing a
      // bill cannot slip past a limit the original save was inside.
      const gate = action.submission ? null : voucherBudgetGate(base, action.voucher);
      const heldByBudget = gate?.verdict === 'approval';
      if (gate?.verdict === 'block') return state;
      const reason = (action.reason ?? '').trim();
      const submission = action.submission === true;
      const overrun = gate?.breaches.length ? budgetApprovalStamp(gate) : '';
      const stepDetail = submission
        ? `${meta.label} ${action.voucher.number} submitted for approval · ${action.voucher.total.toFixed(2)}`
        : `${meta.label} ${action.voucher.number} altered · ${action.voucher.total.toFixed(2)}${
            reason ? ` · reason: ${reason}` : ''
          }${overrun ? ` · ${overrun}` : ''}`;
      let approval: ApprovalRecord | undefined;
      if (heldByBudget) {
        approval = { requestedAt: at, requestedBy: actor, comment: budgetApprovalStamp(gate!) };
      } else if (submission) {
        approval = { requestedAt: at, requestedBy: actor };
      } else {
        approval = action.voucher.approval ?? existing.approval;
      }
      const altered: Voucher = {
        ...action.voucher,
        clientId: action.clientId,
        // P-063 — the badge is derived from the dates on the entry, never typed, so an
        // alteration that moves the cheque or the effective date cannot leave it stale.
        isPostDated: isInstrumentPostDated(action.voucher),
        status: heldByBudget
          ? 'approval'
          : (action.voucher.status ?? existing.status ?? 'posted'),
        approval,
        postedAt: action.voucher.postedAt ?? existing.postedAt,
        // P-105 — a submission re-posts the same entry, so the reason the last alteration was
        // given stays on the record instead of being blanked by a status change.
        alterReason: submission ? (existing.alterReason ?? action.voucher.alterReason) : reason || undefined,
        history: appendHistory(
          existing,
          at,
          actor,
          submission ? 'submitted' : 'altered',
          stepDetail,
        ),
      };
      const staged = replaceVoucher(base, altered.id, () => altered);
      const touched = [
        ...altered.lines.map((line) => line.ledgerName),
        altered.partyName,
        ...base.vouchers
          .filter((voucher) => voucher.id === altered.id)
          .flatMap((voucher) => voucher.lines.map((line) => line.ledgerName)),
      ];
      const dataset = withAudit(
        stampAccounts(withRegeneratedLedgers(staged), touched, actor, at),
        actor,
        submission ? 'Voucher submitted' : 'Voucher altered',
        `${meta.label} ${altered.number}`,
        `${altered.partyName || 'No party'} · ${altered.total.toFixed(2)}${
          !submission && reason ? ` · ${reason}` : ''
        }${overrun ? ` · ${overrun}` : ''}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'voucher/delete': {
      const base = datasetOf(state, action.clientId);
      const existing = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!existing || existing.deleted) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const reason = action.reason.trim() || 'No reason recorded';
      const meta = VOUCHER_META[existing.type];
      // Tombstone, never splice: the register and the audit trail still need to
      // be able to explain what was removed, but the books must forget it.
      const tombstone: Voucher = {
        ...existing,
        deleted: true,
        deleteReason: reason,
        status: 'unposted',
        history: appendHistory(
          existing,
          at,
          actor,
          'deleted',
          `${meta.label} ${existing.number} deleted · ${reason}`,
        ),
      };
      const staged = replaceVoucher(base, existing.id, () => tombstone);
      const dataset = withAudit(
        withRegeneratedLedgers(staged),
        actor,
        'Voucher deleted',
        `${meta.label} ${existing.number}`,
        `${existing.partyName || 'No party'} · ${existing.total.toFixed(2)} · ${reason}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'voucher/post': {
      const base = datasetOf(state, action.clientId);
      const existing = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!existing || existing.deleted || !isPostingVoucher(existing.type)) return state;
      if (existing.status === 'posted') return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const meta = VOUCHER_META[existing.type];
      const staged = replaceVoucher(base, existing.id, (voucher) => ({
        ...voucher,
        status: 'posted',
        posting: true,
        postedAt: at,
        history: appendHistory(
          voucher,
          at,
          actor,
          'reposted',
          `${meta.label} ${voucher.number} posted to the books`,
        ),
      }));
      const dataset = withAudit(
        withRegeneratedLedgers(staged),
        actor,
        'Voucher posted',
        `${meta.label} ${existing.number}`,
        `${existing.partyName || 'No party'} · ${existing.total.toFixed(2)}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'voucher/unpost': {
      const base = datasetOf(state, action.clientId);
      const existing = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!existing || existing.deleted || existing.status === 'unposted') return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const meta = VOUCHER_META[existing.type];
      const staged = replaceVoucher(base, existing.id, (voucher) => ({
        ...voucher,
        status: 'unposted',
        history: appendHistory(
          voucher,
          at,
          actor,
          'unposted',
          `${meta.label} ${voucher.number} taken out of the books`,
        ),
      }));
      const dataset = withAudit(
        withRegeneratedLedgers(staged),
        actor,
        'Voucher unposted',
        `${meta.label} ${existing.number}`,
        `${existing.partyName || 'No party'} · ${existing.total.toFixed(2)} · ledger entries withdrawn`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'voucher/approve': {
      const base = datasetOf(state, action.clientId);
      const existing = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!existing || existing.deleted) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const meta = VOUCHER_META[existing.type];
      const approval: ApprovalRecord = {
        requestedAt: existing.approval?.requestedAt ?? existing.createdAt,
        requestedBy: existing.approval?.requestedBy ?? actor,
        decidedAt: at,
        decidedBy: action.by,
        decision: 'approved',
        comment: action.comment,
      };
      const staged = replaceVoucher(base, existing.id, (voucher) => ({
        ...voucher,
        status: isPostingVoucher(voucher.type) ? 'posted' : 'draft',
        posting: isPostingVoucher(voucher.type) ? true : voucher.posting,
        postedAt: isPostingVoucher(voucher.type) ? at : voucher.postedAt,
        approval,
        history: appendHistory(
          voucher,
          at,
          action.by,
          'approved',
          `${meta.label} ${voucher.number} approved${action.comment ? ` · ${action.comment}` : ''}`,
        ),
      }));
      const dataset = withAudit(
        withRegeneratedLedgers(staged),
        actor,
        'Voucher approved',
        `${meta.label} ${existing.number}`,
        `Approved by ${action.by}${action.comment ? ` · ${action.comment}` : ''}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'voucher/reject': {
      const base = datasetOf(state, action.clientId);
      const existing = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!existing || existing.deleted) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const meta = VOUCHER_META[existing.type];
      const approval: ApprovalRecord = {
        requestedAt: existing.approval?.requestedAt ?? existing.createdAt,
        requestedBy: existing.approval?.requestedBy ?? actor,
        decidedAt: at,
        decidedBy: action.by,
        decision: 'rejected',
        comment: action.comment,
      };
      const staged = replaceVoucher(base, existing.id, (voucher) => ({
        ...voucher,
        status: 'draft',
        approval,
        history: appendHistory(
          voucher,
          at,
          action.by,
          'rejected',
          `${meta.label} ${voucher.number} rejected${action.comment ? ` · ${action.comment}` : ''}`,
        ),
      }));
      const dataset = withAudit(
        withRegeneratedLedgers(staged),
        actor,
        'Voucher rejected',
        `${meta.label} ${existing.number}`,
        `Rejected by ${action.by}${action.comment ? ` · ${action.comment}` : ''}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'account/create': {
      const base = datasetOf(state, action.clientId);
      const dataset = withAudit(
        { ...base, accounts: [...base.accounts, action.account] },
        action.actor ?? 'Workspace user',
        'Ledger created',
        action.account.name,
        `${action.account.group} · opening ${action.account.openingType.toUpperCase()} ${action.account.openingBalance}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'account/update': {
      const base = datasetOf(state, action.clientId);
      const existing = base.accounts.find((account) => account.id === action.account.id);
      if (!existing) return state;
      const at = nowISO();
      const actor = action.actor ?? 'Workspace user';
      // A master screen may not render every statutory field yet, so anything it
      // leaves undefined falls back to what the stored master already knows.
      const incoming = action.account;
      const merged: LedgerAccount = {
        ...existing,
        ...incoming,
        alias: incoming.alias ?? existing.alias,
        subGroup: incoming.subGroup ?? existing.subGroup,
        taxability: incoming.taxability ?? existing.taxability,
        classOfSupply: incoming.classOfSupply ?? existing.classOfSupply,
        natureOfTransaction: incoming.natureOfTransaction ?? existing.natureOfTransaction,
        stateCode: incoming.stateCode ?? existing.stateCode,
        addresses: Array.isArray(incoming.addresses) ? incoming.addresses : (existing.addresses ?? []),
        creditLimit: Number(incoming.creditLimit ?? existing.creditLimit) || 0,
        billwise: incoming.billwise ?? existing.billwise ?? false,
        interestSchemeId: incoming.interestSchemeId ?? existing.interestSchemeId,
        msmeUdyam: incoming.msmeUdyam ?? existing.msmeUdyam,
        bank: incoming.bank ?? existing.bank,
        profile: incoming.profile ?? existing.profile,
        lastAlteredBy: actor,
        lastAlteredAt: at,
      };
      const dataset = withAudit(
        {
          ...base,
          accounts: base.accounts.map((account) =>
            account.id === action.account.id ? merged : account,
          ),
        },
        actor,
        'Ledger updated',
        merged.name,
        `${existing.group} → ${merged.group} · opening ${merged.openingType.toUpperCase()} ${merged.openingBalance}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'account/delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.accounts.find((account) => account.id === action.accountId);
      if (!target || target.isSystem) return state;
      const dataset = withAudit(
        {
          ...base,
          accounts: base.accounts.filter((account) => account.id !== action.accountId),
        },
        action.actor ?? 'Workspace user',
        'Ledger deleted',
        target.name,
        `${target.group} master removed from chart of accounts`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'stock/create': {
      const base = datasetOf(state, action.clientId);
      const dataset = withAudit(
        { ...base, stockItems: [...base.stockItems, action.item] },
        action.actor ?? 'Workspace user',
        'Stock item created',
        action.item.name,
        `${action.item.sku} · HSN ${action.item.hsn} · GST ${action.item.gstRate}%`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'stock/update': {
      const base = datasetOf(state, action.clientId);
      const existing = base.stockItems.find((item) => item.id === action.item.id);
      if (!existing) return state;
      const dataset = withAudit(
        {
          ...base,
          stockItems: base.stockItems.map((item) =>
            item.id === action.item.id ? action.item : item,
          ),
        },
        action.actor ?? 'Workspace user',
        'Stock item updated',
        action.item.name,
        `${existing.sku} → ${action.item.sku} · reorder ${action.item.reorderLevel} ${action.item.unit}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'stock/delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.stockItems.find((item) => item.id === action.itemId);
      if (!target) return state;
      const dataset = withAudit(
        {
          ...base,
          stockItems: base.stockItems.filter((item) => item.id !== action.itemId),
        },
        action.actor ?? 'Workspace user',
        'Stock item deleted',
        target.name,
        `${target.sku} master removed from inventory`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'unit/save': {
      const base = datasetOf(state, action.clientId);
      const name = action.unit.name.trim();
      if (!name) return state;
      // P-025 — a bill line finds its unit by name, so two masters called "Kg" would make the
      // decimal policy and the GST code of a line depend on which row the lookup happened to
      // reach. A clash is refused instead of merged, same rule as every other master here.
      const clash = base.units.find(
        (row) => row.id !== action.unit.id && row.name.trim().toLowerCase() === name.toLowerCase(),
      );
      if (clash) return state;
      const baseUnit = action.unit.baseUnit?.trim() ?? '';
      // "1 Box = 12 Box" is not a conversion, it is a multiplier that never stops.
      if (baseUnit && baseUnit.toLowerCase() === name.toLowerCase()) return state;
      const saved: UnitOfMeasure = {
        ...action.unit,
        name,
        uqc: (action.unit.uqc || 'NOS').trim().toUpperCase(),
        baseUnit: baseUnit || undefined,
        factor: baseUnit ? Number(action.unit.factor) || 0 : undefined,
      };
      const isEdit = base.units.some((row) => row.id === saved.id);
      const dataset = withAudit(
        {
          ...base,
          units: isEdit
            ? base.units.map((row) => (row.id === saved.id ? saved : row))
            : [...base.units, saved],
        },
        action.actor ?? 'Workspace user',
        isEdit ? 'Unit updated' : 'Unit created',
        saved.name,
        `GST unit ${saved.uqc} · ${saved.decimals} decimal${saved.decimals === 1 ? '' : 's'}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'unit/delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.units.find((row) => row.id === action.unitId);
      if (!target) return state;
      // P-025 — the usage rule lives in the unit module so the master screen can quote the same
      // counts it refuses on. A unit that a live voucher priced its quantity in is not spare
      // master data: deleting it would leave a day-book line with a unit and no decimal policy.
      const used = unitUsage(base.stockItems, base.vouchers, target.name);
      if (used.items || used.vouchers) return state;
      const dataset = withAudit(
        { ...base, units: base.units.filter((row) => row.id !== action.unitId) },
        action.actor ?? 'Workspace user',
        'Unit deleted',
        target.name,
        `${target.uqc} removed — no item or voucher was using it`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'attribute/save': {
      const base = datasetOf(state, action.clientId);
      const name = action.dimension.name.trim();
      if (!name) return state;
      const clash = base.attributes.find(
        (row) => row.id !== action.dimension.id && row.name.trim().toLowerCase() === name.toLowerCase(),
      );
      if (clash) return state;
      const existing = base.attributes.find((row) => row.id === action.dimension.id);
      const saved: AttributeDimension = {
        ...action.dimension,
        name,
        values: [
          ...new Set(
            (action.dimension.values ?? []).map((value) => value.trim()).filter(Boolean),
          ),
        ],
      };
      // Items carry the answer under the group's name, so renaming "Colour" to "Shade" moves
      // the answers with it instead of leaving every item blank.
      const renamed = existing && existing.name !== saved.name;
      const stripOld = renamed ? existing.name : '';
      const stockItems = renamed
        ? base.stockItems.map((item) => {
            if (!item.attributes) return item;
            const had = item.attributes[stripOld];
            if (had === undefined) return item;
            const rest = Object.fromEntries(
              Object.entries(item.attributes).filter(
                ([key]) => key.trim().toLowerCase() !== stripOld.trim().toLowerCase(),
              ),
            );
            return { ...item, attributes: { ...rest, [saved.name]: had } };
          })
        : base.stockItems;
      const dataset = withAudit(
        {
          ...base,
          stockItems,
          attributes: existing
            ? base.attributes.map((row) => (row.id === saved.id ? saved : row))
            : [...base.attributes, saved],
        },
        action.actor ?? 'Workspace user',
        existing ? 'Attribute group updated' : 'Attribute group created',
        saved.name,
        `${saved.values.length} value${saved.values.length === 1 ? '' : 's'} on the pick list`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'attribute/delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.attributes.find((row) => row.id === action.dimensionId);
      if (!target) return state;
      const key = target.name.trim().toLowerCase();
      const dataset = withAudit(
        {
          ...base,
          attributes: base.attributes.filter((row) => row.id !== action.dimensionId),
          // The answers go with the question, or every item keeps a value nothing reads.
          stockItems: base.stockItems.map((item) => {
            if (!item.attributes) return item;
            const rest = Object.fromEntries(
              Object.entries(item.attributes).filter(
                ([name]) => name.trim().toLowerCase() !== key,
              ),
            );
            return { ...item, attributes: Object.keys(rest).length ? rest : undefined };
          }),
        },
        action.actor ?? 'Workspace user',
        'Attribute group deleted',
        target.name,
        `removed from ${base.stockItems.filter((item) => item.attributes?.[target.name]).length} item master${
          base.stockItems.filter((item) => item.attributes?.[target.name]).length === 1 ? '' : 's'
        }`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'order/create': {
      const base = datasetOf(state, action.clientId);
      const dataset = withAudit(
        { ...base, orders: [action.order, ...base.orders] },
        action.actor ?? 'Workspace user',
        'Order created',
        `${action.order.kind} ${action.order.number}`,
        `${action.order.partyName} · ${action.order.total.toFixed(2)}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'order/status': {
      const base = datasetOf(state, action.clientId);
      const target = base.orders.find((order) => order.id === action.orderId);
      if (!target) return state;
      const dataset = withAudit(
        {
          ...base,
          orders: base.orders.map((order) =>
            order.id === action.orderId ? { ...order, status: action.status } : order,
          ),
        },
        action.actor ?? 'Workspace user',
        `Order ${action.status}`,
        `${target.kind} ${target.number}`,
        `${target.partyName} · ${target.total.toFixed(2)}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'order/convert': {
      const base = datasetOf(state, action.clientId);
      const target = base.orders.find((order) => order.id === action.orderId);
      if (!target) return state;
      let dataset: ErpDataset = {
        ...base,
        vouchers: [...base.vouchers, action.voucher],
        ledgers: [...base.ledgers, ...action.entries],
        orders: base.orders.map((order) =>
          order.id === action.orderId
            ? {
                ...order,
                status: 'closed',
                convertedVoucherId: action.voucher.id,
              }
            : order,
        ),
      };
      dataset = withAudit(
        dataset,
        action.actor ?? 'Workspace user',
        'Order converted',
        `${target.kind} ${target.number}`,
        `Converted to sales voucher ${action.voucher.number} · ${action.voucher.total.toFixed(2)}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'period/set': {
      const base = datasetOf(state, action.clientId);
      const dataset = withAudit(
        { ...base, period: action.period },
        action.actor ?? 'Workspace user',
        'Period changed',
        action.period.label,
        `${action.period.from} to ${action.period.to}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'gst/file': {
      const base = datasetOf(state, action.clientId);
      const existing = base.gstFilings.find((entry) => entry.period === action.period);
      const filing = existing ?? { period: action.period };
      const updated: ErpDataset = {
        ...base,
        gstFilings: existing
          ? base.gstFilings.map((entry) =>
              entry.period === action.period
                ? { ...entry, [action.kind]: action.stamp }
                : entry,
            )
          : [...base.gstFilings, { ...filing, [action.kind]: action.stamp }],
      };
      const dataset = withAudit(
        updated,
        action.actor ?? 'Workspace user',
        'Return filed',
        `${action.kind.toUpperCase()} ${action.period}`,
        action.stamp.ackNumber ? `ACK ${action.stamp.ackNumber}` : 'Marked as filed',
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'gst/unfile': {
      const base = datasetOf(state, action.clientId);
      const dataset = withAudit(
        {
          ...base,
          gstFilings: base.gstFilings.map((entry) =>
            entry.period === action.period ? { ...entry, [action.kind]: undefined } : entry,
          ),
        },
        action.actor ?? 'Workspace user',
        'Return unmarked',
        `${action.kind.toUpperCase()} ${action.period}`,
        'Filing stamp removed',
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'gst/ewayBill': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      // A bill already on the invoice is not silently replaced — an active or lapsed
      // document has to be cancelled first, the way the portal insists.
      if (!target || (target.ewayBill && !target.ewayBill.cancelledAt)) return state;
      if (!isVehicleNumber(action.vehicle)) return state;
      const at = action.at ?? nowISO();
      const bill = makeEWayBill(
        target,
        { vehicle: action.vehicle, distanceKm: action.distanceKm, exceptional: action.exceptional },
        at,
      );
      const dataset = withAudit(
        {
          ...base,
          vouchers: base.vouchers.map((voucher) =>
            voucher.id === action.voucherId ? { ...voucher, ewayBill: bill } : voucher,
          ),
        },
        action.actor ?? 'Workspace user',
        'e-Way bill generated',
        `${target.number}`,
        `EWB ${bill.number} · vehicle ${bill.vehicle} · valid to ${bill.validUntil}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'gst/ewayExtend': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!target?.ewayBill) return state;
      const at = action.at ?? nowISO();
      const draft = {
        reason: action.reason,
        distanceKm: action.distanceKm,
        vehicle: action.vehicle,
        at,
        actor: action.actor ?? 'Workspace user',
      };
      if (eWayExtensionBlock(target.ewayBill, draft)) return state;
      const bill = extendEWayBill(target.ewayBill, draft);
      const dataset = withAudit(
        {
          ...base,
          vouchers: base.vouchers.map((voucher) =>
            voucher.id === action.voucherId ? { ...voucher, ewayBill: bill } : voucher,
          ),
        },
        draft.actor,
        'e-Way bill extended',
        `${target.number}`,
        `Part II ${reasonLabel(EWAY_EXTENSION_REASONS, action.reason)} · valid to ${bill.validUntil}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'gst/ewayCancel': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!target?.ewayBill) return state;
      const at = action.at ?? nowISO();
      const draft = { reason: action.reason, remarks: action.remarks, at };
      if (eWayCancelBlock(target.ewayBill, draft)) return state;
      const bill = cancelEWayBill(target.ewayBill, draft);
      const dataset = withAudit(
        {
          ...base,
          vouchers: base.vouchers.map((voucher) =>
            voucher.id === action.voucherId ? { ...voucher, ewayBill: bill } : voucher,
          ),
        },
        action.actor ?? 'Workspace user',
        'e-Way bill cancelled',
        `${target.number}`,
        `EWB ${bill.number} · ${reasonLabel(EWAY_CANCEL_REASONS, action.reason)}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'gst/eInvoiceIssue': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      // Only an eligible invoice with no live IRN, so a re-click cannot mint a second one.
      if (!target || !eInvoiceEligible(target) || eInvoiceState(target) !== 'none') return state;
      const ack = makeEInvoiceAck(target, action.at ?? nowISO());
      const dataset = withAudit(
        {
          ...base,
          vouchers: base.vouchers.map((voucher) =>
            voucher.id === action.voucherId
              ? { ...voucher, einvoice: ack, irn: ack.irn }
              : voucher,
          ),
        },
        action.actor ?? 'Workspace user',
        'e-Invoice generated',
        `${target.number}`,
        `IRN ${ack.irn.slice(0, 12)}… · ACK ${ack.ackNumber}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'gst/eInvoiceCancel': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!target?.einvoice) return state;
      const at = action.at ?? nowISO();
      if (eInvoiceCancelBlock(target.einvoice, at, action.reason)) return state;
      const ack = cancelEInvoice(target.einvoice, { reason: action.reason, remarks: action.remarks, at });
      const dataset = withAudit(
        {
          ...base,
          vouchers: base.vouchers.map((voucher) =>
            voucher.id === action.voucherId ? { ...voucher, einvoice: ack } : voucher,
          ),
        },
        action.actor ?? 'Workspace user',
        'e-Invoice cancelled',
        `${target.number}`,
        `IRN ${ack.irn.slice(0, 12)}… · ${reasonLabel(EINVOICE_CANCEL_REASONS, action.reason)}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'ewaySet/add': {
      const base = datasetOf(state, action.clientId);
      const members = action.voucherIds
        .map((id) => base.vouchers.find((voucher) => voucher.id === id))
        .filter((voucher): voucher is Voucher => Boolean(voucher));
      if (eWaySetBlock(members)) return state;
      if (!isVehicleNumber(action.vehicle)) return state;
      const set = makeEWayBillSet(members, {
        clientId: action.clientId,
        vehicle: action.vehicle,
        from: action.from,
        to: action.to,
        at: action.at ?? nowISO(),
      });
      const dataset = withAudit(
        { ...base, ewaySets: [set, ...base.ewaySets] },
        action.actor ?? 'Workspace user',
        'Consolidated e-way bill generated',
        set.number,
        `${set.voucherIds.length} invoices for ${set.partyName} · valid to ${set.validUntil}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'ewaySet/cancel': {
      const base = datasetOf(state, action.clientId);
      const target = base.ewaySets.find((set) => set.id === action.setId);
      if (!target) return state;
      const at = action.at ?? nowISO();
      if (eWaySetCancelBlock(target, { reason: action.reason, at })) return state;
      const set = cancelEWaySet(target, { reason: action.reason, at });
      const dataset = withAudit(
        {
          ...base,
          ewaySets: base.ewaySets.map((entry) => (entry.id === action.setId ? set : entry)),
        },
        action.actor ?? 'Workspace user',
        'Consolidated e-way bill cancelled',
        set.number,
        reasonLabel(EWAY_CANCEL_REASONS, action.reason),
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'gstr2b/import': {
      const base = datasetOf(state, action.clientId);
      // An empty statement is not an import. Replacing a month with nothing is the one
      // action on this screen that destroys credit the operator can see, so it takes a
      // deliberate delete rather than a file that happened to parse to zero rows.
      if (!action.entries.length || (!action.added && !action.replaced)) return state;
      const dataset = withAudit(
        { ...base, gstr2b: action.entries },
        action.actor ?? 'Workspace user',
        'GSTR-2B statement imported',
        action.sourceFile,
        `${action.periodLabel || 'statement period'} · ${action.added} rows added · ${action.replaced} replaced · ${action.carried} carried`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'brs/import': {
      const base = datasetOf(state, action.clientId);
      // A file that parsed to nothing is not a statement; replacing the loaded one with
      // zero rows would wipe both the statement and the reconciliation work.
      if (!action.lines.length) return state;
      // Re-importing the same statement must not throw away the matches already made.
      if (sameStatement(base.brs.lines, action.lines)) return state;
      const dataset = withAudit(
        {
          ...base,
          brs: {
            lines: action.lines,
            matches: [],
            importedAt: nowISO(),
            fileName: action.fileName,
          },
        },
        action.actor ?? 'Workspace user',
        'Bank statement imported',
        action.fileName,
        `${action.lines.length} statement lines loaded for reconciliation`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'brs/match': {
      const base = datasetOf(state, action.clientId);
      const exists = base.brs.matches.some(
        (match) =>
          match.bookEntryId === action.match.bookEntryId ||
          match.bankLineId === action.match.bankLineId,
      );
      if (exists) return state;
      const dataset = withAudit(
        {
          ...base,
          brs: { ...base.brs, matches: [...base.brs.matches, action.match] },
        },
        action.actor ?? 'Workspace user',
        'Bank entry reconciled',
        'BRS',
        `Ledger entry ${action.match.bookEntryId} matched to statement line ${action.match.bankLineId}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'brs/unmatch': {
      const base = datasetOf(state, action.clientId);
      const dataset = withAudit(
        {
          ...base,
          brs: {
            ...base.brs,
            matches: base.brs.matches.filter(
              (match) =>
                match.bookEntryId !== action.match.bookEntryId ||
                match.bankLineId !== action.match.bankLineId,
            ),
          },
        },
        action.actor ?? 'Workspace user',
        'Reconciliation removed',
        'BRS',
        `Match between ${action.match.bookEntryId} and ${action.match.bankLineId} removed`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'brs/reset': {
      const base = datasetOf(state, action.clientId);
      const dataset = withAudit(
        { ...base, brs: { lines: [], matches: [] } },
        action.actor ?? 'Workspace user',
        'Bank statement cleared',
        'BRS',
        `${base.brs.lines.length} statement lines discarded`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'pdc/status': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!target?.cheque) return state;
      // P-179 — the state machine is enforced here too. A cleared instrument is
      // settled money; the only way back is an unpost, never a status change, and a
      // button that is bypassed must not write a transition the bank would refuse.
      if (!canMove(storedStatus(target.cheque), action.status)) return state;
      const actor = action.actor ?? 'Workspace user';
      const at = nowISO();
      const today = todayLocal();
      const reason = action.reason?.trim() || undefined;
      const patched: Voucher = {
        ...target,
        cheque: withStatus(target.cheque, action.status, at, actor, {
          reason,
          reasonCode: action.reasonCode,
          bankDate: action.status === 'cleared' ? action.bankDate ?? today : action.bankDate,
          presentedAt: action.status === 'presented' ? today : target.cheque.presentedAt,
        }),
      };
      let carried: ErpDataset = {
        ...base,
        vouchers: base.vouchers.map((voucher) => (voucher.id === patched.id ? patched : voucher)),
      };
      const created: Voucher[] = [];
      // §21.2 — stopping a cheque is a chargeable service. The fee posts; the
      // instrument stays outstanding, which is the whole point of a stop-pay.
      const charge = action.status === 'stopped' ? stopPayCharge(action.charge ?? 0) : null;
      if (charge) {
        const journal = raisedJournal(action.clientId, [...carried.vouchers, ...created], {
          date: today,
          at,
          by: actor,
          partyName: target.partyName,
          narration: `${charge.narration} · cheque ${target.cheque.number}`,
          debit: charge.debit,
          credit: charge.credit,
          amount: charge.amount,
        });
        created.push(journal);
      }
      if (created.length > 0) carried = { ...carried, vouchers: [...carried.vouchers, ...created] };
      const { dataset: withAccounts } = withAutoAccounts(
        carried,
        created.flatMap((voucher) => voucherToLedgerEntries(voucher, base.accounts)),
      );
      const LABEL: Record<NonNullable<ChequeRef['status']>, string> = {
        pending: 'Cheque reopened',
        presented: 'Cheque presented',
        cleared: 'Cheque cleared',
        bounced: 'Cheque bounced',
        stopped: 'Cheque stopped',
        cancelled: 'Cheque cancelled',
      };
      const dataset = withAudit(
        created.length > 0 ? withRegeneratedLedgers(withAccounts) : withAccounts,
        actor,
        LABEL[action.status],
        target.number,
        `Cheque ${target.cheque.number} · ${target.partyName}${
          reason ? ` · ${reason}` : ''
        }${created.length > 0 ? ` · charge ₹${charge?.amount.toFixed(2)}` : ''}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'pdc/payable': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!target?.cheque || target.cheque.payableAt === action.payableAt) return state;
      const dataset = withAudit(
        {
          ...base,
          vouchers: base.vouchers.map((voucher) =>
            voucher.id === target.id && voucher.cheque
              ? { ...voucher, cheque: { ...voucher.cheque, payableAt: action.payableAt } }
              : voucher,
          ),
        },
        action.actor ?? 'Workspace user',
        'Cheque type changed',
        target.number,
        `Cheque ${target.cheque.number} · ${PAYABLE_AT[action.payableAt].label} — ${PAYABLE_AT[action.payableAt].note}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'pdc/reissue': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      const number = action.number.trim();
      if (!target?.cheque || !number || !action.date) return state;
      if (
        base.vouchers.some(
          (voucher) => voucher.id !== target.id && voucher.cheque?.number === number,
        )
      ) {
        return state;
      }
      const actor = action.actor ?? 'Workspace user';
      const at = nowISO();
      const previous = target.cheque.number;
      const patched: Voucher = {
        ...target,
        isPostDated: true,
        cheque: {
          number,
          date: action.date,
          status: 'pending',
          payableAt: target.cheque.payableAt,
          reissuedFrom: previous,
          actedAt: at,
          actedBy: actor,
        },
      };
      const dataset = withAudit(
        { ...base, vouchers: base.vouchers.map((voucher) => (voucher.id === patched.id ? patched : voucher)) },
        actor,
        'Cheque re-issued',
        target.number,
        `Cheque ${previous} retired · fresh instrument ${number} dated ${action.date}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'pdc/reversal': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!target) return state;
      const pair = dishonourReversal(target);
      if (!pair) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const today = todayLocal();
      const journal = raisedJournal(action.clientId, base.vouchers, {
        date: today,
        at,
        by: actor,
        partyName: target.partyName,
        narration: pair.narration,
        debit: pair.debit,
        credit: pair.credit,
        amount: pair.amount,
        // The restoration points back at the bill it un-does, the same way an
        // auto-reversal mirror does, so the two entries read as one story.
        reversesVoucherId: target.id,
      });
      const stamped: Voucher = {
        ...target,
        cheque: { ...target.cheque!, reversalVoucherId: journal.id },
      };
      const carried: ErpDataset = {
        ...base,
        vouchers: [...base.vouchers.map((voucher) => (voucher.id === stamped.id ? stamped : voucher)), journal],
      };
      const { dataset: withAccounts } = withAutoAccounts(
        carried,
        voucherToLedgerEntries(journal, base.accounts),
      );
      const dataset = withAudit(
        withRegeneratedLedgers(withAccounts),
        actor,
        'Dishonour reversal posted',
        target.number,
        `₹${pair.amount.toFixed(2)} moved back to ${pair.debit} · journal ${journal.number}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'voucher/reverse': {
      const base = datasetOf(state, action.clientId);
      const target = base.vouchers.find((voucher) => voucher.id === action.voucherId);
      if (!target?.reversesOn || target.reversedBy) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const on = action.on ?? target.reversesOn;
      const mirror = mirrorVoucher(target, {
        id: uid('vch'),
        number: nextVoucherNumber(base.vouchers, 'journal', on),
        date: on,
        at,
        by: actor,
      });
      const stamped: Voucher = { ...target, reversedBy: mirror.id };
      const carried: ErpDataset = {
        ...base,
        vouchers: [...base.vouchers.map((voucher) => (voucher.id === stamped.id ? stamped : voucher)), mirror],
      };
      const { dataset: withAccounts } = withAutoAccounts(
        carried,
        voucherToLedgerEntries(mirror, base.accounts),
      );
      const dataset = withAudit(
        withRegeneratedLedgers(withAccounts),
        actor,
        'Reversing journal posted',
        target.number,
        `${mirror.number} unwinds ${target.number} on ${on} · ₹${target.total.toFixed(2)}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'master/add': {
      const base = datasetOf(state, action.clientId);
      const name = action.name.trim();
      if (!name) return state;
      const lists = masterListsOf(base);
      const exists = (values: string[]) =>
        values.some((value) => value.trim().toLowerCase() === name.toLowerCase());
      let next = lists;
      if (action.kind === 'ledgerGroup') {
        if (!action.base) return state;
        if (
          exists(lists.ledgerGroups.map((row) => row.name)) ||
          exists(Object.values(LEDGER_GROUP_LABEL))
        ) {
          return state;
        }
        next = {
          ...lists,
          ledgerGroups: [
            ...lists.ledgerGroups,
            {
              id: action.id?.trim() || `grp-${Date.now().toString(36)}`,
              name,
              base: action.base,
            },
          ],
        };
      } else {
        const key = (
          {
            itemGroup: 'itemGroups',
            taxCategory: 'taxCategories',
            priceList: 'priceLists',
            dealerType: 'dealerTypes',
          } as const
        )[action.kind];
        if (exists(lists[key])) return state;
        next = { ...lists, [key]: [...lists[key], name] };
      }
      const dataset = withAudit(
        { ...base, masterLists: next },
        action.actor ?? 'Workspace user',
        'Master created',
        name,
        `${masterKindLabel(action.kind)} added from a picker`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'godown/create': {
      const base = datasetOf(state, action.clientId);
      const name = action.name.trim();
      if (!name || base.godowns.some((godown) => godown.name.toLowerCase() === name.toLowerCase())) {
        return state;
      }
      const dataset = withAudit(
        {
          ...base,
          godowns: [
            ...base.godowns,
            { id: `gdw-${Date.now().toString(36)}`, name },
          ],
        },
        action.actor ?? 'Workspace user',
        'Godown created',
        name,
        `${base.godowns.length + 1} godowns in use`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'godown/setPrimary': {
      const base = datasetOf(state, action.clientId);
      const target = base.godowns.find((godown) => godown.id === action.godownId);
      if (!target) return state;
      const dataset = withAudit(
        {
          ...base,
          godowns: base.godowns.map((godown) => ({
            ...godown,
            isPrimary: godown.id === action.godownId,
          })),
        },
        action.actor ?? 'Workspace user',
        'Primary godown set',
        target.name,
        `Primary godown changed from ${
          base.godowns.find((godown) => godown.isPrimary)?.name ?? 'none'
        } to ${target.name}`,
      );
      return {
        ...state,
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'payroll/employee-create': {
      const base = datasetOf(state, action.clientId);
      if (!action.employee.name.trim() || !(action.employee.monthlySalary > 0)) return state;
      const dataset = withAudit(
        { ...base, employees: [...base.employees, action.employee] },
        action.actor ?? 'Workspace user',
        'Employee added',
        action.employee.name.trim(),
        `${action.employee.designation} · ₹${action.employee.monthlySalary.toFixed(0)}/month`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'payroll/employee-update': {
      const base = datasetOf(state, action.clientId);
      if (!base.employees.some((employee) => employee.id === action.employee.id)) return state;
      const dataset = withAudit(
        {
          ...base,
          employees: base.employees.map((employee) =>
            employee.id === action.employee.id ? action.employee : employee,
          ),
        },
        action.actor ?? 'Workspace user',
        'Employee updated',
        action.employee.name.trim(),
        `${action.employee.designation} · ₹${action.employee.monthlySalary.toFixed(0)}/month · ${action.employee.active ? 'active' : 'inactive'}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'payroll/employee-delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.employees.find((employee) => employee.id === action.employeeId);
      if (!target) return state;
      const dataset = withAudit(
        {
          ...base,
          employees: base.employees.filter((employee) => employee.id !== action.employeeId),
          // A register row for nobody is noise; the run history keeps its own day counts.
          attendance: base.attendance.filter((row) => row.employeeId !== action.employeeId),
        },
        action.actor ?? 'Workspace user',
        'Employee removed',
        target.name,
        target.designation,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'payroll/run-create': {
      const base = datasetOf(state, action.clientId);
      if (base.salaryRuns.some((run) => run.month === action.run.month)) return state;
      // P-056 — the salary run and its Pay Voucher land together. The ledger set is
      // regenerated rather than copied, so the posting the day book shows is the same one
      // every other screen reads, and the PF/TDS heads get masters if the firm lacks them.
      const staged: ErpDataset = {
        ...base,
        salaryRuns: [action.run, ...base.salaryRuns],
        vouchers: action.voucher ? [...base.vouchers, action.voucher] : base.vouchers,
      };
      const entries = action.voucher ? voucherToLedgerEntries(action.voucher, base.accounts) : [];
      const { dataset: withAccounts, added } = entries.length
        ? withAutoAccounts(staged, entries)
        : { dataset: staged, added: 0 };
      const dataset = withAudit(
        withRegeneratedLedgers(withAccounts),
        action.actor ?? 'Workspace user',
        'Salary run processed',
        action.run.month,
        entries.length
          ? `${action.run.lines.length} employees · net ₹${action.run.totalNet.toFixed(2)} · ${
              action.voucher?.number ?? 'Pay Voucher'
            } posted${added > 0 ? ` · ${added} ledger${added === 1 ? '' : 's'} added` : ''}`
          : `${action.run.lines.length} employees · net ₹${action.run.totalNet.toFixed(2)}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'payroll/attendance-set': {
      const base = datasetOf(state, action.clientId);
      const record = { ...action.record, updatedAt: nowISO() };
      if (!base.employees.some((employee) => employee.id === record.employeeId)) return state;
      // One row per employee-month, the same name-is-identity rule the masters use: a
      // correction replaces the earlier entry instead of leaving two registers behind.
      const kept = base.attendance.filter(
        (row) => !(row.employeeId === record.employeeId && row.month === record.month),
      );
      const dataset = withAudit(
        { ...base, attendance: [...kept, record] },
        action.actor ?? 'Workspace user',
        'Attendance recorded',
        record.month,
        `${base.employees.find((employee) => employee.id === record.employeeId)?.name ?? 'Employee'} · ${record.workingDays} working · ${record.lopDays} LOP`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'payroll/attendance-delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.attendance.find((row) => row.id === action.recordId);
      if (!target) return state;
      const dataset = withAudit(
        { ...base, attendance: base.attendance.filter((row) => row.id !== action.recordId) },
        action.actor ?? 'Workspace user',
        'Attendance removed',
        target.month,
        `${base.employees.find((employee) => employee.id === target.employeeId)?.name ?? 'Employee'} · back to full month`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'costcentre/create': {
      const base = datasetOf(state, action.clientId);
      const name = action.centre.name.trim();
      if (!name || base.costCentres.some((c) => c.name.trim().toLowerCase() === name.toLowerCase())) {
        return state;
      }
      const centre: CostCentre = { ...action.centre, name };
      const dataset = withAudit(
        { ...base, costCentres: [...base.costCentres, centre] },
        action.actor ?? LIFECYCLE_ACTOR,
        'Cost centre created',
        name,
        `${centre.category ?? 'Uncategorised'} · ${base.costCentres.length + 1} cost centres`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'costcentre/update': {
      const base = datasetOf(state, action.clientId);
      const existing = base.costCentres.find((centre) => centre.id === action.centre.id);
      if (!existing) return state;
      const dataset = withAudit(
        {
          ...base,
          costCentres: base.costCentres.map((centre) =>
            centre.id === action.centre.id ? { ...centre, ...action.centre } : centre,
          ),
        },
        action.actor ?? LIFECYCLE_ACTOR,
        'Cost centre updated',
        action.centre.name.trim() || existing.name,
        `${existing.category ?? 'Uncategorised'} → ${action.centre.category ?? 'Uncategorised'}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'costcentre/delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.costCentres.find((centre) => centre.id === action.costCentreId);
      if (!target) return state;
      const dataset = withAudit(
        { ...base, costCentres: base.costCentres.filter((centre) => centre.id !== action.costCentreId) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Cost centre deleted',
        target.name,
        `${base.costCentres.length - 1} cost centres remaining`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'budget/create': {
      const base = datasetOf(state, action.clientId);
      const name = action.budget.name.trim();
      if (!name || !(action.budget.limit > 0)) return state;
      const budget: Budget = { ...action.budget, name, alertPercent: action.budget.alertPercent || 80 };
      const dataset = withAudit(
        { ...base, budgets: [...base.budgets, budget] },
        action.actor ?? LIFECYCLE_ACTOR,
        'Budget created',
        name,
        `${budget.ledgerName ?? budget.groupName ?? 'All ledgers'} · ₹${budget.limit.toFixed(0)} · alert ${budget.alertPercent}%`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'budget/update': {
      const base = datasetOf(state, action.clientId);
      const existing = base.budgets.find((budget) => budget.id === action.budget.id);
      if (!existing) return state;
      const dataset = withAudit(
        {
          ...base,
          budgets: base.budgets.map((budget) =>
            budget.id === action.budget.id ? { ...budget, ...action.budget } : budget,
          ),
        },
        action.actor ?? LIFECYCLE_ACTOR,
        'Budget updated',
        action.budget.name.trim() || existing.name,
        `₹${existing.limit.toFixed(0)} → ₹${action.budget.limit.toFixed(0)}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'budget/delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.budgets.find((budget) => budget.id === action.budgetId);
      if (!target) return state;
      const dataset = withAudit(
        { ...base, budgets: base.budgets.filter((budget) => budget.id !== action.budgetId) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Budget deleted',
        target.name,
        `₹${target.limit.toFixed(0)} control removed`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // P-054 — the indent register. Four actions because the document has a life of its own: it is
    // written, submitted, decided, and then either converted or left as a refusal on file. An
    // indent never touches stock, a ledger or a return; only the order it becomes does.
    case 'requisition/save': {
      const base = datasetOf(state, action.clientId);
      const row = action.requisition;
      if (!(row.lines ?? []).some((line) => (line.description ?? '').trim())) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const existing = base.requisitions.find((item) => item.id === row.id);
      const saved: PurchaseRequisition = {
        ...row,
        clientId: action.clientId,
        number: row.number?.trim() || nextRequisitionNumber(base.requisitions, row.date),
        estimatedValue: requisitionValue(row.lines),
        status: row.status ?? 'draft',
        // The raiser is whoever the row says it is; an edit never re-attributes the request.
        createdAt: existing?.createdAt ?? row.createdAt ?? at,
      };
      const dataset = withAudit(
        {
          ...base,
          requisitions: existing
            ? base.requisitions.map((item) => (item.id === saved.id ? saved : item))
            : [...base.requisitions, saved],
        },
        actor,
        existing ? 'Requisition updated' : 'Requisition created',
        `${saved.number} · ${saved.raisedBy}`,
        `${saved.lines.length} line${saved.lines.length === 1 ? '' : 's'} · ₹${saved.estimatedValue.toFixed(0)} · ${requisitionStatusLabel(saved.status)}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'requisition/status': {
      const base = datasetOf(state, action.clientId);
      const target = base.requisitions.find((row) => row.id === action.requisitionId);
      if (!target) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      // The transition table and the §17.3 separation are both load-bearing here: a screen can be
      // wrong about what a button may do, the store cannot.
      if (!canMoveRequisition(target.status, action.status)) return state;
      const decision =
        action.status === 'approved' || action.status === 'rejected' ? action.status : null;
      if (decision && requisitionDecisionProblem(target, decision, actor)) return state;
      const at = nowISO();
      const approval: ApprovalRecord = {
        requestedAt: target.approval?.requestedAt ?? at,
        requestedBy: target.approval?.requestedBy ?? target.raisedBy,
        ...(decision
          ? { decidedAt: at, decidedBy: actor, decision, comment: action.comment }
          : {}),
      };
      const updated: PurchaseRequisition = { ...target, status: action.status, approval };
      const dataset = withAudit(
        {
          ...base,
          requisitions: base.requisitions.map((row) => (row.id === updated.id ? updated : row)),
        },
        actor,
        decision ? `Requisition ${decision}` : 'Requisition moved',
        `${updated.number} · ${updated.raisedBy}`,
        `${requisitionStatusLabel(target.status)} → ${requisitionStatusLabel(updated.status)}${
          action.comment ? ` · ${action.comment}` : ''
        }`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'requisition/convert': {
      const base = datasetOf(state, action.clientId);
      const target = base.requisitions.find((row) => row.id === action.requisitionId);
      // An order may only be raised against an approved indent — the whole reason the two
      // documents exist separately.
      if (!target || target.status !== 'approved') return state;
      const order: ErpOrder = { ...action.order, clientId: action.clientId };
      const dataset = withAudit(
        {
          ...base,
          orders: [order, ...base.orders],
          requisitions: base.requisitions.map((row) =>
            row.id === target.id
              ? { ...row, status: 'ordered', orderId: order.id, orderNumber: order.number }
              : row,
          ),
        },
        action.actor ?? LIFECYCLE_ACTOR,
        'Requisition converted',
        `${target.number} → ${order.number}`,
        `${order.partyName} · ₹${order.total.toFixed(0)} · purchase order raised against the indent`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'requisition/delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.requisitions.find((row) => row.id === action.requisitionId);
      // Only an unsent draft may be thrown away. Once the firm has asked, the answer stays on
      // file — cancel it, and the trail keeps both names.
      if (!target || target.status !== 'draft') return state;
      const dataset = withAudit(
        { ...base, requisitions: base.requisitions.filter((row) => row.id !== target.id) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Requisition deleted',
        `${target.number} · ${target.raisedBy}`,
        'Draft removed before it was submitted',
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'budget/request': {
      const base = datasetOf(state, action.clientId);
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const limit = Number(action.limit) || 0;
      if (!(limit > 0)) return state;
      if (action.budgetId) {
        const existing = base.budgets.find((budget) => budget.id === action.budgetId);
        // One revision at a time: a second request would hide the first from whoever has to say
        // yes, and the approver would release the wrong number.
        if (!existing || existing.proposed) return state;
        const dataset = withAudit(
          {
            ...base,
            budgets: base.budgets.map((budget) =>
              budget.id === existing.id
                ? withBudgetProposal(
                    budget,
                    {
                      limit,
                      control: action.control,
                      alertPercent: action.alertPercent,
                      note: action.note,
                    },
                    { actor, at },
                  )
                : budget,
            ),
          },
          actor,
          'Budget revision requested',
          existing.name,
          `₹${existing.limit.toFixed(0)} → ₹${limit.toFixed(0)}${action.note ? ` · ${action.note}` : ''}`,
        );
        return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
      }
      const row = action.budget;
      const name = (row?.name ?? '').trim();
      if (!row || !name) return state;
      if (!(row.ledgerName || row.groupName || row.costCentreId)) return state;
      const proposed: Budget = {
        ...row,
        name,
        limit,
        alertPercent: row.alertPercent || action.alertPercent || 80,
        control: action.control ?? row.control,
        status: 'proposed',
        requestedBy: actor,
        requestedAt: at,
        proposed: undefined,
      };
      const dataset = withAudit(
        { ...base, budgets: [...base.budgets, proposed] },
        actor,
        'Budget requested',
        name,
        `₹${limit.toFixed(0)} awaiting release · ${
          proposed.ledgerName ?? proposed.groupName ?? proposed.costCentreId ?? 'scoped entry'
        }`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'budget/decide': {
      const base = datasetOf(state, action.clientId);
      const existing = base.budgets.find((budget) => budget.id === action.budgetId);
      if (!existing) return state;
      // Nothing waiting, nothing to decide — a release on an already-binding budget would silently
      // rewrite a limit nobody asked about.
      if (!existing.proposed && existing.status !== 'proposed') return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const updated = applyBudgetDecision(existing, action.decision, {
        actor,
        at: nowISO(),
        note: action.note,
      });
      const dataset = withAudit(
        {
          ...base,
          budgets: base.budgets.map((budget) => (budget.id === updated.id ? updated : budget)),
        },
        actor,
        action.decision === 'approved' ? 'Budget released' : 'Budget request rejected',
        updated.name,
        action.decision === 'approved'
          ? `Limit now ₹${updated.limit.toFixed(0)}${
              updated.previousLimit !== undefined ? ` (was ₹${updated.previousLimit.toFixed(0)})` : ''
            } · control ${updated.control ?? 'warn'}`
          : `Held at ₹${updated.limit.toFixed(0)}${action.note ? ` · ${action.note}` : ''}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'itc/decide': {
      const base = datasetOf(state, action.clientId);
      const docRef = action.decision.docRef.trim();
      const period = action.decision.period.trim();
      // Fail closed. A bucket the engine does not know, or a decision with no document or period to
      // hang on, is written nowhere — not to the slice and not to the trail.
      if (!docRef || !period) return state;
      if (!DISPOSITIONS.some((meta) => meta.bucket === action.decision.bucket)) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const decision: ItcDecisionRecord = {
        ...action.decision,
        docRef,
        period,
        decidedBy: actor,
        decidedAt: nowISO(),
      };
      // Append-only: the earlier decision on the same document stays in the slice, and
      // `readItcDecisions` resolves the live one from the timestamps.
      const dataset = withAudit(
        { ...base, itcDecisions: [decision, ...(base.itcDecisions ?? [])] },
        actor,
        ITC_DECISION_ACTION,
        `2b ${period}/${docRef}`,
        itcDecisionStamp(decision),
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'ims/decide': {
      const base = datasetOf(state, action.clientId);
      const docRef = action.decision.docRef.trim();
      if (!docRef) return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const decision: ImsDecisionRecord = {
        ...action.decision,
        docRef,
        decidedBy: actor,
        decidedAt: nowISO(),
      };
      // The reason text, the reason code and the accepted value are checked here and not only on the
      // screen: §29.4 line 2886 makes them mandatory, and a decision that arrives from a saved
      // workspace or a migration never gets to skip the rule.
      if (validateImsDecision(decision).length) return state;
      // The same law the panel enforces: an illegal consent move is refused rather than coerced. No
      // status in `IMS_TRANSITIONS` lists itself, so a move that changes nothing was not allowed.
      const current = imsStatusFor(base, decision.direction, docRef);
      if (statusAfterDecision(current, decision) === current) return state;
      const dataset = withAudit(
        { ...base, imsDecisions: [decision, ...(base.imsDecisions ?? [])] },
        actor,
        IMS_DECISION_ACTION,
        `ims_decision ${decision.direction}/${docRef}`,
        imsDecisionStamp(decision),
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'scenario/save': {
      const base = datasetOf(state, action.clientId);
      const name = action.scenario.name.trim();
      // Fail closed, exactly as a disposition does: a basis with no name is not a basis, it is a
      // blank row that somebody will later read as the statutory figures.
      if (!name) return state;
      const list = base.scenarios ?? [];
      const id = action.scenario.id ?? `sc-${Date.now().toString(36)}-${list.length + 1}`;
      // Two scenarios called "Management" is how a board pack ends up quoting the wrong one, so
      // the name is unique against every basis except the row being edited.
      if (list.some((row) => row.id !== id && row.name.trim().toLowerCase() === name.toLowerCase())) {
        return state;
      }
      const previous = list.find((row) => row.id === id);
      const record: ScenarioView = {
        ...action.scenario,
        id,
        name,
        // All three switches are opt-in. A scenario that defaults to "include everything" would
        // make the management reading the loud one and the statutory one the easy mistake.
        includeOptional: action.scenario.includeOptional === true,
        includeDrafts: action.scenario.includeDrafts === true,
        includeMemorandum: action.scenario.includeMemorandum === true,
        cash: mergeCashAssumptions(action.scenario),
        createdBy: previous?.createdBy ?? action.actor ?? LIFECYCLE_ACTOR,
        createdAt: previous?.createdAt ?? nowISO(),
      };
      const note = action.scenario.note?.trim();
      if (note) record.note = note;
      else delete record.note;
      if (!action.scenario.asOf) delete record.asOf;
      const flags = [
        record.includeDrafts && 'drafts posted',
        record.includeOptional && 'optional records counted',
        record.includeMemorandum && 'memorandum value shown',
        record.asOf && `cut off at ${record.asOf}`,
      ].filter(Boolean);
      const dataset = withAudit(
        {
          ...base,
          scenarios: list.some((row) => row.id === id)
            ? list.map((row) => (row.id === id ? record : row))
            : [...list, record],
        },
        action.actor ?? LIFECYCLE_ACTOR,
        'Scenario saved',
        name,
        flags.length ? flags.join(' · ') : 'no documents added — this basis reads the same books',
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'scenario/delete': {
      const base = datasetOf(state, action.clientId);
      const list = base.scenarios ?? [];
      const victim = list.find((row) => row.id === action.scenarioId);
      if (!victim) return state;
      // The saved views are not touched. A dangling scenario reference is a state the report shell
      // has to show out loud (see `savedViewProblem`), not one a delete can quietly rewrite.
      const orphans = (base.reportViews ?? []).filter((row) => row.scenarioId === victim.id).length;
      const dataset = withAudit(
        {
          ...base,
          scenarios: list.filter((row) => row.id !== victim.id),
          activeScenarioId: base.activeScenarioId === victim.id ? undefined : base.activeScenarioId,
        },
        action.actor ?? LIFECYCLE_ACTOR,
        'Scenario deleted',
        victim.name,
        orphans
          ? `${orphans} saved view${orphans === 1 ? '' : 's'} now open on the books as posted`
          : 'no saved view was reading this basis',
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'scenario/select': {
      const base = datasetOf(state, action.clientId);
      const wanted = action.scenarioId && action.scenarioId !== 'base' ? action.scenarioId : undefined;
      if (base.activeScenarioId === wanted) return state;
      // Choosing the statutory reading is always allowed. Choosing a named basis requires that
      // basis to exist — an active scenario with no row behind it would print the books under a
      // management label, which is the one failure mode this whole feature exists to prevent.
      if (wanted && !(base.scenarios ?? []).some((row) => row.id === wanted)) return state;
      const label = wanted
        ? base.scenarios?.find((row) => row.id === wanted)?.name ?? wanted
        : 'Books as posted';
      const dataset = withAudit(
        { ...base, activeScenarioId: wanted },
        action.actor ?? LIFECYCLE_ACTOR,
        'Scenario selected',
        label,
        'report shell now reads this basis',
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'cashPlan/save': {
      const base = datasetOf(state, action.clientId);
      const name = action.plan.name.trim();
      const amount = Number(action.plan.amount);
      // A plan row is the one part of a projection that has no voucher behind it, so it is
      // checked harder than anything else the store accepts: no name, no amount, a non-positive
      // or non-finite amount, or an anchor that is not a calendar date, and the row is not saved.
      if (!name || !Number.isFinite(amount) || amount <= 0) return state;
      // The calendar, not the shape: a row anchored on 2026-13-05 has a plausible-looking string
      // and no due day, and the projection would spend the entire horizon looking for it.
      if (!isCalendarDate(action.plan.anchor)) return state;
      const list = base.cashPlans ?? [];
      const id = action.plan.id ?? `cp-${Date.now().toString(36)}-${list.length + 1}`;
      const previous = list.find((row) => row.id === id);
      const cadences: CashPlan['cadence'][] = ['once', 'monthly', 'quarterly'];
      const record: CashPlan = {
        ...action.plan,
        id,
        name,
        amount: round2(amount),
        direction: action.plan.direction === 'in' ? 'in' : 'out',
        cadence: cadences.includes(action.plan.cadence) ? action.plan.cadence : 'once',
        anchor: action.plan.anchor,
        active: action.plan.active !== false,
        createdBy: previous?.createdBy ?? action.actor ?? LIFECYCLE_ACTOR,
        createdAt: previous?.createdAt ?? nowISO(),
      };
      for (const key of ['note', 'headName', 'source'] as const) {
        const value = action.plan[key]?.trim();
        if (value) record[key] = value;
        else delete record[key];
      }
      const dataset = withAudit(
        {
          ...base,
          cashPlans: list.some((row) => row.id === id)
            ? list.map((row) => (row.id === id ? record : row))
            : [...list, record],
        },
        action.actor ?? LIFECYCLE_ACTOR,
        'Cash plan saved',
        name,
        `${record.direction === 'in' ? 'Receipt' : 'Payment'} of ₹${record.amount.toFixed(2)} · ${record.cadence} from ${record.anchor}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'cashPlan/delete': {
      const base = datasetOf(state, action.clientId);
      const list = base.cashPlans ?? [];
      const victim = list.find((row) => row.id === action.planId);
      if (!victim) return state;
      const dataset = withAudit(
        { ...base, cashPlans: list.filter((row) => row.id !== victim.id) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Cash plan deleted',
        victim.name,
        `₹${victim.amount.toFixed(2)} ${victim.direction} · ${victim.cadence} removed from the projection`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'report/save-view': {
      const base = datasetOf(state, action.clientId);
      const existing = base.reportViews ?? [];
      // Every rule a saved view has to satisfy — named, a statement the app can run, a complete
      // and ordered custom range, no name clash except against itself — lives in `buildView`, so
      // the screen and the store cannot disagree about what is worth saving.
      const { view, problem } = buildView(
        action.view,
        action.actor ?? LIFECYCLE_ACTOR,
        nowISO(),
        existing,
        action.replaceId,
      );
      if (!view || problem) return state;
      const dataset = withAudit(
        {
          ...base,
          reportViews: existing.some((row) => row.id === view.id)
            ? existing.map((row) => (row.id === view.id ? view : row))
            : [...existing, view],
        },
        action.actor ?? LIFECYCLE_ACTOR,
        'Report view saved',
        view.name,
        `${REPORT_LABELS[view.report]} · ${PERIOD_LABELS[view.preset]} · ${view.scenarioId ?? 'books as posted'}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'report/delete-view': {
      const base = datasetOf(state, action.clientId);
      const list = base.reportViews ?? [];
      const victim = list.find((row) => row.id === action.viewId);
      if (!victim) return state;
      const dataset = withAudit(
        { ...base, reportViews: list.filter((row) => row.id !== victim.id) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Report view deleted',
        victim.name,
        `${REPORT_LABELS[victim.report]} · ${PERIOD_LABELS[victim.preset]}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'asset/create': {
      const base = datasetOf(state, action.clientId);
      const name = action.asset.name.trim();
      if (!name || !(action.asset.cost > 0)) return state;
      const asset: FixedAsset = {
        ...action.asset,
        name,
        depreciation: Array.isArray(action.asset.depreciation) ? action.asset.depreciation : [],
      };
      const dataset = withAudit(
        { ...base, fixedAssets: [...base.fixedAssets, asset] },
        action.actor ?? LIFECYCLE_ACTOR,
        'Asset created',
        name,
        `${asset.category} · ₹${asset.cost.toFixed(0)} · ${asset.method === 'wdv' ? 'written down value' : 'straight line'} over ${asset.usefulYears} years`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'asset/delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.fixedAssets.find((asset) => asset.id === action.assetId);
      if (!target) return state;
      const dataset = withAudit(
        { ...base, fixedAssets: base.fixedAssets.filter((asset) => asset.id !== action.assetId) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Asset deleted',
        target.name,
        `${target.category} · book value after ${target.depreciation.length} charge${target.depreciation.length === 1 ? '' : 's'}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'asset/depreciate': {
      const base = datasetOf(state, action.clientId);
      const asset = base.fixedAssets.find((entry) => entry.id === action.assetId);
      if (!asset) return state;
      // A year arrives as `2026-27` from the register and `FY 2026-27` from the
      // blueprint's UI copy. They name the same twelve months: normalise for the
      // maths, and reuse the label the books already carry so a block never ends
      // up with two rows for one year.
      const canonical = normalizeFyLabel(action.year);
      const already = asset.depreciation.find((row) => sameFy(row.year, canonical));
      const year = already ? already.year : canonical;
      if (!Number.isFinite(fyLabelYear(year)) || already) return state;

      // One source of truth for the charge: Schedule II pro-rata from the date of
      // put-to-use and the final-year true-up live in lib/assets, so the journal
      // the books post is exactly the row the register displays (UI-603).
      const schedule = depreciationForYear(asset, year, base);
      const opening = round2(schedule ? schedule.opening : asset.cost);
      const charge = round2(schedule ? schedule.charge : 0);
      if (charge <= 0) return state;
      const closing = round2(opening - charge);
      const entry: DepreciationEntry = {
        year,
        opening,
        charge,
        closing,
        method: asset.method,
        posted: true,
      };

      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const today = todayLocal();
      const assetLedger = (asset.ledgerName ?? asset.name).trim() || asset.name;
      const voucher: Voucher = {
        id: uid('vch'),
        clientId: action.clientId,
        number: nextVoucherNumber(visibleVouchers(base), 'journal', today),
        type: 'journal',
        date: today,
        partyName: asset.name,
        narration: `Depreciation ${year} · ${asset.name}`,
        lines: [
          { ledgerName: 'Depreciation', taxable: charge, gstRate: 0 },
          { ledgerName: assetLedger, taxable: charge, gstRate: 0 },
        ],
        subtotal: charge,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: charge,
        createdAt: at,
        status: 'posted',
        postedAt: at,
        history: [historyEntry(at, actor, 'created', `Depreciation ${year} for ${asset.name}`)],
      };

      const carried: ErpDataset = {
        ...base,
        fixedAssets: base.fixedAssets.map((candidate) =>
          candidate.id === asset.id
            ? { ...candidate, depreciation: [...candidate.depreciation, entry] }
            : candidate,
        ),
        vouchers: [...base.vouchers, voucher],
      };
      const { dataset: withAccounts } = withAutoAccounts(carried, voucherToLedgerEntries(voucher, base.accounts));
      const dataset = withAudit(
        withRegeneratedLedgers(withAccounts),
        actor,
        'Depreciation posted',
        asset.name,
        `${year} · ₹${charge.toFixed(2)} · block value ₹${closing.toFixed(2)}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'tds/challan-add': {
      const base = datasetOf(state, action.clientId);
      if (!action.challan.cin.trim() || !(action.challan.amount > 0)) return state;
      const challan: TdsChallan = { ...action.challan, amount: round2(action.challan.amount) };
      const dataset = withAudit(
        { ...base, tdsChallans: [challan, ...base.tdsChallans] },
        action.actor ?? LIFECYCLE_ACTOR,
        'TDS challan added',
        challan.head,
        `CIN ${challan.cin} · ${challan.quarter} · ₹${challan.amount.toFixed(2)}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'interest/createScheme': {
      const base = datasetOf(state, action.clientId);
      const name = action.scheme.name.trim();
      if (!name || !(action.scheme.rate > 0)) return state;
      const scheme: InterestScheme = { ...action.scheme, name };
      const dataset = withAudit(
        { ...base, interestSchemes: [...base.interestSchemes, scheme] },
        action.actor ?? LIFECYCLE_ACTOR,
        'Interest scheme created',
        name,
        `${scheme.rate}% ${scheme.mode} on ${scheme.basis}-day basis · applies to ${scheme.appliesTo}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'features/set': {
      const base = datasetOf(state, action.clientId);
      const features: CompanyFeatures = { ...base.features, ...action.patch };
      const changed = (Object.keys(action.patch) as (keyof CompanyFeatures)[]).filter(
        (key) => base.features[key] !== features[key],
      );
      if (changed.length === 0) return state;
      const dataset = withAudit(
        { ...base, features },
        action.actor ?? LIFECYCLE_ACTOR,
        'Company features changed',
        'F11',
        changed.map((key) => `${key} ${features[key] ? 'on' : 'off'}`).join(' · '),
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'config/set': {
      const base = datasetOf(state, action.clientId);
      const patch: Partial<CompanyConfig> = { ...action.patch };
      // P-007 — the base currency can be chosen only while the books are empty, because the
      // numbers already posted would otherwise be silently re-labelled in another currency.
      if (patch.baseCurrency !== undefined) {
        const wanted = String(patch.baseCurrency).trim().toUpperCase();
        if (!isKnownCurrency(wanted)) return state;
        const carriesMoney =
          base.vouchers.length > 0 ||
          base.ledgers.length > 0 ||
          base.accounts.some((account) => Math.abs(account.openingBalance) > 0);
        if (wanted !== base.config.baseCurrency && carriesMoney) return state;
        patch.baseCurrency = wanted;
      }
      if (patch.amountDecimals !== undefined) {
        const decimals = Math.floor(Number(patch.amountDecimals));
        if (!Number.isFinite(decimals) || decimals < 0 || decimals > 3) return state;
        patch.amountDecimals = decimals;
      }
      const config: CompanyConfig = { ...base.config, ...patch };
      const changed = (Object.keys(patch) as (keyof CompanyConfig)[]).filter(
        (key) => base.config[key] !== config[key],
      );
      if (changed.length === 0) return state;
      // A published rate curve is quoted in the old base, so it cannot survive a change of base.
      const rebased = config.baseCurrency !== base.config.baseCurrency;
      const dataset = withAudit(
        { ...base, config, ...(rebased ? { fxRates: [] } : {}) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Configuration changed',
        'F12',
        changed
          .map((key) => `${key}: ${String(config[key])}`)
          .join(' · ') + (rebased ? ' · the old rate curve was cleared because it was quoted in the old base' : ''),
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'operator/create': {
      const base = datasetOf(state, action.clientId);
      if (base.operators.some((op) => op.id === action.operator.id)) return state;
      const dataset = withAudit(
        { ...base, operators: [...base.operators, action.operator] },
        action.actor ?? LIFECYCLE_ACTOR,
        'Operator added',
        action.operator.loginId,
        `${action.operator.name} · ${action.operator.role}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'operator/update': {
      const base = datasetOf(state, action.clientId);
      const before = base.operators.find((op) => op.id === action.operator.id);
      if (!before) return state;
      const next = action.operator;
      const changes: string[] = [];
      if (before.name !== next.name) changes.push(`name ${before.name} → ${next.name}`);
      if (before.role !== next.role) changes.push(`role ${before.role} → ${next.role}`);
      if (before.active !== next.active) changes.push(next.active ? 'switched on' : 'switched off');
      const sameList = (a?: string[], b?: string[]) =>
        (a ?? []).slice().sort().join(',') === (b ?? []).slice().sort().join(',');
      if (!sameList(before.allow, next.allow)) {
        changes.push(`grants ${next.allow?.length ? next.allow.join(', ') : 'none'}`);
      }
      if (!sameList(before.deny, next.deny)) {
        changes.push(`denials ${next.deny?.length ? next.deny.join(', ') : 'none'}`);
      }
      if (before.pinDigest !== next.pinDigest) changes.push('PIN reset');
      if (changes.length === 0) return state;
      const operators = base.operators.map((op) => (op.id === next.id ? next : op));
      const dataset = withAudit(
        { ...base, operators },
        action.actor ?? LIFECYCLE_ACTOR,
        'Operator changed',
        next.loginId,
        changes.join(' · '),
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'operator/delete': {
      const base = datasetOf(state, action.clientId);
      const gone = base.operators.find((op) => op.id === action.operatorId);
      if (!gone) return state;
      const dataset = withAudit(
        { ...base, operators: base.operators.filter((op) => op.id !== action.operatorId) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Operator removed',
        gone.loginId,
        `${gone.name} · ${gone.role}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'operator/seen': {
      const base = datasetOf(state, action.clientId);
      if (!base.operators.some((op) => op.id === action.operatorId)) return state;
      const operators = base.operators.map((op) =>
        op.id === action.operatorId ? { ...op, lastSeenAt: action.at } : op,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: { ...base, operators } } };
    }

    // P-188 — publish a standard rate. The write is refused before it reaches the
    // table if the rate is unusable, because a zero point would silently value every
    // foreign voucher at nil. Re-publishing the same date updates that point rather
    // than stacking a second one, so a correction does not become a second curve.
    case 'fx/rate': {
      const base = datasetOf(state, action.clientId);
      const rate = cleanRate(action.rate);
      const code = action.code.trim().toUpperCase();
      const baseCode = baseCurrencyOf(base);
      if (rate === null || !isKnownCurrency(code) || code === baseCode) return state;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(action.date)) return state;
      const without = base.fxRates.filter((point) => !(point.code === code && point.date === action.date));
      const fxRates = [...without, { code, date: action.date, rate }].sort((a, b) =>
        a.date === b.date ? a.code.localeCompare(b.code) : a.date < b.date ? -1 : 1,
      );
      const dataset = withAudit(
        { ...base, fxRates },
        action.actor ?? LIFECYCLE_ACTOR,
        'Standard rate published',
        code,
        `${currencySymbol(baseCode)}${rate} per 1 ${code} effective ${action.date}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // P-188 — the catalogue arrives whole from normalizeDataset, so this only ever
    // re-enables a currency that was removed from the company's list.
    case 'fx/currency': {
      const base = datasetOf(state, action.clientId);
      const code = action.code.trim().toUpperCase();
      const meta = currencyMeta(code);
      if (!meta || base.currencies.some((entry) => entry.code === code)) return state;
      const dataset = withAudit(
        { ...base, currencies: [...base.currencies, meta] },
        action.actor ?? LIFECYCLE_ACTOR,
        'Currency enabled',
        code,
        meta.name,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // P-073 — save or amend an allocation. The pool is always the sum of the charges, so
    // a stale `total` on the incoming record cannot survive the write, and a record whose
    // bill has been deleted is refused rather than left pointing at nothing.
    case 'landed/save': {
      const base = datasetOf(state, action.clientId);
      const charges = action.record.charges
        .filter((charge) => Number.isFinite(Number(charge.amount)) && Number(charge.amount) > 0)
        .map((charge) => ({ ...charge, amount: round2(Number(charge.amount)) }));
      if (charges.length === 0) return state;
      // P-073 — a pool only ever lands on goods bought in. A deleted bill has nothing to
      // carry it, a purchase return is negative, and a money voucher has no item to spread
      // a charge across, so all three are refused rather than recorded and silently unused.
      const bill = base.vouchers.find((voucher) => voucher.id === action.record.purchaseVoucherId);
      if (!bill || bill.deleted || bill.type !== 'purchase' || Number(bill.total) <= 0) return state;
      const record: LandedCost = {
        ...action.record,
        charges,
        total: round2(charges.reduce((sum, charge) => sum + charge.amount, 0)),
      };
      const existing = base.landedCosts.some((entry) => entry.id === record.id);
      const landedCosts = existing
        ? base.landedCosts.map((entry) => (entry.id === record.id ? record : entry))
        : [record, ...base.landedCosts];
      const dataset = withAudit(
        { ...base, landedCosts },
        action.actor ?? LIFECYCLE_ACTOR,
        existing ? 'Landed cost amended' : 'Landed cost recorded',
        record.number,
        `₹${record.total.toFixed(2)} across ${charges.length} charge${charges.length === 1 ? '' : 's'} on a ${record.basis} split`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'landed/delete': {
      const base = datasetOf(state, action.clientId);
      const record = base.landedCosts.find((entry) => entry.id === action.recordId);
      if (!record) return state;
      // Once the reclassification journals are in the books, deleting the allocation would
      // strand them. The operator reverses the vouchers from the day book instead.
      if (record.status === 'posted') return state;
      const dataset = withAudit(
        { ...base, landedCosts: base.landedCosts.filter((entry) => entry.id !== record.id) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Landed cost removed',
        record.number,
        `Allocation of ₹${record.total.toFixed(2)} deleted before posting`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // P-073 — move the charge pool from the expense heads into purchase cost. One journal
    // per charge, because the ledger engine pairs a journal's first line as the debit and
    // its second as the credit, and both legs are profit-and-loss accounts so the trial
    // balance is where it was.
    case 'landed/post': {
      const base = datasetOf(state, action.clientId);
      const record = base.landedCosts.find((entry) => entry.id === action.recordId);
      if (!record || record.status === 'posted') return state;
      const actor = action.actor ?? LIFECYCLE_ACTOR;
      const at = nowISO();
      const today = todayLocal();
      const pairs = landedJournal(base, record, today);
      if (pairs.length === 0) return state;
      const bill = base.vouchers.find((voucher) => voucher.id === record.purchaseVoucherId);

      const pool = [...base.vouchers];
      const created: Voucher[] = pairs.map((pair) => {
        const voucher: Voucher = {
          id: uid('vch'),
          clientId: action.clientId,
          number: nextVoucherNumber(pool, 'journal', today),
          type: 'journal',
          date: today,
          partyName: bill?.partyName ?? record.number,
          narration: pair.narration,
          lines: [
            { ledgerName: pair.debit, taxable: pair.amount, gstRate: 0 },
            { ledgerName: pair.credit, taxable: pair.amount, gstRate: 0 },
          ],
          subtotal: pair.amount,
          cgst: 0,
          sgst: 0,
          igst: 0,
          total: pair.amount,
          createdAt: at,
          status: 'posted',
          postedAt: at,
          history: [historyEntry(at, actor, 'created', pair.narration)],
        };
        pool.push(voucher);
        return voucher;
      });

      const carried: ErpDataset = {
        ...base,
        vouchers: [...base.vouchers, ...created],
        landedCosts: base.landedCosts.map((entry) =>
          entry.id === record.id
            ? { ...entry, status: 'posted' as const, journalVoucherIds: created.map((voucher) => voucher.id) }
            : entry,
        ),
      };
      const { dataset: withAccounts } = withAutoAccounts(
        carried,
        created.flatMap((voucher) => voucherToLedgerEntries(voucher, base.accounts)),
      );
      const dataset = withAudit(
        withRegeneratedLedgers(withAccounts),
        actor,
        'Landed cost posted',
        record.number,
        `₹${record.total.toFixed(2)} moved into purchase cost · ${created.length} journal${created.length === 1 ? '' : 's'}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // P-072 — one default row per voucher type. A default that debits and credits the same
    // ledger posts nothing meaningful, so it is refused at the write.
    case 'defaults/save': {
      const base = datasetOf(state, action.clientId);
      const entry: VoucherDefaultAllocation = {
        ...action.entry,
        debitLedger: action.entry.debitLedger.trim(),
        creditLedger: action.entry.creditLedger.trim(),
      };
      if (!entry.debitLedger || !entry.creditLedger) return state;
      if (entry.debitLedger.toLowerCase() === entry.creditLedger.toLowerCase()) return state;
      const defaults = [...base.defaults.filter((row) => row.voucherType !== entry.voucherType), entry];
      const dataset = withAudit(
        { ...base, defaults },
        action.actor ?? LIFECYCLE_ACTOR,
        'Default entries saved',
        VOUCHER_META[entry.voucherType].label,
        `Dr ${entry.debitLedger} · Cr ${entry.creditLedger}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'defaults/delete': {
      const base = datasetOf(state, action.clientId);
      if (!base.defaults.some((row) => row.voucherType === action.voucherType)) return state;
      const dataset = withAudit(
        { ...base, defaults: base.defaults.filter((row) => row.voucherType !== action.voucherType) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Default entries removed',
        VOUCHER_META[action.voucherType].label,
        'The voucher screen falls back to the last entry of this type',
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // P-071 — the class is stored only if the dialog's own checks pass, and a class a voucher
    // already sits under cannot be deleted, so no live entry is left claiming a desk that
    // no longer exists.
    case 'voucherClass/save': {
      const base = datasetOf(state, action.clientId);
      const klass = normalizeVoucherClass(action.klass);
      const errors = voucherClassErrors(klass, {
        accounts: base.accounts,
        classes: base.voucherClasses ?? [],
      });
      if (errors.length) return state;
      const held = (base.voucherClasses ?? []).some((row) => row.id === klass.id);
      const voucherClasses = held
        ? (base.voucherClasses ?? []).map((row) => (row.id === klass.id ? klass : row))
        : [...(base.voucherClasses ?? []), klass];
      const dataset = withAudit(
        { ...base, voucherClasses },
        action.actor ?? LIFECYCLE_ACTOR,
        held ? 'Voucher class amended' : 'Voucher class created',
        klass.name,
        klass.lines
          .map((line) => `${VOUCHER_META[line.voucherType].label} Dr ${line.debitLedger} · Cr ${line.creditLedger}`)
          .join(' · '),
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'voucherClass/delete': {
      const base = datasetOf(state, action.clientId);
      const klass = (base.voucherClasses ?? []).find((row) => row.id === action.id);
      if (!klass) return state;
      const used = voucherClassUsage(base, klass.id);
      if (used > 0) return state;
      const dataset = withAudit(
        {
          ...base,
          voucherClasses: (base.voucherClasses ?? []).filter((row) => row.id !== klass.id),
        },
        action.actor ?? LIFECYCLE_ACTOR,
        'Voucher class deleted',
        klass.name,
        `${klass.lines.length} type${klass.lines.length === 1 ? '' : 's'} opened to the full desk`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // P-036 — the project row is stored only if the dialog's checks pass, and a project with
    // vouchers booked to it cannot be deleted, because those postings would lose their job.
    case 'project/save': {
      const base = datasetOf(state, action.clientId);
      const project = normalizeProject(action.project);
      const errors = projectErrors(project, { projects: base.projects ?? [] });
      if (errors.length) return state;
      const held = (base.projects ?? []).some((row) => row.id === project.id);
      const projects = held
        ? (base.projects ?? []).map((row) => (row.id === project.id ? project : row))
        : [...(base.projects ?? []), project];
      const dataset = withAudit(
        { ...base, projects },
        action.actor ?? LIFECYCLE_ACTOR,
        held ? 'Project amended' : 'Project created',
        project.name,
        `${project.status} · ${project.from}${project.to ? ` → ${project.to}` : ''} · ${project.tasks.length} task${project.tasks.length === 1 ? '' : 's'} · plan ${round2(project.budgetRevenue ?? 0)} revenue / ${round2(project.budgetCost ?? 0)} cost`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'project/delete': {
      const base = datasetOf(state, action.clientId);
      const project = (base.projects ?? []).find((row) => row.id === action.id);
      if (!project) return state;
      if (projectUsage(base, project.id) > 0) return state;
      const dataset = withAudit(
        { ...base, projects: (base.projects ?? []).filter((row) => row.id !== project.id) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Project deleted',
        project.name,
        `${project.tasks.length} task${project.tasks.length === 1 ? '' : 's'} closed with it`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // P-217 — the designer saves a whole sheet at a time. A sheet the renderer cannot
    // resolve is refused here rather than stored and printed broken, and a sheet's
    // built-in status is decided by the store, not by the payload, so editing the
    // standard invoice cannot quietly turn it into something a firm can delete.
    case 'print/save': {
      const base = datasetOf(state, action.clientId);
      const template = normalizePrintTemplate(action.template);
      if (templateErrors(template).length) return state;
      const held = base.printTemplates.find((row) => row.id === template.id);
      const stamped: PrintTemplate = {
        ...template,
        builtIn: held?.builtIn === true,
        createdAt: held?.createdAt ?? template.createdAt,
        updatedAt: nowISO(),
      };
      const printTemplates = held
        ? base.printTemplates.map((row) => (row.id === template.id ? stamped : row))
        : [stamped, ...base.printTemplates];
      const dataset = withAudit(
        { ...base, printTemplates },
        action.actor ?? LIFECYCLE_ACTOR,
        held ? 'Print template amended' : 'Print template created',
        stamped.name,
        `${stamped.types.length ? stamped.types.join(', ') : 'every voucher type'} · ${stamped.paper} · ${stamped.copies} cop${stamped.copies === 1 ? 'y' : 'ies'}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'print/settings': {
      const base = datasetOf(state, action.clientId);
      const settings = normalizeInvoicePrintSettings(action.settings);
      const dataset = withAudit(
        { ...base, invoicePrint: settings },
        action.actor ?? LIFECYCLE_ACTOR,
        'Invoice print settings saved',
        settings.layout.toUpperCase(),
        `${settings.toggles.pageNo ? 'page numbers' : 'no page numbers'} · ${settings.headingMode} heading`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'print/delete': {
      const base = datasetOf(state, action.clientId);
      const target = base.printTemplates.find((row) => row.id === action.templateId);
      // A built-in sheet is the last resort for a voucher type nobody configured, so it
      // stays; the firm duplicates it and edits the copy.
      if (!target || target.builtIn) return state;
      const dataset = withAudit(
        { ...base, printTemplates: base.printTemplates.filter((row) => row.id !== action.templateId) },
        action.actor ?? LIFECYCLE_ACTOR,
        'Print template deleted',
        target.name,
        'Vouchers of its types fall back to the standard sheet',
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'print/duplicate': {
      const base = datasetOf(state, action.clientId);
      const target = base.printTemplates.find((row) => row.id === action.templateId);
      if (!target) return state;
      const copy = duplicatePrintTemplate(target);
      const dataset = withAudit(
        { ...base, printTemplates: [copy, ...base.printTemplates] },
        action.actor ?? LIFECYCLE_ACTOR,
        'Print template duplicated',
        copy.name,
        `Copied from ${target.name}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // P-214 — a clone is the master diff applied to the target. Nothing in the source is
    // touched, and the target's vouchers, fiscal period, staff and compliance state pass
    // through untouched because they are not part of the diff.
    case 'masters/clone': {
      if (action.sourceId === action.targetId) return state;
      const source = state.clients.find((client) => client.id === action.sourceId);
      const holder = state.clients.find((client) => client.id === action.targetId);
      if (!source || !holder) return state;
      const outcome = buildClone(
        datasetOf(state, action.sourceId),
        datasetOf(state, action.targetId),
        action.tables,
        { carryOpening: action.carryOpening, carryBank: action.carryBank },
        nowISO(),
      );
      if (isCloneEmpty(outcome.plan)) return state;
      const dataset = withAudit(
        outcome.dataset,
        action.actor ?? LIFECYCLE_ACTOR,
        'Masters copied from another company',
        source.businessName,
        `${outcome.plan.addTotal} master ${outcome.plan.addTotal === 1 ? 'row' : 'rows'} copied · ${outcome.plan.skipTotal} already present in ${holder.businessName}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.targetId]: dataset } };
    }

    // P-215 — a group is only a saved way of reading companies together, so member ids are
    // deduplicated here: a screen must never be able to store one company twice and double
    // its figures in a combined trial balance.
    case 'group/save': {
      const name = action.group.name.trim();
      const clientIds = Array.from(new Set(action.group.clientIds));
      const note = action.group.note?.trim();
      if (!name || clientIds.length === 0) return state;
      const group: CompanyGroup = { ...action.group, name, clientIds, note: note || undefined };
      const current = Array.isArray(state.companyGroups) ? state.companyGroups : [];
      return {
        ...state,
        companyGroups: current.some((row) => row.id === group.id)
          ? current.map((row) => (row.id === group.id ? group : row))
          : [...current, group],
      };
    }

    case 'group/delete': {
      const current = Array.isArray(state.companyGroups) ? state.companyGroups : [];
      if (!current.some((row) => row.id === action.groupId)) return state;
      return { ...state, companyGroups: current.filter((row) => row.id !== action.groupId) };
    }

    case 'period/lock': {
      const base = datasetOf(state, action.clientId);
      const lock: PeriodLock = { mode: action.lock.mode, tillDate: action.lock.tillDate };
      if (base.periodLock.mode === lock.mode && base.periodLock.tillDate === lock.tillDate) return state;
      const dataset = withAudit(
        { ...base, periodLock: lock },
        action.actor ?? LIFECYCLE_ACTOR,
        'Period lock changed',
        lock.mode === 'none' ? 'No lock' : `${lock.mode} lock`,
        lock.mode === 'none' ? 'Entries allowed across the period' : `Locked up to ${lock.tillDate ?? 'the set date'}`,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    // Generic compliance-slice writer. Used by the statutory workspaces (TDS,
    // notices, ITC dispositions, filing state) so each screen owns its own data
    // shape without adding a bespoke action for every register.
    case 'dataset/patch': {
      const base = datasetOf(state, action.clientId);
      const dataset = withAudit(
        normalizeDataset({ ...base, ...action.patch }, base.period.from),
        action.actor ?? LIFECYCLE_ACTOR,
        action.label,
        action.entity,
        action.detail,
      );
      return { ...state, erpData: { ...state.erpData, [action.clientId]: dataset } };
    }

    case 'subscription/checkout': {
      const client = state.clients.find((entry) => entry.id === action.clientId);
      const plan = state.plans.find((entry) => entry.tier === action.planTier);
      if (!client || !plan) return state;

      const invoice = buildRenewalInvoice({
        client: { ...client, planTier: plan.tier, billingCycle: action.cycle },
        plan,
        cycle: action.cycle,
        today: action.today,
        existing: state.invoices,
        status: 'paid',
        methodLabel: action.methodLabel,
        gatewayRef: action.gatewayRef ?? null,
        paidAt: action.now,
        periodStart: action.today,
      });

      const events: BillingEvent[] = [paymentEvent(invoice, action.now)];
      const changedPlan =
        client.planTier !== plan.tier || client.billingCycle !== action.cycle;
      if (changedPlan) {
        events.push({
          id: `evt-${invoice.id}-plan`,
          clientId: client.id,
          type: 'plan_changed',
          message: `Subscription moved to ${plan.name} · ${action.cycle} billing`,
          createdAt: action.now,
        });
      }

      return {
        ...state,
        invoices: [invoice, ...state.invoices],
        billingEvents: [...events, ...state.billingEvents],
        clients: state.clients.map((entry) =>
          entry.id === client.id
            ? {
                ...entry,
                planTier: plan.tier,
                billingCycle: action.cycle,
                trialEndsAt: null,
                nextDueDate: advanceCycle(action.today, action.cycle),
                lastPaidAt: action.today,
                amountDue: priceFor(plan, action.cycle),
                paymentPending: false,
                isActive: true,
              }
            : entry,
        ),
      };
    }

    case 'billing/processDue': {
      const result = processDueRenewals({
        clients: state.clients,
        plans: state.plans,
        invoices: state.invoices,
        methods: state.paymentMethods,
        today: action.today,
        now: action.now,
      });
      if (result.invoices.length === 0) return state;
      return {
        ...state,
        clients: result.clients,
        invoices: [...result.invoices, ...state.invoices],
        billingEvents: [...result.events, ...state.billingEvents],
      };
    }

    case 'billing/methodAdd': {
      const family = state.paymentMethods.filter(
        (method) => method.clientId === action.method.clientId,
      );
      const isDefault = action.method.isDefault || family.length === 0;
      const methods = state.paymentMethods.map((method) =>
        method.clientId === action.method.clientId && isDefault
          ? { ...method, isDefault: false }
          : method,
      );
      const event: BillingEvent = {
        id: `evt-${action.method.id}-added`,
        clientId: action.method.clientId,
        type: 'method_added',
        message: `${action.method.label} added${isDefault ? ' as the default payment method' : ''}`,
        createdAt: action.method.addedAt,
      };
      return {
        ...state,
        paymentMethods: [...methods, { ...action.method, isDefault }],
        billingEvents: [event, ...state.billingEvents],
      };
    }

    case 'billing/methodRemove': {
      const removed = state.paymentMethods.find((method) => method.id === action.id);
      if (!removed) return state;
      let methods = state.paymentMethods.filter((method) => method.id !== action.id);
      if (removed.isDefault) {
        const index = methods.findIndex((method) => method.clientId === removed.clientId);
        if (index >= 0) {
          methods = methods.map((method, position) =>
            position === index ? { ...method, isDefault: true } : method,
          );
        }
      }
      const event: BillingEvent = {
        id: `evt-${removed.id}-removed-${action.now}`,
        clientId: removed.clientId,
        type: 'method_removed',
        message: `${removed.label} removed from the account`,
        createdAt: action.now,
      };
      return {
        ...state,
        paymentMethods: methods,
        billingEvents: [event, ...state.billingEvents],
      };
    }

    case 'billing/methodDefault': {
      const target = state.paymentMethods.find((method) => method.id === action.id);
      if (!target) return state;
      return {
        ...state,
        paymentMethods: state.paymentMethods.map((method) =>
          method.clientId === target.clientId
            ? { ...method, isDefault: method.id === target.id }
            : method,
        ),
      };
    }

    case 'ticket/create':
      return { ...state, tickets: [action.ticket, ...state.tickets] };

    case 'ticket/reply':
      return {
        ...state,
        tickets: state.tickets.map((ticket) =>
          ticket.id === action.ticketId
            ? {
                ...ticket,
                status: action.status ?? ticket.status,
                updatedAt: action.message.createdAt,
                messages: [...ticket.messages, action.message],
              }
            : ticket,
        ),
      };

    case 'ticket/status':
      return {
        ...state,
        tickets: state.tickets.map((ticket) =>
          ticket.id === action.ticketId
            ? { ...ticket, status: action.status, updatedAt: action.now }
            : ticket,
        ),
      };

    case 'erp/login':
      return {
        ...state,
        erpSession: {
          clientId: action.clientId,
          impersonatedByAdmin: action.impersonatedByAdmin,
        },
      };

    case 'erp/logout':
      return { ...state, erpSession: null, impersonation: null };

    case 'admin/login':
      return {
        ...state,
        adminSession: { expiresAt: nextAdminExpiry(action.now) },
      };

    case 'admin/logout':
      return {
        ...state,
        adminSession: null,
        impersonation: null,
        erpSession: state.impersonation ? null : state.erpSession,
      };

    case 'admin/touch':
      if (!state.adminSession) return state;
      return {
        ...state,
        adminSession: { expiresAt: nextAdminExpiry(action.now) },
      };

    case 'impersonate/start': {
      const source = action.source ?? 'admin';
      const base = datasetOf(state, action.clientId);
      // J-5 — every visit is an access event, whichever door it came through, so both sources write a
      // row into the client's own audit trail with the reason code on it (blueprint §8.5:
      // impersonation must read as surveillance, not as a silent login). The admin source used to
      // record only the banner, which vanished the moment the session ended.
      const actor =
        action.actorName ?? (source === 'cafirm' ? 'CA firm' : 'Console (admin)');
      const dataset = withAudit(
        base,
        actor,
        'Acted as owner',
        'Client firm',
        action.reason
          ? `Reason ${action.reason} · posted entries will carry this reason`
          : 'No reason code was supplied',
      );
      return {
        ...state,
        impersonation: {
          clientId: action.clientId,
          startedAt: action.startedAt,
          source,
          caFirmId: action.caFirmId,
          reason: action.reason,
          actorName: action.actorName,
        },
        erpSession: { clientId: action.clientId, impersonatedByAdmin: true },
        erpData: { ...state.erpData, [action.clientId]: dataset },
      };
    }

    case 'impersonate/stop':
      return { ...state, impersonation: null, erpSession: null };

    case 'automation/run': {
      const result = autoDeactivate(state.clients, state.settings, action.today);
      if (result.deactivatedIds.length === 0) return state;
      return { ...state, clients: result.clients };
    }

    case 'state/reset':
    case 'state/replace':
      return action.state;

    default:
      return state;
  }
}
