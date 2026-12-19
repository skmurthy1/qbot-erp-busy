/**
 * Google Drive transport for the backup feature.
 *
 * Only `drive.file` is asked for, which is Google's per-file grant: CloudBills can see and write the
 * backup files it created and nothing else in the account. That is what keeps the feature non-sensitive
 * under Google's scope policy — no third-party security assessment — and it bounds the damage of a
 * stolen token to this product's own backup files.
 *
 * Uploads are resumable rather than multipart. Google documents multipart for files of 5 MB or less,
 * and a firm's vouchers serialise well past that, so the one extra request per upload is the cost of a
 * backup that still works in its second year.
 *
 * The token is passed in by the caller and never stored here. The workspace document is synced to our
 * server on every save, so a credential placed in application state would end up on disk beside the
 * books it protects.
 */
import { slugify } from '@/lib/id';
import type { ISODate } from '@/types/admin';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_FOLDER_NAME = 'CloudBills backups';

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const JSON_MIME = 'application/json';

export interface DriveIO {
  fetch: typeof fetch;
}

export type DriveCode = 'auth' | 'quota' | 'offline' | 'rejected' | 'invalid';

export class DriveError extends Error {
  readonly code: DriveCode;
  readonly status: number | null;

  constructor(code: DriveCode, status: number | null = null) {
    super(`drive:${code}${status ? `:${status}` : ''}`);
    this.name = 'DriveError';
    this.code = code;
    this.status = status;
  }
}

/** Company, client id and day, so a Drive folder lists as books and two firms cannot share a file. */
export function backupFileName(client: { id: string; businessName: string }, date: ISODate): string {
  const name = slugify(client.businessName) || 'workspace';
  const id = slugify(client.id) || 'client';
  return `nexora-${name}-${id}-backup-${date}.json`;
}

async function send(
  io: DriveIO,
  token: string,
  url: string,
  init: { method: 'GET' | 'POST' | 'PATCH' | 'PUT'; body?: BodyInit; headers?: Record<string, string> },
): Promise<Response> {
  let response: Response;
  try {
    response = await io.fetch(url, {
      method: init.method,
      ...(init.body === undefined ? {} : { body: init.body }),
      headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
    });
  } catch {
    throw new DriveError('offline');
  }
  if (response.status === 401 || response.status === 403) throw new DriveError('auth', response.status);
  if (response.status === 429 || response.status === 503) throw new DriveError('quota', response.status);
  // A dead session is the caller's restart path, not an error to report to an operator.
  if (response.status === 404 || response.status === 410) throw new DriveError('invalid', response.status);
  if (!response.ok) throw new DriveError('rejected', response.status);
  return response;
}

async function readId(response: Response): Promise<string> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new DriveError('invalid', response.status);
  }
  const id = (body as { id?: unknown } | null)?.id;
  if (typeof id !== 'string' || !id) throw new DriveError('invalid', response.status);
  return id;
}

async function search(io: DriveIO, token: string, q: string): Promise<string | null> {
  const response = await send(io, token, `${DRIVE_API}?q=${encodeURIComponent(q)}&fields=files(id)`, {
    method: 'GET',
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new DriveError('invalid', response.status);
  }
  const files = Array.isArray((body as { files?: unknown })?.files)
    ? ((body as { files: unknown[] }).files as Array<{ id?: unknown }>)
    : [];
  const id = files[0]?.id;
  return typeof id === 'string' ? id : null;
}

/** The one folder every CloudBills file lives in, created on first use. */
export async function ensureBackupFolder(token: string, io: DriveIO): Promise<string> {
  const q = `name = '${DRIVE_FOLDER_NAME}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const existing = await search(io, token, q);
  if (existing) return existing;
  const response = await send(io, token, DRIVE_API, {
    method: 'POST',
    body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: FOLDER_MIME }),
    headers: { 'content-type': JSON_MIME },
  });
  return readId(response);
}

/** Opens a resumable session for `text` and pushes it, returning the file id. */
async function upload(
  io: DriveIO,
  token: string,
  target: { fileId: string | null; folderId: string; name: string; text: string },
): Promise<string> {
  const path = target.fileId ? `${DRIVE_UPLOAD}/${target.fileId}` : DRIVE_UPLOAD;
  const metadata = target.fileId ? {} : { name: target.name, parents: [target.folderId] };
  const started = await send(io, token, `${path}?uploadType=resumable`, {
    method: target.fileId ? 'PATCH' : 'POST',
    body: JSON.stringify(metadata),
    headers: {
      'content-type': JSON_MIME,
      'x-upload-content-type': JSON_MIME,
      'x-upload-content-length': String(new TextEncoder().encode(target.text).length),
    },
  });
  const session = started.headers.get('location');
  if (!session) throw new DriveError('invalid', started.status);
  const pushed = await send(io, token, session, {
    method: 'PUT',
    body: target.text,
    headers: { 'content-type': JSON_MIME },
  });
  return readId(pushed);
}

/**
 * One file per company per day: an existing name is written over instead of left beside a near identical
 * copy, which is what makes an automatic schedule survivable in a real Drive.
 */
export async function pushBackup(
  token: string,
  input: { folderId: string; name: string; text: string },
  io: DriveIO,
): Promise<{ id: string; replaced: boolean }> {
  const q = `name = '${input.name}' and '${input.folderId}' in parents and trashed = false`;
  const found = await search(io, token, q);
  const target = { ...input, fileId: found };
  try {
    return { id: await upload(io, token, target), replaced: found !== null };
  } catch (error) {
    // Google: any 4xx during a resumable upload means the session expired and must be restarted.
    if (error instanceof DriveError && error.code === 'invalid' && (error.status === 404 || error.status === 410)) {
      return { id: await upload(io, token, target), replaced: found !== null };
    }
    throw error;
  }
}
