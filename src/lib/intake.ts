/**
 * Document intake client. The file goes up as base64 in a JSON body, the server stores
 * it, reads PDF/Word text locally and answers with a proposal the operator reviews.
 */
import type { VoucherAttachment, VoucherType } from '@/types/erp';

export const INTAKE_MAX_BYTES = 20 * 1024 * 1024;

export const INTAKE_ACCEPT =
  '.pdf,.docx,.txt,.jpg,.jpeg,.png,.webp,application/pdf,' +
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document,' +
  'image/jpeg,image/png,image/webp,text/plain';

export interface IntakeFile {
  id: string;
  name: string;
  mime: string;
  kind: 'pdf' | 'docx' | 'image' | 'text';
  size: number;
  sha256: string;
}

export interface IntakeLine {
  description: string;
  /** The sub-lines a bill prints under the item row (model, spec, size…). */
  details?: string[];
  hsn: string;
  qty: number;
  rate: number;
  gstRate: number | null;
  amount: number;
}

export interface IntakeProposal {
  attachmentOnly: boolean;
  /** The text came from OCR of a scan or screenshot, which can misread digits. */
  ocr?: boolean;
  confidence: 'high' | 'medium' | 'low';
  voucherType: VoucherType;
  date: string | null;
  partyName: string | null;
  partyGstin: string | null;
  /** The party's address exactly as printed under the name, one line per row. */
  partyAddress: string | null;
  invoiceNumber: string | null;
  /** The supplier's e-way bill number, when their bill prints one. */
  ewayBillNo: string | null;
  narration: string;
  amount: number | null;
  taxable: number | null;
  tax: { cgst: number | null; sgst: number | null; igst: number | null };
  lines: IntakeLine[];
  ledger: { from?: string | null; to?: string | null; debit?: string | null; credit?: string | null };
  warnings: string[];
  textPreview: string;
}

export interface IntakeResult {
  file: IntakeFile;
  proposal: IntakeProposal;
}

export type IntakeItemStatus = 'ready' | 'needs_review' | 'attach_only';

/**
 * What the queue row offers after a file is read. An OCR reading is always reviewed,
 * and a hand-entered voucher type never reviews rows at all.
 */
export function intakeItemStatus(
  proposal: Pick<IntakeProposal, 'attachmentOnly' | 'confidence' | 'ocr'>,
  attachOnlyType: boolean,
): IntakeItemStatus {
  if (attachOnlyType || proposal.attachmentOnly) return 'attach_only';
  if (proposal.ocr || proposal.confidence === 'low') return 'needs_review';
  return 'ready';
}

const MESSAGES: Record<string, string> = {
  payload_too_large: 'That file is larger than 20 MB. Upload a smaller copy.',
  unsupported_file: 'Only PDF, Word (.docx), JPG, PNG, WebP or TXT files can be read.',
  invalid_input: 'The file could not be uploaded. Try again.',
  invalid_client: 'The company is not loaded. Reload and try again.',
  no_workspace: 'This company has no cloud workspace yet.',
  login_required: 'Your session expired — sign in again.',
  network_error: 'The server did not answer. Check the connection and retry.',
  file_missing: 'The stored file is missing on the server.',
};

export class IntakeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'IntakeError';
    this.code = code;
  }
}

/**
 * FileReader fails before any upload when Windows cannot open the chosen file. The
 * common case on a work laptop is a OneDrive file that lives only in the cloud while
 * the OneDrive app is not running; the browser then gets NotReadableError.
 */
export function readFailureMessage(error: { name?: string } | null | undefined): string {
  if (error?.name === 'NotReadableError') {
    return 'Windows could not open this file. If it is a OneDrive file that is only in the cloud, right-click it → "Always keep on this device" (or save a copy to Downloads), then press Retry.';
  }
  if (error?.name === 'SecurityError') {
    return 'The browser is not allowed to read this file. Move a copy to Downloads and choose that copy.';
  }
  return 'The file could not be read on this device.';
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(new IntakeError('unreadable', readFailureMessage(reader.error)));
    reader.onload = () => {
      const raw = String(reader.result ?? '');
      resolve(raw.slice(raw.indexOf(',') + 1));
    };
    try {
      reader.readAsDataURL(file);
    } catch (error) {
      reject(new IntakeError('unreadable', readFailureMessage(error as { name?: string })));
    }
  });
}

export async function uploadIntakeFile(
  file: File,
  clientId: string,
  voucherType: VoucherType,
): Promise<IntakeResult> {
  if (file.size > INTAKE_MAX_BYTES) {
    throw new IntakeError('payload_too_large', MESSAGES.payload_too_large);
  }
  const data = await readBase64(file);
  let response: Response;
  try {
    response = await fetch('/api/intake', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      // Reading a 20 MB PDF locally can take a few seconds; the ordinary 20 s API
      // timeout is too tight for the largest allowed file.
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        clientId,
        name: file.name,
        mime: file.type || '',
        voucherType,
        data,
      }),
    });
  } catch {
    throw new IntakeError('network_error', MESSAGES.network_error);
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    throw new IntakeError('invalid_response', 'The server answer was not readable.');
  }
  const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (!response.ok) {
    const code = typeof record.error === 'string' ? record.error : 'invalid_response';
    throw new IntakeError(code, MESSAGES[code] ?? 'The file could not be read.');
  }
  return record as unknown as IntakeResult;
}

export function intakeFileUrl(fileId: string): string {
  return `/api/intake/${encodeURIComponent(fileId)}`;
}

export function intakeAttachment(file: IntakeFile, addedBy: string): VoucherAttachment {
  return {
    id: `att-${file.id}`,
    fileId: file.id,
    name: file.name,
    mime: file.mime,
    size: file.size,
    addedAt: new Date().toISOString(),
    addedBy,
  };
}

export function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(size / 1024))} KB`;
}
