// Short-lived operator sessions (phase 1). A PIN unlock is a separate capability
// from the account session: it names the person, expires quickly, and is bound to
// one account session and one company. While PERMISSIONS_ENFORCE is off it grants
// nothing and blocks nothing; it exists so the shadow log can name an operator and
// so the future gate has a credential to check.
import { rows } from './http.mjs';
import { newSessionToken, sha256Hex } from './sessions.mjs';

export const OPERATOR_COOKIE = '__Host-app_op.session';
const MAX_COOKIE_HEADER = 8192;

export function operatorSessionCookie(token, maxAgeSeconds) {
  return `${OPERATOR_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearOperatorSessionCookie() {
  return `${OPERATOR_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function tokenFrom(request) {
  const header = request.headers.get('cookie') ?? '';
  if (!header) return null;
  // A malformed or oversized cookie is treated as "no operator here", never as a
  // request error: an old browser cookie must not be able to block a save.
  if (header.length > MAX_COOKIE_HEADER) return null;
  const values = [];
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const at = trimmed.indexOf('=');
    if (at < 1) continue;
    if (trimmed.slice(0, at).trim() === OPERATOR_COOKIE) values.push(trimmed.slice(at + 1));
  }
  if (values.length !== 1) return null;
  const token = values[0];
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return token;
}

export async function createOperatorSession(db, {
  accountDigest,
  accountExpiresAt,
  userId,
  clientId,
  operatorId,
  rightsVersion,
  now = Date.now(),
  ttlMs,
  idleMs,
}) {
  const token = newSessionToken();
  const digest = await sha256Hex(token);
  const issuedAt = new Date(now).toISOString();
  const absolute = now + (ttlMs ?? 12 * 60 * 60 * 1000);
  const accountEnd = Date.parse(accountExpiresAt);
  const expiresAt = new Date(
    Number.isFinite(accountEnd) ? Math.min(absolute, accountEnd) : absolute,
  ).toISOString();
  await db.from('operator_sessions').insertIfAbsent({
    token_digest: digest,
    account_session_digest: accountDigest,
    user_id: userId,
    client_id: clientId,
    operator_id: operatorId,
    rights_version: Number(rightsVersion ?? 1),
    issued_at: issuedAt,
    last_seen_at: issuedAt,
    fresh_at: issuedAt,
    expires_at: expiresAt,
    revoked_at: null,
  }, { onConflict: 'token_digest' });
  return { token, digest, issuedAt, expiresAt, idleMs };
}

/**
 * Validate the cookie against the row, the account session it was issued for, and
 * the idle window. A touch is written at most once a minute so a busy screen does
 * not turn every save into two extra statements.
 */
export async function validateOperatorSession(db, request, {
  accountDigest,
  now = Date.now(),
  idleMs = 15 * 60 * 1000,
} = {}) {
  const token = tokenFrom(request);
  if (!token) return { state: 'missing', session: null };
  const digest = await sha256Hex(token);
  const found = rows(await db.from('operator_sessions').select('*').eq('token_digest', digest).limit(1));
  if (found.length !== 1) return { state: 'invalid', session: null };
  const row = found[0];
  if (row.revoked_at != null) return { state: 'invalid', session: null };
  if (accountDigest && row.account_session_digest !== accountDigest) {
    return { state: 'invalid', session: null };
  }
  const expiresAt = Date.parse(row.expires_at);
  const lastSeen = Date.parse(row.last_seen_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return { state: 'expired', session: null };
  if (!Number.isFinite(lastSeen) || now - lastSeen > idleMs) return { state: 'expired', session: null };
  if (now - lastSeen > 60_000) {
    try {
      await db.from('operator_sessions').update({ last_seen_at: new Date(now).toISOString() })
        .eq('token_digest', digest);
    } catch {
      // a read-only replica can still validate; the touch is an optimisation
    }
  }
  return {
    state: 'valid',
    session: {
      digest,
      userId: row.user_id,
      clientId: row.client_id,
      operatorId: row.operator_id,
      rightsVersion: Number(row.rights_version),
      issuedAt: row.issued_at,
      freshAt: row.fresh_at,
      expiresAt: row.expires_at,
      idleMs,
    },
  };
}

export async function revokeOperatorSession(db, digest, now = Date.now()) {
  if (!digest) return false;
  const revoked = rows(await db.from('operator_sessions')
    .update({ revoked_at: new Date(now).toISOString() })
    .eq('token_digest', digest).select('token_digest'));
  return revoked.length === 1;
}

export async function revokeOperatorSessionForRequest(db, request, now = Date.now()) {
  const token = tokenFrom(request);
  if (!token) return false;
  return revokeOperatorSession(db, await sha256Hex(token), now);
}

export async function revokeOperatorSessionsForAccount(db, accountDigest, now = Date.now()) {
  if (!accountDigest) return 0;
  const rowsFound = await db.from('operator_sessions').update({
    revoked_at: new Date(now).toISOString(),
  }).eq('account_session_digest', accountDigest).select('token_digest');
  return Array.isArray(rowsFound) ? rowsFound.length : 0;
}

export async function revokeOperatorSessionsForUser(db, userId, now = Date.now()) {
  const rowsFound = await db.from('operator_sessions').update({
    revoked_at: new Date(now).toISOString(),
  }).eq('user_id', userId).select('token_digest');
  return Array.isArray(rowsFound) ? rowsFound.length : 0;
}
