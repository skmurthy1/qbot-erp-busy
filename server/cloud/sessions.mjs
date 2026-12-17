// Sessions: a 32-byte random opaque token travels in a __Host- cookie; the
// database only ever holds its SHA-256 digest, the user id, and the issue/expiry/
// revoke times. The plain token is never stored or logged.
import { AppError, rows } from './http.mjs';

export const SESSION_COOKIE = '__Host-app_auth.session';
// A session is valid for twelve hours from issue. Password reset revokes every
// session for the account and issues exactly one replacement token.
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
// Accounts listed in NEXORA_LONG_SESSION_ACCOUNTS (comma-separated, case-insensitive)
// sign in for NEXORA_LONG_SESSION_DAYS days instead. Browsers cap persistent cookies
// at 400 days, so the value is clamped below that ceiling.
const LONG_SESSION_MAX_DAYS = 397;
const LONG_SESSION_DAYS = Math.min(
  LONG_SESSION_MAX_DAYS,
  Math.max(1, Number.parseInt(process.env.NEXORA_LONG_SESSION_DAYS ?? '', 10) || LONG_SESSION_MAX_DAYS),
);
const LONG_SESSION_TTL_MS = LONG_SESSION_DAYS * 24 * 60 * 60 * 1000;
const LONG_SESSION_ACCOUNTS = new Set(
  String(process.env.NEXORA_LONG_SESSION_ACCOUNTS ?? '')
    .split(',')
    .map((account) => account.trim().toLowerCase())
    .filter(Boolean),
);

export function sessionTtlMs(account) {
  return LONG_SESSION_ACCOUNTS.has(String(account ?? '').toLowerCase())
    ? LONG_SESSION_TTL_MS
    : SESSION_TTL_MS;
}
const TOKEN_BYTES = 32;
const MAX_COOKIE_HEADER = 8192;

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function newSessionToken() {
  const bytes = new Uint8Array(TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function sessionCookie(token, maxAgeSeconds) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

// Only this application's own cookie is read. A duplicate or an oversized header
// is a hard rejection — nothing is guessed and there is no fallback identity.
function sessionTokenFrom(request) {
  const header = request.headers.get('cookie') ?? '';
  if (!header) return null;
  if (header.length > MAX_COOKIE_HEADER) throw new AppError('invalid_credentials', 400);
  const values = [];
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const at = trimmed.indexOf('=');
    if (at < 1) continue;
    if (trimmed.slice(0, at).trim() === SESSION_COOKIE) values.push(trimmed.slice(at + 1));
  }
  if (values.length === 0) return null;
  if (values.length > 1) throw new AppError('invalid_credentials', 400);
  const token = values[0];
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new AppError('invalid_credentials', 400);
  return token;
}

export async function createSession(db, userId, now = Date.now(), ttlMs = SESSION_TTL_MS) {
  const token = newSessionToken();
  const digest = await sha256Hex(token);
  const expiresAt = new Date(now + ttlMs).toISOString();
  const created = rows(await db.from('sessions').insertIfAbsent({
    token_digest: digest, user_id: userId, created_at: new Date(now).toISOString(), expires_at: expiresAt,
  }, { onConflict: 'token_digest' }).select('token_digest'));
  // A 32-byte collision is not a realistic event; if it ever happened we refuse to
  // overwrite the existing session rather than silently hijacking it.
  if (created.length !== 1) throw new AppError('session_unavailable', 503);
  return { token, digest, expiresAt };
}

// Re-checked on every request: cookie present -> digest lookup -> not revoked and
// not expired. states: missing | invalid | valid.
export async function validateSession(db, request, now = Date.now()) {
  const token = sessionTokenFrom(request);
  if (!token) return { state: 'missing', session: null };
  const digest = await sha256Hex(token);
  const found = rows(await db.from('sessions')
    .select('token_digest,user_id,expires_at,revoked_at').eq('token_digest', digest).limit(1));
  if (found.length !== 1) return { state: 'invalid', session: null };
  const row = found[0];
  if (row.token_digest !== digest || typeof row.user_id !== 'string') return { state: 'invalid', session: null };
  if (row.revoked_at != null) return { state: 'invalid', session: null };
  const expiresAt = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return { state: 'invalid', session: null };
  return { state: 'valid', session: { digest, userId: row.user_id, expiresAt } };
}

// The database session is revoked before the caller clears the cookie. Revoking
// twice is idempotent (the same timestamped value is written again), and the
// predicate is the primary key, so no NULL comparison is relied on.
export async function revokeSession(db, digest, now = Date.now()) {
  const revoked = rows(await db.from('sessions')
    .update({ revoked_at: new Date(now).toISOString() }).eq('token_digest', digest).select('token_digest'));
  return revoked.length === 1;
}
