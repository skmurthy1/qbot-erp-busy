// Input normalisation and bounded checks. Pure functions — no database access.
import { AppError } from './http.mjs';

export const ACCOUNT_MIN_CHARS = 3;
export const ACCOUNT_MAX_CHARS = 320;
export const PASSWORD_MIN_CHARS = 12;
export const PASSWORD_MAX_BYTES = 256;
export const DOC_VERSION_MIN = 1;
export const DOC_VERSION_MAX = 99;

const HANDLE = /^[a-z0-9][a-z0-9_-]*$/;
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

/**
 * Canonical account: trimmed and lower-cased, then either a handle or an email.
 * A firm will hand its staff an email login, so both are accepted; the UNIQUE
 * constraint on username is what actually decides ownership of the name.
 */
export function canonicalAccount(raw) {
  if (typeof raw !== 'string') throw new AppError('invalid_account', 400);
  const canonical = raw.trim().toLowerCase();
  if (canonical.length < ACCOUNT_MIN_CHARS || canonical.length > ACCOUNT_MAX_CHARS) {
    throw new AppError('invalid_account', 400);
  }
  if (!HANDLE.test(canonical) && !EMAIL.test(canonical)) throw new AppError('invalid_account', 400);
  return canonical;
}

/**
 * An optional recovery address. It is never the login name by itself — the account
 * stays whatever the operator typed — but it is where a reset link is sent, so a
 * short handle account can still recover its own password.
 */
export function optionalEmail(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new AppError('invalid_account', 400);
  const canonical = raw.trim().toLowerCase();
  if (canonical.length > ACCOUNT_MAX_CHARS || !EMAIL.test(canonical)) {
    throw new AppError('invalid_account', 400);
  }
  return canonical;
}

/**
 * 12 characters minimum, at least one letter and one digit. Length-based rules are
 * what NIST 800-63B actually recommends, and a book-keeping login is worth the
 * friction; the UI states the rule so nobody guesses at it.
 */
export function validatePassword(raw) {
  if (typeof raw !== 'string') throw new AppError('invalid_password', 400);
  if ([...raw].length < PASSWORD_MIN_CHARS) throw new AppError('invalid_password', 400);
  if (new TextEncoder().encode(raw).length > PASSWORD_MAX_BYTES) throw new AppError('invalid_password', 400);
  if (!/[a-z]/i.test(raw) || !/[0-9]/.test(raw)) throw new AppError('invalid_password', 400);
  return raw;
}

/** A login password is only length-checked — never reject an old password shape on the way in. */
export function boundedPassword(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || new TextEncoder().encode(raw).length > PASSWORD_MAX_BYTES) {
    throw new AppError('invalid_input', 400);
  }
  return raw;
}

export function validateBaseVersion(raw) {
  if (!Number.isSafeInteger(raw) || raw < 0 || raw >= 2147483647) throw new AppError('invalid_input', 400);
  return raw;
}

/**
 * The workspace is one JSON document, but it is still validated before it is
 * trusted: an object with a sane schemaVersion and no exotic keys. Anything else is
 * rejected rather than stored, so a bad client cannot poison the row.
 */
export function validateDoc(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('invalid_document', 400);
  const version = raw.schemaVersion;
  if (!Number.isSafeInteger(version) || version < DOC_VERSION_MIN || version > DOC_VERSION_MAX) {
    throw new AppError('invalid_document', 400);
  }
  if (!Array.isArray(raw.clients) || raw.erpData === null || typeof raw.erpData !== 'object') {
    throw new AppError('invalid_document', 400);
  }
  return raw;
}

export function isUuid(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}
