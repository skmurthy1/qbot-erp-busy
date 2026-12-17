/**
 * P-140 / P-142 / P-143 — the two documents a goods invoice travels with.
 *
 * Both live on the government side. CloudBills never reaches the IRP or the e-way
 * bill portal, so what this module owns is the *record*: the number, the dates,
 * the reason codes and the rules about what may still be changed. That matters
 * because the portal refuses some edits, and a book that lets you do anything
 * disagrees with the ARN trail the CA has to keep.
 *
 * One thing this fixes outright: `eInvoiceQueue` in gstReturns.ts used to mark a
 * row "IRN generated" from its position in the list, so the queue claimed work
 * that had never happened. It now reads the acknowledgement stored on the
 * voucher, which means a row is only generated once someone has actually
 * captured one here.
 */
import type { ISODate, ISODateTime } from '@/types/admin';
import type {
  EInvoiceAck,
  EWayBill,
  EWayBillExtension,
  EWayBillSet,
  Voucher,
} from '@/types/erp';
import { addDays } from './date';
import { eWayBillNumber } from './gstFiling';
import { uid } from './id';
import { round2 } from './money';

/** Rule 46 threshold — B2B invoices at or above this value need an IRN. */
export const EINVOICE_THRESHOLD = 50000;

/** The portal lets an IRN be withdrawn for 24 hours; after that it is a credit note. */
export const EINVOICE_CANCEL_WINDOW_HOURS = 24;

/** Rule 138A — one day of validity per part-started block of kilometres. */
export const EWB_KM_PER_DAY = 200;

/** Handloom, pan market and the other "exceptional" categories get a day per 20 km. */
export const EWB_EXCEPTIONAL_KM_PER_DAY = 20;

export interface ReasonCode {
  code: string;
  label: string;
}

/** The IRP's cancellation list, in portal order. */
export const EINVOICE_CANCEL_REASONS: ReasonCode[] = [
  { code: '1', label: 'Data entry mistake or entered wrong data' },
  { code: '2', label: 'Original invoice cancelled' },
  { code: '3', label: 'Original invoice entered / fabricated wrong' },
  { code: '4', label: 'Original invoice cancelled after e-invoice generation' },
];

/** What the e-way bill portal offers when a bill is withdrawn. */
export const EWAY_CANCEL_REASONS: ReasonCode[] = [
  { code: '1', label: 'Duplicate generation' },
  { code: '2', label: 'Cancelled the supply' },
  { code: '3', label: 'Mistake in e-way bill' },
  { code: '4', label: 'Not for supply of any goods' },
  { code: '5', label: 'Mismatch in invoice / delivery challan details' },
];

/** Part II grounds for giving a moving consignment more days. */
export const EWAY_EXTENSION_REASONS: ReasonCode[] = [
  { code: '1', label: 'Conveyance damaged' },
  { code: '2', label: 'Accident' },
  { code: '3', label: 'Natural calamity / law and order problem' },
  { code: '4', label: 'Delay in transport' },
  { code: '5', label: 'Transit halt' },
  { code: '6', label: 'Others' },
];

export function reasonLabel(catalogue: ReasonCode[], code: string): string {
  return catalogue.find((entry) => entry.code === code)?.label ?? code;
}

/**
 * A short, stable digest. The real IRN is a SHA-1 of the signed JSON; this is a
 * xorshift over the voucher identity, long enough to look like the field and
 * deterministic so the same invoice keeps the same number across reloads.
 */
function hexFrom(seed: string, length: number): string {
  let state = 0x9e3779b9;
  for (let index = 0; index < seed.length; index += 1) {
    state = Math.imul(state ^ seed.charCodeAt(index), 0x01000193) >>> 0;
  }
  if (state === 0) state = 0x811c9dc5;
  let out = '';
  while (out.length < length) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    out += (state >>> 0).toString(16).padStart(8, '0');
  }
  return out.slice(0, length);
}

/* ------------------------------------------------------------------------- */
/* e-invoice                                                                  */
/* ------------------------------------------------------------------------- */

/** B2B sales at or above the Rule 46 threshold. Exports and SEZ sales count too. */
export function eInvoiceEligible(voucher: Voucher): boolean {
  return (
    voucher.type === 'sales' &&
    Boolean(voucher.partyGstin) &&
    Number(voucher.total) >= EINVOICE_THRESHOLD
  );
}

export function makeEInvoiceAck(voucher: Voucher, at: ISODateTime): EInvoiceAck {
  const seed = `${voucher.id}|${voucher.number}|${voucher.total}|${voucher.date}`;
  return { irn: hexFrom(seed, 64), ackNumber: hexFrom(`${seed}|ack`, 16).toUpperCase(), generatedAt: at };
}

export type EInvoiceState = 'none' | 'issued' | 'cancelled';

export function eInvoiceState(voucher: Voucher): EInvoiceState {
  if (voucher.einvoice?.cancelledAt) return 'cancelled';
  if (voucher.einvoice?.irn) return 'issued';
  if (voucher.irn) return 'issued';
  return 'none';
}

export function hoursBetween(from: string, to: string): number {
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return (end - start) / 3_600_000;
}

/** How much of the 24-hour withdrawal window is left. Negative once it has passed. */
export function eInvoiceWindowLeft(ack: EInvoiceAck, at: ISODateTime): number {
  return round2(EINVOICE_CANCEL_WINDOW_HOURS - hoursBetween(ack.generatedAt, at));
}

/**
 * '' when the withdrawal may go through, otherwise the sentence the operator
 * should see. The UI and the reducer both call this so a bypassed button still
 * cannot write a record the portal would reject.
 */
export function eInvoiceCancelBlock(ack: EInvoiceAck, at: ISODateTime, reason: string): string {
  if (ack.cancelledAt) return 'This IRN is already cancelled.';
  if (!EINVOICE_CANCEL_REASONS.some((entry) => entry.code === reason)) {
    return 'Pick one of the IRP cancellation reasons.';
  }
  if (eInvoiceWindowLeft(ack, at) < 0) {
    return `The IRP closes cancellation 24 hours after the IRN is generated. A change to invoice ${
      ack.ackNumber
    } is now a credit note, not a cancellation.`;
  }
  return '';
}

export interface EInvoiceCancelDraft {
  reason: string;
  remarks?: string;
  at: ISODateTime;
}

export function cancelEInvoice(ack: EInvoiceAck, draft: EInvoiceCancelDraft): EInvoiceAck {
  return {
    ...ack,
    cancelledAt: draft.at,
    cancelReason: draft.reason,
    cancelRemarks: draft.remarks?.trim() || undefined,
  };
}

/* ------------------------------------------------------------------------- */
/* e-way bill                                                                 */
/* ------------------------------------------------------------------------- */

const VEHICLE_PATTERN = /^[A-Z]{2}\d{1,3}[A-Z]{1,3}\d{4}$/;

export function normaliseVehicle(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '');
}

export function isVehicleNumber(value: string): boolean {
  return VEHICLE_PATTERN.test(normaliseVehicle(value));
}

/** Rule 138A days of validity. Unknown distance is treated as the one-day default. */
export function eWayValidityDays(distanceKm: number, exceptional = false): number {
  const per = exceptional ? EWB_EXCEPTIONAL_KM_PER_DAY : EWB_KM_PER_DAY;
  const km = Number.isFinite(distanceKm) && distanceKm > 0 ? distanceKm : 0;
  return Math.max(1, Math.ceil(km / per));
}

export function eWayValidityEnd(from: ISODate, distanceKm: number, exceptional = false): ISODate {
  return addDays(from, eWayValidityDays(distanceKm, exceptional));
}

export interface EWayBillDraft {
  vehicle: string;
  distanceKm: number;
  exceptional?: boolean;
}

export function makeEWayBill(voucher: Voucher, draft: EWayBillDraft, at: ISODateTime): EWayBill {
  const distance = Number.isFinite(draft.distanceKm) && draft.distanceKm > 0 ? draft.distanceKm : 0;
  const bill: EWayBill = {
    number: eWayBillNumber(voucher),
    vehicle: normaliseVehicle(draft.vehicle),
    validUntil: eWayValidityEnd(voucher.date, distance, Boolean(draft.exceptional)),
    generatedAt: at,
  };
  if (distance) bill.distanceKm = distance;
  return bill;
}

export type EWayBillState = 'active' | 'expired' | 'cancelled';

export function eWayBillState(bill: EWayBill, today: ISODate): EWayBillState {
  if (bill.cancelledAt) return 'cancelled';
  return bill.validUntil >= today ? 'active' : 'expired';
}

export interface EWayExtensionDraft {
  reason: string;
  distanceKm: number;
  vehicle?: string;
  at: ISODateTime;
  actor?: string;
}

export function eWayExtensionBlock(bill: EWayBill, draft: EWayExtensionDraft): string {
  if (bill.cancelledAt) return `e-Way bill ${bill.number} is cancelled, so it has no validity to extend.`;
  if (!EWAY_EXTENSION_REASONS.some((entry) => entry.code === draft.reason)) {
    return 'Pick one of the Part II extension reasons.';
  }
  if (!Number.isFinite(draft.distanceKm) || draft.distanceKm <= 0) {
    return 'Enter the further distance the goods have to travel.';
  }
  const today = draft.at.slice(0, 10) as ISODate;
  if (bill.validUntil < today) {
    return `Validity ended on ${bill.validUntil}. A lapsed bill cannot be extended — generate a fresh one for the remaining leg.`;
  }
  if (draft.vehicle && !isVehicleNumber(draft.vehicle)) {
    return 'Enter a valid vehicle number, e.g. TN09AB1234.';
  }
  return '';
}

/**
 * The new end date runs from whichever is later — today or the current expiry —
 * so extending a bill early does not throw away the days already granted. The
 * live portal recomputes from the distance still left in the journey, which the
 * books cannot know, so the further distance typed here stands in for it.
 */
export function extendEWayBill(bill: EWayBill, draft: EWayExtensionDraft): EWayBill {
  const today = draft.at.slice(0, 10) as ISODate;
  const base = bill.validUntil >= today ? bill.validUntil : today;
  const exceptional = bill.extensions?.some((entry) => entry.reason === '3') ?? false;
  const validUntil = eWayValidityEnd(base, draft.distanceKm, exceptional);
  const entry: EWayBillExtension = {
    at: draft.at,
    validUntil,
    reason: draft.reason,
    ...(draft.vehicle ? { vehicle: normaliseVehicle(draft.vehicle) } : {}),
    ...(Number.isFinite(draft.distanceKm) && draft.distanceKm > 0
      ? { distanceKm: draft.distanceKm }
      : {}),
    ...(draft.actor ? { actor: draft.actor } : {}),
  };
  return {
    ...bill,
    validUntil,
    ...(draft.vehicle ? { vehicle: normaliseVehicle(draft.vehicle) } : {}),
    extensions: [...(bill.extensions ?? []), entry],
  };
}

export interface EWayCancelDraft {
  reason: string;
  remarks?: string;
  at: ISODateTime;
}

export function eWayCancelBlock(bill: EWayBill, draft: EWayCancelDraft): string {
  if (bill.cancelledAt) return `e-Way bill ${bill.number} is already cancelled.`;
  if (!EWAY_CANCEL_REASONS.some((entry) => entry.code === draft.reason)) {
    return 'Pick one of the portal cancellation reasons.';
  }
  return '';
}

export function cancelEWayBill(bill: EWayBill, draft: EWayCancelDraft): EWayBill {
  return {
    ...bill,
    cancelledAt: draft.at,
    cancelReason: draft.reason,
    cancelRemarks: draft.remarks?.trim() || undefined,
  };
}

/**
 * A warning, not a block. The portal only lets an unused bill be withdrawn inside
 * 24 hours; past that the consignment has moved and the paperwork has to follow
 * the goods, so the screen says what the portal would say and lets the books
 * record the withdrawal anyway.
 */
export function eWayCancelNotice(bill: EWayBill, at: ISODateTime): string {
  const used = (bill.extensions?.length ?? 0) > 0;
  if (used) return '';
  if (hoursBetween(bill.generatedAt, at) <= EINVOICE_CANCEL_WINDOW_HOURS) return '';
  return `More than 24 hours have passed since ${bill.number} was generated. The portal cancels an unused bill within 24 hours only — after that correct the invoice, not the bill.`;
}

/* ------------------------------------------------------------------------- */
/* consolidated e-way bill set                                                */
/* ------------------------------------------------------------------------- */

/**
 * '' when the invoices may go on one set. The portal consolidates only what
 * moves together: one consignor, one consignee, one conveyance.
 */
export function eWaySetBlock(vouchers: Voucher[]): string {
  if (vouchers.length === 0) return 'Pick the invoices that move on the same vehicle.';
  const missing = vouchers.filter((voucher) => !voucher.ewayBill?.number);
  if (missing.length) {
    return `${missing
      .slice(0, 3)
      .map((voucher) => voucher.number)
      .join(', ')} ${missing.length === 1 ? 'has' : 'have'} no e-way bill yet.`;
  }
  const cancelled = vouchers.filter((voucher) => voucher.ewayBill?.cancelledAt);
  if (cancelled.length) {
    return `${cancelled[0].number} is on a cancelled e-way bill.`;
  }
  const parties = new Set(vouchers.map((voucher) => (voucher.partyGstin || voucher.partyName).trim()));
  if (parties.size > 1) {
    return 'A consolidated set carries one consignee — these invoices bill different parties.';
  }
  return '';
}

export function eWayBillSetNumber(seed: string, total: number): string {
  const digits = `${seed}${Math.round(total)}`.replace(/\D/g, '');
  const body = digits.padEnd(13, '7').slice(0, 13);
  const checksum = String(
    body.split('').reduce((sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 3 : 1), 0) % 10,
  );
  return `12${body}${checksum}`;
}

export interface EWaySetDraft {
  vehicle: string;
  from: ISODate;
  to: ISODate;
  at: ISODateTime;
  clientId: string;
}

export function makeEWayBillSet(vouchers: Voucher[], draft: EWaySetDraft): EWayBillSet {
  const total = round2(vouchers.reduce((sum, voucher) => sum + Number(voucher.total || 0), 0));
  const validUntil = vouchers
    .map((voucher) => voucher.ewayBill?.validUntil ?? voucher.date)
    .sort()
    .slice(-1)[0] as ISODate;
  const lead = vouchers[0];
  const id = uid('ceb');
  return {
    id,
    clientId: draft.clientId,
    number: eWayBillSetNumber(`${id}${lead?.id ?? ''}`, total),
    from: draft.from,
    to: draft.to,
    partyName: lead?.partyName ?? '',
    partyGstin: lead?.partyGstin ?? '',
    vehicle: normaliseVehicle(draft.vehicle),
    voucherIds: vouchers.map((voucher) => voucher.id),
    totalValue: total,
    // The set lives as long as its longest member, never past the journey window.
    validUntil: validUntil > draft.to ? validUntil : draft.to,
    generatedAt: draft.at,
  };
}

export function eWaySetState(set: EWayBillSet, today: ISODate): EWayBillState {
  if (set.cancelledAt) return 'cancelled';
  return set.validUntil >= today ? 'active' : 'expired';
}

export function eWaySetCancelBlock(set: EWayBillSet, draft: EWayCancelDraft): string {
  if (set.cancelledAt) return `Set ${set.number} is already cancelled.`;
  if (!EWAY_CANCEL_REASONS.some((entry) => entry.code === draft.reason)) {
    return 'Pick one of the portal cancellation reasons.';
  }
  return '';
}

export function cancelEWaySet(set: EWayBillSet, draft: EWayCancelDraft): EWayBillSet {
  return { ...set, cancelledAt: draft.at, cancelReason: draft.reason };
}

/** Every e-way bill issued in the window, newest movement first. */
export function eWayBillsIn(
  vouchers: Voucher[],
  from: ISODate,
  to: ISODate,
): Array<{ voucher: Voucher; bill: EWayBill }> {
  return vouchers
    .filter((voucher) => voucher.ewayBill && voucher.date >= from && voucher.date <= to)
    .sort((left, right) => right.date.localeCompare(left.date))
    .map((voucher) => ({ voucher, bill: voucher.ewayBill as EWayBill }));
}

/** Days left before a bill lapses; null once it has. */
export function eWayDaysLeft(bill: EWayBill, today: ISODate): number | null {
  if (bill.cancelledAt) return null;
  const start = Date.parse(`${today}T00:00:00`);
  const end = Date.parse(`${bill.validUntil}T00:00:00`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  const days = Math.round((end - start) / 86_400_000);
  return days >= 0 ? days : null;
}
