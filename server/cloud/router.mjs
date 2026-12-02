// Application routes: accounts, sessions, and the per-account workspace document.
// Identity always comes from this app's own session table. ctx is only used to read
// the request — ctx.user, platform identity, Host headers and browser-supplied owner
// ids are never consulted.
import {
  AppError, applicationPath, errorJson, json, readJson, requireTrustedOrigin, rows,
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
const USER_COLUMNS = 'id,username,password_salt,password_hash,password_iterations,created_at';

class SessionRequired extends Error {
  constructor(state) {
    super('login_required');
    this.state = state;
  }
}

const retryAfter = (result) => ({ 'retry-after': String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))) });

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

async function register(db, request) {
  const body = await readJson(request);
  const account = canonicalAccount(body?.account ?? body?.username);
  const password = validatePassword(body?.password);
  const limit = await consume(db, 'register', account);
  if (!limit.allowed) return errorJson('rate_limited', 429, retryAfter(limit));

  const existing = rows(await db.from('users').select('id').eq('username', account).limit(1));
  if (existing.length > 0) return errorJson('account_taken', 409);

  const derived = await hashPassword(password);
  const id = crypto.randomUUID();
  // A recovery address is optional: it is where a reset link goes, not a second
  // login name. Accounts created with an email as their account already have one.
  const email = optionalEmail(body?.email);
  // Uniqueness is decided by the database, so two concurrent sign-ups for the same
  // account can only have one winner.
  const created = rows(await db.from('users').insertIfAbsent({
    id,
    username: account,
    email,
    password_salt: derived.salt,
    password_hash: derived.hash,
    password_iterations: derived.iterations,
    created_at: new Date().toISOString(),
  }, { onConflict: 'username' }).select('id,username'));

  if (created.length !== 1) {
    const winner = rows(await db.from('users').select('id').eq('username', account).limit(1));
    if (winner.length === 1) return errorJson('account_taken', 409);
    // Neither written nor found: the outcome is unconfirmed, so nothing is replayed.
    return errorJson('registration_unconfirmed', 503);
  }

  const { token } = await createSession(db, id);
  await sweep(db);
  return json({ user: { id, account } }, 201, { 'set-cookie': sessionCookie(token, SESSION_TTL_SECONDS) });
}

async function login(db, request) {
  const body = await readJson(request);
  const account = canonicalAccount(body?.account ?? body?.username);
  // Consume the quota before touching the table: unknown accounts are counted too, so
  // failed attempts cannot be used to probe which accounts exist.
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
const RESET_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * "I forgot my password". The answer is identical whether or not the account exists,
 * whether or not it has an address, and whether or not the mail server accepted the
 * message — so this endpoint cannot be used to discover who has an account.
 */
async function forgotPassword(db, request, { sendMail, origins }) {
  const body = await readJson(request);
  const account = canonicalAccount(body?.account ?? body?.username);
  const limit = await consume(db, 'reset', account);
  if (!limit.allowed) return errorJson('rate_limited', 429, retryAfter(limit));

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
        created_at: new Date(now).toISOString(),
        expires_at: new Date(now + RESET_TTL_MS).toISOString(),
      }, { onConflict: 'token_digest' }).select('token_digest'));

      const address = typeof user.email === 'string' && user.email.includes('@')
        ? user.email
        : (typeof user.username === 'string' && user.username.includes('@') ? user.username : null);

      if (stored.length === 1 && address) {
        // Link back to the host the request came from, so the mail works on whichever
        // trusted address the person is using; requireTrustedOrigin already vetted it.
        const origin = request.headers.get('origin')
          || (Array.isArray(origins) ? origins[0] : origins);
        try {
          await sendMail({
            to: address,
            account: user.username,
            link: `${origin}/?reset=${token}`,
            expiresMinutes: Math.round(RESET_TTL_MS / 60000),
          });
        } catch (error) {
          // A refused address or a dead transport must not change the answer.
          console.error('[reset] mail not sent:', error?.message ?? error);
        }
      }
    }
  } catch (error) {
    console.error('[reset] request not completed:', error?.message ?? error);
  }

  return json({ ok: true });
}

/**
 * "Set a new password". The token is spent by a successful reset, every existing
 * session for that account is revoked, and the new password obeys the same rule as
 * registration.
 */
async function resetPassword(db, request) {
  const body = await readJson(request);
  const token = typeof body?.token === 'string' && RESET_TOKEN.test(body.token) ? body.token : null;
  if (!token) throw new AppError('invalid_token', 400);
  const password = validatePassword(body?.password);

  const digest = await sha256Hex(token);
  const found = rows(await db.from('password_resets')
    .select('token_digest,user_id,expires_at').eq('token_digest', digest).limit(1));
  const row = found[0];
  if (!row || typeof row.user_id !== 'string') throw new AppError('invalid_token', 400);

  const expiresAt = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await db.from('password_resets').delete().eq('token_digest', digest);
    throw new AppError('invalid_token', 400);
  }

  const derived = await hashPassword(password);
  const updated = rows(await db.from('users').update({
    password_salt: derived.salt,
    password_hash: derived.hash,
    password_iterations: derived.iterations,
  }).eq('id', row.user_id).select('id'));
  if (updated.length !== 1) throw new AppError('invalid_token', 400);

  // The old password stops working everywhere, and the link is single-use.
  await db.from('sessions').delete().eq('user_id', row.user_id);
  await db.from('password_resets').delete().eq('user_id', row.user_id);

  return json({ ok: true });
}

async function route(db, request, { sendMail, origins, demoMode }) {
  requireTrustedOrigin(request, origins);
  const path = applicationPath(request);

  if (path === '/api/health' && request.method === 'GET') {
    return json({ ok: true, service: 'nexora-books-cloud', release: 1 });
  }
  // The browser must know whether the shared demo credentials are accepted. This is
  // not a secret: it only says which sign-in methods the deployment has configured.
  if (path === '/api/config' && request.method === 'GET') {
    return json({ demoMode: Boolean(demoMode) });
  }
  if (path === '/api/register' && request.method === 'POST') return register(db, request);
  if (path === '/api/login' && request.method === 'POST') return login(db, request);
  if (path === '/api/logout' && request.method === 'POST') return logout(db, request);
  if (path === '/api/password/forgot' && request.method === 'POST') {
    return forgotPassword(db, request, { sendMail, origins });
  }
  if (path === '/api/password/reset' && request.method === 'POST') return resetPassword(db, request);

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
    '/api/password/forgot', '/api/password/reset',
  ];
  if (known.includes(path)) throw new AppError('method_not_allowed', 405);
  throw new AppError('not_found', 404);
}

// Dependency injection exists for local tests and for the Node host; nothing here
// falls back to a platform identity.
export function createApplication({ db, sendMail = async () => {}, publicOrigins = [PUBLIC_ORIGIN], demoMode = false }) {
  const origins = Array.isArray(publicOrigins) ? publicOrigins : [publicOrigins];
  return async function handle(ctx) {
    const request = ctx.request;
    try {
      return await route(db, request, { sendMail, origins, demoMode });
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
