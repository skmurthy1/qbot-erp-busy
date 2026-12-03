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
  SESSION_TTL_MS, clearSessionCookie, createSession, newSessionToken, revokeSession, sessionCookie,
  sha256Hex, validateSession,
} from './sessions.mjs';
import { loadWorkspace, saveWorkspace } from './workspace.mjs';
import { consume } from './limiter.mjs';
import { sweep } from './retention.mjs';

const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
const USER_COLUMNS = 'id,username,email,password_salt,password_hash,password_iterations,email_verified_at,created_at';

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
  const account = canonicalAccount(body?.account ?? body?.username);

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

  // A successful login does not reset the window: quota already spent stays spent.
  const { token } = await createSession(db, user.id);
  // Sign-in is one of the two moments this app has a spare round trip, so it is also
  // where expired rows get cleaned up. sweep() is throttled and never throws.
  await sweep(db);
  return json({ user: { id: user.id, account: user.username } }, 200, { 'set-cookie': sessionCookie(token, SESSION_TTL_SECONDS) });
}

async function logout(db, request) {
  const result = await validateSession(db, request);
  if (result.state === 'valid' && result.session) {
    try {
      await revokeSession(db, result.session.digest);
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
  const account = canonicalAccount(body?.account ?? body?.username);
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
  const account = canonicalAccount(body?.account ?? body?.username);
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
  await db.from('password_resets').delete().eq('user_id', row.user_id);

  const { token: sessionToken } = await createSession(db, user.id);
  return json({ ok: true, user: { id: user.id, account: user.username } }, 200,
    { 'set-cookie': sessionCookie(sessionToken, SESSION_TTL_SECONDS) });
}

async function route(db, request, { sendMail, mailReady, origins, demoMode, requireEmailVerification, ip }) {
  requireTrustedOrigin(request, origins);
  const path = applicationPath(request);

  if (path === '/api/health' && request.method === 'GET') {
    return json({ ok: true, service: 'nexora-books-cloud', release: 1 });
  }
  // The browser must know whether the shared demo credentials are accepted. This is
  // not a secret: it only says which sign-in methods the deployment has configured.
  if (path === '/api/config' && request.method === 'GET') {
    return json({ demoMode: Boolean(demoMode), requireEmailVerification: Boolean(requireEmailVerification) });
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

  if (path === '/api/workspace' && request.method === 'PUT') {
    const session = await requireSession(db, request);
    const body = await readJson(request, WORKSPACE_LIMIT_BYTES);
    const baseVersion = validateBaseVersion(body?.baseVersion);
    const doc = validateDoc(body?.doc);
    // Ownership comes from the verified session alone; any owner field in the body is
    // ignored rather than trusted.
    const saved = await saveWorkspace(db, session.userId, baseVersion, doc);
    return json({ version: saved.version, created: saved.created, updatedAt: new Date().toISOString() },
      saved.created ? 201 : 200);
  }

  const known = [
    '/api/health', '/api/config', '/api/register', '/api/login', '/api/logout', '/api/me', '/api/workspace',
    '/api/accounts',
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
}) {
  const origins = Array.isArray(publicOrigins) ? publicOrigins : [publicOrigins];
  const mailer = typeof sendMail === 'function' ? sendMail : async () => {};
  const canMail = typeof mailReady === 'function'
    ? mailReady
    : () => Boolean(mailReady ?? sendMail);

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
      });
    } catch (error) {
      if (error instanceof SessionRequired) return unauthorized(error.state);
      if (error instanceof AppError) {
        return error.code === 'write_conflict'
          ? errorJson(error.code, error.status, {}, { currentVersion: error.detail?.currentVersion ?? null })
          : errorJson(error.code, error.status);
      }
      return errorJson('service_unavailable', 503);
    }
  };
}
