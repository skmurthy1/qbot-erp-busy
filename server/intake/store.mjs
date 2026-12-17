// Uploaded documents for the voucher intake. The bytes live on disk under the data
// directory, one directory per company; the database row is the index (owner, company,
// digest, original name). A file is identified by its SHA-256, so the same page
// uploaded twice yields one stored copy instead of two.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { AppError, rows } from '../cloud/http.mjs';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const INTAKE_BODY_LIMIT_BYTES = 28 * 1024 * 1024;

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function startsWith(bytes, signature, offset = 0) {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

function ascii(bytes, start, length) {
  return Buffer.from(bytes.subarray(start, start + length)).toString('latin1');
}

/**
 * The browser's declared type is a hint, never a claim: the file's own first bytes
 * decide what it is, and anything unrecognised is refused before it reaches a parser.
 */
export function sniffFile(bytes, name, declaredMime = '') {
  const lowerName = String(name ?? '').toLowerCase();
  const declared = String(declaredMime ?? '').toLowerCase();

  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) {
    return { kind: 'pdf', mime: 'application/pdf', ext: 'pdf' };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
  }
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: 'image', mime: 'image/png', ext: 'png' };
  }
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    return { kind: 'image', mime: 'image/webp', ext: 'webp' };
  }
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    // A zip container is only accepted as Word; spreadsheets and archives are not cards.
    if (lowerName.endsWith('.docx') || declared === DOCX_MIME) {
      return { kind: 'docx', mime: DOCX_MIME, ext: 'docx' };
    }
    throw new AppError('unsupported_file', 415);
  }
  if (declared === 'text/plain' || lowerName.endsWith('.txt')) {
    // Plain text has no signature; it must at least not carry binary bytes.
    const sample = bytes.subarray(0, 8192);
    if (!sample.includes(0)) return { kind: 'text', mime: 'text/plain; charset=utf-8', ext: 'txt' };
  }
  throw new AppError('unsupported_file', 415);
}

/** Keeps a readable stem and a known extension; every path character is removed. */
export function safeFileName(name, ext) {
  const base = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const stem = base.replace(/\.[A-Za-z0-9]{1,8}$/, '').trim().replace(/^[.\-\s]+/, '').slice(0, 90) || 'document';
  return `${stem}.${ext}`;
}

export function intakeDirFor(dbPath) {
  return join(dirname(dbPath), 'intake');
}

export function publicIntakeFile(row) {
  return {
    id: row.id,
    name: row.original_name,
    mime: row.mime,
    kind: row.kind,
    size: row.size,
    sha256: row.sha256,
  };
}

/**
 * Writes the bytes and the index row. `existing` tells the caller the digest was
 * already on file, in which case the stored copy is returned and nothing is written.
 */
export async function storeIntakeFile(db, { userId, clientId, bytes, name, sniffed, intakeDir }) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const duplicate = rows(await db.from('intake_files')
    .select('*').eq('user_id', userId).eq('client_id', clientId).eq('sha256', sha256).limit(1));
  if (duplicate.length === 1) return { file: publicIntakeFile(duplicate[0]), existing: true };

  const id = randomUUID();
  const dir = join(intakeDir, clientId);
  mkdirSync(dir, { recursive: true });
  const storagePath = join(dir, `${id}.${sniffed.ext}`);
  const originalName = safeFileName(name, sniffed.ext);
  writeFileSync(storagePath, bytes, { mode: 0o600 });

  const row = {
    id,
    user_id: userId,
    client_id: clientId,
    original_name: originalName,
    mime: sniffed.mime,
    kind: sniffed.kind,
    size: bytes.length,
    sha256,
    path: storagePath,
    created_at: new Date().toISOString(),
  };
  const stored = rows(await db.from('intake_files')
    .insertIfAbsent(row, { onConflict: 'user_id,client_id,sha256' }).select('*'));
  if (stored.length !== 1) {
    // Another request stored the same digest first; the index decides the winner.
    try { unlinkSync(storagePath); } catch { /* already gone */ }
    const winner = rows(await db.from('intake_files')
      .select('*').eq('user_id', userId).eq('client_id', clientId).eq('sha256', sha256).limit(1));
    if (winner.length !== 1) throw new AppError('service_unavailable', 503);
    return { file: publicIntakeFile(winner[0]), existing: true };
  }
  return { file: publicIntakeFile(stored[0]), existing: false };
}

export async function findIntakeFile(db, userId, fileId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(fileId ?? ''))) return null;
  const found = rows(await db.from('intake_files')
    .select('*').eq('id', fileId).eq('user_id', userId).limit(1));
  return found.length === 1 ? found[0] : null;
}

export function readIntakeBytes(row, intakeDir) {
  // A row copied from a retired host records a path that no longer exists on this one.
  const candidates = [];
  const name = basename(String(row.path ?? ''));
  if (intakeDir && name) candidates.push(join(intakeDir, basename(String(row.client_id ?? '')), name));
  if (row.path) candidates.push(row.path);
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate);
    } catch { /* try the next location */ }
  }
  throw new AppError('file_missing', 404);
}
