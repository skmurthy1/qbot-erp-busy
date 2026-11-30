import type {
  AdminSession,
  CaFirm,
  CaFirmSession,
  ISODateTime,
  NotificationSettings,
  PlanConfig,
  ReminderLogEntry,
  ReminderRule,
  TenantClient,
} from './admin';
import type { BillingEvent, BillingInvoice, SavedPaymentMethod } from './billing';
import type { ErpDataset } from './erp';
import type { SupportTicket } from './support';

export interface ErpSession {
  clientId: string;
  impersonatedByAdmin: boolean;
}

export interface Impersonation {
  clientId: string;
  startedAt: ISODateTime;
  source?: 'admin' | 'cafirm';
  caFirmId?: string;
  /** Why the firm opened the books — blueprint §8.5 makes the visit attributable. */
  reason?: string;
  /** Which firm member is acting, once a firm has staff logins. */
  actorName?: string;
}

/**
 * P-215 — a named set of companies that should be read together. Members are client ids in
 * the order the operator added them; a company may sit in more than one group, because a
 * CA often needs "the family set" and "the ones I file GST for" as separate views.
 */
export interface CompanyGroup {
  id: string;
  name: string;
  clientIds: string[];
  note?: string;
  createdAt: ISODateTime;
}

export interface PersistedState {
  /** Schema 10 sealed every stored credential into a digest; see `hydrate` in services/storage.ts. */
  schemaVersion: 10;
  clients: TenantClient[];
  caFirms: CaFirm[];
  companyGroups: CompanyGroup[];
  plans: PlanConfig[];
  trialDays: number;
  rules: ReminderRule[];
  template: { body: string };
  settings: NotificationSettings;
  reminderLogs: ReminderLogEntry[];
  erpData: Record<string, ErpDataset>;
  erpSession: ErpSession | null;
  adminSession: AdminSession | null;
  caFirmSession: CaFirmSession | null;
  impersonation: Impersonation | null;
  invoices: BillingInvoice[];
  paymentMethods: SavedPaymentMethod[];
  billingEvents: BillingEvent[];
  tickets: SupportTicket[];
}
