// Local rehearsal for the deployed Function. Runs the real router against the fake
// database: accounts, sessions, origin checks, limiter, and the versioned workspace
// document. Node only — no cloud credentials, no network.
//
//   node --test test/check.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from '../functions/router.mjs';
import { PUBLIC_ORIGIN } from '../functions/http.mjs';
import { createFakeDb } from './fake-db.mjs';
import { resetSweepClock } from '../functions/retention.mjs';
import { sha256Hex } from '../functions/sessions.mjs';

const ACCOUNT = 'accounts@sharma-firm.in';
const PASSWORD = 'NexoraBooks2026!';
const ALT = 'SecondDevice2026!';

const handle = (db) => createApplication({ db });

async function callWith(app, path, { method = 'GET', body, cookie, origin = PUBLIC_ORIGIN } = {}) {
  const headers = { origin };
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

test('config reports demo mode and defaults it off', async () => {
  const db = createFakeDb();
  const off = await call(db, '/api/config');
  assert.equal(off.status, 200);
  assert.deepEqual(off.body, { demoMode: false });

  const on = await callWith(createApplication({ db, demoMode: true }), '/api/config');
  assert.equal(on.status, 200);
  assert.deepEqual(on.body, { demoMode: true });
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

test('register then me then duplicate register', async () => {
  const db = createFakeDb();
  const first = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT.toUpperCase(), password: PASSWORD } });
  assert.equal(first.status, 201);
  assert.equal(first.body.user.account, ACCOUNT, 'accounts are canonicalised to lower case');
  const cookie = sessionCookieOf(first);

  const me = await call(db, '/api/me', { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.account, ACCOUNT);

  const again = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: ALT } });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'account_taken');

  const stored = db.dump('users')[0];
  assert.ok(stored.password_hash && !JSON.stringify(stored).includes(PASSWORD), 'no plaintext password is stored');
  assert.notEqual(stored.password_hash, PASSWORD);
});

test('login distinguishes bad credentials but never reveals account existence', async () => {
  const db = createFakeDb();
  await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });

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
  await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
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
  const registered = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  const cookie = sessionCookieOf(registered);
  assert.equal((await call(db, '/api/me', { cookie })).status, 200);
  const out = await call(db, '/api/logout', { method: 'POST', cookie });
  assert.equal(out.status, 200);
  assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
  const after = await call(db, '/api/me', { cookie });
  assert.equal(after.status, 401, 'the revoked digest no longer authenticates');
  assert.equal(db.dump('sessions')[0].revoked_at !== null, true);
});

test('a workspace is created once, read back, and updated by version', async () => {
  const db = createFakeDb();
  const registered = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  const cookie = sessionCookieOf(registered);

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
  const owner = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  await call(db, '/api/workspace', { method: 'PUT', cookie: sessionCookieOf(owner), body: { baseVersion: 0, doc: workspace() } });

  const other = await call(db, '/api/register', { method: 'POST', body: { account: 'second@firm.in', password: ALT } });
  const peek = await call(db, '/api/workspace', { cookie: sessionCookieOf(other) });
  assert.equal(peek.status, 404, 'ownership is the session, not a guessable id');
});

test('the document is validated before it is stored', async () => {
  const db = createFakeDb();
  const registered = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  const cookie = sessionCookieOf(registered);

  const noVersion = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: { clients: [] } } });
  assert.equal(noVersion.body.error, 'invalid_document');
  const arrayDoc = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: [] } });
  assert.equal(arrayDoc.body.error, 'invalid_document');
  const badBase = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: -3, doc: workspace() } });
  assert.equal(badBase.status, 400);
  assert.equal((await call(db, '/api/workspace', { cookie })).status, 404, 'nothing partial was written');
});

test('an oversized document is refused by streamed bytes', async () => {
  const db = createFakeDb();
  const registered = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  const cookie = sessionCookieOf(registered);
  const padded = workspace();
  padded.erpData.cli_1.narration = 'x'.repeat(2 * 1024 * 1024);
  const result = await call(db, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: padded } });
  assert.equal(result.status, 413);
  assert.equal(result.body.error, 'payload_too_large');
});

test('writes from another origin are forbidden', async () => {
  const db = createFakeDb();
  const registered = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  const cookie = sessionCookieOf(registered);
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
  const registered = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  const cookie = sessionCookieOf(registered);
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
  const registered = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });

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
  const signedIn = await call(db, '/api/login', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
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
  await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  const afterFirst = control.deletes.length;
  assert.ok(afterFirst > 0, 'the first sign-in sweeps');

  await call(db, '/api/login', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  const wrong = await call(db, '/api/login', { method: 'POST', body: { account: ACCOUNT, password: ALT } });
  assert.equal(wrong.status, 401, 'a wrong password is still answered normally');
  assert.equal(control.deletes.length, afterFirst, 'traffic inside the interval issues no further deletes');
});

test('a refused delete cannot break a working password', async () => {
  const control = { ...freshControl(), rejectDeletes: true };
  const db = createFakeDb(control);
  resetSweepClock();
  const registered = await call(db, '/api/register', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  assert.equal(registered.status, 201);
  resetSweepClock();
  const signedIn = await call(db, '/api/login', { method: 'POST', body: { account: ACCOUNT, password: PASSWORD } });
  assert.equal(signedIn.status, 200, 'housekeeping failure is not surfaced as an auth error');
  assert.ok(signedIn.headers.get('set-cookie'));
  const read = await call(db, '/api/me', { cookie: sessionCookieOf(signedIn) });
  assert.equal(read.status, 200);
});

// --- password reset ---------------------------------------------------------------
// The reset link is emailed, so the tests watch what would have been sent and pull the
// token out of the link, exactly as a user would from their inbox.
const mailApp = (db, sent) => createApplication({ db, sendMail: async (message) => { sent.push(message); } });

const tokenFrom = (message) => {
  const match = String(message?.link ?? '').match(/[?&]reset=([A-Za-z0-9_-]{43})\b/);
  assert.ok(match, 'the mail carries a well-formed reset link');
  return match[1];
};

test('a reset request answers the same whether or not the account exists', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  await callWith(app, '/api/register', { method: 'POST', body: { account: 'owner', password: PASSWORD, email: 'owner@firm.in' } });

  const unknown = await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'nobody@firm.in' } });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.body, { ok: true });
  assert.equal(sent.length, 0, 'no mail for an account that does not exist');

  const known = await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  assert.equal(known.status, 200);
  assert.deepEqual(known.body, { ok: true }, 'the reply is identical');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'owner@firm.in', 'a handle account uses its recovery address');
  tokenFrom(sent[0]);

  const byAddress = await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'OWNER@FIRM.IN' } });
  assert.equal(byAddress.status, 200);
  assert.equal(sent.length, 2, 'the recovery address also finds the account');
});

test('the reset link sets a new password, revokes sessions and works once', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  const registered = await callWith(app, '/api/register', { method: 'POST', body: { account: 'owner', password: PASSWORD, email: 'owner@firm.in' } });
  const cookie = sessionCookieOf(registered);

  await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  const token = tokenFrom(sent[0]);

  const weak = await callWith(app, '/api/password/reset', { method: 'POST', body: { token, password: 'short1' } });
  assert.equal(weak.status, 400);
  assert.equal(weak.body.error, 'invalid_password', 'the same rule as registration');

  const reset = await callWith(app, '/api/password/reset', { method: 'POST', body: { token, password: ALT } });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.body, { ok: true });

  assert.equal((await callWith(app, '/api/me', { cookie })).status, 401, 'the old session is gone');
  assert.equal((await callWith(app, '/api/login', { method: 'POST', body: { account: 'owner', password: PASSWORD } })).status, 401);
  assert.equal((await callWith(app, '/api/login', { method: 'POST', body: { account: 'owner', password: ALT } })).status, 200);

  const again = await callWith(app, '/api/password/reset', { method: 'POST', body: { token, password: PASSWORD } });
  assert.equal(again.status, 400);
  assert.equal(again.body.error, 'invalid_token', 'a link is single-use');
});

test('an expired or unknown reset token is refused without touching the password', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  await callWith(app, '/api/register', { method: 'POST', body: { account: 'owner', password: PASSWORD, email: 'owner@firm.in' } });
  await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  const token = tokenFrom(sent[0]);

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
  assert.equal((await callWith(app, '/api/login', { method: 'POST', body: { account: 'owner', password: PASSWORD } })).status, 200);
});

test('reset requests are rate limited per account', async () => {
  const db = createFakeDb();
  const sent = [];
  const app = mailApp(db, sent);
  await callWith(app, '/api/register', { method: 'POST', body: { account: 'owner', password: PASSWORD, email: 'owner@firm.in' } });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } })).status, 200);
  }
  const blocked = await callWith(app, '/api/password/forgot', { method: 'POST', body: { account: 'owner' } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, 'rate_limited');
});

test('the same router answers on the self-hosted /api prefix', async () => {
  const db = createFakeDb();
  const request = new Request(`${PUBLIC_ORIGIN}/api/health`);
  const response = await handle(db)({ request });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).service, 'nexora-books-cloud');
});
