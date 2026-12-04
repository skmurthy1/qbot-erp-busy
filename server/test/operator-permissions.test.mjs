// Phase 0–3 permission mechanism against the real SQLite stack. Every test here
// proves the promise made to the customer: the machinery exists, but while
// PERMISSIONS_ENFORCE is off no save is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createNexoraServer } from '../app.mjs';
import { legacyPinDigest } from '../cloud/permissions.mjs';
import { syncOperatorCredentials } from '../cloud/operator-store.mjs';
import { saveWorkspace } from '../cloud/workspace.mjs';

const PASSWORD = 'V9k!Qz2#Lm7@Rt4';

function call(port, path, { method = 'GET', body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, origin: 'http://127.0.0.1' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let payload = null;
        try { payload = JSON.parse(text); } catch { /* status-only assertions */ }
        resolve({ status: res.statusCode, headers: res.headers, body: payload });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const setCookie = (response) => {
  const raw = response.headers['set-cookie'];
  assert.ok(raw && raw.length, 'expected a cookie');
  return raw[0].split(';')[0];
};
const joinCookies = (...cookies) => cookies.filter(Boolean).join('; ');

async function start(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-perm-'));
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir, { recursive: true });
  const instance = createNexoraServer({
    publicDir,
    dbPath: join(dir, 'data', 'test.db'),
    appOrigins: ['http://127.0.0.1'],
    ...options,
  });
  await new Promise((resolve, reject) => {
    instance.server.once('error', reject);
    instance.server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { port: instance.server.address().port, db: instance.db };
}

async function account(port, name = 'owner') {
  const created = await call(port, '/api/register', { method: 'POST', body: { account: name, password: PASSWORD } });
  assert.equal(created.status, 202);
  const login = await call(port, '/api/login', { method: 'POST', body: { account: name, password: PASSWORD } });
  assert.equal(login.status, 200);
  return setCookie(login);
}

const operator = (id, loginId, role, pin, extra = {}) => ({
  id, name: id, loginId, role, active: true,
  pinDigest: legacyPinDigest(pin, loginId),
  createdAt: '2026-01-01', allow: [], deny: [], ...extra,
});

function makeDoc(operators, clientIds = ['c1']) {
  const erpData = {};
  for (const id of clientIds) {
    erpData[id] = {
      operators: id === 'c1' ? operators : [],
      vouchers: [], accounts: [], ledgers: [], salaryRuns: [], gstFilings: [],
      tdsChallans: [], periodLock: {}, audit: [],
    };
  }
  return {
    schemaVersion: 1,
    clients: clientIds.map((id) => ({ id, name: id.toUpperCase() })),
    erpData,
  };
}

async function workspace(port, cookie) {
  const response = await call(port, '/api/workspace', { cookie });
  assert.equal(response.status, 200);
  return response.body;
}

async function unlock(port, cookie, clientId, loginId, pin) {
  return call(port, '/api/operator/session', {
    method: 'POST', cookie, body: { clientId, loginId, pin },
  });
}

function decisions(db) {
  return db.raw.prepare('SELECT * FROM permission_decisions ORDER BY at').all();
}

function seedDoc(db, username, doc) {
  const user = db.raw.prepare('SELECT id FROM users WHERE username = ?').get(username);
  assert.ok(user, 'expected the account row');
  return saveWorkspace(db, user.id, 0, doc).then(async (saved) => {
    await syncOperatorCredentials(db, user.id, doc);
    return saved;
  });
}

const owners = () => [
  operator('op-owner', 'owner', 'owner', '9753'),
  operator('op-audit', 'audit', 'auditor', '8642'),
];

test('defaults are enforcement off, shadow on; the config says so', async (t) => {
  const { port } = await start(t);
  const config = await call(port, '/api/config');
  assert.deepEqual(config.body.permissions, { enforce: false, shadow: true, rosterServerOwned: false });
  assert.equal(config.body.operatorSessions, true);
});

test('an operator without a PIN session still saves exactly as before', async (t) => {
  const { port, db } = await start(t);
  const cookie = await account(port);

  const created = await call(port, '/api/workspace', {
    method: 'PUT', cookie, body: { baseVersion: 0, doc: makeDoc(owners()) },
  });
  assert.equal(created.status, 201);

  const current = await workspace(port, cookie);
  const doc = current.doc;
  doc.erpData.c1.vouchers.push({ id: 'v1', number: '1', status: 'draft', date: '2026-04-01' });
  const saved = await call(port, '/api/workspace', {
    method: 'PUT', cookie, body: { baseVersion: current.version, doc },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.version, current.version + 1);

  const row = decisions(db).at(-1);
  assert.equal(Number(row.would_deny), 1, 'a company-login save is a would-be denial once enforced');
  assert.equal(Number(row.enforcement), 0);
  assert.match(row.required_json, /voucher\.create/);
});

test('shadow mode logs a denied auditor save but returns 200 and bumps the version', async (t) => {
  const { port, db } = await start(t);
  const cookie = await account(port);
  await call(port, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: makeDoc(owners()) } });

  const opened = await unlock(port, cookie, 'c1', 'audit', '8642');
  assert.equal(opened.status, 200);
  assert.equal(opened.body.operator.role, 'auditor');
  assert.deepEqual(opened.body.operator.rights, ['reports.view']);
  assert.equal(opened.body.pinChangeRequired, false);
  const opCookie = setCookie(opened);
  const both = joinCookies(cookie, opCookie);

  const current = await workspace(port, cookie);
  const doc = current.doc;
  doc.erpData.c1.vouchers.push({ id: 'v1', number: '1', status: 'draft', date: '2026-04-01' });
  const saved = await call(port, '/api/workspace', {
    method: 'PUT', cookie: both, body: { baseVersion: current.version, doc },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.version, current.version + 1);

  const row = decisions(db).at(-1);
  assert.equal(Number(row.would_deny), 1);
  assert.equal(row.operator_id, 'op-audit');
  assert.match(row.missing_json, /voucher\.create/);
  assert.match(row.required_json, /voucher\.create/);
  assert.equal(Number(row.enforcement), 0);

  // The credential was upgraded from the client's FNV digest on first unlock.
  const credential = db.raw.prepare(
    'SELECT pin_algo, pin_hash, rights_version FROM operator_credentials WHERE operator_id = ?',
  ).get('op-audit');
  assert.equal(credential.pin_algo, 'pbkdf2');
  assert.match(credential.pin_hash, /^pbkdf2\$210000\$/);
  assert.equal(Number(credential.rights_version), 2, 'the upgrade invalidates older sessions');
});

test('every classified write path stays a 200 in shadow mode', async (t) => {
  const { port, db } = await start(t);
  const cookie = await account(port);
  await call(port, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: makeDoc(owners()) } });

  const opened = await unlock(port, cookie, 'c1', 'audit', '8642');
  const both = joinCookies(cookie, setCookie(opened));

  const statuses = [];
  const save = async (mutate) => {
    const current = await workspace(port, cookie);
    const doc = current.doc;
    mutate(doc.erpData.c1);
    const response = await call(port, '/api/workspace', {
      method: 'PUT', cookie: both, body: { baseVersion: current.version, doc },
    });
    statuses.push(response.status);
    assert.notEqual(response.status, 403);
    assert.notEqual(response.status, 409);
  };

  await save((data) => { data.accounts.push({ id: 'a1', name: 'Cash' }); });
  await save((data) => { data.vouchers.push({ id: 'v1', number: '1', status: 'draft', date: '2026-04-01' }); });
  await save((data) => { data.vouchers[0].approval = { decision: 'approved' }; });
  await save((data) => { data.vouchers[0].status = 'posted'; });
  await save((data) => { data.vouchers[0].deleted = true; });
  await save((data) => { data.salaryRuns.push({ id: 's1' }); });
  await save((data) => { data.gstFilings.push({ id: 'g1' }); });
  await save((data) => { data.tdsChallans.push({ id: 't1' }); });
  await save((data) => { data.periodLock = { from: '2026-04-01' }; });
  await save((data) => { data.operators.push(operator('op-new', 'new', 'data_entry', '7531')); });
  await save((data) => { data.audit.push({ action: 'Books restored from backup', at: '2026-04-02T00:00:00.000Z' }); });

  assert.deepEqual(statuses, Array(11).fill(200));
  const rows = decisions(db);
  assert.equal(rows.length, 11);
  assert.ok(rows.every((row) => Number(row.would_deny) === 1), 'auditor would be denied every one');
  const required = rows.flatMap((row) => JSON.parse(row.required_json));
  for (const permission of [
    'masters.manage', 'voucher.create', 'voucher.approve', 'voucher.post', 'voucher.delete',
    'payroll.run', 'gst.file', 'tds.manage', 'period.lock', 'security.manage', 'data.restore',
  ]) {
    assert.ok(required.includes(permission), `expected ${permission} in ${required.join(',')}`);
  }
});

test('wrong PIN, default PIN and session lifecycle', async (t) => {
  const { port } = await start(t);
  const cookie = await account(port);
  await call(port, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: makeDoc(owners()) } });

  const wrong = await unlock(port, cookie, 'c1', 'audit', '0000');
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, { error: 'invalid_operator_credentials' });

  const opened = await unlock(port, cookie, 'c1', 'audit', '8642');
  const opCookie = setCookie(opened);
  const me = await call(port, '/api/operator/session', { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.operator, null);
  assert.equal(me.body.state, 'missing');

  const live = await call(port, '/api/operator/session', { cookie: joinCookies(cookie, opCookie) });
  assert.equal(live.status, 200);
  assert.equal(live.body.operator.loginId, 'audit');

  const locked = await call(port, '/api/operator/session', {
    method: 'DELETE', cookie: joinCookies(cookie, opCookie),
  });
  assert.equal(locked.status, 200);
  const after = await call(port, '/api/operator/session', { cookie: joinCookies(cookie, opCookie) });
  assert.equal(after.body.operator, null);
  assert.equal(after.body.state, 'invalid');
});

test('the default 1234 PIN unlocks but asks for a change', async (t) => {
  const { port } = await start(t);
  const cookie = await account(port);
  const roster = [operator('op-owner', 'owner', 'owner', '9753'), operator('op-seed', 'seed', 'data_entry', '1234')];
  await call(port, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: makeDoc(roster) } });

  const opened = await unlock(port, cookie, 'c1', 'seed', '1234');
  assert.equal(opened.status, 200);
  assert.equal(opened.body.pinChangeRequired, true);
});

test('roster endpoints work, guard the last owner and refuse self-escalation', async (t) => {
  const { port } = await start(t);
  const cookie = await account(port);
  await call(port, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: makeDoc(owners()) } });

  const created = await call(port, '/api/operators', {
    method: 'POST', cookie,
    body: {
      clientId: 'c1',
      operator: { name: 'New clerk', loginId: 'clerk', role: 'data_entry', pin: '7531' },
    },
  });
  assert.equal(created.status, 200);
  assert.ok(created.body.operatorId);
  const opened = await unlock(port, cookie, 'c1', 'clerk', '7531');
  assert.equal(opened.status, 200);
  assert.equal(opened.body.operator.loginId, 'clerk');

  const ownerOpen = await unlock(port, cookie, 'c1', 'owner', '9753');
  const ownerCookie = joinCookies(cookie, setCookie(ownerOpen));
  const escalation = await call(port, '/api/operators/update', {
    method: 'POST', cookie: ownerCookie,
    body: { clientId: 'c1', operatorId: 'op-owner', operator: { name: 'op-owner', loginId: 'owner', role: 'auditor' } },
  });
  assert.equal(escalation.status, 403);
  assert.equal(escalation.body.error, 'self_escalation_forbidden');

  const lastOwner = await call(port, '/api/operators/delete', {
    method: 'POST', cookie: joinCookies(cookie, ''), body: { clientId: 'c1', operatorId: 'op-owner' },
  });
  assert.equal(lastOwner.status, 409);
  assert.equal(lastOwner.body.error, 'last_owner_required');

  const roster = await call(port, '/api/operators?clientId=c1', { cookie });
  assert.equal(roster.status, 200);
  assert.ok(roster.body.operators.some((row) => row.loginId === 'clerk'));
  assert.ok(!('pinDigest' in roster.body.operators[0]), 'the roster never returns a digest');
});

test('unlock is rate limited without touching saves', async (t) => {
  const { port } = await start(t);
  const cookie = await account(port);
  await call(port, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: makeDoc(owners()) } });

  let last;
  for (let attempt = 0; attempt < 11; attempt += 1) {
    last = await unlock(port, cookie, 'c1', 'audit', '0000');
  }
  assert.equal(last.status, 429);
  assert.equal(last.body.error, 'rate_limited');

  const current = await workspace(port, cookie);
  const doc = current.doc;
  doc.erpData.c1.accounts.push({ id: 'a1', name: 'Cash' });
  const saved = await call(port, '/api/workspace', {
    method: 'PUT', cookie, body: { baseVersion: current.version, doc },
  });
  assert.equal(saved.status, 200);
});

test('ROSTER_SERVER_OWNED keeps a hand-crafted PUT from rewriting the roster', async (t) => {
  const { port, db } = await start(t, { rosterServerOwned: true });
  const cookie = await account(port);
  await call(port, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: makeDoc(owners()) } });

  const current = await workspace(port, cookie);
  const doc = current.doc;
  doc.erpData.c1.operators = [{
    id: 'op-evil', name: 'Evil', loginId: 'evil', role: 'owner', active: true,
    pinDigest: legacyPinDigest('9999', 'evil'), createdAt: '2026-01-01', allow: [], deny: [],
  }];
  const saved = await call(port, '/api/workspace', {
    method: 'PUT', cookie, body: { baseVersion: current.version, doc },
  });
  assert.equal(saved.status, 200);
  const stored = await workspace(port, cookie);
  assert.deepEqual(stored.doc.erpData.c1.operators.map((row) => row.loginId).sort(), ['audit', 'owner']);
});

test('PERMISSIONS_ENFORCE returns 401/403 but never a permission 409', async (t) => {
  const { port, db } = await start(t, { permissionsEnforce: true });
  const cookie = await account(port);
  await seedDoc(db, 'owner', makeDoc(owners(), ['c1', 'c2']));

  let current = await workspace(port, cookie);

  const anonymous = await call(port, '/api/workspace', {
    method: 'PUT', cookie, body: { baseVersion: current.version, doc: current.doc },
  });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.error, 'operator_required');

  const auditOpen = await unlock(port, cookie, 'c1', 'audit', '8642');
  const auditCookie = joinCookies(cookie, setCookie(auditOpen));

  const doc = current.doc;
  doc.erpData.c1.vouchers.push({ id: 'v1', number: '1', status: 'draft', date: '2026-04-01' });
  const denied = await call(port, '/api/workspace', {
    method: 'PUT', cookie: auditCookie, body: { baseVersion: current.version, doc },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'permission_denied');
  assert.equal(denied.body.permission, 'voucher.create');
  current = await workspace(port, cookie);
  assert.equal(current.version, 1, 'a denied save leaves the version untouched');

  const ownerOpen = await unlock(port, cookie, 'c1', 'owner', '9753');
  const ownerCookie = joinCookies(cookie, setCookie(ownerOpen));
  const allowedDoc = current.doc;
  allowedDoc.erpData.c1.vouchers.push({ id: 'v2', number: '2', status: 'draft', date: '2026-04-01' });
  const allowed = await call(port, '/api/workspace', {
    method: 'PUT', cookie: ownerCookie, body: { baseVersion: current.version, doc: allowedDoc },
  });
  assert.equal(allowed.status, 200);

  const scoped = current.doc;
  const outside = scoped.erpData.c2;
  outside.accounts.push({ id: 'x1' });
  const mismatch = await call(port, '/api/workspace', {
    method: 'PUT', cookie: ownerCookie, body: { baseVersion: allowed.body.version, doc: scoped },
  });
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.body.error, 'operator_scope_mismatch');

  const restoreDoc = (await workspace(port, cookie)).doc;
  restoreDoc.erpData.c1.audit.push({ action: 'Books restored from backup', at: '2026-04-02T00:00:00.000Z' });
  const restore = await call(port, '/api/workspace', {
    method: 'PUT', cookie: auditCookie, body: { baseVersion: allowed.body.version, doc: restoreDoc },
  });
  assert.equal(restore.status, 403);
  assert.equal(restore.body.error, 'permission_denied');
  const version = await workspace(port, cookie);
  assert.equal(version.version, allowed.body.version);

  // Break-glass: the recovery script writes enforce_operators=0 for one company,
  // which releases that company without a restart or a data change.
  const user = db.raw.prepare('SELECT id FROM users WHERE username = ?').get('owner');
  db.raw.prepare(`INSERT INTO client_security
    (user_id, client_id, enforce_operators, idle_minutes, fresh_auth_minutes, updated_at)
    VALUES (?, ?, 0, 15, 5, ?)`).run(user.id, 'c1', new Date().toISOString());
  const released = await call(port, '/api/workspace', {
    method: 'PUT', cookie, body: { baseVersion: version.version, doc: restoreDoc },
  });
  assert.equal(released.status, 200);
  assert.equal(released.body.version, version.version + 1);
});

test('PERMISSIONS_SHADOW=0 stops writing decisions without blocking', async (t) => {
  const { port, db } = await start(t, { permissionsShadow: false });
  const cookie = await account(port);
  await call(port, '/api/workspace', { method: 'PUT', cookie, body: { baseVersion: 0, doc: makeDoc(owners()) } });
  const current = await workspace(port, cookie);
  const doc = current.doc;
  doc.erpData.c1.accounts.push({ id: 'a1' });
  const saved = await call(port, '/api/workspace', {
    method: 'PUT', cookie, body: { baseVersion: current.version, doc },
  });
  assert.equal(saved.status, 200);
  assert.equal(decisions(db).length, 0);
});
