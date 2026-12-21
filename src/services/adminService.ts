import type {
  ISODate,
  PlanConfig,
  ReminderCandidate,
  ReminderLogEntry,
  TenantClient,
} from '@/types/admin';
import type { PersistedState } from '@/types/state';
import { addDays, nowISO } from '@/lib/date';
import { dbNameFor, portalIdFor, uid } from '@/lib/id';
import { makePortalCredential } from '@/lib/cafirm';
import { newCredentialSecret } from '@/lib/credentials';
import { buildClientExport, suggestExportFilename } from '@/lib/export';
import {
  buildXlsx,
  XLSX_MIME,
  type XlsxMeta,
  type XlsxSheet,
} from '@/lib/xlsx';

export interface SignupInput {
  businessName: string;
  ownerName: string;
  mobile: string;
  email: string;
  gstin: string;
  stateCode: string;
  plan: PlanConfig;
  billingCycle: 'monthly' | 'yearly';
  trialDays: number;
  existingClientCount: number;
  today: ISODate;
  /**
   * J-3 — the portal password the person is about to be told once. It used to be minted inside this
   * function, which meant the plaintext existed only long enough to be written to storage and nobody
   * could ever type it. Now the caller holds it, shows it exactly once, and this function keeps only
   * the digest.
   */
  portalPassword: string;
}

export function createTenantClient(input: SignupInput): TenantClient {
  const price =
    input.billingCycle === 'yearly' ? input.plan.yearlyPrice : input.plan.monthlyPrice;
  const portalId = portalIdFor(input.existingClientCount + 1);
  return {
    id: uid('cl'),
    businessName: input.businessName.trim(),
    ownerName: input.ownerName.trim(),
    mobile: input.mobile,
    email: input.email.trim(),
    gstin: input.gstin.trim().toUpperCase(),
    stateCode: input.stateCode,
    planTier: input.plan.tier,
    billingCycle: input.billingCycle,
    trialStartedAt: input.today,
    trialEndsAt: addDays(input.today, input.trialDays),
    nextDueDate: null,
    lastPaidAt: null,
    amountDue: price,
    paymentPending: false,
    autoRenew: false,
    isActive: true,
    createdAt: input.today,
    credentials: makePortalCredential(
      portalId,
      dbNameFor(input.businessName),
      input.portalPassword,
    ),
    users: [],
  };
}

export function makeReminderLog(candidate: ReminderCandidate): ReminderLogEntry {
  return {
    id: uid('log'),
    clientId: candidate.client.id,
    clientName: candidate.client.businessName,
    ruleId: candidate.rule.id,
    ruleLabel: candidate.rule.label,
    periodKey: candidate.periodKey,
    phone: candidate.phone,
    message: candidate.message,
    waUrl: candidate.waUrl,
    sentAt: nowISO(),
  };
}

/**
 * J-3 — keeps the name every "Generate" button already calls, but the secret now comes from the
 * CSPRNG in `credentials.ts` with an alphabet that cannot produce a character a person misreads, and
 * it is the same length the password policy accepts.
 */
export function newCredentialPassword(): string {
  return newCredentialSecret();
}

export function downloadClientExport(
  state: PersistedState,
  client: TenantClient,
  today: ISODate,
): void {
  const payload = buildClientExport(state, client.id);
  const filename = suggestExportFilename(client.businessName, today);
  downloadText(filename, JSON.stringify(payload, null, 2), 'application/json');
}

export function downloadText(
  filename: string,
  content: string,
  mime = 'text/plain',
): void {
  downloadBinary(filename, new TextEncoder().encode(content), `${mime};charset=utf-8`);
}

/**
 * P-213 — the binary sibling of `downloadText`. A .xlsx workbook is a ZIP archive, and a ZIP
 * written through a `text/plain` Blob arrives at the browser's save dialog corrupt, so the bytes
 * have to go out untouched with the spreadsheet MIME type on them.
 */
export function downloadBinary(filename: string, bytes: Uint8Array, mime: string): void {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Write one or more grids as a real Excel workbook and hand it to the browser. */
export function downloadWorkbook(
  filename: string,
  sheets: XlsxSheet[],
  meta?: XlsxMeta,
): Uint8Array {
  const bytes = buildXlsx(sheets, meta);
  downloadBinary(filename, bytes, `${XLSX_MIME};charset=utf-8`);
  return bytes;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function openExternal(url: string): void {
  if (!url) return;
  window.open(url, '_blank', 'noopener,noreferrer');
}
