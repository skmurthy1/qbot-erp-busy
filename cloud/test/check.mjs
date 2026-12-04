// Local rehearsal for the deployed Function. Runs the real router against the fake
// database: accounts, sessions, origin checks, limiter, email verification, password
// reset, and the versioned workspace document. Node only — no cloud credentials, no
// network.
//
//   node --test test/check.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from '../functions/router.mjs';
import { PUBLIC_ORIGIN } from '../functions/http.mjs';
import { LIMITS } from '../functions/limiter.mjs';
import { createFakeDb } from './fake-db.mjs';
import { resetSweepClock } from '../functions/retention.mjs';
import { sha256Hex } from '../functions/sessions.mjs';
import { legacyPinDigest } from '../functions/permissions.mjs';

const ACCOUNT = 'accounts@sharma-firm.in';
const PASSWORD = 'NexoraBooks2026!';
const ALT = 'SecondDevice2026!';

const handle = (db) => createApplication({ db });

async function callWith(app, path, { method = 'GET', body, cookie, origin = PUBLIC_ORIGIN, ip } = {}) {
  const headers = { origin };
  if (ip) headers['x-forwarded-for'] = ip;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const request = new Request(`${PUBLIC_ORIGIN}/functions/v1/app${path}`, {
    method,
    headers,
    body: body === undefined ? null : JSON.stringify(body),
  });
  const response = await app({ request });
  let payload = null;
  try { payload = await response.json(); } catch { /* non-JSON responses are asserted on status alone */ }
  return { status: response.status, body: payload, headers: response.headers };
}

const call = (db, path, options) => callWith(handle(db), path, options);

const sessionCookieOf = (response) => {
  const raw = response.headers.get('set-cookie');
  assert.ok(raw, 'expected a session cookie');
  return raw.split(';')[0];
};

const registerBody = (account, password = PASSWORD, email) =>
  (email === undefined ? { account, password } : { account, password, email });

async function register(app, account = ACCOUNT, password = PASSWORD, email) {
  return callWith(app, '/api/register', { method: 'POST', body: registerBody(account, password, email) });
}

async function signIn(app, account = ACCOUNT, password = PASSWORD, options = {}) {
  return callWith(app, '/api/login', { method: 'POST', body: { account, password }, ...options });
}

/** Registration no longer signs in; every test that needs a session proves the password. */
async function newSession(app, account = ACCOUNT, password = PASSWORD, email) {
  const created = await register(app, account, password, email);
  assert.equal(created.status, 202);
  const login = await signIn(app, account, password);
  assert.equal(login.status, 200, 'registration is followed by an explicit sign-in');
  return sessionCookieOf(login);
}

const workspace = (name = 'Sharma Electronics') => ({
  schemaVersion: 9,
  clients: [{ id: 'cli_1', name }],
  plans: [],
  trialDays: 14,
  rules: [],
  template: { body: '' },
  settings: {},
  reminderLogs: [],
  erpData: { cli_1: { vouchers: [] } },
  erpSession: null,
  adminSession: null,
  caFirmSession: null,
  impersonation: null,
  invoices: [],
  paymentMethods: [],
  billingEvents: [],
  tickets: [],
});

test('health is anonymous', async () => {
  const db = createFakeDb();
  const result = await call(db, '/api/health');
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.service, 'nexora-books-cloud');
});

test('config reports demo mode and verification, and defaults both off', async () => {
  const db = createFakeDb();
  const flags = { enforce: false, shadow: true, rosterServerOwned: false };
  const off = await call(db, '/api/config');
  assert.equal(off.status, 200);
  assert.deepEqual(off.body, { demoMode: false, requireEmailVerification: false, permissions: flags, operatorSessions: true });

  const on = await callWith(createApplication({ db, demoMode: true }), '/api/config');
  assert.equal(on.status, 200);
  assert.deepEqual(on.body, { demoMode: true, requireEmailVerification: false, permissions: flags, operatorSessions: true });

  const verify = await callWith(createApplication({ db, requireEmailVerification: true }), '/api/config');
  assert.deepEqual(verify.body, {
    demoMode: false, requireEmailVerification: true, permissions: flags, operatorSessions: true,
  });
});

test('unknown routes 404 and known routes reject the wrong method', async () => {
  const db = createFakeDb();
  assert.equal((await call(db, '/api/nope')).status, 404);
  assert.equal((await call(db, '/api/workspace', { method: 'DELETE' })).status, 405);
  assert.equal((await call(db, '/api/me', { method: 'POST', body: {} })).status, 405);
});

test('registration refuses weak accounts and passwords', async () => {
  const db = createFakeDb();
  assert.equal((await call(db, '/api/register', { method: 'POST', body: { account: 'no', password: PASSWORD } })).body.error, 'invalid_account');
  assert.equal((await call(db, '/api/register', { method: 'POST', body: { account: 'has space', password: PASSWORD } })).body.error, 'invalid_account');
  assert.equal((await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: 'short1' } })).body.error, 'invalid_password');
  assert.equal((await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: 'alllettersnovalue' } })).body.error, 'invalid_password');
  assert.deepEqual(db.dump('users'), []);
});

test('registration never reveals whether an account already exists', async () => {
  const db = createFakeDb();
  const first = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT.toUpperCase(), password: PASSWORD } });
  assert.equal(first.status, 202);
  assert.deepEqual(first.body, { ok: true, verificationRequired: false });
  assert.equal(first.headers.get('set-cookie'), null, 'registration alone issues no session');
  assert.equal(db.dump('users')[0].username, ACCOUNT, 'accounts are canonicalised to lower case');

  const again = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: ALT } });
  assert.equal(again.status, 202);
  assert.deepEqual(again.body, first.body, 'the reply is identical for a taken account');
  assert.equal(again.headers.get('set-cookie'), null);

  // The second attempt must not have changed the first password.
  assert.equal((await signIn(handle(db), ACCOUNT, PASSWORD)).status, 200);
  assert.equal((await signIn(handle(db), ACCOUNT, ALT)).status, 401);

  const stored = db.dump('users')[0];
  assert.ok(stored.password_hash && !JSON.stringify(stored).includes(PASSWORD), 'no plaintext password is stored');
  assert.notEqual(stored.password_hash, PASSWORD);
});

test('register then me', async () => {
  const db = createFakeDb();
  const cookie = await newSession(handle(db));
  const me = await call(db, '/api/me', { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.account, ACCOUNT);
});

test('login distinguishes bad credentials but never reveals account existence', async () => {
  const db = createFakeDb();
  await register(handle(db));

  const wrong = await call(db, '/api/login', { method: 'POST', body: { account: ACCOUNT, password: ALT } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error, 'invalid_credentials');

  const missing = await call(db, '/api/login', { method: 'POST', body: { account: 'nobody@nowhere.in', password: ALT } });
  assert.equal(missing.status, 401);
  assert.equal(missing.body.error, 'invalid_credentials', 'the same code for an unknown account');

  const ok = await call(db, '/api/login', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.account, ACCOUNT);
});

test('the login window caps at ten attempts and answers 429', async () => {
  const db = createFakeDb();
  await register(handle(db));
  let last;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    last = await call(db, '/api/login', { method: 'POST', body: { account: ACCOUNT, password: ALT } });
    assert.equal(last.status, 401, `attempt ${attempt + 1} is still a credential failure`);
  }
  const blocked = await call(db, '/api/login', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, 'rate_limited');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0, 'a retry window is advertised');
});

test('one IP cannot register unbounded accounts', async () => {
  const db = createFakeDb();
  const ip = '203.0.113.10';
  for (let index = 0; index < LIMITS.registerIp.maxAttempts; index += 1) {
    const created = await callWith(handle(db), '/api/register', {
      method: 'POST', ip, body: { account: `firm-${index}`, password: PASSWORD },
    });
    assert.equal(created.status, 202, `registration ${index + 1} from the first IP`);
  }
  assert.ok(db.dump('auth_limiter').some((row) => row.key === `registerIp:${ip}`), 'the address window is real');
  const blocked = await callWith(handle(db), '/api/register', {
    method: 'POST', ip, body: { account: 'firm-over', password: PASSWORD },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, 'rate_limited');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);

  const elsewhere = await callWith(handle(db), '/api/register', {
    method: 'POST', ip: '203.0.113.11', body: { account: 'firm-elsewhere', password: PASSWORD },
  });
  assert.equal(elsewhere.status, 202, 'another address is not affected');
});

test('one IP cannot spend the login budget across many accounts', async () => {
  const db = createFakeDb();
  const ip = '203.0.113.20';
  const now = Date.now();
  await db.from('auth_limiter').insertIfAbsent({
    key: `loginIp:${ip}`,
    window_started_at: new Date(now).toISOString(),
    attempt_count: LIMITS.loginIp.maxAttempts,
  }, {});

  const blocked = await callWith(handle(db), '/api/login', {
    method: 'POST', ip, body: { account: 'nobody-a@nowhere.in', password: ALT },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, 'rate_limited');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);

  const elsewhere = await callWith(handle(db), '/api/login', {
    method: 'POST', ip: '203.0.113.21', body: { account: 'nobody-b@nowhere.in', password: ALT },
  });
  assert.equal(elsewhere.status, 401, 'a different address still reaches the credential check');
});

test('protected routes need a session and a stale cookie is cleared', async () => {
  const db = createFakeDb();
  const anon = await call(db, '/api/workspace');
  assert.equal(anon.status, 401);
  assert.equal(anon.body.error, 'login_required');
  assert.equal(anon.headers.get('set-cookie'), null, 'no cookie was ever issued, so none is cleared');

  const stale = await call(db, '/api/me', { cookie: `__Host-app_auth.session=${'A'.repeat(43)}` });
  assert.equal(stale.status, 401);
  assert.match(stale.headers.get('set-cookie') ?? '', /Max-Age=0/, 'an unusable cookie is expired for the browser');
});

test('logout revokes the session server-side', async () => {
  const db = createFakeDb();
  const cookie = await newSession(handle(db));
  assert.equal((await call(db, '/api/me', { cookie })).status, 200);
  const out = await call(db, '/api/logout', { method: 'POST', cookie });
  assert.equal(out.status, 200);
  assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
  const after = await call(db, '/api/me', { cookie });
  assert.equal(after.status, 401, 'the revoked digest no longer authenticates');
  assert.equal(db.dump('sessions')[0].revoked_at !== null, true);
});

test('an expired session no longer authenticates', async () => {
  const db = createFakeDb();
  const cookie = await newSession(handle(db));
  const digest = await sha256Hex(cookie.split('=')[1]);
  await db.from('sessions')
    .update({ expires_at: new Date(Date.now() - 60_000).toISOString() })
    .eq('token_digest', digest)
    .select('token_digest');
  assert.equal((await call(db, '/api/me', { cookie })).status, 401);
});

test('a workspace is created once, read back, and updated by version', async () => {
  const db = createFakeDb();
  const cookie = await newSession(handle(db));

  assert.equal((await call(db, '/api/workspace', { cookie })).status, 404, 'no cloud copy yet');

  const created = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: workspace() } });
  assert.equal(created.status, 201);
  assert.equal(created.body.version, 1);

  const read = await call(db, '/api/workspace', { cookie });
  assert.equal(read.status, 200);
  assert.equal(read.body.version, 1);
  assert.equal(read.body.doc.clients[0].name, 'Sharma Electronics');

  const second = await call(db, '/api/workspace', {
    method: 'PUT', cookie, body: { baseVersion: 1, doc: workspace('Sharma Electronics Pvt Ltd') },
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.version, 2);

  const clash = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 1, doc: workspace('Overwritten') } });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error, 'write_conflict');
  assert.equal(clash.body.currentVersion, 2, 'the client is told what the row really is');
  assert.equal((await call(db, '/api/workspace', { cookie })).body.doc.clients[0].name, 'Sharma Electronics Pvt Ltd');
});

test('second accounts cannot reach another account workspace', async () => {
  const db = createFakeDb();
  const owner = await newSession(handle(db));
  await call(db, '/api/workspace', { method: 'PUT', cookie: owner, body: { baseVersion: 0, doc: workspace() } });

  const other = await newSession(handle(db), 'second@firm.in', ALT);
  const peek = await call(db, '/api/workspace', { cookie: other });
  assert.equal(peek.status, 404, 'ownership is the session, not a guessable id');
});

test('the document is validated before it is stored', async () => {
  const db = createFakeDb();
  const cookie = await newSession(handle(db));

  const noVersion = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: { clients: [] } } });
  assert.equal(noVersion.body.error, 'invalid_document');
  const arrayDoc = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: [] } });
  assert.equal(arrayDoc.body.error, 'invalid_document');
  const badBase = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: -3, doc: workspace() } });
  assert.equal(badBase.status, 400);
  assert.equal((await call(db, '/api/workspace', { cookie })).status, 404, 'nothing partial was written');
});

test('a legacy document with mismatched optional slices is stored, not refused', async () => {
  const db = createFakeDb();
  const cookie = await newSession(handle(db));
  const legacy = {
    ...workspace('Legacy Books'),
    schemaVersion: 1,
    plans: {},
    erpData: { cli_1: { vouchers: 'legacy-shape' } },
  };

  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args);
  let put;
  try {
    put = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: legacy } });
  } finally {
    console.warn = original;
  }

  assert.equal(put.status, 201, 'type inspection is log-only');
  assert.equal(put.body.version, 1);
  assert.equal(warnings.length, 1);
  const payload = JSON.parse(warnings[0][0]);
  assert.equal(payload.event, 'workspace_document_type_warning');
  assert.deepEqual(payload.paths, ['plans', 'erpData.cli_1.vouchers']);

  const read = await call(db, '/api/workspace', { cookie });
  assert.deepEqual(read.body.doc, legacy, 'the document is stored exactly as sent');
});

test('a clean legacy document saves without a type warning', async () => {
  const db = createFakeDb();
  const cookie = await newSession(handle(db));

  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args);
  let put;
  try {
    put = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: workspace('Old Books') } });
  } finally {
    console.warn = original;
  }

  assert.equal(put.status, 201);
  assert.deepEqual(warnings, []);
});

test('an oversized document is refused by streamed bytes', async () => {
  const db = createFakeDb();
  const cookie = await newSession(handle(db));
  const padded = workspace();
  padded.erpData.cli_1.narration = 'x'.repeat(2 * 1024 * 1024);
  const result = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: padded } });
  assert.equal(result.status, 413);
  assert.equal(result.body.error, 'payload_too_large');
});

test('writes from another origin are forbidden', async () => {
  const db = createFakeDb();
  const cookie = await newSession(handle(db));
  const forged = await call(db, '/api/workspace', {
    method: 'PUT', cookie, origin: 'https://evil.example', body: { baseVersion: 0, doc: workspace() },
  });
  assert.equal(forged.status, 403);
  assert.equal(forged.body.error, 'origin_forbidden');
});

test('non-JSON content types are rejected', async () => {
  const db = createFakeDb();
  const request = new Request(`${PUBLIC_ORIGIN}/functions/v1/app/api/login`, {
    method: 'POST',
    headers: { origin: PUBLIC_ORIGIN, 'content-type': 'text/plain' },
    body: 'account=x',
  });
  const response = await handle(db)({ request });
  assert.equal(response.status, 400);
});

test('a lost create response is not replayed blindly', async () => {
  const db = createFakeDb({ mode: 'ok', dropTable: 'workspaces', rejectTable: null, writes: [] });
  const cookie = await newSession(handle(db));
  const lost = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: workspace() } });
  assert.equal(lost.status, 503, 'the Function refuses to claim a result it cannot see');
  const read = await call(db, '/api/workspace', { cookie });
  assert.equal(read.status, 200, 'the committed row is discoverable by re-reading');
  assert.equal(read.body.version, 1);
});

// --- retention sweep -------------------------------------------------------------
// The Function has no scheduler, so sign-in traffic is what ages the tables out.
const isoAt = (ms) => new Date(ms).toISOString();
const HOUR = 3600_000;
const DAY = 24 * HOUR;

async function seed(db, table, entries) {
  for (const entry of entries) await db.from(table).insertIfAbsent(entry, {});
}

const freshControl = () => ({ mode: 'ok', dropTable: null, rejectTable: null, writes: [], deletes: [] });

test('a successful sign-in clears rows that can no longer be used', async () => {
  const control = freshControl();
  const db = createFakeDb(control);
  await register(handle(db));

  const now = Date.now();
  await seed(db, 'sessions', [
    { token_digest: 'expired', user_id: 'other-user', created_at: isoAt(now - 20 * HOUR), expires_at: isoAt(now - HOUR), revoked_at: null },
    { token_digest: 'revoked-long-ago', user_id: 'other-user', created_at: isoAt(now - 30 * DAY), expires_at: isoAt(now + HOUR), revoked_at: isoAt(now - 25 * DAY) },
    { token_digest: 'revoked-recently', user_id: 'other-user', created_at: isoAt(now - 2 * DAY), expires_at: isoAt(now + HOUR), revoked_at: isoAt(now - HOUR) },
  ]);
  await seed(db, 'auth_limiter', [
    { key: 'login:stale-firm', window_started_at: isoAt(now - 3 * DAY), attempt_count: 10 },
    { key: 'login:fresh-firm', window_started_at: isoAt(now - 60_000), attempt_count: 4 },
  ]);

  resetSweepClock();
  const signedIn = await signIn(handle(db), ACCOUNT, PASSWORD);
  assert.equal(signedIn.status, 200);

  const kept = db.dump('sessions').map((row) => row.token_digest);
  assert.ok(!kept.includes('expired'), 'an expired session is removed');
  assert.ok(!kept.includes('revoked-long-ago'), 'a long-revoked session is removed');
  assert.ok(kept.includes('revoked-recently'), 'a recent revocation survives its grace period');
  const freshDigest = await sha256Hex(sessionCookieOf(signedIn).split('=')[1]);
  assert.ok(kept.includes(freshDigest), 'the session this sign-in just issued survives the sweep');

  const limiterKeys = db.dump('auth_limiter').map((row) => row.key);
  assert.ok(!limiterKeys.includes('login:stale-firm'), 'a window past every limit is dropped');
  assert.ok(limiterKeys.includes('login:fresh-firm'), 'an active window is left alone');

  assert.ok(control.deletes.length > 0, 'the sweep issued statements');
  for (const statement of control.deletes) {
    assert.ok(statement.filters.length >= 1, `unfiltered delete against ${statement.table}`);
  }
});

test('retention is throttled rather than paid for on every request', async () => {
  const control = freshControl();
  const db = createFakeDb(control);
  resetSweepClock();
  await register(handle(db));
  const afterFirst = control.deletes.length;
  assert.equal(afterFirst, 0, 'registration does not sweep');

  await signIn(handle(db));
  const afterLogin = control.deletes.length;
  assert.ok(afterLogin > 0, 'the first sign-in sweeps');

  const wrong = await signIn(handle(db), ACCOUNT, ALT);
  assert.equal(wrong.status, 401, 'a wrong password is still answered normally');
  assert.equal(control.deletes.length, afterLogin, 'traffic inside the interval issues no further deletes');
});

test('a refused delete cannot break a working password', async () => {
  const control = { ...freshControl(), rejectDeletes: true };
  const db = createFakeDb(control);
  resetSweepClock();
  await register(handle(db));
  resetSweepClock();
  const signedIn = await signIn(handle(db), ACCOUNT, PASSWORD);
  assert.equal(signedIn.status, 200, 'housekeeping failure is not surfaced as an auth error');
  assert.ok(signedIn.headers.get('set-cookie'));
  const read = await call(db, '/api/me', { cookie: sessionCookieOf(signedIn) });
  assert.equal(read.status, 200);
});

// --- email verification ------------------------------------------------------------
const mailApp = (db, sent, extra = {}) => createApplication({
  db,
  sendMail: async (message) => { sent.push(message); },
  ...extra,
});

const mailOf = (sent, kind) => sent.filter((message) => message.kind === kind);

const tokenFrom = (message, kind = 'reset') => {
  const match = String(message?.link ?? '').match(new RegExp(`[?&]${kind}=([A-Za-z0-9_-]{43})\\b`));
  assert.ok(match, `the mail carries a well-formed ${kind} link`);
  return match[1];
};

test('registration mails a single-use verification token', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  const created = await register(app, 'owner', PASSWORD, 'owner@firm.in');
  assert.equal(created.status, 202);

  const mails = mailOf(sent, 'verify');
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'owner@firm.in');
  const token = tokenFrom(mails[0], 'verify');
  assert.equal(db.dump('users')[0].email_verified_at, null);

  const verified = await callWith(app, '/api/verify/email', { method: 'POST', body: { token } });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.ok, true);
  assert.notEqual(db.dump('users')[0].email_verified_at, null);

  const replay = await callWith(app, '/api/verify/email', { method: 'POST', body: { token } });
  assert.equal(replay.status, 400);
  assert.equal(replay.body.error, 'invalid_token', 'a verification link is single-use');
});

test('an expired verification token is refused', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  await register(app, 'owner', PASSWORD, 'owner@firm.in');
  const token = tokenFrom(mailOf(sent, 'verify')[0], 'verify');

  await db.from('email_verifications')
    .update({ expires_at: new Date(Date.now() - 60_000).toISOString() })
    .eq('token_digest', db.dump('email_verifications')[0].token_digest)
    .select('token_digest');

  const expired = await callWith(app, '/api/verify/email', { method: 'POST', body: { token } });
  assert.equal(expired.status, 400);
  assert.equal(expired.body.error, 'invalid_token');
  assert.equal(db.dump('users')[0].email_verified_at, null);
});

test('verification can be enforced without blocking the default signup', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent, { requireEmailVerification: true });

  const noEmail = await callWith(app, '/api/register', { method: 'POST', body: { account: 'handle-only', password: PASSWORD } });
  assert.equal(noEmail.status, 400);
  assert.equal(noEmail.body.error, 'email_required');

  const created = await register(app, 'owner', PASSWORD, 'owner@firm.in');
  assert.equal(created.status, 202);
  assert.deepEqual(created.body, { ok: true, verificationRequired: true });

  const blocked = await signIn(app, 'owner', PASSWORD);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error, 'email_unverified');

  const token = tokenFrom(mailOf(sent, 'verify')[0], 'verify');
  assert.equal((await callWith(app, '/api/verify/email', { method: 'POST', body: { token } })).status, 200);
  assert.equal((await signIn(app, 'owner', PASSWORD)).status, 200);
});

test('resending a verification link answers the same for unknown accounts', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  await register(app, 'owner', PASSWORD, 'owner@firm.in');
  const before = mailOf(sent, 'verify').length;

  const unknown = await callWith(app, '/api/verify/resend', { method: 'POST', body: { account: 'nobody@firm.in' } });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.body, { ok: true });
  assert.equal(mailOf(sent, 'verify').length, before, 'no mail for an unknown account');

  const known = await callWith(app, '/api/verify/resend', { method: 'POST', body: { account: 'owner' } });
  assert.equal(known.status, 200);
  assert.deepEqual(known.body, { ok: true });
  assert.equal(mailOf(sent, 'verify').length, before + 1);
  tokenFrom(mailOf(sent, 'verify').at(-1), 'verify');
});

// --- password reset ---------------------------------------------------------------
test('a reset request answers the same whether or not the account exists', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  await register(app, 'owner', PASSWORD, 'owner@firm.in');

  const unknown = await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'nobody@firm.in' } });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.body, { ok: true });
  assert.equal(mailOf(sent, 'reset').length, 0, 'no mail for an account that does not exist');

  const known = await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  assert.equal(known.status, 200);
  assert.deepEqual(known.body, { ok: true }, 'the reply is identical');
  assert.equal(mailOf(sent, 'reset').length, 1);
  assert.equal(mailOf(sent, 'reset')[0].to, 'owner@firm.in', 'a handle account uses its recovery address');
  tokenFrom(mailOf(sent, 'reset')[0]);

  const byAddress = await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'OWNER@FIRM.IN' } });
  assert.equal(byAddress.status, 200);
  assert.equal(mailOf(sent, 'reset').length, 2, 'the recovery address also finds the account');
});

test('forgot-password answers 503 for every account when mail is not configured', async () => {
  const db = createFakeDb();
  const app = handle(db);
  await register(app, 'owner', PASSWORD, 'owner@firm.in');

  for (const account of ['owner', 'nobody@firm.in']) {
    const result = await callWith(app, '/api/password/forgot', { method: 'POST', body: { account } });
    assert.equal(result.status, 503, account);
    assert.equal(result.body.error, 'mail_unavailable');
    assert.equal(result.headers.get('set-cookie'), null, 'nothing is set');
  }
  assert.equal(db.dump('password_resets').length, 0, 'no dead link is stored');
});

test('the reset link sets a new password, revokes old sessions and rotates the cookie', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  const oldCookie = await newSession(app, 'owner', PASSWORD, 'owner@firm.in');

  await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  const token = tokenFrom(mailOf(sent, 'reset')[0]);

  const weak = await callWith(app, '/api/password/reset', { method: 'POST', body: { token, password: 'short1' } });
  assert.equal(weak.status, 400);
  assert.equal(weak.body.error, 'invalid_password', 'the same rule as registration');

  const reset = await callWith(app, '/api/password/reset', { method: 'POST', body: { token, password: ALT } });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.ok, true);
  assert.equal(reset.body.user.account, 'owner');
  const freshCookie = sessionCookieOf(reset);
  assert.notEqual(freshCookie, oldCookie, 'the session token is rotated');

  assert.equal((await callWith(app, '/api/me', { cookie: oldCookie })).status, 401, 'the old session is gone');
  assert.equal((await callWith(app, '/api/me', { cookie: freshCookie })).status, 200, 'the reset browser is signed in');
  assert.equal((await signIn(app, 'owner', PASSWORD)).status, 401);
  assert.equal((await signIn(app, 'owner', ALT)).status, 200);

  const again = await callWith(app, '/api/password/reset', { method: 'POST', body: { token, password: PASSWORD } });
  assert.equal(again.status, 400);
  assert.equal(again.body.error, 'invalid_token', 'a link is single-use');
});

test('only one of two concurrent resets can spend the token', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  const oldCookie = await newSession(app, 'owner', PASSWORD, 'owner@firm.in');
  await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  const token = tokenFrom(mailOf(sent, 'reset')[0]);

  const [first, second] = await Promise.all([
    callWith(app, '/api/password/reset', { method: 'POST', body: { token, password: ALT } }),
    callWith(app, '/api/password/reset', { method: 'POST', body: { token, password: 'Concurrent2026!' } }),
  ]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [200, 400], 'exactly one writer wins');
  const winner = first.status === 200 ? first : second;
  const loser = first.status === 200 ? second : first;
  assert.equal(loser.body.error, 'invalid_token');

  assert.equal((await callWith(app, '/api/me', { cookie: oldCookie })).status, 401);
  assert.equal((await callWith(app, '/api/me', { cookie: sessionCookieOf(winner) })).status, 200);

  const winnerPassword = first.status === 200 ? ALT : 'Concurrent2026!';
  const loserPassword = first.status === 200 ? 'Concurrent2026!' : ALT;
  assert.equal((await signIn(app, 'owner', winnerPassword)).status, 200);
  assert.equal((await signIn(app, 'owner', loserPassword)).status, 401, 'the losing request changed nothing');
});

test('an expired or unknown reset token is refused without touching the password', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  await register(app, 'owner', PASSWORD, 'owner@firm.in');
  await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  const token = tokenFrom(mailOf(sent, 'reset')[0]);

  const row = db.dump('password_resets')[0];
  await db.from('password_resets')
    .update({ expires_at: new Date(Date.now() - 60_000).toISOString() })
    .eq('token_digest', row.token_digest)
    .select('token_digest');

  const expired = await callWith(app, '/api/password/reset', { method: 'POST', body: { token, password: ALT } });
  assert.equal(expired.status, 400);
  assert.equal(expired.body.error, 'invalid_token');
  assert.equal(db.dump('password_resets').length, 0, 'the dead link is removed');

  const unknown = await callWith(app, '/api/password/reset', { method: 'POST', body: { token: 'A'.repeat(43), password: ALT } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, 'invalid_token');
  assert.equal((await signIn(app, 'owner', PASSWORD)).status, 200);
});

test('reset requests are rate limited per account', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  await register(app, 'owner', PASSWORD, 'owner@firm.in');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } })).status, 200);
  }
  const blocked = await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, 'rate_limited');
});

test('reset requests are also limited per IP across accounts', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  const ip = '203.0.113.30';
  const now = Date.now();
  await db.from('auth_limiter').insertIfAbsent({
    key: `resetIp:${ip}`,
    window_started_at: new Date(now).toISOString(),
    attempt_count: LIMITS.resetIp.maxAttempts,
  }, {});

  const blocked = await callWith(app, '/api/password/forgot', { method: 'POST', ip, body: { account: 'nobody@firm.in' } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, 'rate_limited');

  const elsewhere = await callWith(app, '/api/password/forgot', {
    method: 'POST', ip: '203.0.113.31', body: { account: 'nobody@firm.in' },
  });
  assert.equal(elsewhere.status, 200);
});

test('the same router answers on the self-hosted /api prefix', async () => {
  const db = createFakeDb();
  const request = new Request(`${PUBLIC_ORIGIN}/api/health`);
  const response = await handle(db)({ request });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).service, 'nexora-books-cloud');
});

// --- permission mechanism (phases 0–3) -------------------------------------------

const rosterOperator = (id, loginId, role, pin) => ({
  id, name: id, loginId, role, active: true,
  pinDigest: legacyPinDigest(pin, loginId),
  createdAt: '2026-01-01', allow: [], deny: [],
});

const permissionDoc = () => ({
  ...workspace('Demo Books'),
  erpData: {
    cli_1: {
      vouchers: [],
      accounts: [],
      operators: [
        rosterOperator('op-owner', 'owner', 'owner', '9753'),
        rosterOperator('op-audit', 'audit', 'auditor', '8642'),
      ],
    },
  },
});

const unlockOperator = (app, cookie, clientId, loginId, pin) =>
  callWith(app, '/api/operator/session', {
    method: 'POST', cookie, body: { clientId, loginId, pin },
  });

const putDoc = (app, cookie, version, doc) =>
  callWith(app, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: version, doc } });

test('shadow mode logs a would-be denial but still saves the document', async () => {
  const db = createFakeDb();
  const app = createApplication({ db });
  const cookie = await newSession(app);

  const created = await putDoc(app, cookie, 0, permissionDoc());
  assert.equal(created.status, 201);

  const opened = await unlockOperator(app, cookie, 'cli_1', 'audit', '8642');
  assert.equal(opened.status, 200);
  assert.deepEqual(opened.body.operator.rights, ['reports.view']);
  const operatorCookie = opened.headers.get('set-cookie').split(';')[0];

  const doc = permissionDoc();
  doc.erpData.cli_1.vouchers.push({ id: 'v1', number: '1', status: 'draft', date: '2026-04-01' });
  const saved = await putDoc(app, `${cookie}; ${operatorCookie}`, created.body.version, doc);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.version, created.body.version + 1);

  const decisions = db.dump('permission_decisions');
  assert.equal(decisions.length, 1);
  assert.equal(Number(decisions[0].would_deny), 1);
  assert.equal(Number(decisions[0].enforcement), 0);
  assert.match(decisions[0].required_json, /voucher\.create/);
  assert.match(decisions[0].missing_json, /voucher\.create/);
  assert.equal(decisions[0].operator_id, 'op-audit');

  const credential = db.dump('operator_credentials').find((row) => row.operator_id === 'op-audit');
  assert.equal(credential.pin_algo, 'pbkdf2');
});

test('the roster write flag strips a hand-crafted operator change', async () => {
  const db = createFakeDb();
  const app = createApplication({ db, rosterServerOwned: true });
  const cookie = await newSession(app);

  const created = await putDoc(app, cookie, 0, permissionDoc());
  const doc = permissionDoc();
  doc.erpData.cli_1.operators = [
    rosterOperator('op-evil', 'evil', 'owner', '9999'),
  ];
  const saved = await putDoc(app, cookie, created.body.version, doc);
  assert.equal(saved.status, 200);

  const stored = await callWith(app, '/api/workspace', { cookie });
  assert.deepEqual(
    stored.body.doc.erpData.cli_1.operators.map((row) => row.loginId).sort(),
    ['audit', 'owner'],
  );
});

test('enforcement is a flag, and with it on a sessionless save is refused', async () => {
  const db = createFakeDb();
  const app = createApplication({ db, permissionsEnforce: true });
  const cookie = await newSession(app);

  // A brand-new workspace is the documented owner bootstrap: it may be created
  // before any operator session exists. Every later save is gated.
  const boot = await putDoc(app, cookie, 0, permissionDoc());
  assert.equal(boot.status, 201);
  const refused = await putDoc(app, cookie, boot.body.version, permissionDoc());
  assert.equal(refused.status, 401);
  assert.equal(refused.body.error, 'operator_required');

  const config = await callWith(app, '/api/config');
  assert.equal(config.body.permissions.enforce, true);
});
