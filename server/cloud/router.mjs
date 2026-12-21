// Application routes: accounts, sessions, the verified email address, and the
// per-account workspace document. Identity always comes from this app's own session
// table. ctx is only used to read the request and the resolved client address —
// ctx.user, platform identity, Host headers and browser-supplied owner ids are never
// consulted.
import {
  AppError, applicationPath, clientIp, errorJson, json, readJson, requireTrustedOrigin, rows,
  PUBLIC_ORIGIN, WORKSPACE_LIMIT_BYTES,
} from './http.mjs';
import { boundedPassword, canonicalAccount, optionalEmail, validateBaseVersion, validateDoc, validatePassword } from './validate.mjs';
import { hashPassword, verifyPassword, verifyPasswordAgainstDummy } from './passwords.mjs';
import {
  SESSION_TTL_MS, clearSessionCookie, createSession, newSessionToken, revokeSession, sessionCookie, sessionTtlMs,
  sha256Hex, validateSession,
} from './sessions.mjs';
import { loadWorkspace, saveWorkspace } from './workspace.mjs';
import { consume } from './limiter.mjs';
import { sweep } from './retention.mjs';
import { classifyChange, changedOutsideClient, hashPin, legacyPinDigest, requiredPermissions, rightsFor } from './permissions.mjs';
import {
  findCredential, syncOperatorCredentials, validateOperatorInput, verifyOperatorPin,
} from './operator-store.mjs';
import {
  clearOperatorSessionCookie, createOperatorSession, operatorSessionCookie,
  revokeOperatorSessionForRequest, revokeOperatorSessionsForAccount,
  revokeOperatorSessionsForUser, validateOperatorSession,
} from './operator-sessions.mjs';
import { intakeDownloadRoute, intakeUploadRoute } from '../intake/routes.mjs';
import { adminTicketsRoute } from './support-tickets.mjs';
import { razorpayConfigured, razorpayOrderRoute, razorpayVerifyRoute } from './razorpay.mjs';

const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
const USER_COLUMNS = 'id,username,email,password_salt,password_hash,password_iterations,email_verified_at,created_at';

/** Accounts moved to cloudbills.in; people still type the address they have used for years. */
const RETIRED_LOGIN_DOMAINS = { 'nexorasoftwares.space': 'cloudbills.in' };

async function accountIsKnown(db, account) {
  if (rows(await db.from('users').select('username').eq('username', account).limit(1)).length > 0) return true;
  return account.includes('@')
    && rows(await db.from('users').select('username').eq('email', account).limit(1)).length > 0;
}

/**
 * The account to authenticate against. The retired domain is rewritten only when
 * nothing is known under the name as typed, so an account that genuinely lives on the
 * old domain keeps signing into itself and a recovery mailbox there stays reachable.
 * An unknown name resolves to its current-domain spelling, which puts both spellings in
 * the same limiter bucket instead of buying a second budget.
 */
async function canonicalLogin(db, typed) {
  const at = typed.lastIndexOf('@');
  if (at < 0) return typed;
  const current = RETIRED_LOGIN_DOMAINS[typed.slice(at + 1)];
  if (!current) return typed;
  if (await accountIsKnown(db, typed)) return typed;
  return `${typed.slice(0, at)}@${current}`;
}

class SessionRequired extends Error {
  constructor(state) {
    super('login_required');
    this.state = state;
  }
}

const retryAfter = (result) => ({ 'retry-after': String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))) });
const iso = (ms) => new Date(ms).toISOString();

// A stale cookie is cleared on the way out so the browser stops presenting a dead
// credential on every request.
function unauthorized(state) {
  return state === 'invalid'
    ? errorJson('login_required', 401, { 'set-cookie': clearSessionCookie() })
    : errorJson('login_required', 401);
}

async function requireSession(db, request) {
  const result = await validateSession(db, request);
  if (result.state !== 'valid') throw new SessionRequired(result.state);
  return result.session;
}

const asText = (value, max = 200) => String(value ?? '').slice(0, max);

async function loadDocOrThrow(db, userId) {
  const workspace = await loadWorkspace(db, userId);
  if (!workspace) throw new AppError('no_workspace', 404);
  return workspace;
}

function changedClientIds(previousDoc, nextDoc) {
  const ids = new Set([
    ...Object.keys(previousDoc?.erpData ?? {}),
    ...Object.keys(nextDoc?.erpData ?? {}),
  ]);
  return [...ids];
}

/**
 * Classify a save and record the shadow decision. Never throws into the request:
 * while enforcement is off, a classifier fault must leave the save untouched.
 */
async function evaluateWrite(db, request, session, doc, flags, previousDoc = null) {
  const previous = previousDoc ?? await loadWorkspace(db, session.userId);
  if (!previous) {
    return {
      entries: [], required: [], missing: [], wouldDeny: false, checked: { state: 'missing' },
      stale: false, scopeOutside: false, operator: null, previous, clientId: null, enforced: false,
    };
  }
  const entries = [];
  const changed = [];
  for (const clientId of changedClientIds(previous.doc, doc)) {
    const found = classifyChange(previous.doc, doc, clientId);
    if (found.length) {
      changed.push(clientId);
      entries.push(...found);
    }
  }
  const required = requiredPermissions(entries);
  const checked = await validateOperatorSession(db, request, {
    accountDigest: session.digest,
    idleMs: flags.operatorIdleMs,
  });
  const operator = checked.state === 'valid'
    ? await findCredential(db, session.userId, checked.session.clientId, checked.session.operatorId)
    : null;
  const stale = checked.state === 'valid'
    && (!operator || !operator.active || Number(operator.rights_version) !== Number(checked.session.rightsVersion));
  const missing = checked.state === 'valid' && operator && !stale
    ? required.filter((permission) => !rightsForCredential(operator).has(permission))
    : (checked.state === 'valid' ? required : []);
  const scopeOutside = checked.state === 'valid'
    ? changed.some((id) => id !== checked.session.clientId) || changedOutsideClient(previous.doc, doc, checked.session.clientId)
    : false;
  const wouldDeny = checked.state !== 'valid'
    ? required.length > 0
    : (stale || scopeOutside || missing.length > 0);
  const clientId = checked.state === 'valid' ? checked.session.clientId : (changed.length === 1 ? changed[0] : null);
  const enforced = await enforcedForClient(db, session.userId, clientId, flags);
  const decision = {
    at: new Date().toISOString(),
    user: session.userId,
    client: clientId,
    operator: checked.state === 'valid' ? checked.session.operatorId : null,
    action: asText([...new Set(entries.map((row) => row.action))].join(','), 120),
    required,
    missing,
    wouldDeny,
    enforced,
  };
  if (flags.shadow || flags.enforce) console.log(`[permissions] ${JSON.stringify(decision)}`);
  // PERMISSIONS_SHADOW=0 stops the evidence trail without touching enforcement.
  if (flags.shadow) {
    try {
      await db.from('permission_decisions').insertIfAbsent({
        id: crypto.randomUUID(),
        user_id: session.userId,
        client_id: clientId,
        operator_id: checked.state === 'valid' ? checked.session.operatorId : null,
        operator_name: null,
        action: decision.action || 'none',
        entity: entries.length === 1 ? `${entries[0].entity}:${entries[0].entityId ?? ''}` : `${entries.length} changes`,
        required_json: JSON.stringify(required),
        missing_json: JSON.stringify(missing),
        would_deny: wouldDeny ? 1 : 0,
        enforcement: enforced ? 1 : 0,
        at: decision.at,
      }, { onConflict: 'id' });
    } catch {
      // The log is evidence, never a precondition for saving.
    }
  }
  return {
    entries, required, missing, wouldDeny, checked, stale, scopeOutside, operator, previous,
    clientId, enforced,
  };
}

function rightsForCredential(row) {
  let allow = [];
  let deny = [];
  try { allow = JSON.parse(row.allow_json ?? '[]'); } catch { allow = []; }
  try { deny = JSON.parse(row.deny_json ?? '[]'); } catch { deny = []; }
  return rightsFor({ role: row.role, allow, deny });
}

/**
 * A company-level opt-out is the break-glass: `client_security.enforce_operators=0`
 * turns the global flag back off for that one company without a restart. No row
 * means the deployment flag decides.
 */
async function enforcedForClient(db, userId, clientId, flags) {
  if (!flags.enforce) return false;
  if (!clientId) return true;
  try {
    const found = rows(await db.from('client_security')
      .select('enforce_operators').eq('user_id', userId).eq('client_id', clientId).limit(1));
    if (found.length === 1) return Boolean(found[0].enforce_operators);
  } catch {
    // A missing table on an old database cannot silently disable the gate.
  }
  return true;
}

// The session row carries a digest, a user id and times only, so the profile is a
// separate read.
async function loadUser(db, userId) {
  const found = rows(await db.from('users').select('id,username').eq('id', userId).limit(1));
  if (found.length !== 1 || typeof found[0]?.username !== 'string') throw new SessionRequired('invalid');
  return { id: found[0].id, account: found[0].username };
}

// Registration, reset and verification all answer from the host the browser came
// from; requireTrustedOrigin has already vetted that origin.
function requestOrigin(request, origins) {
  return request.headers.get('origin') || (Array.isArray(origins) ? origins[0] : origins);
}

// Mail is deliberately fired without awaiting: a slow or broken SMTP server must
// not become a timing oracle that tells an attacker whether an account exists.
function deliver(sendMail, message) {
  try {
    void Promise.resolve(sendMail(message)).catch((error) => {
      console.error(`[mail] ${message?.kind ?? 'message'} not sent:`, error?.message ?? error);
    });
  } catch (error) {
    console.error(`[mail] ${message?.kind ?? 'message'} not sent:`, error?.message ?? error);
  }
}

function verificationAddress(user) {
  if (typeof user?.email === 'string' && user.email.includes('@')) return user.email;
  if (typeof user?.username === 'string' && user.username.includes('@')) return user.username;
  return null;
}

/**
 * Registration never reports whether the name was free. A new account is created and
 * gets a verification mail when an address is known; an existing account is left
 * untouched but still pays the same PBKDF2 cost, so the reply (202, same body, no
 * session cookie) carries no signal either way.
 */
async function register(db, request, ip, { sendMail, mailReady, origins, requireEmailVerification }) {
  const body = await readJson(request);
  const account = canonicalAccount(body?.account ?? body?.username);
  const password = validatePassword(body?.password);
  const email = optionalEmail(body?.email);

  const ipLimit = await consume(db, 'registerIp', ip);
  if (!ipLimit.allowed) return errorJson('rate_limited', 429, retryAfter(ipLimit));
  const limit = await consume(db, 'register', account);
  if (!limit.allowed) return errorJson('rate_limited', 429, retryAfter(limit));

  const address = email ?? (account.includes('@') ? account : null);
  if (requireEmailVerification && !address) throw new AppError('email_required', 400);

  const reply = () => json({ ok: true, verificationRequired: Boolean(requireEmailVerification) }, 202);

  const existing = rows(await db.from('users').select('id').eq('username', account).limit(1));
  if (existing.length > 0) {
    await verifyPasswordAgainstDummy(password);
    return reply();
  }

  const derived = await hashPassword(password);
  const id = crypto.randomUUID();
  // Uniqueness is decided by the database, so two concurrent sign-ups for the same
  // account can only have one winner; both callers get the same non-committal answer.
  const created = rows(await db.from('users').insertIfAbsent({
    id,
    username: account,
    email,
    password_salt: derived.salt,
    password_hash: derived.hash,
    password_iterations: derived.iterations,
    created_at: iso(Date.now()),
    email_verified_at: null,
  }, { onConflict: 'username' }).select('id'));

  if (created.length !== 1) {
    await verifyPasswordAgainstDummy(password);
    return reply();
  }

  if (address && mailReady()) {
    try {
      const token = await createVerificationToken(db, id, address);
      if (token) {
        deliver(sendMail, {
          kind: 'verify',
          to: address,
          account,
          link: `${requestOrigin(request, origins)}/?verify=${token}`,
          expiresMinutes: Math.round(VERIFY_TTL_MS / 60000),
        });
      }
    } catch (error) {
      // The account exists; a mail failure must not change the answer or block signup.
      console.error('[verify] token not stored:', error?.message ?? error);
    }
  }

  return reply();
}

async function login(db, request, ip, { requireEmailVerification }) {
  const body = await readJson(request);
  const account = await canonicalLogin(db, canonicalAccount(body?.account ?? body?.username));

  // Both windows are consumed before touching the user table: unknown accounts are
  // counted too, so failed attempts cannot be used to probe which accounts exist.
  const ipLimit = await consume(db, 'loginIp', ip);
  if (!ipLimit.allowed) return errorJson('rate_limited', 429, retryAfter(ipLimit));
  const limit = await consume(db, 'login', account);
  if (!limit.allowed) return errorJson('rate_limited', 429, retryAfter(limit));

  const password = boundedPassword(body?.password);
  const found = rows(await db.from('users').select(USER_COLUMNS).eq('username', account).limit(1));

  if (found.length !== 1) {
    await verifyPasswordAgainstDummy(password);
    return errorJson('invalid_credentials', 401);
  }

  const user = found[0];
  const ok = await verifyPassword(password, {
    salt: user.password_salt, hash: user.password_hash, iterations: user.password_iterations,
  });
  if (!ok) return errorJson('invalid_credentials', 401);

  // Only revealed after a correct password, so it is not an enumeration signal.
  if (requireEmailVerification && user.email_verified_at == null) {
    return errorJson('email_unverified', 403);
  }

  const ttlMs = sessionTtlMs(user.username);
  const { token } = await createSession(db, user.id, Date.now(), ttlMs);
  // Sign-in is one of the two moments this app has a spare round trip, so it is also
  // where expired rows get cleaned up. sweep() is throttled and never throws.
  await sweep(db);
  return json({ user: { id: user.id, account: user.username } }, 200, { 'set-cookie': sessionCookie(token, Math.floor(ttlMs / 1000)) });
}

async function logout(db, request) {
  const result = await validateSession(db, request);
  if (result.state === 'valid' && result.session) {
    try {
      await revokeSession(db, result.session.digest);
      await revokeOperatorSessionsForAccount(db, result.session.digest);
    } catch {
      // Revocation unconfirmed: keep the cookie so the user can sign out again while
      // the session is still live. No replay, no false success.
      return errorJson('logout_unconfirmed', 503);
    }
  }
  return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
}

// A reset link carries a single-use token; only its digest is stored, exactly like a
// session. The link is valid for one hour and is invalidated by use.
export const RESET_TTL_MS = 60 * 60 * 1000;
export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

function validToken(raw) {
  return typeof raw === 'string' && TOKEN_SHAPE.test(raw) ? raw : null;
}

/**
 * "I forgot my password". With mail configured the answer is identical whether or
 * not the account exists; without mail the whole endpoint answers 503 for everyone,
 * so the missing transport is not an account oracle either.
 */
async function forgotPassword(db, request, ip, { sendMail, mailReady, origins }) {
  const body = await readJson(request);
  const account = await canonicalLogin(db, canonicalAccount(body?.account ?? body?.username));
  const ipLimit = await consume(db, 'resetIp', ip);
  if (!ipLimit.allowed) return errorJson('rate_limited', 429, retryAfter(ipLimit));
  const limit = await consume(db, 'reset', account);
  if (!limit.allowed) return errorJson('rate_limited', 429, retryAfter(limit));

  if (!mailReady()) {
    console.error('[reset] mail not sent: smtp_not_configured');
    return errorJson('mail_unavailable', 503);
  }

  try {
    const byName = rows(await db.from('users').select('id,username,email').eq('username', account).limit(1));
    const byEmail = byName.length === 0 && account.includes('@')
      ? rows(await db.from('users').select('id,username,email').eq('email', account).limit(1))
      : [];
    const user = byName[0] ?? byEmail[0];

    if (user && typeof user.id === 'string') {
      const token = newSessionToken();
      const digest = await sha256Hex(token);
      const now = Date.now();
      const stored = rows(await db.from('password_resets').insertIfAbsent({
        token_digest: digest,
        user_id: user.id,
        created_at: iso(now),
        expires_at: iso(now + RESET_TTL_MS),
        used_at: null,
      }, { onConflict: 'token_digest' }).select('token_digest'));

      const address = verificationAddress(user);
      if (stored.length === 1 && address) {
        // Link back to the host the request came from, so the mail works on whichever
        // trusted address the person is using; requireTrustedOrigin already vetted it.
        deliver(sendMail, {
          kind: 'reset',
          to: address,
          account: user.username,
          link: `${requestOrigin(request, origins)}/?reset=${token}`,
          expiresMinutes: Math.round(RESET_TTL_MS / 60000),
        });
      }
    }
  } catch (error) {
    console.error('[reset] request not completed:', error?.message ?? error);
  }

  return json({ ok: true });
}

async function createVerificationToken(db, userId, address, now = Date.now()) {
  // One live link per account: replacing it makes a forwarded older link useless.
  await db.from('email_verifications').delete().eq('user_id', userId).is('used_at', null);
  const token = newSessionToken();
  const digest = await sha256Hex(token);
  const stored = rows(await db.from('email_verifications').insertIfAbsent({
    token_digest: digest,
    user_id: userId,
    email: address,
    created_at: iso(now),
    expires_at: iso(now + VERIFY_TTL_MS),
    used_at: null,
  }, { onConflict: 'token_digest' }).select('token_digest'));
  return stored.length === 1 ? token : null;
}

async function verifyEmail(db, request) {
  const body = await readJson(request);
  const token = validToken(body?.token);
  if (!token) throw new AppError('invalid_token', 400);

  const digest = await sha256Hex(token);
  const found = rows(await db.from('email_verifications')
    .select('token_digest,user_id,expires_at,used_at').eq('token_digest', digest).limit(1));
  const row = found[0];
  if (!row || typeof row.user_id !== 'string' || row.used_at != null) throw new AppError('invalid_token', 400);

  const expiresAt = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await db.from('email_verifications').delete().eq('token_digest', digest);
    throw new AppError('invalid_token', 400);
  }

  const now = iso(Date.now());
  // Atomic single-use claim: only one concurrent verifier can flip used_at from NULL.
  const consumed = rows(await db.from('email_verifications')
    .update({ used_at: now }).eq('token_digest', digest).is('used_at', null).select('token_digest'));
  if (consumed.length !== 1) throw new AppError('invalid_token', 400);

  const updated = rows(await db.from('users')
    .update({ email_verified_at: now }).eq('id', row.user_id).select('id'));
  if (updated.length !== 1) throw new AppError('service_unavailable', 503);

  return json({ ok: true });
}

/** "Send the verification link again". Same answer whether or not the account exists. */
async function resendVerification(db, request, ip, { sendMail, mailReady, origins }) {
  const body = await readJson(request);
  const account = await canonicalLogin(db, canonicalAccount(body?.account ?? body?.username));
  const ipLimit = await consume(db, 'verifyIp', ip);
  if (!ipLimit.allowed) return errorJson('rate_limited', 429, retryAfter(ipLimit));
  const limit = await consume(db, 'verify', account);
  if (!limit.allowed) return errorJson('rate_limited', 429, retryAfter(limit));

  if (!mailReady()) {
    console.error('[verify] mail not sent: smtp_not_configured');
    return errorJson('mail_unavailable', 503);
  }

  try {
    const byName = rows(await db.from('users')
      .select('id,username,email,email_verified_at').eq('username', account).limit(1));
    const byEmail = byName.length === 0 && account.includes('@')
      ? rows(await db.from('users').select('id,username,email,email_verified_at').eq('email', account).limit(1))
      : [];
    const user = byName[0] ?? byEmail[0];

    if (user && typeof user.id === 'string' && user.email_verified_at == null) {
      const address = verificationAddress(user);
      if (address) {
        const token = await createVerificationToken(db, user.id, address);
        if (token) {
          deliver(sendMail, {
            kind: 'verify',
            to: address,
            account: user.username,
            link: `${requestOrigin(request, origins)}/?verify=${token}`,
            expiresMinutes: Math.round(VERIFY_TTL_MS / 60000),
          });
        }
      }
    }
  } catch (error) {
    console.error('[verify] resend not completed:', error?.message ?? error);
  }

  return json({ ok: true });
}

/**
 * "Set a new password". The token is spent with an atomic NULL -> used_at update, so
 * two concurrent submissions cannot both succeed. Every existing session is revoked
 * and exactly one fresh session is issued for the browser that completed the reset.
 */
async function resetPassword(db, request) {
  const body = await readJson(request);
  const token = validToken(body?.token);
  if (!token) throw new AppError('invalid_token', 400);
  const password = validatePassword(body?.password);

  const digest = await sha256Hex(token);
  const found = rows(await db.from('password_resets')
    .select('token_digest,user_id,expires_at,used_at').eq('token_digest', digest).limit(1));
  const row = found[0];
  if (!row || typeof row.user_id !== 'string' || row.used_at != null) throw new AppError('invalid_token', 400);

  const expiresAt = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await db.from('password_resets').delete().eq('token_digest', digest);
    throw new AppError('invalid_token', 400);
  }

  // Hash before claiming: a rejected password must not burn the link. The claim is
  // then a conditional UPDATE, and only the request that changes one row may proceed.
  const derived = await hashPassword(password);
  const now = iso(Date.now());
  const consumed = rows(await db.from('password_resets')
    .update({ used_at: now }).eq('token_digest', digest).is('used_at', null).select('token_digest'));
  if (consumed.length !== 1) throw new AppError('invalid_token', 400);

  const updated = rows(await db.from('users').update({
    password_salt: derived.salt,
    password_hash: derived.hash,
    password_iterations: derived.iterations,
    // Following the mailed link proves control of the address.
    email_verified_at: now,
  }).eq('id', row.user_id).select('id,username'));
  if (updated.length !== 1) throw new AppError('service_unavailable', 503);
  const user = updated[0];

  // The old password stops working everywhere, and every link (spent or not) is gone.
  await db.from('sessions').delete().eq('user_id', row.user_id);
  try {
    await revokeOperatorSessionsForUser(db, row.user_id);
  } catch {
    // The account digest binding already strands every operator cookie; this is cleanup.
  }
  await db.from('password_resets').delete().eq('user_id', row.user_id);

  const ttlMs = sessionTtlMs(user.username);
  const { token: sessionToken } = await createSession(db, user.id, Date.now(), ttlMs);
  return json({ ok: true, user: { id: user.id, account: user.username } }, 200,
    { 'set-cookie': sessionCookie(sessionToken, Math.floor(ttlMs / 1000)) });
}


const OPERATOR_ROLES = new Set(['owner', 'manager', 'accountant', 'data_entry', 'cashier', 'auditor']);

function publicRoster(doc, clientId) {
  const list = Array.isArray(doc?.erpData?.[clientId]?.operators) ? doc.erpData[clientId].operators : [];
  return list.map((row) => ({
    id: row.id,
    name: row.name,
    loginId: row.loginId,
    role: row.role,
    active: row.active !== false,
    allow: Array.isArray(row.allow) ? row.allow : [],
    deny: Array.isArray(row.deny) ? row.deny : [],
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt ?? null,
  }));
}

function activeOwners(doc, clientId) {
  return (Array.isArray(doc?.erpData?.[clientId]?.operators) ? doc.erpData[clientId].operators : [])
    .filter((row) => row.active !== false && row.role === 'owner');
}

async function operatorNameFromDoc(db, userId, clientId, operatorId) {
  try {
    const workspace = await loadWorkspace(db, userId);
    const list = workspace?.doc?.erpData?.[clientId]?.operators;
    return Array.isArray(list) ? (list.find((row) => row.id === operatorId)?.name ?? null) : null;
  } catch {
    return null;
  }
}

async function operatorSessionRoute(db, request, session, flags, ip = 'unknown') {
  if (request.method === 'POST') {
    const body = await readJson(request);
    const clientId = asText(body?.clientId, 120);
    const loginId = asText(body?.loginId, 120).trim().toLowerCase();
    const pin = typeof body?.pin === 'string' ? body.pin : '';
    if (!clientId || !loginId || !pin) throw new AppError('invalid_operator_credentials', 401);
    const ipLimit = await consume(db, 'operatorUnlockIp', ip);
    if (!ipLimit.allowed) return errorJson('rate_limited', 429, retryAfter(ipLimit));
    const limit = await consume(db, 'operatorUnlock', `${session.userId}:${clientId}:${loginId}`);
    if (!limit.allowed) return errorJson('rate_limited', 429, retryAfter(limit));
    const workspace = await loadDocOrThrow(db, session.userId);
    if (!workspace.doc?.erpData?.[clientId]) throw new AppError('invalid_operator_credentials', 401);
    // A roster edited a moment ago may not have reached the table yet; syncing here
    // keeps unlock working immediately after "Add operator" without a second API.
    await syncOperatorCredentials(db, session.userId, workspace.doc);
    const credential = await verifyOperatorPin(db, {
      userId: session.userId, clientId, loginId, pin,
    });
    if (!credential) throw new AppError('invalid_operator_credentials', 401);
    const created = await createOperatorSession(db, {
      accountDigest: session.digest,
      accountExpiresAt: session.expiresAt,
      userId: session.userId,
      clientId,
      operatorId: credential.operator_id,
      rightsVersion: credential.rights_version,
      idleMs: flags.operatorIdleMs,
    });
    const rights = rightsForCredential(credential);
    return json({
      operator: {
        id: credential.operator_id,
        loginId: credential.login_id,
        name: await operatorNameFromDoc(db, session.userId, clientId, credential.operator_id),
        role: credential.role,
        rights: [...rights],
      },
      pinChangeRequired: Boolean(credential.pinDefault),
      expiresAt: created.expiresAt,
      idleMinutes: Math.round(flags.operatorIdleMs / 60000),
      enforcement: Boolean(flags.enforce),
    }, 200, { 'set-cookie': operatorSessionCookie(created.token, Math.round(SESSION_TTL_MS / 1000)) });
  }

  if (request.method === 'GET') {
    const checked = await validateOperatorSession(db, request, {
      accountDigest: session.digest,
      idleMs: flags.operatorIdleMs,
    });
    if (checked.state !== 'valid') {
      return json({
        operator: null,
        state: checked.state,
        enforcement: Boolean(flags.enforce),
        shadow: Boolean(flags.shadow),
      }, 200, checked.state === 'missing' ? {} : { 'set-cookie': clearOperatorSessionCookie() });
    }
    const credential = await findCredential(db, session.userId, checked.session.clientId, checked.session.operatorId);
    return json({
      operator: credential ? {
        id: credential.operator_id,
        loginId: credential.login_id,
        name: await operatorNameFromDoc(db, session.userId, checked.session.clientId, credential.operator_id),
        role: credential.role,
        rights: [...rightsForCredential(credential)],
      } : null,
      state: checked.state,
      expiresAt: checked.session.expiresAt,
      idleMinutes: Math.round(flags.operatorIdleMs / 60000),
      enforcement: Boolean(flags.enforce),
      shadow: Boolean(flags.shadow),
    });
  }

  if (request.method === 'DELETE') {
    await revokeOperatorSessionForRequest(db, request);
    return json({ ok: true }, 200, { 'set-cookie': clearOperatorSessionCookie() });
  }

  throw new AppError('method_not_allowed', 405);
}

async function operatorRosterRoute(db, request, session, flags) {
  const url = new URL(request.url);
  const queryClient = asText(url.searchParams.get('clientId'), 120);

  if (request.method === 'GET') {
    if (!queryClient) throw new AppError('invalid_client', 400);
    const workspace = await loadDocOrThrow(db, session.userId);
    if (!workspace.doc?.erpData?.[queryClient]) throw new AppError('invalid_client', 404);
    await syncOperatorCredentials(db, session.userId, workspace.doc);
    return json({ clientId: queryClient, operators: publicRoster(workspace.doc, queryClient), version: workspace.version });
  }

  if (request.method !== 'POST') throw new AppError('method_not_allowed', 405);
  const body = await readJson(request);
  const clientId = queryClient || asText(body?.clientId, 120);
  if (!clientId) throw new AppError('invalid_client', 400);
  const workspace = await loadDocOrThrow(db, session.userId);
  const dataset = workspace.doc?.erpData?.[clientId];
  if (!dataset || typeof dataset !== 'object') throw new AppError('invalid_client', 404);
  const roster = Array.isArray(dataset.operators) ? dataset.operators : [];
  const checked = await validateOperatorSession(db, request, {
    accountDigest: session.digest,
    idleMs: flags.operatorIdleMs,
  });

  // Enforcement (never on by default) makes roster mutations a `security.manage`
  // action. While it is off the existing Security screen keeps working unchanged.
  if (await enforcedForClient(db, session.userId, clientId, flags)) {
    if (checked.state !== 'valid') throw new AppError('operator_required', 401);
    if (checked.session.clientId !== clientId) throw new AppError('operator_scope_mismatch', 403);
    const credential = await findCredential(db, session.userId, clientId, checked.session.operatorId);
    if (!credential || !credential.active
      || Number(credential.rights_version) !== Number(checked.session.rightsVersion)
      || !rightsForCredential(credential).has('security.manage')) {
      throw new AppError('permission_denied', 403, { permission: 'security.manage' });
    }
  }

  const pathname = new URL(request.url).pathname;
  if (pathname.endsWith('/delete')) {
    const operatorId = asText(body?.operatorId, 120);
    const target = roster.find((row) => row.id === operatorId);
    if (!target) throw new AppError('invalid_operator', 404);
    if (checked.state === 'valid' && checked.session.operatorId === operatorId) {
      throw new AppError('self_escalation_forbidden', 403);
    }
    const owners = activeOwners(workspace.doc, clientId);
    if (target.active !== false && target.role === 'owner' && owners.length <= 1) {
      throw new AppError('last_owner_required', 409);
    }
    dataset.operators = roster.filter((row) => row.id !== operatorId);
    const saved = await saveWorkspace(db, session.userId, workspace.version, workspace.doc);
    try {
      await db.from('operator_credentials').delete()
        .eq('user_id', session.userId).eq('client_id', clientId).eq('operator_id', operatorId);
      await db.from('operator_sessions').update({ revoked_at: new Date().toISOString() })
        .eq('user_id', session.userId).eq('client_id', clientId).eq('operator_id', operatorId);
    } catch {
      // best-effort cleanup; the next sync removes an orphan credential
    }
    return json({ ok: true, version: saved.version, updatedAt: saved.updatedAt, operators: publicRoster(workspace.doc, clientId) });
  }

  const editing = pathname.endsWith('/update');
  const input = validateOperatorInput(body?.operator, { requirePin: !editing });
  const existing = editing ? roster.find((row) => row.id === body?.operatorId) : null;
  if (editing && !existing) throw new AppError('invalid_operator', 404);
  if (roster.some((row) => row.loginId.toLowerCase() === input.loginId && row.id !== existing?.id)) {
    throw new AppError('operator_login_taken', 409);
  }
  if (checked.state === 'valid' && existing && checked.session.operatorId === existing.id) {
    const rightsChanged = existing.role !== input.role
      || existing.active !== input.active
      || JSON.stringify(existing.allow ?? []) !== JSON.stringify(input.allow)
      || JSON.stringify(existing.deny ?? []) !== JSON.stringify(input.deny);
    if (rightsChanged) throw new AppError('self_escalation_forbidden', 403);
  }
  if (existing && existing.active !== false && existing.role === 'owner' && (input.role !== 'owner' || !input.active)) {
    const owners = activeOwners(workspace.doc, clientId);
    if (owners.length <= 1) throw new AppError('last_owner_required', 409);
  }

  const digest = input.pin ? legacyPinDigest(input.pin, input.loginId) : (existing?.pinDigest ?? '');
  const next = {
    id: existing?.id ?? `opr-${crypto.randomUUID().slice(0, 8)}`,
    name: input.name,
    loginId: input.loginId,
    role: input.role,
    active: input.active,
    allow: input.allow,
    deny: input.deny,
    pinDigest: digest,
    createdAt: existing?.createdAt ?? new Date().toISOString().slice(0, 10),
    lastSeenAt: existing?.lastSeenAt,
  };
  dataset.operators = existing
    ? roster.map((row) => (row.id === existing.id ? next : row))
    : [...roster, next];
  const saved = await saveWorkspace(db, session.userId, workspace.version, workspace.doc);

  if (input.pin) {
    const hash = await hashPin(input.pin, input.loginId);
    const row = await findCredential(db, session.userId, clientId, next.id);
    if (row) {
      await db.from('operator_credentials').update({
        pin_hash: hash,
        pin_algo: 'pbkdf2',
        legacy_digest: digest,
        pin_is_default: 0,
        rights_version: Number(row.rights_version ?? 1) + 1,
        updated_at: new Date().toISOString(),
      }).eq('user_id', session.userId).eq('client_id', clientId).eq('operator_id', next.id);
    } else {
      await db.from('operator_credentials').insertIfAbsent({
        user_id: session.userId,
        client_id: clientId,
        operator_id: next.id,
        login_id: next.loginId,
        pin_hash: hash,
        pin_algo: 'pbkdf2',
        legacy_digest: digest,
        pin_is_default: 0,
        role: next.role,
        active: next.active ? 1 : 0,
        allow_json: JSON.stringify(next.allow),
        deny_json: JSON.stringify(next.deny),
        rights_version: 1,
        created_at: next.createdAt,
        updated_at: new Date().toISOString(),
        last_seen_at: next.lastSeenAt ?? null,
      }, { onConflict: 'user_id,client_id,operator_id' });
    }
  } else {
    await syncOperatorCredentials(db, session.userId, workspace.doc);
  }
  return json({
    ok: true,
    version: saved.version,
    updatedAt: saved.updatedAt,
    operatorId: next.id,
    operators: publicRoster(workspace.doc, clientId),
  });
}

async function route(db, request, { sendMail, mailReady, origins, demoMode, requireEmailVerification, ip, flags, intakeDir, superAdminAccounts, razorpay }) {
  requireTrustedOrigin(request, origins);
  const path = applicationPath(request);

  if (path === '/api/health' && request.method === 'GET') {
    return json({ ok: true, service: 'cloudbills-cloud', release: 1 });
  }
  // The browser must know whether the shared demo credentials are accepted. This is
  // not a secret: it only says which sign-in methods the deployment has configured.
  if (path === '/api/config' && request.method === 'GET') {
    return json({
      demoMode: Boolean(demoMode),
      requireEmailVerification: Boolean(requireEmailVerification),
      permissions: {
        enforce: Boolean(flags.enforce),
        shadow: Boolean(flags.shadow),
        rosterServerOwned: Boolean(flags.rosterServerOwned),
      },
      operatorSessions: true,
      razorpay: razorpayConfigured(razorpay)
        ? { enabled: true, keyId: razorpay.keyId }
        : { enabled: false, keyId: null },
    });
  }
  if (path === '/api/register' && request.method === 'POST') {
    return register(db, request, ip, { sendMail, mailReady, origins, requireEmailVerification });
  }
  if (path === '/api/login' && request.method === 'POST') {
    return login(db, request, ip, { requireEmailVerification });
  }
  if (path === '/api/logout' && request.method === 'POST') return logout(db, request);
  if (path === '/api/password/forgot' && request.method === 'POST') {
    return forgotPassword(db, request, ip, { sendMail, mailReady, origins });
  }
  if (path === '/api/password/reset' && request.method === 'POST') return resetPassword(db, request);
  if (path === '/api/verify/email' && request.method === 'POST') return verifyEmail(db, request);
  if (path === '/api/verify/resend' && request.method === 'POST') {
    return resendVerification(db, request, ip, { sendMail, mailReady, origins });
  }

  if (path === '/api/me' && request.method === 'GET') {
    const session = await requireSession(db, request);
    return json({ user: await loadUser(db, session.userId) });
  }

  if (path === '/api/intake' && request.method === 'POST') {
    const session = await requireSession(db, request);
    return intakeUploadRoute(db, request, session, intakeDir);
  }
  const intakeFile = path.match(/^\/api\/intake\/([0-9a-fA-F-]{36})$/);
  if (intakeFile && request.method === 'GET') {
    const session = await requireSession(db, request);
    return intakeDownloadRoute(db, request, session, intakeFile[1], intakeDir);
  }

  if (path === '/api/operator/session') {
    const session = await requireSession(db, request);
    return operatorSessionRoute(db, request, session, flags, ip);
  }

  if (path === '/api/operators' || path === '/api/operators/update' || path === '/api/operators/delete') {
    const session = await requireSession(db, request);
    return operatorRosterRoute(db, request, session, flags);
  }

  if (path === '/api/workspace' && request.method === 'GET') {
    const session = await requireSession(db, request);
    const workspace = await loadWorkspace(db, session.userId);
    if (!workspace) return errorJson('no_workspace', 404);
    return json({ doc: workspace.doc, version: workspace.version, updatedAt: workspace.updatedAt });
  }

  if (path === '/api/accounts' && request.method === 'GET') {
    const session = await requireSession(db, request);
    const accounts = rows(await db.from('account_masters')
      .select('*').eq('user_id', session.userId).order('name'));
    return json({ accounts });
  }

  if (path === '/api/admin/tickets' && request.method === 'GET') {
    const session = await requireSession(db, request);
    return adminTicketsRoute(db, session, superAdminAccounts);
  }

  if (path === '/api/billing/razorpay/order' && request.method === 'POST') {
    const session = await requireSession(db, request);
    return razorpayOrderRoute(db, request, session, razorpay);
  }
  if (path === '/api/billing/razorpay/verify' && request.method === 'POST') {
    const session = await requireSession(db, request);
    return razorpayVerifyRoute(db, request, session, razorpay);
  }

  if (path === '/api/workspace' && request.method === 'PUT') {
    const session = await requireSession(db, request);
    const body = await readJson(request, WORKSPACE_LIMIT_BYTES);
    const baseVersion = validateBaseVersion(body?.baseVersion);
    const doc = validateDoc(body?.doc);
    const previous = await loadWorkspace(db, session.userId);

    // Phase 2, behind its own flag: once the roster is server-owned, a document PUT
    // can no longer add, remove or re-right an operator. Default off, so the current
    // Security screen keeps writing the document exactly as before.
    if (flags.rosterServerOwned && previous) {
      for (const [clientId, dataset] of Object.entries(doc.erpData ?? {})) {
        if (dataset && typeof dataset === 'object' && previous.doc?.erpData?.[clientId]) {
          dataset.operators = previous.doc.erpData[clientId].operators ?? [];
        }
      }
    }

    const decision = await evaluateWrite(db, request, session, doc, flags, previous);

    if (decision.enforced) {
      if (decision.checked.state === 'missing') throw new AppError('operator_required', 401);
      if (decision.checked.state !== 'valid') throw new AppError('operator_session_expired', 401);
      if (decision.stale) throw new AppError('operator_session_stale', 401);
      if (decision.scopeOutside) throw new AppError('operator_scope_mismatch', 403);
      if (decision.missing.length > 0) {
        throw new AppError('permission_denied', 403, {
          permission: decision.missing[0],
          required: decision.required,
        });
      }
    }

    // A restore that would replace the roster is the documented exception; while
    // enforcement is off it behaves exactly as today, and once it is on the roster
    // stays server-owned.
    if (decision.enforced && previous && decision.entries.some((row) => row.permission === 'data.restore')) {
      for (const clientId of Object.keys(doc.erpData ?? {})) {
        if (previous.doc?.erpData?.[clientId]) {
          doc.erpData[clientId].operators = previous.doc.erpData[clientId].operators ?? [];
        }
      }
    }

    // Ownership comes from the verified session alone; any owner field in the body is
    // ignored rather than trusted.
    const saved = await saveWorkspace(db, session.userId, baseVersion, doc);
    // Keep the credential mirror current with a roster edited in the document. Best
    // effort: a credential fault must not turn a successful save into an error.
    try {
      await syncOperatorCredentials(db, session.userId, doc);
    } catch {
      // logged by the next shadow decision; the save stands
    }
    return json({ version: saved.version, created: saved.created, updatedAt: new Date().toISOString() },
      saved.created ? 201 : 200);
  }

  const known = [
    '/api/health', '/api/config', '/api/register', '/api/login', '/api/logout', '/api/me', '/api/workspace',
    '/api/accounts', '/api/admin/tickets', '/api/operator/session', '/api/operators', '/api/operators/update',
    '/api/operators/delete', '/api/intake', '/api/billing/razorpay/order', '/api/billing/razorpay/verify',
    '/api/password/forgot', '/api/password/reset', '/api/verify/email', '/api/verify/resend',
  ];
  if (known.includes(path)) throw new AppError('method_not_allowed', 405);
  throw new AppError('not_found', 404);
}

// Dependency injection exists for local tests and for the Node host; nothing here
// falls back to a platform identity. `mailReady` defaults to "a mailer was supplied",
// so a Function with no SMTP answers 503 instead of pretending a link was sent.
export function createApplication({
  db,
  sendMail = null,
  mailReady = null,
  publicOrigins = [PUBLIC_ORIGIN],
  demoMode = false,
  requireEmailVerification = false,
  clientIpOf = null,
  permissionsEnforce = false,
  permissionsShadow = true,
  rosterServerOwned = false,
  operatorIdleMinutes = 15,
  intakeDir = null,
  superAdminAccounts = [],
  razorpayKeyId = null,
  razorpayKeySecret = null,
  razorpayFetch = null,
}) {
  const origins = Array.isArray(publicOrigins) ? publicOrigins : [publicOrigins];
  const mailer = typeof sendMail === 'function' ? sendMail : async () => {};
  const canMail = typeof mailReady === 'function'
    ? mailReady
    : () => Boolean(mailReady ?? sendMail);

  const flags = {
    enforce: Boolean(permissionsEnforce),
    shadow: permissionsShadow !== false,
    rosterServerOwned: Boolean(rosterServerOwned),
    operatorIdleMs: Math.max(1, Number(operatorIdleMinutes) || 15) * 60 * 1000,
  };

  // The gateway is injectable so tests never touch Razorpay; without keys nothing
  // here is armed and /api/config reports it disabled.
  const razorpay = {
    keyId: razorpayKeyId || null,
    keySecret: razorpayKeySecret || null,
    fetch: typeof razorpayFetch === 'function' ? razorpayFetch : globalThis.fetch.bind(globalThis),
  };

  return async function handle(ctx) {
    const request = ctx.request;
    try {
      const ip = (clientIpOf ? clientIpOf(ctx) : null) || ctx.clientIp || clientIp(request);
      return await route(db, request, {
        sendMail: mailer,
        mailReady: canMail,
        origins,
        demoMode,
        requireEmailVerification,
        ip,
        flags,
        intakeDir,
        superAdminAccounts,
        razorpay,
      });
    } catch (error) {
      if (error instanceof SessionRequired) return unauthorized(error.state);
      if (error instanceof AppError) {
        if (error.code === 'write_conflict') {
          return errorJson(error.code, error.status, {}, { currentVersion: error.detail?.currentVersion ?? null });
        }
        if (error.code === 'permission_denied' && error.detail) {
          return errorJson(error.code, error.status, {}, error.detail);
        }
        return errorJson(error.code, error.status);
      }
      return errorJson('service_unavailable', 503);
    }
  };
}
