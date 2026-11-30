import type {
  BillingCycle,
  ISODate,
  ISODateTime,
  PlanTier,
} from './admin';

export type InvoiceStatus = 'paid' | 'pending' | 'failed';
export type PaymentMethodType = 'upi' | 'card' | 'netbanking';

export interface BillingInvoice {
  id: string;
  clientId: string;
  number: string;
  issuedAt: ISODate;
  periodStart: ISODate;
  periodEnd: ISODate;
  planTier: PlanTier;
  planName: string;
  cycle: BillingCycle;
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  status: InvoiceStatus;
  methodLabel: string | null;
  gatewayRef: string | null;
  paidAt: ISODateTime | null;
}

export interface SavedPaymentMethod {
  id: string;
  clientId: string;
  type: PaymentMethodType;
  label: string;
  detail: string;
  isDefault: boolean;
  addedAt: ISODateTime;
}

export type BillingEventType =
  | 'invoice_paid'
  | 'payment_failed'
  | 'auto_renew_scheduled'
  | 'auto_renew_paused'
  | 'renewal_processed'
  | 'plan_changed'
  | 'method_added'
  | 'method_removed';

export interface BillingEvent {
  id: string;
  clientId: string;
  type: BillingEventType;
  message: string;
  amount?: number;
  createdAt: ISODateTime;
}

export interface InvoiceTotals {
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}
